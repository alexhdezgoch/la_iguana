"""Safe environment loader. Never prints or persists secrets."""
from __future__ import annotations

import os
from pathlib import Path

LA_IGUANA_ENV_PATHS = [
    Path("/Users/alejandrohernandez/dev/la-iguana/app/.env.local"),
    Path("/Users/alejandrohernandez/dev/la-iguana/app/.env"),
    Path("/Users/alejandrohernandez/dev/la-iguana/app/.env.production"),
]

# Wana never reads another project's .env: vendor keys must be Wana's own (separate billing).
DEFAULT_ENV_PATHS = LA_IGUANA_ENV_PATHS


def _read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        values[key.strip()] = val.strip().strip('"').strip("'")
    return values


def get_env(
    name: str,
    default: str | None = None,
    required: bool = False,
    local_only: bool = False,
) -> str | None:
    """Resolve an env var from process env first, then local .env files.

    Only Wana's own .env files are searched. local_only is kept for callers
    and now behaves the same as the default.
    """
    val = os.environ.get(name)
    if val:
        return val
    paths = LA_IGUANA_ENV_PATHS if local_only else DEFAULT_ENV_PATHS
    for path in paths:
        parsed = _read_env_file(path)
        if name in parsed and parsed[name]:
            return parsed[name]
    if required:
        raise KeyError(f"Missing required environment variable: {name}")
    return default
