"""ai.causeLeanNote (AI_CAUSE_LEAN_NOTE, chart ai.causeLeanNote, off by default, nothing without ai.causeMode):

- a note that holds only axes no call read (and objects of the way not opened) is not given when the draft's hypotheses are
  closed, its main cause is one of them in the state cause, and no hypothesis is blocked: the run after such a note sends
  every tool result again and the draft already weighed them;
- the note that is given asks for the whole answer again for a reader who has not seen the draft.

Off, the requests of the chat are as they were to the byte: the sha256 below hold what the chat sent (API-key loop, the
messages and tools of every model call) with ai.causeMode alone on and with the fourteen switches of 0.8.4's first
candidate on, taken from the tree this switch was written on. The chat's loop and a Claude subscription's run call the same
Turn.note_before_answer, so one set of tests holds both."""
import hashlib
import json

import pytest

from app.services.ai import cause_mode, lean_note
from tests.test_cause_mode import _tool_chunk, chat, hypotheses
from tests.test_chat_turn_edges import text_chunk
from tests.renamed_tools import earlier

QUESTION = "Why does app-1 in ns-1 keep restarting?"
ANSWERS = {"k8s_get_pod_logs": "OOM at 10:03", "timeline": {"changes": []}}
LOGS_CALL = [text_chunk("Let me look."), _tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-0", "namespace": "ns-1"})]
TIMELINE_CALL = [_tool_chunk("c2", "timeline", {"namespace": "ns-1", "view": "changes"})]

H_CAUSE = {"id": "h1", "statement": "app-1 runs out of memory", "resource": "Pod/ns-1/app-1-0", "state": "cause", "for": [1]}
H_SYMPTOM = {"id": "h2", "statement": "the pod restarts", "resource": "Deployment/ns-1/app-1", "state": "symptom", "for": [1]}
H_BLOCKED = {"id": "h3", "statement": "a change before it", "resource": "ConfigMap/ns-1/app-1", "state": "blocked",
             "blocked": "no read of it is offered"}
CLOSED = "It runs out of memory.\n" + hypotheses("h1", H_CAUSE, H_SYMPTOM)

A14 = ("AI_REFUSE_REPEATED_READS", "AI_TOOL_RESULT_DETAILS", "AI_FIND_NAMESPACES", "AI_PAST_HINTS", "AI_LOG_READ_WHOLE",
       "AI_YAML_SPEC_FIRST", "AI_TIMELINE_CHANGES", "AI_TIMELINE_CHANGES_MORE", "AI_QUIET_CHANGES", "AI_FAULT_ONSET",
       "AI_CAUSE_COUNTER_CHECK", "AI_CAUSE_BRIEF_PATH", "AI_CAUSE_DISCOVERY", "AI_CAUSE_MODE")

# no block and a closed block, each the draft after the first call's result, then the reads and the answer
NO_BLOCK = [LOGS_CALL, [text_chunk("It runs out of memory.")], TIMELINE_CALL, [text_chunk("The limit was lowered; it runs out of memory.")]]
WITH_BLOCK = [LOGS_CALL, [text_chunk(CLOSED)], TIMELINE_CALL, [text_chunk("The limit was lowered.\n" + hypotheses("h1", H_CAUSE, H_SYMPTOM))]]


@pytest.fixture(autouse=True)
def env(monkeypatch):
    for name in (*A14, "AI_CAUSE_LEAN_NOTE"):
        monkeypatch.delenv(name, raising=False)


def sha(sent) -> str:
    return hashlib.sha256(earlier(json.dumps(sent, ensure_ascii=False, sort_keys=True)).encode()).hexdigest()


async def sent_by(monkeypatch, replies, names=("AI_CAUSE_MODE",)):
    for name in names:
        monkeypatch.setenv(name, "true")
    return (await chat(monkeypatch, QUESTION, [list(r) for r in replies], ANSWERS))[2]


# sha256 of every model call's messages and tools (sorted keys) as the tree before this switch sent them
BYTES = {
    ("cause mode", "no block"): "26b4fa5c7a76b7d54766319d1d7f64f1f1cd1817a5cea417c48d893c85ce285e",
    ("cause mode", "closed block"): "6c401b01cad6559899862a06d7dfecea175b3c69f2f9f0a90ce19d47c50ed813",
    ("0.8.4 first candidate", "no block"): "522a3a4cd7d759d52308a22d67d2ab4b6f51c5ab1fb91cb96297498ad2e315a5",
    ("0.8.4 first candidate", "closed block"): "c24db1a815b43671ee404d64ca75c46ac8f96f8e0e6b83b34ff42db16efe9dc4",
}


@pytest.mark.asyncio
@pytest.mark.parametrize("label, names", [("cause mode", ("AI_CAUSE_MODE",)), ("0.8.4 first candidate", A14)])
@pytest.mark.parametrize("scene, replies", [("no block", NO_BLOCK), ("closed block", WITH_BLOCK)])
async def test_off_the_requests_are_the_bytes_they_were(monkeypatch, label, names, scene, replies):
    assert sha(await sent_by(monkeypatch, replies, names)) == BYTES[(label, scene)]


# --- on -------------------------------------------------------------------------------------------------------------


def _turn(*names):
    return cause_mode.Turn(offered=frozenset(names), ledger=True)


def _logs_turn():
    turn = _turn("k8s_get_pod_logs", "timeline")
    turn.called("k8s_get_pod_logs", {"pod_name": "app-1-0", "namespace": "ns-1"}, ok=True, step=1, text="OOM at 10:03")
    return turn


def test_the_switch_needs_the_mode(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    assert lean_note.on()
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert not lean_note.on()
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "false")
    assert not lean_note.on()


def _read(*entries, main="h1"):
    from app.services.ai import cause_ledger
    from tests.test_cause_verify import calls

    return cause_ledger.read("x\n" + hypotheses(main, *entries), calls(("k8s_get_pod_logs", {"pod_name": "app-1-0"}, "OOM")))


@pytest.mark.parametrize("entries, main, want", [
    ((H_CAUSE, H_SYMPTOM), "h1", True),
    ((H_CAUSE, H_SYMPTOM, H_BLOCKED), "h1", False),  # a blocked hypothesis is still open
    ((H_CAUSE, H_SYMPTOM), "not_determined", False),
    ((H_SYMPTOM, {**H_SYMPTOM, "id": "h4"}), "h2", False),  # main is not in the state cause
    ((H_CAUSE,), "h1", False),  # one hypothesis only: not closed
])
def test_which_drafts_stand(monkeypatch, entries, main, want):
    assert lean_note.stands(_read(*entries, main=main)) is want


def test_a_draft_without_a_block_or_cut_does_not_stand():
    from app.services.ai import cause_ledger

    assert not lean_note.stands(None) and not lean_note.stands(cause_ledger.read("no block", []))
    assert not lean_note.stands(cause_ledger.read("x\n```hypotheses\n{\"main\": \"h1\", \"hypotheses\": [", []))


def test_a_standing_draft_gets_no_note_only_with_the_switch(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = _logs_turn().note_before_answer(steps_left=5, draft=CLOSED)
    assert off is not None and "no call has read" in off
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    turn = _logs_turn()
    assert turn.note_before_answer(steps_left=5, draft=CLOSED) is None
    assert turn.notes == 0 and not turn.noted and turn.unread()  # the axes stay unread and are recorded so


def test_a_draft_that_does_not_stand_gets_the_note_asking_for_the_whole_answer(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    for draft in ("It runs out of memory.", "x\n" + hypotheses("h1", H_CAUSE, H_SYMPTOM, H_BLOCKED)):
        note = _logs_turn().note_before_answer(steps_left=5, draft=draft)
        assert note.endswith(lean_note.end(False)) and "Then write your whole answer." not in note
        assert note.count("write the whole answer again") + note.count("write your whole answer again") >= 1
    note = _logs_turn().note_before_answer(steps_left=5, draft="It runs out of memory.")
    assert lean_note.WHOLE_CHECKS_ASK in note and cause_mode.CHECKS_ASK not in note
    assert "reader who has not seen the one above: the cause first, then the chain from it to the symptom, then the evidence." in note


def test_a_failed_check_keeps_the_note_though_the_draft_stands(monkeypatch):
    from tests.test_cause_verify import FAILING, ISSUES_APP2, block

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    turn = _turn("issues", "timeline")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    note = turn.note_before_answer(steps_left=5, draft=FAILING + "\n" + hypotheses(
        "h1", {"id": "h1", "state": "cause", "resource": "Deployment/ns-1/app-2", "for": [1]}, H_SYMPTOM))
    assert note is not None and "Not read" in note and lean_note.WHOLE_CHECKS_ASK in note


def test_a_report_is_asked_for_whole_too(monkeypatch):
    note = cause_mode.note_text(["logs"], {"k8s_get_pod_logs"}, report=True, whole=True)
    assert note.endswith("Then write your whole report again, under its headings, for a reader who has not seen the one above.")
    assert "the cause first" not in note
    checked = cause_mode.note_text([], {"k8s_get_pod_logs"}, report=True, whole=True, checks="Not read: x")
    assert lean_note.WHOLE_CHECKS_ASK_REPORT in checked and "whole answer" not in checked
    assert cause_mode.note_text(["logs"], {"k8s_get_pod_logs"}, report=True).endswith("Then write your whole report.")
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    turn = cause_mode.Turn(offered=frozenset({"k8s_get_pod_logs", "timeline"}), report=True)
    turn.called("k8s_get_pod_logs", {"pod_name": "a"}, ok=True, step=1, text="x")
    # an investigation reads no hypotheses block: its report never stands, so the note is given, asking for the whole report
    assert turn.note_before_answer(steps_left=5, draft="report").endswith(lean_note.end(True))


def test_the_second_checks_notes_ask_for_the_whole_answer_again_only_with_the_switch():
    from app.services.ai import cause_counter

    refuted, read = {"verdict": "refuted", "call": 2}, {"verdict": "needs_read", "tool": "timeline"}
    for verdict in (refuted, read):
        off = cause_counter.note(verdict, "Deployment/ns-1/app-1")
        assert off.endswith("Then write your whole answer.")
        on = cause_counter.note(verdict, "Deployment/ns-1/app-1", whole=True)
        assert on.endswith(lean_note.end(False)) and "or correct the answer" not in on
        assert "Then write your whole answer." not in on
        assert cause_counter.note(verdict, "Deployment/ns-1/app-1", whole=True, report=True).endswith(lean_note.end(True))
    assert "or correct the answer" in cause_counter.note(refuted, "Deployment/ns-1/app-1")


@pytest.mark.asyncio
async def test_the_api_loop_skips_the_note_of_a_standing_draft_and_asks_for_the_whole_answer(monkeypatch):
    stands = await sent_by(monkeypatch, [LOGS_CALL, [text_chunk(CLOSED)]], ("AI_CAUSE_MODE", "AI_CAUSE_LEAN_NOTE"))
    assert len(stands) == 2 and not any("Before you answer" in str(m["content"]) for m in stands[-1]["messages"])
    open_ = await sent_by(monkeypatch, NO_BLOCK, ("AI_CAUSE_MODE", "AI_CAUSE_LEAN_NOTE"))
    (note,) = [m["content"] for m in open_[-1]["messages"] if "Before you answer:" in str(m["content"])]
    assert note.endswith(lean_note.end(False))


@pytest.mark.asyncio
async def test_a_subscription_run_follows_the_same_rule(monkeypatch):
    from tests import test_cause_mode_subscription as sub

    env = {"AI_CAUSE_LEAN_NOTE": "true"}
    draft = ("## Root cause\nThe ConfigMap ordering-settings lost its key.\n" + hypotheses(
        "h1", {"id": "h1", "statement": "the key is gone", "resource": "ConfigMap/ordering/ordering-settings",
               "state": "cause", "for": [1]},
        {"id": "h2", "statement": "the API fails", "resource": "Deployment/ordering/ordering-api", "state": "symptom", "for": [1]}))
    cc = sub.ClaudeCode([(sub.CHECKING, [sub.DESCRIBE]), (draft, [])])
    turn = await sub.chat(monkeypatch, cc=cc, env=env)
    assert len(cc.requests) == 1 and "The ConfigMap ordering-settings lost its key." in sub.shown(turn)
    cc = sub.ClaudeCode([(sub.CHECKING, [sub.DESCRIBE]), (sub.DRAFT, [])], [(sub.FINAL, [])])
    await sub.chat(monkeypatch, cc=cc, env=env)
    (note,) = sub.notes_of(cc.requests[1]["messages"])
    assert note.endswith(lean_note.end(False)) and lean_note.WHOLE_CHECKS_ASK in note
