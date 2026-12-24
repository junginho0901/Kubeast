"""
Tool server HTTP client (kubectl-based tools)
"""
import os
from typing import Optional, Dict, Any

from app.security import hop_headers
from app.services.ai.access import trail as tool_trail
from app.services.http_shared import ScopedClient
from app.services.redact import Numbers, numbered_on

DEFAULT_TOOL_SERVER_URL = os.getenv("TOOL_SERVER_URL", "http://tool-server:8086").rstrip("/")


class ToolFailed(Exception):
    """tool-server answered with its own reason ({"error": ...}). It has already written that text (and hidden what it
    must), so ai-service shows it as it is; any other exception is a failed call of ai-service's own."""


class ToolServerClient:
    def __init__(self, authorization: Optional[str] = None, base_url: Optional[str] = None):
        headers: Dict[str, str] = {}
        if authorization and authorization.strip():
            headers["Authorization"] = authorization.strip()
            headers.update(hop_headers(authorization))
        resolved = (base_url or DEFAULT_TOOL_SERVER_URL).rstrip("/")
        # Shared connection pool per tool-server URL; this instance only carries
        # the user's Authorization header.
        self.client = ScopedClient(resolved, timeout=60.0, headers=headers)
        # What tool-server masked in the last result ({count, kinds}) — copied
        # into the ai.tool.call audit row. Calls on one stream are sequential.
        self.last_redacted: Optional[Dict[str, Any]] = None
        # The identity the last call reached the cluster as (services/pkg/auth.Access), also on a failed call,
        # and the cluster requests it made ({requests, total}, services/pkg/accesstrail).
        self.last_access: Optional[Dict[str, Any]] = None
        self.last_requests: Optional[Dict[str, Any]] = None
        # The personal-data numbers of this client's run: one is made per chat request and per investigation, so a value
        # keeps its number (<EMAIL_1>) across that answer's tool calls and nowhere else. Sent as masks, taken back from
        # each answer (redact.Numbers.take_answer). Only the chat stream turns on numbers.keep_values, which asks
        # tool-server for the values behind them for the person who asked (values, held); they stay in this run's memory.
        # None with REDACTION_NUMBERED off: no masks are sent, so no value is asked for either.
        self.numbers: Optional[Numbers] = Numbers() if numbered_on() else None

    def _take(self, masks: Optional[Dict[str, Any]], answer: Dict[str, Any], text: str) -> str:
        if self.numbers is None or masks is None:
            return text
        return self.numbers.take_answer(masks["table"], answer.get("masks"), text, answer.get("values"), answer.get("held"))

    async def call_tool(
        self,
        name: str,
        arguments: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> str:
        masks = self.numbers.wire() if self.numbers is not None else None
        payload = {
            "name": name,
            "arguments": arguments or {},
        }
        if masks is not None:
            payload["masks"] = masks
        self.last_redacted = None
        self.last_access = None
        self.last_requests = None
        response = await self.client.post("/tools/call", json=payload, headers=headers or None)
        if response.is_error:
            # tool-server answers {"error": "..."} with the reason (a refused
            # write, a cluster 403); keep it instead of httpx's status line.
            try:
                body = response.json()
                reason = body.get("error")
                self.last_access = body.get("access") if isinstance(body.get("access"), dict) else None
                self.last_requests = tool_trail(body.get("requests"))
                self.last_redacted = body.get("redacted") if isinstance(body.get("redacted"), dict) else None
                if reason:
                    reason = self._take(masks, body, str(reason))
            except Exception:
                reason = None
            if reason:
                raise ToolFailed(str(reason))
            response.raise_for_status()
        data = response.json()
        if isinstance(data, dict) and isinstance(data.get("access"), dict):
            self.last_access = data["access"]
        if isinstance(data, dict):
            self.last_requests = tool_trail(data.get("requests"))
        if isinstance(data, dict) and data.get("error"):
            raise ToolFailed(self._take(masks, data, str(data.get("error"))))
        if isinstance(data, dict):
            redacted = data.get("redacted")
            self.last_redacted = redacted if isinstance(redacted, dict) else None
            return self._take(masks, data, str(data.get("content") or ""))
        return ""
