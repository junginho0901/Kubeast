"""Weighing a line that names a failure (AI_DECISIVE_LINES, chart ai.decisiveLines, off by default): the chat's section, its place
among the other prompt switches, and the bytes with it off."""
import pytest

from app.services.ai import prompts, tools

SWITCH = "AI_DECISIVE_LINES"
OTHERS = ("AI_FAULT_ONSET", "AI_CAUSE_DISCOVERY", "AI_CAUSE_QUESTIONS", "AI_CAUSE_NAMING", "AI_EDGE_GAP")


def _prompt(monkeypatch, *on):
    for name in (SWITCH, *OTHERS):
        monkeypatch.delenv(name, raising=False)
    for name in on:
        monkeypatch.setenv(name, "true")
    return prompts.system_message()


def test_off_by_default_and_the_prompt_is_unchanged(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    assert not tools.decisive_lines_on()
    assert _prompt(monkeypatch) == prompts.SYSTEM_MESSAGE
    monkeypatch.setenv(SWITCH, "false")
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE


def test_on_adds_the_section_right_before_the_naming_rules(monkeypatch):
    text = _prompt(monkeypatch, SWITCH)
    assert text.count(prompts.DECISIVE_SECTION) == 1
    assert prompts.DECISIVE_SECTION + "\n\n" + prompts._NAMESPACE_HEADING in text
    # nothing else of the prompt changes
    assert text.replace(prompts.DECISIVE_SECTION + "\n\n", "") == prompts.SYSTEM_MESSAGE


@pytest.mark.parametrize("other", OTHERS)
def test_on_beside_another_switch_keeps_both(monkeypatch, other):
    alone = _prompt(monkeypatch, other)
    both = _prompt(monkeypatch, other, SWITCH)
    assert both.count(prompts.DECISIVE_SECTION) == 1
    swapped = alone.replace(prompts._ONSET_START_LINE, prompts._ONSET_START_LINE_COND).replace(
        prompts._DISCOVERY_TIMING_LINE, prompts._DISCOVERY_TIMING_LINE_COND)
    assert both.replace(prompts.DECISIVE_SECTION + "\n\n", "") == swapped


def test_the_start_up_lines_are_conditional_only_with_the_switch(monkeypatch):
    off = _prompt(monkeypatch, "AI_FAULT_ONSET", "AI_CAUSE_DISCOVERY")
    on = _prompt(monkeypatch, "AI_FAULT_ONSET", "AI_CAUSE_DISCOVERY", SWITCH)
    for plain, cond in ((prompts._ONSET_START_LINE, prompts._ONSET_START_LINE_COND),
                        (prompts._DISCOVERY_TIMING_LINE, prompts._DISCOVERY_TIMING_LINE_COND)):
        assert plain in off and cond not in off
        assert cond in on and plain not in on
    # an error that did not come back counts as start-up only with a result that shows the object works now
    assert "only when a result shows the object works now" in prompts._DISCOVERY_TIMING_LINE_COND
    assert prompts._ONSET_START_LINE_COND != prompts._ONSET_START_LINE and "readiness" in prompts._ONSET_START_LINE_COND


def test_the_conditional_lines_name_no_log_shape():
    for word in ("script", "generated", "template", "filler"):
        assert word not in prompts._ONSET_START_LINE_COND + prompts._DISCOVERY_TIMING_LINE_COND


def test_it_comes_after_the_start_up_rules_it_gives_way_to_nothing_for(monkeypatch):
    text = _prompt(monkeypatch, "AI_FAULT_ONSET", "AI_CAUSE_DISCOVERY", SWITCH)
    onset_head = prompts.ONSET_SECTION.split("\n")[0]
    discovery_head = prompts.DISCOVERY_SECTION.split("\n")[0]
    assert text.index(onset_head) < text.index(discovery_head) < text.index(prompts.DECISIVE_SECTION)


def test_the_section_names_no_tool_object_or_outcome():
    for word in ("k8s_", "issues", "anomaly_rank", "Deployment", "ConfigMap", "Secret", "script", "generated", "template", "filler"):
        assert word not in prompts.DECISIVE_SECTION


def test_a_cause_mode_prompt_carries_it(monkeypatch):
    text = _prompt(monkeypatch, SWITCH)
    monkeypatch.setenv(SWITCH, "true")
    assert prompts.DECISIVE_SECTION in prompts.cause_mode_message(set())
    monkeypatch.delenv(SWITCH)
    assert prompts.DECISIVE_SECTION not in prompts.cause_mode_message(set())
    assert text
