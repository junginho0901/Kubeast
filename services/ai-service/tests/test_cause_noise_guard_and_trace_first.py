"""ai.causeNoiseGuard and ai.causeTraceFirst both on: the chat's cause prompt holds each of their texts once, the trace
rule right after the mode's rules and the noise lines after it, off for either leaving the other's text as it was.
No model call, no cluster."""
import pytest

from app.services.ai import cause_mode, noise_guard, trace_first
from tests.test_cause_mode import ALL_TOOLS

QUESTION = "Why is ordering-api failing?"


@pytest.fixture(autouse=True)
def switches(monkeypatch):
    for name in ("AI_CAUSE_MODE", "AI_CAUSE_TRACE_FIRST", "AI_CAUSE_NOISE_GUARD"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")


def test_both_on_each_text_once_trace_rule_first_and_each_alone_is_as_before(monkeypatch):
    base = cause_mode.chat_turn(QUESTION, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    trace_only = cause_mode.chat_turn(QUESTION, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", "true")
    both = cause_mode.chat_turn(QUESTION, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "false")
    noise_only = cause_mode.chat_turn(QUESTION, ALL_TOOLS).prompt
    assert both.count(trace_first.RULE) == 1 and both.count(noise_guard.RULES) == 1
    assert cause_mode.RULES + trace_first.RULE + noise_guard.RULES in both
    assert both.replace(noise_guard.RULES, "") == trace_only
    assert noise_only.replace(noise_guard.RULES, "") == base
    assert noise_guard.RULES not in trace_only and trace_first.RULE not in noise_only
    assert trace_first.RULE not in base and noise_guard.RULES not in base
