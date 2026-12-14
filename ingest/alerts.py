"""Alert rule evaluator for La Iguana backend workers.

Evaluates active `reglas_alerta` for a campaign against current `figura_metricas`
and recent `series_diarias`, deduplicating open alerts within 24 hours.
Python 3 stdlib only.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .models import CampaignContext
from .supabase_client import SupabaseClient
from .text_utils import fold, iso_utc

OPEN_ALERT_STATES = {"Nueva", "En revisión"}
VALID_SEVERITIES = {"Alta", "Media", "Baja"}
OPERATORS = {
    ">": lambda a, b: a > b,
    ">=": lambda a, b: a >= b,
    "<": lambda a, b: a < b,
    "<=": lambda a, b: a <= b,
}


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    raw = ts.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _normalize_metric(rule: dict[str, Any], condicion: dict[str, Any]) -> str | None:
    raw = fold(str(condicion.get("metrica") or "")).strip()
    if raw in {"riesgo", "desfavorable", "neto", "menciones", "impacto"}:
        return raw
    if "impacto" in raw or "alcance" in raw:
        return "impacto"
    if "riesgo" in raw:
        return "riesgo"
    if "desfavorable" in raw or "negativ" in raw:
        return "desfavorable"
    if "neto" in raw or "sentimiento" in raw:
        return "neto"
    if "mencion" in raw or "volumen" in raw:
        return "menciones"

    tipo = fold(str(rule.get("tipo") or ""))
    unidad = fold(str(condicion.get("unidad") or ""))
    if "riesgo" in tipo or "indice" in unidad:
        return "riesgo"
    if "desfavorable" in tipo:
        return "desfavorable"
    if "sentimiento" in tipo or "neto" in tipo:
        return "neto"
    if "impacto" in tipo:
        return "impacto"
    if "volumen" in tipo or "mencion" in tipo:
        return "menciones"
    return None


def _normalize_operator(metrica: str, condicion: dict[str, Any]) -> str:
    op = str(condicion.get("operador") or "").strip()
    if op in OPERATORS:
        return op
    return "<" if metrica == "neto" else ">="


def _normalize_severity(raw_severity: str | None, value: float, threshold: float) -> str:
    if raw_severity in VALID_SEVERITIES:
        return str(raw_severity)
    # Handle "Según tamaño" or custom values deterministically.
    denom = max(abs(threshold), 1.0)
    ratio = abs(value - threshold) / denom
    if ratio >= 0.35:
        return "Alta"
    if ratio >= 0.10:
        return "Media"
    return "Baja"


def _resolve_target_figures(
    rule: dict[str, Any],
    condicion: dict[str, Any],
    ctx: CampaignContext,
    metricas_by_figura: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    fig_by_id: dict[str, dict[str, Any]] = {f["id"]: f for f in ctx.figuras if f.get("id")}
    for fid in metricas_by_figura:
        if fid not in fig_by_id:
            fig_by_id[fid] = {"id": fid, "nombre": fid, "relacion": "A observar"}

    if rule.get("figura_id"):
        fid = str(rule["figura_id"])
        return [fig_by_id.get(fid, {"id": fid, "nombre": fid, "relacion": "A observar"})]

    alcance = condicion.get("alcance")
    if isinstance(alcance, dict):
        figura_ids = alcance.get("figura_ids")
        if isinstance(figura_ids, list) and figura_ids:
            return [fig_by_id[fid] for fid in figura_ids if fid in fig_by_id]
        relaciones = alcance.get("relaciones")
        if isinstance(relaciones, list) and relaciones:
            allowed = {fold(str(r)) for r in relaciones}
            return [
                f for f in fig_by_id.values() if fold(str(f.get("relacion") or "")) in allowed
            ]
    return list(fig_by_id.values())


def _select_latest_metrics(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Pick one metric row per figura_id, preferring 30d then 7d then first seen."""
    priority = {"30d": 0, "7d": 1, "24h": 2}
    chosen: dict[str, dict[str, Any]] = {}
    for row in rows:
        fid = row.get("figura_id")
        if not fid:
            continue
        if fid not in chosen:
            chosen[fid] = row
        else:
            cur_p = priority.get(str(chosen[fid].get("periodo") or ""), 99)
            new_p = priority.get(str(row.get("periodo") or ""), 99)
            if new_p < cur_p:
                chosen[fid] = row
    return chosen


def _group_series_by_figura(rows: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if row.get("entidad") != "figura":
            continue
        eid = row.get("entidad_id")
        if not eid:
            continue
        grouped.setdefault(str(eid), []).append(row)
    for eid in grouped:
        grouped[eid].sort(key=lambda r: str(r.get("fecha") or ""))
    return grouped


def _measure_metric(
    metrica: str,
    condicion: dict[str, Any],
    metrica_row: dict[str, Any] | None,
    series: list[dict[str, Any]],
) -> tuple[float | None, str, list[int]]:
    """Return (measured_value, human_value_label, chart_series)."""
    if metrica == "riesgo":
        val = metrica_row.get("riesgo") if metrica_row else None
        if val is None:
            return None, "", []
        fval = float(val)
        nivel = (metrica_row or {}).get("riesgo_nivel") or (
            "Alto" if fval >= 75 else "Medio" if fval >= 40 else "Bajo"
        )
        return fval, f"{int(round(fval))} ({nivel})", [int(round(fval))]

    if metrica == "desfavorable":
        # Share of impact that is unfavorable (figura_metricas is impact-weighted).
        val = metrica_row.get("desfavorable") if metrica_row else None
        hist = [p for p in (_pct_desf_ponderado(r) for r in series[-14:]) if p is not None]
        if val is None and hist:
            val = hist[-1]
        if val is None:
            return None, "", []
        fval = float(val)
        return fval, f"{int(round(fval))}% del impacto", hist or [int(round(fval))]

    if metrica == "neto":
        val = metrica_row.get("neto") if metrica_row else None
        if val is None:
            return None, "", []
        fval = float(val)
        sign = "+" if fval > 0 else ""
        return fval, f"{sign}{int(round(fval))}", [int(round(fval))]

    if metrica == "impacto":
        vals = [int(r.get("impacto") or 0) for r in series[-14:]]
        if not vals:
            if metrica_row and metrica_row.get("impacto") is not None:
                vals = [int(metrica_row["impacto"])]
            else:
                return None, "", []
        latest = vals[-1]
        unidad = str(condicion.get("unidad") or "").strip()
        if "veces" in fold(unidad) and len(vals) >= 2:
            veces = _veces_lo_habitual(vals)
            return veces, f"impacto {_compacto(latest)} ({veces:.1f} veces lo habitual)", vals
        if unidad == "%" and len(vals) >= 2:
            prior = vals[:-1]
            baseline = sum(prior) / len(prior)
            pct = (100.0 if latest > 0 else 0.0) if baseline <= 0 else ((latest - baseline) / baseline) * 100.0
            sign = "+" if pct > 0 else ""
            return pct, f"impacto {_compacto(latest)} ({sign}{pct:.0f}%)", vals
        return float(latest), f"impacto {_compacto(latest)}", vals

    if metrica == "menciones":
        counts = [int(r.get("menciones") or 0) for r in series[-14:]]
        if not counts:
            if metrica_row and metrica_row.get("menciones") is not None:
                c = int(metrica_row["menciones"])
                counts = [c]
            else:
                return None, "", []
        latest = counts[-1]
        unidad = str(condicion.get("unidad") or "").strip()
        if "veces" in fold(unidad) and len(counts) >= 2:
            veces = _veces_lo_habitual(counts)
            return veces, f"{latest:,} menciones ({veces:.1f} veces lo habitual)", counts
        if unidad == "%" and len(counts) >= 2:
            prior = counts[:-1]
            baseline = sum(prior) / len(prior)
            if baseline <= 0:
                pct = 100.0 if latest > 0 else 0.0
            else:
                pct = ((latest - baseline) / baseline) * 100.0
            sign = "+" if pct > 0 else ""
            return pct, f"{latest:,} menciones ({sign}{pct:.0f}%)", counts
        return float(latest), f"{latest:,} menciones", counts

    return None, "", []


def _veces_lo_habitual(vals: list[int]) -> float:
    """Latest value over the average of the previous ones ("2.0" = twice the usual)."""
    prior = vals[:-1]
    baseline = sum(prior) / len(prior)
    if baseline <= 0:
        return float(vals[-1] > 0) * 99.0
    return vals[-1] / baseline


def _pct_desf_ponderado(row: dict[str, Any]) -> int | None:
    imp = row.get("impacto")
    if not imp:
        return None
    return int(round(int(row.get("impacto_desfavorable") or 0) * 100 / int(imp)))


def _compacto(n: int) -> str:
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f} M".replace(".0 ", " ")
    if n >= 10_000:
        return f"{n / 1000:.0f} mil"
    return f"{n:,}"


def _format_threshold(metrica: str, operador: str, umbral: float, condicion: dict[str, Any]) -> str:
    unidad = str(condicion.get("unidad") or "").strip()
    num_str = f"{int(umbral)}" if float(umbral).is_integer() else f"{umbral:.1f}"
    if unidad == "%" or metrica == "desfavorable":
        return f"{operador} {num_str}%"
    if metrica == "riesgo":
        return f"{operador} {num_str} (índice)"
    if metrica == "neto":
        return f"{operador} {num_str} pts"
    if "veces" in fold(unidad):
        return f"{operador} {num_str} veces lo habitual"
    if metrica == "impacto":
        return f"{operador} {num_str} de impacto"
    return f"{operador} {num_str} menciones"


def _build_alert_copy(
    rule: dict[str, Any],
    figura: dict[str, Any],
    metrica: str,
    operador: str,
    umbral: float,
    valor_label: str,
    umbral_label: str,
    ventana: str,
) -> tuple[str, str, str]:
    fig_name = figura.get("nombre") or figura.get("nombre_corto") or figura.get("id")
    rule_name = rule.get("nombre") or "Regla de alerta"
    if metrica == "riesgo":
        tipo = "Riesgo"
        texto = f"El índice de riesgo de {fig_name} alcanzó {valor_label}."
    elif metrica == "desfavorable":
        tipo = "Sentimiento"
        texto = f"El sentimiento desfavorable de {fig_name} llegó a {valor_label}."
    elif metrica == "neto":
        tipo = "Sentimiento"
        texto = f"El sentimiento neto de {fig_name}, ponderado por impacto, se ubicó en {valor_label}."
    elif metrica == "impacto":
        tipo = "Volumen"
        texto = f"Pico de impacto para {fig_name}: {valor_label}."
    else:
        tipo = "Volumen"
        texto = f"Pico de menciones para {fig_name}: {valor_label}."

    explicacion = (
        f'La regla "{rule_name}" detectó {metrica} = {valor_label} para {fig_name} '
        f"en {ventana.lower()}, cumpliendo la condición {operador} {umbral:g} ({umbral_label})."
    )
    return tipo, texto, explicacion


MIN_MENCIONES_CAIDA = 20  # por semana; con menos, una caída de "puntos" es ruido


def _es_caida_de_neto(rule: dict[str, Any], condicion: dict[str, Any], metrica: str) -> bool:
    """Reglas tipo "Sentimiento neto baja 5 puntos en 7 días": miden el cambio, no el valor."""
    if metrica != "neto":
        return False
    texto = fold(f"{rule.get('tipo') or ''} {condicion.get('texto') or ''}")
    return "baja" in texto or "cae" in texto or "caida" in texto


def _caida_de_neto(series: list[dict[str, Any]], dias: int = 7) -> tuple[float | None, str, list[int]]:
    """Puntos que bajó el neto: semana anterior menos la última. None si alguna semana tiene poca base."""
    def neto(rows: list[dict[str, Any]]) -> float | None:
        total = sum(int(r.get("menciones") or 0) for r in rows)
        if total < MIN_MENCIONES_CAIDA:
            return None
        fav = sum(int(r.get("favorable") or 0) for r in rows)
        desf = sum(int(r.get("desfavorable") or 0) for r in rows)
        return (fav - desf) * 100.0 / total

    ultima, previa = series[-dias:], series[-2 * dias : -dias]
    ahora, antes = neto(ultima), neto(previa)
    if ahora is None or antes is None:
        return None, "", []
    caida = antes - ahora
    return caida, f"bajó {caida:.0f} puntos (de {antes:+.0f} a {ahora:+.0f})", [int(round(antes)), int(round(ahora))]


def evaluate_alert_rules(
    sb: SupabaseClient,
    ctx: CampaignContext,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Evaluate active alert rules for a campaign and create non-duplicate alerts."""
    now = datetime.now(timezone.utc)
    now_iso = iso_utc(now)
    cutoff_30d_iso = iso_utc(now - timedelta(days=30))

    rules = sb.select(
        "reglas_alerta",
        {"campana_id": f"eq.{ctx.campana_id}", "activa": "eq.true"},
    )
    metricas_rows = sb.select("figura_metricas", {"campana_id": f"eq.{ctx.campana_id}"})
    series_rows = sb.select("series_diarias", {"campana_id": f"eq.{ctx.campana_id}"})
    open_states = ",".join(f'"{e}"' for e in sorted(OPEN_ALERT_STATES))
    existing_alerts = sb.select(
        "alertas",
        {"campana_id": f"eq.{ctx.campana_id}", "estado": f"in.({open_states})"},
        select="id,regla_id,figura_id,disparos,estado,detalle",
    )

    metricas_by_figura = _select_latest_metrics(metricas_rows)
    series_by_figura = _group_series_by_figura(series_rows)

    # While an alert for (rule, figure) is open, a new trigger folds into it
    # ("3 disparos") instead of creating a copy, however old the open alert is.
    open_by_key: dict[tuple[str | None, str | None], dict[str, Any]] = {}
    for al in existing_alerts:
        open_by_key.setdefault((al.get("regla_id"), al.get("figura_id")), al)

    triggered_alerts: list[dict[str, Any]] = []
    skipped_duplicates = 0
    inserted_count = 0
    auto_resolved = 0

    for rule in rules:
        rule_id = rule.get("id")
        condicion = rule.get("condicion")
        if not isinstance(condicion, dict):
            continue

        metrica = _normalize_metric(rule, condicion)
        if not metrica:
            continue

        raw_umbral = condicion.get("umbral")
        if raw_umbral is None:
            continue
        try:
            umbral = float(raw_umbral)
        except (TypeError, ValueError):
            continue

        caida = _es_caida_de_neto(rule, condicion, metrica)
        # A drop rule fires when the drop reaches the threshold (before: "neto < 5", so an ally
        # sitting at 0 fired on every run although nothing dropped).
        operador = ">=" if caida else _normalize_operator(metrica, condicion)
        comparator = OPERATORS[operador]
        ventana = str(condicion.get("ventana") or "Últimas 24 h")
        targets = _resolve_target_figures(rule, condicion, ctx, metricas_by_figura)

        rule_triggers = 0
        for figura in targets:
            fid = figura.get("id")
            if not fid:
                continue

            if caida:
                value, valor_label, chart_series = _caida_de_neto(series_by_figura.get(fid, []))
            else:
                value, valor_label, chart_series = _measure_metric(
                    metrica,
                    condicion,
                    metricas_by_figura.get(fid),
                    series_by_figura.get(fid, []),
                )
            dedup_key = (rule_id, fid)
            open_alert = open_by_key.get(dedup_key)

            if value is None:
                continue
            if not comparator(value, umbral):
                # The condition stopped holding: an untouched automatic alert closes itself, so the
                # next crossing opens a fresh alert instead of folding forever into a stale one
                # (Dec 10-14: every rule had an open alert, so no new alert appeared for days).
                if open_alert is not None and open_alert.get("estado") == "Nueva" and open_alert.get("id"):
                    if not dry_run:
                        sb.update(
                            "alertas",
                            {"id": f"eq.{open_alert['id']}", "estado": "eq.Nueva"},
                            {
                                "estado": "Resuelta",
                                "resuelta_en": now_iso,
                                "motivo_cierre": f"Se cerró sola: la condición dejó de cumplirse ({valor_label}).",
                            },
                        )
                        sb.insert(
                            "alerta_actividad",
                            {
                                "campana_id": ctx.campana_id,
                                "alerta_id": open_alert["id"],
                                "texto": f"Se cerró sola: {valor_label} ya no cumple la regla.",
                                "creada_en": now_iso,
                            },
                            returning=False,
                        )
                    open_by_key.pop(dedup_key, None)
                    auto_resolved += 1
                continue

            if open_alert is not None:
                skipped_duplicates += 1
                rule_triggers += 1
                if not dry_run and open_alert.get("id"):
                    open_alert["disparos"] = int(open_alert.get("disparos") or 1) + 1
                    detalle = dict(open_alert.get("detalle") or {})
                    detalle["ultimo_disparo"] = now_iso
                    detalle["valor_numerico"] = round(value, 2)
                    if chart_series:
                        detalle.setdefault("grafica", {})["serie"] = chart_series
                    open_alert["detalle"] = detalle
                    sb.update(
                        "alertas",
                        {"id": f"eq.{open_alert['id']}"},
                        {"disparos": open_alert["disparos"], "valor": valor_label, "detalle": detalle},
                    )
                continue

            umbral_label = _format_threshold(metrica, operador, umbral, condicion)
            tipo, texto, explicacion = _build_alert_copy(
                rule, figura, metrica, operador, umbral, valor_label, umbral_label, ventana
            )
            if caida:
                umbral_label = f"baja de {umbral:g} puntos o más"
                texto = f"El sentimiento neto de {figura.get('nombre') or fid} {valor_label} en 7 días."
            severidad = _normalize_severity(rule.get("severidad"), value, umbral)

            alert_row: dict[str, Any] = {
                "campana_id": ctx.campana_id,
                "regla_id": rule_id,
                "severidad": severidad,
                "estado": "Nueva",
                "tipo": tipo,
                "texto": texto,
                "explicacion": explicacion,
                "valor": valor_label,
                "umbral": umbral_label,
                "ventana": ventana,
                "disparos": 1,
                "figura_id": fid,
                "narrativa_id": rule.get("narrativa_id"),
                "detectada_en": now_iso,
                "detalle": {
                    "metrica": metrica,
                    "operador": operador,
                    "valor_numerico": round(value, 2),
                    "umbral_numerico": umbral,
                    "grafica": {
                        "metrica": metrica,
                        "serie": chart_series,
                        "umbral": umbral,
                    },
                },
            }

            triggered_alerts.append(alert_row)
            rule_triggers += 1

            if not dry_run:
                created = sb.insert("alertas", alert_row, returning=True)
                inserted_count += 1
                open_by_key[dedup_key] = created[0] if created else dict(alert_row)
                if created and created[0].get("id"):
                    sb.insert(
                        "alerta_actividad",
                        {
                            "campana_id": ctx.campana_id,
                            "alerta_id": created[0]["id"],
                            "texto": f'Alerta generada automáticamente por la regla "{rule.get("nombre", rule_id)}".',
                            "creada_en": now_iso,
                        },
                        returning=False,
                    )

        if rule_triggers > 0 and not dry_run and rule_id:
            # Triggers of alerts detected in the last 30 days (folded repeats included).
            recent = sb.select(
                "alertas",
                {"regla_id": f"eq.{rule_id}", "detectada_en": f"gte.{cutoff_30d_iso}"},
                select="disparos",
            )
            sb.update(
                "reglas_alerta",
                {"id": f"eq.{rule_id}"},
                {
                    "ultimo_disparo": now_iso,
                    "disparos_30d": sum(int(a.get("disparos") or 1) for a in recent),
                },
            )

    return {
        "campana_id": ctx.campana_id,
        "dry_run": dry_run,
        "rules_evaluated": len(rules),
        "triggered": len(triggered_alerts),
        "inserted": inserted_count,
        "skipped_duplicates": skipped_duplicates,
        "auto_resolved": auto_resolved,
        "alerts": triggered_alerts,
    }


if __name__ == "__main__":
    # Offline self-test using an in-memory mock SupabaseClient.
    import copy

    class _MockSupabase:
        def __init__(self, tables: dict[str, list[dict[str, Any]]]) -> None:
            self.tables = {k: [dict(r) for r in v] for k, v in tables.items()}
            self._seq = 0

        def select(
            self,
            table: str,
            filters: dict[str, str] | None = None,
            select: str = "*",
            limit: int | None = None,
        ) -> list[dict[str, Any]]:
            rows = list(self.tables.get(table, []))
            if filters:
                for col, expr in filters.items():
                    if expr.startswith("eq."):
                        target = expr[3:]
                        if target == "true":
                            rows = [r for r in rows if r.get(col) is True]
                        elif target == "false":
                            rows = [r for r in rows if r.get(col) is False]
                        else:
                            rows = [r for r in rows if str(r.get(col)) == target]
                    elif expr.startswith("in.("):
                        allowed = {v.strip().strip('"') for v in expr[4:-1].split(",")}
                        rows = [r for r in rows if str(r.get(col)) in allowed]
                    elif expr.startswith("gte."):
                        rows = [r for r in rows if str(r.get(col) or "") >= expr[4:]]
            if limit is not None:
                rows = rows[:limit]
            return rows

        def insert(
            self,
            table: str,
            rows: list[dict[str, Any]] | dict[str, Any],
            returning: bool = True,
        ) -> list[dict[str, Any]]:
            payload = rows if isinstance(rows, list) else [rows]
            created: list[dict[str, Any]] = []
            for row in payload:
                self._seq += 1
                item = dict(row)
                item.setdefault("id", f"{table}-{self._seq}")
                self.tables.setdefault(table, []).append(item)
                created.append(item)
            return created if returning else []

        def update(
            self,
            table: str,
            filters: dict[str, str],
            patch: dict[str, Any],
        ) -> list[dict[str, Any]]:
            updated: list[dict[str, Any]] = []
            for row in self.tables.get(table, []):
                match = True
                for col, expr in filters.items():
                    if expr.startswith("eq.") and str(row.get(col)) != expr[3:]:
                        match = False
                        break
                if match:
                    row.update(patch)
                    updated.append(row)
            return updated

    now_utc = datetime.now(timezone.utc)
    mock_sb = _MockSupabase(
        {
            "reglas_alerta": [
                {
                    "id": "r-riesgo",
                    "campana_id": "camp-1",
                    "nombre": "Riesgo alto en rivales",
                    "tipo": "Riesgo",
                    "severidad": "Alta",
                    "activa": True,
                    "disparos_30d": 2,
                    "condicion": {
                        "metrica": "riesgo",
                        "operador": ">=",
                        "umbral": 75,
                        "ventana": "24 h",
                        "alcance": {"relaciones": ["Rival"]},
                    },
                },
                {
                    "id": "r-neg",
                    "campana_id": "camp-1",
                    "nombre": "Sentimiento desfavorable alto",
                    "tipo": "Sentimiento",
                    "severidad": "Media",
                    "activa": True,
                    "disparos_30d": 0,
                    "condicion": {
                        "metrica": "desfavorable",
                        "operador": ">",
                        "umbral": 40,
                        "ventana": "24 h",
                    },
                },
                {
                    "id": "r-neto",
                    "campana_id": "camp-1",
                    "nombre": "Caída de sentimiento neto",
                    "tipo": "Sentimiento",
                    "severidad": "Según tamaño",
                    "activa": True,
                    "disparos_30d": 1,
                    "condicion": {
                        "metrica": "neto",
                        "operador": "<=",
                        "umbral": -10,
                        "ventana": "24 h",
                    },
                },
                {
                    "id": "r-pico",
                    "campana_id": "camp-1",
                    "nombre": "Pico diario de menciones",
                    "tipo": "Volumen",
                    "severidad": "Alta",
                    "activa": True,
                    "disparos_30d": 0,
                    "condicion": {
                        "metrica": "menciones",
                        "operador": ">",
                        "umbral": 500,
                        "ventana": "24 h",
                    },
                },
                {
                    "id": "r-inactiva",
                    "campana_id": "camp-1",
                    "nombre": "Regla apagada",
                    "activa": False,
                    "condicion": {"metrica": "riesgo", "operador": ">=", "umbral": 1},
                },
            ],
            "figura_metricas": [
                {
                    "campana_id": "camp-1",
                    "figura_id": "fig-propia",
                    "periodo": "30d",
                    "menciones": 1200,
                    "desfavorable": 28,
                    "neto": 15,
                    "riesgo": 42,
                    "riesgo_nivel": "Medio",
                },
                {
                    "campana_id": "camp-1",
                    "figura_id": "fig-rival",
                    "periodo": "30d",
                    "menciones": 900,
                    "desfavorable": 55,
                    "neto": -18,
                    "riesgo": 82,
                    "riesgo_nivel": "Alto",
                },
            ],
            "series_diarias": [
                {
                    "campana_id": "camp-1",
                    "entidad": "figura",
                    "entidad_id": "fig-propia",
                    "fecha": "2026-11-29",
                    "menciones": 210,
                },
                {
                    "campana_id": "camp-1",
                    "entidad": "figura",
                    "entidad_id": "fig-propia",
                    "fecha": "2026-11-30",
                    "menciones": 640,
                },
                {
                    "campana_id": "camp-1",
                    "entidad": "figura",
                    "entidad_id": "fig-rival",
                    "fecha": "2026-11-30",
                    "menciones": 300,
                },
            ],
            "alertas": [
                # Open alert for (r-riesgo, fig-rival) detected 3 days ago: a new
                # trigger must fold into it, not create a copy (the old 24 h window did).
                {
                    "id": "existing-1",
                    "campana_id": "camp-1",
                    "regla_id": "r-riesgo",
                    "figura_id": "fig-rival",
                    "estado": "En revisión",
                    "disparos": 1,
                    "detectada_en": iso_utc(now_utc - timedelta(days=3)),
                },
                # Resolved alert for the same pair: closed, so it never absorbs triggers.
                {
                    "id": "closed-1",
                    "campana_id": "camp-1",
                    "regla_id": "r-riesgo",
                    "figura_id": "fig-rival",
                    "estado": "Resuelta",
                    "disparos": 4,
                    "detectada_en": iso_utc(now_utc - timedelta(days=40)),
                }
            ],
            "alerta_actividad": [],
        }
    )
    ctx = CampaignContext(
        campana_id="camp-1",
        campana={"id": "camp-1", "nombre": "Campaña Prueba"},
        figuras=[
            {"id": "fig-propia", "nombre": "Ana Pérez", "relacion": "Propia"},
            {"id": "fig-rival", "nombre": "Carlos Gómez", "relacion": "Rival"},
        ],
    )

    dry = evaluate_alert_rules(mock_sb, ctx, dry_run=True)  # type: ignore[arg-type]
    assert dry["rules_evaluated"] == 4
    assert dry["skipped_duplicates"] == 1
    assert dry["triggered"] == 3
    assert dry["inserted"] == 0
    assert len(mock_sb.tables["alertas"]) == 2
    assert mock_sb.tables["alertas"][0]["disparos"] == 1  # dry run writes nothing

    res = evaluate_alert_rules(mock_sb, ctx, dry_run=False)  # type: ignore[arg-type]
    assert res["triggered"] == 3
    assert res["inserted"] == 3
    assert res["skipped_duplicates"] == 1
    assert len(mock_sb.tables["alertas"]) == 5
    assert len(mock_sb.tables["alerta_actividad"]) == 3
    existing = next(a for a in mock_sb.tables["alertas"] if a["id"] == "existing-1")
    assert existing["disparos"] == 2

    # Re-running immediately must deduplicate all 4 triggered alerts.
    res2 = evaluate_alert_rules(mock_sb, ctx, dry_run=False)  # type: ignore[arg-type]
    assert res2["triggered"] == 0
    assert res2["inserted"] == 0
    assert res2["skipped_duplicates"] == 4
    assert len(mock_sb.tables["alertas"]) == 5
    assert existing["disparos"] == 3

    # The rival's risk drops below the threshold: the untouched "Nueva" alert for r-neto closes
    # itself, while existing-1 ("En revisión", a person took it) stays open.
    sb_c = _MockSupabase(copy.deepcopy(mock_sb.tables))
    existing_c = next(a for a in sb_c.tables["alertas"] if a["id"] == "existing-1")
    rival = next(m for m in sb_c.tables["figura_metricas"] if m["figura_id"] == "fig-rival")
    rival_prev = dict(rival)
    rival.update({"riesgo": 50, "neto": 5, "desfavorable": 20})
    res3 = evaluate_alert_rules(sb_c, ctx, dry_run=False)  # type: ignore[arg-type]
    assert res3["auto_resolved"] == 2, res3  # r-neto and r-neg on the rival
    assert existing_c["estado"] == "En revisión"
    cerradas = [a for a in sb_c.tables["alertas"] if a.get("motivo_cierre", "").startswith("Se cerró sola")]
    assert len(cerradas) == 2 and all(a["estado"] == "Resuelta" for a in cerradas)
    # It crosses again: a fresh alert, not a fold into the closed one.
    rival.update(rival_prev)
    res4 = evaluate_alert_rules(sb_c, ctx, dry_run=False)  # type: ignore[arg-type]
    assert res4["inserted"] == 2, res4

    # "Sentimiento neto baja 5 puntos en 7 días" measures the drop, not the level.
    semana = lambda fav, desf: [{"menciones": 10, "favorable": fav, "desfavorable": desf}] * 7  # noqa: E731
    v, label, _ = _caida_de_neto(semana(6, 2) + semana(4, 3))  # +40 -> +10
    assert v == 30 and "de +40 a +10" in label, (v, label)
    v, _, _ = _caida_de_neto(semana(3, 3) + semana(3, 3))  # flat at 0: no drop
    assert v == 0
    assert _caida_de_neto([{"menciones": 1, "favorable": 1}] * 14)[0] is None  # too thin to judge
    assert _es_caida_de_neto({"tipo": "Sentimiento neto baja"}, {"texto": "Baja 5 puntos en 7 días"}, "neto")
    assert not _es_caida_de_neto({"tipo": "Caída de sentimiento neto"}, {}, "riesgo")

    # disparos_30d counts triggers of alerts detected in the last 30 days, not a running total.
    r_neg = next(r for r in mock_sb.tables["reglas_alerta"] if r["id"] == "r-neg")
    assert r_neg["disparos_30d"] == 2  # one alert, created then folded once
    assert r_neg["ultimo_disparo"] is not None
    r_riesgo = next(r for r in mock_sb.tables["reglas_alerta"] if r["id"] == "r-riesgo")
    assert r_riesgo["disparos_30d"] == 3  # existing-1 now at 3; the 40-day-old closed alert is out

    # Impact spike: today's impact vs the average of the prior days.
    serie_imp = [{"impacto": 10_000}, {"impacto": 10_000}, {"impacto": 2_000_000, "impacto_desfavorable": 1_500_000}]
    v, label, hist = _measure_metric("impacto", {"unidad": "%"}, None, serie_imp)
    assert v is not None and round(v) == 19900 and hist[-1] == 2_000_000, (v, label)
    assert label.startswith("impacto 2 M")
    assert _normalize_metric({}, {"metrica": "Impacto"}) == "impacto"
    assert _normalize_metric({"tipo": "Pico de impacto"}, {"unidad": "veces lo habitual"}) == "impacto"
    v, label, _ = _measure_metric("impacto", {"unidad": "veces lo habitual"}, None, serie_imp)
    assert v == 200.0 and "200.0 veces" in label, (v, label)
    v, _, _ = _measure_metric("menciones", {"unidad": "veces lo habitual"}, None, [{"menciones": 10}, {"menciones": 30}])
    assert v == 3.0
    # Unfavorable history is the share of each day's impact, not a raw count.
    v, label, hist = _measure_metric("desfavorable", {}, {"desfavorable": 70}, serie_imp)
    assert v == 70.0 and hist == [0, 0, 75] and label == "70% del impacto", (v, label, hist)

    print("alerts.py self-test OK:", {k: v for k, v in res.items() if k != "alerts"})
