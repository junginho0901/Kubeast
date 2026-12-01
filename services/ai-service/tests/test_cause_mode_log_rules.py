"""ai.causeMode's lines on how logs are read and weighed (cause_mode.LOG_RULES): in the chat's prompt for a cause question
and in an investigation's in the mode, and nowhere with the mode off or for another question."""
import pytest

from app.services.ai import cause_mode, prompts
from app.services.investigation import prompt as inv_prompt


def test_the_log_rules_follow_the_rules_of_the_mode():
    assert all(line in cause_mode.RULES for line in cause_mode.LOG_RULES)
    assert cause_mode.RULES.endswith("".join(cause_mode.LOG_RULES))
    assert all(line.startswith("- ") and line.endswith("\n") for line in cause_mode.LOG_RULES)


def test_the_chat_and_the_investigation_in_the_mode_read_them(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    chat = prompts.cause_mode_message({"k8s_get_pod_logs", "issues"})
    report = inv_prompt.system_prompt(cluster="c", namespace="ns", language="en", cause_mode=True)
    for line in cause_mode.LOG_RULES:
        assert chat.count(line) == 1 and report.count(line) == 1


@pytest.mark.parametrize("value", ["false", ""])
def test_off_no_prompt_holds_them(monkeypatch, value):
    monkeypatch.setenv("AI_CAUSE_MODE", value)
    plain = prompts.system_message()
    report = inv_prompt.system_prompt(cluster="c", namespace="ns", language="en")
    for line in cause_mode.LOG_RULES:
        assert line not in plain and line not in report
