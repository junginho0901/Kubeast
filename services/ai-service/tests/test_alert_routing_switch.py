"""alerts_list with AI_ALERT_ROUTING (chart ai.alertRouting, off by default): the tool says what routing=true answers and
takes it, only where the alert store is; off, the tool list is the one it was and a routing argument never reaches
tool-server."""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.ai import features, tools
from app.services.ai.tool_dispatch import execute_function_with_context

SWITCH = "AI_ALERT_ROUTING"
CATALOGUE = [*tools.CLUSTER_METRICS_TOOLS, *tools.K8S_READONLY_TOOLS]


def _alerts(offered):
    return next(t["function"] for t in offered if t["function"]["name"] == "alerts_list")


@pytest.fixture(autouse=True)
def switch_unset(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)


@pytest.mark.parametrize("value", [None, "", "false", "0", "off"])
def test_off_the_tools_are_the_ones_they_were(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    assert tools.offer_alert_routing(CATALOGUE) is CATALOGUE
    assert "routing" not in _alerts(CATALOGUE)["parameters"]["properties"]
    assert "routing" not in json.dumps(_alerts(CATALOGUE))


def test_on_alerts_list_alone_takes_routing(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    before = {t["function"]["name"]: t["function"] for t in CATALOGUE}
    after = {t["function"]["name"]: t["function"] for t in tools.offer_alert_routing(CATALOGUE)}
    assert {name for name in before if before[name] != after[name]} == {"alerts_list"}
    now = after["alerts_list"]
    assert set(now["parameters"]["properties"]) == set(before["alerts_list"]["parameters"]["properties"]) | {"routing"}
    assert now["description"].startswith(before["alerts_list"]["description"])
    for words in ("routing=true", "receivers by name and kind", "never an address", "explain"):
        assert words in now["description"]


def test_without_an_alert_store_the_tool_is_not_offered_with_the_switch_on(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    none = features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": {"enabled": False}}, "c1")
    assert "alerts_list" not in [t["function"]["name"] for t in none]
    served = features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": {"enabled": True, "clusters": ["c1"], "routing": True}}, "c1")
    assert "routing" in _alerts(served)["parameters"]["properties"]
    assert "routing=true" in _alerts(served)["description"]


@pytest.mark.parametrize("store", [{"enabled": True, "clusters": ["c1"]}, {"enabled": True, "clusters": ["c1"], "routing": False}])
def test_a_store_that_does_not_serve_its_status_hides_routing(monkeypatch, store):
    monkeypatch.setenv(SWITCH, "true")
    unserved = _alerts(features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": store}, "c1"))
    plain = _alerts(features.filter_tools(CATALOGUE, {"alertStore": store}, "c1"))
    assert unserved == plain  # the definition the model gets is the one without the switch
    assert "routing" not in json.dumps(unserved)
    unknown = features.filter_tools(tools.offer_alert_routing(CATALOGUE), None, "c1")
    assert "alerts_list" not in [t["function"]["name"] for t in unknown]  # features unknown keep the gated tool out


def test_off_the_filtered_definition_is_the_one_it_was(monkeypatch):
    store = {"alertStore": {"enabled": True, "clusters": ["c1"]}}
    before = json.dumps(_alerts(features.filter_tools(CATALOGUE, store, "c1")), sort_keys=False)
    monkeypatch.setenv(SWITCH, "false")
    after = json.dumps(_alerts(features.filter_tools(tools.offer_alert_routing(CATALOGUE), store, "c1")), sort_keys=False)
    assert before == after and "routing" not in after


def _service():
    service = SimpleNamespace(user_role="admin", options=None)
    service._is_tool_allowed = MagicMock(return_value=True)
    service._call_tool_server = AsyncMock(return_value="ok")
    service.k8s_service = MagicMock()
    return service


@pytest.mark.parametrize("on", [False, True])
async def test_dispatch_sends_routing_only_with_the_switch(monkeypatch, on):
    if on:
        monkeypatch.setenv(SWITCH, "true")
    service = _service()
    await execute_function_with_context(service, "alerts_list", {"routing": True, "alertname": "X", "alert_labels": {"team": "db"}},
                                        SimpleNamespace(state={}, cache={}))
    name, sent = service._call_tool_server.await_args.args
    assert name == "alerts_list" and sent["alertname"] == "X" and sent["alert_labels"] == {"team": "db"}
    assert ("routing" in sent) is on
