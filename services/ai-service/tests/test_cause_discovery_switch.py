"""Finding a cause past the first failure (AI_CAUSE_DISCOVERY, chart ai.causeDiscovery, off by default): the words of the
tools whose answers carry more with it on. Off, every tool list is what it was to the byte."""
import json

import pytest

from app.services.ai import tools
from app.services.ai.tools import get_tools_definition

SWITCH = "AI_CAUSE_DISCOVERY"


class _Service:
    def _filter_tools_by_role(self, listed):
        return listed


def _offered(monkeypatch, value=None):
    monkeypatch.delenv(SWITCH, raising=False)
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    return tools.offer_cause_discovery(get_tools_definition(_Service()))


def _description(listed, name):
    (fn,) = [t["function"] for t in listed if t["function"]["name"] == name]
    return fn["description"]


@pytest.mark.parametrize("value", ["true", "TRUE", " true ", "1", "on", "yes"])
def test_the_switch_is_on_for_the_switch_rules_words(monkeypatch, value):
    monkeypatch.setenv(SWITCH, value)
    assert tools.cause_discovery_on()


@pytest.mark.parametrize("value", [None, "", "false", "no", "0", "t"])
def test_off_every_tool_is_what_it_was(monkeypatch, value):
    base = get_tools_definition(_Service())
    assert json.dumps(_offered(monkeypatch, value), ensure_ascii=False) == json.dumps(base, ensure_ascii=False)
    assert not tools.cause_discovery_on()


def test_on_only_the_listed_tools_get_their_words_after_their_own(monkeypatch):
    off, on = _offered(monkeypatch), _offered(monkeypatch, "true")
    changed = {}
    for a, b in zip(off, on):
        name = a["function"]["name"]
        if a != b:
            assert b["function"]["description"].startswith(a["function"]["description"])
            assert {k: v for k, v in b["function"].items() if k != "description"} == {k: v for k, v in a["function"].items() if k != "description"}
            changed[name] = b["function"]["description"][len(a["function"]["description"]):]
    assert changed == tools._CAUSE_DISCOVERY
    assert "MixedBackends" in changed["issues"] and "TargetPortNotExposed" in changed["issues"] and "SelectorNotAsApplied" in changed["issues"]
    assert "wiring_note" in changed["anomaly_rank"]
    # when and how often: the issue check's timing, and the log tools' shapes
    assert "at_start_only" in changed["issues"] and "keeps its severity" in changed["issues"]
    assert "timing" in changed["anomaly_rank"]
    assert changed["logsearch"] == changed["loki_query"] == tools.LOG_SHAPES and "after_start_seconds" in tools.LOG_SHAPES
    # what changed around then
    assert changed["issues"].endswith(tools.ISSUES_CHANGES) and "changed_near" in tools.ISSUES_CHANGES
    # a Service's path to its pods
    assert changed["k8s_check_service_connectivity"] == tools.SERVICE_PATH and "broken_at" in tools.SERVICE_PATH
