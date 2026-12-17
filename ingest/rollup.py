"""Rollup aggregator: recomputes figura_metricas, series_diarias, temas, and tema_figuras from processed menciones."""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from .models import CARACAS_TZ, CampaignContext
from .supabase_client import SupabaseClient

SENT_KEYS = {"Favorable": "fav", "Neutral": "neu", "Desfavorable": "desf"}


def load_rollup(sb: SupabaseClient, ctx: CampaignContext, now: datetime, period_days: int = 30) -> dict:
    """One grouped, campaign-scoped snapshot shared by totals and breakdowns."""
    data = sb.rpc("resumen_ingesta", {
        "p_campana": ctx.campana_id,
        "p_desde": (now - timedelta(days=period_days)).isoformat(),
    })
    for key in ("menciones", "figuras", "medios", "eventos", "participantes"):
        if not isinstance(data, dict) or not isinstance(data.get(key), list):
            raise ValueError(f"Invalid resumen_ingesta response: missing {key}")
    return data


def _compute_riesgo(total: float, desf_pct: int, high_neg: float, media_neg: float) -> tuple[int, str]:
    """total, high_neg and media_neg are impact sums, so a viral attack weighs what it reached."""
    if total <= 0:
        return 0, "Bajo"
    high_neg_ratio = high_neg / total
    media_neg_ratio = media_neg / total
    score = round(0.7 * desf_pct + 15.0 * high_neg_ratio + 15.0 * media_neg_ratio)
    riesgo = max(0, min(100, int(score)))
    if riesgo <= 33:
        nivel = "Bajo"
    elif riesgo <= 66:
        nivel = "Medio"
    else:
        nivel = "Alto"
    return riesgo, nivel


def _sentiment_percentages(fav: float, neu: float, desf: float) -> tuple[int, int, int, int]:
    total = fav + neu + desf
    if total <= 0:
        return 0, 0, 0, 0
    fav_pct = round(fav * 100 / total)
    desf_pct = round(desf * 100 / total)
    neu_pct = max(0, 100 - fav_pct - desf_pct)
    # Guard against rounding sum > 100 when both fav and desf round up.
    if fav_pct + desf_pct > 100:
        if fav_pct >= desf_pct:
            fav_pct = 100 - desf_pct
        else:
            desf_pct = 100 - fav_pct
        neu_pct = 0
    return fav_pct, neu_pct, desf_pct, fav_pct - desf_pct


def _select_all(
    sb: Any,
    table: str,
    filters: dict[str, str],
    fallback_limit: int = 10000,
) -> list[dict[str, Any]]:
    if hasattr(sb, "select_all"):
        return sb.select_all(table, filters)
    return sb.select(table, filters, limit=fallback_limit)


def _recompute_eventos(
    sb: SupabaseClient, ctx: CampaignContext, groups: dict,
) -> tuple[list[tuple[str, dict[str, Any]]], list[tuple[str, dict[str, Any]]]]:
    """All-time event totals. Preserve seeded events with no processed mentions."""
    eventos_by_id = {e["id"]: e for e in ctx.eventos if e.get("id")}
    acc: dict[str, dict[str, Any]] = {}
    for row in groups["eventos"]:
        eid = row["evento_id"]
        if eid not in eventos_by_id:
            continue
        a = acc.setdefault(eid, {
            "n": 0, "antes": 0, "durante": 0, "despues": 0, "alcance": 0, "imp": 0,
            "imp_fav": 0, "imp_neu": 0, "imp_desf": 0, "figs": {},
        })
        for key in ("n", "antes", "durante", "despues", "alcance", "imp"):
            a[key] += row[key]
        a["imp_" + SENT_KEYS[row["sent"]]] += row["imp"]

    for row in groups["participantes"]:
        if row["evento_id"] not in acc:
            continue
        figs = acc[row["evento_id"]]["figs"]
        fa = figs.setdefault(row["fid"], {"n": 0, "imp": 0, "fav": 0, "neu": 0, "desf": 0})
        fa["n"] += row["n"]
        fa["imp"] += row["imp"]
        fa[SENT_KEYS[row["sent"]]] += row["imp"]

    evento_updates: list[tuple[str, dict[str, Any]]] = []
    for eid, a in acc.items():
        neto = _sentiment_percentages(a["imp_fav"], a["imp_neu"], a["imp_desf"])[3]
        patch: dict[str, Any] = {"menciones": a["n"], "alcance": a["alcance"], "impacto": a["imp"], "neto": neto}
        if eventos_by_id[eid].get("fecha_inicio"):
            patch.update({"menciones_antes": a["antes"], "menciones_durante": a["durante"], "menciones_despues": a["despues"]})
        evento_updates.append((eid, patch))

    participante_updates: list[tuple[str, dict[str, Any]]] = []
    if acc:
        participantes = _select_all(sb, "evento_participantes", {"campana_id": f"eq.{ctx.campana_id}"})
        for p in participantes:
            a = acc.get(p.get("evento_id") or "")
            if not a or not p.get("id"):
                continue
            fa = a["figs"].get(p.get("figura_id"))
            total_imp = sum(x["imp"] for x in a["figs"].values())
            if not fa:
                fa = {"n": 0, "imp": 0, "fav": 0, "neu": 0, "desf": 0}
            fav, neu, desf, neto = _sentiment_percentages(fa["fav"], fa["neu"], fa["desf"])
            participante_updates.append(
                (
                    p["id"],
                    {
                        "menciones": fa["n"],
                        "participacion": round(fa["imp"] * 100 / total_imp, 1) if total_imp else 0,
                        "favorable": fav if fa["n"] else None,
                        "neutral": neu if fa["n"] else None,
                        "desfavorable": desf if fa["n"] else None,
                        "neto": neto if fa["n"] else None,
                    },
                )
            )
    return evento_updates, participante_updates


def recompute_rollups(
    sb: SupabaseClient,
    ctx: CampaignContext,
    period_days: int = 30,
    dry_run: bool = False,
    now: datetime | None = None,
    groups: dict | None = None,
) -> dict[str, Any]:
    """Aggregate processed menciones over the last period_days into figura_metricas, series_diarias, temas, and tema_figuras."""
    now_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    periodo = f"{period_days}d"
    if groups is None:
        groups = load_rollup(sb, ctx, now_utc, period_days)

    # Accumulators per figura_id.
    # Counts (fav/neu/desf) stay for the "by number of mentions" read; the imp_* sums
    # drive the headline percentages, share of voice and risk.
    fig_stats: dict[str, dict[str, int]] = defaultdict(
        lambda: {
            "menciones": 0,
            "fav": 0,
            "neu": 0,
            "desf": 0,
            "alcance": 0,
            "notas_medios": 0,
            "imp": 0,
            "imp_fav": 0,
            "imp_neu": 0,
            "imp_desf": 0,
            "imp_high_neg": 0,
            "imp_media_neg": 0,
        }
    )

    # Accumulators for series_diarias keyed by (entidad, entidad_id, fecha_str).
    daily: dict[tuple[str, str, str], dict[str, int]] = defaultdict(
        lambda: {
            "menciones": 0,
            "favorable": 0,
            "neutral": 0,
            "desfavorable": 0,
            "alcance": 0,
            "impacto": 0,
            "impacto_favorable": 0,
            "impacto_desfavorable": 0,
        }
    )

    # Accumulators per tema_id and per (tema_id, figura_id).
    tema_counts: dict[str, int] = defaultdict(int)
    tema_fig_stats: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: {"menciones": 0, "fav": 0, "neu": 0, "desf": 0}
    )

    def _add_daily(entidad: str, entidad_id: str, row: dict) -> None:
        bucket = daily[(entidad, entidad_id, row["fecha"])]
        bucket["menciones"] += row["n"]
        bucket["impacto"] += row["imp"]
        bucket["alcance"] += row["alcance"]
        sent = row["sent"].lower()
        bucket[sent] += row["n"]
        if sent != "neutral":
            bucket["impacto_" + sent] += row["imp"]

    for row in groups["menciones"]:
        _add_daily("campana", ctx.campana_id, row)
        if row["tema_id"]:
            tema_counts[row["tema_id"]] += row["n"]
            _add_daily("tema", row["tema_id"], row)
        if row["evento_id"]:
            _add_daily("evento", row["evento_id"], row)

    for row in groups["figuras"]:
        fid = row["fid"]
        st = fig_stats[fid]
        key = SENT_KEYS[row["sent"]]
        st["menciones"] += row["n"]
        st["alcance"] += row["alcance"]
        st["imp"] += row["imp"]
        st[key] += row["n"]
        st["imp_" + key] += row["imp"]
        if row["medio"]:
            st["notas_medios"] += row["n"]
        if key == "desf":
            st["imp_high_neg"] += row["imp_alto"]
            if row["medio"]:
                st["imp_media_neg"] += row["imp"]
        _add_daily("figura", fid, row)
        if row["tema_id"]:
            tf = tema_fig_stats[(row["tema_id"], fid)]
            tf["menciones"] += row["n"]
            tf[key] += row["imp"]

    # Ensure every campaign figure gets a metric row (even if 0 mentions).
    all_figura_ids = [f["id"] for f in ctx.figuras if f.get("id")]
    for fid in fig_stats:
        if fid not in all_figura_ids:
            all_figura_ids.append(fid)

    # Share of voice is share of impact: a figure in one viral post outranks one in 500 unseen ones.
    total_impacto = sum(fig_stats[fid]["imp"] for fid in all_figura_ids)

    figura_metricas_rows: list[dict[str, Any]] = []
    for fid in all_figura_ids:
        st = fig_stats[fid]
        n = st["menciones"]
        participacion = round((st["imp"] / total_impacto) * 100.0, 1) if total_impacto > 0 else 0.0
        fav_pct, neu_pct, desf_pct, neto = _sentiment_percentages(st["imp_fav"], st["imp_neu"], st["imp_desf"])
        neto_menciones = _sentiment_percentages(st["fav"], st["neu"], st["desf"])[3]
        riesgo, riesgo_nivel = _compute_riesgo(st["imp"], desf_pct, st["imp_high_neg"], st["imp_media_neg"])
        figura_metricas_rows.append(
            {
                "campana_id": ctx.campana_id,
                "figura_id": fid,
                "periodo": periodo,
                "menciones": n,
                "participacion": participacion,
                "favorable": fav_pct,
                "neutral": neu_pct,
                "desfavorable": desf_pct,
                "neto": neto,
                "neto_menciones": neto_menciones if n else None,
                "impacto": st["imp"],
                "alcance": st["alcance"],
                "notas_medios": st["notas_medios"],
                "riesgo": riesgo,
                "riesgo_nivel": riesgo_nivel,
            }
        )

    series_rows: list[dict[str, Any]] = []
    for (entidad, entidad_id, fecha_str), vals in sorted(daily.items()):
        series_rows.append(
            {
                "campana_id": ctx.campana_id,
                "entidad": entidad,
                "entidad_id": entidad_id,
                "fecha": fecha_str,
                "menciones": vals["menciones"],
                "favorable": vals["favorable"],
                "neutral": vals["neutral"],
                "desfavorable": vals["desfavorable"],
                "alcance": vals["alcance"],
                "impacto": vals["impacto"],
                "impacto_favorable": vals["impacto_favorable"],
                "impacto_desfavorable": vals["impacto_desfavorable"],
            }
        )

    hoy_ccs = now_utc.astimezone(CARACAS_TZ).date()

    # Ensure every campaign topic gets updated (even if 0 mentions).
    all_tema_ids = [t["id"] for t in ctx.temas if t.get("id")]
    for tid in tema_counts:
        if tid not in all_tema_ids:
            all_tema_ids.append(tid)

    total_topic_mentions = sum(tema_counts[tid] for tid in all_tema_ids)
    tema_updates: list[tuple[str, dict[str, Any]]] = []
    for tid in all_tema_ids:
        count = tema_counts[tid]
        porcentaje = round(count * 100 / total_topic_mentions, 1) if total_topic_mentions > 0 else 0
        last_7d = sum(
            (daily.get(("tema", tid, (hoy_ccs - timedelta(days=offset)).isoformat())) or {}).get("menciones", 0)
            for offset in range(0, 7)
        )
        prev_7d = sum(
            (daily.get(("tema", tid, (hoy_ccs - timedelta(days=offset)).isoformat())) or {}).get("menciones", 0)
            for offset in range(7, 14)
        )
        cambio = round(((last_7d - prev_7d) * 100.0) / prev_7d, 1) if prev_7d > 0 else None
        tema_updates.append(
            (
                tid,
                {
                    "menciones": count,
                    "porcentaje": porcentaje,
                    "cambio": cambio,
                },
            )
        )

    # Aggregate tema_figuras across all (tema_id, figura_id) pairs so stale seeded rows are also updated.
    tema_figuras_rows: list[dict[str, Any]] = []
    for tid in all_tema_ids:
        tema_total = tema_counts[tid]
        for fid in all_figura_ids:
            tf_st = tema_fig_stats.get((tid, fid))
            n = tf_st["menciones"] if tf_st else 0
            tf_pct = round(n * 100 / tema_total, 1) if tema_total > 0 else 0
            fav_pct, neu_pct, desf_pct, neto = _sentiment_percentages(
                tf_st["fav"] if tf_st else 0,
                tf_st["neu"] if tf_st else 0,
                tf_st["desf"] if tf_st else 0,
            )
            tema_figuras_rows.append(
                {
                    "campana_id": ctx.campana_id,
                    "tema_id": tid,
                    "figura_id": fid,
                    "menciones": n,
                    "porcentaje": tf_pct,
                    "favorable": fav_pct,
                    "neutral": neu_pct,
                    "desfavorable": desf_pct,
                    "neto": neto,
                }
            )

    evento_updates, participante_updates = _recompute_eventos(sb, ctx, groups)

    temas_updated = 0
    if not dry_run:
        if figura_metricas_rows:
            for i in range(0, len(figura_metricas_rows), 50):
                sb.upsert(
                    "figura_metricas",
                    figura_metricas_rows[i : i + 50],
                    on_conflict="campana_id,figura_id,periodo",
                    returning=False,
                )
        if series_rows:
            for i in range(0, len(series_rows), 100):
                sb.upsert(
                    "series_diarias",
                    series_rows[i : i + 100],
                    on_conflict="campana_id,entidad,entidad_id,fecha",
                    returning=False,
                )
        if hasattr(sb, "update"):
            for tid, patch in tema_updates:
                sb.update("temas", {"id": f"eq.{tid}", "campana_id": f"eq.{ctx.campana_id}"}, patch)
                temas_updated += 1
        if tema_figuras_rows:
            for i in range(0, len(tema_figuras_rows), 50):
                sb.upsert(
                    "tema_figuras",
                    tema_figuras_rows[i : i + 50],
                    on_conflict="tema_id,figura_id",
                    returning=False,
                )
        if hasattr(sb, "update"):
            for eid, patch in evento_updates:
                sb.update("eventos", {"id": f"eq.{eid}", "campana_id": f"eq.{ctx.campana_id}"}, patch)
            for pid, patch in participante_updates:
                sb.update("evento_participantes", {"id": f"eq.{pid}", "campana_id": f"eq.{ctx.campana_id}"}, patch)
        if hasattr(sb, "update"):
            ini_ccs = hoy_ccs - timedelta(days=max(0, period_days - 1))
            sb.update(
                "campanas",
                {"id": f"eq.{ctx.campana_id}"},
                {"periodo_inicio": ini_ccs.isoformat(), "periodo_fin": hoy_ccs.isoformat()},
            )

    return {
        "campana_id": ctx.campana_id,
        "periodo": periodo,
        "mentions_aggregated": sum(r["n"] for r in groups["menciones"]),
        "figura_metricas_upserted": 0 if dry_run else len(figura_metricas_rows),
        "series_diarias_upserted": 0 if dry_run else len(series_rows),
        "temas_updated": 0 if dry_run else temas_updated,
        "tema_figuras_upserted": 0 if dry_run else len(tema_figuras_rows),
        "figura_metricas_count": len(figura_metricas_rows),
        "series_diarias_count": len(series_rows),
        "temas_count": len(tema_updates),
        "tema_figuras_count": len(tema_figuras_rows),
        "eventos_count": len(evento_updates),
        "evento_participantes_count": len(participante_updates),
        "dry_run": dry_run,
    }


if __name__ == "__main__":
    class _MockSupabase:
        def __init__(self, tables: dict[str, list[dict[str, Any]]]) -> None:
            self.tables = {k: [dict(r) for r in v] for k, v in tables.items()}

        def select(self, table, filters, **kwargs):
            return self.tables[table]

        def rpc(self, name, args):
            assert name == "resumen_ingesta"
            assert args == {"p_campana": "camp-1", "p_desde": "2026-10-31T15:00:00+00:00"}
            def group(day, sent, imp, tema=None, event=None, **kwargs):
                return dict(fecha=day, sent=sent, imp=imp, alcance=imp, n=1,
                            tema_id=tema, evento_id=event, medio=False, imp_alto=0, **kwargs)
            a = group("2026-11-29", "Favorable", 50000, "tema-econ", "ev-mitin")
            b = group("2026-11-29", "Desfavorable", 20000, "tema-econ")
            c = group("2026-11-28", "Neutral", 3000, event="ev-mitin")
            d = group("2026-11-20", "Neutral", 1000, "tema-econ")
            return {
                "menciones": [a, b, c, d],
                "figuras": [dict(a, fid="fig-mcm"), dict(a, fid="fig-dr", sent="Desfavorable", imp_alto=50000),
                            dict(b, fid="fig-dr", medio=True, imp_alto=20000), dict(c, fid="fig-mcm", medio=True)],
                "medios": [],
                "eventos": [dict(a, antes=0, durante=1, despues=0), dict(c, antes=1, durante=0, despues=0)],
                "participantes": [dict(a, fid="fig-mcm"), dict(a, fid="fig-dr", sent="Desfavorable"),
                                   dict(c, fid="fig-mcm")],
            }

        def upsert(
            self,
            table: str,
            rows: list[dict[str, Any]] | dict[str, Any],
            on_conflict: str,
            returning: bool = True,
        ) -> list[dict[str, Any]]:
            payload = rows if isinstance(rows, list) else [rows]
            keys = [k.strip() for k in on_conflict.split(",")]
            dest = self.tables.setdefault(table, [])
            out: list[dict[str, Any]] = []
            for item in payload:
                key_tuple = tuple(item.get(k) for k in keys)
                existing = next((r for r in dest if tuple(r.get(k) for k in keys) == key_tuple), None)
                if existing is not None:
                    existing.update(item)
                    out.append(dict(existing))
                else:
                    dest.append(dict(item))
                    out.append(dict(item))
            return out if returning else []

        def update(
            self,
            table: str,
            filters: dict[str, str],
            patch: dict[str, Any],
        ) -> list[dict[str, Any]]:
            if table not in self.tables:
                return []
            updated: list[dict[str, Any]] = []
            for row in self.tables[table]:
                match = True
                for col, expr in (filters or {}).items():
                    if expr.startswith("eq.") and str(row.get(col)) != expr[3:]:
                        match = False
                        break
                if match:
                    row.update(patch)
                    updated.append(dict(row))
            return updated

    ref_now = datetime(2026, 11, 30, 15, 0, tzinfo=timezone.utc)
    ctx_mock = CampaignContext(
        campana_id="camp-1",
        campana={"id": "camp-1", "nombre": "Presidenciales"},
        figuras=[
            {"id": "fig-mcm", "nombre": "María Corina Machado"},
            {"id": "fig-dr", "nombre": "Delcy Rodríguez"},
            {"id": "fig-idle", "nombre": "Figura Sin Menciones"},
        ],
        temas=[
            {"id": "tema-econ", "nombre": "Economía"},
            {"id": "tema-salud", "nombre": "Salud"},
        ],
        eventos=[{"id": "ev-mitin", "nombre": "Mitin Caracas", "fecha_inicio": "2026-11-29", "fecha_fin": "2026-11-29"}],
    )

    mock_sb = _MockSupabase(
        {
            "campanas": [
                {
                    "id": "camp-1",
                    "nombre": "Presidenciales",
                    "periodo_inicio": "2026-10-01",
                    "periodo_fin": "2026-10-31",
                }
            ],
            "temas": [
                {"id": "tema-econ", "campana_id": "camp-1", "nombre": "Economía", "menciones": 52000, "porcentaje": 26, "cambio": 4},
                {"id": "tema-salud", "campana_id": "camp-1", "nombre": "Salud", "menciones": 22000, "porcentaje": 11, "cambio": 5},
            ],
            "tema_figuras": [
                {"id": "seed-salud-mcm", "campana_id": "camp-1", "tema_id": "tema-salud", "figura_id": "fig-mcm", "menciones": 4400, "porcentaje": 20, "favorable": 38, "neutral": 47, "desfavorable": 15, "neto": 23},
            ],
            "figura_metricas": [],
            "series_diarias": [],
            "eventos": [{"id": "ev-mitin", "campana_id": "camp-1", "menciones": 999}],
            "evento_participantes": [
                {"id": "ep-mcm", "campana_id": "camp-1", "evento_id": "ev-mitin", "figura_id": "fig-mcm"},
                {"id": "ep-dr", "campana_id": "camp-1", "evento_id": "ev-mitin", "figura_id": "fig-dr"},
            ],
        }
    )

    result = recompute_rollups(mock_sb, ctx_mock, period_days=30, dry_run=False, now=ref_now)  # type: ignore[arg-type]
    assert result["mentions_aggregated"] == 4
    assert result["figura_metricas_upserted"] == 3
    assert result["temas_updated"] == 2
    assert result["tema_figuras_upserted"] == 6

    fm = {r["figura_id"]: r for r in mock_sb.tables["figura_metricas"]}
    # Impact-weighted: m-1 (impact 50,000, favorable) outweighs m-3 (3,000, neutral).
    assert fm["fig-mcm"]["menciones"] == 2
    assert fm["fig-mcm"]["impacto"] == 53000
    assert fm["fig-mcm"]["favorable"] == 94
    assert fm["fig-mcm"]["neutral"] == 6
    assert fm["fig-mcm"]["desfavorable"] == 0
    assert fm["fig-mcm"]["neto"] == 94
    assert fm["fig-mcm"]["neto_menciones"] == 50  # by count, 1 favorable + 1 neutral
    assert fm["fig-mcm"]["alcance"] == 53000
    assert fm["fig-mcm"]["notas_medios"] == 1
    assert fm["fig-mcm"]["riesgo"] == 0 and fm["fig-mcm"]["riesgo_nivel"] == "Bajo"

    assert fm["fig-dr"]["menciones"] == 2
    assert fm["fig-dr"]["desfavorable"] == 100
    assert fm["fig-dr"]["neto"] == -100
    assert fm["fig-dr"]["notas_medios"] == 1
    assert fm["fig-dr"]["riesgo"] >= 67 and fm["fig-dr"]["riesgo_nivel"] == "Alto"

    assert fm["fig-idle"]["menciones"] == 0
    assert fm["fig-idle"]["riesgo_nivel"] == "Bajo"

    temas_by_id = {r["id"]: r for r in mock_sb.tables["temas"]}
    assert temas_by_id["tema-econ"]["menciones"] == 3, temas_by_id["tema-econ"]
    assert temas_by_id["tema-econ"]["porcentaje"] == 100.0, temas_by_id["tema-econ"]
    assert temas_by_id["tema-econ"]["cambio"] == 100.0, temas_by_id["tema-econ"]
    assert temas_by_id["tema-salud"]["menciones"] == 0, temas_by_id["tema-salud"]
    assert temas_by_id["tema-salud"]["porcentaje"] == 0, temas_by_id["tema-salud"]
    assert temas_by_id["tema-salud"]["cambio"] is None, temas_by_id["tema-salud"]

    # Share of voice by impact: fig-dr is in m-1 and m-2 (50,000 + 20,000) vs fig-mcm's 53,000.
    assert fm["fig-dr"]["participacion"] == round(70000 * 100 / 123000, 1)

    camp_day = next(
        r for r in mock_sb.tables["series_diarias"]
        if r["entidad"] == "campana" and r["fecha"] == "2026-11-29"
    )
    assert camp_day["impacto"] == 70000 and camp_day["impacto_desfavorable"] == 20000

    tf_by_key = {(r["tema_id"], r["figura_id"]): r for r in mock_sb.tables["tema_figuras"]}
    assert tf_by_key[("tema-econ", "fig-mcm")]["menciones"] == 1
    assert tf_by_key[("tema-econ", "fig-mcm")]["porcentaje"] == 33.3
    assert tf_by_key[("tema-econ", "fig-mcm")]["favorable"] == 100
    assert tf_by_key[("tema-econ", "fig-mcm")]["neto"] == 100
    assert tf_by_key[("tema-econ", "fig-dr")]["menciones"] == 2
    assert tf_by_key[("tema-econ", "fig-dr")]["porcentaje"] == 66.7
    assert tf_by_key[("tema-econ", "fig-dr")]["desfavorable"] == 100
    assert tf_by_key[("tema-econ", "fig-dr")]["neto"] == -100
    assert tf_by_key[("tema-salud", "fig-mcm")]["menciones"] == 0
    assert tf_by_key[("tema-salud", "fig-mcm")]["porcentaje"] == 0
    assert tf_by_key[("tema-salud", "fig-mcm")]["favorable"] == 0

    ev = mock_sb.tables["eventos"][0]
    # m-1 (29th, during) + m-3 (28th, before).
    assert ev["menciones"] == 2 and ev["menciones_antes"] == 1 and ev["menciones_durante"] == 1, ev
    assert ev["impacto"] == 53000 and ev["neto"] == 94, ev
    ep = {r["id"]: r for r in mock_sb.tables["evento_participantes"]}
    assert ep["ep-mcm"]["menciones"] == 2 and ep["ep-dr"]["menciones"] == 1, ep
    assert ep["ep-dr"]["desfavorable"] == 100

    entidades = {r["entidad"] for r in mock_sb.tables["series_diarias"]}
    assert entidades == {"campana", "figura", "tema", "evento"}

    camp_row = mock_sb.tables["campanas"][0]
    assert camp_row["periodo_inicio"] == "2026-11-01", camp_row
    assert camp_row["periodo_fin"] == "2026-11-30", camp_row

    print("rollup.py self-test OK:", json.dumps(result, ensure_ascii=False))
