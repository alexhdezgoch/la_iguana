"""Scheduled report generator and optional Resend mailer for La Iguana.

Builds structured JSON + Spanish HTML summaries from `figura_metricas`,
`series_diarias`, and open `alertas`, inserting rows into `reporte_envios`.
Python 3 stdlib only. Never prints API keys.
"""
from __future__ import annotations

import html
import json
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any

from .env import get_env
from .models import CARACAS_TZ, CampaignContext
from .supabase_client import SupabaseClient
from .text_utils import fold, iso_utc

OPEN_ALERT_STATES = {"Nueva", "En revisión"}
RESEND_API_URL = "https://api.resend.com/emails"
DEFAULT_FROM_EMAIL = "La Iguana <reportes@laiguana.app>"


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


def _is_recurring(report: dict[str, Any]) -> bool:
    freq = fold(str(report.get("frecuencia") or ""))
    return any(k in freq for k in ("diari", "seman", "quincen", "mensu"))


def _is_report_due(report: dict[str, Any], now: datetime) -> bool:
    proximo = _parse_iso(report.get("proximo_envio"))
    if proximo is None:
        # Only recurring reports bootstrap without a date. "Una vez" is sent on request
        # and "Por evento" gets its date from the app; neither may fire on every run.
        return _is_recurring(report)
    return proximo <= now


def _next_send_time(report: dict[str, Any], now: datetime) -> str | None:
    freq = fold(str(report.get("frecuencia") or ""))
    if not freq:
        return None
    if "diari" in freq:
        delta = timedelta(days=1)
    elif "seman" in freq:
        delta = timedelta(days=7)
    elif "quincen" in freq:
        delta = timedelta(days=15)
    elif "mensu" in freq:
        delta = timedelta(days=30)
    else:
        return None
    return iso_utc(now + delta)


def _period_window(report: dict[str, Any], now: datetime) -> tuple[datetime, datetime]:
    freq = fold(str(report.get("frecuencia") or ""))
    if "seman" in freq:
        return now - timedelta(days=7), now
    if "mensu" in freq:
        return now - timedelta(days=30), now
    return now - timedelta(hours=24), now


def _resolve_recipient_emails(
    report: dict[str, Any],
    personas_by_id: dict[str, dict[str, Any]],
) -> list[str]:
    destinatarios = report.get("destinatarios")
    if not isinstance(destinatarios, list):
        return []
    emails: list[str] = []
    seen: set[str] = set()
    for item in destinatarios:
        if not isinstance(item, dict):
            continue
        email = (item.get("email") or "").strip()
        if not email and item.get("persona_id"):
            persona = personas_by_id.get(str(item["persona_id"]))
            if persona:
                email = (persona.get("email") or "").strip()
        if email and "@" in email and email.lower() not in seen:
            seen.add(email.lower())
            emails.append(email)
    return emails


def _count_destinatarios(report: dict[str, Any], resolved_emails: list[str]) -> int:
    dests = report.get("destinatarios")
    if isinstance(dests, list) and dests:
        return len(dests)
    return len(resolved_emails)


def _select_primary_metrics(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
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
    return sorted(chosen.values(), key=lambda r: int(r.get("menciones") or 0), reverse=True)


def _summarize_series(series_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Aggregate recent daily mentions (preferring campana series, else summing figura rows)."""
    campana_rows = [r for r in series_rows if r.get("entidad") == "campana"]
    if campana_rows:
        ordered = sorted(campana_rows, key=lambda r: str(r.get("fecha") or ""))
        return [
            {
                "fecha": r.get("fecha"),
                "menciones": int(r.get("menciones") or 0),
                "favorable": r.get("favorable"),
                "neutral": r.get("neutral"),
                "desfavorable": r.get("desfavorable"),
            }
            for r in ordered[-7:]
        ]

    by_date: dict[str, int] = {}
    for r in series_rows:
        if r.get("entidad") != "figura":
            continue
        fecha = str(r.get("fecha") or "")
        if not fecha:
            continue
        by_date[fecha] = by_date.get(fecha, 0) + int(r.get("menciones") or 0)
    return [{"fecha": d, "menciones": by_date[d]} for d in sorted(by_date.keys())[-7:]]


def _build_html_summary(
    titulo: str,
    campana_nombre: str,
    periodo_str: str,
    figuras_summary: list[dict[str, Any]],
    series_summary: list[dict[str, Any]],
    open_alerts: list[dict[str, Any]],
) -> str:
    esc = html.escape
    total_menciones = sum(int(f.get("menciones") or 0) for f in figuras_summary)
    alta_alerts = sum(1 for a in open_alerts if a.get("severidad") == "Alta")

    fig_rows_html = []
    for f in figuras_summary:
        neto = f.get("neto")
        neto_str = f"{neto:+d}" if isinstance(neto, int) else "—"
        riesgo = f.get("riesgo")
        riesgo_nivel = f.get("riesgo_nivel") or ""
        riesgo_str = f"{riesgo} ({riesgo_nivel})" if riesgo is not None else "—"
        fig_rows_html.append(
            "<tr>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;'>{esc(str(f['nombre']))}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;'>{esc(str(f.get('relacion') or ''))}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;'>{int(f.get('menciones') or 0):,}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;'>{esc(neto_str)}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;'>{esc(riesgo_str)}</td>"
            "</tr>"
        )
    if not fig_rows_html:
        fig_rows_html.append(
            "<tr><td colspan='5' style='padding:8px;color:#6b7280;'>Sin métricas registradas para este periodo.</td></tr>"
        )

    alert_items_html = []
    for al in open_alerts[:10]:
        sev = esc(str(al.get("severidad") or "Media"))
        txt = esc(str(al.get("texto") or ""))
        val = esc(str(al.get("valor") or ""))
        suffix = f" ({val})" if val else ""
        alert_items_html.append(
            f"<li style='margin-bottom:6px;'><strong>[{sev}]</strong> {txt}{suffix}</li>"
        )
    if not alert_items_html:
        alert_items_html.append("<li style='color:#6b7280;'>Sin alertas abiertas en este corte.</li>")

    series_items_html = []
    for pt in series_summary:
        series_items_html.append(
            f"<li style='margin-bottom:4px;'>{esc(str(pt.get('fecha')))}: "
            f"<strong>{int(pt.get('menciones') or 0):,}</strong> menciones</li>"
        )
    if not series_items_html:
        series_items_html.append("<li style='color:#6b7280;'>Sin serie diaria disponible.</li>")

    return (
        "<!doctype html>"
        "<html lang='es'><head><meta charset='utf-8'></head>"
        "<body style='font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;"
        "color:#111827;line-height:1.5;max-width:680px;margin:0 auto;padding:24px;'>"
        f"<h1 style='font-size:20px;margin:0 0 4px 0;'>{esc(titulo)}</h1>"
        f"<p style='margin:0 0 16px 0;color:#4b5563;font-size:13px;'>"
        f"{esc(campana_nombre)} · {esc(periodo_str)}</p>"
        "<div style='background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px 16px;margin-bottom:20px;'>"
        f"<strong>Resumen ejecutivo:</strong> {total_menciones:,} menciones acumuladas entre "
        f"{len(figuras_summary)} figura(s), con {len(open_alerts)} alerta(s) abierta(s) "
        f"({alta_alerts} de severidad alta)."
        "</div>"
        "<h2 style='font-size:15px;margin:0 0 8px 0;'>Métricas por figura</h2>"
        "<table style='width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px;'>"
        "<thead><tr style='background:#f3f4f6;text-align:left;'>"
        "<th style='padding:6px 8px;'>Figura</th>"
        "<th style='padding:6px 8px;'>Relación</th>"
        "<th style='padding:6px 8px;text-align:right;'>Menciones</th>"
        "<th style='padding:6px 8px;text-align:right;'>Neto</th>"
        "<th style='padding:6px 8px;text-align:right;'>Riesgo</th>"
        "</tr></thead>"
        f"<tbody>{''.join(fig_rows_html)}</tbody></table>"
        "<h2 style='font-size:15px;margin:0 0 8px 0;'>Evolución diaria reciente</h2>"
        f"<ul style='padding-left:18px;font-size:13px;margin:0 0 20px 0;'>{''.join(series_items_html)}</ul>"
        "<h2 style='font-size:15px;margin:0 0 8px 0;'>Alertas abiertas</h2>"
        f"<ul style='padding-left:18px;font-size:13px;margin:0 0 20px 0;'>{''.join(alert_items_html)}</ul>"
        "<p style='font-size:11px;color:#6b7280;border-top:1px solid #e5e7eb;padding-top:10px;'>"
        "Generado automáticamente por La Iguana."
        "</p></body></html>"
    )


def _send_via_resend(
    api_key: str,
    from_email: str,
    to_emails: list[str],
    subject: str,
    html_body: str,
    timeout: int = 20,
) -> dict[str, Any]:
    payload = json.dumps(
        {
            "from": from_email,
            "to": to_emails,
            "subject": subject,
            "html": html_body,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        RESEND_API_URL,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"Resend API failed ({exc.code}): {detail}") from exc


def generate_due_reports(
    sb: SupabaseClient,
    ctx: CampaignContext,
    send_email: bool = False,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Generate due campaign reports and optionally send them via Resend."""
    now = datetime.now(timezone.utc)
    now_iso = iso_utc(now)
    now_local = now.astimezone(CARACAS_TZ)

    reports = sb.select(
        "reportes",
        {"campana_id": f"eq.{ctx.campana_id}", "estado": "eq.Activo"},
    )
    due_reports = [r for r in reports if _is_report_due(r, now)]

    metricas_rows = sb.select("figura_metricas", {"campana_id": f"eq.{ctx.campana_id}"})
    series_rows = sb.select("series_diarias", {"campana_id": f"eq.{ctx.campana_id}"})
    all_alerts = sb.select("alertas", {"campana_id": f"eq.{ctx.campana_id}"})

    open_alerts = [a for a in all_alerts if a.get("estado") in OPEN_ALERT_STATES]
    severity_rank = {"Alta": 0, "Media": 1, "Baja": 2}
    open_alerts.sort(key=lambda a: (severity_rank.get(str(a.get("severidad")), 9), str(a.get("detectada_en") or "")))

    fig_by_id = {f["id"]: f for f in ctx.figuras if f.get("id")}
    primary_metrics = _select_primary_metrics(metricas_rows)
    figuras_summary: list[dict[str, Any]] = []
    for m in primary_metrics:
        fid = str(m["figura_id"])
        fig = fig_by_id.get(fid, {})
        figuras_summary.append(
            {
                "figura_id": fid,
                "nombre": fig.get("nombre") or fid,
                "relacion": fig.get("relacion") or "A observar",
                "periodo": m.get("periodo") or "30d",
                "menciones": int(m.get("menciones") or 0),
                "participacion": m.get("participacion"),
                "favorable": m.get("favorable"),
                "neutral": m.get("neutral"),
                "desfavorable": m.get("desfavorable"),
                "neto": m.get("neto"),
                "riesgo": m.get("riesgo"),
                "riesgo_nivel": m.get("riesgo_nivel"),
            }
        )

    series_summary = _summarize_series(series_rows)
    campana_nombre = str(ctx.campana.get("nombre") or ctx.campana_id)

    # Only fetch personas if we might need email addresses for sending.
    personas_by_id: dict[str, dict[str, Any]] = {}
    if send_email and not dry_run and due_reports:
        org_id = ctx.campana.get("org_id")
        if org_id:
            for p in sb.select("personas", {"org_id": f"eq.{org_id}"}):
                if p.get("id"):
                    personas_by_id[str(p["id"])] = p

    resend_key = get_env("RESEND_API_KEY") if (send_email and not dry_run) else None
    from_email = get_env("RESEND_FROM_EMAIL", DEFAULT_FROM_EMAIL) or DEFAULT_FROM_EMAIL

    envios_created = 0
    emails_sent = 0
    envios_summary: list[dict[str, Any]] = []

    for report in due_reports:
        report_id = report.get("id")
        report_nombre = str(report.get("nombre") or "Reporte")
        p_start, p_end = _period_window(report, now)
        fecha_label = now_local.strftime("%Y-%m-%d")
        titulo = f"{report_nombre} · {fecha_label}"
        periodo_str = (
            f"Del {p_start.astimezone(CARACAS_TZ).strftime('%d/%m %H:%M')} "
            f"al {p_end.astimezone(CARACAS_TZ).strftime('%d/%m %H:%M')} (VET)"
        )

        html_summary = _build_html_summary(
            titulo=titulo,
            campana_nombre=campana_nombre,
            periodo_str=periodo_str,
            figuras_summary=figuras_summary,
            series_summary=series_summary,
            open_alerts=open_alerts,
        )

        contenido: dict[str, Any] = {
            "tipo_doc": report.get("tipo") or report_nombre,
            "titulo": titulo,
            "meta": f"{campana_nombre} · {periodo_str}",
            "generado_en": now_iso,
            "resumen": {
                "total_menciones": sum(int(f["menciones"]) for f in figuras_summary),
                "figuras_monitoreadas": len(figuras_summary),
                "alertas_abiertas": len(open_alerts),
                "alertas_altas": sum(1 for a in open_alerts if a.get("severidad") == "Alta"),
            },
            "figuras": figuras_summary,
            "series_diarias": series_summary,
            "alertas_abiertas": [
                {
                    "id": a.get("id"),
                    "severidad": a.get("severidad"),
                    "estado": a.get("estado"),
                    "texto": a.get("texto"),
                    "valor": a.get("valor"),
                    "figura_id": a.get("figura_id"),
                }
                for a in open_alerts[:15]
            ],
            "html": html_summary,
        }

        recipient_emails = _resolve_recipient_emails(report, personas_by_id)
        dest_count = _count_destinatarios(report, recipient_emails)

        estado = "Pendiente de envío"
        enviado_en: str | None = None
        entregados = 0
        extra: dict[str, Any] = {"send_email_requested": bool(send_email)}

        if send_email and not dry_run and resend_key and recipient_emails:
            resp = _send_via_resend(
                api_key=resend_key,
                from_email=from_email,
                to_emails=recipient_emails,
                subject=f"{titulo} — {campana_nombre}",
                html_body=html_summary,
            )
            estado = "Enviado"
            enviado_en = now_iso
            entregados = len(recipient_emails)
            emails_sent += 1
            if resp.get("id"):
                extra["resend_id"] = resp["id"]
        elif send_email and not dry_run and not resend_key:
            extra["nota"] = "RESEND_API_KEY no configurada; guardado como Pendiente de envío."
        elif send_email and not dry_run and not recipient_emails:
            extra["nota"] = "Sin correos de destinatarios resueltos; guardado como Pendiente de envío."

        envio_row: dict[str, Any] = {
            "campana_id": ctx.campana_id,
            "reporte_id": report_id,
            "titulo": titulo,
            "periodo_inicio": iso_utc(p_start),
            "periodo_fin": iso_utc(p_end),
            "generado_en": now_iso,
            "enviado_en": enviado_en,
            "estado": estado,
            "destinatarios": dest_count,
            "entregados": entregados,
            "contenido": contenido,
            "extra": extra,
        }

        if not dry_run:
            sb.insert("reporte_envios", envio_row, returning=True)
            envios_created += 1
            if report_id:
                patch: dict[str, Any] = {"ultimo_envio": now_iso}
                # Always move proximo_envio: next slot for recurring reports, cleared for
                # one-off / per-event ones so the next run does not send them again.
                patch["proximo_envio"] = _next_send_time(report, now)
                sb.update("reportes", {"id": f"eq.{report_id}"}, patch)

        envios_summary.append(
            {
                "reporte_id": report_id,
                "titulo": titulo,
                "estado": estado,
                "enviado_en": enviado_en,
                "destinatarios": dest_count,
                "entregados": entregados,
            }
        )

    return {
        "campana_id": ctx.campana_id,
        "dry_run": dry_run,
        "send_email": send_email,
        "reports_checked": len(reports),
        "reports_due": len(due_reports),
        "envios_created": envios_created,
        "emails_sent": emails_sent,
        "envios": envios_summary,
    }


if __name__ == "__main__":
    # Offline self-test using an in-memory mock SupabaseClient (no network calls).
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
                        rows = [r for r in rows if str(r.get(col)) == target]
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
            "reportes": [
                {
                    "id": "rep-diario",
                    "campana_id": "camp-1",
                    "nombre": "Corte diario",
                    "tipo": "Corte diario",
                    "frecuencia": "Diario",
                    "estado": "Activo",
                    "proximo_envio": iso_utc(now_utc - timedelta(minutes=10)),
                    "destinatarios": [{"email": "comando@ejemplo.org"}, {"persona_id": "p-1"}],
                },
                {
                    "id": "rep-futuro",
                    "campana_id": "camp-1",
                    "nombre": "Semanal de narrativas",
                    "tipo": "Semanal",
                    "frecuencia": "Semanal",
                    "estado": "Activo",
                    "proximo_envio": iso_utc(now_utc + timedelta(days=3)),
                    "destinatarios": [{"email": "dir@ejemplo.org"}],
                },
                {
                    "id": "rep-una-vez",
                    "campana_id": "camp-1",
                    "nombre": "Resumen para el cliente",
                    "tipo": "Resumen",
                    "frecuencia": "Una vez",
                    "estado": "Activo",
                    "proximo_envio": None,
                },
                {
                    "id": "rep-evento",
                    "campana_id": "camp-1",
                    "nombre": "Post-evento",
                    "tipo": "Post-evento",
                    "frecuencia": "Por evento",
                    "estado": "Activo",
                    "proximo_envio": iso_utc(now_utc - timedelta(minutes=5)),
                    "destinatarios": [{"email": "dir@ejemplo.org"}],
                },
                {
                    "id": "rep-pausado",
                    "campana_id": "camp-1",
                    "nombre": "Reporte pausado",
                    "tipo": "Corte diario",
                    "estado": "Pausado",
                    "proximo_envio": None,
                },
            ],
            "personas": [
                {"id": "p-1", "org_id": "org-1", "nombre": "Lucía G.", "email": "lucia@ejemplo.org"}
            ],
            "figura_metricas": [
                {
                    "campana_id": "camp-1",
                    "figura_id": "fig-propia",
                    "periodo": "30d",
                    "menciones": 3050,
                    "participacion": 31.0,
                    "favorable": 44,
                    "neutral": 29,
                    "desfavorable": 27,
                    "neto": 17,
                    "riesgo": 42,
                    "riesgo_nivel": "Medio",
                },
                {
                    "campana_id": "camp-1",
                    "figura_id": "fig-rival",
                    "periodo": "30d",
                    "menciones": 2400,
                    "participacion": 24.5,
                    "desfavorable": 52,
                    "neto": -14,
                    "riesgo": 78,
                    "riesgo_nivel": "Alto",
                },
            ],
            "series_diarias": [
                {
                    "campana_id": "camp-1",
                    "entidad": "campana",
                    "entidad_id": "camp-1",
                    "fecha": "2026-11-29",
                    "menciones": 1820,
                },
                {
                    "campana_id": "camp-1",
                    "entidad": "campana",
                    "entidad_id": "camp-1",
                    "fecha": "2026-11-30",
                    "menciones": 2140,
                },
            ],
            "alertas": [
                {
                    "id": "al-1",
                    "campana_id": "camp-1",
                    "severidad": "Alta",
                    "estado": "Nueva",
                    "texto": "El índice de riesgo de Carlos Gómez alcanzó 78 (Alto).",
                    "valor": "78 (Alto)",
                    "figura_id": "fig-rival",
                },
                {
                    "id": "al-closed",
                    "campana_id": "camp-1",
                    "severidad": "Baja",
                    "estado": "Resuelta",
                    "texto": "Alerta ya cerrada.",
                },
            ],
            "reporte_envios": [],
        }
    )

    ctx = CampaignContext(
        campana_id="camp-1",
        campana={"id": "camp-1", "org_id": "org-1", "nombre": "Presidenciales 2027"},
        figuras=[
            {"id": "fig-propia", "nombre": "Ana Pérez", "relacion": "Propia"},
            {"id": "fig-rival", "nombre": "Carlos Gómez", "relacion": "Rival"},
        ],
    )

    dry = generate_due_reports(mock_sb, ctx, send_email=True, dry_run=True)  # type: ignore[arg-type]
    assert dry["reports_checked"] == 4  # diario, futuro, una vez, por evento (pausado filtered)
    assert dry["reports_due"] == 2  # diario + por evento; "Una vez" without a date never auto-fires
    assert dry["envios_created"] == 0
    assert dry["emails_sent"] == 0
    assert len(mock_sb.tables["reporte_envios"]) == 0

    res = generate_due_reports(mock_sb, ctx, send_email=False, dry_run=False)  # type: ignore[arg-type]
    assert res["reports_due"] == 2
    assert res["envios_created"] == 2
    assert res["emails_sent"] == 0
    assert len(mock_sb.tables["reporte_envios"]) == 2
    evento = next(r for r in mock_sb.tables["reportes"] if r["id"] == "rep-evento")
    assert evento["proximo_envio"] is None, "per-event report must not stay due after sending"

    envio = next(e for e in mock_sb.tables["reporte_envios"] if e["reporte_id"] == "rep-diario")
    assert envio["estado"] == "Pendiente de envío"
    assert envio["enviado_en"] is None
    assert envio["contenido"]["resumen"]["alertas_abiertas"] == 1
    assert "<html lang='es'>" in envio["contenido"]["html"]
    assert "Ana Pérez" in envio["contenido"]["html"]

    # Verify proximo_envio moved into the future so immediate re-run is not due.
    res2 = generate_due_reports(mock_sb, ctx, send_email=False, dry_run=False)  # type: ignore[arg-type]
    assert res2["reports_due"] == 0
    assert res2["envios_created"] == 0

    print("reports.py self-test OK:", res)
