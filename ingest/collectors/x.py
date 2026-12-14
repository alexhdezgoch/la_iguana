"""X (Twitter) collector via twitterapi.io for La Iguana live ingestion."""
from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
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

TWITTERAPI_HOST = "https://api.twitterapi.io"
ADVANCED_SEARCH_PATH = "/twitter/tweet/advanced_search"
API_KEY_ENV = "TWITTERAPI_IO_KEY"
VENDOR_NAME = "twitterapi.io"
# twitterapi.io charges ~$0.15 / 1,000 tweets (~$0.003 per 20-tweet page).
ESTIMATED_COST_PER_PAGE_USD = 0.003
REQUEST_TIMEOUT_S = 30
PAGE_SLEEP_S = 0.3
MAX_RETRIES = 3
MAX_PAGES_UNLIMITED = 200
USER_AGENT = "la-iguana-ingest/1.0"
_NON_RETRYABLE_HTTP = {400, 401, 402, 403, 404}


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_tweet_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return _to_utc(datetime.strptime(raw, "%a %b %d %H:%M:%S %z %Y"))
    except ValueError:
        pass
    try:
        return _to_utc(datetime.fromisoformat(raw.replace("Z", "+00:00")))
    except ValueError:
        return None


def _safe_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _format_search_keyword(keyword: str) -> str:
    kw = keyword.strip()
    if (
        '"' not in kw
        and " " in kw
        and not any(op in kw for op in (" OR ", " AND ", "(", ")", ":"))
    ):
        return f'"{kw}"'
    return kw


def _extract_http_error_detail(raw: str) -> str:
    text = raw.strip()
    if not text:
        return ""
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            for key in ("message", "msg", "detail", "error"):
                val = parsed.get(key)
                if val:
                    return str(val)[:200]
    except Exception:
        pass
    return clean_whitespace(text)[:200]


def _default_requester(api_key: str) -> Callable[[dict[str, str]], dict[str, Any]]:
    def _request(params: dict[str, str]) -> dict[str, Any]:
        url = TWITTERAPI_HOST + ADVANCED_SEARCH_PATH + "?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(
            url,
            headers={
                "X-API-Key": api_key,
                "accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
        last_err = "request failed"
        for attempt in range(MAX_RETRIES):
            try:
                with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_S) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
                    if isinstance(payload, dict) and payload.get("status") == "error":
                        msg = (
                            payload.get("message")
                            or payload.get("msg")
                            or payload.get("detail")
                            or "API returned status=error"
                        )
                        raise RuntimeError(f"{VENDOR_NAME} API error: {str(msg)[:200]}")
                    return payload if isinstance(payload, dict) else {}
            except urllib.error.HTTPError as exc:
                try:
                    raw_body = exc.read().decode("utf-8", errors="replace")
                except Exception:
                    raw_body = ""
                detail = _extract_http_error_detail(raw_body)
                last_err = f"HTTP {exc.code}" + (f": {detail}" if detail else "")
                if exc.code in _NON_RETRYABLE_HTTP:
                    break
                if attempt + 1 < MAX_RETRIES:
                    wait_s = 3.0 * (attempt + 1)
                    if exc.code == 429:
                        retry_after = exc.headers.get("Retry-After") if exc.headers else None
                        try:
                            wait_s = min(10.0, max(1.0, float(retry_after))) if retry_after else 5.0
                        except (TypeError, ValueError):
                            wait_s = 5.0
                    time.sleep(wait_s)
            except RuntimeError:
                raise
            except Exception as exc:
                last_err = f"{type(exc).__name__}: {str(exc)[:160]}".strip(": ")
                if attempt + 1 < MAX_RETRIES:
                    time.sleep(3.0)
        raise RuntimeError(f"{VENDOR_NAME} request error: {last_err}")

    return _request


def _sum_or_none(*vals: int | None) -> int | None:
    parts = [v for v in vals if v is not None]
    return sum(parts) if parts else None


def _is_public_or_tracked(author: dict[str, Any], tracked_handles: set[str]) -> bool:
    handle = clean_whitespace(author.get("userName")).lstrip("@").lower()
    # isBlueVerified is X Premium (paid), not identity: it does not make a poster public.
    return es_cuenta_publica(
        seguida=bool(handle and handle in tracked_handles),
        verificada=bool(author.get("isVerified") or author.get("verified")),
        seguidores=_safe_int(author.get("followers")),
    )


def _tweet_to_record(
    tweet: dict[str, Any],
    dt_utc: datetime,
    tracked_handles: set[str],
    keyword: str,
) -> MentionRecord:
    author = tweet.get("author") or {}
    raw_handle = clean_whitespace(author.get("userName")).lstrip("@")
    is_public = _is_public_or_tracked(author, tracked_handles)
    fuente = sanitize_fuente(raw_handle, is_public_or_media=is_public)

    text = clean_whitespace(tweet.get("text"))
    likes = _safe_int(tweet.get("likeCount"))
    replies = _safe_int(tweet.get("replyCount"))
    retweets = _safe_int(tweet.get("retweetCount"))
    quotes = _safe_int(tweet.get("quoteCount"))
    views = _safe_int(tweet.get("viewCount"))
    followers = _safe_int(author.get("followers"))

    metric_parts = [m for m in (likes, replies, retweets, quotes) if m is not None]
    interacciones = sum(metric_parts) if metric_parts else None
    alcance = views if views is not None else followers

    tid = str(tweet.get("id") or "").strip()
    url = clean_whitespace(tweet.get("url"))
    # x.com/<handle>/status/<id> names the poster: personal accounts get the handle-free form.
    if tid and (not url or not is_public):
        url = f"https://x.com/i/web/status/{tid}"

    return MentionRecord(
        canal="X",
        fuente=fuente,
        fuente_tipo="Red social",
        titulo=text[:140],
        resumen=text,
        url=url,
        publicada_en=iso_utc(dt_utc),
        alcance=alcance,
        interacciones=interacciones,
        seguidores_autor=followers,
        me_gusta=likes,
        comentarios=replies,
        compartidos=_sum_or_none(retweets, quotes),
        vistas=views,
        extra={
            "tweet_id": tid,
            "likes": likes,
            "replies": replies,
            "retweets": retweets,
            "quotes": quotes,
            "views": views,
            "followers": followers,
            "queries": [keyword],
            "source_platform": VENDOR_NAME,
        },
    )


def collect_x(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    requester: Callable[[dict[str, str]], dict[str, Any]] | None = None,
    sleep_s: float = PAGE_SLEEP_S,
) -> list[MentionRecord]:
    """Collect X mentions via twitterapi.io advanced search."""
    if cfg.dry_run:
        return []

    keywords = ctx.active_keywords()
    if not keywords:
        return []

    since_utc = _to_utc(cfg.since)
    until_utc = _to_utc(cfg.until)
    if until_utc <= since_utc:
        return []

    raw_limit = int(cfg.max_items_per_query)
    max_per_query: int | None = None if raw_limit <= 0 else raw_limit

    if requester is None:
        api_key = get_env(API_KEY_ENV, required=True)
        assert api_key is not None
        request_fn = _default_requester(api_key)
    else:
        request_fn = requester

    tracked_handles = {
        h.lower()
        for h in (
            ctx.handles_for_platform("x") + ctx.handles_for_platform("twitter")
        )
    }
    exclusions = [fold(e) for e in ctx.exclusions() if e]

    since_ts = int(since_utc.timestamp())
    until_ts_initial = int(until_utc.timestamp())
    max_pages_per_query = (
        MAX_PAGES_UNLIMITED
        if max_per_query is None
        else max(1, (max_per_query + 19) // 20 + 2)
    )

    seen_records: dict[str, MentionRecord] = {}
    seen_urls: dict[str, str] = {}
    errors: list[str] = []
    success_pages = 0

    for kw in keywords:
        formatted_kw = _format_search_keyword(kw)
        window_until = until_ts_initial
        query_seen_ids: set[str] = set()
        query_count = 0
        pages_fetched = 0
        oldest_ts: int | None = None

        while (
            (max_per_query is None or query_count < max_per_query)
            and pages_fetched < max_pages_per_query
        ):
            q = f"{formatted_kw} lang:es since_time:{since_ts} until_time:{window_until}"
            cursor: str | None = None
            added_in_window = 0

            while (
                (max_per_query is None or query_count < max_per_query)
                and pages_fetched < max_pages_per_query
            ):
                if not cfg.spend.can_spend(ESTIMATED_COST_PER_PAGE_USD):
                    break

                params: dict[str, str] = {"query": q, "queryType": "Latest"}
                if cursor:
                    params["cursor"] = cursor

                try:
                    data = request_fn(params)
                except Exception as exc:
                    msg = f"{kw}: {exc}"
                    errors.append(msg)
                    print(f"[x] {msg}", file=sys.stderr)
                    break

                success_pages += 1
                cfg.spend.record(
                    VENDOR_NAME,
                    ESTIMATED_COST_PER_PAGE_USD,
                    detail=f"advanced_search:{kw}:p{pages_fetched + 1}",
                )

                pages_fetched += 1
                tweets = data.get("tweets") or []
                new_in_page = 0
                page_times: list[int] = []

                for tweet in tweets:
                    if max_per_query is not None and query_count >= max_per_query:
                        break
                    tid = str(tweet.get("id") or "").strip()
                    if not tid or tid in query_seen_ids:
                        continue
                    query_seen_ids.add(tid)
                    new_in_page += 1

                    dt_utc = _parse_tweet_dt(tweet.get("createdAt"))
                    if dt_utc is None:
                        continue
                    ts_val = int(dt_utc.timestamp())
                    page_times.append(ts_val)
                    if oldest_ts is None or ts_val < oldest_ts:
                        oldest_ts = ts_val

                    if not (since_utc <= dt_utc < until_utc):
                        continue

                    text = clean_whitespace(tweet.get("text"))
                    if not text:
                        continue
                    if exclusions and any(ex in fold(text) for ex in exclusions):
                        continue

                    raw_url = clean_whitespace(tweet.get("url"))
                    resolved_url = raw_url or f"https://x.com/i/web/status/{tid}"
                    existing_key = (
                        tid
                        if tid in seen_records
                        else seen_urls.get(resolved_url)
                    )
                    if existing_key is not None:
                        queries = seen_records[existing_key].extra.setdefault("queries", [])
                        if kw not in queries:
                            queries.append(kw)
                            queries.sort()
                    else:
                        rec = _tweet_to_record(
                            tweet, dt_utc, tracked_handles, kw
                        )
                        seen_records[tid] = rec
                        if rec.url:
                            seen_urls[rec.url] = tid
                    query_count += 1
                    added_in_window += 1

                cursor = data.get("next_cursor")
                if (
                    not data.get("has_next_page")
                    or not cursor
                    or new_in_page == 0
                    or (page_times and all(t < since_ts for t in page_times))
                ):
                    break
                if sleep_s > 0:
                    time.sleep(sleep_s)

            if (
                not cfg.spend.can_spend(ESTIMATED_COST_PER_PAGE_USD)
                or added_in_window == 0
                or oldest_ts is None
                or oldest_ts <= since_ts
            ):
                break
            next_until = oldest_ts + 1
            if next_until >= window_until:
                break
            window_until = next_until

    if success_pages == 0 and errors:
        raise RuntimeError(
            f"{VENDOR_NAME} failed on all {len(errors)} queries (first: {errors[0]})"
        )

    records = list(seen_records.values())
    records.sort(key=lambda r: r.publicada_en)
    return records


def _self_test() -> None:
    mock_pages: list[dict[str, Any]] = [
        {
            "tweets": [
                {
                    "id": "1001",
                    "text": "Entrevista con Radio Rumbos hoy en vivo",
                    "createdAt": "Wed Nov 11 16:00:00 +0000 2026",
                    "url": "https://x.com/MariaCorinaYA/status/1001",
                    "likeCount": 1200,
                    "replyCount": 150,
                    "retweetCount": 400,
                    "quoteCount": 50,
                    "viewCount": 60000,
                    "author": {
                        "userName": "MariaCorinaYA",
                        "isBlueVerified": False,
                        "followers": 2000,
                    },
                },
                {
                    "id": "1002",
                    "text": "Escuchando Radio Rumbos desde mi casa",
                    "createdAt": "Wed Nov 11 16:10:00 +0000 2026",
                    "url": "https://x.com/ciudadano_privado/status/1002",
                    "likeCount": 5,
                    "replyCount": 1,
                    "retweetCount": 0,
                    "viewCount": 120,
                    "author": {
                        "userName": "ciudadano_privado",
                        "isBlueVerified": False,
                        "followers": 340,
                    },
                },
                {
                    "id": "1003",
                    "text": "Cobertura verificada de Radio Rumbos",
                    "createdAt": "Wed Nov 11 16:20:00 +0000 2026",
                    "url": "https://x.com/MedioVerificado/status/1003",
                    "likeCount": 250,
                    "replyCount": 20,
                    "retweetCount": 80,
                    "viewCount": 12000,
                    "author": {
                        "userName": "MedioVerificado",
                        "isBlueVerified": True,
                        "followers": 4500,
                    },
                },
                {
                    "id": "1004",
                    "text": "Promo de apuestas futbol gratis",
                    "createdAt": "Wed Nov 11 16:25:00 +0000 2026",
                    "author": {"userName": "spammer", "followers": 10},
                },
                {
                    "id": "1005",
                    "text": "Tweet fuera de ventana",
                    "createdAt": "Mon Nov 09 10:00:00 +0000 2026",
                    "author": {"userName": "old_user", "followers": 10},
                },
            ],
            "has_next_page": False,
            "next_cursor": None,
        }
    ]

    ctx = CampaignContext(
        campana_id="camp-test",
        campana={"nombre": "Test"},
        figuras=[
            {
                "nombre": "María Corina Machado",
                "cuentas": [{"red": "X", "usuario": "@MariaCorinaYA"}],
            }
        ],
        terminos=[
            {"texto": "Radio Rumbos", "tipo": "Keyword", "activo": True},
            {"texto": "futbol", "tipo": "Exclusión", "activo": True},
        ],
    )
    since = datetime(2026, 11, 11, 0, 0, tzinfo=timezone.utc)
    until = datetime(2026, 11, 12, 0, 0, tzinfo=timezone.utc)

    # Dry run must make zero requests and spend $0
    calls: list[dict[str, str]] = []

    def mock_requester(params: dict[str, str]) -> dict[str, Any]:
        calls.append(params)
        return mock_pages[0]

    dry_cfg = RunConfig(campana_id="camp-test", since=since, until=until, dry_run=True)
    assert collect_x(ctx, dry_cfg, requester=mock_requester, sleep_s=0) == []
    assert len(calls) == 0
    assert dry_cfg.spend.spent_usd == 0.0

    # Normal run with mock requester
    spend = SpendGuard(max_usd=1.0)
    cfg = RunConfig(
        campana_id="camp-test",
        since=since,
        until=until,
        max_items_per_query=10,
        spend=spend,
    )
    recs = collect_x(ctx, cfg, requester=mock_requester, sleep_s=0)
    assert len(calls) == 1
    assert spend.spent_usd > 0
    assert spend.ledger[0]["vendor"] == "twitterapi.io"
    assert len(recs) == 3, f"Expected 3 records, got {len(recs)}"

    by_id = {r.extra["tweet_id"]: r for r in recs}
    # Tracked figura keeps handle
    assert by_id["1001"].canal == "X"
    assert by_id["1001"].fuente == "MariaCorinaYA"
    assert by_id["1001"].fuente_tipo == "Red social"
    assert by_id["1001"].interacciones == 1800
    assert by_id["1001"].alcance == 60000
    assert by_id["1001"].importancia == "alto"

    # Private citizen handle is anonymized
    assert by_id["1002"].fuente == "Cuenta personal"
    assert by_id["1002"].importancia == "bajo"

    assert by_id["1002"].url == "https://x.com/i/web/status/1002"  # no handle in the link either
    assert by_id["1002"].seguidores_autor == 340 and by_id["1002"].vistas == 120  # numbers are kept

    # X Premium's paid blue check does not make a small account public
    assert by_id["1003"].fuente == "Cuenta personal"
    assert by_id["1003"].importancia == "medio"
    assert by_id["1003"].impacto == 12000 + 10 * (250 + 2 * 20 + 3 * 80)
    assert by_id["1001"].url == "https://x.com/MariaCorinaYA/status/1001"

    # Respects max_items_per_query when > 0
    small_cfg = RunConfig(
        campana_id="camp-test",
        since=since,
        until=until,
        max_items_per_query=2,
        spend=SpendGuard(max_usd=1.0),
    )
    small_recs = collect_x(ctx, small_cfg, requester=mock_requester, sleep_s=0)
    assert len(small_recs) == 2

    # Unlimited mode (max_items_per_query=0) returns all in-window matches
    unlimited_cfg = RunConfig(
        campana_id="camp-test",
        since=since,
        until=until,
        max_items_per_query=0,
        spend=SpendGuard(max_usd=1.0),
    )
    unlimited_recs = collect_x(ctx, unlimited_cfg, requester=mock_requester, sleep_s=0)
    assert len(unlimited_recs) == 3, f"Expected 3 unlimited records, got {len(unlimited_recs)}"

    # Total failure must surface RuntimeError and record $0 spend
    fail_cfg = RunConfig(
        campana_id="camp-test",
        since=since,
        until=until,
        max_items_per_query=10,
        spend=SpendGuard(max_usd=1.0),
    )

    def failing_requester(_params: dict[str, str]) -> dict[str, Any]:
        raise RuntimeError("twitterapi.io request error: HTTP 403: forbidden")

    try:
        collect_x(ctx, fail_cfg, requester=failing_requester, sleep_s=0)
        raise AssertionError("Expected RuntimeError when all X queries fail")
    except RuntimeError as exc:
        assert "HTTP 403" in str(exc)
    assert fail_cfg.spend.spent_usd == 0.0

    print(f"x.py self-test OK ({len(recs)} records verified, spend=${spend.spent_usd:.4f})")


if __name__ == "__main__":
    _self_test()
