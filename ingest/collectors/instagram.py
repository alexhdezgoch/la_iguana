"""Instagram live collector via EnsembleData REST API (Python stdlib only)."""
from __future__ import annotations

import json
import re
import sys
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
MAX_HANDLE_PAGES_DEFAULT = 2
MAX_HANDLE_PAGES_CAP = 4
MAX_HASHTAG_QUERIES = 5
MAX_HASHTAG_PAGES = 2
USER_AGENT = "la-iguana-ingest/1.0"

_POST_TYPES = {
    "GraphSidecar": "carousel",
    "GraphImage": "photo",
    "GraphVideo": "reel",
}

Fetcher = Callable[[str, dict[str, Any], str], tuple[dict[str, Any], int]]


class _EDRequestError(RuntimeError):
    """Raised on EnsembleData HTTP/network errors without exposing credentials."""


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


_TRANSIENT_HTTP = {429, 495, 500, 502, 503, 504}
_DATA_PAYLOAD_KEYS = ("posts", "top_posts", "recent_posts", "pk", "id")


def _has_usable_ed_data(body: Any) -> bool:
    if not isinstance(body, dict):
        return False
    data = body.get("data")
    if not isinstance(data, dict):
        return False
    return any(bool(data.get(k)) for k in _DATA_PAYLOAD_KEYS)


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
                if payload.get("data") is None and payload.get("detail"):
                    raise _EDRequestError(
                        f"EnsembleData error on {endpoint}: {str(payload.get('detail'))[:160]}"
                    )
                return payload, units
        except urllib.error.HTTPError as exc:
            units = _parse_units(exc.headers.get("units_charged") if exc.headers else None)
            try:
                raw_body = exc.read().decode("utf-8", errors="replace")
            except Exception:
                raw_body = ""
            try:
                body = json.loads(raw_body)
            except Exception:
                body = {}
            if _has_usable_ed_data(body):
                return body, units
            detail = ""
            if isinstance(body, dict):
                detail = str(body.get("detail") or body.get("message") or body.get("error") or "")
            if not detail:
                detail = clean_whitespace(raw_body)
            last_err = _EDRequestError(
                f"EnsembleData HTTP {exc.code} on {endpoint}: {detail[:160]}"
            )
            if exc.code in _TRANSIENT_HTTP and attempt < max_retries - 1:
                time.sleep(1.5 * (attempt + 1))
                continue
            raise last_err from None
        except urllib.error.URLError as exc:
            last_err = _EDRequestError(f"EnsembleData network error on {endpoint}: {exc.reason}")
            if attempt < max_retries - 1:
                time.sleep(1.0 * (attempt + 1))
                continue
            raise last_err from None
    raise last_err or _EDRequestError(f"EnsembleData request failed on {endpoint}")


def _parse_units(raw: Any) -> int:
    try:
        return max(0, int(raw or 0))
    except (TypeError, ValueError):
        return 0


def _caption_of(node: dict[str, Any]) -> str:
    edges = ((node.get("edge_media_to_caption") or {}).get("edges")) or []
    if edges and isinstance(edges[0], dict):
        text = ((edges[0].get("node") or {}).get("text")) or ""
        if text:
            return clean_whitespace(text)
    if isinstance(node.get("caption"), dict):
        return clean_whitespace(node["caption"].get("text"))
    return clean_whitespace(node.get("caption") if isinstance(node.get("caption"), str) else "")


def _count_of(node: dict[str, Any], *keys: str) -> int | None:
    for key in keys:
        val = node.get(key)
        if isinstance(val, dict) and isinstance(val.get("count"), int):
            return val["count"]
        if isinstance(val, int):
            return val
    return None


def _hashtag_slug(keyword: str) -> str:
    return re.sub(r"[^a-z0-9_]", "", fold(keyword).lstrip("#"))


def _matches_exclusion(text: str, folded_exclusions: list[str]) -> bool:
    if not folded_exclusions:
        return False
    ftext = fold(text)
    return any(ex in ftext for ex in folded_exclusions)


def _node_to_record(
    node: dict[str, Any],
    *,
    since_utc: datetime,
    until_utc: datetime,
    tracked_handles: set[str],
    folded_exclusions: list[str],
    source: str,
    source_query: str,
    fallback_author: str = "",
) -> tuple[str, MentionRecord] | None:
    shortcode = (node.get("shortcode") or node.get("code") or "").strip()
    ts = node.get("taken_at_timestamp") or node.get("taken_at")
    if not shortcode or not ts:
        return None
    try:
        pub_dt = datetime.fromtimestamp(int(ts), tz=timezone.utc)
    except (TypeError, ValueError, OSError):
        return None
    if pub_dt < since_utc or pub_dt > until_utc:
        return None

    text = _caption_of(node)
    if _matches_exclusion(text, folded_exclusions):
        return None

    owner = node.get("owner") if isinstance(node.get("owner"), dict) else {}
    raw_author = (owner.get("username") or fallback_author or "").strip().lstrip("@")
    followers = _count_of(owner, "edge_followed_by", "follower_count")
    is_public = es_cuenta_publica(
        seguida=bool(raw_author and raw_author.lower() in tracked_handles),
        verificada=bool(owner.get("is_verified")),
        seguidores=followers,
    )
    fuente = sanitize_fuente(raw_author, is_public_or_media=is_public)

    likes = _count_of(node, "edge_media_preview_like", "edge_liked_by", "like_count")
    comments = _count_of(node, "edge_media_to_comment", "comment_count")
    views = _count_of(node, "video_view_count", "video_play_count", "play_count")

    interacciones: int | None
    if likes is not None or comments is not None:
        interacciones = (likes or 0) + (comments or 0)
    else:
        interacciones = None
    alcance = views if views is not None else None

    typename = node.get("__typename") or ""
    post_type = _POST_TYPES.get(typename, typename.lower() or "post")
    titulo = text[:160] if text else f"Publicación de {fuente} en Instagram"

    record = MentionRecord(
        canal="Instagram",
        fuente=fuente,
        fuente_tipo="Red social",
        titulo=titulo,
        resumen=text,
        url=f"https://www.instagram.com/p/{shortcode}/",
        publicada_en=iso_utc(pub_dt),
        alcance=alcance,
        interacciones=interacciones,
        seguidores_autor=followers,
        me_gusta=likes,
        comentarios=comments,
        vistas=views,
        extra={
            "shortcode": shortcode,
            "post_type": post_type,
            "likes": likes,
            "comments": comments,
            "views": views,
            "found_via": [source],
            "source_queries": [source_query],
        },
    )
    return shortcode, record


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


def collect_instagram(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    _fetcher: Fetcher | None = None,
) -> list[MentionRecord]:
    """Collect Instagram posts for tracked handles and campaign hashtags via EnsembleData."""
    if cfg.dry_run:
        return []

    token = "mock-token" if _fetcher is not None else (get_env("ENSEMBLEDATA_KEY", required=True) or "")
    fetcher = _fetcher or _ed_get

    since_utc = _to_utc(cfg.since)
    until_utc = _to_utc(cfg.until)
    since_ts = int(since_utc.timestamp())

    handles = ctx.handles_for_platform("instagram")
    tracked_handles = {h.lower() for h in handles}
    folded_exclusions = [fold(ex) for ex in ctx.exclusions() if ex.strip()]

    raw_limit = int(cfg.max_items_per_query)
    max_items: int | None = None if raw_limit <= 0 else raw_limit
    base_handle_pages = (
        MAX_HANDLE_PAGES_DEFAULT
        if max_items is None
        else max(1, min(MAX_HANDLE_PAGES_CAP, (max_items + 9) // 10))
    )
    max_handle_loop = MAX_HANDLE_PAGES_CAP if max_items is None else base_handle_pages
    hashtag_max_pages = (
        MAX_HASHTAG_PAGES
        if max_items is None
        else max(1, min(MAX_HASHTAG_PAGES, (max_items + 9) // 10))
    )

    records: dict[str, MentionRecord] = {}
    errors: list[str] = []
    success_calls = 0

    # 1. Account posts for each tracked Instagram handle
    for handle in handles:
        if not cfg.spend.can_spend(UNIT_USD):
            break
        try:
            info_payload, info_units = fetcher(
                "/instagram/user/info",
                {"username": handle.lower()},
                token,
            )
        except _EDRequestError as exc:
            msg = f"@{handle} user_info: {exc}"
            errors.append(msg)
            print(f"[instagram] {msg}", file=sys.stderr)
            continue
        _record_spend(cfg, info_units, f"ig user_info @{handle}")

        user_data = info_payload.get("data") if isinstance(info_payload.get("data"), dict) else {}
        if user_data:
            success_calls += 1
        uid = str(user_data.get("pk") or user_data.get("id") or "")
        if not uid.isdigit():
            continue

        cursor = ""
        seen_cursors: set[str] = set()
        pulled_for_handle = 0
        for page_idx in range(max_handle_loop):
            if (max_items is not None and pulled_for_handle >= max_items) or not cfg.spend.can_spend(UNIT_USD):
                break
            params: dict[str, Any] = {
                "user_id": int(uid),
                "depth": 1,
                "oldest_timestamp": since_ts,
            }
            if cursor:
                params["start_cursor"] = cursor
            try:
                page_payload, page_units = fetcher("/instagram/user/posts", params, token)
            except _EDRequestError as exc:
                msg = f"@{handle} user_posts: {exc}"
                errors.append(msg)
                print(f"[instagram] {msg}", file=sys.stderr)
                break
            _record_spend(cfg, page_units, f"ig user_posts @{handle}")

            data = page_payload.get("data") if isinstance(page_payload.get("data"), dict) else {}
            if isinstance(page_payload.get("data"), dict):
                success_calls += 1
            posts = data.get("posts") or []
            if not posts:
                break

            page_times: list[int] = []
            for item in posts:
                node = item.get("node") if isinstance(item, dict) and isinstance(item.get("node"), dict) else item
                if not isinstance(node, dict):
                    continue
                ts = node.get("taken_at_timestamp") or node.get("taken_at")
                if ts:
                    try:
                        page_times.append(int(ts))
                    except (TypeError, ValueError):
                        pass
                res = _node_to_record(
                    node,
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
                code, rec = res
                pulled_for_handle += 1
                if code in records:
                    _merge_record(records[code], "account", handle)
                else:
                    records[code] = rec
                if max_items is not None and pulled_for_handle >= max_items:
                    break

            next_cursor = data.get("last_cursor") or ""
            tail_past_since = (
                len(page_times) >= 4 and all(t < since_ts for t in page_times[-3:])
            )
            all_past_since = bool(page_times) and all(t < since_ts for t in page_times)
            has_more_recent = bool(page_times) and page_times[-1] >= since_ts
            if (
                not next_cursor
                or next_cursor in seen_cursors
                or all_past_since
                or tail_past_since
                or (page_idx + 1 >= base_handle_pages and not has_more_recent)
            ):
                break
            seen_cursors.add(next_cursor)
            cursor = next_cursor

    # 2. Hashtag searches only when no tracked Instagram handles are configured
    if not handles:
        seen_slugs: set[str] = set()
        for keyword in ctx.active_keywords():
            if len(seen_slugs) >= MAX_HASHTAG_QUERIES:
                break
            slug = _hashtag_slug(keyword)
            if not slug or slug in seen_slugs:
                continue
            seen_slugs.add(slug)

            cursor = ""
            seen_cursors = set()
            pulled_for_tag = 0
            for _ in range(hashtag_max_pages):
                if (max_items is not None and pulled_for_tag >= max_items) or not cfg.spend.can_spend(UNIT_USD):
                    break
                params = {"name": slug}
                if cursor:
                    params["cursor"] = cursor
                try:
                    page_payload, page_units = fetcher("/instagram/hashtag/posts", params, token)
                except _EDRequestError as exc:
                    msg = f"#{slug} hashtag_posts: {exc}"
                    errors.append(msg)
                    print(f"[instagram] {msg}", file=sys.stderr)
                    break
                _record_spend(cfg, page_units, f"ig hashtag #{slug}")

                data = page_payload.get("data") if isinstance(page_payload.get("data"), dict) else {}
                if isinstance(page_payload.get("data"), dict):
                    success_calls += 1
                top_posts = list(data.get("top_posts") or [])
                recent_posts = list(data.get("recent_posts") or [])
                items = top_posts + recent_posts
                if not items:
                    break

                recent_times: list[int] = []
                for item in recent_posts:
                    node = item.get("node") if isinstance(item, dict) and isinstance(item.get("node"), dict) else item
                    if isinstance(node, dict):
                        ts = node.get("taken_at_timestamp") or node.get("taken_at")
                        if ts:
                            try:
                                recent_times.append(int(ts))
                            except (TypeError, ValueError):
                                pass

                for item in items:
                    node = item.get("node") if isinstance(item, dict) and isinstance(item.get("node"), dict) else item
                    if not isinstance(node, dict):
                        continue
                    res = _node_to_record(
                        node,
                        since_utc=since_utc,
                        until_utc=until_utc,
                        tracked_handles=tracked_handles,
                        folded_exclusions=folded_exclusions,
                        source="hashtag",
                        source_query=f"#{slug}",
                    )
                    if res is None:
                        continue
                    code, rec = res
                    pulled_for_tag += 1
                    if code in records:
                        _merge_record(records[code], "hashtag", f"#{slug}")
                    else:
                        records[code] = rec
                    if max_items is not None and pulled_for_tag >= max_items:
                        break

                next_cursor = data.get("nextCursor") or ""
                if (
                    not next_cursor
                    or next_cursor in seen_cursors
                    or (recent_times and all(t < since_ts for t in recent_times))
                ):
                    break
                seen_cursors.add(next_cursor)
                cursor = next_cursor

    if success_calls == 0 and errors:
        raise RuntimeError(
            f"EnsembleData Instagram failed on all {len(errors)} requests (first: {errors[0]})"
        )

    out = sorted(records.values(), key=lambda r: r.publicada_en)
    return out


if __name__ == "__main__":
    now = datetime(2026, 11, 20, 18, 0, tzinfo=timezone.utc)
    since = now - timedelta(days=2)
    in_win_ts = int((now - timedelta(hours=6)).timestamp())
    old_ts = int((since - timedelta(hours=5)).timestamp())

    mock_ctx = CampaignContext(
        campana_id="camp-test-ig",
        campana={"nombre": "Test IG"},
        figuras=[
            {
                "id": "fig-1",
                "nombre": "Figura Pública",
                "cuentas": [{"red": "Instagram", "usuario": "@figura_oficial"}],
            }
        ],
        terminos=[
            {"texto": "Radio Rumbos", "tipo": "Keyword", "activo": True},
            {"texto": "spamword", "tipo": "Exclusión", "activo": True},
        ],
    )

    # Dry-run check
    dry_cfg = RunConfig(
        campana_id="camp-test-ig",
        since=since,
        until=now,
        dry_run=True,
        spend=SpendGuard(max_usd=1.0),
    )
    assert collect_instagram(mock_ctx, dry_cfg) == []
    assert dry_cfg.spend.spent_usd == 0.0

    # 1. Mocked offline collection WITH handles must skip hashtag searches
    def _mock_handle_fetcher(endpoint: str, params: dict[str, Any], _token: str) -> tuple[dict[str, Any], int]:
        if endpoint == "/instagram/user/info":
            return {"data": {"pk": "123456789", "username": params["username"]}}, 3
        if endpoint == "/instagram/user/posts":
            return {
                "data": {
                    "posts": [
                        {
                            "node": {
                                "shortcode": "ABC123",
                                "taken_at_timestamp": in_win_ts,
                                "__typename": "GraphVideo",
                                "owner": {"username": "figura_oficial", "is_verified": True},
                                "edge_media_to_caption": {
                                    "edges": [{"node": {"text": "Entrevista en Radio Rumbos hoy"}}]
                                },
                                "edge_media_preview_like": {"count": 1200},
                                "edge_media_to_comment": {"count": 85},
                                "video_view_count": 55000,
                            }
                        },
                        {
                            "node": {
                                "shortcode": "OLD999",
                                "taken_at_timestamp": old_ts,
                                "__typename": "GraphImage",
                                "owner": {"username": "figura_oficial"},
                                "edge_media_to_caption": {"edges": [{"node": {"text": "Post viejo"}}]},
                            }
                        },
                    ],
                    "last_cursor": "",
                }
            }, 10
        if endpoint == "/instagram/hashtag/posts":
            raise AssertionError("Hashtag search should be skipped when handles are configured")
        raise AssertionError(f"Unexpected endpoint: {endpoint}")

    live_cfg = RunConfig(
        campana_id="camp-test-ig",
        since=since,
        until=now,
        max_items_per_query=0,
        dry_run=False,
        spend=SpendGuard(max_usd=1.0),
    )
    results = collect_instagram(mock_ctx, live_cfg, _fetcher=_mock_handle_fetcher)

    assert len(results) == 1, f"Expected 1 record, got {len(results)}"
    pub_rec = results[0]
    assert pub_rec.extra["shortcode"] == "ABC123"
    assert pub_rec.canal == "Instagram"
    assert pub_rec.fuente_tipo == "Red social"
    assert pub_rec.fuente == "figura_oficial"
    assert pub_rec.interacciones == 1285
    assert pub_rec.alcance == 55000
    assert pub_rec.importancia == "alto"
    assert pub_rec.extra["found_via"] == ["account"]
    assert len(live_cfg.spend.ledger) == 2
    assert live_cfg.spend.spent_usd > 0

    # 2. Campaign WITHOUT handles falls back to hashtag search, capped to MAX_HASHTAG_QUERIES
    no_handles_ctx = CampaignContext(
        campana_id="camp-test-ig-tags",
        campana={"nombre": "Test IG Hashtags"},
        figuras=[],
        terminos=[
            {"texto": f"Keyword{i}", "tipo": "Keyword", "activo": True}
            for i in range(7)
        ] + [{"texto": "spamword", "tipo": "Exclusión", "activo": True}],
    )
    hashtag_calls: list[str] = []

    def _mock_hashtag_fetcher(endpoint: str, params: dict[str, Any], _token: str) -> tuple[dict[str, Any], int]:
        assert endpoint == "/instagram/hashtag/posts"
        hashtag_calls.append(params["name"])
        return {
            "data": {
                "top_posts": [],
                "recent_posts": [
                    {
                        "node": {
                            "shortcode": "CITIZEN1",
                            "taken_at_timestamp": in_win_ts,
                            "__typename": "GraphImage",
                            "owner": {"username": "vecino_privado", "is_verified": False},
                            "edge_media_to_caption": {
                                "edges": [{"node": {"text": "Escuchando #RadioRumbos en casa"}}]
                            },
                            "edge_media_preview_like": {"count": 40},
                            "edge_media_to_comment": {"count": 5},
                        }
                    },
                    {
                        "node": {
                            "shortcode": "EXCLUDED1",
                            "taken_at_timestamp": in_win_ts,
                            "__typename": "GraphImage",
                            "owner": {"username": "alguien"},
                            "edge_media_to_caption": {
                                "edges": [{"node": {"text": "Contenido con spamword"}}]
                            },
                        }
                    },
                ],
                "nextCursor": "",
            }
        }, 2

    tag_cfg = RunConfig(
        campana_id="camp-test-ig-tags",
        since=since,
        until=now,
        max_items_per_query=10,
        dry_run=False,
        spend=SpendGuard(max_usd=1.0),
    )
    tag_results = collect_instagram(no_handles_ctx, tag_cfg, _fetcher=_mock_hashtag_fetcher)
    assert len(hashtag_calls) == MAX_HASHTAG_QUERIES, f"Expected {MAX_HASHTAG_QUERIES} hashtag calls, got {len(hashtag_calls)}"
    assert len(tag_results) == 1
    priv_rec = tag_results[0]
    assert priv_rec.fuente == "Cuenta personal"
    assert priv_rec.interacciones == 45
    assert priv_rec.importancia == "bajo"

    # Total failure must surface RuntimeError instead of silently returning []
    def _failing_fetcher(endpoint: str, _params: dict[str, Any], _token: str) -> tuple[dict[str, Any], int]:
        raise _EDRequestError(f"EnsembleData HTTP 493 on {endpoint}: out of units")

    fail_cfg = RunConfig(
        campana_id="camp-test-ig",
        since=since,
        until=now,
        max_items_per_query=10,
        dry_run=False,
        spend=SpendGuard(max_usd=1.0),
    )
    try:
        collect_instagram(mock_ctx, fail_cfg, _fetcher=_failing_fetcher)
        raise AssertionError("Expected RuntimeError when all Instagram requests fail")
    except RuntimeError as exc:
        assert "HTTP 493" in str(exc)
    assert fail_cfg.spend.spent_usd == 0.0

    # Null data payload check
    assert not _has_usable_ed_data({"data": None, "detail": "rate limited"})
    assert _has_usable_ed_data({"data": {"recent_posts": [{"node": {}}]}})

    print(f"instagram self-test OK: {len(results)} mentions, ${live_cfg.spend.spent_usd:.5f} recorded")
