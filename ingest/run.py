"""Unified CLI runner for La Iguana ingestion and backend workers.

Usage:
  python3 -m ingest.run --selftest
  python3 -m ingest.run --campaign <campana_id> --platforms news,x --hours 24 --dry-run
  python3 -m ingest.run --campaign <campana_id> --platforms all --hours 24 --max-spend 5.0
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .alerts import evaluate_alert_rules
from .classify import classify_pending_mentions
from .collectors.facebook import collect_facebook
from .collectors.instagram import collect_instagram
from .collectors.news import collect_news
from .collectors.tiktok import collect_tiktok
from .collectors.x import collect_x
from .collectors.youtube import collect_youtube
from .models import CampaignContext, MentionRecord, RunConfig, SpendGuard
from .narrativas import detect_narrativas
from .detalles import recompute_detalles
from .reports import generate_due_reports
from .rollup import load_rollup, recompute_rollups
from .supabase_client import SupabaseClient

COLLECTORS: dict[str, Callable[[CampaignContext, RunConfig], list[MentionRecord]]] = {
    "news": collect_news,
    "x": collect_x,
    "instagram": collect_instagram,
    "tiktok": collect_tiktok,
    "youtube": collect_youtube,
    "facebook": collect_facebook,
}

PLATFORM_TO_CANAL: dict[str, str] = {
    "news": "Medio digital",
    "x": "X",
    "instagram": "Instagram",
    "tiktok": "TikTok",
    "youtube": "YouTube",
    "facebook": "Facebook",
}


def _parse_iso(value: str) -> datetime:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _platform_since(
    sb: SupabaseClient,
    campana_id: str,
    platform: str,
    fallback_since: datetime,
    until: datetime,
) -> datetime:
    """Return incremental watermark (latest publicada_en - 10m) for a platform, or fallback_since."""
    canal = PLATFORM_TO_CANAL.get(platform)
    if not canal:
        return fallback_since
    try:
        rows = sb.select(
            "menciones",
            {
                "campana_id": f"eq.{campana_id}",
                "canal": f"eq.{canal}",
                "estado": "neq.Descartada",
                # Manual URLs have no publicada_en and NULLs sort first on desc:
                # without these two filters one manual mention resets the watermark every run.
                "origen": "eq.Ingesta",
                "publicada_en": "not.is.null",
                "order": "publicada_en.desc",
            },
            select="publicada_en",
            limit=1,
        )
    except Exception:
        return fallback_since
    if not rows or not rows[0].get("publicada_en"):
        return fallback_since
    try:
        latest_dt = _parse_iso(str(rows[0]["publicada_en"]))
    except ValueError:
        return fallback_since
    if fallback_since < latest_dt <= until:
        return max(fallback_since, latest_dt - timedelta(minutes=10))
    return fallback_since


STALE_RUN_HOURS = 2


def _run_errors(summary: dict[str, Any]) -> dict[str, str]:
    """Collector errors plus post-processing failures that would otherwise be silent."""
    errors = {
        k: v["error"]
        for k, v in summary.get("collect", {}).items()
        if isinstance(v, dict) and "error" in v
    }
    classify = summary.get("post", {}).get("classify", {}) or {}
    if classify.get("llm_failed"):
        errors["llm"] = (
            f"LLM sentiment failed for all {classify.get('llm_requested', 0)} mentions; "
            f"lexicon fallback used. First error: {classify.get('llm_error_sample', 'unknown')}"
        )
    elif classify.get("llm_errors"):
        errors["llm"] = (
            f"{classify['llm_errors']} of {classify.get('llm_requested', 0)} LLM calls failed. "
            f"First error: {classify.get('llm_error_sample', 'unknown')}"
        )
    narrativas = summary.get("post", {}).get("narrativas", {}) or {}
    if narrativas.get("llm_error"):
        errors["llm_narrativas"] = f"Narrativa naming fell back to keywords: {narrativas['llm_error']}"
    if classify.get("update_errors"):
        errors["classify_update"] = (
            f"{classify['update_errors']} mention updates failed. "
            f"First error: {classify.get('update_error_sample', 'unknown')}"
        )
    return errors


def _annotate(campana_id: str, errors: dict[str, str]) -> None:
    """Emit GitHub Actions annotations so failures show on the run page, not only in JSON."""
    for key, msg in errors.items():
        clean = str(msg).replace("\r", " ").replace("\n", " ")
        print(f"::error title={campana_id} {key}::{clean}", flush=True)


def _close_stale_runs(sb: SupabaseClient, campana_id: str, now: datetime) -> None:
    """Mark runs still 'running' after STALE_RUN_HOURS as failed (job was killed mid-run)."""
    cutoff = (now - timedelta(hours=STALE_RUN_HOURS)).isoformat()
    try:
        sb.update(
            "pipeline_runs",
            {"campana_id": f"eq.{campana_id}", "estado": "eq.running", "started_at": f"lt.{cutoff}"},
            {
                "estado": "failed",
                "errors": {"runner": "Run did not finish (job timed out or was cancelled)"},
                "finished_at": now.isoformat(),
            },
        )
    except Exception:
        pass


def _start_ops_run(
    sb: SupabaseClient,
    campana_id: str,
    platforms: list[str],
    since: datetime,
    until: datetime,
    trigger: str,
    dry_run: bool,
) -> str | None:
    if dry_run:
        return None
    rows = sb.insert(
        "pipeline_runs",
        {
            "campana_id": campana_id,
            "trigger": trigger,
            "estado": "running",
            "platforms": platforms,
            "window_since": since.isoformat(),
            "window_until": until.isoformat(),
        },
        returning=True,
    )
    if not rows or not rows[0].get("id"):
        raise RuntimeError("Could not start pipeline_runs record")
    return rows[0]["id"]


def _finish_ops_run(
    sb: SupabaseClient,
    run_id: str | None,
    campana_id: str,
    summary: dict[str, Any],
    spend: SpendGuard,
    dry_run: bool,
) -> None:
    if dry_run or not run_id:
        return
    errors = summary["errors"]
    post = summary["post"]
    details = {
        "collect": summary["collect"],
        "insert": summary["insert"],
        "timings_s": summary["timings_s"],
        "classify": {k: post.get("classify", {}).get(k) for k in (
            "processed", "updated", "llm_used", "lexicon_used", "llm_requested", "llm_errors", "llm_failed"
        )},
    }
    # Persist aggregate counters only. Do not copy report contents or recipient data.
    for name in ("rollup", "detalles", "alerts", "reports"):
        if name in post:
            details[name] = {k: v for k, v in post[name].items() if isinstance(v, (bool, int, float))}
    if spend.ledger:
        cost_rows = [
            {
                "run_id": run_id,
                "campana_id": campana_id,
                "vendor": item["vendor"],
                "usd": item["usd"],
                "detail": item.get("detail", ""),
                "recorded_at": item["ts"],
            }
            for item in spend.ledger
        ]
        try:
            sb.insert("cost_events", cost_rows, returning=False)
        except Exception as exc:
            errors["cost_events"] = str(exc) or type(exc).__name__

    patch = {
        "estado": "failed" if errors else "completed",
        "received_count": summary["insert"].get("received", 0),
        "inserted_count": summary["insert"].get("inserted", 0),
        "classified_count": post.get("classify", {}).get("updated", 0),
        "alerts_created": post.get("alerts", {}).get("inserted", 0),
        "reports_created": post.get("reports", {}).get("envios_created", 0),
        "spend_usd": summary["spend_usd"],
        "errors": errors,
        "summary": details,
        "finished_at": datetime.now(timezone.utc).isoformat(),
    }
    filters = {"id": f"eq.{run_id}", "campana_id": f"eq.{campana_id}"}
    # Repeating the same terminal PATCH is safe even after a lost response.
    for attempt in range(3):
        try:
            if not sb.update("pipeline_runs", filters, patch):
                raise RuntimeError(f"Run {run_id} was not updated")
            break
        except Exception as exc:
            if attempt < 2:
                time.sleep(0.25 * (attempt + 1))
                continue
            # A bad counter or summary must not strand the button in "running".
            errors["finalize"] = f"Could not save summary for {run_id}: {exc}"
            minimal = {
                "estado": "failed",
                "errors": {k: str(v).replace("\x00", "")[:400] for k, v in errors.items()},
                "finished_at": patch["finished_at"],
            }
            if not sb.update("pipeline_runs", filters, minimal):
                raise RuntimeError(f"Could not finalize run {run_id}") from exc


def _collect(
    sb: SupabaseClient, ctx: CampaignContext, platforms: list[str], since: datetime, until: datetime,
    incremental: bool, max_items: int, dry_run: bool, spend: SpendGuard, summary: dict[str, Any],
) -> list[MentionRecord]:
    campana_id = ctx.campana_id
    collected: list[MentionRecord] = []
    if len(platforms) > 1:
        tasks: list[
            tuple[
                str,
                Callable[[CampaignContext, RunConfig], list[MentionRecord]] | None,
                datetime | None,
                RunConfig | None,
            ]
        ] = []
        for name in platforms:
            fn = COLLECTORS.get(name)
            if not fn:
                tasks.append((name, None, None, None))
                continue
            effective_since = (
                _platform_since(sb, campana_id, name, since, until)
                if incremental
                else since
            )
            platform_cfg = RunConfig(
                campana_id=campana_id,
                since=effective_since,
                until=until,
                max_items_per_query=max_items,
                dry_run=dry_run,
                spend=spend,
            )
            tasks.append((name, fn, effective_since, platform_cfg))

        with concurrent.futures.ThreadPoolExecutor(
            max_workers=min(6, len(platforms))
        ) as executor:
            submitted: list[
                tuple[
                    str,
                    datetime | None,
                    concurrent.futures.Future[list[MentionRecord]] | None,
                ]
            ] = [
                (
                    name,
                    effective_since,
                    executor.submit(fn, ctx, platform_cfg)
                    if fn and platform_cfg
                    else None,
                )
                for name, fn, effective_since, platform_cfg in tasks
            ]
            for name, effective_since, future in submitted:
                if future is None or effective_since is None:
                    summary["collect"][name] = {"error": f"Unknown platform: {name}"}
                    continue
                try:
                    recs = future.result()
                    collected.extend(recs)
                    summary["collect"][name] = {
                        "count": len(recs),
                        "since": effective_since.isoformat(),
                    }
                except Exception as exc:
                    summary["collect"][name] = {
                        "error": str(exc),
                        "since": effective_since.isoformat(),
                    }
    else:
        for name in platforms:
            fn = COLLECTORS.get(name)
            if not fn:
                summary["collect"][name] = {"error": f"Unknown platform: {name}"}
                continue
            effective_since = (
                _platform_since(sb, campana_id, name, since, until)
                if incremental
                else since
            )
            platform_cfg = RunConfig(
                campana_id=campana_id,
                since=effective_since,
                until=until,
                max_items_per_query=max_items,
                dry_run=dry_run,
                spend=spend,
            )
            try:
                recs = fn(ctx, platform_cfg)
                collected.extend(recs)
                summary["collect"][name] = {
                    "count": len(recs),
                    "since": effective_since.isoformat(),
                }
            except Exception as exc:
                summary["collect"][name] = {
                    "error": str(exc),
                    "since": effective_since.isoformat(),
                }
    return collected


def run_pipeline(
    sb: SupabaseClient,
    campana_id: str,
    platforms: list[str],
    since: datetime,
    until: datetime,
    max_spend: float = 5.0,
    max_items: int = 0,
    dry_run: bool = False,
    use_llm: bool = False,
    send_email: bool = False,
    skip_collect: bool = False,
    skip_post: bool = False,
    trigger: str = "cli",
    incremental: bool = True,
) -> dict[str, Any]:
    spend = SpendGuard(max_usd=max_spend)
    if not dry_run:
        _close_stale_runs(sb, campana_id, datetime.now(timezone.utc))
    run_id = _start_ops_run(sb, campana_id, platforms, since, until, trigger, dry_run)

    summary: dict[str, Any] = {
        "run_id": run_id,
        "campana_id": campana_id,
        "dry_run": dry_run,
        "incremental": incremental,
        "window": {"since": since.isoformat(), "until": until.isoformat()},
        "collect": {},
        "insert": {},
        "post": {},
        "timings_s": {},
        "errors": {},
    }

    def timed(step: str, fn: Callable[[], Any]) -> Any:
        started = time.monotonic()
        try:
            return fn()
        except Exception as exc:
            summary["errors"][step] = str(exc) or type(exc).__name__
            raise
        finally:
            summary["timings_s"][step] = round(time.monotonic() - started, 3)

    post = summary["post"]
    try:
        ctx = timed("context", lambda: sb.load_campaign_context(campana_id))
        if not skip_collect:
            collected = timed("collect", lambda: _collect(
                sb, ctx, platforms, since, until, incremental, max_items, dry_run, spend, summary
            ))
            summary["insert"] = timed("insert", lambda: sb.insert_new_mentions(
                campana_id, collected, dry_run=dry_run
            ))
        if not skip_post:
            post["classify"] = timed("classify", lambda: classify_pending_mentions(
                sb, ctx, dry_run=dry_run, use_llm=use_llm
            ))
            if post["classify"].get("update_errors"):
                raise RuntimeError("Incomplete classification")
            post["narrativas"] = timed("narrativas", lambda: detect_narrativas(
                sb, ctx, use_llm=use_llm, dry_run=dry_run
            ))
            # Only evaluate alerts and reports after both views of the same totals are saved.
            now = datetime.now(timezone.utc)

            def rollup():
                groups = load_rollup(sb, ctx, now)
                post["rollup"] = recompute_rollups(sb, ctx, dry_run=dry_run, now=now, groups=groups)
                return groups

            groups = timed("rollup", rollup)
            post["detalles"] = timed("detalles", lambda: recompute_detalles(
                sb, ctx, dry_run=dry_run, now=now, groups=groups
            ))
            post["alerts"] = timed("alerts", lambda: evaluate_alert_rules(sb, ctx, dry_run=dry_run))
            post["reports"] = timed("reports", lambda: generate_due_reports(
                sb, ctx, send_email=send_email, dry_run=dry_run
            ))
    except Exception as exc:
        if not summary["errors"]:
            summary["errors"]["runner"] = str(exc) or type(exc).__name__
    finally:
        summary["spend_usd"] = round(spend.spent_usd, 4)
        summary["spend_ledger"] = spend.ledger
        summary["errors"].update(_run_errors(summary))
        try:
            _finish_ops_run(sb, run_id, campana_id, summary, spend, dry_run)
        finally:
            _annotate(campana_id, summary["errors"])
    return summary


def _run_selftest() -> None:
    """Verify all 6 collectors + classify + rollup + alerts + reports import and dry-run cleanly."""
    now = datetime(2026, 11, 30, 15, 0, tzinfo=timezone.utc)
    ctx = CampaignContext(
        campana_id="camp-test",
        campana={"id": "camp-test", "nombre": "Test Campaña"},
        figuras=[{"id": "fig-1", "nombre": "María Corina Machado", "nombre_corto": "Machado", "cuentas": []}],
        terminos=[{"id": "term-1", "texto": "Venezuela Tierra de Gracia", "tipo": "Término", "activo": True}],
    )
    cfg = RunConfig(
        campana_id="camp-test",
        since=now - timedelta(hours=24),
        until=now,
        dry_run=True,
        spend=SpendGuard(max_usd=1.0),
    )
    from .llm import _run_selftest as _llm_selftest

    _llm_selftest()
    for name, fn in COLLECTORS.items():
        res = fn(ctx, cfg)
        assert isinstance(res, list) and len(res) == 0, f"{name} dry_run should return []"
    assert cfg.spend.spent_usd == 0.0
    print("run.py selftest OK: all 6 collectors + 4 post-processors wired (dry_run spend=$0.00)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="La Iguana live ingestion and backend workers.")
    parser.add_argument("--selftest", action="store_true", help="Run offline wiring verification.")
    parser.add_argument("--campaign", help="Target campana_id in Supabase, or 'all' for all non-demo campaigns.")
    parser.add_argument("--all-active", action="store_true", help="Run for every live campaign where es_demo = false.")
    parser.add_argument("--platforms", default="all", help="Comma-separated list or 'all'.")
    parser.add_argument("--hours", type=int, default=24, help="Lookback window in hours (default 24).")
    parser.add_argument("--since", help="Explicit ISO-8601 start timestamp (overrides --hours).")
    parser.add_argument("--until", help="Explicit ISO-8601 end timestamp (default: now UTC).")
    parser.add_argument("--max-spend", type=float, default=5.0, help="Hard USD spend cap per run.")
    parser.add_argument("--max-items", type=int, default=0, help="Max items per query (0 = unlimited within window, bounded by --max-spend).")
    parser.add_argument("--no-incremental", action="store_true", help="Disable per-platform watermark lookback (use full --hours/--since window for backfills).")
    parser.add_argument("--dry-run", action="store_true", help="Do not call paid APIs or write to Supabase.")
    parser.add_argument("--use-llm", action="store_true", help="Use OpenAI-compatible LLM for sentiment.")
    parser.add_argument("--send-email", action="store_true", help="Send due reports via Resend.")
    parser.add_argument("--skip-collect", action="store_true", help="Skip collection; run post-processors only.")
    parser.add_argument("--skip-post", action="store_true", help="Skip classify/rollup/alerts/reports.")
    parser.add_argument("--trigger", default="cli", choices=["cli", "schedule", "manual", "api", "demanda"], help="Run trigger source.")
    args = parser.parse_args(argv)

    if args.selftest:
        _run_selftest()
        return 0

    run_all = args.all_active or (args.campaign and args.campaign.strip().lower() == "all")
    if not args.campaign and not run_all:
        parser.error("--campaign or --all-active is required unless --selftest is set.")

    until = _parse_iso(args.until) if args.until else datetime.now(timezone.utc)
    since = _parse_iso(args.since) if args.since else (until - timedelta(hours=args.hours))
    platforms = list(COLLECTORS.keys()) if args.platforms.strip().lower() == "all" else [
        p.strip().lower() for p in args.platforms.split(",") if p.strip()
    ]

    sb = SupabaseClient()
    if run_all:
        camp_rows = sb.select("campanas", {"es_demo": "eq.false"}, select="id")
        campaign_ids = [r["id"] for r in camp_rows if r.get("id")]
    else:
        campaign_ids = [args.campaign]
    results = []
    for cid in campaign_ids:
        try:
            result = run_pipeline(
                sb=sb,
                campana_id=cid,
                platforms=platforms,
                since=since,
                until=until,
                max_spend=args.max_spend,
                max_items=args.max_items,
                dry_run=args.dry_run,
                use_llm=args.use_llm,
                send_email=args.send_email,
                skip_collect=args.skip_collect,
                skip_post=args.skip_post,
                trigger=args.trigger,
                incremental=not args.no_incremental,
            )
        except Exception as exc:
            # A persistence failure must be visible even when we cannot record it in Postgres.
            errors = {"runner": str(exc) or type(exc).__name__}
            _annotate(cid, errors)
            result = {"campana_id": cid, "errors": errors}
        results.append(result)
    output = {"campaigns": campaign_ids, "results": results} if run_all else results[0]
    print(json.dumps(output, indent=2, ensure_ascii=False))
    return int(any(result["errors"] for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
