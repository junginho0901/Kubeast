"""The words of ai.causeMetricsFallback, ai.causeClosingLabel and ai.causeTimeMatch after the 12-19 review: no line sets where in the
answer a statement stands (an alert investigation's report has its own headings), none names one kind of fault or one list, and off the
prompt is the one it was. Names here are written for this test."""
import pytest

from app.services.ai import cause_mode, cause_prompt_lines as lines

NAMES = ("AI_CAUSE_MODE", "AI_CAUSE_METRICS_FALLBACK", "AI_CAUSE_CLOSING_LABEL", "AI_CAUSE_TIME_MATCH")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in NAMES:
        monkeypatch.delenv(name, raising=False)


def test_the_metrics_fallback_does_not_say_where_in_the_answer_it_is_said():
    assert "first line" not in lines.METRICS_FALLBACK and "in one line of your answer" in lines.METRICS_FALLBACK
    assert lines.rules() == ""


def test_the_closing_label_line_names_no_list_kind():
    assert "keeps for a measurement" not in lines.CLOSING_LABEL
    assert "A label that stands for no failure goes only with an answer that names no failed object." in lines.CLOSING_LABEL.replace('" "', "")


def test_the_time_match_rules_name_no_kind_of_fault_and_are_in_place_only_with_the_switch(monkeypatch):
    new = (cause_mode.TIME_MATCH_PREFER_LINE, cause_mode.TIME_MATCH_LINE, cause_mode.TIME_MATCH_RULE_OUT)
    for words in new:
        assert not any(w in words for w in ("throttl", "saturation", "a delay", "a dependency"))
    assert "does not make it the cause" in cause_mode.TIME_MATCH_LINE
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_mode.tuned_rules(cause_mode.RULES) == cause_mode.RULES
    monkeypatch.setenv("AI_CAUSE_TIME_MATCH", "true")
    on = cause_mode.tuned_rules(cause_mode.RULES)
    assert cause_mode.TIME_MATCH_PREFER_LINE + cause_mode.TIME_MATCH_LINE in on and cause_mode.PREFER_LINE not in on
    assert cause_mode.PREFER_LINE in cause_mode.RULES  # the constant the off prompt holds is as it was


def test_the_reverted_line_and_the_time_match_line_say_the_same_of_a_change_put_back():
    assert "unless a container still runs with its env: look at what the later change left in place." in lines.REVERTED.replace('" "', "")
    assert "unless what it left is still there (a container keeps its env until it restarts)" in cause_mode.TIME_MATCH_LINE


def test_the_time_match_words_are_the_ones_the_design_gives():
    assert "unless what it left is still there" in cause_mode.TIME_MATCH_LINE and "some failures follow no change" in cause_mode.TIME_MATCH_LINE
    assert "own resource metrics" in cause_mode.TIME_MATCH_RULE_OUT
    assert "latency" not in cause_mode.TIME_MATCH_RULE_OUT and "whose metric" not in cause_mode.TIME_MATCH_RULE_OUT
    assert len(cause_mode.TIME_MATCH_PREFER_LINE + cause_mode.TIME_MATCH_LINE + cause_mode.TIME_MATCH_RULE_OUT) <= 865
