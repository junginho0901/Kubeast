"""ai.causeClosingJson: a chosen model that writes the answer is given no closing object note for the reading model's draft. Names here are written for this test."""
import pytest

from tests.test_cause_aifix9 import BROKEN
from tests.test_cause_aifix9_stream import ASK as ASK_S, OBJECT, SWITCH
from tests.test_cause_conclusion import Chosen, answer
from tests.test_cause_mode_subscription import CHECKING, DESCRIBE, api_replies, chat, shown


@pytest.mark.asyncio
async def test_a_chosen_model_that_writes_the_answer_is_given_no_note_for_the_reading_models_draft(monkeypatch):
    chosen = Chosen(answer(f"The key is gone.\n\n{OBJECT}"))
    replies = api_replies((CHECKING, [DESCRIBE]), (f"The key is gone.\n\n{BROKEN}", []), ("never asked", []))
    turn = await chat(monkeypatch, provider="anthropic", question=ASK_S, replies=replies, chosen=chosen,
                      env={**SWITCH, "AI_CAUSE_NO_NOTE": "true"})
    assert len(turn.sent) == 2 and OBJECT in shown(turn)
    assert not any("Closing JSON" in str(m.get("content")) for r in turn.sent for m in r["messages"])
