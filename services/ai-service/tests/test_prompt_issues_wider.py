"""The wider issue check (ISSUES_WIDER, chart features.issuesWider, off by default): the chat's prompt gets one line under
the `issues` guide line, and with the switch off the prompt is the bytes it was."""
import pytest

from app.services.ai import prompts

SWITCH = "ISSUES_WIDER"


def test_off_the_prompt_is_what_it_was(monkeypatch):
    for name in (SWITCH, "AI_TIMELINE_CHANGES", "ANOMALY_RANK_ENABLED", "CALL_GRAPH_ENABLED", "AI_CAUSE_QUESTIONS",
                 "AI_CAUSE_DISCOVERY", "AI_FAULT_ONSET", "NODE_NEIGHBORS_ENABLED", "AI_CAUSE_NAMING"):
        monkeypatch.delenv(name, raising=False)
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE


@pytest.mark.parametrize("value", ["true", "1", "on", "yes"])
def test_on_the_line_follows_the_issues_guide_line(monkeypatch, value):
    monkeypatch.setenv(SWITCH, value)
    lines = prompts.system_message().split("\n")
    guide = next(i for i, line in enumerate(lines) if line.startswith("- `issues`: "))
    assert lines[guide + 1] == prompts.ISSUES_WIDER_LINE
    assert "MissingReference" in prompts.ISSUES_WIDER_LINE and "topic" in prompts.ISSUES_WIDER_LINE


def test_a_value_that_is_not_on_leaves_it_off(monkeypatch):
    monkeypatch.setenv(SWITCH, "false")
    assert prompts.ISSUES_WIDER_LINE not in prompts.system_message()
