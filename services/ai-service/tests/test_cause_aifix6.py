"""ai.issuesEndedByObject's words on the issues tool: off, the tool list is as it was; on, issues says what ended_because means.
Names here are written for this test."""
import json

import pytest

from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_DISCOVERY", "AI_ISSUES_ENDED_BY_OBJECT","AI_SILENCE_SCOPE_ALL", "AI_ALERT_WHY_ORDER", "AI_ALERT_WHY_TIMING", "AI_CAUSE_MODE",
            "AI_WINDOW_VALUES", "AI_WINDOW_VALUES_SCOPED", "AI_LATENCY_SOURCE_FIND", "AI_CAUSE_NOTE_TURNS", "AI_CAUSE_ONE_NOTE",
            "AI_CAUSE_LEAN_NOTE", "AI_CAUSE_NOTE_TARGET_ONLY", "AI_CAUSE_NO_NOTE")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def description(tools, name):
    return next(t["function"]["description"] for t in tools if t["function"]["name"] == name)


def test_ended_words_are_on_the_issues_description_only_when_on(monkeypatch):
    off = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    assert json.dumps(off, sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_ISSUES_ENDED_BY_OBJECT", "true")  # the words speak of the timing ai.causeDiscovery asks for: none without it
    assert json.dumps(catalog.offer_ended_and_silence_scope(ALL_TOOLS), sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_CAUSE_DISCOVERY", "true")
    on = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    assert description(on, "issues") == description(ALL_TOOLS, "issues") + catalog.ISSUES_ENDED_WORDS
    assert "ended_because" in catalog.ISSUES_ENDED_WORDS and "scaled to zero" in catalog.ISSUES_ENDED_WORDS
    changed = [t["function"]["name"] for a, t in zip(ALL_TOOLS, on) if a != t]
    assert changed == ["issues"]


def test_silence_scope_words_are_on_the_alerts_list_description_only_when_on(monkeypatch):
    monkeypatch.setenv("AI_SILENCE_SCOPE_ALL", "true")
    on = catalog.offer_ended_and_silence_scope(ALL_TOOLS)
    anchor, words = catalog.ALERTS_SILENCE_SCOPE_ANCHOR, catalog.ALERTS_SILENCE_SCOPE_WORDS
    assert description(on, "alerts_list") == description(ALL_TOOLS, "alerts_list").replace(anchor, anchor + words, 1)
    assert "all or pattern" in words
    assert [t["function"]["name"] for a, t in zip(ALL_TOOLS, on) if a != t] == ["alerts_list"]
    monkeypatch.setenv("AI_ISSUES_ENDED_BY_OBJECT", "true")
    monkeypatch.setenv("AI_CAUSE_DISCOVERY", "true")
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
    for needle in ("늘 있던 고장", "그치기 전부터 이어졌으면", "Alertmanager 로그", "startsAt", "억제", "all·pattern", "이 클러스터", "레이블"):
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
    for needle in ("질문이 출처를 말하지 않았", "_bucket", "prometheus_metrics","히스토그램이 없다고 말하지", "최댓값은 분위수가 아니며", "둘 이상", "한 줄"):
        assert needle in words
    assert not re.search(r"\d", words) and "\n" not in words


def test_latency_words_are_in_the_cause_question_mode_prompt_and_the_tool_descriptions_stay(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    monkeypatch.setenv(SCOPED, "true")
    monkeypatch.setenv(LATENCY, "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    assert turn is not None and window_values.LATENCY_SOURCE_WORDS in turn.prompt
    with_switch = json.dumps(window_values.offer_window_values(ALL_TOOLS), sort_keys=True)  # noqa: E501
    monkeypatch.delenv(LATENCY)
    assert with_switch == json.dumps(window_values.offer_window_values(ALL_TOOLS), sort_keys=True)


# ---- ai.causeNoteTurns: the cause record's note_gate and turns -----------------------------------------------------------

from types import SimpleNamespace  # noqa: E402

TURNS = "AI_CAUSE_NOTE_TURNS"


def a_turn(monkeypatch, *, turns_on=True, **env):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    if turns_on:
        monkeypatch.setenv(TURNS, "true")
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    assert turn is not None
    return turn


def test_each_condition_that_gives_no_note_is_named(monkeypatch):
    seen = {}
    t = a_turn(monkeypatch)
    assert t.note_before_answer(steps_left=1, draft="x") is None
    seen["steps_left"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch)
    t._last = [False]
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["failing"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch)
    t.offered = frozenset()
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["not_offered"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch)
    t.noted = t.checked = True  # the axes' note and the checks' were both given: no note may still come
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["max_notes"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch)
    t.unread, t._path_state, t._read_ledger, t.check = (lambda: []), (lambda: []), (lambda d: None), (lambda d, g: [])
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["nothing"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch, AI_CAUSE_ONE_NOTE="true")
    t._read_ledger, t.check = (lambda d: None), (lambda d, g: [])
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["one_note"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch, AI_CAUSE_LEAN_NOTE="true")
    t.unread, t._read_ledger, t.check = (lambda: ["dns"]), (lambda d: None), (lambda d, g: [])
    monkeypatch.setattr("app.services.ai.lean_note.stands", lambda got: True)
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["lean"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch, AI_CAUSE_NOTE_TARGET_ONLY="true", AI_CAUSE_ONE_NOTE="true")
    t.unread, t._path_state, t._read_ledger = (lambda: []), (lambda: []), (lambda d: SimpleNamespace(problems=[]))
    t.check = lambda d, g: [SimpleNamespace(check="not_a_target_check", line="x")]
    monkeypatch.setattr("app.services.ai.cause_ledger.note_lines", lambda got: [])
    monkeypatch.setattr("app.services.ai.cause_ledger.kinds", lambda got: [])
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["target_only"] = t.record_checks().get("note_gate")
    t = a_turn(monkeypatch, AI_CAUSE_NO_NOTE="true")
    assert t.note_before_answer(steps_left=9, draft="x") is None
    seen["no_note"] = t.record_checks().get("note_gate")
    for name, args in (("not_waited", {"waited": False}), ("cut", {"cut": True}), ("keep_draft", {"keep_draft": True}), ("empty_draft", {"empty": True})):
        t = a_turn(monkeypatch)
        assert t.skip_gate(**args)
        seen.setdefault(name, t.record_checks().get("note_gate"))
        assert t.record_checks().get("note_gate") == name
    assert seen == {name: name for name in cause_mode.NOTE_GATES if name != "ended_said"}  # ended_said: tests/test_cause_aifix11.py


def test_a_note_that_came_leaves_no_gate_and_a_free_run_is_not_a_gate(monkeypatch):
    t = a_turn(monkeypatch)
    assert not t.skip_gate()
    assert t.note_before_answer(steps_left=9, draft="x")  # no call read any axis: a note of them
    assert "note_gate" not in t.record_checks()


def test_the_turns_are_recorded_per_run_and_off_the_record_is_as_it_was(monkeypatch):
    run = SimpleNamespace(cc_turns=3, turns=1, calls=[{}, {}, {}, {}])
    t = a_turn(monkeypatch)
    t.count_run(run)
    t.count_run(SimpleNamespace(cc_turns=2, turns=1, calls=[{}]))
    rec = t.record_checks()
    assert (rec["turns_counted"], rec["turns_old"], rec["requests"]) == (5, 2, 5)
    off = a_turn(monkeypatch, turns_on=False)
    monkeypatch.delenv(TURNS, raising=False)
    off.count_run(run)
    assert off.skip_gate(cut=True) and off.note_before_answer(steps_left=1, draft="x") is None
    assert off.record_checks() == {"noted": [], "kept": [], "notes": 0}
