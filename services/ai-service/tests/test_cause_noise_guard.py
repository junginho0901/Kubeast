"""ai.causeNoiseGuard (AI_CAUSE_NOISE_GUARD, nothing without ai.causeMode): three rule lines after the cause mode's rules in the
chat's prompt and in an alert investigation's. Off, both are as they were to the byte. No model call, no cluster."""
import pytest

from app.services.ai import cause_mode, noise_guard
from app.services.ai import tools as catalog
from app.services.investigation import prompt as inv_prompt

QUESTION = "Why is app-a failing?"
BASE = dict(cluster="self", namespace="ns-1", language="en")


@pytest.fixture(autouse=True)
def switches(monkeypatch):
    for name in ("AI_CAUSE_MODE", "AI_CAUSE_NOISE_GUARD", "AI_LOG_READ_WHOLE", "AI_CAUSE_BRIEF_PATH"):
        monkeypatch.delenv(name, raising=False)


@pytest.mark.parametrize("guard, mode, on", [("true", "true", True), ("true", "false", False), ("false", "true", False),
                                             ("1", "yes", True), ("", "true", False)])
def test_on_only_beside_the_cause_mode_and_read_at_each_use(monkeypatch, guard, mode, on):
    monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", guard)
    monkeypatch.setenv("AI_CAUSE_MODE", mode)
    assert noise_guard.on() is on
    assert noise_guard.rules() == (noise_guard.RULES if on else "")


def test_the_chat_prompt_gets_the_lines_once_after_the_rules_and_off_is_unchanged(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    tools = catalog.module_tools()
    before = cause_mode.chat_turn(QUESTION, tools)
    monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", "true")
    after = cause_mode.chat_turn(QUESTION, tools)
    assert noise_guard.RULES not in before.prompt
    assert after.prompt.count(noise_guard.RULES) == 1
    assert after.prompt.replace(noise_guard.RULES, "") == before.prompt
    assert cause_mode.RULES + noise_guard.RULES in after.prompt


def test_the_investigation_prompt_gets_the_lines_once_and_off_is_unchanged(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = inv_prompt.system_prompt(**BASE, cause_mode=True)
    monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", "true")
    on = inv_prompt.system_prompt(**BASE, cause_mode=True)
    assert noise_guard.RULES not in off and on.count(noise_guard.RULES) == 1
    assert on.replace(noise_guard.RULES, "") == off


def test_without_the_cause_mode_no_prompt_changes(monkeypatch):
    plain = inv_prompt.system_prompt(**BASE, cause_mode=False)
    monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", "true")
    assert inv_prompt.system_prompt(**BASE, cause_mode=False) == plain
    assert cause_mode.chat_turn(QUESTION, catalog.module_tools()) is None


def test_the_lines_name_no_tool_object_or_outcome():
    text = noise_guard.RULES
    assert text.count("\n") == 3 and text.endswith("\n") and all(line.startswith("- ") for line in text.splitlines())
    for tool in catalog.module_tools():
        name = tool["function"]["name"] if "function" in tool else tool.get("name", "")
        assert name and name not in text


# ---- the calls kept for the counter check ------------------------------------------------------------------------------

import asyncio
import json
from types import SimpleNamespace

from app.services.ai.tool_turn import run_tool_turn


def _reply(content="", calls=()):
    msg = SimpleNamespace(content=content, tool_calls=list(calls))
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason="stop")], usage=None)


def _tool_call(n):
    return SimpleNamespace(id=f"c{n}", function=SimpleNamespace(name="timeline", arguments="{}"))


def _steps_with_tools(monkeypatch, guard, max_steps=6):
    """Which model calls were offered tools, when the model keeps calling one until it may not."""
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_COUNTER_CHECK", "true")
    if guard:
        monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", "true")
    offered, count = [], [0]

    async def create(**kw):
        offered.append("tools" in kw and kw.get("tool_choice") != "none")
        count[0] += 1
        return _reply("", [_tool_call(count[0])]) if offered[-1] else _reply("the answer")

    service = SimpleNamespace(provider="openai", model="m",
                              client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))))
    cause = cause_mode.Turn(offered=frozenset({"timeline"}), counter=True)

    async def run_tool(name, args, step):
        cause.called(name, args, ok=True, step=step)
        return json.dumps({"ok": 1})

    tools = [t for t in catalog.module_tools() if t["function"]["name"] == "timeline"]
    asyncio.run(run_tool_turn(service, [{"role": "user", "content": "q"}], tools, run_tool, max_steps=max_steps,
                              final_message="answer now", remaining=lambda: 60.0, cause=cause))
    return offered


def test_the_loop_withholds_the_tools_two_calls_early_only_with_the_switch(monkeypatch):
    assert _steps_with_tools(monkeypatch, False, max_steps=8) == [True] * 7 + [False]
    assert _steps_with_tools(monkeypatch, True, max_steps=8) == [True] * 3 + [False]
    assert _steps_with_tools(monkeypatch, True, max_steps=5) == [True] * 4 + [False]  # too few calls to keep any


def test_the_reserve_is_zero_without_a_counter_check_or_tools(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NOISE_GUARD", "true")
    assert noise_guard.reserve(None) == 0
    assert noise_guard.reserve(cause_mode.Turn(offered=frozenset({"timeline"}), counter=False)) == 0
    assert noise_guard.reserve(cause_mode.Turn(offered=frozenset(), counter=True)) == 0
    assert noise_guard.reserve(cause_mode.Turn(offered=frozenset({"timeline"}), counter=True)) == noise_guard.RESERVE
    asked = cause_mode.Turn(offered=frozenset({"timeline"}), counter=True, countered=True)
    assert noise_guard.reserve(asked) == 0  # the check was asked: nothing more to keep
    spent = cause_mode.Turn(offered=frozenset({"timeline"}), counter=True, notes=cause_mode.MAX_NOTES)
    assert noise_guard.reserve(spent) == 0 and not noise_guard.withheld(spent, 4, 8)


# ---- the chat's own loops (streaming.session_chat_stream), an API key and a Claude subscription ------------------------

from app.services.ai import tool_turn
from tests.test_cause_counter_check import COUNTER_NOTE, LEDGER_DRAFT
from tests.test_cause_mode_subscription import DESCRIBE, DESCRIBE_2, FINAL, ClaudeCode, api_replies, chat, kept, notes_of

DESCRIBE_3 = ("k8s_describe_resource", {"resource_type": "service", "resource_name": "ordering-api", "namespace": "ordering"})
DESCRIBE_4 = ("k8s_describe_resource", {"resource_type": "service", "resource_name": "ordering-db", "namespace": "ordering"})
GUARD = {"AI_CAUSE_COUNTER_CHECK": "true", "AI_CAUSE_NOISE_GUARD": "true"}


def _refute(monkeypatch):
    async def answer_once(service, messages, **kw):
        return '{"verdict": "refuted", "call": 1}', ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)


@pytest.mark.asyncio
async def test_chat_api_loop_keeps_a_note_and_then_the_check_its_calls_and_the_check_is_asked(monkeypatch):
    _refute(monkeypatch)
    replies = api_replies(("", [DESCRIBE]), ("", [DESCRIBE_2]), ("", [DESCRIBE_3]), (LEDGER_DRAFT, []), ("", [DESCRIBE_4]),
                          (LEDGER_DRAFT, []), (FINAL, []))
    turn = await chat(monkeypatch, provider="anthropic", replies=replies, env=GUARD, limit=8)
    assert [r.get("tool_choice") for r in turn.sent] == ["auto", "auto", "auto", "none", "auto", "none", "auto"]
    assert notes_of(turn.sent[4]["messages"]) and COUNTER_NOTE not in json.dumps(turn.sent[4]["messages"])  # the first draft: a note
    assert COUNTER_NOTE in json.dumps(turn.sent[6]["messages"])  # the second draft: the check, which refuted
    record = kept(turn)["usage"]["cause_counter"]
    assert record["asked"] is True and record["verdict"] == "refuted"


@pytest.mark.asyncio
async def test_chat_subscription_runs_stopped_at_the_kept_limits_are_drafted_noted_and_checked(monkeypatch):
    _refute(monkeypatch)
    cc = ClaudeCode([("", [DESCRIBE]), "max_turns"], [(LEDGER_DRAFT, [])], [("", [DESCRIBE_2]), "max_turns"],
                    [(LEDGER_DRAFT, [])], [(FINAL, [])])
    turn = await chat(monkeypatch, cc=cc, env=GUARD, limit=8)  # no reply for a closing call: one would fail the turn
    first, draft, noted, draft_2, last = cc.requests
    assert [r["kw"]["turn_limit"] for r in cc.requests] == [4, 1, 2, 1, 2]
    assert [bool(r["tools"]) for r in cc.requests] == [True, False, True, False, True]
    assert notes_of(noted["messages"]) and COUNTER_NOTE not in json.dumps(noted["messages"])  # the first draft: a note
    assert COUNTER_NOTE in json.dumps(last["messages"])  # the second draft: the check, which refuted
    record = kept(turn)["usage"]["cause_counter"]
    assert record["asked"] is True and record["verdict"] == "refuted"
    assert turn.sent == []  # no closing call: every draft came from a run of Claude Code


@pytest.mark.asyncio
async def test_chat_subscription_draft_runs_are_told_the_questions_language(monkeypatch):
    _refute(monkeypatch)
    cc = ClaudeCode([("", [DESCRIBE]), "max_turns"], [(LEDGER_DRAFT, [])], [("", [DESCRIBE_2]), "max_turns"],
                    [(LEDGER_DRAFT, [])], [(FINAL, [])])
    await chat(monkeypatch, cc=cc, env=GUARD, limit=8, question="ordering-api가 왜 실패하나요?")
    line = "Write the answer in Korean, the language of the question."
    for draft in (cc.requests[1], cc.requests[3]):
        assert draft["tools"] == [] and line in draft["messages"][-1]["content"]
    assert line not in cc.requests[0]["messages"][-1]["content"]


@pytest.mark.asyncio
async def test_chat_subscription_off_the_first_run_has_no_limit_and_the_closing_call_writes(monkeypatch):
    cc = ClaudeCode([("", [DESCRIBE]), "max_turns"])
    turn = await chat(monkeypatch, cc=cc, env={"AI_CAUSE_COUNTER_CHECK": "true"}, limit=5, replies=api_replies((FINAL, [])))
    assert len(cc.requests) == 1 and "turn_limit" not in cc.requests[0]["kw"]
    assert len(turn.sent) == 1
