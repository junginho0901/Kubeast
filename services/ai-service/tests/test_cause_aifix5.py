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


# ---- ai.causeTimeMatch ---------------------------------------------------------------------------------------------

from app.services.ai import cause_verify  # noqa: E402
from tests.test_cause_verify import answer as said_answer, block as rca_block, calls, fired, line  # noqa: E402

TIME_MATCH = "AI_CAUSE_TIME_MATCH"


def mode_prompt(monkeypatch, *, time_match=None):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    if time_match is not None:
        monkeypatch.setenv(TIME_MATCH, time_match)
    turn = cause_mode.chat_turn("Why is the api slow?", ALL_TOOLS)
    assert turn is not None
    return turn.prompt


def test_off_the_rules_hold_both_places_as_they_were_and_on_only_those_two_change(monkeypatch):
    off = mode_prompt(monkeypatch)
    assert cause_mode.RULES in off and cause_mode.TIME_MATCH_LINE not in off and cause_mode.TIME_MATCH_RULE_OUT not in off
    assert mode_prompt(monkeypatch, time_match="false") == off
    on = mode_prompt(monkeypatch, time_match="true")
    assert on == off.replace(cause_mode.PREFER_LINE, cause_mode.TIME_MATCH_PREFER_LINE + cause_mode.TIME_MATCH_LINE, 1).replace(
        cause_mode.RULE_OUT_RULE, cause_mode.RULE_OUT_RULE.rstrip("\n") + cause_mode.TIME_MATCH_RULE_OUT, 1)
    assert on.count("\n") == off.count("\n") + 1 and on != off


def test_without_the_mode_the_switch_does_nothing(monkeypatch):
    monkeypatch.setenv(TIME_MATCH, "true")
    assert not cause_mode.time_match_on()
    assert cause_mode.tuned_rules("any text") == "any text"


def test_the_new_rules_hold_no_object_no_number_and_no_fixed_time():
    import re

    for words in (cause_mode.TIME_MATCH_PREFER_LINE, cause_mode.TIME_MATCH_LINE, cause_mode.TIME_MATCH_RULE_OUT):
        assert not re.search(r"\d", words)


def test_an_investigation_prompt_carries_the_rules_too(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.tuned_rules(cause_mode.INVESTIGATION_RULES)
    assert off == cause_mode.INVESTIGATION_RULES
    monkeypatch.setenv(TIME_MATCH, "true")
    assert cause_mode.TIME_MATCH_LINE in cause_mode.tuned_rules(cause_mode.INVESTIGATION_RULES)


HEAD = ("# Pod log of ns-1/app-1-7d9f-x container app (the run now): read whole, 50 lines (3 KiB), 2026-11-30T08:00:00Z to "
        "2026-11-30T09:00:00Z. Read at 2026-11-30T09:00:00Z; times are UTC on 2026-11-30.\n# Container app started 2026-11-30T07:59:58Z.\n")
LOGS = ("k8s_get_pod_logs", {"pod_name": "app-1-7d9f-x", "namespace": "ns-1"})
CAUSE_ANSWER = said_answer("## Root cause\nDeployment app-1 failed.", rca_block("Deployment/ns-1/app-1", (1,)))


def ended_log(last):
    return HEAD + f"E ×4 L10→L20 08:50:00→{last} +3000s ended: ERROR upstream: i/o timeout\n"


@pytest.fixture
def mode_on(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(TIME_MATCH, "true")


def test_a_failing_that_ended_with_a_new_revision_and_ready_pods_is_noted(mode_on):
    issues = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                          "timing": {"first": "2026-11-30T11:00:00Z", "last": "2026-11-30T11:20:00Z", "still": "no"}}]}
    changes = {"view": "changes", "changes": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "what": "rollout",
                                              "to": 4, "when": "2026-11-30T11:30:00Z"}]}
    pods = {"items": [{"name": "app-1-7d9f-x", "namespace": "ns-1", "status": "Running", "ready": "1/1"}]}
    specs = [("issues", {"namespace": "ns-1"}, issues), ("timeline", {"view": "changes", "namespace": "ns-1"}, changes),
             ("k8s_get_resources", {"resource_type": "pods", "namespace": "ns-1"}, pods)]
    cs = calls(*specs)
    assert "cause_ended" in fired(CAUSE_ANSWER, cs)
    text = line(CAUSE_ANSWER, cs, "cause_ended")
    assert text == ("- Ended: what issues (call 1) shows failing of Deployment/ns-1/app-1 stopped at 2026-11-30T11:20:00Z, and no "
                    "call shows it going on. If the symptom asked about goes on after 2026-11-30T11:20:00Z, name what still fails "
                    "after it; if it stopped too, say the problem has ended.")
    not_ready = {"items": [{"name": "app-1-7d9f-x", "namespace": "ns-1", "status": "Running", "ready": "0/1"}]}
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls(specs[0], specs[1], ("k8s_get_resources", {}, not_ready)))
    older = {"view": "changes", "changes": [{**changes["changes"][0], "when": "2026-11-30T10:30:00Z"}]}
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls(specs[0], ("timeline", {"view": "changes"}, older), specs[2]))
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls(specs[0], specs[2]))


@pytest.mark.parametrize("last, found", [("08:54:00", True), ("08:56:00", False), ("08:55:00", False)])
def test_a_last_failing_more_than_five_minutes_before_the_latest_read_is_noted(mode_on, last, found):
    cs = calls((*LOGS, ended_log(last)))
    assert ("cause_ended" in fired(CAUSE_ANSWER, cs)) is found


def test_a_failing_that_goes_on_is_never_noted(mode_on):
    going = ended_log("08:54:00") + "E ×720 L42001 08:10:00→08:59:30 +4202s still: ERROR upstream: i/o timeout\n"
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls((*LOGS, going)))
    row = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                       "timing": {"first": "2026-11-30T08:00:00Z", "last": "2026-11-30T08:10:00Z", "still": "yes"}}],
           "generated_at": "2026-11-30T09:00:00Z"}
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls(("issues", {"namespace": "ns-1"}, row)))
    quiet = {**row, "issues": [{**row["issues"][0], "timing": {**row["issues"][0]["timing"], "still": "no"}}]}
    assert "cause_ended" in fired(CAUSE_ANSWER, calls(("issues", {"namespace": "ns-1"}, quiet)))  # generated_at is a read time


def test_a_failing_that_does_not_say_whether_it_goes_on_is_not_taken_for_ended(mode_on):
    row = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                       "timing": {"first": "2026-11-30T08:00:00Z", "last": "2026-11-30T08:10:00Z", "still": "unknown"}}],
           "generated_at": "2026-11-30T09:00:00Z"}
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls(("issues", {"namespace": "ns-1"}, row)))


def test_off_it_never_runs_and_start_up_only_is_as_it_was(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    cs = calls((*LOGS, ended_log("08:54:00")))
    assert "cause_ended" not in fired(CAUSE_ANSWER, cs)
    monkeypatch.setenv(TIME_MATCH, "true")
    assert "cause_ended" in fired(CAUSE_ANSWER, cs)


def test_a_start_up_error_that_ended_still_makes_start_up_only_with_the_check_on(mode_on):
    from tests.test_cause_verify import LOG_ONCE

    cs = calls((*LOGS, LOG_ONCE))
    found = fired(CAUSE_ANSWER, cs)
    assert "start_up_only" in found and "cause_ended" not in found  # one line for one failing


EVENT_NOW = {"type": "Warning", "reason": "Unhealthy", "message": "Readiness probe failed", "count": 40,
             "first_timestamp": "2026-11-30T08:40:00Z", "last_timestamp": "2026-11-30T08:59:30Z"}


def events_tool(last, first="2026-11-30T08:40:00Z"):
    ev = {**EVENT_NOW, "first_timestamp": first, "last_timestamp": last, "object": {"kind": "Pod", "name": "app-1-7d9f-x"}}
    return ("k8s_get_events", {"namespace": "ns-1"}, {"events": [ev]})


def events_timeline(last, first="2026-11-30T08:40:00Z"):
    ev = {"type": "Warning", "reason": "Unhealthy", "count": 40, "first_seen": first, "last_seen": last,
          "involved_object": {"kind": "Pod", "name": "app-1-7d9f-x", "namespace": "ns-1"}}
    return ("timeline", {"namespace": "ns-1"}, {"events": [ev]})


@pytest.mark.parametrize("make", [events_tool, events_timeline])
def test_a_warning_event_that_goes_on_keeps_an_ended_log_error_from_being_noted(mode_on, make):
    log = (*LOGS, ended_log("08:50:30"))
    assert "cause_ended" in fired(CAUSE_ANSWER, calls(log))  # the log alone: its error stopped ten minutes before the read
    assert "cause_ended" not in fired(CAUSE_ANSWER, calls(log, make("2026-11-30T08:59:30Z")))
    assert "cause_ended" in fired(CAUSE_ANSWER, calls(log, make("2026-11-30T08:45:00Z")))  # older than the log's last sign too


def test_an_error_that_comes_every_so_often_has_not_ended_before_twice_its_gap(mode_on):
    def log(first, last):
        return HEAD + f"E ×6 L10→L590 {first}→{last} +300s ended: ERROR upstream: i/o timeout\n"

    assert "cause_ended" not in fired(CAUSE_ANSWER, calls((*LOGS, log("08:03:00", "08:53:00"))))  # every ten minutes
    assert "cause_ended" in fired(CAUSE_ANSWER, calls((*LOGS, log("08:03:00", "08:13:00"))))  # every two minutes


def test_a_cited_metric_that_may_show_it_now_keeps_the_note_back(mode_on):
    cs = calls((*LOGS, ended_log("08:50:30")), ("prometheus_query", {"query": "up"}, {"result": []}))
    text = said_answer("## Root cause\nDeployment app-1 failed.", rca_block("Deployment/ns-1/app-1", (1, 2)))
    assert "cause_ended" not in fired(text, cs)
    assert "cause_ended" in fired(CAUSE_ANSWER, cs)  # not cited as evidence: the same calls, the note stands


def test_a_cited_read_of_a_rollback_or_a_diff_does_not_keep_the_note_back(mode_on):
    for tool in ("helm_read", "k8s_diff", "gitops_status", "k8s_find_resource"):
        cs = calls((*LOGS, ended_log("08:50:30")), (tool, {"release": "app-1"}, {"revisions": []}))
        text = said_answer("## Root cause\nDeployment app-1 failed.", rca_block("Deployment/ns-1/app-1", (1, 2)))
        assert "cause_ended" in fired(text, cs), tool
    for tool in sorted(cause_verify.NOW_TOOLS):  # each of these cited keeps it back
        cs = calls((*LOGS, ended_log("08:50:30")), (tool, {}, {"result": []}))
        text = said_answer("## Root cause\nDeployment app-1 failed.", rca_block("Deployment/ns-1/app-1", (1, 2)))
        assert "cause_ended" not in fired(text, cs), tool


def test_a_failing_that_goes_on_after_the_new_revision_is_not_taken_for_ended_by_it(mode_on):
    issues = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                          "timing": {"first": "2026-11-30T11:00:00Z", "last": "2026-11-30T11:59:00Z", "still": "no"}}],
              "generated_at": "2026-11-30T11:59:30Z"}
    changes = {"view": "changes", "changes": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "what": "rollout",
                                              "to": 4, "when": "2026-11-30T11:30:00Z"}]}
    pods = {"items": [{"name": "app-1-7d9f-x", "namespace": "ns-1", "status": "Running", "ready": "1/1"}]}
    cs = calls(("issues", {"namespace": "ns-1"}, issues), ("timeline", {"view": "changes"}, changes), ("k8s_get_resources", {}, pods))
    assert "cause_ended" not in fired(CAUSE_ANSWER, cs)  # the failing lasted 29 minutes past the revision, and the read is 30 s after it


def test_with_the_switch_on_the_note_is_given_for_it(monkeypatch, mode_on):
    assert "cause_ended" in cause_mode.TARGET_CHECKS and "cause_ended" in cause_verify.CHECKS
    cs = calls((*LOGS, ended_log("08:54:00")))
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_NOTE_TARGET_ONLY", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    monkeypatch.setattr(turn, "_read_ledger", lambda answer: None)
    turn.calls = cs
    text = turn.note_before_answer(steps_left=10, draft=CAUSE_ANSWER)
    assert text and "- Ended:" in text


# ---- ai.windowValuesGaugeAverage -----------------------------------------------------------------------------------

import hashlib  # noqa: E402
import re  # noqa: E402

from app.services.ai import prompts, window_values  # noqa: E402

WINDOW, SCOPED, AVERAGE = "AI_WINDOW_VALUES", "AI_WINDOW_VALUES_SCOPED", "AI_WINDOW_VALUES_GAUGE_AVERAGE"
SCOPED_TREND_SHA = "4db77e0bcfd154f1d30d15b9b0cca9cd8f24066d2418a83e045e7a211a843274"  # SCOPED_TREND_WORDS at 081601367


def prompt_with(monkeypatch, **env):
    for name in (WINDOW, SCOPED, AVERAGE, "AI_ALERT_WHY_ORDER"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return prompts.system_message()


def test_the_scoped_words_are_the_bytes_they_were(monkeypatch):
    assert hashlib.sha256(window_values.SCOPED_TREND_WORDS.encode()).hexdigest() == SCOPED_TREND_SHA
    scoped = prompt_with(monkeypatch, **{WINDOW: "true", SCOPED: "true"})
    assert scoped == prompt_with(monkeypatch, **{WINDOW: "true", SCOPED: "true", AVERAGE: "false"})
    assert window_values.SCOPED_TREND_WORDS in scoped and window_values.GAUGE_AVERAGE_TREND_WORDS not in scoped


def test_all_three_on_change_the_trend_line_only(monkeypatch):
    scoped = prompt_with(monkeypatch, **{WINDOW: "true", SCOPED: "true"}).split("\n")
    on = prompt_with(monkeypatch, **{WINDOW: "true", SCOPED: "true", AVERAGE: "true"}).split("\n")
    assert len(scoped) == len(on)
    changed = [(a, b) for a, b in zip(scoped, on) if a != b]
    assert len(changed) == 1
    old, new = changed[0]
    assert new == old.replace(window_values.SCOPED_TREND_WORDS, window_values.GAUGE_AVERAGE_TREND_WORDS)
    assert "avg_over_time(<지표>{<대상>}[<구간>])" in new and "avg_over_time(<식>[<구간>:<간격>])" in new
    assert "rate(<카운터>{<대상>}[<구간>])" in new and "최고점을 묻지 않은 순위에서는" in new
    assert new.index("최고점을 묻지 않은 순위에서는") < new.index("평균 순위가 답이고")


@pytest.mark.parametrize("env", [{AVERAGE: "true"}, {WINDOW: "true", AVERAGE: "true"}, {SCOPED: "true", AVERAGE: "true"}])
def test_without_scoped_and_window_values_the_switch_changes_nothing(monkeypatch, env):
    assert prompt_with(monkeypatch, **env) == prompt_with(monkeypatch, **{k: v for k, v in env.items() if k != AVERAGE})


def test_the_new_words_hold_no_number_no_fixed_window_and_no_metric_or_service_name():
    words = window_values.GAUGE_AVERAGE_TREND_WORDS
    assert not re.search(r"\d", words)
    assert not re.search(r"\b(minute|hour|second)s?\b", words)
    for name in ("http_", "request_duration", "cart", "checkout", "frontend", "kube_", "container_", "_total", "memory_usage"):
        assert name not in words
    assert "최고점·순간·언제 치솟았는지를 물을 때만" in words and "지금 값이 답이고" in words and "get_pod_metrics" in words


def test_the_tool_descriptions_do_not_change(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    monkeypatch.setenv(SCOPED, "true")
    before = window_values.offer_window_values(ALL_TOOLS)
    monkeypatch.setenv(AVERAGE, "true")
    assert window_values.offer_window_values(ALL_TOOLS) == before


def test_the_cause_question_mode_prompt_carries_the_words(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    for name, value in ((WINDOW, "true"), (SCOPED, "true"), (AVERAGE, "true")):
        monkeypatch.setenv(name, value)
    turn = cause_mode.chat_turn("Why is the api slow?", ALL_TOOLS)
    assert window_values.GAUGE_AVERAGE_TREND_WORDS in turn.prompt and window_values.SCOPED_TREND_WORDS not in turn.prompt


# ---- ai.causeDefectNamed -------------------------------------------------------------------------------------------

DEFECT = "AI_CAUSE_DEFECT_NAMED"


def test_off_the_rules_are_the_bytes_they_were_and_on_one_line_is_added(monkeypatch):
    off = mode_prompt(monkeypatch)
    assert cause_mode.NAME_LINE in off and cause_mode.DEFECT_LINE not in off
    assert mode_prompt(monkeypatch) == mode_prompt(monkeypatch)
    monkeypatch.setenv(DEFECT, "false")
    assert mode_prompt(monkeypatch) == off
    monkeypatch.setenv(DEFECT, "true")
    on = mode_prompt(monkeypatch)
    assert on == off.replace(cause_mode.NAME_LINE, cause_mode.NAME_LINE + cause_mode.DEFECT_LINE, 1)
    assert on.count("\n") == off.count("\n") + 1


def test_the_line_sits_right_after_the_one_on_naming_a_cause_and_is_with_both_switches_one_more(monkeypatch):
    monkeypatch.setenv(DEFECT, "true")
    monkeypatch.setenv(TIME_MATCH, "true")
    both = mode_prompt(monkeypatch)
    assert cause_mode.NAME_LINE + cause_mode.DEFECT_LINE in both
    assert cause_mode.TIME_MATCH_PREFER_LINE + cause_mode.TIME_MATCH_LINE in both


def test_defect_named_without_the_mode_does_nothing(monkeypatch):
    monkeypatch.setenv(DEFECT, "true")
    assert not cause_mode.defect_named_on()
    assert cause_mode.tuned_rules(cause_mode.RULES) == cause_mode.RULES


def test_the_line_holds_no_mechanism_tag_and_no_scene():
    words = cause_mode.DEFECT_LINE
    assert not re.search(r"\d", words)
    for name in ("mechanism", "kind:", "crash", "cart", "checkout", "frontend", "web", "shop", "api"):
        assert name not in words


def test_an_investigation_prompt_carries_the_line(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_mode.tuned_rules(cause_mode.INVESTIGATION_RULES) == cause_mode.INVESTIGATION_RULES
    monkeypatch.setenv(DEFECT, "true")
    assert cause_mode.DEFECT_LINE in cause_mode.tuned_rules(cause_mode.INVESTIGATION_RULES)


# ---- ai.alertWhyOrder ----------------------------------------------------------------------------------------------

WHY = "AI_ALERT_WHY_ORDER"


def test_off_the_prompt_is_the_bytes_it_was_and_on_one_line_comes_after_the_prometheus_line(monkeypatch):
    off = prompt_with(monkeypatch)
    assert off == prompts.SYSTEM_MESSAGE and prompts.ALERT_WHY_ORDER_LINE not in off
    assert prompt_with(monkeypatch, **{WHY: "false"}) == off
    on = prompt_with(monkeypatch, **{WHY: "true"})
    assert on == off.replace(prompts._PROMETHEUS_LINE, prompts._PROMETHEUS_LINE + "\n" + prompts.ALERT_WHY_ORDER_LINE, 1)
    assert on.count("\n") == off.count("\n") + 1


def test_the_two_texts_of_windowvalues_and_this_one_each_keep_their_place(monkeypatch):
    both = prompt_with(monkeypatch, **{WINDOW: "true", WHY: "true"})
    window = prompt_with(monkeypatch, **{WINDOW: "true"})
    line = prompts._PROMETHEUS_LINE
    assert line + window_values.HISTOGRAM_WORDS + "\n" + prompts.ALERT_WHY_ORDER_LINE + "\n" in both
    assert both == window.replace(line + window_values.HISTOGRAM_WORDS,
                                  line + window_values.HISTOGRAM_WORDS + "\n" + prompts.ALERT_WHY_ORDER_LINE, 1)
    assert window_values.HISTOGRAM_WORDS not in prompts.ALERT_WHY_ORDER_LINE


def test_the_line_gives_the_order_and_the_cause_is_the_rule_not_the_configmap():
    words = prompts.ALERT_WHY_ORDER_LINE
    assert words.index("prometheus_rules") < words.index("silences=true") < words.index("inhibit_rules")
    assert "route" in words and "receivers" in words and "ConfigMap" in words and "Secret" in words
    assert "설정을 읽지 않고" in words and "ConfigMap 이름만으로 끝내지 마세요" in words and "ConfigMap이 아닙니다" not in words


def test_the_cause_question_mode_prompt_carries_it_and_it_needs_no_mode(monkeypatch):
    monkeypatch.setenv(WHY, "true")
    assert prompts.ALERT_WHY_ORDER_LINE in prompts.system_message()  # no AI_CAUSE_MODE
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    assert turn is not None and prompts.ALERT_WHY_ORDER_LINE in turn.prompt


# ---- END ----
