"""Lightweight HTTP API server for Fly.io on-demand pipeline triggers (stdlib only).

Endpoints:
  GET  /health         -> 200 {"ok": true}
  POST /runs/trigger   -> 202 {"accepted": true, "job_id": "..."} (requires Bearer INGEST_API_TOKEN)
"""
from __future__ import annotations

import hmac
import json
import os
import threading
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from .env import get_env
from .run import COLLECTORS, run_pipeline
from .supabase_client import SupabaseClient

_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()


def _authorized(header_value: str | None) -> bool:
    expected = get_env("INGEST_API_TOKEN")
    if not expected:
        return False
    if not header_value or not header_value.startswith("Bearer "):
        return False
    token = header_value.split(" ", 1)[1].strip()
    return hmac.compare_digest(token, expected)


def _run_job(job_id: str, payload: dict[str, Any]) -> None:
    with _JOBS_LOCK:
        _JOBS[job_id]["status"] = "running"
    try:
        until = datetime.now(timezone.utc)
        hours = int(payload.get("hours", 24))
        since = until - timedelta(hours=max(1, min(hours, 168)))
        raw_platforms = payload.get("platforms", "all")
        if raw_platforms == "all":
            platforms = list(COLLECTORS.keys())
        elif isinstance(raw_platforms, list):
            platforms = [str(p).strip().lower() for p in raw_platforms]
        else:
            platforms = [p.strip().lower() for p in str(raw_platforms).split(",") if p.strip()]

        sb = SupabaseClient()
        res = run_pipeline(
            sb=sb,
            campana_id=str(payload["campana_id"]),
            platforms=platforms,
            since=since,
            until=until,
            max_spend=float(payload.get("max_spend", 5.0)),
            max_items=int(payload.get("max_items", 50)),
            dry_run=bool(payload.get("dry_run", False)),
            use_llm=bool(payload.get("use_llm", False)),
            send_email=bool(payload.get("send_email", False)),
            skip_collect=bool(payload.get("skip_collect", False)),
            skip_post=bool(payload.get("skip_post", False)),
            trigger="api",
        )
        with _JOBS_LOCK:
            _JOBS[job_id]["status"] = "completed"
            _JOBS[job_id]["result"] = res
    except Exception as exc:
        with _JOBS_LOCK:
            _JOBS[job_id]["status"] = "failed"
            _JOBS[job_id]["error"] = str(exc)


class IngestAPIHandler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, format: str, *args: Any) -> None:
        return  # Keep stdout clean for structured logs

    def do_GET(self) -> None:
        if self.path == "/health":
            self._send(200, {"ok": True, "service": "la-iguana-ingest"})
            return
        if self.path.startswith("/runs/"):
            if not _authorized(self.headers.get("Authorization")):
                self._send(401, {"error": "Unauthorized"})
                return
            job_id = self.path.split("/runs/", 1)[1].strip()
            with _JOBS_LOCK:
                job = _JOBS.get(job_id)
            if not job:
                self._send(404, {"error": "Job not found"})
                return
            self._send(200, job)
            return
        self._send(404, {"error": "Not found"})

    def do_POST(self) -> None:
        if self.path != "/runs/trigger":
            self._send(404, {"error": "Not found"})
            return
        if not _authorized(self.headers.get("Authorization")):
            self._send(401, {"error": "Unauthorized"})
            return
        length = int(self.headers.get("Content-Length") or "0")
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self._send(400, {"error": "Invalid JSON"})
            return
        if not payload.get("campana_id"):
            self._send(400, {"error": "campana_id is required"})
            return

        job_id = str(uuid.uuid4())
        with _JOBS_LOCK:
            _JOBS[job_id] = {
                "job_id": job_id,
                "campana_id": payload["campana_id"],
                "status": "queued",
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
        thread = threading.Thread(target=_run_job, args=(job_id, payload), daemon=True)
        thread.start()
        self._send(202, {"accepted": True, "job_id": job_id})


def serve() -> None:
    port = int(os.environ.get("PORT", "8080"))
    server = ThreadingHTTPServer(("0.0.0.0", port), IngestAPIHandler)
    print(f"La Iguana ingest API listening on :{port}", flush=True)
    server.serve_forever()


def _run_selftest() -> None:
    import urllib.request

    os.environ["INGEST_API_TOKEN"] = "test-secret-token"
    srv = ThreadingHTTPServer(("127.0.0.1", 0), IngestAPIHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as r:
            assert r.status == 200 and json.loads(r.read().decode())["ok"] is True
        try:
            req = urllib.request.Request(f"http://127.0.0.1:{port}/runs/trigger", data=b"{}", method="POST")
            urllib.request.urlopen(req, timeout=5)
            raise AssertionError("Expected 401")
        except Exception as exc:
            assert getattr(exc, "code", None) == 401
        print("api.py self-test OK: /health=200, unauthenticated /runs/trigger=401")
    finally:
        srv.shutdown()


if __name__ == "__main__":
    import sys

    if "--selftest" in sys.argv:
        _run_selftest()
    else:
        serve()
