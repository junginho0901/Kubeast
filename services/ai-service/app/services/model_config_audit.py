"""Audit rows for the AI model settings (docs/audit-log-plan.md §5-2 ai.model_config.*).

A model config decides where every question and tool result goes, so adding, changing and removing one, and the
calls that use the server's own key against an address (connection test, model list), are recorded. A row names the
key's variable and the header names, never a key, a header value or a CA. What a form sends is recorded also when it
is refused, so a row keeps a variable's name only when ai-service takes it (model_config_policy.check_api_key_env),
and of a secret's name only that one is set. A name, model, provider, header name or address that holds a key of a
published shape (redact's rules) is not kept, and an address is kept without its user part, query and fragment."""
from __future__ import annotations

import logging
from typing import Any, Optional
from urllib.parse import urlsplit, urlunsplit

from fastapi import HTTPException, Request

from app.services import model_config_policy, redact

logger = logging.getLogger(__name__)

_FIELDS = ("provider", "model", "base_url", "api_key_env", "api_key_secret_name", "api_key_secret_key",
           "tls_verify", "enabled", "is_default", "tier", "context_tokens")

NOT_A_VARIABLE = "(not an allowed variable name)"
SECRET_NAME_SET = "(set)"
NOT_RECORDED = "(not recorded)"


def _mask_keys(text: str) -> str:
    """The keys of a published shape in text masked, by the rules redact holds them to."""
    for pattern, mask in ((redact._PROVIDER_KEY, redact._provider_key), (redact._JWT, NOT_RECORDED),
                          (redact._AWS_ACCESS_KEY, NOT_RECORDED)):
        text = pattern.sub(mask, text)
    return text


def safe_text(value: Any) -> str:
    """A name, model, provider or header name as a row keeps it."""
    if not isinstance(value, str) or _mask_keys(value) != value:
        return NOT_RECORDED
    return value


def _safe_url(value: Any) -> str:
    """The address without its user part, query and fragment."""
    if value == "":
        return value
    try:
        parts = urlsplit(value) if isinstance(value, str) else None
    except ValueError:
        parts = None
    if parts is None or parts.scheme not in ("http", "https") or not parts.netloc or _mask_keys(value) != value:
        return NOT_RECORDED
    user, at, host = parts.netloc.rpartition("@")
    if not (at or parts.query or parts.fragment):
        return value
    return urlunsplit((parts.scheme, f"***@{host}" if at else host, parts.path, "***" if parts.query else "", ""))


def _safe_variable(value: Any) -> str:
    if not isinstance(value, str):
        return NOT_A_VARIABLE
    try:
        model_config_policy.check_api_key_env(value)
    except model_config_policy.PolicyError:
        return NOT_A_VARIABLE
    return value


def _safe_field(field: str, value: Any) -> Any:
    if field in ("api_key_env", "api_key_secret_key"):
        return _safe_variable(value)
    if field == "api_key_secret_name":  # no list of allowed names, so a row only says one was given
        return SECRET_NAME_SET if value != "" else value
    if field == "base_url":
        return _safe_url(value)
    if field in ("provider", "model"):
        return safe_text(value)
    return value


def view(cfg: Any) -> Optional[dict]:
    """What a row keeps of a stored config or a request body."""
    if cfg is None:
        return None
    get = cfg.get if isinstance(cfg, dict) else (lambda f, d=None: getattr(cfg, f, d))
    out = {f: _safe_field(f, get(f, None)) for f in _FIELDS if get(f, None) is not None}
    headers = get("extra_headers", None) or {}
    if headers:  # names only; a view passed again keeps its list
        names = isinstance(headers, (dict, list))  # text would be listed letter by letter
        out["extra_headers"] = sorted(safe_text(k) for k in headers) if names else NOT_RECORDED
    return out


def _http(raw: Optional[Request]) -> dict:
    if raw is None:
        return {}
    headers = raw.headers
    return {
        "request_ip": headers.get("x-real-ip", "").strip() or (raw.client.host if raw.client else None),
        "user_agent": headers.get("user-agent") or None,
        "request_id": headers.get("x-request-id") or None,
        "path": str(raw.url.path),
    }


async def ready_or_503(what: str) -> None:
    """A model config is changed only when its row can be stored (D4)."""
    from app.services.audit_writer import AuditUnavailable, require_audit_ready

    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        logger.warning("audit: refusing unrecorded %s: %s", what, e)
        raise HTTPException(status_code=503, detail="audit unavailable")


async def record(action: str, payload: Any, raw: Optional[Request], name: Optional[str], *,
                 before: Any = None, after: Any = None, extra: Optional[dict] = None,
                 result: str = "success", error: Optional[str] = None) -> bool:
    from app.services.audit_writer import write_audit

    body: dict = {}
    if before is not None:
        body["before"] = view(before)
    if after is not None:
        body["after"] = view(after)
    body.update(extra or {})
    for k in ("from", "to"):  # config names (api_model_uses, api_model_fallbacks)
        v = body.get(k)
        if v is not None:
            body[k] = [safe_text(n) for n in v] if isinstance(v, list) else safe_text(v)
    return await write_audit(
        action=action,
        actor_user_id=getattr(payload, "user_id", None),
        actor_email=getattr(payload, "email", None),
        target_type="model_config",
        target_id=safe_text(name) if name else None,
        after=body or None,
        result=result,
        error=_mask_keys(error or "")[:300] or None,  # an error may repeat a model or a host
        **_http(raw),
    )
