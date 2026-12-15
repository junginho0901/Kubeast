"""The seventh bundle's switches (ai.endedAcrossTools): off, the tool list is the bytes it was. Names here are written for this test."""
import json

import pytest

from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_DISCOVERY", "AI_ISSUES_ENDED_BY_OBJECT", "AI_ENDED_ACROSS_TOOLS")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def description(tools, name):
    return next(t["function"]["description"] for t in tools if t["function"]["name"] == name)


def changed(tools):
    return [t["function"]["name"] for a, t in zip(ALL_TOOLS, tools) if a != t]


# ---- ai.endedAcrossTools ---------------------------------------------------------------------------------------------


def test_ended_across_words_are_on_anomaly_rank_and_timeline_only_with_all_three_switches(monkeypatch):
    offer = catalog.offer_ended_and_silence_scope
    monkeypatch.setenv("AI_ENDED_ACROSS_TOOLS", "true")
    assert json.dumps(offer(ALL_TOOLS), sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_ISSUES_ENDED_BY_OBJECT", "true")
    assert json.dumps(offer(ALL_TOOLS), sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_CAUSE_DISCOVERY", "true")
    on = offer(ALL_TOOLS)
    assert sorted(changed(on)) == ["anomaly_rank", "issues", "timeline"]
    for name in ("anomaly_rank", "timeline"):
        assert description(on, name) == description(ALL_TOOLS, name) + catalog.ENDED_ACROSS_WORDS
    assert catalog.ENDED_ACROSS_WORDS.strip() == "ended_because on a row or finding means its object is gone or replaced; what it shows is an earlier event."
    monkeypatch.delenv("AI_ENDED_ACROSS_TOOLS")
    assert changed(offer(ALL_TOOLS)) == ["issues"]
