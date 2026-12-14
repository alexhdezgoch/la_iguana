"""Narrativas detector for La Iguana (Python 3 stdlib only).

Detects recurring political storylines from processed mentions, updates
public.narrativas, and links menciones.narrativa_id.
"""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from . import llm
from .models import CampaignContext
from .supabase_client import SupabaseClient
from .text_utils import fold

STOPWORDS = {
    "para", "como", "pero", "sobre", "entre", "desde", "hasta", "contra",
    "donde", "cuando", "porque", "este", "esta", "estos", "estas", "todo",
    "toda", "todos", "todas", "tiene", "tienen", "hacer", "puede", "pueden",
    "tras", "ante", "bajo", "hacia", "segun", "sin", "con", "por", "los",
    "las", "del", "una", "uno", "unos", "unas", "que", "son", "fue", "han",
    "hoy", "ayer", "mas", "muy", "sus", "ese", "esa", "esto", "aqui", "alli",
    "venezuela", "caracas", "video", "foto", "noticia", "noticias", "vivo",
}


def _extract_bigrams(text: str) -> list[str]:
    tokens = [t for t in re.findall(r"[a-z]{4,}", fold(text)) if t not in STOPWORDS]
    return [f"{tokens[i]} {tokens[i + 1]}" for i in range(len(tokens) - 1)]


def _parse_iso(val: str | None) -> datetime | None:
    if not val:
        return None
    try:
        dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


DIRECCIONES = ("Favorable", "Desfavorable", "Sin dirección", "Posicionamiento")
NARRATIVAS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "key": {"type": "string"},
                    "nombre": {"type": "string"},
                    "direccion": {"type": "string", "enum": ["Favorable", "Desfavorable", "Sin dirección"]},
                },
                "required": ["key", "nombre", "direccion"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}


def _llm_name_clusters(clusters: list[dict[str, Any]]) -> dict[str, dict[str, str]]:
    """Ask Claude (claude-sonnet-5-5 by default) to name candidate storyline clusters."""
    prompt_items = [
        {"key": c["key"], "count": c["count"], "samples": c["samples"][:4]}
        for c in clusters[:8]
    ]
    parsed = llm.complete_json(
        model=llm.narrativas_model(),
        system=(
            "Eres analista político. Convierte cada grupo de menciones en una narrativa "
            "corta en español neutro (3 a 6 palabras) y su dirección: 'Favorable', "
            "'Desfavorable' o 'Sin dirección'. Conserva cada 'key' tal cual."
        ),
        user=json.dumps(prompt_items, ensure_ascii=False),
        schema=NARRATIVAS_SCHEMA,
        max_tokens=4096,
        effort="medium",
    )
    out: dict[str, dict[str, str]] = {}
    for item in parsed.get("items", []):
        k = item.get("key")
        if k:
            out[k] = {
                "nombre": str(item.get("nombre") or k)[:80],
                "direccion": item.get("direccion") if item.get("direccion") in DIRECCIONES else "Sin dirección",
            }
    return out


MAX_MUESTRA = 60000  # menciones leídas por corrida (las más recientes primero); 14 días ya pasan de 20 mil
MAX_NARRATIVAS = 8
SOLAPE_MISMA_HISTORIA = 0.5  # dos grupos de bigramas que comparten la mitad de sus menciones son una sola historia
SOLAPE_NARRATIVA_EXISTENTE = 0.3  # un grupo continúa una narrativa existente si el 30% de sus menciones ya son suyas


MIN_BASE_CAMBIO = 20  # con menos de 20 menciones en el periodo anterior, un % de cambio no dice nada


def _pct_cambio(actual: int, previo: int) -> float | None:
    if previo < MIN_BASE_CAMBIO:
        return None
    return round((actual - previo) * 100.0 / previo, 1)


def _tokens_nombre(nombre: str) -> set[str]:
    return {t for t in re.findall(r"[a-z]{4,}", fold(nombre)) if t not in STOPWORDS}


def _mismo_nombre(a: str, b: str) -> bool:
    """Nombres casi iguales ("Ataque a caravana de Machado" / "Ataques a caravana de Machado")."""
    ta, tb = _tokens_nombre(a), _tokens_nombre(b)
    if not ta or not tb:
        return fold(a) == fold(b)
    raiz = lambda ts: {t[:6] for t in ts}  # noqa: E731  plural y singular comparten raíz
    ra, rb = raiz(ta), raiz(tb)
    return len(ra & rb) / len(ra | rb) >= 0.6


def _agrupar(by_bigram: dict[str, list[dict[str, Any]]], min_mentions: int) -> list[dict[str, Any]]:
    """Bigramas de la misma historia ("ataque caravana", "caravana machado") se funden en un grupo."""
    grupos: list[dict[str, Any]] = []
    for bg, rows in sorted(by_bigram.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        if len(rows) < min_mentions:
            break
        ids = {r["id"] for r in rows if r.get("id")}
        destino = None
        for g in grupos:
            comun = len(ids & g["ids"])
            if comun and comun / min(len(ids), len(g["ids"])) >= SOLAPE_MISMA_HISTORIA:
                destino = g
                break
        if destino is None:
            if len(grupos) >= MAX_NARRATIVAS:
                continue
            grupos.append({"key": bg, "claves": [bg], "ids": set(ids), "rows": {r["id"]: r for r in rows if r.get("id")}})
        else:
            destino["claves"].append(bg)
            destino["ids"] |= ids
            for r in rows:
                if r.get("id"):
                    destino["rows"][r["id"]] = r
    return grupos


def _estadisticas(rows: list[dict[str, Any]], ref_now: datetime) -> dict[str, Any]:
    """Cifras de una narrativa, todas contadas sobre sus menciones reales en la ventana."""
    def edad(r: dict[str, Any]) -> timedelta:
        return ref_now - (_parse_iso(r.get("publicada_en")) or ref_now)

    h24 = sum(1 for r in rows if edad(r) <= timedelta(hours=24))
    h48 = sum(1 for r in rows if timedelta(hours=24) < edad(r) <= timedelta(hours=48))
    d7 = sum(1 for r in rows if edad(r) <= timedelta(days=7))
    d14 = sum(1 for r in rows if timedelta(days=7) < edad(r) <= timedelta(days=14))
    if d7 > d14 * 1.2:
        tendencia = "En aumento"
    elif d14 > d7 * 1.2:
        tendencia = "A la baja"
    else:
        tendencia = "Estable"
    sent = Counter((r.get("sentimiento_manual") or r.get("sentimiento") or "Neutral") for r in rows)
    total = len(rows)
    neto = round((sent["Favorable"] - sent["Desfavorable"]) * 100 / total) if total else None
    promedio_diario = total / 14.0
    alcance = sum(int(r.get("alcance") or 0) for r in rows)
    return {
        "menciones": total,
        "menciones_24h": h24,
        "cambio_24h": _pct_cambio(h24, h48),
        "cambio_7d": _pct_cambio(d7, d14),
        "tendencia": tendencia,
        "neto": neto,
        "alcance": alcance or None,
        "veces_promedio": round(h24 / promedio_diario, 1) if promedio_diario > 0 else None,
        # No guardamos autores: "cuentas únicas" no se puede contar con datos reales.
        "cuentas_unicas": None,
    }


def detect_narrativas(
    sb: SupabaseClient,
    ctx: CampaignContext,
    period_days: int = 14,
    min_mentions: int = 3,
    use_llm: bool = False,
    dry_run: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Detect recurring storylines from processed mentions and update public.narrativas.

    Every number on a narrativa is counted from the mentions linked to it in the window, so
    the screen and the linked posts always agree. A detected group continues the narrativa
    that already owns most of its mentions (or one with almost the same name), so renaming
    by the LLM never creates a duplicate. Narrativas with no mentions in the window go
    'Inactiva' and leave the screens.
    """
    ref_now = now or datetime.now(timezone.utc)
    since = ref_now - timedelta(days=period_days)

    mentions = sb.select_all(
        "menciones",
        {
            "campana_id": f"eq.{ctx.campana_id}",
            "estado": "eq.Procesada",
            "publicada_en": f"gte.{since.isoformat()}",
            "order": "publicada_en.desc",
        },
        max_rows=MAX_MUESTRA,
        select="id,titulo,resumen,publicada_en,figura_id,sentimiento,sentimiento_manual,narrativa_id,alcance",
    )
    existentes = sb.select(
        "narrativas",
        {"campana_id": f"eq.{ctx.campana_id}"},
        select="id,nombre,estado,figura_id",
    )

    figura_name_bigrams: set[str] = set()
    for f in ctx.figuras:
        figura_name_bigrams.update(_extract_bigrams(f.get("nombre") or ""))

    by_bigram: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for m in mentions:
        text = f"{m.get('titulo') or ''} {m.get('resumen') or ''}"
        for bg in set(_extract_bigrams(text)):
            if bg in figura_name_bigrams:
                continue
            by_bigram[bg].append(m)

    grupos = _agrupar(by_bigram, min_mentions)

    # 1. ¿Qué grupos continúan una narrativa que ya existe?
    reclamadas: set[str] = set()
    nuevos: list[dict[str, Any]] = []
    for g in grupos:
        rows = list(g["rows"].values())
        duenas = Counter(r.get("narrativa_id") for r in rows if r.get("narrativa_id"))
        g["narrativa_id"] = None
        for nid, n in duenas.most_common():
            if nid in reclamadas:
                continue
            if n / len(rows) >= SOLAPE_NARRATIVA_EXISTENTE:
                g["narrativa_id"] = nid
                reclamadas.add(nid)
            break
        if g["narrativa_id"] is None:
            nuevos.append(g)

    # 2. Nombre y dirección solo para los grupos nuevos (las existentes conservan su nombre).
    for g in nuevos:
        rows = list(g["rows"].values())
        sent = Counter((r.get("sentimiento_manual") or r.get("sentimiento") or "Neutral") for r in rows)
        g["nombre"] = g["key"].title()
        g["direccion"] = (
            "Desfavorable" if sent["Desfavorable"] > sent["Favorable"]
            else "Favorable" if sent["Favorable"] > sent["Desfavorable"]
            else "Sin dirección"
        )
        g["count"] = len(rows)
        g["samples"] = [(r.get("titulo") or r.get("resumen") or "")[:140] for r in rows[:4]]

    llm_used = False
    llm_error: str | None = None
    if use_llm and nuevos and not dry_run:
        try:
            named = _llm_name_clusters(nuevos)
            for g in nuevos:
                if g["key"] in named:
                    g["nombre"] = named[g["key"]]["nombre"]
                    g["direccion"] = named[g["key"]]["direccion"]
            llm_used = True
        except llm.LLMUnavailable as exc:
            llm_error = str(exc)
        except Exception as exc:
            llm_error = llm.describe_error(exc)

    # 3. Un grupo nuevo con casi el mismo nombre que una narrativa existente es esa narrativa.
    created = 0
    for g in nuevos:
        gemela = next(
            (n for n in existentes if n["id"] not in reclamadas and _mismo_nombre(n.get("nombre") or "", g["nombre"])),
            None,
        )
        if gemela:
            g["narrativa_id"] = gemela["id"]
            reclamadas.add(gemela["id"])
            continue
        if dry_run:
            continue
        fig_counts = Counter(r.get("figura_id") for r in g["rows"].values() if r.get("figura_id"))
        inserted = sb.insert(
            "narrativas",
            {
                "campana_id": ctx.campana_id,
                "nombre": g["nombre"],
                "direccion": g["direccion"],
                "figura_id": fig_counts.most_common(1)[0][0] if fig_counts else None,
                "detectada_el": ref_now.date().isoformat(),
                "detalle": {"claves": g["claves"]},
            },
            returning=True,
        )
        if inserted:
            g["narrativa_id"] = inserted[0]["id"]
            existentes.append({"id": inserted[0]["id"], "nombre": g["nombre"], "estado": "Activa"})
            created += 1

    # 4. Enlazar las menciones sin narrativa a la de su grupo (en lotes, no una por una).
    mentions_linked = 0
    for g in grupos:
        nid = g.get("narrativa_id")
        if not nid:
            continue
        libres = [r for r in g["rows"].values() if not r.get("narrativa_id")]
        for r in libres:
            r["narrativa_id"] = nid
        if dry_run:
            continue
        for i in range(0, len(libres), 100):
            lote = ",".join(f'"{r["id"]}"' for r in libres[i : i + 100])
            sb.update("menciones", {"id": f"in.({lote})", "narrativa_id": "is.null"}, {"narrativa_id": nid})
        mentions_linked += len(libres)

    # 5. Cifras de cada narrativa = sus menciones enlazadas dentro de la ventana.
    por_narrativa: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for m in mentions:
        if m.get("narrativa_id"):
            por_narrativa[m["narrativa_id"]].append(m)
    updated = 0
    for n in existentes:
        rows = por_narrativa.get(n["id"], [])
        patch: dict[str, Any] = _estadisticas(rows, ref_now)
        patch["estado"] = "Activa" if rows else "Inactiva"
        if not dry_run:
            sb.update("narrativas", {"id": f"eq.{n['id']}"}, patch)
        updated += 1

    return {
        "campana_id": ctx.campana_id,
        "mentions_scanned": len(mentions),
        "sample_capped": len(mentions) >= MAX_MUESTRA,
        "candidates": len(grupos),
        "created": created,
        "updated": updated,
        "mentions_linked": mentions_linked,
        "llm_used": llm_used,
        "llm_error": llm_error,
        "dry_run": dry_run,
    }


if __name__ == "__main__":
    NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)

    def _m(mid: str, titulo: str, horas: float, narr: str | None = None, sent: str = "Desfavorable") -> dict[str, Any]:
        return {"id": mid, "titulo": titulo, "resumen": "", "publicada_en": (NOW - timedelta(hours=horas)).isoformat(),
                "figura_id": "f1", "sentimiento": sent, "narrativa_id": narr, "alcance": 100}

    class _MockSB:
        def __init__(self, mentions: list[dict[str, Any]], narrativas: list[dict[str, Any]]) -> None:
            self.mentions = mentions
            self.narrativas = narrativas
            self.inserted: list[dict[str, Any]] = []
            self.patches: dict[str, dict[str, Any]] = {}

        def select_all(self, table: str, params: dict[str, str] | None = None, **_: Any) -> list[dict[str, Any]]:
            return [dict(m) for m in self.mentions]

        def select(self, table: str, filters: dict[str, str] | None = None, **_: Any) -> list[dict[str, Any]]:
            return [dict(n) for n in self.narrativas] if table == "narrativas" else []

        def insert(self, table: str, rows: Any, **_: Any) -> list[dict[str, Any]]:
            item = dict(rows if isinstance(rows, dict) else rows[0], id=f"narr-{len(self.inserted) + 1}")
            self.inserted.append(item)
            return [item]

        def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
            if table == "narrativas":
                self.patches[filters["id"][3:]] = patch
            return []

    ctx = CampaignContext(campana_id="camp-1", campana={"id": "camp-1"})

    # New storyline: three bigrams of one story become ONE narrativa, counted from its mentions.
    sb1 = _MockSB([
        _m("m1", "Ataque chavista a caravana opositora en Barinas", 2),
        _m("m2", "Denuncian ataque a caravana opositora", 5),
        _m("m3", "Otro ataque contra caravana opositora en Lara", 30),
        _m("m4", "Precio del dólar sube otra vez", 3, sent="Neutral"),
    ], [])
    out = detect_narrativas(sb1, ctx, min_mentions=3, now=NOW)  # type: ignore[arg-type]
    assert out["created"] == 1, out
    nid = sb1.inserted[0]["id"]
    assert sb1.patches[nid]["menciones"] == 3 and sb1.patches[nid]["menciones_24h"] == 2, sb1.patches
    assert sb1.patches[nid]["neto"] == -100 and sb1.patches[nid]["estado"] == "Activa"

    # Next run: the same story, already linked, renamed by nobody -> no duplicate; an old narrativa
    # with no mentions in the window goes Inactiva; a near-identical name folds into the existing one.
    sb2 = _MockSB([
        _m("m1", "Ataque chavista a caravana opositora en Barinas", 26, narr="n-car"),
        _m("m2", "Denuncian ataque a caravana opositora", 29, narr="n-car"),
        _m("m5", "Nuevo ataque a caravana opositora", 1),
    ], [
        {"id": "n-car", "nombre": "Ataque a caravana opositora", "estado": "Activa"},
        {"id": "n-vieja", "nombre": "Planes económicos", "estado": "Activa"},
    ])
    out = detect_narrativas(sb2, ctx, min_mentions=3, now=NOW)  # type: ignore[arg-type]
    assert out["created"] == 0 and out["mentions_linked"] == 1, out
    assert sb2.patches["n-car"]["menciones"] == 3 and sb2.patches["n-vieja"]["estado"] == "Inactiva", sb2.patches
    assert _mismo_nombre("Ataques a caravana de Machado", "Ataque a caravana de Machado")
    assert not _mismo_nombre("Planes económicos", "Ataque a caravana de Machado")
    print("narrativas.py self-test OK")
