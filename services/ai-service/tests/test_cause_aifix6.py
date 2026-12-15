"""ai.issuesEndedByObject's words on the issues tool: off, the tool list is as it was; on, issues says what ended_because means.
Names here are written for this test."""
import json

import pytest

from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_ISSUES_ENDED_BY_OBJECT", "AI_SILENCE_SCOPE_ALL", "AI_ALERT_WHY_ORDER", "AI_ALERT_WHY_TIMING", "AI_CAUSE_MODE",
            "AI_WINDOW_VALUES", "AI_WINDOW_VALUES_SCOPED", "AI_LATENCY_SOURCE_FIND")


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


def test_the_cause_question_mode_prompt_carries_the_timing_words(monkeypatch):
    monkeypatch.setenv(ORDER, "true")
    monkeypatch.setenv(TIMING, "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    assert turn is not None and prompts.ALERT_WHY_ORDER_LINE + prompts.ALERT_WHY_TIMING_WORDS in turn.prompt


# ---- ai.latencySourceFind ----------------------------------------------------------------------------------------------

import re  # noqa: E402

from app.services.ai import window_values  # noqa: E402

WINDOW, SCOPED, LATENCY = "AI_WINDOW_VALUES", "AI_WINDOW_VALUES_SCOPED", "AI_LATENCY_SOURCE_FIND"


def window_prompt(monkeypatch, **env):
    for name in (WINDOW, SCOPED, "AI_WINDOW_VALUES_GAUGE_AVERAGE", LATENCY):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return prompts.system_message()


def test_latency_off_or_without_scoped_the_prompt_is_the_bytes_it_was(monkeypatch):
    for env in ({}, {WINDOW: "true"}, {WINDOW: "true", SCOPED: "true"}):
        base = window_prompt(monkeypatch, **env)
        assert window_prompt(monkeypatch, **env, **{LATENCY: "false"}) == base
        assert window_values.LATENCY_SOURCE_WORDS not in base
    assert window_prompt(monkeypatch, **{LATENCY: "true"}) == window_prompt(monkeypatch)
    assert window_prompt(monkeypatch, **{WINDOW: "true", LATENCY: "true"}) == window_prompt(monkeypatch, **{WINDOW: "true"})


def test_latency_on_adds_only_its_sentence_after_the_trend_words(monkeypatch):
    base = window_prompt(monkeypatch, **{WINDOW: "true", SCOPED: "true"})
    on = window_prompt(monkeypatch, **{WINDOW: "true", SCOPED: "true", LATENCY: "true"})
    assert on == base.replace(window_values.SCOPED_TREND_WORDS, window_values.SCOPED_TREND_WORDS + window_values.LATENCY_SOURCE_WORDS, 1)
    assert on.count("\n") == base.count("\n")


def test_latency_words_hold_the_ideas_and_no_number_or_fixed_name():
    words = window_values.LATENCY_SOURCE_WORDS
    for needle in ("_bucket", "prometheus_metrics", "히스토그램이 없다고 말하지", "최댓값은 분위수가 아니며", "둘 이상", "한 줄"):
        assert needle in words
    assert not re.search(r"\d", words) and "\n" not in words


def test_latency_words_are_in_the_cause_question_mode_prompt_and_the_tool_descriptions_stay(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    monkeypatch.setenv(SCOPED, "true")
    monkeypatch.setenv(LATENCY, "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    assert turn is not None and window_values.LATENCY_SOURCE_WORDS in turn.prompt
    with_switch = json.dumps(window_values.offer_window_values(ALL_TOOLS), sort_keys=True)
    monkeypatch.delenv(LATENCY)
    assert with_switch == json.dumps(window_values.offer_window_values(ALL_TOOLS), sort_keys=True)
