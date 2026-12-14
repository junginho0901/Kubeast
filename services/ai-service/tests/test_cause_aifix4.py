"""ai.windowValuesScoped, ai.causeNoteTargetOnly, ai.causeNoteKeepDraft, ai.causeToolDiscovery and ai.causeQuestionWider: off,
nothing changes; on, each does what its module says. Questions and names here are written for this test."""
import re
from types import SimpleNamespace

import pytest

from app.services.ai import cause_ledger, cause_mode, prompts, window_values
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
WINDOW = "AI_WINDOW_VALUES"
SCOPED = "AI_WINDOW_VALUES_SCOPED"
SWITCHES = (WINDOW, SCOPED, "AI_CAUSE_MODE", "AI_CAUSE_ONE_NOTE", "AI_CAUSE_LEAN_NOTE", "AI_CAUSE_NOTE_TARGET_ONLY",
            "AI_CAUSE_NOTE_KEEP_DRAFT", "AI_CAUSE_TOOL_DISCOVERY", "AI_CAUSE_QUESTION_WIDER", "AI_CAUSE_TRACE_FIRST",
            "AI_CAUSE_VALUE_LIGHT")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


# ---- ai.windowValuesScoped -----------------------------------------------------------------------------------------

def _plain_window_prompt(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    return prompts.system_message()


def test_scoped_alone_or_with_window_values_off_is_the_bytes_it_was(monkeypatch):
    monkeypatch.setenv(SCOPED, "true")
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE
    assert window_values.offer_window_values(ALL_TOOLS) is ALL_TOOLS
    monkeypatch.setenv(WINDOW, "false")
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE


def test_window_values_alone_is_the_prompt_it_was(monkeypatch):
    plain = _plain_window_prompt(monkeypatch)
    monkeypatch.setenv(SCOPED, "false")
    assert prompts.system_message() == plain
    assert window_values.TREND_WORDS in plain and window_values.SCOPED_TREND_WORDS not in plain
    assert window_values.SCOPED_SOURCE_WORDS not in plain


def test_with_both_only_the_trend_line_and_the_trace_line_change(monkeypatch):
    plain = _plain_window_prompt(monkeypatch).split("\n")
    monkeypatch.setenv(SCOPED, "true")
    scoped = prompts.system_message().split("\n")
    assert len(plain) == len(scoped)
    changed = [(a, b) for a, b in zip(plain, scoped) if a != b]
    assert len(changed) == 2
    (a1, b1), (a2, b2) = changed
    assert b1 == a1.replace(window_values.TREND_WORDS, window_values.SCOPED_TREND_WORDS)
    assert b2 == a2 + window_values.SCOPED_SOURCE_WORDS


def test_the_new_words_hold_no_number_no_fixed_window_and_no_metric_or_service_name():
    for words in (window_values.SCOPED_TREND_WORDS, window_values.SCOPED_SOURCE_WORDS):
        assert not re.search(r"\d", words), words
        assert not re.search(r"\b(minute|hour|second)s?\b", words)
        for name in ("http_", "request_duration", "cart", "checkout", "frontend", "kube_", "container_"):
            assert name not in words
    assert "<대상 레이블>" in window_values.SCOPED_TREND_WORDS and "max_over_time" in window_values.SCOPED_TREND_WORDS
    assert "get_pod_metrics" in window_values.SCOPED_TREND_WORDS


def test_the_tool_descriptions_are_not_changed_by_scoped(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    before = window_values.offer_window_values(ALL_TOOLS)
    monkeypatch.setenv(SCOPED, "true")
    assert window_values.offer_window_values(ALL_TOOLS) == before


def test_the_cause_mode_prompt_carries_the_scoped_words(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(WINDOW, "true")
    monkeypatch.setenv(SCOPED, "true")
    turn = cause_mode.chat_turn("Why is the api slow?", ALL_TOOLS)
    assert turn is not None
    assert window_values.SCOPED_TREND_WORDS in turn.prompt and window_values.SCOPED_SOURCE_WORDS in turn.prompt
    assert window_values.TREND_WORDS not in turn.prompt


# ---- ai.causeNoteTargetOnly ----------------------------------------------------------------------------------------

CAUSE = {"id": "h1", "state": "cause", "resource": "Deployment/shop/api", "statement": "x", "closed": True, "for": [], "against": []}
OTHER = {**CAUSE, "id": "h2", "state": "symptom", "resource": "ConfigMap/shop/api-config"}


def block(*problems, status="ok", main="h1", closed=True):
    hyps = [{**CAUSE, "closed": closed}, OTHER]
    return cause_ledger.Read(status=status, main=main, hypotheses=hyps, problems=list(problems))


def noted(monkeypatch, got, checks=(), *, target=True, one_note=True):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    for name, on in (("AI_CAUSE_ONE_NOTE", one_note), ("AI_CAUSE_NOTE_TARGET_ONLY", target)):
        monkeypatch.setenv(name, "true") if on else monkeypatch.delenv(name, raising=False)
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    monkeypatch.setattr(turn, "_read_ledger", lambda answer: got)
    found = [SimpleNamespace(check=c, line=f"- {c} line") for c in checks]
    monkeypatch.setattr(turn, "check", lambda answer, g=None: found)
    return turn, turn.note_before_answer(steps_left=10, draft="draft")


def test_a_block_that_only_has_a_shape_problem_gets_no_note_and_says_what_was_left(monkeypatch):
    turn, text = noted(monkeypatch, block(status="missing", main=""))
    assert text is None
    assert turn.record_checks()["note_skipped"] == ["missing"]
    assert turn.notes == 0 and not turn.checked


def test_an_unclosed_hypothesis_and_too_few_hypotheses_are_not_a_reason_for_a_note(monkeypatch):
    turn, text = noted(monkeypatch, block({"reason": "too_few", "given": 1}, closed=False))
    assert text is None
    assert turn.record_checks()["note_skipped"] == ["too_few"]


def test_a_depth_check_alone_gets_no_note(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["logs_not_read", "log_read_once", "previous_not_read"])
    assert text is None
    assert turn.record_checks()["note_skipped"] == ["logs_not_read", "log_read_once", "previous_not_read"]


@pytest.mark.parametrize("check", sorted(cause_mode.TARGET_CHECKS))
def test_a_check_that_doubts_the_main_cause_gets_a_note(monkeypatch, check):
    turn, text = noted(monkeypatch, block(), [check])
    assert text and f"- {check} line" in text
    assert "note_skipped" not in turn.record_checks()


def test_no_main_and_the_other_main_problems_get_a_note_with_their_lines(monkeypatch):
    turn, text = noted(monkeypatch, block({"reason": "no_main"}, main=""))
    assert text and "No main cause" in text
    assert turn.record_checks()["noted"] == [] and turn.noted_ledger == ["no_main"]
    for problem in ({"reason": "main_not_cause", "id": "h2", "state": "symptom"}, {"reason": "two_causes", "ids": ["h1", "h2"]},
                    {"reason": "cause_not_main", "ids": ["h1"]}):
        _, text = noted(monkeypatch, block(problem, main="h2" if problem["reason"] == "main_not_cause" else "h1"))
        assert text


def test_a_mixed_note_keeps_the_main_lines_and_lists_what_was_left(monkeypatch):
    turn, text = noted(monkeypatch, block({"reason": "no_main"}, closed=False, main=""), ["victim", "logs_not_read"])
    assert text and "- victim line" in text and "logs_not_read line" not in text and "not closed" not in text
    rec = turn.record_checks()
    assert rec["noted"] == ["victim"] and rec["note_skipped"] == ["logs_not_read"]


def test_off_or_without_one_note_the_note_is_the_one_it_was(monkeypatch):
    got = block(status="missing", main="")
    _, plain = noted(monkeypatch, got, ["logs_not_read"], target=False)
    assert plain and "logs_not_read line" in plain
    _, many = noted(monkeypatch, got, ["logs_not_read"], target=True, one_note=False)
    assert many and many == plain
    assert not cause_mode.note_target_only_on()


def test_target_only_needs_the_cause_mode(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_NOTE_TARGET_ONLY", "true")
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    assert not cause_mode.note_target_only_on()
