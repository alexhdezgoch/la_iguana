"""Claude (Anthropic API) client for the ingest LLM steps: sentiment and narrativa naming.

Reads ANTHROPIC_API_KEY from the environment or .env.local. The SDK is imported lazily so
the offline self-tests and dry runs work without it installed.
"""
from __future__ import annotations

import json
import threading
from typing import Any

from .env import get_env

# Per-mention sentiment: high volume, one short label -> the cheapest current model.
SENTIMENT_MODEL_DEFAULT = "claude-haiku-5-5"
# Narrativa naming: one call per run over a few clusters; needs more judgment on political framing.
NARRATIVAS_MODEL_DEFAULT = "claude-sonnet-5-5"


class LLMUnavailable(RuntimeError):
    """Raised when the LLM can't be used at all (no key, SDK missing)."""


_client: Any = None
_client_lock = threading.Lock()


def sentiment_model() -> str:
    return get_env("ANTHROPIC_SENTIMENT_MODEL") or SENTIMENT_MODEL_DEFAULT


def narrativas_model() -> str:
    return get_env("ANTHROPIC_NARRATIVAS_MODEL") or NARRATIVAS_MODEL_DEFAULT


def get_client() -> Any:
    """Shared, thread-safe Anthropic client (the SDK retries 429/5xx itself)."""
    global _client
    with _client_lock:
        if _client is not None:
            return _client
        api_key = get_env("ANTHROPIC_API_KEY")
        if not api_key:
            raise LLMUnavailable("ANTHROPIC_API_KEY is not set")
        try:
            import anthropic
        except ImportError as exc:  # pragma: no cover - depends on the runner
            raise LLMUnavailable("anthropic SDK not installed (pip install -r ingest/requirements.txt)") from exc
        _client = anthropic.Anthropic(api_key=api_key, timeout=60.0, max_retries=3)
        return _client


def describe_error(exc: BaseException) -> str:
    """Short, specific description of an SDK/transport failure for run logs."""
    try:
        import anthropic
    except ImportError:
        return f"{type(exc).__name__}: {str(exc)[:200]}"
    if isinstance(exc, anthropic.AuthenticationError):
        return "Anthropic 401: invalid ANTHROPIC_API_KEY"
    if isinstance(exc, anthropic.PermissionDeniedError):
        return f"Anthropic 403: {str(exc)[:200]}"
    if isinstance(exc, anthropic.RateLimitError):
        return f"Anthropic 429 rate limited after retries: {str(exc)[:160]}"
    if isinstance(exc, anthropic.APIStatusError):
        return f"Anthropic {exc.status_code}: {str(exc)[:200]}"
    if isinstance(exc, anthropic.APIConnectionError):
        return f"Anthropic connection error: {str(exc)[:200]}"
    return f"{type(exc).__name__}: {str(exc)[:200]}"


def complete_json(
    *,
    model: str,
    system: str,
    user: str,
    schema: dict[str, Any],
    max_tokens: int = 1024,
    effort: str = "low",
) -> dict[str, Any]:
    """One Messages call constrained to a JSON schema; returns the parsed object.

    Raises LLMUnavailable, an SDK error, or ValueError (refusal / truncated / bad JSON).
    """
    client = get_client()
    response = client.messages.create(
        model=model,
        max_tokens=max_tokens,  # leaves room for adaptive thinking before the short answer
        system=system,
        messages=[{"role": "user", "content": user}],
        output_config={
            "effort": effort,
            "format": {"type": "json_schema", "schema": schema},
        },
    )
    if response.stop_reason == "refusal":
        category = getattr(getattr(response, "stop_details", None), "category", None)
        raise ValueError(f"model refused (category={category})")
    if response.stop_reason == "max_tokens":
        raise ValueError("model hit max_tokens before answering")
    text = next((b.text for b in response.content if b.type == "text"), None)
    if not text:
        raise ValueError("model returned no text block")
    return json.loads(text)


def _run_selftest() -> None:
    """Offline check of response handling with a stub client (no network, no key)."""
    from types import SimpleNamespace as NS

    global _client

    class _Stub:
        def __init__(self, resp: Any) -> None:
            self.resp = resp
            self.messages = self
            self.kwargs: dict[str, Any] = {}

        def create(self, **kwargs: Any) -> Any:
            self.kwargs = kwargs
            return self.resp

    ok = NS(
        stop_reason="end_turn",
        stop_details=None,
        content=[NS(type="thinking", thinking=""), NS(type="text", text='{"sentimiento": "Favorable"}')],
    )
    stub = _Stub(ok)
    _client = stub
    out = complete_json(model=sentiment_model(), system="s", user="u", schema={"type": "object"})
    assert out == {"sentimiento": "Favorable"}, out
    assert stub.kwargs["model"] == SENTIMENT_MODEL_DEFAULT
    assert stub.kwargs["output_config"]["effort"] == "low"
    assert "temperature" not in stub.kwargs and "thinking" not in stub.kwargs

    for resp, expect in (
        (NS(stop_reason="refusal", stop_details=NS(category="general_harms"), content=[]), "refused"),
        (NS(stop_reason="max_tokens", stop_details=None, content=[NS(type="thinking", thinking="")]), "max_tokens"),
    ):
        _client = _Stub(resp)
        try:
            complete_json(model="m", system="s", user="u", schema={})
            raise AssertionError("expected ValueError")
        except ValueError as exc:
            assert expect in str(exc), exc
    _client = None
    print("llm.py self-test OK: JSON parsed past thinking block, refusal and max_tokens raise")


if __name__ == "__main__":
    _run_selftest()
