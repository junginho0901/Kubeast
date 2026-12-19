"""The eleventh bundle: ai.causeClosingLabel (a line in AI Chat's cause rules), ai.causeEndedSaid (no ended note for a draft that already
says the main cause ended) and the record of each run's requests and of the tool calls after a note. Names here are written for this test."""
import pytest

from app.services.ai import cause_ended_note as ended
from app.services.ai import cause_mode, cause_prompt_lines
from tests.test_cause_aifix8 import ALL_TOOLS, ASK, DRAFT, GONE, OLD_POD, a_turn, issues, row
from tests.test_cause_aifix8 import clean as _clean8  # noqa: F401  (autouse fixture)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in ("AI_CAUSE_CLOSING_LABEL", "AI_CAUSE_ENDED_SAID", "AI_CAUSE_ENDED_FIRST", "AI_CAUSE_ENDED_NOTE", "AI_CAUSE_CLOSING_OBJECT"):
        monkeypatch.delenv(name, raising=False)


# ---- ai.causeClosingLabel ---------------------------------------------------------------------------------------------


def test_closing_label_off_or_without_the_cause_mode_the_rules_are_empty(monkeypatch):
    monkeypatch.delenv("AI_CAUSE_MODE", raising=False)
    monkeypatch.setenv("AI_CAUSE_CLOSING_LABEL", "true")
    assert cause_prompt_lines.rules(chat=True) == ""
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_prompt_lines.rules(chat=True) == cause_prompt_lines.CLOSING_LABEL
    monkeypatch.setenv("AI_CAUSE_CLOSING_LABEL", "false")
    assert cause_prompt_lines.rules(chat=True) == ""


def test_closing_label_is_for_ai_chat_only_and_follows_the_closing_object_line(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    before = cause_prompt_lines.rules()
    monkeypatch.setenv("AI_CAUSE_CLOSING_LABEL", "true")
    assert cause_prompt_lines.rules() == before  # an alert investigation's call
    assert cause_prompt_lines.rules(chat=True) == cause_prompt_lines.CLOSING_OBJECT + cause_prompt_lines.CLOSING_LABEL
    line = cause_prompt_lines.CLOSING_LABEL
    assert line.count("\n") == 1 and line.endswith("\n") and len(line) < 330 and "Kubernetes" not in line


def test_closing_label_prompts_differ_by_that_line_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_CLOSING_LABEL", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    assert on != off and on.replace(cause_prompt_lines.CLOSING_LABEL, "", 1) == off
    inv = cause_mode.investigation_turn(ALL_TOOLS)
    assert cause_prompt_lines.CLOSING_LABEL not in inv.prompt


# ---- ai.causeEndedSaid ------------------------------------------------------------------------------------------------

ENV = {"AI_CAUSE_ENDED_NOTE": "true", "AI_CAUSE_ENDED_SAID": "true"}
OBJ = '\n\n{"root_cause": "Deployment/ns-1/app-1", "kind": "oom", "evidence": ["x"]}'


def test_a_sentence_on_the_cause_that_says_it_ended_is_read_in_english_and_korean():
    cause = ("deployment", "ns-1", "app-1")
    assert ended.said_ended("The app-1 rollout stopped after the change. Next.", cause)
    assert ended.said_ended(f"The pod {OLD_POD} was rolled back.", cause)  # a pod of it
    assert ended.said_ended("app-1 파드가 되돌려졌다.", cause)
    assert ended.said_ended("Deployment app-1 recovered after the rollback.", cause)
    assert ended.said_ended("app-1은 롤백 뒤에 회복했다.", cause)
    assert ended.said_ended("app-1 was RESOLVED.", cause)


def test_another_objects_sentence_a_name_that_only_starts_alike_or_no_ended_word_does_not_count():
    cause = ("deployment", "ns-1", "app-1")
    assert not ended.said_ended("web-1 stopped. app-1 ran out of memory.", cause)
    assert not ended.said_ended("app-1-migrate stopped.", cause)
    assert not ended.said_ended("app-1 ran out of memory.", cause)
    assert not ended.said_ended("", cause) and not ended.said_ended("app-1 stopped.", ("deployment", "ns-1", ""))


@pytest.mark.parametrize("sentence", [
    "Deployment app-1 has not recovered since the rollout.", "The pods of app-1 are no longer ready, so checkout fails.",
    "app-1 stopped responding to readiness probes.", "app-1 fails because the host db could not be resolved.",
    "app-1은 아직 복구되지 않았다.", "app-1 파드가 멈췄다.", "app-1은 롤백이 필요하다.", "app-1 is still failing; it needs to be rolled back."])
def test_a_sentence_of_a_failure_going_on_or_needed_is_not_one_that_says_it_ended(sentence):
    assert not ended.said_ended(sentence, ("deployment", "shop", "app-1"))


@pytest.mark.parametrize("closing", [
    '{"cause_object": "Deployment/shop/app-1", "mechanism": "config reverted"}',
    '```json\n{"cause_object": "Deployment/shop/app-1", "mechanism": "auto-recovered crash"}\n```'])
def test_the_ending_json_objects_values_are_not_read(closing):
    cause = ("deployment", "shop", "app-1")
    assert not ended.said_ended("app-1 ran out of memory.\n\n" + closing, cause)
    assert ended.said_ended("app-1 was reverted.\n\n" + closing, cause)


def test_a_quoted_object_before_the_ending_one_is_still_prose_of_the_draft():
    assert ended.said_ended('app-1 {"a": 1} was reverted.\n\n{"cause": "Deployment/shop/app-1"}', ("deployment", "shop", "app-1"))


def test_the_switch_needs_the_ended_note(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_ENDED_SAID", "true")
    assert not ended.said_on()
    monkeypatch.setenv("AI_CAUSE_ENDED_NOTE", "true")
    assert ended.said_on()


def test_on_a_draft_that_says_it_ended_gets_no_note_and_the_gate_and_flag_say_why(monkeypatch):
    turn = a_turn(monkeypatch, **ENV)
    draft = "app-1 stopped after the change was undone." + OBJ
    assert turn.note_before_answer(steps_left=9, draft=draft) is None
    assert turn.notes == 0 and turn.ended_said is True and turn.note_gate == "ended_said"
    assert "ended_said" in cause_mode.NOTE_GATES
    checks = turn.record_checks()
    assert checks["ended_said"] is True and checks["note_gate"] == "ended_said"


def test_on_a_draft_that_does_not_say_it_ended_still_gets_the_note(monkeypatch):
    turn = a_turn(monkeypatch, **ENV)
    note = turn.note_before_answer(steps_left=9, draft=DRAFT)
    assert note and "Ended: Deployment/ns-1/app-1" in note
    assert turn.ended_said is False and "ended_said" not in turn.record_checks()


def test_the_said_check_runs_before_the_calls_left_and_records_that_none_were_left(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_FIRST="true", **ENV)
    assert turn.note_before_answer(steps_left=1, draft="app-1 stopped after the undo." + OBJ) is None
    assert turn.ended_said is True and turn.ended_missed is True and turn.note_gate == "ended_said"
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_FIRST="true", **ENV)
    assert turn.note_before_answer(steps_left=5, draft="app-1 stopped after the undo." + OBJ) is None
    assert turn.ended_said is True and turn.ended_missed is False


def test_without_the_ended_first_switch_no_missed_flag_is_recorded_for_a_said_draft(monkeypatch):
    turn = a_turn(monkeypatch, **ENV)
    assert turn.note_before_answer(steps_left=1, draft="app-1 stopped after the undo." + OBJ) is None
    assert turn.ended_said is False  # steps_left gate first, as before the switch
    assert turn.ended_missed is False


def test_off_a_draft_that_says_it_ended_gets_the_note_as_it_did(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    note = turn.note_before_answer(steps_left=9, draft="app-1 stopped after the change was undone." + OBJ)
    assert note and "Ended:" in note and turn.ended_said is False and "ended_said" not in turn.record_checks()


def test_an_alert_investigation_takes_the_same_door(monkeypatch):
    turn = a_turn(monkeypatch, investigation=True, **ENV)
    assert turn.note_before_answer(steps_left=9, draft="app-1 stopped." + OBJ) is None and turn.ended_said is True


def test_a_fault_of_the_said_check_leaves_the_note(monkeypatch):
    turn = a_turn(monkeypatch, **ENV)
    monkeypatch.setattr(ended, "said_ended", lambda *a: (_ for _ in ()).throw(ValueError("x")))
    assert turn.note_before_answer(steps_left=9, draft="app-1 stopped." + OBJ) and turn.ended_said is False


# ---- the record of each run's requests --------------------------------------------------------------------------------


class Run:
    def __init__(self, requests, tool_calls):
        self.calls, self.tool_calls, self.cc_turns, self.turns = [{}] * requests, tool_calls, requests, requests


def test_the_record_holds_each_runs_requests_and_the_tool_calls_after_a_note(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    turn.count_run(Run(7, 5), cumulative=True)
    assert turn.note_before_answer(steps_left=9, draft=DRAFT)
    turn.count_run(Run(1, 5), cumulative=True)  # no call in the run after the note
    checks = turn.record_checks()
    assert checks["run_requests"] == [7, 1] and checks["note_run_calls"] == 0
    turn.count_run(Run(3, 7), cumulative=True)
    assert turn.record_checks()["note_run_calls"] == 2


def test_a_run_of_its_own_count_is_not_taken_from_the_one_before(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    turn.count_run(Run(7, 5))
    assert turn.note_before_answer(steps_left=9, draft=DRAFT)
    turn.count_run(Run(2, 3))
    assert turn.record_checks()["note_run_calls"] == 3


def test_off_or_without_a_note_the_record_has_no_such_field(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    turn.count_run(Run(7, 5), cumulative=True)
    assert not ({"run_requests", "note_run_calls"} & set(turn.record_checks()))
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    turn.count_run(Run(7, 5), cumulative=True)
    checks = turn.record_checks()
    assert checks["run_requests"] == [7] and "note_run_calls" not in checks


@pytest.mark.asyncio
async def test_a_subscriptions_draft_that_says_it_ended_gets_no_run_for_a_note_and_the_record_says_why(monkeypatch):
    from app.services.ai import cause_verify as cv
    from tests.test_cause_aifix9_stream import ENDED_ENV
    from tests.test_cause_mode_subscription import CHECKING, DESCRIBE, ClaudeCode, chat, kept, shown

    monkeypatch.setattr(ended, "find", lambda draft, calls, main=None: cv.Found(
        "cause_marked_ended", "- Ended: x.", [("deployment", "ns-1", "app-1")]))
    draft = "app-1 stopped after the change was undone."
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])])
    turn = await chat(monkeypatch, cc=cc, env={**ENDED_ENV, "AI_CAUSE_ENDED_SAID": "true", "AI_CAUSE_NOTE_TURNS": "true"})
    checks = kept(turn)["usage"]["cause_checks"]
    assert len(cc.requests) == 1 and draft in shown(turn)
    assert checks["ended_said"] is True and checks["note_gate"] == "ended_said" and checks["notes"] == 0
    assert checks["run_requests"] and "note_run_calls" not in checks
