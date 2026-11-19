"""The secrets ai-service shares with the other services, read once at start (main.py).

AI_APPROVAL_SECRET is the HMAC key approvals are signed with (approval_token.py, tool-server checks them),
INTERNAL_API_TOKEN goes to auth-service's /internal routes and, with the alert investigation on, ALERT_WEBHOOK_TOKEN is
Alertmanager's Bearer token and the HMAC key of each cluster's own token (investigation/webhook.py). One that is set
and shorter than MIN_BYTES stops the start, as in the Go services (services/pkg/internalauth.CheckSecretLength); one
not set is left to the code that reads it (503 on the calls that need it).
"""
import os
from typing import Mapping, Optional

# The output size of SHA-256: RFC 2104 §3 strongly discourages a shorter HMAC key.
MIN_BYTES = 32


class SharedSecretTooShort(RuntimeError):
    """A shared secret is set and shorter than MIN_BYTES."""


def _names(env: Mapping[str, str]) -> list[str]:
    names = ["AI_APPROVAL_SECRET", "INTERNAL_API_TOKEN"]
    if env.get("ALERT_INVESTIGATION_ENABLED", "false").strip().lower() == "true":
        names.append("ALERT_WEBHOOK_TOKEN")
    return names


def check(env: Optional[Mapping[str, str]] = None) -> None:
    """Raises SharedSecretTooShort naming the variable and its length, never the value."""
    env = os.environ if env is None else env
    for name in _names(env):
        size = len(env.get(name, "").strip().encode("utf-8"))
        if 0 < size < MIN_BYTES:
            raise SharedSecretTooShort(
                f"{name} is {size} bytes; Kubeast services start only with shared secrets of {MIN_BYTES} bytes or "
                f"more. Put a value of {MIN_BYTES} bytes or more (openssl rand -hex 32) in {name} of every service "
                "that reads it"
            )
