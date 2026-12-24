"""What dispatch sends tool-server for issues and the length each result is cut to, recorded at the commit before the cause
mode's issues shape (UPDATE_ISSUES_DISPATCH_OFF=1 writes fixtures/issues_dispatch_off.json there): a request that is not
looking for a cause (AI_CAUSE_MODE off, another question, the floating chat, MCP) sends the same and cuts the same."""
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.security import TokenPayload
from app.services.ai import formatters
from app.services.ai.tool_dispatch import execute_function_with_context

FIXTURE = Path(__file__).parent / "fixtures" / "issues_dispatch_off.json"
CALLS = [
    {},
    {"namespace": "shop"},
    {"namespace": "shop", "severity": "critical", "window_minutes": 30, "symptom_start": "10m"},
    {"namespace": " shop ", "result_chars": 99999, "severity": ""},
]
LONG = "x" * 30000


def plain_service(options=None):
    return SimpleNamespace(user_role="admin", token=TokenPayload(user_id="u", role="admin", permissions=("*",)),
                           options=options or {}, _is_tool_allowed=MagicMock(return_value=True),
                           _call_tool_server=AsyncMock(return_value='{"issues": []}'), k8s_service=MagicMock())


async def record(service_of) -> dict:
    """Each call's arguments to tool-server and cache keys, and the cut of a long result for each limit option."""
    out = {"calls": [], "cuts": {}}
    for args in CALLS:
        service = service_of({})
        ctx = SimpleNamespace(state={}, cache={})
        await execute_function_with_context(service, "issues", dict(args), ctx)
        (name, sent), _ = service._call_tool_server.await_args
        out["calls"].append({"args": args, "name": name, "sent": sent, "cache_keys": sorted(key.split("|grant=")[0] for key in ctx.cache)})
    from app.services.ai import limits

    for options in ({}, {"tool_result_chars": 9000}, {"tool_result_chars": "12000"}):
        service = service_of(options)
        out["cuts"][json.dumps(options)] = len(formatters._truncate_tool_result_for_llm(LONG, limits.tool_result_chars(service), tool="issues"))
    return out


@pytest.mark.asyncio
async def test_a_request_not_looking_for_a_cause_sends_and_cuts_as_before(monkeypatch):
    for name in ("AI_CAUSE_MODE", "AI_TOOL_RESULT_DETAILS"):
        monkeypatch.delenv(name, raising=False)
    if os.environ.get("UPDATE_ISSUES_DISPATCH_OFF") == "1":
        FIXTURE.write_text(json.dumps(await record(plain_service), indent=1, sort_keys=True) + "\n")
        return
    want = json.loads(FIXTURE.read_text())
    assert await record(plain_service) == want
    for value in ("true", "false"):
        monkeypatch.setenv("AI_CAUSE_MODE", value)
        assert await record(plain_service) == want
    from app.services.ai import limits

    def unmarked(options):
        service = plain_service(options)
        limits.mark_cause(service, False)
        return service

    assert await record(unmarked) == want
