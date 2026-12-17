"""The eighth bundle's switches (ai.causeEndedNote, ai.causeClosingObject, ai.causeEvidenceVerbatim): off, the notes and the
prompt are the bytes they were. Names here are written for this test."""
import json
import logging

import pytest

from app.services.ai import cause_ended_note as ended
from app.services.ai import cause_mode, cause_prompt_lines, prompts
from app.services.ai import cause_verify as cv
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_MODE", "AI_CAUSE_NO_NOTE", "AI_CAUSE_ENDED_NOTE", "AI_CAUSE_NOTE_TURNS", "AI_CAUSE_CLOSING_OBJECT",
            "AI_CAUSE_EVIDENCE_VERBATIM", "AI_CAUSE_REVERTED", "AI_CAUSE_METRICS_FALLBACK", "AI_CAUSE_SHORT_TAIL")
ASK = "Why does app-1 in ns-1 keep restarting?"
DRAFT = 'It ran out of memory.\n\n{"root_cause": "Deployment/ns-1/app-1", "kind": "oom", "evidence": ["x"]}'
OLD_POD, NEW_POD = "app-1-7c9d8b6f5-bcdfg", "app-1-5b8f4d7c9-hjklm"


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
    found = ended.find(DRAFT, [issues(row(OLD_POD, **GONE))])
    assert found is not None and found.check == "cause_marked_ended" and found.objects == [("deployment", "ns-1", "app-1")]
    assert "Deployment/ns-1/app-1" in found.line and "issues (call 1)" in found.line and "ended_because gone" in found.line
    assert "keep your answer" in found.line and "name what fails now" in found.line


def test_a_failing_row_of_the_cause_or_of_its_pods_is_no_ended_cause():
    assert ended.find(DRAFT, [issues(row(OLD_POD, **GONE), row(NEW_POD))]) is None
    anomaly = call(2, "anomaly_rank", {"findings": [{"target": f"Pod/{NEW_POD}", "verdict": "anomalous", "check": "restarts"}]})
    assert ended.find(DRAFT, [issues(row(OLD_POD, **GONE)), anomaly]) is None


def test_an_event_row_counts_by_its_involved_object_and_only_pods_and_replicasets_count_as_still_there():
    event = lambda **more: call(2, "timeline", {"events": [{"involved_object": {"kind": "Pod", "name": OLD_POD, "namespace": "ns-1"},  # noqa: E731
                                                           "message": "m", **more}]})
    assert ended.find(DRAFT, [event(ended_because="superseded")]) is not None
    assert ended.find(DRAFT, [event()]) is None  # no mark: the object is still there
    other = call(2, "timeline", {"events": [{"involved_object": {"kind": "Node", "name": "app-1", "namespace": ""}, "message": "m"}]})
    assert ended.find(DRAFT, [issues(row(OLD_POD, **GONE)), other]) is not None


def test_the_line_says_background_stopped_when_that_is_the_only_mark():
    found = ended.find(DRAFT, [issues(row(OLD_POD, background="stopped"))])
    assert found is not None and "background stopped" in found.line and "gone" not in found.line


def test_nothing_is_found_for_another_object_a_row_of_no_mark_or_a_call_that_failed():
    assert ended.find(DRAFT, [issues(row("web-7c9d8b6f5-bcdfg", **GONE))]) is None
    assert ended.find(DRAFT, []) is None
    bad = cv.Call(1, "issues", {"namespace": "ns-1"}, False, "")
    assert ended.find(DRAFT, [bad]) is None
    assert ended.find("It ran out of memory.", [issues(row(OLD_POD, **GONE))]) is None  # no cause named


def test_a_longer_name_that_starts_with_the_cause_is_not_its_pod():
    web = 'Out of memory.\n\n{"cause": "Deployment/ns-1/web"}'
    assert ended.find(web, [issues(row("web-proxy-7c9d8b6f5-bcdfg", **GONE))]) is None
    assert ended.find(web, [issues(row("web-7c9d8b6f5-bcdfg", **GONE))]) is not None
    assert ended.find(web, [issues(row("web-7c9d8b6f5", kind="ReplicaSet", **GONE))]) is not None
    sts = 'x\n\n{"cause": "StatefulSet/ns-1/db"}'
    assert ended.find(sts, [issues(row("db-0", **GONE))]) is not None
    assert ended.find(sts, [issues(row("db-proxy", **GONE))]) is None


def test_a_hypotheses_main_wins_over_the_closing_object():
    other = 'x\n\n{"root_cause": "Deployment/ns-1/web"}'
    calls = [issues(row(OLD_POD, **GONE))]
    assert ended.find(other, calls) is None
    assert ended.find(other, calls, {"resource": "Deployment/ns-1/app-1"}) is not None


def test_a_closing_object_names_the_cause_by_a_kubernetes_object_under_its_first_cause_key():
    ref = lambda text: ended.closing_ref(text)  # noqa: E731
    assert ref('x {"root_cause": "Deployment/ns-1/app-1"}') == cv.Ref("deployment", "ns-1", "app-1")
    assert ref('x {"cause": "StatefulSet/ns-1/db-1", "n": {"a": 1}}') == cv.Ref("statefulset", "ns-1", "db-1")
    assert ref('x {"cause": "Deployment/ns-1/a", "also_cause": "Deployment/ns-1/b"}') == cv.Ref("deployment", "ns-1", "a")
    assert ref('x {"cause": "widget/*/api-errors"}') is None
    assert ref('x {"answer": "Deployment/ns-1/app-1"}') is None
    assert ref("no object here") is None


def test_a_closing_object_is_the_one_that_ends_the_text_not_one_quoted_before_it():
    quoted = '{"cause": "Deployment/ns-1/old"}\n\nand then {"answer": 42}'
    assert ended.closing_ref(quoted) is None
    assert ended.closing_ref('{"cause": "Deployment/ns-1/old"}\n\n```json\n{"cause": "Deployment/ns-1/new"}\n```\n') == \
        cv.Ref("deployment", "ns-1", "new")


# ---- ai.causeEndedNote: the one note ----------------------------------------------------------------------------------


def a_turn(monkeypatch, *, investigation=False, **env):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_NOTE_TURNS", "true")
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    turn = cause_mode.investigation_turn(ALL_TOOLS) if investigation else cause_mode.chat_turn(ASK, ALL_TOOLS)
    assert turn is not None
    turn.calls = [issues(row(OLD_POD, **GONE))]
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


def test_an_alert_investigation_gets_the_one_note_too_as_a_report(monkeypatch):
    turn = a_turn(monkeypatch, investigation=True, AI_CAUSE_ENDED_NOTE="true")
    note = turn.note_before_answer(steps_left=9, draft=DRAFT)
    assert note and "The report above was not kept" in note and "Ended: Deployment/ns-1/app-1" in note
    assert turn.notes == 1 and turn.note_before_answer(steps_left=9, draft=DRAFT) is None


def test_each_condition_that_gives_no_note_is_named_with_the_gate_the_other_notes_use(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    assert turn.note_before_answer(steps_left=9, draft=None) is None and turn.note_gate == "empty_draft"
    assert turn.note_before_answer(steps_left=1, draft=DRAFT) is None and turn.note_gate == "steps_left"
    assert turn.note_before_answer(steps_left=9, draft="It ran out of memory.") is None and turn.note_gate == "nothing"
    turn.offered = frozenset()
    assert turn.note_before_answer(steps_left=9, draft=DRAFT) is None and turn.note_gate == "not_offered"
    assert turn.notes == 0


def test_on_a_draft_with_a_failing_row_gets_no_note(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    turn.calls = [issues(row(OLD_POD, **GONE), row(NEW_POD))]
    assert turn.note_before_answer(steps_left=9, draft=DRAFT) is None and turn.notes == 0
    assert turn.record_checks()["note_gate"] == "nothing"


def test_a_fault_of_the_check_leaves_the_answer_and_is_logged(monkeypatch, caplog):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")

    def boom(*args, **kwargs):
        raise RuntimeError("planted")

    monkeypatch.setattr(ended, "find", boom)
    with caplog.at_level(logging.WARNING, logger="kubeast.ai"):
        assert turn.note_before_answer(steps_left=9, draft=DRAFT) is None
    assert any("ended check failed" in r.getMessage() for r in caplog.records) and turn.notes == 0


def test_with_the_notes_on_the_switch_adds_nothing(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ENDED_NOTE", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS)
    monkeypatch.delenv("AI_CAUSE_ENDED_NOTE")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS)
    for t in (on, off):
        t.calls = [issues(row(OLD_POD, **GONE))]
    assert on.note_before_answer(steps_left=9, draft=DRAFT) == off.note_before_answer(steps_left=9, draft=DRAFT)
    assert on.prompt == off.prompt


# ---- ai.causeClosingObject -------------------------------------------------------------------------------------------


def test_closing_object_off_or_without_the_cause_mode_the_rules_are_empty(monkeypatch):
    assert cause_prompt_lines.rules(chat=True) == ""
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    assert cause_prompt_lines.rules(chat=True) == ""  # no cause mode
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_prompt_lines.rules(chat=True) == cause_prompt_lines.CLOSING_OBJECT


def test_closing_object_is_for_ai_chat_only_an_investigation_keeps_its_rules(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_REVERTED", "true")
    before = cause_prompt_lines.rules()
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    assert cause_prompt_lines.rules() == before  # the investigation's call
    assert cause_prompt_lines.rules(chat=True) == before + cause_prompt_lines.CLOSING_OBJECT
    assert "hypotheses block keeps all its entries" in cause_prompt_lines.CLOSING_OBJECT
    assert "Kubernetes" not in cause_prompt_lines.CLOSING_OBJECT and len(cause_prompt_lines.CLOSING_OBJECT) < 300


def test_closing_object_prompts_differ_by_that_line_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    assert on != off and on.replace(cause_prompt_lines.CLOSING_OBJECT, "", 1) == off


# ---- ai.causeEvidenceVerbatim ----------------------------------------------------------------------------------------


def test_evidence_verbatim_is_in_the_general_chat_prompt_once_and_off_it_is_the_bytes_it_was(monkeypatch):
    off = prompts.system_message()
    assert prompts.EVIDENCE_VERBATIM_LINE not in off
    monkeypatch.setenv("AI_CAUSE_EVIDENCE_VERBATIM", "true")  # no cause mode needed
    on = prompts.system_message()
    assert on.count(prompts.EVIDENCE_VERBATIM_LINE) == 1 and on.replace("\n" + prompts.EVIDENCE_VERBATIM_LINE, "", 1) == off
    assert len(prompts.EVIDENCE_VERBATIM_LINE) < 150


def test_evidence_verbatim_reaches_a_value_question_which_is_no_cause_question(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_EVIDENCE_VERBATIM", "true")
    assert cause_mode.chat_turn("How many pods are restarting in ns-1?", ALL_TOOLS) is None  # the general prompt is used
    assert prompts.EVIDENCE_VERBATIM_LINE in prompts.system_message()


def test_evidence_verbatim_is_in_a_cause_question_prompt_once_and_not_in_the_rules(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_EVIDENCE_VERBATIM", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    assert on.count(prompts.EVIDENCE_VERBATIM_LINE) == 1 and on != off
    assert cause_prompt_lines.rules(chat=True) == ""


# ---- ai.causeEndedNote: which rows are of the cause, by their kind ----------------------------------------------------


def test_a_row_of_another_kind_with_a_name_that_starts_with_the_cause_is_not_of_it():
    api = 'x\n\n{"cause": "Deployment/ns-1/api"}'
    for kind in ("Deployment", "Service", "StatefulSet", "ConfigMap"):
        assert ended.find(api, [issues(row("api-gateway", kind=kind, **GONE))]) is None, kind
    assert ended.find(api, [issues(row("api-gateway-7c9d8b6f5-bcdfg", **GONE))]) is None
    assert ended.find(api, [issues(row("api-7c9d8b6f5-bcdfg", **GONE))]) is not None
    assert ended.find(api, [issues(row("api-7c9d8b6f5", kind="ReplicaSet", **GONE))]) is not None


def test_a_pod_cause_is_kept_by_a_failing_row_of_its_owner_judged_by_the_owners_kind():
    db = 'x\n\n{"cause": "Pod/ns-1/db-0"}'
    mine = row("db-0", **GONE)
    assert ended.find(db, [issues(mine)]) is not None
    assert ended.find(db, [issues(mine, row("db", kind="StatefulSet"))]) is None
    assert ended.find(db, [issues(mine, row("db", kind="StatefulSet", **GONE))]) is not None
    assert ended.find(db, [issues(mine, row("db-proxy", kind="StatefulSet"))]) is not None  # not its owner
    app = f'x\n\n{{"cause": "Pod/ns-1/{OLD_POD}"}}'
    pod = row(OLD_POD, **GONE)
    assert ended.find(app, [issues(pod, row("app-1-7c9d8b6f5", kind="ReplicaSet"))]) is None
    assert ended.find(app, [issues(pod, row("app-1", kind="Deployment"))]) is None
    assert ended.find(app, [issues(pod, row("app-1-7c9d8b6f5", kind="ReplicaSet", **GONE))]) is not None
    assert ended.find(app, [issues(pod, row("other", kind="Deployment"))]) is not None
