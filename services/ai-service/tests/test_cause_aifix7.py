"""The seventh bundle's switches (ai.endedAcrossTools, ai.causeNoNote): off, the tool list and the first request are the bytes they
were. Names here are written for this test."""
import json

import pytest

from app.services.ai import cause_mode
from app.services.ai import tools as catalog
from tests import test_cause_mode as api_loop
from tests import test_cause_mode_subscription as sub

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_DISCOVERY", "AI_ISSUES_ENDED_BY_OBJECT", "AI_ENDED_ACROSS_TOOLS", "AI_CAUSE_NO_NOTE", "AI_CAUSE_NOTE_TURNS", "AI_CAUSE_MODE")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def description(tools, name):
    return next(t["function"]["description"] for t in tools if t["function"]["name"] == name)


def changed(tools):
    return [t["function"]["name"] for a, t in zip(ALL_TOOLS, tools) if a != t]


# ---- ai.endedAcrossTools ---------------------------------------------------------------------------------------------


def test_ended_across_words_are_on_anomaly_rank_and_timeline_only_with_all_three_switches(monkeypatch):
    offer = catalog.offer_ended_and_silence_scope
    monkeypatch.setenv("AI_ENDED_ACROSS_TOOLS", "true")
    assert json.dumps(offer(ALL_TOOLS), sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_ISSUES_ENDED_BY_OBJECT", "true")
    assert json.dumps(offer(ALL_TOOLS), sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_CAUSE_DISCOVERY", "true")
    on = offer(ALL_TOOLS)
    assert sorted(changed(on)) == ["anomaly_rank", "issues", "timeline"]
    for name in ("anomaly_rank", "timeline"):
        assert description(on, name) == description(ALL_TOOLS, name) + catalog.ENDED_ACROSS_WORDS
    assert catalog.ENDED_ACROSS_WORDS.strip() == "ended_because on a row or finding means its object is gone, replaced or scaled to zero; what it shows is an earlier event."
    monkeypatch.delenv("AI_ENDED_ACROSS_TOOLS")
    assert changed(offer(ALL_TOOLS)) == ["issues"]


# ---- ai.causeNoNote ----------------------------------------------------------------------------------------------------

NO_NOTE, TURNS = "AI_CAUSE_NO_NOTE", "AI_CAUSE_NOTE_TURNS"
ASK = "Why does app-1 in ns-1 keep restarting?"
LOGS = {"k8s_get_pod_logs": "OOM at 10:03", "timeline": {"changes": []}}


def test_the_switch_needs_the_cause_mode_and_gives_no_note_at_all(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert not cause_mode.no_note_on() and cause_mode.max_notes() == cause_mode.MAX_NOTES
    monkeypatch.setenv(NO_NOTE, "true")
    assert cause_mode.no_note_on() and cause_mode.max_notes() == 0
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert not cause_mode.no_note_on() and cause_mode.max_notes() == cause_mode.MAX_NOTES
    assert "no_note" in cause_mode.NOTE_GATES


def test_a_turn_with_a_note_to_give_gives_none_and_says_why(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(TURNS, "true")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS)
    assert off.note_before_answer(steps_left=9, draft="It runs out of memory.")  # no call read any axis: a note of them
    monkeypatch.setenv(NO_NOTE, "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS)
    assert not on.may_note() and on.note_before_answer(steps_left=9, draft="It runs out of memory.") is None
    assert on.notes == 0 and on.record_checks()["note_gate"] == "no_note"


@pytest.mark.asyncio
async def test_the_api_key_chat_ends_with_the_draft_and_its_first_request_is_the_bytes_it_was(monkeypatch):
    call = lambda: [api_loop.text_chunk("Let me look."), api_loop._tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-0", "namespace": "ns-1"})]  # noqa: E731
    draft = "It runs out of memory."
    off_shown, _, off_sent = await api_loop.chat(monkeypatch, ASK, [call(), [api_loop.text_chunk(draft)],
                                                                    [api_loop._tool_chunk("c2", "timeline", {"namespace": "ns-1", "view": "changes"})],
                                                                    [api_loop.text_chunk("The limit was lowered at 10:02.")]], LOGS)
    assert len(api_loop._notes(off_sent)) == 1 and draft not in off_shown
    monkeypatch.setenv(NO_NOTE, "true")
    monkeypatch.setenv(TURNS, "true")
    on_shown, saved, on_sent = await api_loop.chat(monkeypatch, ASK, [call(), [api_loop.text_chunk(draft)]], LOGS)
    assert on_shown.endswith(draft) and api_loop._notes(on_sent) == [] and len(on_sent) == 2
    assert json.dumps(on_sent[0], sort_keys=True) == json.dumps(off_sent[0], sort_keys=True)
    (answer,) = [m for m in saved if m["role"] == "assistant"]
    assert answer["content"].endswith(draft) and answer["usage"]["cause_checks"]["note_gate"] == "no_note"


@pytest.mark.asyncio
async def test_the_investigator_reports_after_one_run_and_its_first_request_is_the_bytes_it_was(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    replies = lambda extra: [api_loop._completion(calls=[api_loop._call("c1", "k8s_get_pod_logs", {"pod_name": "app-1-0"})]),  # noqa: E731
                             api_loop._completion("## Summary\nfirst"), *extra]
    off, off_cause, off_sent = await api_loop._investigator_turn(replies([api_loop._completion(calls=[api_loop._call("c2", "timeline", {"view": "changes"})]),
                                                                          api_loop._completion("## Summary\nsecond")]), LOGS)
    assert off.answer == "## Summary\nsecond" and off_cause.notes == 1
    monkeypatch.setenv(NO_NOTE, "true")
    monkeypatch.setenv(TURNS, "true")
    on, on_cause, on_sent = await api_loop._investigator_turn(replies([]), LOGS)
    assert on.answer == "## Summary\nfirst" and on.steps == 2 and on_cause.notes == 0 and on_cause.record_checks()["note_gate"] == "no_note"
    assert on_sent[0] == off_sent[0]


@pytest.mark.asyncio
async def test_a_claude_subscription_runs_once_and_its_first_request_is_the_bytes_it_was(monkeypatch):
    cc_off = sub.ClaudeCode([("Checking.", [sub.DESCRIBE]), (sub.DRAFT, [])], [("", [sub.DESCRIBE_2]), (sub.FINAL, [])], [(sub.FINAL, [])])
    off = await sub.chat(monkeypatch, cc=cc_off)
    assert len(cc_off.requests) == 2 and sub.DRAFT not in sub.shown(off)
    cc_on = sub.ClaudeCode([("Checking.", [sub.DESCRIBE]), (sub.DRAFT, [])])
    on = await sub.chat(monkeypatch, cc=cc_on, env={NO_NOTE: "true", TURNS: "true"})
    assert len(cc_on.requests) == 1 and sub.DRAFT in sub.shown(on) and sub.notes_of(cc_on.requests[0]["messages"]) == []
    assert json.dumps(cc_on.requests[0], sort_keys=True, default=str) == json.dumps(cc_off.requests[0], sort_keys=True, default=str)
    assert sub.kept(on)["usage"]["cause_checks"]["note_gate"] == "no_note" and sub.kept(on)["usage"]["cause_checks"]["notes"] == 0
