"""Facebook collector using Bright Data async snapshot API (stdlib only)."""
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
    estimate_importancia,
    fold,
    iso_utc,
    sanitize_fuente,
)

BRIGHTDATA_HOST = "https://api.brightdata.com"
FB_POSTS_DATASET_ID = "gd_lkaxegm826bjpoo9m5"
REC_USD = 0.001
MAX_URLS_PER_BATCH = 20
DEFAULT_WAIT_SECONDS = 480
DEFAULT_POLL_INTERVAL = 4.0
PUBLIC_FOLLOWER_THRESHOLD = 5000
UNLIMITED_LIMIT_PER_INPUT = 500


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


def _to_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return None


def _sum_ints(*vals: Any) -> int | None:
    nums = [n for n in (_to_int(v) for v in vals) if n is not None]
    return sum(nums) if nums else None


def _page_url(handle: str) -> str:
    clean = handle.strip()
    if clean.startswith(("http://", "https://")):
        return clean
    return f"https://www.facebook.com/{clean.lstrip('@')}"


def _extract_records(resp: Any) -> list[dict[str, Any]]:
    if isinstance(resp, list):
        return [x for x in resp if isinstance(x, dict)]
    if isinstance(resp, dict):
        items = resp.get("data") or resp.get("records")
        if isinstance(items, list):
            return [x for x in items if isinstance(x, dict)]
    return []


def _bd_http(
    key: str,
    method: str,
    path: str,
    params: dict[str, Any] | None = None,
    body: Any = None,
) -> tuple[Any, int]:
    query = urllib.parse.urlencode(params) if params else ""
    url = f"{BRIGHTDATA_HOST}{path}" + (f"?{query}" if query else "")
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read()
        parsed = json.loads(raw.decode("utf-8")) if raw else {}
        return parsed, resp.status


def _fetch_fb_batch_async(
    key: str,
    page_urls: list[str],
    limit_per_input: int,
    wait_seconds: int = DEFAULT_WAIT_SECONDS,
    poll_interval: float = DEFAULT_POLL_INTERVAL,
    requester: Callable[..., tuple[Any, int]] = _bd_http,
) -> list[dict[str, Any]]:
    params: dict[str, Any] = {
        "dataset_id": FB_POSTS_DATASET_ID,
        "format": "json",
    }
    if limit_per_input > 0:
        params["limit_per_input"] = str(limit_per_input)

    rows = [{"url": u} for u in page_urls]
    resp, _status = requester(key, "POST", "/datasets/v3/trigger", params, rows)
    snapshot_id = resp.get("snapshot_id") if isinstance(resp, dict) else None
    if not snapshot_id:
        return _extract_records(resp)

    t0 = time.monotonic()
    while True:
        if (time.monotonic() - t0) > wait_seconds:
            raise TimeoutError(f"Bright Data snapshot {snapshot_id} timed out after {wait_seconds}s")
        prog, _ = requester(key, "GET", f"/datasets/v3/progress/{snapshot_id}", None, None)
        state = prog.get("status") if isinstance(prog, dict) else None
        if state == "ready":
            snap, _ = requester(
                key,
                "GET",
                f"/datasets/v3/snapshot/{snapshot_id}",
                {"format": "json"},
                None,
            )
            return _extract_records(snap)
        if state == "failed":
            raise RuntimeError(f"Bright Data snapshot {snapshot_id} failed")
        if poll_interval > 0:
            time.sleep(poll_interval)


def _matches_any(folded_text: str, terms: list[str]) -> bool:
    for term in terms:
        ft = fold(term)
        if ft and ft in folded_text:
            return True
    return False


def _make_title(text: str) -> str:
    clean = clean_whitespace(text)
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
        pid = str(x.get("post_id") or "").strip()
        url = str(x.get("url") or "").strip()
        dedup_key = pid or url
        if not dedup_key or dedup_key in seen_ids or (url and url in seen_urls):
            continue

        dt_utc = _parse_iso_utc(x.get("date_posted"))
        if dt_utc is None or not (since_utc <= dt_utc <= until_utc):
            continue

        content = clean_whitespace(x.get("content"))
        folded = fold(content)

        if exclusions and _matches_any(folded, exclusions):
            continue
        if keywords and not _matches_any(folded, keywords):
            continue

        seen_ids.add(dedup_key)
        if url:
            seen_urls.add(url)

        page_url = str(x.get("page_url") or "")
        page_slug = page_url.rstrip("/").rsplit("/", 1)[-1] if page_url else ""
        page_name = clean_whitespace(x.get("page_name"))
        followers = _to_int(x.get("page_followers"))
        likes = _to_int(x.get("likes"))
        comments = _to_int(x.get("num_comments"))
        shares = _to_int(x.get("num_shares"))
        views = _to_int(x.get("video_view_count"))

        interacciones = _sum_ints(likes, comments, shares)
        alcance = views if views is not None else followers

        is_tracked = bool(page_slug and fold(page_slug) in tracked_slugs)
        is_public = is_tracked or (followers is not None and followers >= PUBLIC_FOLLOWER_THRESHOLD)
        fuente = sanitize_fuente(page_name or page_slug, is_public_or_media=is_public)

        records.append(
            MentionRecord(
                canal="Facebook",
                fuente=fuente,
                fuente_tipo="Red social",
                titulo=_make_title(content),
                resumen=content[:1200],
                url=url,
                publicada_en=iso_utc(dt_utc),
                alcance=alcance,
                interacciones=interacciones,
                importancia=estimate_importancia(interacciones, alcance),
                extra={
                    "post_id": pid or None,
                    "post_type": x.get("post_type"),
                    "likes": likes,
                    "comments": comments,
                    "shares": shares,
                    "views": views,
                    "page_followers": followers,
                },
            )
        )

    records.sort(key=lambda r: r.publicada_en)
    return records


def collect_facebook(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    _requester: Callable[..., tuple[Any, int]] = _bd_http,
    _poll_interval: float = DEFAULT_POLL_INTERVAL,
) -> list[MentionRecord]:
    """Collect Facebook page posts via Bright Data async snapshot API."""
    handles = ctx.handles_for_platform("facebook")
    if not handles:
        return []
    if cfg.dry_run:
        return []

    key = get_env("BRIGHTDATA_KEY", required=True)
    assert key is not None

    urls = [_page_url(h) for h in handles]
    raw_limit = int(cfg.max_items_per_query)
    limit_per_input = UNLIMITED_LIMIT_PER_INPUT if raw_limit <= 0 else raw_limit
    raw_posts: list[dict[str, Any]] = []

    for i in range(0, len(urls), MAX_URLS_PER_BATCH):
        if cfg.spend.remaining() <= 0:
            break
        batch = urls[i : i + MAX_URLS_PER_BATCH]
        max_affordable_per_input = int(cfg.spend.remaining() / (REC_USD * len(batch)))
        if max_affordable_per_input <= 0:
            break
        effective_limit = min(limit_per_input, max_affordable_per_input)

        batch_records = _fetch_fb_batch_async(
            key,
            batch,
            limit_per_input=effective_limit,
            poll_interval=_poll_interval,
            requester=_requester,
        )
        cost_usd = round(len(batch_records) * REC_USD, 4)
        cfg.spend.record(
            "brightdata",
            cost_usd,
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
                "nombre": "Efecto Cocuyo",
                "cuentas": [{"red": "Facebook", "usuario": "efectococuyo"}],
            },
            {
                "id": "fig-2",
                "nombre": "Medio Digital",
                "cuentas": [{"red": "facebook", "usuario": "https://www.facebook.com/elpitazo"}],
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

    def _forbid_call(*_args: Any, **_kwargs: Any) -> tuple[Any, int]:
        raise AssertionError("Network call attempted during dry_run")

    assert collect_facebook(mock_ctx, dry_cfg, _requester=_forbid_call, _poll_interval=0) == []
    assert dry_cfg.spend.spent_usd == 0.0

    # 2. Offline mocked Bright Data async snapshot flow
    mock_snapshot_records = [
        {
            "post_id": "fb_101",
            "page_name": "Efecto Cocuyo",
            "page_url": "https://www.facebook.com/efectococuyo",
            "page_followers": 185000,
            "date_posted": "2026-11-11T16:20:00Z",
            "content": "María Corina habló en Radio Rumbos sobre el panorama nacional.",
            "likes": 410,
            "num_comments": 72,
            "num_shares": 95,
            "video_view_count": 14200,
            "url": "https://www.facebook.com/efectococuyo/posts/fb_101",
            "post_type": "video",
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
            "post_id": "fb_103_nomatch",
            "page_name": "Efecto Cocuyo",
            "page_url": "https://www.facebook.com/efectococuyo",
            "page_followers": 185000,
            "date_posted": "2026-11-12T11:00:00Z",
            "content": "Clima para hoy en Caracas: lluvias dispersas.",
            "likes": 50,
            "url": "https://www.facebook.com/efectococuyo/posts/fb_103",
        },
        {
            "post_id": "fb_104_excluded",
            "page_name": "Efecto Cocuyo",
            "page_url": "https://www.facebook.com/efectococuyo",
            "page_followers": 185000,
            "date_posted": "2026-11-12T12:00:00Z",
            "content": "Radio Rumbos descartar_esto",
            "likes": 5,
            "url": "https://www.facebook.com/efectococuyo/posts/fb_104",
        },
        {
            "post_id": "fb_105_old",
            "page_name": "Efecto Cocuyo",
            "page_url": "https://www.facebook.com/efectococuyo",
            "page_followers": 185000,
            "date_posted": "2026-10-20T12:00:00Z",
            "content": "Radio Rumbos fuera de ventana",
            "likes": 5,
            "url": "https://www.facebook.com/efectococuyo/posts/fb_105",
        },
    ]

    poll_count = {"n": 0}

    def _mock_bd_http(
        _key: str,
        method: str,
        path: str,
        params: dict[str, Any] | None = None,
        body: Any = None,
    ) -> tuple[Any, int]:
        if method == "POST" and path == "/datasets/v3/trigger":
            assert params and params.get("dataset_id") == FB_POSTS_DATASET_ID
            assert isinstance(body, list) and len(body) == 2
            return {"snapshot_id": "snap_mock_001"}, 200
        if method == "GET" and path == "/datasets/v3/progress/snap_mock_001":
            poll_count["n"] += 1
            return {"status": "running" if poll_count["n"] == 1 else "ready"}, 200
        if method == "GET" and path == "/datasets/v3/snapshot/snap_mock_001":
            return mock_snapshot_records, 200
        raise AssertionError(f"Unexpected mock Bright Data call: {method} {path}")

    prev_key = os.environ.get("BRIGHTDATA_KEY")
    os.environ["BRIGHTDATA_KEY"] = "test-placeholder-only"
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
            _requester=_mock_bd_http,
            _poll_interval=0,
        )
    finally:
        if prev_key is None:
            os.environ.pop("BRIGHTDATA_KEY", None)
        else:
            os.environ["BRIGHTDATA_KEY"] = prev_key

    assert len(mentions) == 2, f"Expected 2 mentions, got {len(mentions)}"
    assert mentions[0].canal == "Facebook"
    assert mentions[0].fuente_tipo == "Red social"
    assert mentions[0].fuente == "Efecto Cocuyo"
    assert mentions[0].alcance == 14200
    assert mentions[0].interacciones == 577
    assert mentions[1].fuente == "Cuenta pública"  # private citizen sanitized
    assert poll_count["n"] == 2
    assert abs(live_cfg.spend.spent_usd - 0.005) < 1e-6
    assert len(live_cfg.spend.ledger) == 1
    row = mentions[0].to_db_row(mock_ctx.campana_id)
    assert row["canal"] == "Facebook" and row["fuente_tipo"] == "Red social"
    print(f"facebook self-test OK: {len(mentions)} mentions, spend=${live_cfg.spend.spent_usd:.4f}")
