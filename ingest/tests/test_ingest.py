"""Offline regression tests for the Dec 17 timeouts and campaign lifecycle."""
import contextlib
import io
import unittest
from unittest.mock import patch

from ingest import run
from ingest.supabase_client import SupabaseClient


class Offline:
    def __init__(self, step="rollup"):
        self.step = step
        self.runs = {}
        self.failed_patch = False
        self.calls = []

    def select(self, table, *args, **kwargs):
        if table == "campanas":
            return [{"id": "first"}, {"id": "next"}]
        return []

    def load_campaign_context(self, campaign):
        if self.step == "context" and campaign == "first":
            raise RuntimeError("missing context")
        return run.CampaignContext(campaign, {})

    def insert(self, table, data, **kwargs):
        if table == "cost_events":
            raise RuntimeError("cost insert failed")
        assert table == "pipeline_runs"
        campaign = data["campana_id"]
        self.runs[campaign] = dict(data)
        return [{"id": campaign}]

    def update(self, table, filters, data):
        if table == "pipeline_runs" and "id" in filters:
            if self.step == "reject" and "summary" in data:
                raise RuntimeError("summary refused")
            if self.step == "retry" and not self.failed_patch:
                self.failed_patch = True
                raise RuntimeError("temporary disconnect")
            row = self.runs[filters["id"][3:]]
            row.update(data)
            return [row]
        return []

    def pending_mentions(self, campana_id, limit=None):
        if campana_id == "first" and self.step == "classify":
            raise RuntimeError("57014 pending")
        return []

    def select_all(self, table, params=None, **kwargs):
        if table == "menciones" and params.get("campana_id") == "eq.first":
            if params.get("estado") == "eq.Por procesar" and self.step == "classify":
                raise RuntimeError("57014 pending")
            if params.get("estado") == "eq.Procesada" and "order" not in params:
                raise RuntimeError("57014 full rollup scan")
        return []

    def rpc(self, name, args):
        assert name == "resumen_ingesta"
        self.calls.append(args["p_campana"])
        if self.step in ("rollup", "reject") and args["p_campana"] == "first":
            raise RuntimeError("57014 grouped rollup")
        return dict(menciones=[], figuras=[], eventos=[], participantes=[], medios=[])


class LifecycleTest(unittest.TestCase):
    def execute(self, db, campaign="all"):
        with patch.object(run, "SupabaseClient", return_value=db), contextlib.redirect_stdout(io.StringIO()):
            return run.main(["--campaign", campaign, "--skip-collect"])

    def test_failed_campaign_is_closed_and_next_campaign_runs(self):
        for step in ("classify", "rollup", "context"):
            with self.subTest(step=step):
                db = Offline(step)
                status = self.execute(db)
                self.assertEqual(db.runs["next"]["estado"], "completed")
                self.assertNotEqual(status, 0)
                first = db.runs["first"]
                self.assertEqual(first["estado"], "failed")
                self.assertTrue(first["finished_at"])
                self.assertIn(step, first["errors"])
                if step != "context":
                    self.assertIn("57014", first["errors"][step])
                self.assertNotIn("reports", first["summary"]["timings_s"])
                self.assertNotIn("alerts", first["summary"]["timings_s"])
                summary = db.runs["next"]["summary"]
                self.assertIn("reports", summary["timings_s"])
                self.assertEqual(summary["reports"]["reports_checked"], 0)
                self.assertEqual(summary["alerts"]["rules_evaluated"], 0)
                self.assertEqual(db.calls.count("next"), 1)

    def test_single_campaign_failure(self):
        db = Offline()
        self.assertNotEqual(self.execute(db, "first"), 0)
        self.assertEqual(db.runs["first"]["estado"], "failed")
        self.assertIn("rollup", db.runs["first"]["summary"]["timings_s"])

    def test_rejected_status_payload_falls_back_to_minimal_failure(self):
        db = Offline("reject")
        with patch.object(run.time, "sleep"):
            self.assertEqual(self.execute(db, "first"), 1)
        row = db.runs["first"]
        self.assertEqual(row["estado"], "failed")
        self.assertTrue(row["finished_at"])
        self.assertIn("57014", row["errors"]["rollup"])
        self.assertIn("summary refused", row["errors"]["finalize"])

    def test_cost_insert_failure_is_recorded(self):
        db = Offline("cost")
        spend = run.SpendGuard()
        spend.record("test", 0.01)
        with patch.object(run, "SpendGuard", return_value=spend):
            self.assertEqual(self.execute(db, "first"), 1)
        row = db.runs["first"]
        self.assertEqual(row["estado"], "failed")
        self.assertIn("cost insert failed", row["errors"]["cost_events"])

    def test_every_post_step_reports_failure(self):
        for name, step in (("detect_narrativas", "narrativas"), ("recompute_detalles", "detalles"),
                           ("evaluate_alert_rules", "alerts"), ("generate_due_reports", "reports")):
            with self.subTest(step=step), patch.object(run, name, side_effect=RuntimeError("test failure")):
                db = Offline("ok")
                self.assertEqual(self.execute(db, "first"), 1)
                row = db.runs["first"]
                self.assertEqual(row["estado"], "failed")
                self.assertEqual(row["errors"][step], "test failure")
                self.assertTrue(row["finished_at"])

    def test_insertion_failure_is_terminal(self):
        db = Offline("ok")
        with patch.object(run, "SupabaseClient", return_value=db), patch.object(run, "_collect", return_value=[]), \
                patch.object(db, "insert_new_mentions", create=True, side_effect=RuntimeError("batch rejected")), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(run.main(["--campaign", "first", "--trigger", "demanda"]), 1)
        row = db.runs["first"]
        self.assertEqual(row["trigger"], "demanda")
        self.assertEqual(row["estado"], "failed")
        self.assertEqual(row["errors"]["insert"], "batch rejected")
        self.assertTrue(row["finished_at"])
        self.assertEqual(db.calls, [])

    def test_transient_finalization_failure(self):
        db = Offline("retry")
        self.assertEqual(self.execute(db, "first"), 0)
        self.assertEqual(db.runs["first"]["estado"], "completed")
        self.assertTrue(db.failed_patch)


class PendingTest(unittest.TestCase):
    def test_pending_keyset_has_no_50000_cutoff(self):
        sb = SupabaseClient("http://invalid.localhost", "dummy")
        pages = []

        def request(method, path, params):
            self.assertEqual((method, path), ("GET", "menciones"))
            self.assertNotIn("offset", params)
            self.assertEqual(params["order"], "id.asc")
            self.assertEqual(params["campana_id"], "eq.one")
            self.assertEqual(params["estado"], "eq.Por procesar")
            start = int(params.get("id", "gt.0")[3:]) + 1
            pages.append(start)
            return [{"id": str(i)} for i in range(start, min(start + int(params["limit"]), 50002))]

        with patch.object(sb, "_request", side_effect=request):
            rows = sb.pending_mentions("one")
        self.assertEqual(len(rows), 50001)
        self.assertEqual(len(set(r["id"] for r in rows)), len(rows))
        self.assertEqual(pages[-1], 50001)
