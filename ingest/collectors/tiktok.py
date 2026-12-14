"""TikTok live collector via EnsembleData REST API (Python stdlib only)."""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from ingest.env import get_env
from ingest.models import CampaignContext, MentionRecord, RunConfig, SpendGuard
from ingest.text_utils import (
    clean_whitespace,
    es_cuenta_publica,
    fold,
    iso_utc,
    sanitize_fuente,
)

BASE_URL = "https://ensembledata.com/apis"
UNIT_USD = 0.00133  # ensembledata_unit_cost_usd
DEFAULT_TIMEOUT = 60
MAX_RETRIES = 2
MAX_PAGES_UNLIMITED = 50
USER_AGENT = "la-iguana-ingest/1.0"

Fetcher = Callable[[str, dict[str, Any], str], tuple[dict[str, Any], int]]


class _EDRequestError(RuntimeError):
    """Raised on EnsembleData HTTP/network errors without exposing credentials."""


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_units(raw: Any) -> int:
    try:
        return max(0, int(raw or 0))
    except (TypeError, ValueError):
        return 0


def _ed_get(
    endpoint: str,
    params: dict[str, Any],
    token: str,
    *,
    timeout: int = DEFAULT_TIMEOUT,
    max_retries: int = MAX_RETRIES,
) -> tuple[dict[str, Any], int]:
    """Perform a GET request against EnsembleData without ever exposing the token."""
    clean_params = {k: v for k, v in params.items() if v is not None and v != ""}
    query = urllib.parse.urlencode({"token": token, **clean_params})
    url = f"{BASE_URL}{endpoint}?{query}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})

    last_err: Exception | None = None
    for attempt in range(max_retries):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                units = _parse_units(resp.headers.get("units_charged"))
                payload = json.loads(resp.read().decode("utf-8"))
                if not isinstance(payload, dict):
                    return {}, units
                return payload, units
        except urllib.error.HTTPError as exc:
            units = _parse_units(exc.headers.get("units_charged") if exc.headers else None)
            try:
                body = json.loads(exc.read().decode("utf-8"))
            except Exception:
                body = {}
            if isinstance(body, dict) and "data" in body:
                return body, units
            detail = body.get("detail") if isinstance(body, dict) else ""
            raise _EDRequestError(
                f"EnsembleData HTTP {exc.code} on {endpoint}: {str(detail)[:120]}"
            ) from None
        except urllib.error.URLError as exc:
            last_err = _EDRequestError(f"EnsembleData network error on {endpoint}: {exc.reason}")
            if attempt < max_retries - 1:
                time.sleep(1.0 * (attempt + 1))
                continue
            raise last_err from None
    raise last_err or _EDRequestError(f"EnsembleData request failed on {endpoint}")


def _keyword_period(since_utc: datetime, until_utc: datetime) -> str:
    days = max(1.0, (until_utc - since_utc).total_seconds() / 86400.0)
    if days <= 1.0:
        return "1"
    if days <= 7.0:
        return "7"
    if days <= 30.0:
        return "30"
    if days <= 90.0:
        return "90"
    return "180"


def _extract_page_items_and_cursor(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], Any]:
    """Handle both top-level {data: [...], nextCursor} and nested {data: {data: [...], nextCursor}}."""
    raw_data = payload.get("data")
    if isinstance(raw_data, list):
        return raw_data, payload.get("nextCursor")
    if isinstance(raw_data, dict):
        items = raw_data.get("data")
        if isinstance(items, list):
            return items, raw_data.get("nextCursor") or payload.get("nextCursor")
    return [], None


def _matches_exclusion(text: str, folded_exclusions: list[str]) -> bool:
    if not folded_exclusions:
        return False
    ftext = fold(text)
    return any(ex in ftext for ex in folded_exclusions)


def _int_or_none(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _aweme_to_record(
    item: dict[str, Any],
    *,
    since_utc: datetime,
    until_utc: datetime,
    tracked_handles: set[str],
    folded_exclusions: list[str],
    source: str,
    source_query: str,
    fallback_author: str = "",
) -> tuple[str, MentionRecord] | None:
    aweme = item.get("aweme_info") if isinstance(item.get("aweme_info"), dict) else item
    if not isinstance(aweme, dict):
        return None

    aweme_id = str(aweme.get("aweme_id") or "").strip()
    create_time = aweme.get("create_time")
    if not aweme_id or not create_time:
        return None

    try:
        pub_dt = datetime.fromtimestamp(int(create_time), tz=timezone.utc)
    except (TypeError, ValueError, OSError):
        return None
    if pub_dt < since_utc or pub_dt > until_utc:
        return None

    text = clean_whitespace(aweme.get("desc"))
    if _matches_exclusion(text, folded_exclusions):
        return None

    author_obj = aweme.get("author") if isinstance(aweme.get("author"), dict) else {}
    raw_author = (author_obj.get("unique_id") or fallback_author or "").strip().lstrip("@")
    followers = _int_or_none(author_obj.get("follower_count"))
    is_public = es_cuenta_publica(
        seguida=bool(raw_author and raw_author.lower() in tracked_handles),
        verificada=bool(
            author_obj.get("verification_type")
            or author_obj.get("custom_verify")
            or author_obj.get("enterprise_verify_reason")
        ),
        seguidores=followers,
    )
    fuente = sanitize_fuente(raw_author, is_public_or_media=is_public)

    stats = aweme.get("statistics") if isinstance(aweme.get("statistics"), dict) else {}
    likes = _int_or_none(stats.get("digg_count"))
    comments = _int_or_none(stats.get("comment_count"))
    shares = _int_or_none(stats.get("share_count"))
    views = _int_or_none(stats.get("play_count"))

    interacciones: int | None
    if likes is not None or comments is not None or shares is not None:
        interacciones = (likes or 0) + (comments or 0) + (shares or 0)
    else:
        interacciones = None
    alcance = views if views is not None else followers

    # A personal account's handle stays out of the stored URL too.
    url = (
        f"https://www.tiktok.com/@{raw_author}/video/{aweme_id}"
        if raw_author and is_public
        else f"https://www.tiktok.com/@/video/{aweme_id}"
    )
    titulo = text[:160] if text else f"Video de {fuente} en TikTok"

    record = MentionRecord(
        canal="TikTok",
        fuente=fuente,
        fuente_tipo="Red social",
        titulo=titulo,
        resumen=text,
        url=url,
        publicada_en=iso_utc(pub_dt),
        alcance=alcance,
        interacciones=interacciones,
        seguidores_autor=followers,
        me_gusta=likes,
        comentarios=comments,
        compartidos=shares,
        vistas=views,
        extra={
            "aweme_id": aweme_id,
            "likes": likes,
            "comments": comments,
            "shares": shares,
            "views": views,
            "followers": followers,
            "found_via": [source],
            "source_queries": [source_query],
        },
    )
    return aweme_id, record


def _record_spend(cfg: RunConfig, units: int, detail: str) -> None:
    amount = round(units * UNIT_USD, 6)
    cfg.spend.record("ensembledata", amount, detail=detail)


def _merge_record(existing: MentionRecord, source: str, source_query: str) -> None:
    via = existing.extra.setdefault("found_via", [])
    if source not in via:
        via.append(source)
    queries = existing.extra.setdefault("source_queries", [])
    if source_query not in queries:
        queries.append(source_query)


def collect_tiktok(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    _fetcher: Fetcher | None = None,
) -> list[MentionRecord]:
    """Collect TikTok videos for tracked handles and campaign keywords via EnsembleData."""
    if cfg.dry_run:
        return []

    token = "mock-token" if _fetcher is not None else (get_env("ENSEMBLEDATA_KEY", required=True) or "")
    fetcher = _fetcher or _ed_get

    since_utc = _to_utc(cfg.since)
    until_utc = _to_utc(cfg.until)
    since_ts = int(since_utc.timestamp())
    period = _keyword_period(since_utc, until_utc)

    handles = ctx.handles_for_platform("tiktok")
    tracked_handles = {h.lower() for h in handles}
    folded_exclusions = [fold(ex) for ex in ctx.exclusions() if ex.strip()]

    raw_limit = int(cfg.max_items_per_query)
    max_items: int | None = None if raw_limit <= 0 else raw_limit
    max_pages = (
        MAX_PAGES_UNLIMITED
        if max_items is None
        else max(1, min(10, (max_items + 9) // 10))
    )

    records: dict[str, MentionRecord] = {}
    success_calls = 0
    errors: list[str] = []

    # 1. Videos from tracked TikTok handles
    for handle in handles:
        cursor = 0
        pulled_for_handle = 0
        for _ in range(max_pages):
            if (max_items is not None and pulled_for_handle >= max_items) or not cfg.spend.can_spend(UNIT_USD):
                break
            params: dict[str, Any] = {
                "username": handle.lower().lstrip("@"),
                "depth": 1,
                "oldest_createtime": since_ts,
            }
            if cursor:
                params["start_cursor"] = cursor
            try:
                page_payload, page_units = fetcher("/tt/user/posts", params, token)
                success_calls += 1
            except _EDRequestError as exc:
                errors.append(f"@{handle} user_posts: {exc}")
                break
            _record_spend(cfg, page_units, f"tt user_posts @{handle}")

            items, next_cursor = _extract_page_items_and_cursor(page_payload)
            if not items:
                break

            page_times: list[int] = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                aweme = item.get("aweme_info") if isinstance(item.get("aweme_info"), dict) else item
                ct = aweme.get("create_time") if isinstance(aweme, dict) else None
                if ct:
                    try:
                        page_times.append(int(ct))
                    except (TypeError, ValueError):
                        pass
                res = _aweme_to_record(
                    item,
                    since_utc=since_utc,
                    until_utc=until_utc,
                    tracked_handles=tracked_handles,
                    folded_exclusions=folded_exclusions,
                    source="account",
                    source_query=handle,
                    fallback_author=handle,
                )
                if res is None:
                    continue
                aid, rec = res
                pulled_for_handle += 1
                if aid in records:
                    _merge_record(records[aid], "account", handle)
                else:
                    records[aid] = rec
                if max_items is not None and pulled_for_handle >= max_items:
                    break

            if not isinstance(next_cursor, int) or next_cursor <= cursor:
                break
            if page_times and all(t < since_ts for t in page_times):
                break
            cursor = next_cursor

    # 2. Keyword searches from active campaign keywords
    for keyword in ctx.active_keywords():
        cursor = 0
        pulled_for_kw = 0
        for _ in range(max_pages):
            if (max_items is not None and pulled_for_kw >= max_items) or not cfg.spend.can_spend(UNIT_USD):
                break
            params = {"name": keyword, "period": period}
            if cursor:
                params["cursor"] = cursor
            try:
                page_payload, page_units = fetcher("/tt/keyword/search", params, token)
                success_calls += 1
            except _EDRequestError as exc:
                errors.append(f"keyword {keyword!r}: {exc}")
                break
            _record_spend(cfg, page_units, f"tt keyword_search {keyword}")

            items, next_cursor = _extract_page_items_and_cursor(page_payload)
            if not items:
                break

            page_times = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                aweme = item.get("aweme_info") if isinstance(item.get("aweme_info"), dict) else item
                ct = aweme.get("create_time") if isinstance(aweme, dict) else None
                if ct:
                    try:
                        page_times.append(int(ct))
                    except (TypeError, ValueError):
                        pass
                res = _aweme_to_record(
                    item,
                    since_utc=since_utc,
                    until_utc=until_utc,
                    tracked_handles=tracked_handles,
                    folded_exclusions=folded_exclusions,
                    source="keyword",
                    source_query=keyword,
                )
                if res is None:
                    continue
                aid, rec = res
                pulled_for_kw += 1
                if aid in records:
                    _merge_record(records[aid], "keyword", keyword)
                else:
                    records[aid] = rec
                if max_items is not None and pulled_for_kw >= max_items:
                    break

            if not isinstance(next_cursor, int) or next_cursor <= cursor:
                break
            if page_times and all(t < since_ts for t in page_times):
                break
            cursor = next_cursor

    if success_calls == 0 and errors:
        raise RuntimeError(
            f"EnsembleData TikTok failed on all {len(errors)} requests (first: {errors[0]})"
        )

    out = sorted(records.values(), key=lambda r: r.publicada_en)
    return out


if __name__ == "__main__":
    now = datetime(2026, 11, 20, 18, 0, tzinfo=timezone.utc)
    since = now - timedelta(days=2)
    in_win_ts = int((now - timedelta(hours=4)).timestamp())
    old_ts = int((since - timedelta(hours=6)).timestamp())

    mock_ctx = CampaignContext(
        campana_id="camp-test-tt",
        campana={"nombre": "Test TikTok"},
        figuras=[
            {
                "id": "fig-1",
                "nombre": "Figura Pública",
                "cuentas": [{"red": "TikTok", "usuario": "@figura_tt"}],
            }
        ],
        terminos=[
            {"texto": "Radio Rumbos", "tipo": "Keyword", "activo": True},
            {"texto": "spamword", "tipo": "Exclusión", "activo": True},
        ],
    )

    # Dry-run check
    dry_cfg = RunConfig(
        campana_id="camp-test-tt",
        since=since,
        until=now,
        dry_run=True,
        spend=SpendGuard(max_usd=1.0),
    )
    assert collect_tiktok(mock_ctx, dry_cfg) == []
    assert dry_cfg.spend.spent_usd == 0.0

    # Mocked offline collection check
    def _mock_fetcher(endpoint: str, params: dict[str, Any], _token: str) -> tuple[dict[str, Any], int]:
        if endpoint == "/tt/user/posts":
            return {
                "data": [
                    {
                        "aweme_id": "7400000000000000001",
                        "create_time": in_win_ts,
                        "desc": "Declaraciones en Radio Rumbos #Venezuela",
                        "author": {
                            "unique_id": "figura_tt",
                            "follower_count": 250000,
                            "verification_type": 1,
                        },
                        "statistics": {
                            "digg_count": 1500,
                            "comment_count": 120,
                            "share_count": 80,
                            "play_count": 80000,
                        },
                    },
                    {
                        "aweme_id": "7400000000000000002",
                        "create_time": old_ts,
                        "desc": "Video antiguo fuera de ventana",
                        "author": {"unique_id": "figura_tt"},
                        "statistics": {"digg_count": 10},
                    },
                ],
                "nextCursor": 0,
            }, 2
        if endpoint == "/tt/keyword/search":
            return {
                "data": {
                    "data": [
                        {
                            "aweme_info": {
                                "aweme_id": "7400000000000000001",
                                "create_time": in_win_ts,
                                "desc": "Declaraciones en Radio Rumbos #Venezuela",
                                "author": {"unique_id": "figura_tt", "follower_count": 250000},
                                "statistics": {
                                    "digg_count": 1500,
                                    "comment_count": 120,
                                    "share_count": 80,
                                    "play_count": 80000,
                                },
                            }
                        },
                        {
                            "aweme_info": {
                                "aweme_id": "7400000000000000003",
                                "create_time": in_win_ts,
                                "desc": "Opinión ciudadana sobre Radio Rumbos",
                                "author": {"unique_id": "ciudadano_x", "follower_count": 300},
                                "statistics": {
                                    "digg_count": 25,
                                    "comment_count": 4,
                                    "share_count": 1,
                                    "play_count": 400,
                                },
                            }
                        },
                        {
                            "aweme_info": {
                                "aweme_id": "7400000000000000004",
                                "create_time": in_win_ts,
                                "desc": "Video con spamword excluido",
                                "author": {"unique_id": "bot_1"},
                                "statistics": {"digg_count": 5},
                            }
                        },
                    ],
                    "nextCursor": 0,
                }
            }, 3
        raise AssertionError(f"Unexpected endpoint: {endpoint}")

    live_cfg = RunConfig(
        campana_id="camp-test-tt",
        since=since,
        until=now,
        max_items_per_query=0,
        dry_run=False,
        spend=SpendGuard(max_usd=1.0),
    )
    results = collect_tiktok(mock_ctx, live_cfg, _fetcher=_mock_fetcher)

    assert len(results) == 2, f"Expected 2 records, got {len(results)}"
    by_id = {r.extra["aweme_id"]: r for r in results}
    assert set(by_id.keys()) == {"7400000000000000001", "7400000000000000003"}

    pub_rec = by_id["7400000000000000001"]
    assert pub_rec.canal == "TikTok"
    assert pub_rec.fuente_tipo == "Red social"
    assert pub_rec.fuente == "figura_tt"
    assert pub_rec.interacciones == 1700
    assert pub_rec.alcance == 80000
    assert pub_rec.importancia == "alto"
    assert pub_rec.extra["found_via"] == ["account", "keyword"]

    priv_rec = by_id["7400000000000000003"]
    assert priv_rec.fuente == "Cuenta personal"
    assert priv_rec.interacciones == 30
    assert priv_rec.alcance == 400
    assert priv_rec.importancia == "bajo"
    assert priv_rec.url == "https://www.tiktok.com/@/video/7400000000000000003"
    assert pub_rec.url.startswith("https://www.tiktok.com/@figura_tt/video/")

    assert len(live_cfg.spend.ledger) == 2
    assert live_cfg.spend.spent_usd > 0
    print(f"tiktok self-test OK: {len(results)} mentions, ${live_cfg.spend.spent_usd:.5f} recorded")
