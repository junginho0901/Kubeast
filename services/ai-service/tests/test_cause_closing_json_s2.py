"""ai.causeClosingJson: the ruled-out part goes in front of the closing object the question asked for. Names here are written for this test."""

from app.services.ai import cause_ledger
from tests.test_cause_aifix9 import a_turn
from tests.test_cause_aifix9_stream import OBJECT


def test_with_a_json_ending_the_ruled_out_part_goes_in_front_of_the_closing_object_and_off_it_is_as_it_was():
    from tests.test_cause_ledger import CLOSED, RULED_OUT, TEXT, three

    text = f"{TEXT}\n\n{OBJECT}\n\n{CLOSED}"
    off = cause_ledger.shown(text, three(), korean=False)
    on = cause_ledger.shown(text, three(), korean=False, json_ending=True)
    assert off.endswith(RULED_OUT) and on.endswith(OBJECT)
    assert on.index(RULED_OUT) < on.index(OBJECT) and on.startswith(TEXT)
    fenced = f"{TEXT}\n\n```json\n{OBJECT}\n```\n\n{CLOSED}"
    assert cause_ledger.shown(fenced, three(), korean=False, json_ending=True).endswith("```")
    no_object = f"{TEXT}\n\n{CLOSED}"
    assert cause_ledger.shown(no_object, three(), korean=False, json_ending=True) == cause_ledger.shown(no_object, three(), korean=False)


def test_a_turn_that_asked_for_json_shows_nothing_of_its_answer_before_its_end(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert turn.visible("It ran out of memory.") == 0
    plain = a_turn(monkeypatch, ask="Why does app-1 in ns-1 keep restarting?", AI_CAUSE_CLOSING_JSON="true")
    assert plain.visible("It ran out of memory.") == len("It ran out of memory.")
