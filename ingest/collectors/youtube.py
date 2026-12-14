"""YouTube collector using Apify streamers~youtube-scraper (stdlib only)."""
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
YOUTUBE_ACTOR = "streamers~youtube-scraper"
DEFAULT_RUN_CAP_USD = 0.80
DEFAULT_WAIT_SECONDS = 420
UNLIMITED_MAX_RESULTS = 50
ESTIMATED_USD_PER_RESULT = 0.005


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


def _channel_url(handle: str) -> str:
    clean = handle.strip()
    if clean.startswith(("http://", "https://")):
        return clean
    return f"https://www.youtube.com/@{clean.lstrip('@')}"


def _date_filter_for_window(since: datetime, until: datetime) -> str:
    days = max(0.0, (_as_utc(until) - _as_utc(since)).total_seconds() / 86400.0)
    if days <= 1.5:
        return "today"
    if days <= 7.5:
        return "week"
    if days <= 31.5:
        return "month"
    return "year"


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
        time.sleep(5)
        poll = requester(token, "GET", f"/actor-runs/{run_id}", waitForFinish=30)
        run = poll.get("data", poll) if isinstance(poll, dict) else run

    if run.get("status") in ("RUNNING", "READY"):
        raise TimeoutError(f"Apify run {run_id} still {run.get('status')} after {wait_seconds}s")

    final_resp = requester(token, "GET", f"/actor-runs/{run_id}")
    run = final_resp.get("data", final_resp) if isinstance(final_resp, dict) else run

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
    return items, usd


def _matches_any(folded_text: str, terms: list[str]) -> bool:
    for term in terms:
        ft = fold(term)
        if ft and ft in folded_text:
            return True
    return False


def _is_tracked_channel(
    channel_username: str,
    channel_name: str,
    tracked_handles: set[str],
) -> bool:
    for candidate in (channel_username, channel_name):
        norm = fold(candidate).lstrip("@").strip()
        if norm and norm in tracked_handles:
            return True
    return False


def normalize_youtube_items(
    raw_items: list[dict[str, Any]],
    ctx: CampaignContext,
    cfg: RunConfig,
) -> list[MentionRecord]:
    since_utc = _as_utc(cfg.since)
    until_utc = _as_utc(cfg.until)
    keywords = ctx.active_keywords()
    exclusions = ctx.exclusions()
    tracked_handles = {
        fold(h.rstrip("/").rsplit("/", 1)[-1]).lstrip("@")
        for h in ctx.handles_for_platform("youtube")
        if h
    }

    seen_ids: set[str] = set()
    seen_urls: set[str] = set()
    records: list[MentionRecord] = []

    for v in raw_items:
        vid = str(v.get("id") or "").strip()
        url = str(v.get("url") or "").strip()
        if not url and vid:
            url = f"https://www.youtube.com/watch?v={vid}"
        dedup_key = vid or url
        if not dedup_key or dedup_key in seen_ids or (url and url in seen_urls):
            continue

        dt_utc = _parse_iso_utc(v.get("date"))
        if dt_utc is None or not (since_utc <= dt_utc <= until_utc):
            continue

        title = clean_whitespace(v.get("title"))
        desc = clean_whitespace(v.get("text") or v.get("description"))
        combined_text = f"{title}. {desc}".strip(". ") if (title or desc) else ""
        folded = fold(combined_text)

        if exclusions and _matches_any(folded, exclusions):
            continue

        channel_username = clean_whitespace(v.get("channelUsername"))
        channel_name = clean_whitespace(v.get("channelName"))
        is_official = _is_tracked_channel(channel_username, channel_name, tracked_handles)

        if keywords and not is_official and not _matches_any(folded, keywords):
            continue

        seen_ids.add(dedup_key)
        if url:
            seen_urls.add(url)

        subs = _to_int(v.get("numberOfSubscribers"))
        views = _to_int(v.get("viewCount"))
        likes = _to_int(v.get("likes"))
        comments = _to_int(v.get("commentsCount"))
        interacciones = _sum_ints(likes, comments)
        alcance = views if views is not None else subs

        is_public = es_cuenta_publica(seguida=is_official, seguidores=subs)
        author_raw = channel_name or channel_username
        fuente = sanitize_fuente(author_raw, is_public_or_media=is_public)

        records.append(
            MentionRecord(
                canal="YouTube",
                fuente=fuente,
                fuente_tipo="Video",
                titulo=title[:240],
                resumen=combined_text[:1200],
                url=url,
                publicada_en=iso_utc(dt_utc),
                alcance=alcance,
                interacciones=interacciones,
                seguidores_autor=subs,
                me_gusta=likes,
                comentarios=comments,
                vistas=views,
                extra={
                    "video_id": vid or None,
                    "video_type": v.get("type"),
                    "duration": v.get("duration"),
                    "views": views,
                    "likes": likes,
                    "comments": comments,
                    "subscribers": subs,
                    "is_official": is_official,
                },
            )
        )

    records.sort(key=lambda r: r.publicada_en)
    return records


def collect_youtube(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    _requester: Callable[..., Any] = _apify_request,
) -> list[MentionRecord]:
    """Collect YouTube mentions via Apify streamers~youtube-scraper."""
    handles = ctx.handles_for_platform("youtube")
    # Prefer the main figure names (one query per figure) so Apify finishes cleanly inside timeout.
    fig_names: list[str] = []
    seen_fig: set[str] = set()
    for f in ctx.figuras:
        n = (f.get("nombre") or "").strip()
        if n and n.lower() not in seen_fig:
            seen_fig.add(n.lower())
            fig_names.append(n)
    keywords = fig_names or ctx.active_keywords()
    if not handles and not keywords:
        return []
    if cfg.dry_run:
        return []

    token = get_env("APIFY_API_KEY", required=True)
    assert token is not None

    raw_limit = int(cfg.max_items_per_query)
    base_max_results = UNLIMITED_MAX_RESULTS if raw_limit <= 0 else raw_limit
    raw_items: list[dict[str, Any]] = []

    if handles and cfg.spend.remaining() > 0:
        cap = min(DEFAULT_RUN_CAP_USD, cfg.spend.remaining())
        max_affordable = max(
            1, int(cfg.spend.remaining() / (ESTIMATED_USD_PER_RESULT * len(handles)))
        )
        effective_max = min(base_max_results, max_affordable)
        channel_payload = {
            "startUrls": [{"url": _channel_url(h)} for h in handles],
            "maxResults": effective_max,
            "maxResultsShorts": effective_max,
            "maxResultStreams": effective_max,
            "oldestPostDate": _as_utc(cfg.since).strftime("%Y-%m-%d"),
        }
        items, usd = _run_apify_actor(
            token,
            YOUTUBE_ACTOR,
            channel_payload,
            cap_usd=cap,
            requester=_requester,
        )
        cfg.spend.record("apify", usd, detail=f"youtube channels ({len(handles)})")
        raw_items.extend(items)

    if keywords and cfg.spend.remaining() > 0:
        cap = min(DEFAULT_RUN_CAP_USD, cfg.spend.remaining())
        max_affordable = max(
            1, int(cfg.spend.remaining() / (ESTIMATED_USD_PER_RESULT * len(keywords)))
        )
        effective_max = min(base_max_results, max_affordable)
        search_payload = {
            "searchQueries": keywords,
            "maxResults": effective_max,
            "maxResultsShorts": 0,
            "maxResultStreams": 0,
            "dateFilter": _date_filter_for_window(cfg.since, cfg.until),
            "sortingOrder": "date",
        }
        items, usd = _run_apify_actor(
            token,
            YOUTUBE_ACTOR,
            search_payload,
            cap_usd=cap,
            requester=_requester,
        )
        cfg.spend.record("apify", usd, detail=f"youtube search ({len(keywords)} queries)")
        raw_items.extend(items)

    return normalize_youtube_items(raw_items, ctx, cfg)


if __name__ == "__main__":
    import os
    from ingest.models import SpendGuard

    mock_ctx = CampaignContext(
        campana_id="camp-yt-test",
        campana={"nombre": "Test YouTube"},
        figuras=[
            {
                "id": "fig-1",
                "nombre": "Radio Rumbos",
                "cuentas": [{"red": "YouTube", "usuario": "@rumbos670am"}],
            }
        ],
        terminos=[
            {"texto": "María Corina Machado", "tipo": "Palabra clave", "activo": True},
            {"texto": "spam_excluido", "tipo": "Exclusión", "activo": True},
        ],
    )

    since_dt = datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc)
    until_dt = datetime(2026, 11, 13, 23, 59, tzinfo=timezone.utc)

    # 1. Dry-run must make zero network calls and spend $0
    dry_cfg = RunConfig(
        campana_id=mock_ctx.campana_id,
        since=since_dt,
        until=until_dt,
        max_items_per_query=20,
        dry_run=True,
        spend=SpendGuard(max_usd=5.0),
    )

    def _forbid_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("Network call attempted during dry_run")

    assert collect_youtube(mock_ctx, dry_cfg, _requester=_forbid_call) == []
    assert dry_cfg.spend.spent_usd == 0.0

    # 2. Offline mocked Apify flow
    mock_channel_items = [
        {
            "id": "vid_official_1",
            "title": "Transmisión especial en vivo",
            "text": "Programa matutino de la emisora.",
            "date": "2026-11-11T14:30:00Z",
            "channelUsername": "@rumbos670am",
            "channelName": "Radio Rumbos 670 AM",
            "numberOfSubscribers": 45000,
            "viewCount": 12500,
            "likes": 620,
            "commentsCount": 85,
            "url": "https://www.youtube.com/watch?v=vid_official_1",
            "type": "stream",
            "duration": "01:15:00",
        },
        {
            "id": "vid_out_of_window",
            "title": "Video viejo de María Corina Machado",
            "text": "Fuera de rango",
            "date": "2026-10-01T10:00:00Z",
            "channelUsername": "@rumbos670am",
            "channelName": "Radio Rumbos 670 AM",
            "viewCount": 500,
            "url": "https://www.youtube.com/watch?v=vid_out_of_window",
        },
    ]
    mock_search_items = [
        {
            "id": "vid_citizen_2",
            "title": "Mi opinión sobre María Corina Machado hoy",
            "text": "Análisis ciudadano desde Caracas.",
            "date": "2026-11-12T18:00:00Z",
            "channelUsername": "@juan_perez_privado",
            "channelName": "Juan Pérez",
            "numberOfSubscribers": 120,
            "viewCount": 340,
            "likes": 15,
            "commentsCount": 4,
            "url": "https://www.youtube.com/watch?v=vid_citizen_2",
            "type": "video",
            "duration": "00:05:12",
        },
        {
            "id": "vid_excluded_3",
            "title": "María Corina Machado spam_excluido",
            "text": "Debe ser descartado por exclusión.",
            "date": "2026-11-12T19:00:00Z",
            "channelUsername": "@otro",
            "channelName": "Otro Canal",
            "viewCount": 900,
        },
        # Duplicate of vid_official_1
        mock_channel_items[0],
    ]

    run_counter = {"n": 0}

    def _mock_requester(
        _token: str,
        method: str,
        path: str,
        body: Any = None,
        **_params: Any,
    ) -> Any:
        if method == "POST" and path == f"/acts/{YOUTUBE_ACTOR}/runs":
            run_counter["n"] += 1
            ds_id = "ds_ch" if "startUrls" in (body or {}) else "ds_kw"
            return {
                "data": {
                    "id": f"run_{run_counter['n']}",
                    "status": "SUCCEEDED",
                    "defaultDatasetId": ds_id,
                    "usageTotalUsd": 0.12 if ds_id == "ds_ch" else 0.08,
                }
            }
        if method == "GET" and path.startswith("/actor-runs/"):
            rid = path.rsplit("/", 1)[-1]
            ds_id = "ds_ch" if rid == "run_1" else "ds_kw"
            return {
                "data": {
                    "id": rid,
                    "status": "SUCCEEDED",
                    "defaultDatasetId": ds_id,
                    "usageTotalUsd": 0.12 if ds_id == "ds_ch" else 0.08,
                }
            }
        if method == "GET" and path == "/datasets/ds_ch/items":
            return mock_channel_items
        if method == "GET" and path == "/datasets/ds_kw/items":
            return mock_search_items
        raise AssertionError(f"Unexpected mock request: {method} {path}")

    prev_key = os.environ.get("APIFY_API_KEY")
    os.environ["APIFY_API_KEY"] = "test-placeholder-only"
    try:
        live_cfg = RunConfig(
            campana_id=mock_ctx.campana_id,
            since=since_dt,
            until=until_dt,
            max_items_per_query=20,
            dry_run=False,
            spend=SpendGuard(max_usd=5.0),
        )
        mentions = collect_youtube(mock_ctx, live_cfg, _requester=_mock_requester)
    finally:
        if prev_key is None:
            os.environ.pop("APIFY_API_KEY", None)
        else:
            os.environ["APIFY_API_KEY"] = prev_key

    assert len(mentions) == 2, f"Expected 2 mentions, got {len(mentions)}"
    assert mentions[0].canal == "YouTube"
    assert mentions[0].fuente_tipo == "Video"
    assert mentions[0].fuente == "Radio Rumbos 670 AM"
    assert mentions[0].alcance == 12500
    assert mentions[0].interacciones == 705
    assert mentions[1].fuente == "Cuenta personal"  # private citizen sanitized
    assert abs(live_cfg.spend.spent_usd - 0.20) < 1e-6
    assert len(live_cfg.spend.ledger) == 2
    row = mentions[0].to_db_row(mock_ctx.campana_id)
    assert row["canal"] == "YouTube" and row["fuente_tipo"] == "Video"
    print(f"youtube self-test OK: {len(mentions)} mentions, spend=${live_cfg.spend.spent_usd:.2f}")
