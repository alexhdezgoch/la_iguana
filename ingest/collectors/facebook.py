"""Facebook collector using Apify apify~facebook-posts-scraper (stdlib only)."""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable

from ingest.env import get_env
from ingest.models import CampaignContext, MentionRecord, RunConfig
from ingest.text_utils import (
    clean_whitespace,
    es_cuenta_publica,
    fold,
    iso_utc,
    sanitize_fuente,
)

APIFY_API = "https://api.apify.com/v2"
FACEBOOK_ACTOR = "apify~facebook-posts-scraper"
DEFAULT_RUN_CAP_USD = 0.80
ESTIMATED_USD_PER_RESULT = 0.005
MAX_URLS_PER_BATCH = 20
DEFAULT_WAIT_SECONDS = 300
DEFAULT_POLL_INTERVAL = 5.0
UNLIMITED_LIMIT_PER_INPUT = 50


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        return _as_utc(dt)
    except ValueError:
        return None


def _parse_post_dt(raw: dict[str, Any]) -> datetime | None:
    dt = _parse_iso_utc(raw.get("time") or raw.get("date_posted"))
    if dt is not None:
        return dt
    ts = raw.get("timestamp")
    if ts is not None and ts != "":
        try:
            return datetime.fromtimestamp(int(float(ts)), tz=timezone.utc)
        except (TypeError, ValueError, OSError):
            return None
    return None


def _to_int(val: Any) -> int | None:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return None


def _first_int(raw: dict[str, Any], *keys: str) -> int | None:
    for key in keys:
        if key in raw and raw[key] is not None and raw[key] != "":
            val = _to_int(raw[key])
            if val is not None:
                return val
    return None


def _sum_ints(*vals: Any) -> int | None:
    nums = [n for n in (_to_int(v) for v in vals) if n is not None]
    return sum(nums) if nums else None


def _page_url(handle: str) -> str:
    clean = handle.strip()
    if clean.startswith(("http://", "https://")):
        return clean
    return f"https://www.facebook.com/{clean.lstrip('@')}"


def _apify_request(
    token: str,
    method: str,
    path: str,
    body: Any = None,
    **params: Any,
) -> Any:
    query = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
    url = f"{APIFY_API}{path}" + (f"?{query}" if query else "")
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Authorization": f"Bearer {token}"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=120) as resp:
        raw = resp.read()
        return json.loads(raw.decode("utf-8")) if raw else {}


def _run_apify_actor(
    token: str,
    actor: str,
    payload: dict[str, Any],
    cap_usd: float,
    wait_seconds: int = DEFAULT_WAIT_SECONDS,
    poll_interval: float = DEFAULT_POLL_INTERVAL,
    requester: Callable[..., Any] = _apify_request,
) -> tuple[list[dict[str, Any]], float]:
    run_resp = requester(
        token,
        "POST",
        f"/acts/{actor}/runs",
        body=payload,
        maxTotalChargeUsd=round(cap_usd, 4),
        waitForFinish=min(60, wait_seconds),
    )
    run = run_resp.get("data", run_resp) if isinstance(run_resp, dict) else {}
    run_id = run.get("id")
    if not run_id:
        return [], 0.0

    t0 = time.monotonic()
    while run.get("status") in ("RUNNING", "READY") and (time.monotonic() - t0) < wait_seconds:
        if poll_interval > 0:
            time.sleep(poll_interval)
        poll = requester(token, "GET", f"/actor-runs/{run_id}", waitForFinish=30)
        run = poll.get("data", poll) if isinstance(poll, dict) else run

    status = run.get("status")
    if status in ("RUNNING", "READY"):
        raise TimeoutError(f"Apify run {run_id} still {status} after {wait_seconds}s")

    final_resp = requester(token, "GET", f"/actor-runs/{run_id}")
    run = final_resp.get("data", final_resp) if isinstance(final_resp, dict) else run
    status = run.get("status")

    dataset_id = run.get("defaultDatasetId")
    items: list[dict[str, Any]] = []
    if dataset_id:
        raw_items = requester(
            token,
            "GET",
            f"/datasets/{dataset_id}/items",
            format="json",
            limit=5000,
        )
        if isinstance(raw_items, list):
            items = [x for x in raw_items if isinstance(x, dict)]

    usage = run.get("usageTotalUsd")
    try:
        usd = max(0.0, float(usage)) if usage is not None else 0.0
    except (TypeError, ValueError):
        usd = 0.0

    if status in ("FAILED", "ABORTED", "TIMED-OUT") and not items:
        raise RuntimeError(f"Apify run {run_id} ended with status {status}")

    return items, usd


def _matches_any(folded_text: str, terms: list[str]) -> bool:
    for term in terms:
        ft = fold(term)
        if ft and ft in folded_text:
            return True
    return False


def _is_tracked_page(
    candidates: tuple[str, ...],
    tracked_slugs: set[str],
) -> bool:
    for candidate in candidates:
        norm = fold(candidate).lstrip("@").strip()
        if norm and norm in tracked_slugs:
            return True
    return False


def _make_title(text: str, fallback_fuente: str = "") -> str:
    clean = clean_whitespace(text)
    if not clean:
        return f"Publicación de {fallback_fuente} en Facebook" if fallback_fuente else "Publicación en Facebook"
    if len(clean) <= 120:
        return clean
    return clean[:117].rstrip() + "..."


def normalize_facebook_posts(
    raw_posts: list[dict[str, Any]],
    ctx: CampaignContext,
    cfg: RunConfig,
) -> list[MentionRecord]:
    since_utc = _as_utc(cfg.since)
    until_utc = _as_utc(cfg.until)
    keywords = ctx.active_keywords()
    exclusions = ctx.exclusions()
    tracked_slugs = {
        fold(h.rstrip("/").rsplit("/", 1)[-1]).lstrip("@")
        for h in ctx.handles_for_platform("facebook")
        if h
    }

    seen_ids: set[str] = set()
    seen_urls: set[str] = set()
    records: list[MentionRecord] = []

    for x in raw_posts:
        pid = str(x.get("postId") or x.get("post_id") or "").strip()
        url = str(x.get("url") or x.get("topLevelUrl") or "").strip()
        dedup_key = pid or url
        if not dedup_key or dedup_key in seen_ids or (url and url in seen_urls):
            continue

        dt_utc = _parse_post_dt(x)
        if dt_utc is None or not (since_utc <= dt_utc <= until_utc):
            continue

        content = clean_whitespace(x.get("text") or x.get("content"))
        folded = fold(content)

        if exclusions and _matches_any(folded, exclusions):
            continue

        user = x.get("user") if isinstance(x.get("user"), dict) else {}
        page_url = str(
            x.get("page_url")
            or x.get("pageUrl")
            or x.get("facebookUrl")
            or x.get("inputUrl")
            or ""
        )
        page_slug = page_url.rstrip("/").rsplit("/", 1)[-1] if page_url else ""
        apify_page_name = clean_whitespace(x.get("pageName"))
        page_name = clean_whitespace(
            x.get("page_name") or user.get("name") or apify_page_name
        )

        is_tracked = _is_tracked_page(
            (page_slug, apify_page_name, page_name),
            tracked_slugs,
        )
        if keywords and not is_tracked and not _matches_any(folded, keywords):
            continue

        seen_ids.add(dedup_key)
        if url:
            seen_urls.add(url)

        followers = _first_int(x, "page_followers", "pageFollowers")
        likes = _first_int(x, "likes", "topReactionsCount")
        comments = _first_int(x, "comments", "num_comments")
        shares = _first_int(x, "shares", "num_shares")
        views = _first_int(x, "viewsCount", "videoPostViewCount", "video_view_count")

        interacciones = _sum_ints(likes, comments, shares)
        alcance = views if views is not None else followers

        is_public = es_cuenta_publica(seguida=is_tracked, seguidores=followers)
        fuente = sanitize_fuente(page_name or page_slug, is_public_or_media=is_public)
        post_type = x.get("post_type") or (
            "video" if x.get("isVideo") else ("media" if x.get("media") else "text")
        )

        records.append(
            MentionRecord(
                canal="Facebook",
                fuente=fuente,
                fuente_tipo="Red social",
                titulo=_make_title(content, fallback_fuente=fuente),
                resumen=content[:1200],
                url=url,
                publicada_en=iso_utc(dt_utc),
                alcance=alcance,
                interacciones=interacciones,
                seguidores_autor=followers,
                me_gusta=likes,
                comentarios=comments,
                compartidos=shares,
                vistas=views,
                extra={
                    "post_id": pid or None,
                    "post_type": post_type,
                    "likes": likes,
                    "comments": comments,
                    "shares": shares,
                    "views": views,
                    "page_followers": followers,
                    "is_tracked": is_tracked,
                },
            )
        )

    records.sort(key=lambda r: r.publicada_en)
    return records


def collect_facebook(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    _requester: Callable[..., Any] = _apify_request,
    _poll_interval: float = DEFAULT_POLL_INTERVAL,
) -> list[MentionRecord]:
    """Collect Facebook page posts via Apify apify~facebook-posts-scraper."""
    handles = ctx.handles_for_platform("facebook")
    if not handles:
        return []
    if cfg.dry_run:
        return []

    token = get_env("APIFY_API_KEY", required=True)
    assert token is not None

    urls = [_page_url(h) for h in handles]
    raw_limit = int(cfg.max_items_per_query)
    limit_per_input = UNLIMITED_LIMIT_PER_INPUT if raw_limit <= 0 else raw_limit
    since_str = _as_utc(cfg.since).strftime("%Y-%m-%d")
    raw_posts: list[dict[str, Any]] = []

    for i in range(0, len(urls), MAX_URLS_PER_BATCH):
        if cfg.spend.remaining() <= 0:
            break
        batch = urls[i : i + MAX_URLS_PER_BATCH]
        cap = min(DEFAULT_RUN_CAP_USD, cfg.spend.remaining())
        max_affordable_per_input = max(
            1, int(cfg.spend.remaining() / (ESTIMATED_USD_PER_RESULT * len(batch)))
        )
        effective_limit = min(limit_per_input, max_affordable_per_input)

        payload: dict[str, Any] = {
            "startUrls": [{"url": u} for u in batch],
            "resultsLimit": effective_limit,
            "onlyPostsNewerThan": since_str,
        }
        batch_records, usd = _run_apify_actor(
            token,
            FACEBOOK_ACTOR,
            payload,
            cap_usd=cap,
            poll_interval=_poll_interval,
            requester=_requester,
        )
        cfg.spend.record(
            "apify",
            usd,
            detail=f"facebook posts batch ({len(batch)} pages, {len(batch_records)} records)",
        )
        raw_posts.extend(batch_records)

    return normalize_facebook_posts(raw_posts, ctx, cfg)


if __name__ == "__main__":
    import os
    from ingest.models import SpendGuard

    mock_ctx = CampaignContext(
        campana_id="camp-fb-test",
        campana={"nombre": "Test Facebook"},
        figuras=[
            {
                "id": "fig-1",
                "nombre": "Henrique Capriles",
                "cuentas": [{"red": "Facebook", "usuario": "HenriqueCaprilesRadonski"}],
            },
            {
                "id": "fig-2",
                "nombre": "Efecto Cocuyo",
                "cuentas": [{"red": "facebook", "usuario": "https://www.facebook.com/efectococuyo"}],
            },
        ],
        terminos=[
            {"texto": "Radio Rumbos", "tipo": "Palabra clave", "activo": True},
            {"texto": "María Corina", "tipo": "Palabra clave", "activo": True},
            {"texto": "descartar_esto", "tipo": "Exclusión", "activo": True},
        ],
    )

    since_dt = datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc)
    until_dt = datetime(2026, 11, 13, 23, 59, tzinfo=timezone.utc)

    # 1. Dry-run must make zero network calls and spend $0
    dry_cfg = RunConfig(
        campana_id=mock_ctx.campana_id,
        since=since_dt,
        until=until_dt,
        max_items_per_query=25,
        dry_run=True,
        spend=SpendGuard(max_usd=5.0),
    )

    def _forbid_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("Network call attempted during dry_run")

    assert collect_facebook(mock_ctx, dry_cfg, _requester=_forbid_call, _poll_interval=0) == []
    assert dry_cfg.spend.spent_usd == 0.0

    # 2. Offline mocked Apify flow (covers both Apify schema and legacy Bright Data fields)
    mock_apify_records = [
        {
            "postId": "1742002637286896",
            "pageName": "HenriqueCaprilesRadonski",
            "facebookUrl": "https://www.facebook.com/HenriqueCaprilesRadonski",
            "user": {"id": "100044315295324", "name": "Henrique Capriles Radonski"},
            "time": "2026-11-11T16:20:00.000Z",
            "timestamp": 1794414000,
            "text": "Recorriendo comunidades y escuchando a las familias venezolanas.",
            "likes": 762,
            "comments": 48,
            "shares": 34,
            "viewsCount": 22920,
            "url": "https://www.facebook.com/reel/1517958963573804/",
            "isVideo": True,
        },
        {
            "post_id": "fb_102_private",
            "page_name": "Pedro Ciudadano",
            "page_url": "https://www.facebook.com/pedrociudadano",
            "page_followers": 320,
            "date_posted": "2026-11-12T09:15:00Z",
            "content": "Escuché la entrevista en Radio Rumbos esta mañana.",
            "likes": 12,
            "num_comments": 3,
            "num_shares": 1,
            "url": "https://www.facebook.com/pedrociudadano/posts/fb_102",
            "post_type": "text",
        },
        {
            "postId": "fb_103_untracked_nomatch",
            "pageName": "otra_pagina",
            "facebookUrl": "https://www.facebook.com/otra_pagina",
            "time": "2026-11-12T11:00:00.000Z",
            "text": "Clima para hoy en Caracas: lluvias dispersas.",
            "likes": 50,
            "url": "https://www.facebook.com/otra_pagina/posts/fb_103",
        },
        {
            "postId": "fb_104_excluded",
            "pageName": "efectococuyo",
            "facebookUrl": "https://www.facebook.com/efectococuyo",
            "time": "2026-11-12T12:00:00.000Z",
            "text": "Radio Rumbos descartar_esto",
            "likes": 5,
            "url": "https://www.facebook.com/efectococuyo/posts/fb_104",
        },
        {
            "postId": "fb_105_old",
            "pageName": "efectococuyo",
            "facebookUrl": "https://www.facebook.com/efectococuyo",
            "time": "2026-10-20T12:00:00.000Z",
            "text": "Radio Rumbos fuera de ventana",
            "likes": 5,
            "url": "https://www.facebook.com/efectococuyo/posts/fb_105",
        },
    ]

    poll_count = {"n": 0}

    def _mock_apify_request(
        _token: str,
        method: str,
        path: str,
        body: Any = None,
        **_params: Any,
    ) -> Any:
        if method == "POST" and path == f"/acts/{FACEBOOK_ACTOR}/runs":
            assert isinstance(body, dict)
            assert len(body.get("startUrls", [])) == 2
            assert body.get("resultsLimit") == 25
            assert body.get("onlyPostsNewerThan") == "2026-11-10"
            return {
                "data": {
                    "id": "run_fb_001",
                    "status": "RUNNING",
                    "defaultDatasetId": "ds_fb_001",
                }
            }
        if method == "GET" and path == "/actor-runs/run_fb_001":
            poll_count["n"] += 1
            return {
                "data": {
                    "id": "run_fb_001",
                    "status": "SUCCEEDED",
                    "defaultDatasetId": "ds_fb_001",
                    "usageTotalUsd": 0.012,
                }
            }
        if method == "GET" and path == "/datasets/ds_fb_001/items":
            return mock_apify_records
        raise AssertionError(f"Unexpected mock Apify call: {method} {path}")

    prev_key = os.environ.get("APIFY_API_KEY")
    os.environ["APIFY_API_KEY"] = "test-placeholder-only"
    try:
        live_cfg = RunConfig(
            campana_id=mock_ctx.campana_id,
            since=since_dt,
            until=until_dt,
            max_items_per_query=25,
            dry_run=False,
            spend=SpendGuard(max_usd=5.0),
        )
        mentions = collect_facebook(
            mock_ctx,
            live_cfg,
            _requester=_mock_apify_request,
            _poll_interval=0,
        )
    finally:
        if prev_key is None:
            os.environ.pop("APIFY_API_KEY", None)
        else:
            os.environ["APIFY_API_KEY"] = prev_key

    assert len(mentions) == 2, f"Expected 2 mentions, got {len(mentions)}"
    assert mentions[0].canal == "Facebook"
    assert mentions[0].fuente_tipo == "Red social"
    assert mentions[0].fuente == "Henrique Capriles Radonski"
    assert mentions[0].alcance == 22920
    assert mentions[0].interacciones == 844
    assert mentions[0].extra["post_type"] == "video"
    assert mentions[1].fuente == "Cuenta personal"  # private citizen sanitized
    assert poll_count["n"] == 2
    assert abs(live_cfg.spend.spent_usd - 0.012) < 1e-6
    assert len(live_cfg.spend.ledger) == 1
    row = mentions[0].to_db_row(mock_ctx.campana_id)
    assert row["canal"] == "Facebook" and row["fuente_tipo"] == "Red social"
    print(f"facebook self-test OK: {len(mentions)} mentions, spend=${live_cfg.spend.spent_usd:.4f}")
