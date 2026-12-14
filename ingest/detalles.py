"""Breakdowns shown on Figura and Temas, counted from real mentions (Python 3 stdlib only).

Writes figura_metricas.detalle (posts per channel, media coverage by outlet and tone) and
temas.detalle (share per channel). Until Dec 2026 these fields still held the Nov 16 demo
seed (e.g. Facebook 13,640 for Machado when the real count was 7), because the rollup never
wrote them. Every run now overwrites them with what was actually collected, and an empty
breakdown stays empty so the screens say "Sin datos" instead of showing invented numbers.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from .models import CampaignContext
from .rollup import _effective_sentiment, _is_media_mention
from .supabase_client import SupabaseClient

MAX_MEDIOS = 8


def _canales_pct(counter: Counter) -> list[dict[str, Any]]:
    """Share per channel for Temas, with the press grouped as "Medios" like the screen expects."""
    agrupado: Counter = Counter()
    for canal, n in counter.items():
        agrupado["Medios" if canal == "__medio__" else canal] += n
    total = sum(agrupado.values())
    if not total:
        return []
    return [
        {"canal": canal, "porcentaje": round(n * 100 / total)}
        for canal, n in agrupado.most_common()
    ]


def recompute_detalles(
    sb: SupabaseClient,
    ctx: CampaignContext,
    period_days: int = 30,
    dry_run: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    ref_now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    since = ref_now - timedelta(days=period_days)
    mentions = sb.select_all(
        "menciones",
        {
            "campana_id": f"eq.{ctx.campana_id}",
            "estado": "eq.Procesada",
            "publicada_en": f"gte.{since.isoformat()}",
        },
        select="id,canal,fuente,fuente_tipo,sentimiento,sentimiento_manual,figura_id,tema_id",
    )
    mf_rows = sb.select_all(
        "mencion_figuras",
        {"campana_id": f"eq.{ctx.campana_id}"},
        select="mencion_id,figura_id,sentimiento,sentimiento_manual",
    )
    mf_by_mention: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for mf in mf_rows:
        if mf.get("mencion_id") and mf.get("figura_id"):
            mf_by_mention[mf["mencion_id"]].append(mf)

    canales_fig: dict[str, Counter] = defaultdict(Counter)
    tono_medios: dict[str, Counter] = defaultdict(Counter)
    notas_por_medio: dict[str, Counter] = defaultdict(Counter)
    canales_tema: dict[str, Counter] = defaultdict(Counter)

    for m in mentions:
        canal = m.get("canal") or "Otro"
        es_medio = _is_media_mention(m)
        sent = _effective_sentiment(m)
        if m.get("tema_id"):
            canales_tema[m["tema_id"]]["__medio__" if es_medio else canal] += 1
        atribuciones: dict[str, str] = {}
        for mf in mf_by_mention.get(m.get("id") or "", []):
            atribuciones.setdefault(mf["figura_id"], _effective_sentiment(mf, fallback=sent))
        if not atribuciones and m.get("figura_id"):
            atribuciones[m["figura_id"]] = sent
        for fid, fsent in atribuciones.items():
            canales_fig[fid][canal] += 1
            if es_medio:
                tono_medios[fid][fsent] += 1
                notas_por_medio[fid][m.get("fuente") or canal] += 1

    figura_ids = {f["id"] for f in ctx.figuras if f.get("id")} | set(canales_fig)
    tema_ids = {t["id"] for t in ctx.temas if t.get("id")} | set(canales_tema)

    figuras_actualizadas = 0
    for fid in sorted(figura_ids):
        tono = tono_medios.get(fid, Counter())
        medios = notas_por_medio.get(fid, Counter())
        detalle: dict[str, Any] = {
            "canales": [{"canal": c, "menciones": n} for c, n in canales_fig.get(fid, Counter()).most_common()],
            "cobertura": (
                {
                    "favorables": tono["Favorable"],
                    "neutrales": tono["Neutral"],
                    "desfavorables": tono["Desfavorable"],
                    "por_medio": [{"medio": medio, "notas": n} for medio, n in medios.most_common(MAX_MEDIOS)],
                }
                if medios
                else {}
            ),
            "fuente": "menciones recolectadas",
        }
        if not dry_run:
            sb.update(
                "figura_metricas",
                {"campana_id": f"eq.{ctx.campana_id}", "figura_id": f"eq.{fid}", "periodo": f"eq.{period_days}d"},
                {"detalle": detalle},
            )
        figuras_actualizadas += 1

    temas_actualizados = 0
    for tid in sorted(tema_ids):
        if not dry_run:
            sb.update(
                "temas",
                {"id": f"eq.{tid}", "campana_id": f"eq.{ctx.campana_id}"},
                {"detalle": {"canales": _canales_pct(canales_tema.get(tid, Counter()))}},
            )
        temas_actualizados += 1

    return {
        "campana_id": ctx.campana_id,
        "mentions": len(mentions),
        "figuras": figuras_actualizadas,
        "temas": temas_actualizados,
        "dry_run": dry_run,
    }


if __name__ == "__main__":
    class _Mock:
        def __init__(self) -> None:
            self.updates: list[tuple[str, dict[str, str], dict[str, Any]]] = []

        def select_all(self, table: str, params: dict[str, str] | None = None, **_: Any) -> list[dict[str, Any]]:
            if table == "menciones":
                return [
                    {"id": "a", "canal": "X", "sentimiento": "Desfavorable", "figura_id": "f1", "tema_id": "t1"},
                    {"id": "b", "canal": "X", "sentimiento": "Favorable", "figura_id": "f1", "tema_id": "t1"},
                    {"id": "c", "canal": "Medio digital", "fuente": "El Pitazo", "sentimiento": "Neutral", "figura_id": "f1", "tema_id": "t1"},
                    {"id": "d", "canal": "Instagram", "sentimiento": "Neutral", "figura_id": None},
                ]
            return [{"mencion_id": "d", "figura_id": "f2", "sentimiento": "Favorable"}]

        def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
            self.updates.append((table, filters, patch))
            return []

    sb = _Mock()
    ctx = CampaignContext(campana_id="c1", campana={"id": "c1"}, figuras=[{"id": "f1"}, {"id": "f3"}], temas=[{"id": "t1"}, {"id": "t2"}])
    out = recompute_detalles(sb, ctx)  # type: ignore[arg-type]
    fig = {f["figura_id"][3:]: p["detalle"] for t, f, p in sb.updates if t == "figura_metricas"}
    assert fig["f1"]["canales"] == [{"canal": "X", "menciones": 2}, {"canal": "Medio digital", "menciones": 1}], fig
    assert fig["f1"]["cobertura"] == {"favorables": 0, "neutrales": 1, "desfavorables": 0, "por_medio": [{"medio": "El Pitazo", "notas": 1}]}
    assert fig["f2"]["canales"] == [{"canal": "Instagram", "menciones": 1}] and fig["f2"]["cobertura"] == {}
    assert fig["f3"]["canales"] == []  # a figure with nothing collected shows nothing, not a seed
    tem = {f["id"][3:]: p["detalle"] for t, f, p in sb.updates if t == "temas"}
    assert tem["t1"]["canales"] == [{"canal": "X", "porcentaje": 67}, {"canal": "Medios", "porcentaje": 33}], tem
    assert tem["t2"]["canales"] == []
    print("detalles.py self-test OK:", out)
