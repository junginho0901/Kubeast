"""ai.causeNoteTargetOnly's note_dropped, ai.causeNoteTurns, ai.causeTimeMatch, ai.windowValuesGaugeAverage, ai.causeDefectNamed and
ai.alertWhyOrder: off, nothing changes; on, each does what its module says. Questions and names here are written for this test."""
from types import SimpleNamespace

import pytest

from app.services.ai import cause_ledger, cause_mode
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_MODE", "AI_CAUSE_ONE_NOTE", "AI_CAUSE_LEAN_NOTE", "AI_CAUSE_NOTE_TARGET_ONLY", "AI_CAUSE_NOTE_TURNS",
            "AI_CAUSE_TIME_MATCH", "AI_WINDOW_VALUES", "AI_WINDOW_VALUES_SCOPED", "AI_WINDOW_VALUES_GAUGE_AVERAGE",
            "AI_CAUSE_DEFECT_NAMED", "AI_ALERT_WHY_ORDER")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


# ---- ai.causeNoteTargetOnly: note_dropped --------------------------------------------------------------------------

CAUSE = {"id": "h1", "state": "cause", "resource": "Deployment/shop/api", "statement": "x", "closed": True, "for": [], "against": []}
OTHER = {**CAUSE, "id": "h2", "state": "symptom", "resource": "ConfigMap/shop/api-config"}


def block(*problems, status="ok", main="h1", closed=True):
    return cause_ledger.Read(status=status, main=main, hypotheses=[{**CAUSE, "closed": closed}, OTHER], problems=list(problems))


def noted(monkeypatch, got, checks=(), *, target=True):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    if target:
        monkeypatch.setenv("AI_CAUSE_NOTE_TARGET_ONLY", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    monkeypatch.setattr(turn, "_read_ledger", lambda answer: got)
    found = [SimpleNamespace(check=c, line=f"- {c} line") for c in checks]
    monkeypatch.setattr(turn, "check", lambda answer, g=None: found)
    return turn, turn.note_before_answer(steps_left=10, draft="draft")


def test_a_note_that_stands_records_the_kinds_left_out_as_dropped_not_skipped(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["victim", "logs_not_read", "previous_not_read"])
    assert text and "- victim line" in text
    rec = turn.record_checks()
    assert rec["note_dropped"] == ["logs_not_read", "previous_not_read"]
    assert "note_skipped" not in rec


def test_no_note_records_the_kinds_left_out_as_skipped_and_no_dropped_key(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["logs_not_read"])
    assert text is None
    rec = turn.record_checks()
    assert rec["note_skipped"] == ["logs_not_read"] and "note_dropped" not in rec


def test_a_note_with_nothing_left_out_has_neither_key(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["victim"])
    assert text
    rec = turn.record_checks()
    assert "note_skipped" not in rec and "note_dropped" not in rec


def test_off_the_record_has_neither_key(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["victim", "logs_not_read"], target=False)
    assert text and "logs_not_read line" in text
    rec = turn.record_checks()
    assert "note_skipped" not in rec and "note_dropped" not in rec


# ---- ai.causeNoteTurns ---------------------------------------------------------------------------------------------

import asyncio  # noqa: E402
import json  # noqa: E402

from app.services import claude_code  # noqa: E402
from tests import claude_code_fake as fake  # noqa: E402
from tests.test_claude_code import slots_db  # noqa: E402,F401 - the install's slots the chat lane takes
from tests.test_cause_mode_investigation_subscription import (  # noqa: E402
    GET_PODS, LOGS, REPORT_1, REPORT_3, InvestigatorClaudeCode, investigation)
from tests.test_cause_mode_subscription import DESCRIBE, DRAFT, FINAL, ClaudeCode, chat, kept, notes_of  # noqa: E402

TURNS = {"AI_CAUSE_NOTE_TURNS": "true"}


def describe(n):
    return ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": f"ordering-{n}", "namespace": "ordering"})


class Counted(ClaudeCode):
    """ClaudeCode's runs, each ended with the two counts the real turn fills: the responses its tool calls were counted by
    (`turns`, each call of a response that Claude Code answered apart) and Claude Code's own (`cc_turns`)."""

    def __init__(self, *runs, counted):
        super().__init__(*runs)
        self.counted = list(counted)

    async def turn(self, **kw):
        pair = self.counted.pop(0)
        async for event in super().turn(**kw):
            yield event
        kw["out"].turns, kw["out"].cc_turns = pair


class CountedInvestigator(InvestigatorClaudeCode):
    def __init__(self, *runs, counted, closing=REPORT_3):
        super().__init__(*runs, closing=closing)
        self.counted = list(counted)

    async def turn(self, **kw):
        pair = self.counted.pop(0)
        async for event in ClaudeCode.turn(self, **kw):
            yield event
        kw["out"].turns, kw["out"].cc_turns = pair


@pytest.mark.asyncio
async def test_the_result_message_counts_what_claude_code_counts_and_a_cut_run_one_less(monkeypatch, slots_db):  # noqa: F811
    """The stand-in SDK sends each tool call as its own message and answers it before the next one of its response (the
    repository's stand-in, claude_code_fake, answers them after all of them, and counts the response once): `turns` then
    counts each call, Claude Code's num_turns the responses."""
    async def query(*, prompt, options):
        server = options.mcp_servers[claude_code.TOOL_SERVER]
        for n in range(3):
            name = "k8s_get_resources"
            yield fake.AssistantMessage(content=[fake.ToolUseBlock(name, {"resource_type": "pods"}, f"toolu_{n}")], message_id="m1")
            answer = await server["tools"][name].handler({"resource_type": "pods"})
            yield fake.UserMessage(content=[fake.ToolResultBlock(f"toolu_{n}", answer.get("content"))], tool_use_result=answer)
        yield fake.AssistantMessage(content=[fake.TextBlock("done")], message_id="m2")
        yield fake.Result(num_turns=2, result="done")

    async def run(subtype, num_turns):
        sdk = fake.install(monkeypatch, [])

        async def cut(*, prompt, options):
            async for message in query(prompt=prompt, options=options):
                yield (fake.Result(subtype, is_error=subtype != "success", num_turns=num_turns)
                       if isinstance(message, fake.ResultMessage) else message)
        sdk.query = cut
        out = claude_code.TurnResult()

        async def run_tool(name, args, turn, call_id):
            return [], "[]"

        tools = [{"type": "function", "function": {"name": "k8s_get_resources", "description": "d", "parameters": {}}}]
        async for _ in claude_code.ClaudeCodeChat("claude-haiku-5-5", "t").turn(
                messages=[{"role": "user", "content": "q"}], tools=tools, run_tool=run_tool, out=out):
            pass
        return out

    done = await run("success", 2)
    assert (done.turns, done.cc_turns) == (4, 2)  # a call answered before the next of its response is a turn of its own
    cut_run = await run("error_max_turns", 4)
    assert cut_run.cc_turns == 3
    no_count = await run("success", None)
    assert no_count.cc_turns == len(no_count.calls)


def usage_lines(turn):
    return [(e["usage_phase"], e.get("usage")) for e in turn.events if isinstance(e, dict) and "usage_phase" in e]


@pytest.mark.asyncio
@pytest.mark.parametrize("on", [False, True])
async def test_a_response_of_three_calls_takes_one_turn_of_the_notes_budget_when_on(monkeypatch, on):
    calls = [describe(1), describe(2), describe(3)]
    cc = Counted([("", calls), (DRAFT, [])], [("", [describe(4)]), (FINAL, [])], [(FINAL, [])], counted=[(4, 2), (2, 2), (1, 1)])
    turn = await chat(monkeypatch, cc=cc, limit=5, env=TURNS if on else None)
    if on:
        assert len(cc.requests) == 2 and kept(turn)["usage"]["cause_checks"]["notes"] == 1
        assert cc.requests[1]["kw"] == {"turn_limit": 3}  # 5 less the two turns Claude Code counted
        assert len(notes_of(cc.requests[1]["messages"])) == 1
    else:
        assert len(cc.requests) == 1 and kept(turn)["usage"]["cause_checks"]["notes"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("on", [False, True])
async def test_nineteen_calls_in_six_responses_leave_the_note_in_place_when_on(monkeypatch, on):
    calls = [describe(n) for n in range(19)]
    first = [("", calls[0:4]), ("", calls[4:8]), ("", calls[8:12]), ("", calls[12:16]), ("", calls[16:19]), (DRAFT, [])]
    cc = Counted(first, [("", [describe(20)]), (FINAL, [])], [(FINAL, [])], counted=[(20, 6), (2, 2), (1, 1)])
    turn = await chat(monkeypatch, cc=cc, limit=20, env=TURNS if on else None)
    assert len(cc.requests) == (2 if on else 1)
    assert kept(turn)["usage"]["cause_checks"]["notes"] == (1 if on else 0)
    if on:
        assert cc.requests[1]["kw"] == {"turn_limit": 14}


@pytest.mark.asyncio
async def test_the_usage_lines_are_the_same_on_and_off(monkeypatch):
    def runs():
        return Counted([("", [DESCRIBE, describe(2)]), (DRAFT, [])], [("", [describe(4)]), (FINAL, [])], [(FINAL, [])],
                       counted=[(3, 2), (2, 2), (1, 1)])

    off = await chat(monkeypatch, cc=runs(), limit=20)
    on = await chat(monkeypatch, cc=runs(), limit=20, env=TURNS)
    assert usage_lines(on) == usage_lines(off)
    names = [name for name, _usage in usage_lines(on) if name.startswith("claude_code_call_")]
    assert names == ["claude_code_call_1", "claude_code_call_4"]  # numbered by the responses seen, which this switch leaves alone


def inv_runs(first):
    return [first, [("", [LOGS]), (REPORT_1, [])], [(REPORT_3, [])]]


@pytest.mark.asyncio
@pytest.mark.parametrize("on", [False, True])
async def test_an_investigation_counts_the_notes_budget_the_same_way(monkeypatch, on):
    monkeypatch.setattr(cause_mode, "on", lambda: True)  # investigation() clears the switches; the run's config has the mode on
    if on:
        monkeypatch.setenv("AI_CAUSE_NOTE_TURNS", "true")
    cc = CountedInvestigator(*inv_runs([("", [GET_PODS, LOGS, ("k8s_get_pod_logs", {"namespace": "apps", "pod_name": "pod-9"})]),
                                        (REPORT_1, [])]), counted=[(4, 2), (2, 2), (1, 1)])
    await investigation(monkeypatch, cc=cc, max_steps=4)
    assert len(cc.requests) == (2 if on else 1)
    if on:
        assert cc.requests[1]["kw"] == {"turn_limit": 1, "lane": "investigation"}  # 3 less the two turns Claude Code counted


@pytest.mark.asyncio
@pytest.mark.parametrize("on", [False, True])
async def test_an_investigation_of_nineteen_calls_in_six_responses_keeps_its_note_when_on(monkeypatch, on):
    monkeypatch.setattr(cause_mode, "on", lambda: True)
    if on:
        monkeypatch.setenv("AI_CAUSE_NOTE_TURNS", "true")
    calls = [("k8s_get_pod_logs", {"namespace": "apps", "pod_name": f"pod-{n}"}) for n in range(19)]
    first = [("", calls[0:4]), ("", calls[4:8]), ("", calls[8:12]), ("", calls[12:16]), ("", calls[16:19]), (REPORT_1, [])]
    cc = CountedInvestigator(*inv_runs(first), counted=[(20, 6), (2, 2), (1, 1)])
    await investigation(monkeypatch, cc=cc, max_steps=20)
    assert len(cc.requests) == (2 if on else 1)
    if on:
        assert cc.requests[1]["kw"] == {"turn_limit": 13, "lane": "investigation"}


# ---- END ----
