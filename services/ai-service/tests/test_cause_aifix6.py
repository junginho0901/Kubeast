"""ai.issuesEndedByObject's words on the issues tool: off, the tool list is as it was; on, issues says what ended_because means.
Names here are written for this test."""
import json

import pytest

from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_ISSUES_ENDED_BY_OBJECT", "AI_SILENCE_SCOPE_ALL", "AI_ALERT_WHY_ORDER", "AI_ALERT_WHY_TIMING", "AI_CAUSE_MODE")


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


# ---- ai.alertWhyTiming -----------------------------------------------------------------------------------------------

from app.services.ai import cause_mode, prompts  # noqa: E402

ORDER, TIMING = "AI_ALERT_WHY_ORDER", "AI_ALERT_WHY_TIMING"


def prompt_with(monkeypatch, **env):
    for name in (ORDER, TIMING):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return prompts.system_message()


def test_timing_off_the_prompt_is_the_bytes_it_was_and_it_is_nothing_without_the_order_line(monkeypatch):
    base = prompt_with(monkeypatch)
    assert prompt_with(monkeypatch, **{TIMING: "true"}) == base
    order = prompt_with(monkeypatch, **{ORDER: "true"})
    assert prompt_with(monkeypatch, **{ORDER: "true", TIMING: "false"}) == order


def test_timing_on_adds_one_sentence_to_the_end_of_the_order_line_and_no_line(monkeypatch):
    order = prompt_with(monkeypatch, **{ORDER: "true"})
    both = prompt_with(monkeypatch, **{ORDER: "true", TIMING: "true"})
    assert both == order.replace(prompts.ALERT_WHY_ORDER_LINE, prompts.ALERT_WHY_ORDER_LINE + prompts.ALERT_WHY_TIMING_WORDS, 1)
    assert both.count("\n") == order.count("\n")
    assert len(prompts.ALERT_WHY_TIMING_WORDS) < 400


def test_timing_words_carry_the_ideas_and_no_fixed_name_or_number():
    words = prompts.ALERT_WHY_TIMING_WORDS
    for needle in ("늘 있던 고장", "Alertmanager 로그", "startsAt", "억제", "all", "이 클러스터", "레이블"):
        assert needle in words
    assert "\n" not in words and not any(c.isdigit() for c in words)


def test_the_cause_question_mode_prompt_carries_it(monkeypatch):
    monkeypatch.setenv(ORDER, "true")
    monkeypatch.setenv(TIMING, "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    assert turn is not None and prompts.ALERT_WHY_ORDER_LINE + prompts.ALERT_WHY_TIMING_WORDS in turn.prompt
