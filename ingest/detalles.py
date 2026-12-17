"""Breakdowns shown on Figura and Temas, counted from real mentions (Python 3 stdlib only).

Writes figura_metricas.detalle (posts per channel, media coverage by outlet and tone) and
temas.detalle (share per channel). Until Dec 2026 these fields still held the Nov 16 demo
seed (e.g. Facebook 13,640 for Machado when the real count was 7), because the rollup never
wrote them. Every run now overwrites them with what was actually collected, and an empty
breakdown stays empty so the screens say "Sin datos" instead of showing invented numbers.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any

from .models import CampaignContext
from .rollup import load_rollup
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
    groups: dict | None = None,
) -> dict[str, Any]:
    ref_now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    if groups is None:
        groups = load_rollup(sb, ctx, ref_now, period_days)

    canales_fig: dict[str, Counter] = defaultdict(Counter)
    tono_medios: dict[str, Counter] = defaultdict(Counter)
    notas_por_medio: dict[str, Counter] = defaultdict(Counter)
    canales_tema: dict[str, Counter] = defaultdict(Counter)

    for row in groups["menciones"]:
        if row["tema_id"]:
            canales_tema[row["tema_id"]]["__medio__" if row["medio"] else row["canal"]] += row["n"]
    for row in groups["figuras"]:
        canales_fig[row["fid"]][row["canal"]] += row["n"]
        if row["medio"]:
            tono_medios[row["fid"]][row["sent"]] += row["n"]
    for row in groups["medios"]:
        notas_por_medio[row["fid"]][row["fuente"]] += row["n"]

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
        "mentions": sum(r["n"] for r in groups["menciones"]),
        "figuras": figuras_actualizadas,
        "temas": temas_actualizados,
        "dry_run": dry_run,
    }


if __name__ == "__main__":
    class _Mock:
        def __init__(self) -> None:
            self.updates: list[tuple[str, dict[str, str], dict[str, Any]]] = []

        def rpc(self, name, args):
            return {
                "menciones": [dict(canal="X", medio=False, tema_id="t1", n=2),
                              dict(canal="Medio digital", medio=True, tema_id="t1", n=1),
                              dict(canal="Instagram", medio=False, tema_id=None, n=1)],
                "figuras": [dict(fid="f1", canal="X", medio=False, n=2),
                            dict(fid="f1", canal="Medio digital", medio=True, sent="Neutral", n=1),
                            dict(fid="f2", canal="Instagram", medio=False, n=1)],
                "medios": [dict(fid="f1", fuente="El Pitazo", n=1)],
                "eventos": [], "participantes": [],
            }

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
