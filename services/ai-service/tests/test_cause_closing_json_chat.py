"""ai.causeClosingJson through a whole AI Chat turn: the answer shown and saved ends with the JSON object the question asked for, the
ruled-out part in front of it; and a draft whose object does not parse, given its note while ai.causeNoNote is on, stays when the run
after the note writes nothing. Names here are written for this test."""
import pytest

from tests.test_cause_aifix9 import BROKEN, a_turn
from tests.test_cause_ledger import CLOSED, READS, RESULTS, RULED_OUT, TEXT
from tests.test_cause_mode import chat
from tests.test_chat_turn_edges import text_chunk

Q = "Why does app-1 in ns-1 keep crashing? Answer in JSON."
OBJ = '{"cause": "Deployment/ns-1/app-1"}'


@pytest.mark.asyncio
async def test_an_answer_the_question_asked_to_end_with_json_ends_with_it_on_screen_and_saved(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_CLOSING_JSON", "true")
    shown, saved, _ = await chat(monkeypatch, Q, READS + [[text_chunk(f"{TEXT}\n\n{OBJ}\n\n{CLOSED}")]], RESULTS)
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    for text in (shown, kept["content"]):
        assert text.rstrip().endswith(OBJ) and RULED_OUT in text and text.index(RULED_OUT) < text.index(OBJ)
        assert "```hypotheses" not in text


@pytest.mark.asyncio
async def test_off_the_ruled_out_part_ends_the_answer_as_it_did(monkeypatch):
    shown, _, _ = await chat(monkeypatch, Q, READS + [[text_chunk(f"{TEXT}\n\n{OBJ}\n\n{CLOSED}")]], RESULTS)
    assert shown.endswith(RULED_OUT) and shown.index(OBJ) < shown.index(RULED_OUT)


def test_with_no_other_note_a_run_after_the_note_for_a_broken_object_that_writes_nothing_leaves_the_draft(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert turn.note_before_answer(steps_left=9, draft=BROKEN) and turn.json_notes == 1
    assert turn.json_lost(BROKEN, "") is True and turn.json_lost(BROKEN, "  \n") is True
    fresh = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    assert fresh.json_lost(BROKEN, "") is False  # no note was given and the draft had no object
