"""ai.causeClosingJson: the closing object's note offers no KEEP_DRAFT with ai.causeNoteKeepDraft on. Names here are written for this test."""
import pytest

from app.services.ai import cause_mode
from tests.test_cause_aifix9 import BROKEN, a_turn
from tests.test_cause_aifix9_stream import ASK as ASK_S, OBJECT, SWITCH
from tests.test_cause_mode_subscription import CHECKING, DESCRIBE, ClaudeCode, chat, notes_of, shown


def test_the_closing_objects_note_offers_no_keep_draft_and_the_axes_note_still_does(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true", AI_CAUSE_NOTE_KEEP_DRAFT="true")
    note = turn.note_before_answer(steps_left=9, draft=BROKEN)
    assert "does not parse" in note and "KEEP_DRAFT" not in note and "write your whole answer" in note
    assert "KEEP_DRAFT" in cause_mode.note_text([], frozenset(), checks="- a line")  # the other notes keep it
    assert "KEEP_DRAFT" in cause_mode.note_text([], frozenset(), checks="- a line", keep=True)
    assert "KEEP_DRAFT" not in cause_mode.note_text([], frozenset(), checks="- a line", keep=False)


@pytest.mark.asyncio
async def test_with_both_switches_a_run_that_fixes_the_object_is_the_answer(monkeypatch):
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (f"The key is gone.\n\n{BROKEN}", [])], [("", []), (f"The key is gone.\n\n{OBJECT}", [])])
    turn = await chat(monkeypatch, question=ASK_S, cc=cc, env={**SWITCH, "AI_CAUSE_NO_NOTE": "true", "AI_CAUSE_NOTE_KEEP_DRAFT": "true"})
    (note,) = notes_of(cc.requests[1]["messages"])
    assert "KEEP_DRAFT" not in note and OBJECT in shown(turn)
