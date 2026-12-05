"""Text, date, and privacy helpers shared across collectors and workers."""
from __future__ import annotations

import re
import unicodedata
import urllib.parse
from datetime import datetime, timezone

_HOST_ALIASES: dict[str, str] = {
    "twitter.com": "x.com",
    "mobile.twitter.com": "x.com",
    "m.twitter.com": "x.com",
    "www.twitter.com": "x.com",
    "m.facebook.com": "www.facebook.com",
    "mbasic.facebook.com": "www.facebook.com",
    "m.youtube.com": "www.youtube.com",
}

_TRACKING_PARAMS: frozenset[str] = frozenset(
    {
        "fbclid",
        "gclid",
        "igshid",
        "s",
        "t",
        "ref_src",
        "ref_url",
        "si",
        "feature",
        "pp",
    }
)


def canonical_url(url: str | None) -> str | None:
    """Normalize a mention URL for cross-run deduplication."""
    if not url:
        return None
    raw = url.strip()
    if not raw:
        return None
    parts = urllib.parse.urlsplit(raw)
    if not parts.scheme or not parts.netloc:
        return raw

    scheme = parts.scheme.lower()
    host = (parts.hostname or "").lower()
    host = _HOST_ALIASES.get(host, host)
    port = parts.port
    if port and not ((scheme == "http" and port == 80) or (scheme == "https" and port == 443)):
        netloc = f"{host}:{port}"
    else:
        netloc = host

    path = parts.path
    if path and path != "/":
        path = path.rstrip("/") or "/"

    filtered_qs = sorted(
        (k, v)
        for k, v in urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
        if not k.lower().startswith("utm_") and k.lower() not in _TRACKING_PARAMS
    )
    query = urllib.parse.urlencode(filtered_qs)
    return urllib.parse.urlunsplit((scheme, netloc, path, query, ""))


def fold(text: str | None) -> str:
    """Lowercase ASCII-folded text for accent-insensitive matching."""
    norm = unicodedata.normalize("NFD", (text or "").lower())
    return "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")


def iso_utc(dt: datetime) -> str:
    """Format an aware datetime as ISO-8601 UTC."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def clean_whitespace(text: str | None) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def sanitize_fuente(author: str | None, is_public_or_media: bool = False) -> str:
    """Respect La Iguana privacy rule: never store private citizen handles in fuente."""
    clean = clean_whitespace(author).lstrip("@")
    if is_public_or_media and clean:
        return clean
    return "Cuenta pública"


def estimate_importancia(interacciones: int | None, alcance: int | None) -> str:
    inter = interacciones or 0
    reach = alcance or 0
    if inter >= 1000 or reach >= 50000:
        return "alto"
    if inter >= 100 or reach >= 5000:
        return "medio"
    return "bajo"
