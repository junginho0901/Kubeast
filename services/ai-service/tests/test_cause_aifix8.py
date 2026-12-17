"""The eighth bundle's switches (ai.causeEndedNote, ai.causeClosingObject, ai.causeEvidenceVerbatim): off, the notes and the
prompt are the bytes they were. Names here are written for this test."""
import json

import pytest

from app.services.ai import cause_ended_note as ended
from app.services.ai import cause_mode, cause_prompt_lines
from app.services.ai import cause_verify as cv
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_MODE", "AI_CAUSE_NO_NOTE", "AI_CAUSE_ENDED_NOTE", "AI_CAUSE_NOTE_TURNS", "AI_CAUSE_CLOSING_OBJECT",
            "AI_CAUSE_EVIDENCE_VERBATIM", "AI_CAUSE_REVERTED", "AI_CAUSE_METRICS_FALLBACK", "AI_CAUSE_SHORT_TAIL")
ASK = "Why does app-1 in ns-1 keep restarting?"
DRAFT = 'It ran out of memory.\n\n{"cause_object": "Deployment/ns-1/app-1", "mechanism": "oom", "evidence": ["x"]}'


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def call(n, tool, result, **args):
    args.setdefault("namespace", "ns-1")
    return cv.Call(n, tool, args, True, json.dumps(result))


def row(name, kind="Pod", **more):
    return {"kind": kind, "name": name, "namespace": "ns-1", "severity": "warning", **more}


GONE = {"background": "stopped", "ended_because": "gone"}


def issues(*rows):
    return call(1, "issues", {"other": list(rows)})


# ---- ai.causeEndedNote: what is found --------------------------------------------------------------------------------


def test_a_cause_that_shows_only_as_ended_is_found_and_the_line_names_kinds_names_and_calls_only():
    found = ended.find(DRAFT, [issues(row("app-1-x", **GONE))])
    assert found is not None and found.check == "cause_marked_ended" and found.objects == [("deployment", "ns-1", "app-1")]
    assert "Deployment/ns-1/app-1" in found.line and "issues (call 1)" in found.line and "ended_because gone" in found.line


def test_a_failing_row_of_the_cause_or_of_its_pods_is_no_ended_cause():
    calls = [issues(row("app-1-x", **GONE), row("app-1-y"))]
    assert ended.find(DRAFT, calls) is None
    anomaly = call(2, "anomaly_rank", {"findings": [{"target": "Pod/app-1-z", "verdict": "anomalous", "check": "restarts"}]})
    assert ended.find(DRAFT, [issues(row("app-1-x", **GONE)), anomaly]) is None


def test_an_event_row_counts_by_its_involved_object_and_only_pods_and_replicasets_show_failing():
    event = lambda **more: call(2, "timeline", {"events": [{"involved_object": {"kind": "Pod", "name": "app-1-x", "namespace": "ns-1"},  # noqa: E731
                                                           "message": "m", **more}]})
    assert ended.find(DRAFT, [event(ended_because="superseded")]) is not None
    assert ended.find(DRAFT, [event()]) is None
    other = call(2, "timeline", {"events": [{"involved_object": {"kind": "Node", "name": "app-1", "namespace": ""}, "message": "m"}]})
    assert ended.find(DRAFT, [issues(row("app-1-x", **GONE)), other]) is not None


def test_nothing_is_found_for_another_object_a_row_of_no_mark_or_a_call_that_failed():
    assert ended.find(DRAFT, [issues(row("web-x", **GONE))]) is None
    assert ended.find(DRAFT, []) is None
    bad = cv.Call(1, "issues", {"namespace": "ns-1"}, False, "")
    assert ended.find(DRAFT, [bad]) is None
    assert ended.find("It ran out of memory.", [issues(row("app-1-x", **GONE))]) is None  # no cause named


def test_a_closing_object_names_the_cause_only_by_a_kubernetes_object_under_a_cause_key():
    ref = lambda text: ended.closing_ref(text)  # noqa: E731
    assert ref('x {"cause_object": "Deployment/ns-1/app-1"}') == cv.Ref("deployment", "ns-1", "app-1")
    assert ref('x {"root_cause": "StatefulSet/ns-1/db-1", "n": {"a": 1}}') == cv.Ref("statefulset", "ns-1", "db-1")
    assert ref('x {"cause_object": "alertrule/*/api-errors"}') is None
    assert ref('x {"answer": "Deployment/ns-1/app-1"}') is None
    assert ref("no object here") is None


# ---- ai.causeEndedNote: the one note ----------------------------------------------------------------------------------


def a_turn(monkeypatch, **env):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_NOTE_TURNS", "true")
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    turn = cause_mode.chat_turn(ASK, ALL_TOOLS)
    assert turn is not None
    turn.calls = [issues(row("app-1-x", **GONE))]
    return turn


def test_the_switch_needs_ai_cause_no_note(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ENDED_NOTE", "true")
    assert not ended.on()
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    assert ended.on()


def test_off_no_note_stays_none_and_says_why(monkeypatch):
    turn = a_turn(monkeypatch)
    assert turn.may_note() is False and turn.note_before_answer(steps_left=9, draft=DRAFT) is None
    assert turn.notes == 0 and turn.record_checks()["note_gate"] == "no_note" and turn.skip_gate() is True


def test_on_an_ended_main_cause_gets_one_note_and_no_second(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    assert turn.skip_gate() is False and turn.may_note() is True
    note = turn.note_before_answer(steps_left=9, draft=DRAFT)
    assert note and "Ended: Deployment/ns-1/app-1" in note and "not shown to the user" in note
    assert turn.notes == 1 and turn.noted_checks == ["cause_marked_ended"]
    assert turn.may_note() is False and turn.note_before_answer(steps_left=9, draft=DRAFT) is None


def test_on_a_draft_with_nothing_ended_or_no_run_left_gets_no_note(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    assert turn.note_before_answer(steps_left=1, draft=DRAFT) is None
    assert turn.note_before_answer(steps_left=9, draft="It ran out of memory.") is None
    turn.calls = [issues(row("app-1-x", **GONE), row("app-1-y"))]
    assert turn.note_before_answer(steps_left=9, draft=DRAFT) is None
    assert turn.notes == 0 and turn.record_checks()["note_gate"] == "no_note"


def test_with_the_notes_on_the_switch_adds_nothing(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ENDED_NOTE", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS)
    monkeypatch.delenv("AI_CAUSE_ENDED_NOTE")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS)
    for t in (on, off):
        t.calls = [issues(row("app-1-x", **GONE))]
    assert on.note_before_answer(steps_left=9, draft=DRAFT) == off.note_before_answer(steps_left=9, draft=DRAFT)


# ---- ai.causeClosingObject -------------------------------------------------------------------------------------------


def test_closing_object_off_or_without_the_cause_mode_the_rules_are_empty(monkeypatch):
    assert cause_prompt_lines.rules() == ""
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    assert cause_prompt_lines.rules() == ""  # no cause mode
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_prompt_lines.rules() == cause_prompt_lines.CLOSING_OBJECT


def test_closing_object_follows_the_other_lines_and_leaves_them_as_they_are(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_REVERTED", "true")
    monkeypatch.setenv("AI_CAUSE_SHORT_TAIL", "true")
    before = cause_prompt_lines.rules()
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    assert cause_prompt_lines.rules() == before + cause_prompt_lines.CLOSING_OBJECT
    assert "Kubernetes" not in cause_prompt_lines.CLOSING_OBJECT and len(cause_prompt_lines.CLOSING_OBJECT) < 260


def test_closing_object_prompts_differ_by_that_line_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    assert on != off and on.replace(cause_prompt_lines.CLOSING_OBJECT, "", 1) == off


# ---- ai.causeEvidenceVerbatim ----------------------------------------------------------------------------------------


def test_evidence_verbatim_off_or_without_the_cause_mode_the_rules_are_empty(monkeypatch):
    assert cause_prompt_lines.rules() == ""
    monkeypatch.setenv("AI_CAUSE_EVIDENCE_VERBATIM", "true")
    assert cause_prompt_lines.rules() == ""
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_prompt_lines.rules() == cause_prompt_lines.EVIDENCE_VERBATIM


def test_evidence_verbatim_comes_last_and_the_prompts_differ_by_that_line_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    before = cause_prompt_lines.rules()
    off = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_EVIDENCE_VERBATIM", "true")
    assert cause_prompt_lines.rules() == before + cause_prompt_lines.EVIDENCE_VERBATIM
    on = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    assert on.replace(cause_prompt_lines.EVIDENCE_VERBATIM, "", 1) == off and len(cause_prompt_lines.EVIDENCE_VERBATIM) < 200
