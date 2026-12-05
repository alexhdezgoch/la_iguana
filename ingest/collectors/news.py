"""Google News RSS collector for La Iguana live ingestion."""
from __future__ import annotations

import html
import re
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Callable

from ingest.models import CampaignContext, MentionRecord, RunConfig
from ingest.text_utils import clean_whitespace, fold, iso_utc

GOOGLE_NEWS_RSS_URL = "https://news.google.com/rss/search"
USER_AGENT = "Mozilla/5.0 (compatible; LaIguanaIngest/1.0)"
REQUEST_TIMEOUT_S = 30
REQUEST_SLEEP_S = 0.7
MAX_RETRIES = 2

_HTML_TAG_RE = re.compile(r"<[^>]+>")


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _utc_days_in_window(since_utc: datetime, until_utc: datetime) -> list[str]:
    if until_utc <= since_utc:
        return []
    days: list[str] = []
    cur = since_utc.date()
    end = (until_utc - timedelta(microseconds=1)).date()
    while cur <= end:
        days.append(cur.strftime("%Y-%m-%d"))
        cur += timedelta(days=1)
    return days


def _format_keyword_query(keyword: str, day_str: str) -> str:
    d0 = datetime.strptime(day_str, "%Y-%m-%d")
    d1 = (d0 + timedelta(days=1)).strftime("%Y-%m-%d")
    kw = keyword.strip()
    if (
        '"' not in kw
        and " " in kw
        and not any(op in kw for op in (" OR ", " AND ", " -", ":"))
    ):
        kw = f'"{kw}"'
    return f"{kw} after:{day_str} before:{d1}"


def _strip_html(raw: str | None) -> str:
    if not raw:
        return ""
    unescaped = html.unescape(raw)
    return clean_whitespace(_HTML_TAG_RE.sub(" ", unescaped))


def _fetch_rss(query: str) -> bytes | None:
    url = GOOGLE_NEWS_RSS_URL + "?" + urllib.parse.urlencode(
        {"q": query, "hl": "es-419", "gl": "VE", "ceid": "VE:es-419"}
    )
    for attempt in range(MAX_RETRIES):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_S) as resp:
                return resp.read()
        except Exception:
            if attempt + 1 < MAX_RETRIES:
                time.sleep(2.0)
    return None


def parse_rss_items(xml_bytes: bytes | None) -> list[dict[str, str]]:
    """Parse Google News RSS XML bytes into raw item dicts."""
    if not xml_bytes:
        return []
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        return []
    items: list[dict[str, str]] = []
    for it in root.iter("item"):
        src = it.find("source")
        items.append(
            {
                "title": clean_whitespace(it.findtext("title")),
                "outlet": clean_whitespace(src.text if src is not None else ""),
                "link": clean_whitespace(it.findtext("link")),
                "pubDate": clean_whitespace(it.findtext("pubDate")),
                "description": _strip_html(it.findtext("description")),
            }
        )
    return items


def _clean_title(title: str, outlet: str) -> str:
    suffix = f" - {outlet}"
    if outlet and title.endswith(suffix):
        return title[: -len(suffix)].strip()
    return title


def collect_news(
    ctx: CampaignContext,
    cfg: RunConfig,
    *,
    fetcher: Callable[[str], bytes | None] | None = None,
    sleep_s: float = REQUEST_SLEEP_S,
) -> list[MentionRecord]:
    """Collect digital news mentions from Google News RSS for active keywords."""
    if cfg.dry_run:
        return []

    keywords = ctx.active_keywords()
    if not keywords:
        return []

    since_utc = _to_utc(cfg.since)
    until_utc = _to_utc(cfg.until)
    utc_days = _utc_days_in_window(since_utc, until_utc)
    if not utc_days:
        return []

    exclusions = [fold(e) for e in ctx.exclusions() if e]
    fetch_fn = fetcher or _fetch_rss
    raw_limit = int(cfg.max_items_per_query)
    max_per_query: int | None = None if raw_limit <= 0 else raw_limit

    seen: dict[tuple[str, str], MentionRecord] = {}
    seen_urls: dict[str, tuple[str, str]] = {}

    for kw in keywords:
        kw_count = 0
        for day_str in utc_days:
            if max_per_query is not None and kw_count >= max_per_query:
                break
            full_query = _format_keyword_query(kw, day_str)
            raw_xml = fetch_fn(full_query)
            if sleep_s > 0:
                time.sleep(sleep_s)

            for item in parse_rss_items(raw_xml):
                if max_per_query is not None and kw_count >= max_per_query:
                    break
                pub_raw = item.get("pubDate", "")
                if not pub_raw:
                    continue
                try:
                    dt_utc = _to_utc(parsedate_to_datetime(pub_raw))
                except Exception:
                    continue
                if not (since_utc <= dt_utc < until_utc):
                    continue

                outlet = item.get("outlet") or "Medio digital"
                base_title = _clean_title(item.get("title", ""), item.get("outlet", ""))
                if not base_title:
                    continue

                desc = item.get("description", "")
                haystack = fold(f"{base_title} {outlet} {desc}")
                if exclusions and any(ex in haystack for ex in exclusions):
                    continue

                link = item.get("link", "")
                dedup_key = (fold(base_title).strip(), fold(outlet).strip())
                existing_key = (
                    dedup_key
                    if dedup_key in seen
                    else (seen_urls.get(link) if link else None)
                )
                if existing_key is not None:
                    queries = seen[existing_key].extra.setdefault("queries", [])
                    if kw not in queries:
                        queries.append(kw)
                        queries.sort()
                    continue

                resumen = desc if desc and fold(desc) != fold(item.get("title", "")) else base_title
                rec = MentionRecord(
                    canal="Medio digital",
                    fuente=outlet,
                    fuente_tipo="Medio digital",
                    titulo=base_title,
                    resumen=resumen,
                    url=link,
                    publicada_en=iso_utc(dt_utc),
                    extra={
                        "queries": [kw],
                        "source_platform": "google_news_rss",
                    },
                )
                seen[dedup_key] = rec
                if link:
                    seen_urls[link] = dedup_key
                kw_count += 1

    records = list(seen.values())
    records.sort(key=lambda r: r.publicada_en)
    return records


def _self_test() -> None:
    mock_xml = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Google News Mock</title>
    <item>
      <title>Entrevista exclusiva en Radio Rumbos sobre Venezuela - Efecto Cocuyo</title>
      <link>https://news.google.com/rss/articles/abc1</link>
      <pubDate>Wed, 11 Nov 2026 15:30:00 GMT</pubDate>
      <description>&lt;a href="https://example.com"&gt;Detalle de la entrevista en vivo&lt;/a&gt;</description>
      <source url="https://efectococuyo.com">Efecto Cocuyo</source>
    </item>
    <item>
      <title>Nota fuera de ventana temporal - El Nacional</title>
      <link>https://news.google.com/rss/articles/old1</link>
      <pubDate>Mon, 09 Nov 2026 12:00:00 GMT</pubDate>
      <source url="https://elnacional.com">El Nacional</source>
    </item>
    <item>
      <title>Partido de futbol en Caracas - Lider Deportes</title>
      <link>https://news.google.com/rss/articles/excl1</link>
      <pubDate>Wed, 11 Nov 2026 18:00:00 GMT</pubDate>
      <source url="https://liderendeportes.com">Lider Deportes</source>
    </item>
    <item>
      <title>Entrevista exclusiva en Radio Rumbos sobre Venezuela - Efecto Cocuyo</title>
      <link>https://news.google.com/rss/articles/abc1-dup</link>
      <pubDate>Wed, 11 Nov 2026 15:30:00 GMT</pubDate>
      <source url="https://efectococuyo.com">Efecto Cocuyo</source>
    </item>
  </channel>
</rss>"""

    ctx = CampaignContext(
        campana_id="camp-test",
        campana={"nombre": "Test"},
        terminos=[
            {"texto": "Radio Rumbos", "tipo": "Keyword", "activo": True},
            {"texto": "Entrevista Venezuela", "tipo": "Keyword", "activo": True},
            {"texto": "futbol", "tipo": "Exclusión", "activo": True},
            {"texto": "Inactivo", "tipo": "Keyword", "activo": False},
        ],
    )
    since = datetime(2026, 11, 11, 0, 0, tzinfo=timezone.utc)
    until = datetime(2026, 11, 12, 0, 0, tzinfo=timezone.utc)

    # Dry run returns empty without calling fetcher
    called = False

    def fail_fetcher(_q: str) -> bytes | None:
        nonlocal called
        called = True
        return mock_xml

    dry_cfg = RunConfig(campana_id="camp-test", since=since, until=until, dry_run=True)
    assert collect_news(ctx, dry_cfg, fetcher=fail_fetcher, sleep_s=0) == []
    assert not called

    # Live-mocked run filters window, exclusions, deduplicates, and strips outlet suffix
    queries_seen: list[str] = []

    def mock_fetcher(q: str) -> bytes | None:
        queries_seen.append(q)
        return mock_xml

    cfg = RunConfig(campana_id="camp-test", since=since, until=until, max_items_per_query=0)
    recs = collect_news(ctx, cfg, fetcher=mock_fetcher, sleep_s=0)
    assert len(queries_seen) == 2, f"Expected 2 queries, got {queries_seen}"
    assert len(recs) == 1, f"Expected 1 deduped record, got {len(recs)}"
    r = recs[0]
    assert r.canal == "Medio digital"
    assert r.fuente == "Efecto Cocuyo"
    assert r.fuente_tipo == "Medio digital"
    assert r.titulo == "Entrevista exclusiva en Radio Rumbos sobre Venezuela"
    assert r.resumen == "Detalle de la entrevista en vivo"
    assert r.publicada_en == "2026-11-11T15:30:00+00:00"
    assert r.extra["queries"] == ["Entrevista Venezuela", "Radio Rumbos"]
    row = r.to_db_row("camp-test")
    assert row["canal"] == "Medio digital"
    assert row["fuente"] == "Efecto Cocuyo"
    print(f"news.py self-test OK ({len(recs)} record verified)")


if __name__ == "__main__":
    _self_test()
