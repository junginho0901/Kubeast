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
