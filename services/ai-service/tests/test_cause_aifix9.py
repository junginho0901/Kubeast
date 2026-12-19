"""The ninth bundle (ai.causeClosingJson, ai.causeEndedFirst, ai.causeJsonQuotes) and the ended note's two fixes: off, the notes, the
prompt and the records are the bytes they were. Names here are written for this test."""
import json

import pytest

from app.services.ai import cause_closing_json as cj
from app.services.ai import cause_ended_note as ended
from app.services.ai import cause_mode, noise_guard, prompts
from app.services.ai import cause_verify as cv
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_MODE", "AI_CAUSE_NO_NOTE", "AI_CAUSE_ENDED_NOTE", "AI_CAUSE_NOTE_TURNS", "AI_CAUSE_CLOSING_JSON",
            "AI_CAUSE_ENDED_FIRST", "AI_CAUSE_JSON_QUOTES", "AI_CAUSE_EVIDENCE_VERBATIM", "AI_CAUSE_NOISE_GUARD")
ASK = "Why does app-1 in ns-1 keep restarting? End with a JSON object."
ASK_PLAIN = "Why does app-1 in ns-1 keep restarting?"
GOOD = 'It ran out of memory.\n\n{"root_cause": "Deployment/ns-1/app-1", "evidence": ["x"]}'
BROKEN = 'It ran out of memory.\n\n{"root_cause": "Deployment/ns-1/app-1", "evidence": ["a "b" c"]}'
OLD_POD = "app-1-7c9d8b6f5-bcdfg"
GONE = {"background": "stopped", "ended_because": "gone"}


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def call(n, tool, result, **args):
    args.setdefault("namespace", "ns-1")
    return cv.Call(n, tool, args, True, json.dumps(result))


def row(name, kind="Pod", **more):
    return {"kind": kind, "name": name, "namespace": "ns-1", "severity": "warning", **more}


def issues(*rows):
    return call(1, "issues", {"other": list(rows)})


def a_turn(monkeypatch, ask=ASK, **env):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_NOTE_TURNS", "true")
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    turn = cause_mode.chat_turn(ask, ALL_TOOLS)
    assert turn is not None
    turn.calls = [issues(row(OLD_POD, **GONE))]
    return turn


# ---- the ended note's two fixes ---------------------------------------------------------------------------------------


def test_a_jobs_pod_is_not_a_pod_of_a_deployment_whose_name_starts_its_name():
    api = 'x\n\n{"cause": "Deployment/ns-1/api"}'
    assert ended.find(api, [issues(row("api-migrate-bcdfg", **GONE))]) is None
    assert ended.find(api, [issues(row("api-7c9d8b6f5-bcdfg", **GONE))]) is not None
    assert ended.find(api, [issues(row("api-7c9d8b6f5-abcde", **GONE))]) is None  # vowels are not in the alphabet
    cron = 'x\n\n{"cause": "CronJob/ns-1/nightly"}'
    assert ended.find(cron, [issues(row("nightly-28123456-bcdfg", **GONE))]) is not None
    assert ended.find(cron, [issues(row("nightly-28123456", kind="Job", **GONE))]) is None  # a Job row is not a pod or ReplicaSet row


def test_a_failing_deployment_row_keeps_a_replicaset_cause_from_its_note():
    rs = 'x\n\n{"cause": "ReplicaSet/ns-1/app-1-7c9d8b6f5"}'
    mine = row("app-1-7c9d8b6f5", kind="ReplicaSet", **GONE)
    assert ended.find(rs, [issues(mine)]) is not None
    assert ended.find(rs, [issues(mine, row("app-1", kind="Deployment"))]) is None
    assert ended.find(rs, [issues(mine, row("app-1", kind="Deployment", **GONE))]) is not None
    assert ended.find(rs, [issues(mine, row("other", kind="Deployment"))]) is not None
    assert ended.find(rs, [issues(mine, row("app-1-7c9d8b6f5-bcdfg"))]) is None  # its own pod still there


# ---- ai.causeClosingJson ----------------------------------------------------------------------------------------------


def test_the_state_of_an_ending_object():
    assert cj.state(GOOD) == ("ok", "")
    assert cj.state(GOOD + "\n```")[0] == "ok"
    assert cj.state('x\n```json\n{"a": "b"}\n```')[0] == "ok"
    kind, where = cj.state(BROKEN)
    assert kind == "broken" and "character" in where
    assert cj.state("It ran out of memory.\n\nNext steps: look.")[0] == "missing"
    assert cj.state("")[0] == "missing" and cj.state(None)[0] == "missing"
    block = '```hypotheses\n{"main": "h1", "hypotheses": []}\n```'
    assert cj.state(f"text\n\n{block}\n\n{GOOD.split(chr(10))[-1]}")[0] == "ok"
    assert cj.state(f"text\n\n{GOOD.split(chr(10))[-1]}\n\n{block}")[0] == "ok"
    assert cj.state(f"text\n\n{block}")[0] == "missing"
    assert cj.state('{"a": 1} and then more words')[0] == "missing"


def test_only_a_question_that_names_json_asks_for_one():
    assert cj.asked(ASK) and cj.asked("answer in json") and not cj.asked(ASK_PLAIN) and not cj.asked(None)
    assert cj.asked("원인을 JSON으로 답해줘") and cj.mentions("JSON형식으로") and not cj.mentions("GSON") and not cj.asked("a jsonnet file") and not cj.asked("GSON")


def test_an_object_with_many_inner_braces_is_not_broken_and_an_unclosed_block_is_left_out():
    many = '{"cause": "Deployment/ns-1/a", "pods": [' + ", ".join('{"n": %d}' % i for i in range(60)) + "]}"
    assert cj.state("text\n\n" + many) == ("ok", "")
    assert cj.state("text\n\n" + GOOD.split(chr(10))[-1] + '\n```hypotheses\n{"main": "h1", "hypotheses": []}')[0] == "ok"
    assert cj.state('text\n```hypotheses\n{"main": "h1", "hypotheses": []}')[0] == "missing"


def test_off_a_broken_draft_gets_no_note_and_the_turn_is_as_it_was(monkeypatch):
    turn = a_turn(monkeypatch)
    assert turn.json_asked is False and turn.may_note() is False
    assert turn.note_before_answer(steps_left=9, draft=BROKEN) is None
    assert turn.record_checks() == {"noted": [], "kept": [], "notes": 0, "note_gate": "no_note"}
    assert turn.json_lost(GOOD, "no object") is False


def test_on_a_draft_with_no_parsing_object_gets_one_note_and_no_second(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert turn.json_asked and turn.skip_gate() is False and turn.may_note() is True
    note = turn.note_before_answer(steps_left=9, draft=BROKEN)
    assert note and "does not parse" in note and "Closing JSON" in note and "not shown to the user" in note
    assert turn.json_notes == 1 and turn.json_state == "broken" and turn.notes == 0
    assert turn.may_note() is False and turn.note_before_answer(steps_left=9, draft=BROKEN) is None
    assert turn.record_checks()["json_note"] == "broken" and "note_gate" not in turn.record_checks()


def test_a_missing_object_is_noted_too_and_a_parsing_one_is_not(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert turn.note_before_answer(steps_left=9, draft=GOOD) is None and turn.json_notes == 0
    note = turn.note_before_answer(steps_left=9, draft="It ran out of memory.")
    assert note and "does not end with the JSON the question asks for" in note and turn.json_state == "missing"


def test_no_note_without_a_run_left_without_a_draft_or_for_a_question_that_names_no_json(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert turn.note_before_answer(steps_left=1, draft=BROKEN) is None and turn.note_before_answer(steps_left=9, draft=None) is None
    plain = a_turn(monkeypatch, ask=ASK_PLAIN, AI_CAUSE_CLOSING_JSON="true")
    assert plain.json_asked is False and plain.note_before_answer(steps_left=9, draft=BROKEN) is None


def test_an_alert_investigation_is_left_to_its_report(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_CLOSING_JSON", "true")
    turn = cause_mode.investigation_turn(ALL_TOOLS)
    assert turn.json_asked is False and turn.note_before_answer(steps_left=9, draft=BROKEN) is None


def test_with_the_other_notes_on_the_object_note_comes_after_them_and_changes_nothing_else(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS)
    monkeypatch.setenv("AI_CAUSE_CLOSING_JSON", "true")
    both = cause_mode.chat_turn(ASK, ALL_TOOLS)
    assert on.prompt == both.prompt
    off_note = on.note_before_answer(steps_left=9, draft=GOOD)
    assert both.note_before_answer(steps_left=9, draft=GOOD) == off_note
    assert both.json_notes == 0


def test_a_run_that_loses_the_object_leaves_the_draft_that_had_it(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert turn.json_lost(GOOD, "It ran out of memory. Next steps: look.") is True
    assert turn.json_lost(GOOD, BROKEN) is True
    assert turn.json_lost(GOOD, GOOD) is False
    assert turn.json_lost(BROKEN, "no object") is False  # the draft had none to leave
    assert turn.json_lost(None, "x") is False and turn.json_lost(GOOD, "") is True  # a run that wrote nothing leaves the draft


# ---- ai.causeEndedFirst -----------------------------------------------------------------------------------------------


def test_off_the_gate_of_a_short_run_comes_before_the_check(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    assert turn.note_before_answer(steps_left=1, draft="no cause named") is None and turn.note_gate == "steps_left"
    assert turn.ended_missed is False and "ended_missed" not in turn.record_checks()


def test_on_the_check_runs_first_and_the_gate_names_a_found_ended_cause_only(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    assert turn.note_before_answer(steps_left=1, draft="no cause named") is None and turn.note_gate == "nothing"
    assert turn.ended_missed is False
    assert turn.note_before_answer(steps_left=1, draft=GOOD) is None and turn.note_gate == "steps_left"
    assert turn.ended_missed is True and turn.record_checks()["ended_missed"] is True and turn.notes == 0
    turn.offered = frozenset()
    assert turn.note_before_answer(steps_left=9, draft=GOOD) is None and turn.note_gate == "not_offered"
    turn.offered = frozenset(t["function"]["name"] if "function" in t else t["name"] for t in ALL_TOOLS)
    note = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true").note_before_answer(steps_left=9, draft=GOOD)
    assert note and "Ended: Deployment/ns-1/app-1" in note


def test_the_switch_needs_the_ended_note(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "true")
    monkeypatch.setenv("AI_CAUSE_ENDED_FIRST", "true")
    assert not ended.first_on()
    monkeypatch.setenv("AI_CAUSE_ENDED_NOTE", "true")
    assert ended.first_on()


def test_a_subscription_keeps_two_calls_for_the_ended_note_until_it_is_given(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")
    assert noise_guard.reserve(turn) == 0
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    assert noise_guard.reserve(turn) == noise_guard.PART and noise_guard.withheld(turn, 5, 12) is False
    assert noise_guard.reserve(None) == 0
    assert turn.note_before_answer(steps_left=9, draft=GOOD)
    assert noise_guard.reserve(turn) == 0


def test_the_counter_checks_reserve_is_what_it_was(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_NOISE_GUARD="true")
    turn.counter = True
    monkeypatch.setenv("AI_CAUSE_NO_NOTE", "false")  # the counter check's reserve needs notes to be possible
    off = (noise_guard.reserve(turn), noise_guard.withheld(turn, 8, 12), noise_guard.withheld(turn, 10, 12))
    assert off[0] == noise_guard.RESERVE and off[1:] == (True, True)
    monkeypatch.setenv("AI_CAUSE_ENDED_FIRST", "true")
    assert (noise_guard.reserve(turn), noise_guard.withheld(turn, 8, 12), noise_guard.withheld(turn, 10, 12)) == off


# ---- ai.causeJsonQuotes -----------------------------------------------------------------------------------------------


def test_the_quote_line_is_in_the_general_prompt_once_and_off_the_prompt_is_the_bytes_it_was(monkeypatch):
    off = prompts.system_message()
    monkeypatch.setenv("AI_CAUSE_JSON_QUOTES", "true")
    assert prompts.system_message() == off  # no cause mode
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    on = prompts.system_message()
    assert on.count(prompts.JSON_QUOTES_LINE) == 1 and on != off
    monkeypatch.setenv("AI_CAUSE_EVIDENCE_VERBATIM", "true")
    both = prompts.system_message()
    assert both.index(prompts.EVIDENCE_VERBATIM_LINE) < both.index(prompts.JSON_QUOTES_LINE)
    assert "큰따옴표" in prompts.JSON_QUOTES_LINE and "끝에" not in prompts.JSON_QUOTES_LINE
