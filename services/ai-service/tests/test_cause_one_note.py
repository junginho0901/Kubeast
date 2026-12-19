"""ai.causeOneNote (AI_CAUSE_ONE_NOTE): with it on, one note at most, and none for the axes or objects no call read alone; the
checks' findings and an open hypothesis still get theirs. Off, the notes are as they were (test_cause_verify.py)."""
import json

import pytest

from app.services.ai import cause_mode
from tests.test_cause_verify import FAILING, ISSUES_APP2, _turn


@pytest.fixture
def one_note(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")


def issues_turn():
    turn = _turn("issues", "timeline")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    return turn


def test_the_switch_needs_the_cause_mode_and_is_off_by_default(monkeypatch):
    monkeypatch.delenv("AI_CAUSE_ONE_NOTE", raising=False)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert not cause_mode.one_note_on() and cause_mode.max_notes() == cause_mode.MAX_NOTES == 2
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    assert cause_mode.one_note_on() and cause_mode.max_notes() == 1
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert not cause_mode.one_note_on() and cause_mode.max_notes() == 2


def test_an_unread_axis_alone_gives_no_note(one_note):
    turn = issues_turn()
    assert turn.note_before_answer(steps_left=5, draft="Nothing is wrong.") is None
    assert turn.notes == 0 and not turn.noted


def test_the_axes_alone_give_the_note_they_gave_with_the_switch_off(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.delenv("AI_CAUSE_ONE_NOTE", raising=False)
    turn = issues_turn()
    assert turn.note_before_answer(steps_left=5, draft="Nothing is wrong.") == cause_mode.note_text(["changes"], turn.offered)


def test_a_finding_gives_the_one_note_with_the_unread_axes_in_it_and_no_second(one_note):
    turn = issues_turn()
    note = turn.note_before_answer(steps_left=6, draft=FAILING)
    assert note is not None and "Not read" in note
    assert turn.notes == 1 and not turn.may_note()
    for _ in range(3):  # the same failing answer again: no second note, the answer is kept
        assert turn.note_before_answer(steps_left=4, draft=FAILING) is None
    turn.keep(FAILING)
    assert turn.record_checks()["notes"] == 1


def test_the_second_check_asks_for_no_note_the_one_note_used(one_note, monkeypatch):
    from app.services.ai import cause_counter

    monkeypatch.setenv("AI_CAUSE_COUNTER_CHECK", "true")
    turn = issues_turn()
    turn.notes = 1
    assert cause_counter._room(turn, steps_left=5) == "no_note_left"
