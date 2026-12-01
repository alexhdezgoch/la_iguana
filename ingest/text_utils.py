"""Text, date, and privacy helpers shared across collectors and workers."""
from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone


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
