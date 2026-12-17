"""Rollup aggregator: recomputes figura_metricas, series_diarias, temas, and tema_figuras from processed menciones."""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from .models import CARACAS_TZ, CampaignContext
from .supabase_client import SupabaseClient
from .text_utils import impacto_de_fila

MEDIA_CANALES = {"Medio digital", "Radio", "Televisión"}


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        try:
            d = date.fromisoformat(raw[:10])
            return datetime.combine(d, time.min, tzinfo=CARACAS_TZ).astimezone(timezone.utc)
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _effective_sentiment(row: dict[str, Any], fallback: str = "Neutral") -> str:
    val = row.get("sentimiento_manual") or row.get("sentimiento") or fallback
    return val if val in ("Favorable", "Neutral", "Desfavorable") else "Neutral"


def _is_media_mention(mention: dict[str, Any]) -> bool:
    if mention.get("canal") in MEDIA_CANALES:
        return True
    fuente_tipo = (mention.get("fuente_tipo") or "").lower()
    return any(tok in fuente_tipo for tok in ("medio", "prensa", "radio", "televisi", "diario", "portal"))


def _impacto(m: dict[str, Any]) -> int:
    """Stored impact, or computed from the row's metrics when the column is still empty."""
    val = m.get("impacto")
    if val is not None:
        try:
            return max(1, int(val))
        except (TypeError, ValueError):
            pass
    return impacto_de_fila(m)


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


MENCION_COLS = "id,publicada_en,estado,canal,fuente_tipo,figura_id,tema_id,evento_id,sentimiento,sentimiento_manual,impacto,importancia,alcance"


def _select_all(
    sb: Any,
    table: str,
    filters: dict[str, str],
    fallback_limit: int = 10000,
    select: str = "*",
) -> list[dict[str, Any]]:
    if hasattr(sb, "select_all"):
        return sb.select_all(table, filters, select=select)
    return sb.select(table, filters, select=select, limit=fallback_limit)


def _recompute_eventos(
    sb: Any,
    ctx: CampaignContext,
    mf_by_mention: dict[str, list[dict[str, Any]]],
) -> tuple[list[tuple[str, dict[str, Any]]], list[tuple[str, dict[str, Any]]]]:
    """Event totals and per-participant results from every processed mention tagged to the event.

    Not limited to the rollup window: an event keeps its numbers after 30 days.
    Events with no ingested mention keep whatever they had (seeded or typed by hand).
    """
    rows = _select_all(
        sb,
        "menciones",
        {"campana_id": f"eq.{ctx.campana_id}", "estado": "eq.Procesada", "evento_id": "not.is.null"},
        select=MENCION_COLS,
        fallback_limit=20000,
    )
    eventos_by_id = {e["id"]: e for e in ctx.eventos if e.get("id")}
    acc: dict[str, dict[str, Any]] = {}
    for m in rows:
        eid = m.get("evento_id")
        if not eid or eid not in eventos_by_id or m.get("estado") != "Procesada":
            continue
        pub = _parse_iso_datetime(m.get("publicada_en"))
        ev = eventos_by_id[eid]
        a = acc.setdefault(
            eid,
            {"n": 0, "antes": 0, "durante": 0, "despues": 0, "alcance": 0, "imp": 0,
             "imp_fav": 0, "imp_neu": 0, "imp_desf": 0, "figs": defaultdict(lambda: {"n": 0, "imp": 0, "fav": 0, "neu": 0, "desf": 0})},
        )
        imp = _impacto(m)
        sent = _effective_sentiment(m)
        a["n"] += 1
        a["imp"] += imp
        a["alcance"] += int(m.get("alcance") or 0)
        a["imp_fav" if sent == "Favorable" else "imp_desf" if sent == "Desfavorable" else "imp_neu"] += imp
        ini = _parse_iso_datetime(ev.get("fecha_inicio"))
        fin = _parse_iso_datetime(ev.get("fecha_fin") or ev.get("fecha_inicio"))
        if pub is not None and ini is not None and fin is not None:
            if pub < ini:
                a["antes"] += 1
            elif pub < fin + timedelta(days=1):
                a["durante"] += 1
            else:
                a["despues"] += 1
        atribs: list[tuple[str, str]] = []
        mid = m.get("id")
        if mid and mid in mf_by_mention:
            seen: set[str] = set()
            for mf in mf_by_mention[mid]:
                if mf["figura_id"] not in seen:
                    seen.add(mf["figura_id"])
                    atribs.append((mf["figura_id"], _effective_sentiment(mf, fallback=sent)))
        elif m.get("figura_id"):
            atribs.append((m["figura_id"], sent))
        for fid, fs in atribs:
            fa = a["figs"][fid]
            fa["n"] += 1
            fa["imp"] += imp
            fa["fav" if fs == "Favorable" else "desf" if fs == "Desfavorable" else "neu"] += imp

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
) -> dict[str, Any]:
    """Aggregate processed menciones over the last period_days into figura_metricas, series_diarias, temas, and tema_figuras."""
    now_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    since_utc = now_utc - timedelta(days=period_days)
    periodo = f"{period_days}d"

    mentions = _select_all(
        sb,
        "menciones",
        {
            "campana_id": f"eq.{ctx.campana_id}",
            "estado": "eq.Procesada",
            "publicada_en": f"gte.{since_utc.isoformat()}",
        },
        fallback_limit=10000,
        # Only what the rollup reads: select=* pulled every text column of 40k+ rows.
        select=MENCION_COLS,
    )

    # Also filter in Python in case a mock or client didn't evaluate gte.
    window_mentions: list[dict[str, Any]] = []
    for m in mentions:
        pub_dt = _parse_iso_datetime(m.get("publicada_en"))
        if pub_dt is None or pub_dt < since_utc:
            continue
        window_mentions.append(m)

    mf_rows = _select_all(
        sb,
        "mencion_figuras",
        {"campana_id": f"eq.{ctx.campana_id}"},
        fallback_limit=20000,
    )
    mf_by_mention: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for mf in mf_rows:
        mid = mf.get("mencion_id")
        if mid and mf.get("figura_id"):
            mf_by_mention[mid].append(mf)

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

    def _add_daily(entidad: str, entidad_id: str, fecha_str: str, sent: str, alcance: int, imp: int) -> None:
        bucket = daily[(entidad, entidad_id, fecha_str)]
        bucket["menciones"] += 1
        bucket["impacto"] += imp
        if sent == "Favorable":
            bucket["favorable"] += 1
            bucket["impacto_favorable"] += imp
        elif sent == "Desfavorable":
            bucket["desfavorable"] += 1
            bucket["impacto_desfavorable"] += imp
        else:
            bucket["neutral"] += 1
        bucket["alcance"] += alcance

    for m in window_mentions:
        pub_dt = _parse_iso_datetime(m.get("publicada_en"))
        assert pub_dt is not None
        fecha_str = pub_dt.astimezone(CARACAS_TZ).date().isoformat()

        sent = _effective_sentiment(m)
        alcance = int(m.get("alcance") or 0)
        is_media = _is_media_mention(m)
        is_high = m.get("importancia") == "alto"
        imp = _impacto(m)

        # Campaign-level daily series.
        _add_daily("campana", ctx.campana_id, fecha_str, sent, alcance, imp)

        # Tema-level daily series and counts.
        tema_id = m.get("tema_id")
        if tema_id:
            tema_counts[tema_id] += 1
            _add_daily("tema", tema_id, fecha_str, sent, alcance, imp)

        # Evento-level daily series.
        evento_id = m.get("evento_id")
        if evento_id:
            _add_daily("evento", evento_id, fecha_str, sent, alcance, imp)

        # Figure attribution: prefer mencion_figuras when present, else primary figura_id.
        mid = m.get("id")
        attributions: list[tuple[str, str]] = []
        if mid and mid in mf_by_mention:
            seen_fids: set[str] = set()
            for mf in mf_by_mention[mid]:
                fid = mf["figura_id"]
                if fid in seen_fids:
                    continue
                seen_fids.add(fid)
                attributions.append((fid, _effective_sentiment(mf, fallback=sent)))
        elif m.get("figura_id"):
            attributions.append((m["figura_id"], sent))

        for fid, fig_sent in attributions:
            st = fig_stats[fid]
            st["menciones"] += 1
            st["alcance"] += alcance
            st["imp"] += imp
            if is_media:
                st["notas_medios"] += 1
            if fig_sent == "Favorable":
                st["fav"] += 1
                st["imp_fav"] += imp
            elif fig_sent == "Desfavorable":
                st["desf"] += 1
                st["imp_desf"] += imp
                if is_high:
                    st["imp_high_neg"] += imp
                if is_media:
                    st["imp_media_neg"] += imp
            else:
                st["neu"] += 1
                st["imp_neu"] += imp
            _add_daily("figura", fid, fecha_str, fig_sent, alcance, imp)
            if tema_id:
                # Topic × figure sentiment is impact-weighted too; menciones stays a count.
                tf_st = tema_fig_stats[(tema_id, fid)]
                tf_st["menciones"] += 1
                if fig_sent == "Favorable":
                    tf_st["fav"] += imp
                elif fig_sent == "Desfavorable":
                    tf_st["desf"] += imp
                else:
                    tf_st["neu"] += imp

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

    evento_updates, participante_updates = _recompute_eventos(sb, ctx, mf_by_mention)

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
                sb.update("temas", {"id": f"eq.{tid}"}, patch)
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
                sb.update("eventos", {"id": f"eq.{eid}"}, patch)
            for pid, patch in participante_updates:
                sb.update("evento_participantes", {"id": f"eq.{pid}"}, patch)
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
        "mentions_aggregated": len(window_mentions),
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

        def select(
            self,
            table: str,
            filters: dict[str, str] | None = None,
            select: str = "*",
            limit: int | None = None,
        ) -> list[dict[str, Any]]:
            rows = list(self.tables.get(table, []))
            for col, expr in (filters or {}).items():
                if expr.startswith("eq."):
                    val = expr[3:]
                    rows = [r for r in rows if str(r.get(col)) == val]
                elif expr.startswith("gte."):
                    bound = _parse_iso_datetime(expr[4:])
                    rows = [
                        r
                        for r in rows
                        if bound is None
                        or (_parse_iso_datetime(r.get(col)) is not None and _parse_iso_datetime(r.get(col)) >= bound)  # type: ignore[operator]
                    ]
            if limit is not None:
                rows = rows[:limit]
            return [dict(r) for r in rows]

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
            "menciones": [
                {
                    "id": "m-1",
                    "campana_id": "camp-1",
                    "canal": "X",
                    "fuente_tipo": "Red social",
                    "publicada_en": "2026-11-29T15:00:00+00:00",
                    "figura_id": "fig-mcm",
                    "tema_id": "tema-econ",
                    "evento_id": "ev-mitin",
                    "sentimiento": "Desfavorable",
                    "sentimiento_manual": "Favorable",  # manual override must win
                    "importancia": "alto",
                    "alcance": 50000,
                    "estado": "Procesada",
                },
                {
                    "id": "m-2",
                    "campana_id": "camp-1",
                    "canal": "Medio digital",
                    "fuente_tipo": "Medio digital",
                    "publicada_en": "2026-11-29T18:00:00+00:00",
                    "figura_id": "fig-dr",
                    "tema_id": "tema-econ",
                    "evento_id": None,
                    "sentimiento": "Desfavorable",
                    "sentimiento_manual": None,
                    "importancia": "alto",
                    "alcance": 20000,
                    "estado": "Procesada",
                },
                {
                    "id": "m-3",
                    "campana_id": "camp-1",
                    "canal": "Radio",
                    "fuente_tipo": "Radio",
                    "publicada_en": "2026-11-28T14:00:00+00:00",
                    "figura_id": "fig-mcm",
                    "tema_id": None,
                    "evento_id": "ev-mitin",
                    "sentimiento": "Neutral",
                    "sentimiento_manual": None,
                    "importancia": "bajo",
                    "alcance": 3000,
                    "estado": "Procesada",
                },
                {
                    "id": "m-4-prev7d",
                    "campana_id": "camp-1",
                    "canal": "X",
                    "fuente_tipo": "Red social",
                    "publicada_en": "2026-11-20T15:00:00+00:00",  # previous 7d window
                    "figura_id": None,
                    "tema_id": "tema-econ",
                    "evento_id": None,
                    "sentimiento": "Neutral",
                    "sentimiento_manual": None,
                    "importancia": "bajo",
                    "alcance": 1000,
                    "estado": "Procesada",
                },
                {
                    "id": "m-old",
                    "campana_id": "camp-1",
                    "canal": "X",
                    "fuente_tipo": "Red social",
                    "publicada_en": "2026-09-01T12:00:00+00:00",  # outside 30d window
                    "figura_id": "fig-mcm",
                    "sentimiento": "Desfavorable",
                    "alcance": 99999,
                    "estado": "Procesada",
                },
                {
                    "id": "m-pending",
                    "campana_id": "camp-1",
                    "canal": "X",
                    "publicada_en": "2026-11-29T12:00:00+00:00",
                    "figura_id": "fig-mcm",
                    "sentimiento": "Desfavorable",
                    "estado": "Por procesar",  # must be ignored
                },
            ],
            "mencion_figuras": [
                {"campana_id": "camp-1", "mencion_id": "m-1", "figura_id": "fig-mcm", "sentimiento": "Desfavorable", "sentimiento_manual": "Favorable"},
                {"campana_id": "camp-1", "mencion_id": "m-1", "figura_id": "fig-dr", "sentimiento": "Desfavorable", "sentimiento_manual": None},
            ],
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
