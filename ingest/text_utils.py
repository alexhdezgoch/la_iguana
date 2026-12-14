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


# Privacy rule (Alex, Dec 14 2026): a poster is named only when they are a tracked
# figure, a media outlet, or a public figure worth tracking. Everyone else is
# "Cuenta personal" and only their numbers are kept.
CUENTA_PERSONAL = "Cuenta personal"
# Followers (or subscribers) from which an untracked account counts as a public figure.
FIGURA_PUBLICA_MIN_SEGUIDORES = 50_000


def es_cuenta_publica(
    *,
    seguida: bool = False,
    verificada: bool = False,
    seguidores: int | None = None,
) -> bool:
    """True when the poster may be named: tracked account, platform-verified, or big audience.

    `verificada` must be a real identity check (Instagram/TikTok badge, X legacy or
    organization badge), never a paid one such as X Premium's blue check.
    """
    if seguida or verificada:
        return True
    return seguidores is not None and seguidores >= FIGURA_PUBLICA_MIN_SEGUIDORES


def sanitize_fuente(author: str | None, is_public_or_media: bool = False) -> str:
    """Never store a private person's handle in fuente: they become "Cuenta personal"."""
    clean = clean_whitespace(author).lstrip("@")
    if is_public_or_media and clean:
        return clean
    return CUENTA_PERSONAL


# ---------------------------------------------------------------------------
# Impact score. Keep in sync with public.impacto_mencion() in
# supabase/migrations/930_impacto.sql (the backfill and metric refresh use it).
#
#   exposición  = vistas; si no hay, 10 % de los seguidores del autor (alcance
#                 orgánico típico); si no hay, el alcance guardado.
#   interacción = me gusta + 2 × comentarios + 3 × compartidos
#                 (si no hay desglose, las interacciones totales).
#   impacto     = exposición + 10 × interacción, mínimo 1.
#   Sin ningún dato: 5.000 para medios (no hay tráfico por nota) y 100 para redes.
#
# It is linear on purpose: one post seen by 2 M people outweighs 500 posts nobody saw.
# ---------------------------------------------------------------------------
IMPACTO_ALCANCE_ORGANICO = 0.10
IMPACTO_PESO_INTERACCION = 10
IMPACTO_BASE_MEDIO = 5_000
IMPACTO_BASE_RED = 100
IMPACTO_ALTO = 50_000
IMPACTO_MEDIO = 5_000
CANALES_MEDIO = frozenset({"Medio digital", "Radio", "Televisión"})


def _nn(v: object) -> int | None:
    if v is None or isinstance(v, bool):
        return None
    try:
        n = int(float(v))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return max(0, n)


def compute_impacto(
    *,
    canal: str | None = None,
    vistas: object = None,
    seguidores: object = None,
    me_gusta: object = None,
    comentarios: object = None,
    compartidos: object = None,
    alcance: object = None,
    interacciones: object = None,
) -> int:
    v, seg, lk, cm, sh = _nn(vistas), _nn(seguidores), _nn(me_gusta), _nn(comentarios), _nn(compartidos)
    if v is not None:
        exposicion: int | None = v
    elif seg is not None:
        exposicion = int(seg * IMPACTO_ALCANCE_ORGANICO + 0.5)  # half-up, like SQL round()
    else:
        exposicion = _nn(alcance)
    if lk is not None or cm is not None or sh is not None:
        interaccion: int | None = (lk or 0) + 2 * (cm or 0) + 3 * (sh or 0)
    else:
        interaccion = _nn(interacciones)
    if exposicion is None and interaccion is None:
        return IMPACTO_BASE_MEDIO if canal in CANALES_MEDIO else IMPACTO_BASE_RED
    return max(1, (exposicion or 0) + IMPACTO_PESO_INTERACCION * (interaccion or 0))


def impacto_de_fila(row: dict) -> int:
    """Impact of a stored menciones row (uses its metric columns)."""
    return compute_impacto(
        canal=row.get("canal"),
        vistas=row.get("vistas"),
        seguidores=row.get("seguidores_autor"),
        me_gusta=row.get("me_gusta"),
        comentarios=row.get("comentarios"),
        compartidos=row.get("compartidos"),
        alcance=row.get("alcance"),
        interacciones=row.get("interacciones"),
    )


def importancia_por_impacto(impacto: int | None) -> str:
    imp = impacto or 0
    if imp >= IMPACTO_ALTO:
        return "alto"
    if imp >= IMPACTO_MEDIO:
        return "medio"
    return "bajo"

