"""ai.issuesEndedByObject's words on the issues tool: off, the tool list is as it was; on, issues says what ended_because means.
Names here are written for this test."""
import json

import pytest

from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_ISSUES_ENDED_BY_OBJECT", "AI_SILENCE_SCOPE_ALL")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def description(tools, name):
    return next(t["function"]["description"] for t in tools if t["function"]["name"] == name)


def test_ended_words_are_on_the_issues_description_only_when_on(monkeypatch):
    off = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    assert json.dumps(off, sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_ISSUES_ENDED_BY_OBJECT", "true")
    on = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    assert description(on, "issues") == description(ALL_TOOLS, "issues") + catalog.ISSUES_ENDED_WORDS
    assert "ended_because" in catalog.ISSUES_ENDED_WORDS
    changed = [t["function"]["name"] for a, t in zip(ALL_TOOLS, on) if a != t]
    assert changed == ["issues"]


def test_silence_scope_words_are_on_the_alerts_list_description_only_when_on(monkeypatch):
    monkeypatch.setenv("AI_SILENCE_SCOPE_ALL", "true")
    on = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    assert description(on, "alerts_list") == description(ALL_TOOLS, "alerts_list") + catalog.ALERTS_SILENCE_SCOPE_WORDS
    assert [t["function"]["name"] for a, t in zip(ALL_TOOLS, on) if a != t] == ["alerts_list"]
    monkeypatch.setenv("AI_ISSUES_ENDED_BY_OBJECT", "true")
    both = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    assert [t["function"]["name"] for a, t in zip(ALL_TOOLS, both) if a != t] == ["issues", "alerts_list"]
