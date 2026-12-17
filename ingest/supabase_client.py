"""Zero-dependency Supabase PostgREST client for ingestion and backend workers."""
from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from .env import get_env
from .models import CampaignContext, MentionRecord
from .text_utils import canonical_url


class SupabaseClient:
    """Minimal PostgREST wrapper using service_role key (bypasses RLS for workers)."""

    def __init__(self, url: str | None = None, key: str | None = None, timeout: int = 30) -> None:
        self.url = (
            url
            or get_env("SUPABASE_URL", local_only=True)
            or get_env("VITE_SUPABASE_URL", local_only=True)
            or ""
        ).rstrip("/")
        self.key = (
            key
            or get_env("SUPABASE_SERVICE_ROLE_KEY", local_only=True)
            or get_env("VITE_SUPABASE_ANON_KEY", local_only=True)
            or ""
        )
        self.timeout = timeout
        if not self.url or not self.key:
            raise RuntimeError("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in La Iguana .env.local.")

    def _request(
        self,
        method: str,
        path: str,
        params: dict[str, str] | None = None,
        body: Any = None,
        prefer: str | None = None,
    ) -> Any:
        full_url = f"{self.url}/rest/v1/{path.lstrip('/')}"
        if params:
            full_url += "?" + urllib.parse.urlencode(params)
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Accept": "application/json",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        if prefer:
            headers["Prefer"] = prefer
        req = urllib.request.Request(full_url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else None
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:400]
            raise RuntimeError(f"Supabase {method} {path} failed ({exc.code}): {detail}") from exc

    def select(self, table: str, filters: dict[str, str] | None = None, select: str = "*", limit: int | None = None) -> list[dict[str, Any]]:
        params: dict[str, str] = {"select": select}
        if filters:
            params.update(filters)
        if limit is not None:
            params["limit"] = str(limit)
        res = self._request("GET", table, params=params)
        return res if isinstance(res, list) else []

    def select_all(
        self,
        table: str,
        params: dict[str, str] | None = None,
        page_size: int = 1000,
        max_rows: int = 50000,
        select: str = "*",
    ) -> list[dict[str, Any]]:
        """Paginate through PostgREST GET responses beyond the 1,000-row cap.

        Without an explicit "order", pages walk the primary key (id > last id): every page is a
        short index range. OFFSET pages re-scan everything before them, and on menciones (40k+
        rows) the deep pages hit Postgres' statement timeout (Dec 17 2026).
        """
        if page_size <= 0 or max_rows <= 0:
            return []
        base_params: dict[str, str] = {"select": select}
        if params:
            base_params.update(params)
        keyset = "order" not in base_params and "id" not in base_params
        if keyset:
            cols = [c.strip() for c in select.split(",")]
            if "*" not in cols and "id" not in cols:
                base_params["select"] = select + ",id"
            base_params["order"] = "id.asc"
        rows: list[dict[str, Any]] = []
        offset = 0
        last_id: str | None = None
        while len(rows) < max_rows:
            batch_limit = min(page_size, max_rows - len(rows))
            page_params = dict(base_params)
            page_params["limit"] = str(batch_limit)
            if keyset:
                if last_id is not None:
                    page_params["id"] = f"gt.{last_id}"
            else:
                page_params["offset"] = str(offset)
            res = self._request("GET", table, params=page_params)
            page = res if isinstance(res, list) else []
            if not page:
                break
            rows.extend(page)
            if len(page) < batch_limit:
                break
            offset += len(page)
            if keyset:
                last_id = str(page[-1].get("id"))
        return rows

    def insert(self, table: str, rows: list[dict[str, Any]] | dict[str, Any], returning: bool = True) -> list[dict[str, Any]]:
        payload = rows if isinstance(rows, list) else [rows]
        if not payload:
            return []
        prefer = "return=representation" if returning else "return=minimal"
        res = self._request("POST", table, body=payload, prefer=prefer)
        return res if isinstance(res, list) else []

    def upsert(
        self,
        table: str,
        rows: list[dict[str, Any]] | dict[str, Any],
        on_conflict: str,
        returning: bool = True,
    ) -> list[dict[str, Any]]:
        payload = rows if isinstance(rows, list) else [rows]
        if not payload:
            return []
        prefer = "resolution=merge-duplicates," + ("return=representation" if returning else "return=minimal")
        res = self._request("POST", table, params={"on_conflict": on_conflict}, body=payload, prefer=prefer)
        return res if isinstance(res, list) else []

    def insert_ignore_duplicates(self, table: str, rows: list[dict[str, Any]], on_conflict: str) -> int:
        """INSERT ... ON CONFLICT DO NOTHING, so concurrent runs cannot double-insert. Returns rows inserted."""
        if not rows:
            return 0
        res = self._request(
            "POST",
            table,
            params={"on_conflict": on_conflict, "select": "id"},
            body=rows,
            prefer="resolution=ignore-duplicates,return=representation",
        )
        return len(res) if isinstance(res, list) else 0

    def rpc(self, fn: str, args: dict[str, Any]) -> Any:
        return self._request("POST", f"rpc/{fn}", body=args)

    def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
        res = self._request("PATCH", table, params=filters, body=patch, prefer="return=representation")
        return res if isinstance(res, list) else []

    def load_campaign_context(self, campana_id: str) -> CampaignContext:
        campanas = self.select("campanas", {"id": f"eq.{campana_id}"}, limit=1)
        if not campanas:
            raise ValueError(f"Campaign not found: {campana_id}")
        campana = campanas[0]
        cf_rows = self.select("campana_figuras", {"campana_id": f"eq.{campana_id}"})
        figura_ids = [r["figura_id"] for r in cf_rows if r.get("figura_id")]
        figuras: list[dict[str, Any]] = []
        if figura_ids:
            in_list = ",".join(figura_ids)
            fig_rows = self.select("figuras", {"id": f"in.({in_list})"})
            rel_by_id = {r["figura_id"]: r.get("relacion", "A observar") for r in cf_rows}
            for f in fig_rows:
                f["relacion"] = rel_by_id.get(f["id"], "A observar")
                figuras.append(f)
        return CampaignContext(
            campana_id=campana_id,
            campana=campana,
            figuras=figuras,
            terminos=self.select("terminos", {"campana_id": f"eq.{campana_id}", "activo": "eq.true"}),
            temas=self.select("temas", {"campana_id": f"eq.{campana_id}"}),
            narrativas=self.select("narrativas", {"campana_id": f"eq.{campana_id}"}),
            eventos=self.select("eventos", {"campana_id": f"eq.{campana_id}"}),
        )

    def existing_urls(self, campana_id: str, urls: list[str]) -> set[str]:
        candidates: set[str] = set()
        for u in urls:
            if not u:
                continue
            raw = u.strip()
            if not raw:
                continue
            candidates.add(raw)
            canon = canonical_url(raw)
            if canon:
                candidates.add(canon)
        clean = sorted(candidates)
        if not clean:
            return set()
        found: set[str] = set()
        # Query in chunks to stay well under URL length limits.
        for i in range(0, len(clean), 40):
            chunk = clean[i : i + 40]
            quoted = ",".join(f'"{u.replace(chr(34), "")}"' for u in chunk)
            rows = self.select("menciones", {"campana_id": f"eq.{campana_id}", "url": f"in.({quoted})"}, select="url")
            for r in rows:
                row_url = r.get("url")
                if row_url:
                    found.add(row_url)
                    canon = canonical_url(row_url)
                    if canon:
                        found.add(canon)
        return found

    def insert_new_mentions(self, campana_id: str, records: list[MentionRecord], dry_run: bool = False) -> dict[str, int]:
        """Deduplicate by canonical URL (or content key when URL is missing) and insert new rows."""
        unique: dict[str, MentionRecord] = {}
        lookup_urls: list[str] = []
        no_url: list[MentionRecord] = []
        seen_no_url: set[tuple[str, str, str]] = set()
        for rec in records:
            raw_url = (rec.url or "").strip()
            canon = canonical_url(raw_url)
            if canon:
                lookup_urls.append(canon)
                if raw_url and raw_url != canon:
                    lookup_urls.append(raw_url)
                if canon not in unique:
                    rec.url = canon
                    unique[canon] = rec
            else:
                key = (
                    rec.canal,
                    (rec.titulo or "").strip().lower(),
                    (rec.publicada_en or "")[:16],
                )
                if key not in seen_no_url:
                    seen_no_url.add(key)
                    no_url.append(rec)
        if dry_run:
            return {"received": len(records), "new": len(unique) + len(no_url), "inserted": 0}
        existing = self.existing_urls(campana_id, lookup_urls)
        to_insert = [rec.to_db_row(campana_id) for canon, rec in unique.items() if canon not in existing]
        to_insert.extend(rec.to_db_row(campana_id) for rec in no_url)
        inserted = 0
        for i in range(0, len(to_insert), 50):
            batch = to_insert[i : i + 50]
            # The unique (campana_id, url) index (920) is the real guard; existing_urls() only trims the payload.
            inserted += self.insert_ignore_duplicates("menciones", batch, on_conflict="campana_id,url")
        # Posts seen again keep growing: refresh their counts so impact follows the post,
        # not the moment it was first captured. The function only ever raises numbers.
        to_refresh = [rec.metric_row(campana_id) for canon, rec in unique.items() if canon in existing]
        refreshed = 0
        for i in range(0, len(to_refresh), 200):
            res = self.rpc("refrescar_metricas_menciones", {"p": to_refresh[i : i + 200]})
            refreshed += int(res or 0) if isinstance(res, (int, float)) else 0
        return {"received": len(records), "new": len(to_insert), "inserted": inserted, "refreshed": refreshed}
