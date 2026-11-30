"""symptom_start, the argument issues and anomaly_rank take with AI_FAULT_ONSET on (chart ai.faultOnset): offered with the
switch only, to the chat and the MCP server alike, and carried to tool-server as a trimmed string when sent."""
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app import mcp_server
from app.services.ai import tools
from app.services.ai.tool_dispatch import execute_function_with_context

SWITCH = "AI_FAULT_ONSET"
TOOLS = ("issues", "anomaly_rank")


def _params(offered):
    return {t["function"]["name"]: set(t["function"]["parameters"].get("properties", {})) for t in offered}


@pytest.mark.parametrize("value,on", [(None, False), ("false", False), ("true", True)])
def test_it_is_offered_with_the_switch_only(monkeypatch, value, on):
    monkeypatch.delenv(SWITCH, raising=False)
    monkeypatch.setenv("ANOMALY_RANK_ENABLED", "true")
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    offered = _params(tools.offer_fault_onset(tools.K8S_READONLY_TOOLS))
    listed = {name: set(t.input_schema.get("properties", {})) for name, t in mcp_server._read_tools().items()}
    for name in TOOLS:
        assert (tools.SYMPTOM_START_PARAM in offered[name]) is on
        assert (tools.SYMPTOM_START_PARAM in listed[name]) is on
    assert not any(tools.SYMPTOM_START_PARAM in props for name, props in offered.items() if name not in TOOLS)


def _service():
    service = SimpleNamespace()
    service.user_role = "admin"
    service._is_tool_allowed = MagicMock(return_value=True)
    service._call_tool_server = AsyncMock(return_value='{"ok": true}')
    service.k8s_service = MagicMock()
    return service


@pytest.mark.asyncio
@pytest.mark.parametrize("name", TOOLS)
async def test_it_travels_to_tool_server_as_sent(monkeypatch, name):
    monkeypatch.setenv("ANOMALY_RANK_ENABLED", "true")
    service = _service()
    await execute_function_with_context(service, name, {"namespace": "shop", "symptom_start": " 10m ", "since": "1h"}, SimpleNamespace(state={}, cache={}))
    service._call_tool_server.assert_awaited_once_with(name, {"namespace": "shop", "symptom_start": "10m"})
