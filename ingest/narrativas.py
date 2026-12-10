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


def detect_narrativas(
    sb: SupabaseClient,
    ctx: CampaignContext,
    period_days: int = 14,
    min_mentions: int = 3,
    use_llm: bool = False,
    dry_run: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Detect recurring storylines from processed mentions and update public.narrativas."""
    ref_now = now or datetime.now(timezone.utc)
    since = ref_now - timedelta(days=period_days)
    midpoint = ref_now - timedelta(days=max(1, period_days // 2))

    mentions = sb.select(
        "menciones",
        {
            "campana_id": f"eq.{ctx.campana_id}",
            "estado": "eq.Procesada",
            "publicada_en": f"gte.{since.isoformat()}",
        },
        limit=1000,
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

    candidates: list[dict[str, Any]] = []
    for bg, rows in sorted(by_bigram.items(), key=lambda kv: len(kv[1]), reverse=True):
        if len(rows) < min_mentions:
            continue
        recent = sum(1 for r in rows if (_parse_iso(r.get("publicada_en")) or ref_now) >= midpoint)
        prior = len(rows) - recent
        if recent > prior * 1.2:
            tendencia = "En aumento"
        elif prior > recent * 1.2:
            tendencia = "A la baja"
        else:
            tendencia = "Estable"

        sent_counts = Counter((r.get("sentimiento_manual") or r.get("sentimiento") or "Neutral") for r in rows)
        if sent_counts["Desfavorable"] > sent_counts["Favorable"]:
            direccion = "Desfavorable"
        elif sent_counts["Favorable"] > sent_counts["Desfavorable"]:
            direccion = "Favorable"
        else:
            direccion = "Sin dirección"
        fig_counts = Counter(r.get("figura_id") for r in rows if r.get("figura_id"))
        top_figura = fig_counts.most_common(1)[0][0] if fig_counts else None

        candidates.append(
            {
                "key": bg,
                "nombre": bg.title(),
                "direccion": direccion,
                "tendencia": tendencia,
                "figura_id": top_figura,
                "count": len(rows),
                "mention_ids": [r["id"] for r in rows if r.get("id")],
                "samples": [(r.get("titulo") or r.get("resumen") or "")[:140] for r in rows[:4]],
            }
        )
        if len(candidates) >= 8:
            break

    llm_used = False
    llm_error: str | None = None
    if use_llm and candidates and not dry_run:
        try:
            named = _llm_name_clusters(candidates)
            for c in candidates:
                if c["key"] in named:
                    c["nombre"] = named[c["key"]]["nombre"]
                    c["direccion"] = named[c["key"]]["direccion"]
            llm_used = True
        except llm.LLMUnavailable as exc:
            llm_error = str(exc)
        except Exception as exc:
            llm_error = llm.describe_error(exc)

    existing = {fold(n.get("nombre")): n for n in ctx.narrativas if n.get("nombre")}
    created = 0
    updated = 0
    mentions_linked = 0

    for c in candidates:
        match = existing.get(fold(c["nombre"]))
        if dry_run:
            continue
        if match:
            sb.update(
                "narrativas",
                {"id": f"eq.{match['id']}"},
                {
                    "menciones": c["count"],
                    "tendencia": c["tendencia"],
                    "direccion": c["direccion"],
                },
            )
            narr_id = match["id"]
            updated += 1
        else:
            inserted = sb.insert(
                "narrativas",
                {
                    "campana_id": ctx.campana_id,
                    "nombre": c["nombre"],
                    "direccion": c["direccion"],
                    "figura_id": c["figura_id"],
                    "menciones": c["count"],
                    "tendencia": c["tendencia"],
                },
                returning=True,
            )
            narr_id = inserted[0]["id"] if inserted else None
            created += 1

        if narr_id:
            for mid in c["mention_ids"]:
                sb.update("menciones", {"id": f"eq.{mid}", "narrativa_id": "is.null"}, {"narrativa_id": narr_id})
                mentions_linked += 1

    return {
        "campana_id": ctx.campana_id,
        "mentions_scanned": len(mentions),
        "candidates": len(candidates),
        "created": created,
        "updated": updated,
        "mentions_linked": mentions_linked,
        "llm_used": llm_used,
        "llm_error": llm_error,
        "dry_run": dry_run,
    }


if __name__ == "__main__":
    class _MockSB:
        def __init__(self) -> None:
            now = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
            self.mentions = [
                {"id": "m1", "titulo": "Reforma eléctrica genera debate en Caracas", "resumen": "", "publicada_en": (now - timedelta(hours=2)).isoformat(), "figura_id": "f1", "sentimiento": "Desfavorable"},
                {"id": "m2", "titulo": "Critican la reforma eléctrica en la asamblea", "resumen": "", "publicada_en": (now - timedelta(hours=4)).isoformat(), "figura_id": "f1", "sentimiento": "Desfavorable"},
                {"id": "m3", "titulo": "Vecinos protestan por reforma eléctrica", "resumen": "", "publicada_en": (now - timedelta(days=1)).isoformat(), "figura_id": "f1", "sentimiento": "Desfavorable"},
            ]
            self.inserted: list[dict[str, Any]] = []
            self.updated: list[tuple[str, dict[str, Any]]] = []

        def select(self, table: str, filters: dict[str, str] | None = None, **_: Any) -> list[dict[str, Any]]:
            return self.mentions if table == "menciones" else []

        def insert(self, table: str, rows: Any, **_: Any) -> list[dict[str, Any]]:
            item = rows if isinstance(rows, dict) else rows[0]
            item = dict(item, id=f"narr-{len(self.inserted) + 1}")
            self.inserted.append(item)
            return [item]

        def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
            self.updated.append((table, patch))
            return []

    mock_sb = _MockSB()
    mock_ctx = CampaignContext(campana_id="camp-1", campana={"id": "camp-1"})
    out = detect_narrativas(mock_sb, mock_ctx, min_mentions=3, dry_run=False, now=datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc))  # type: ignore[arg-type]
    assert out["candidates"] >= 1 and out["created"] >= 1 and out["mentions_linked"] >= 3, out
    print("narrativas.py self-test OK:", json.dumps(out))
