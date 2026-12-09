"""Stdlib-only CLI to provision La Iguana organizations and onboard users.

Creates or reuses a Supabase Auth user (via invite email or temporary password),
creates or reuses `public.organizaciones`, links `public.personas`, and optionally
adds `public.miembros_campana` membership.

Usage:
  # Self-test (no network calls)
  python3 -m ingest.onboard_org --selftest

  # Provision new organization + admin (invite email)
  python3 -m ingest.onboard_org \\
    --org-id radio-rumbos --org-name "Radio Rumbos" --org-initials RR \\
    --name "Lucía González" --email lucia@radiorumbos.example \\
    --rol-org admin --invite [--dry-run]

  # Add user to existing organization with temporary password + campaign role
  python3 -m ingest.onboard_org \\
    --org-id radio-rumbos --name "Carlos Pérez" --email carlos@radiorumbos.example \\
    --rol-org miembro --campaign camp-001 --rol "Análisis" \\
    --password "<temp-pass>" [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from .env import get_env
from .supabase_client import SupabaseClient

VALID_ROL_ORG: tuple[str, ...] = ("admin", "miembro", "externo")
VALID_CAMPAIGN_ROL: tuple[str, ...] = ("Administración", "Análisis", "Solo lectura", "Cliente")
EMAIL_RE = re.compile(r'^[^@\s<>(),;:"]+@[^@\s<>(),;:"]+\.[a-z]{2,}$', re.IGNORECASE)
REDACTED = "***REDACTED***"


def _fold_ascii(text: str) -> str:
    norm = unicodedata.normalize("NFD", text or "")
    return "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")


def _clean_spaces(text: str | None) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def slugify_org_id(raw: str) -> str:
    """Normalize an organization slug to lowercase alphanumeric + hyphens."""
    folded = _fold_ascii(raw).lower()
    slug = re.sub(r"[^a-z0-9]+", "-", folded).strip("-")
    if not slug:
        raise ValueError(f"Invalid --org-id: {raw!r}")
    return slug


def derive_initials(name: str, explicit: str | None = None, max_len: int = 3) -> str:
    """Return uppercase alphanumeric initials from an explicit override or full name."""
    if explicit is not None and explicit.strip():
        cleaned = re.sub(r"[^A-Za-z0-9]", "", _fold_ascii(explicit)).upper()[:max_len]
        if not cleaned:
            raise ValueError(f"Invalid initials: {explicit!r}")
        return cleaned
    words = [re.sub(r"[^A-Za-z0-9]", "", _fold_ascii(w)) for w in _clean_spaces(name).split()]
    words = [w for w in words if w]
    if not words:
        raise ValueError("Cannot derive initials from empty name.")
    if len(words) == 1:
        return words[0][: min(2, max_len)].upper()
    return (words[0][0] + words[-1][0]).upper()[:max_len]


def derive_short_name(full_name: str) -> str:
    """Format full name as 'First L.' when multiple words exist (e.g. 'Lucía G.')."""
    words = _clean_spaces(full_name).split()
    if not words:
        raise ValueError("Full name cannot be empty.")
    if len(words) == 1:
        return words[0]
    return f"{words[0]} {words[-1][0].upper()}."


def normalize_email(email: str) -> str:
    """Trim, lowercase, and validate an email address."""
    clean = (email or "").strip().lower()
    if not EMAIL_RE.match(clean):
        raise ValueError(f"Invalid email address: {email!r}")
    return clean


def sanitize_secrets(text: str, secrets: list[str | None]) -> str:
    """Scrub any non-empty secret values from a string before display."""
    out = text
    for secret in secrets:
        if secret:
            out = out.replace(secret, REDACTED)
    return out


def redact_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Return a copy of a JSON payload with sensitive fields masked."""
    masked: dict[str, Any] = {}
    for key, val in payload.items():
        if key.lower() in {"password", "apikey", "authorization", "token", "service_role_key"}:
            masked[key] = REDACTED
        elif isinstance(val, dict):
            masked[key] = redact_payload(val)
        else:
            masked[key] = val
    return masked


def build_auth_invite_request(base_url: str, email: str, name: str) -> tuple[str, dict[str, Any]]:
    """Build URL and JSON body for Supabase Auth POST /auth/v1/invite."""
    url = f"{base_url.rstrip('/')}/auth/v1/invite"
    body = {"email": email, "data": {"nombre": _clean_spaces(name)}}
    return url, body


def build_auth_create_user_request(
    base_url: str,
    email: str,
    name: str,
    password: str,
) -> tuple[str, dict[str, Any]]:
    """Build URL and JSON body for Supabase Auth POST /auth/v1/admin/users."""
    url = f"{base_url.rstrip('/')}/auth/v1/admin/users"
    body = {
        "email": email,
        "password": password,
        "email_confirm": True,
        "user_metadata": {"nombre": _clean_spaces(name)},
    }
    return url, body


def build_org_row(org_id: str, org_name: str, org_initials: str) -> dict[str, Any]:
    """Build row payload for `public.organizaciones`."""
    return {
        "id": org_id,
        "nombre": _clean_spaces(org_name),
        "iniciales": org_initials,
    }


def build_persona_row(
    org_id: str,
    user_id: str,
    name: str,
    email: str,
    rol_org: str,
    nombre_corto: str | None = None,
    iniciales: str | None = None,
) -> dict[str, Any]:
    """Build row payload for `public.personas`."""
    clean_name = _clean_spaces(name)
    if rol_org not in VALID_ROL_ORG:
        raise ValueError(f"Invalid --rol-org {rol_org!r}; expected one of {VALID_ROL_ORG}.")
    return {
        "org_id": org_id,
        "user_id": user_id,
        "nombre": clean_name,
        "nombre_corto": nombre_corto or derive_short_name(clean_name),
        "iniciales": iniciales or derive_initials(clean_name, max_len=2),
        "email": email,
        "rol_org": rol_org,
        "activa": True,
    }


def build_campaign_member_row(campana_id: str, persona_id: str, rol: str) -> dict[str, Any]:
    """Build row payload for `public.miembros_campana`."""
    if rol not in VALID_CAMPAIGN_ROL:
        raise ValueError(f"Invalid --rol {rol!r}; expected one of {VALID_CAMPAIGN_ROL}.")
    return {
        "campana_id": campana_id,
        "persona_id": persona_id,
        "rol": rol,
    }


def extract_auth_user_id(response: Any) -> str | None:
    """Extract user UUID from Supabase Auth Admin API responses."""
    if not isinstance(response, dict):
        return None
    direct = response.get("id")
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    nested = response.get("user")
    if isinstance(nested, dict):
        nested_id = nested.get("id")
        if isinstance(nested_id, str) and nested_id.strip():
            return nested_id.strip()
    return None


class AuthApiError(RuntimeError):
    """Raised when a Supabase Auth Admin REST call returns an HTTP error."""

    def __init__(self, status_code: int, detail: str) -> None:
        self.status_code = status_code
        self.detail = detail
        super().__init__(f"Supabase Auth API failed ({status_code}): {detail}")


def is_user_already_exists_error(exc: AuthApiError) -> bool:
    """Detect whether an Auth API error indicates the email is already registered."""
    if exc.status_code not in (400, 409, 422):
        return False
    lower = exc.detail.lower()
    return any(
        marker in lower
        for marker in (
            "already registered",
            "already exists",
            "email_exists",
            "user_already_exists",
            "already been registered",
        )
    )


class SupabaseAuthAdmin:
    """Minimal stdlib-only client for Supabase Auth Admin REST endpoints."""

    def __init__(self, url: str, service_role_key: str, timeout: int = 30) -> None:
        self.url = url.rstrip("/")
        self._key = service_role_key
        self.timeout = timeout

    def _request(
        self,
        method: str,
        full_url: str,
        body: dict[str, Any] | None = None,
        extra_secrets: list[str | None] | None = None,
    ) -> Any:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "Authorization": f"Bearer {self._key}",
            "apikey": self._key,
            "Accept": "application/json",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(full_url, data=data, headers=headers, method=method)
        secrets: list[str | None] = [self._key]
        if extra_secrets:
            secrets.extend(extra_secrets)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else None
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:500]
            detail = sanitize_secrets(detail, secrets)
            raise AuthApiError(exc.code, detail) from None
        except urllib.error.URLError as exc:
            reason = sanitize_secrets(str(exc.reason), secrets)
            raise RuntimeError(f"Supabase Auth API network error: {reason}") from None

    def find_user_id_by_email(self, email: str, max_pages: int = 20, per_page: int = 200) -> str | None:
        """Paginate GET /auth/v1/admin/users to resolve an existing user's UUID by email."""
        target = email.strip().lower()
        for page in range(1, max_pages + 1):
            qs = urllib.parse.urlencode({"page": str(page), "per_page": str(per_page)})
            full_url = f"{self.url}/auth/v1/admin/users?{qs}"
            res = self._request("GET", full_url)
            users = res.get("users", []) if isinstance(res, dict) else (res if isinstance(res, list) else [])
            for user in users:
                if isinstance(user, dict) and str(user.get("email") or "").strip().lower() == target:
                    uid = extract_auth_user_id(user)
                    if uid:
                        return uid
            if len(users) < per_page:
                break
        return None

    def ensure_user(self, email: str, name: str, password: str | None = None) -> tuple[str, str]:
        """Create or invite an Auth user, falling back cleanly if the email already exists.

        Returns (user_id, action) where action is 'invited', 'created', or 'existing'.
        """
        if password is not None:
            full_url, body = build_auth_create_user_request(self.url, email, name, password)
            action = "created"
            extra_secrets = [password]
        else:
            full_url, body = build_auth_invite_request(self.url, email, name)
            action = "invited"
            extra_secrets = []

        try:
            res = self._request("POST", full_url, body=body, extra_secrets=extra_secrets)
            uid = extract_auth_user_id(res)
            if not uid:
                raise RuntimeError("Supabase Auth API succeeded but did not return a user id.")
            return uid, action
        except AuthApiError as exc:
            if not is_user_already_exists_error(exc):
                raise
            existing_uid = self.find_user_id_by_email(email)
            if existing_uid:
                return existing_uid, "existing"
            raise RuntimeError(
                f"Auth user for {email} already exists, but could not be located via /auth/v1/admin/users."
            ) from None


def resolve_supabase_config() -> tuple[str, str]:
    """Load local-only Supabase URL and service_role key via ingest.env."""
    url = get_env("SUPABASE_URL", local_only=True) or get_env("VITE_SUPABASE_URL", local_only=True) or ""
    key = get_env("SUPABASE_SERVICE_ROLE_KEY", local_only=True) or ""
    if not url or not key:
        raise RuntimeError(
            "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in La Iguana local environment (.env.local)."
        )
    return url.rstrip("/"), key


def resolve_inputs(args: argparse.Namespace) -> dict[str, Any]:
    """Validate and normalize CLI arguments into a clean execution spec."""
    if not args.org_id:
        raise ValueError("--org-id is required.")
    if not args.name:
        raise ValueError("--name is required.")
    if not args.email:
        raise ValueError("--email is required.")

    org_id = slugify_org_id(args.org_id)
    org_name = _clean_spaces(args.org_name) if args.org_name else None
    mode = "provision_org" if org_name else "add_user"
    org_initials = (
        derive_initials(org_name, explicit=args.org_initials, max_len=3)
        if org_name
        else (derive_initials("", explicit=args.org_initials, max_len=3) if args.org_initials else None)
    )

    name = _clean_spaces(args.name)
    if not name:
        raise ValueError("--name cannot be empty.")
    email = normalize_email(args.email)

    rol_org = args.rol_org or ("admin" if mode == "provision_org" else "miembro")
    if rol_org not in VALID_ROL_ORG:
        raise ValueError(f"Invalid --rol-org {rol_org!r}; expected one of {VALID_ROL_ORG}.")

    campaign_id = args.campaign.strip() if args.campaign else None
    campaign_rol: str | None = None
    if campaign_id:
        if args.rol:
            campaign_rol = args.rol
        elif rol_org == "externo":
            campaign_rol = "Cliente"
        elif rol_org == "admin":
            campaign_rol = "Administración"
        else:
            campaign_rol = "Análisis"
        if campaign_rol not in VALID_CAMPAIGN_ROL:
            raise ValueError(f"Invalid --rol {campaign_rol!r}; expected one of {VALID_CAMPAIGN_ROL}.")
        if rol_org == "externo" and campaign_rol in ("Administración", "Análisis"):
            raise ValueError("External users (rol_org='externo') can only hold 'Solo lectura' or 'Cliente' campaign roles.")
    elif args.rol:
        raise ValueError("--rol requires --campaign.")

    password: str | None = args.password
    if password is not None and len(password) < 6:
        raise ValueError("--password must be at least 6 characters.")
    auth_mode = "password" if password is not None else "invite"

    return {
        "mode": mode,
        "org_id": org_id,
        "org_name": org_name,
        "org_initials": org_initials,
        "name": name,
        "email": email,
        "rol_org": rol_org,
        "campaign_id": campaign_id,
        "campaign_rol": campaign_rol,
        "auth_mode": auth_mode,
        "password": password,
        "dry_run": bool(args.dry_run),
    }


def build_dry_run_plan(spec: dict[str, Any], base_url: str) -> dict[str, Any]:
    """Construct the exact planned API calls and DB payloads without secrets or network calls."""
    if spec["auth_mode"] == "password":
        auth_url, auth_body = build_auth_create_user_request(
            base_url, spec["email"], spec["name"], spec["password"] or ""
        )
    else:
        auth_url, auth_body = build_auth_invite_request(base_url, spec["email"], spec["name"])

    org_step: dict[str, Any]
    if spec["mode"] == "provision_org":
        org_step = {
            "action": "upsert",
            "table": "public.organizaciones",
            "on_conflict": "id",
            "row": build_org_row(spec["org_id"], spec["org_name"], spec["org_initials"]),
        }
    else:
        org_step = {
            "action": "verify_exists",
            "table": "public.organizaciones",
            "filter": {"id": f"eq.{spec['org_id']}"},
        }

    persona_row = build_persona_row(
        org_id=spec["org_id"],
        user_id="<auth_user_id>",
        name=spec["name"],
        email=spec["email"],
        rol_org=spec["rol_org"],
    )

    plan: dict[str, Any] = {
        "dry_run": True,
        "mode": spec["mode"],
        "auth": {
            "mode": spec["auth_mode"],
            "method": "POST",
            "url": auth_url,
            "body": redact_payload(auth_body),
        },
        "organizacion": org_step,
        "persona": {
            "action": "insert_or_update",
            "table": "public.personas",
            "row": persona_row,
        },
    }

    if spec["campaign_id"]:
        plan["miembro_campana"] = {
            "action": "upsert",
            "table": "public.miembros_campana",
            "on_conflict": "campana_id,persona_id",
            "row": build_campaign_member_row(spec["campaign_id"], "<persona_id>", spec["campaign_rol"]),
        }

    return plan


def execute_onboarding(spec: dict[str, Any]) -> dict[str, Any]:
    """Execute dry-run planning or live provisioning against Supabase."""
    if spec["dry_run"]:
        base_url = (
            get_env("SUPABASE_URL", local_only=True)
            or get_env("VITE_SUPABASE_URL", local_only=True)
            or "https://<project>.supabase.co"
        ).rstrip("/")
        return build_dry_run_plan(spec, base_url=base_url)

    url, service_key = resolve_supabase_config()
    sb = SupabaseClient(url=url, key=service_key)
    auth = SupabaseAuthAdmin(url=url, service_role_key=service_key)

    # 1. Organization: upsert if creating, verify if adding to existing org.
    if spec["mode"] == "provision_org":
        org_row = build_org_row(spec["org_id"], spec["org_name"], spec["org_initials"])
        upserted_org = sb.upsert("organizaciones", org_row, on_conflict="id", returning=True)
        org_result = upserted_org[0] if upserted_org else org_row
        org_action = "upserted"
    else:
        found_orgs = sb.select(
            "organizaciones",
            {"id": f"eq.{spec['org_id']}"},
            select="id,nombre,iniciales",
            limit=1,
        )
        if not found_orgs:
            raise RuntimeError(
                f"Organization {spec['org_id']!r} does not exist. Pass --org-name to provision it."
            )
        org_result = found_orgs[0]
        org_action = "existing"

    # 2. Verify target campaign exists and belongs to this org before touching Auth.
    if spec["campaign_id"]:
        camps = sb.select(
            "campanas",
            {"id": f"eq.{spec['campaign_id']}"},
            select="id,org_id,nombre",
            limit=1,
        )
        if not camps:
            raise RuntimeError(f"Campaign {spec['campaign_id']!r} not found.")
        if camps[0].get("org_id") != spec["org_id"]:
            raise RuntimeError(
                f"Campaign {spec['campaign_id']!r} belongs to org {camps[0].get('org_id')!r}, not {spec['org_id']!r}."
            )

    # 3. Create / invite / locate Supabase Auth user.
    user_id, auth_action = auth.ensure_user(
        email=spec["email"],
        name=spec["name"],
        password=spec["password"],
    )

    # 4. Insert or update public.personas linked to (org_id, user_id, email).
    by_uid = sb.select(
        "personas",
        {"user_id": f"eq.{user_id}"},
        select="id,org_id,email,user_id",
        limit=1,
    )
    if by_uid and by_uid[0].get("org_id") != spec["org_id"]:
        raise RuntimeError(
            f"Auth user {user_id} is already linked to a persona in another organization ({by_uid[0].get('org_id')!r})."
        )
    org_personas = sb.select(
        "personas",
        {"org_id": f"eq.{spec['org_id']}"},
        select="id,org_id,email,user_id",
        limit=1000,
    )
    target_email = spec["email"].strip().lower()
    by_email = [p for p in org_personas if (p.get("email") or "").strip().lower() == target_email]
    existing_persona = (by_uid[0] if by_uid else None) or (by_email[0] if by_email else None)
    persona_payload = build_persona_row(
        org_id=spec["org_id"],
        user_id=user_id,
        name=spec["name"],
        email=spec["email"],
        rol_org=spec["rol_org"],
    )
    if existing_persona:
        updated = sb.update("personas", {"id": f"eq.{existing_persona['id']}"}, persona_payload)
        persona_result = updated[0] if updated else {**persona_payload, "id": existing_persona["id"]}
        persona_id = str(persona_result["id"])
        persona_action = "updated"
    else:
        inserted = sb.insert("personas", persona_payload, returning=True)
        if not inserted or not inserted[0].get("id"):
            raise RuntimeError("Inserted persona row did not return an id.")
        persona_result = inserted[0]
        persona_id = str(persona_result["id"])
        persona_action = "created"

    result: dict[str, Any] = {
        "dry_run": False,
        "mode": spec["mode"],
        "organizacion": {
            "action": org_action,
            "id": org_result["id"],
            "nombre": org_result.get("nombre"),
            "iniciales": org_result.get("iniciales"),
        },
        "auth": {
            "action": auth_action,
            "user_id": user_id,
            "email": spec["email"],
        },
        "persona": {
            "action": persona_action,
            "id": persona_id,
            "org_id": spec["org_id"],
            "nombre": persona_result.get("nombre"),
            "nombre_corto": persona_result.get("nombre_corto"),
            "iniciales": persona_result.get("iniciales"),
            "email": persona_result.get("email"),
            "rol_org": persona_result.get("rol_org"),
            "activa": persona_result.get("activa"),
        },
    }

    # 5. Optional campaign membership.
    if spec["campaign_id"]:
        member_row = build_campaign_member_row(spec["campaign_id"], persona_id, spec["campaign_rol"])
        upserted_member = sb.upsert(
            "miembros_campana",
            member_row,
            on_conflict="campana_id,persona_id",
            returning=True,
        )
        member_result = upserted_member[0] if upserted_member else member_row
        result["miembro_campana"] = {
            "action": "upserted",
            "campana_id": member_result["campana_id"],
            "persona_id": member_result["persona_id"],
            "rol": member_result["rol"],
        }

    return result


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python3 -m ingest.onboard_org",
        description="Provision a La Iguana organization and/or invite/create a user in Supabase Auth + Postgres.",
    )
    parser.add_argument("--org-id", help="Organization slug (e.g. radio-rumbos).")
    parser.add_argument("--org-name", help="Organization display name. Omit to add a user to an existing org.")
    parser.add_argument("--org-initials", help="Organization initials (e.g. RR). Derived from --org-name if omitted.")
    parser.add_argument("--name", help="Full name of the user.")
    parser.add_argument("--email", help="Email address of the user.")
    parser.add_argument(
        "--rol-org",
        choices=VALID_ROL_ORG,
        default=None,
        help="Organization role (default: 'admin' when creating an org, 'miembro' when adding to an existing org).",
    )
    parser.add_argument("--campaign", help="Optional campaign id (campana_id) to assign membership.")
    parser.add_argument(
        "--rol",
        choices=VALID_CAMPAIGN_ROL,
        default=None,
        help="Campaign role (requires --campaign). Defaults by --rol-org.",
    )
    auth_group = parser.add_mutually_exclusive_group()
    auth_group.add_argument(
        "--invite",
        action="store_true",
        help="Invite user via POST /auth/v1/invite (default when neither --invite nor --password is given).",
    )
    auth_group.add_argument(
        "--password",
        help="Create confirmed user with temporary password via POST /auth/v1/admin/users.",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print planned requests/rows without calling live APIs.")
    parser.add_argument("--selftest", action="store_true", help="Run offline self-tests and exit.")
    return parser


def run_selftest() -> int:
    """Verify helpers, payload builders, secret redaction, and --dry-run flows offline."""
    checks: list[str] = []

    # 1. Slug & initials & short-name & email helpers
    assert slugify_org_id("  Radio Rumbos C.A.  ") == "radio-rumbos-c-a"
    assert slugify_org_id("Campaña Águila_2027") == "campana-aguila-2027"
    try:
        slugify_org_id("!!!")
        raise AssertionError("Expected ValueError for empty slug")
    except ValueError:
        pass
    assert derive_initials("Radio Rumbos") == "RR"
    assert derive_initials("Tembo") == "TE"
    assert derive_initials("Ignored Name", explicit=" rr ") == "RR"
    assert derive_short_name("Lucía González") == "Lucía G."
    assert derive_short_name("María Corina Machado") == "María M."
    assert derive_short_name("Lucía") == "Lucía"
    assert normalize_email("  Lucia@RadioRumbos.COM ") == "lucia@radiorumbos.com"
    try:
        normalize_email("not-an-email")
        raise AssertionError("Expected ValueError for invalid email")
    except ValueError:
        pass
    checks.append("helpers")

    # 2. Request & DB payload builders
    inv_url, inv_body = build_auth_invite_request("https://demo.supabase.co/", "a@b.com", "Ana Ruiz")
    assert inv_url == "https://demo.supabase.co/auth/v1/invite"
    assert inv_body == {"email": "a@b.com", "data": {"nombre": "Ana Ruiz"}}

    crt_url, crt_body = build_auth_create_user_request("https://demo.supabase.co", "a@b.com", "Ana Ruiz", "s3cr3tPass!")
    assert crt_url == "https://demo.supabase.co/auth/v1/admin/users"
    assert crt_body == {
        "email": "a@b.com",
        "password": "s3cr3tPass!",
        "email_confirm": True,
        "user_metadata": {"nombre": "Ana Ruiz"},
    }

    assert build_org_row("radio-rumbos", "Radio Rumbos", "RR") == {
        "id": "radio-rumbos",
        "nombre": "Radio Rumbos",
        "iniciales": "RR",
    }
    persona = build_persona_row("radio-rumbos", "uid-123", "Lucía González", "lucia@example.com", "admin")
    assert persona == {
        "org_id": "radio-rumbos",
        "user_id": "uid-123",
        "nombre": "Lucía González",
        "nombre_corto": "Lucía G.",
        "iniciales": "LG",
        "email": "lucia@example.com",
        "rol_org": "admin",
        "activa": True,
    }
    assert build_campaign_member_row("camp-1", "pers-1", "Administración") == {
        "campana_id": "camp-1",
        "persona_id": "pers-1",
        "rol": "Administración",
    }
    assert extract_auth_user_id({"id": "u-1"}) == "u-1"
    assert extract_auth_user_id({"user": {"id": "u-2"}}) == "u-2"
    assert is_user_already_exists_error(AuthApiError(422, '{"msg":"User already registered"}')) is True
    assert is_user_already_exists_error(AuthApiError(500, "internal error")) is False
    checks.append("payload_builders")

    # 3. Secret redaction
    masked = redact_payload(crt_body)
    assert masked["password"] == REDACTED
    assert "s3cr3tPass!" not in json.dumps(masked)
    scrubbed = sanitize_secrets("Error using key=sb_secret_xyz pass=myPass123", ["sb_secret_xyz", "myPass123"])
    assert "sb_secret_xyz" not in scrubbed and "myPass123" not in scrubbed
    checks.append("secret_redaction")

    # 4. Dry-run flow: Mode 1 (provision org + admin + invite + campaign)
    parser = build_parser()
    args_mode1 = parser.parse_args(
        [
            "--org-id", "Radio Rumbos",
            "--org-name", "Radio Rumbos",
            "--org-initials", "RR",
            "--name", "Lucía González",
            "--email", "Lucia@RadioRumbos.example",
            "--campaign", "camp-rr-2027",
            "--invite",
            "--dry-run",
        ]
    )
    spec1 = resolve_inputs(args_mode1)
    plan1 = build_dry_run_plan(spec1, base_url="https://example.supabase.co")
    assert plan1["mode"] == "provision_org"
    assert plan1["auth"]["url"] == "https://example.supabase.co/auth/v1/invite"
    assert plan1["organizacion"]["action"] == "upsert"
    assert plan1["organizacion"]["row"]["id"] == "radio-rumbos"
    assert plan1["persona"]["row"]["rol_org"] == "admin"
    assert plan1["miembro_campana"]["row"]["rol"] == "Administración"
    checks.append("dry_run_provision_org")

    # 5. Dry-run flow: Mode 2 (add user to existing org + password + campaign)
    secret_pw = "TempPass#9988"
    args_mode2 = parser.parse_args(
        [
            "--org-id", "radio-rumbos",
            "--name", "Carlos Pérez",
            "--email", "carlos@radiorumbos.example",
            "--campaign", "camp-rr-2027",
            "--rol", "Análisis",
            "--password", secret_pw,
            "--dry-run",
        ]
    )
    spec2 = resolve_inputs(args_mode2)
    plan2 = build_dry_run_plan(spec2, base_url="https://example.supabase.co")
    serialized2 = json.dumps(plan2)
    assert plan2["mode"] == "add_user"
    assert plan2["auth"]["url"] == "https://example.supabase.co/auth/v1/admin/users"
    assert plan2["organizacion"]["action"] == "verify_exists"
    assert plan2["persona"]["row"]["rol_org"] == "miembro"
    assert plan2["miembro_campana"]["row"]["rol"] == "Análisis"
    assert secret_pw not in serialized2
    assert plan2["auth"]["body"]["password"] == REDACTED
    checks.append("dry_run_add_user")

    # 6. Validation guard: externo cannot receive Administración/Análisis
    try:
        args_bad = parser.parse_args(
            [
                "--org-id", "radio-rumbos",
                "--name", "Invitado Uno",
                "--email", "inv@example.com",
                "--rol-org", "externo",
                "--campaign", "camp-rr-2027",
                "--rol", "Administración",
                "--dry-run",
            ]
        )
        resolve_inputs(args_bad)
        raise AssertionError("Expected ValueError for externo with Administración role")
    except ValueError:
        pass
    checks.append("role_validation")

    print(f"onboard_org selftest OK ({len(checks)} checks: {', '.join(checks)})")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.selftest:
        return run_selftest()
    try:
        spec = resolve_inputs(args)
        result = execute_onboarding(spec)
    except (ValueError, RuntimeError) as exc:
        secret_pw = getattr(args, "password", None)
        print(f"Error: {sanitize_secrets(str(exc), [secret_pw])}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
