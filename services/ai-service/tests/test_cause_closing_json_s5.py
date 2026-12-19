"""ai.causeClosingJson: an API-key call that fails after the closing object's note leaves the draft. Names here are written for this test."""
import pytest

from tests.test_cause_aifix9 import BROKEN
from tests.test_cause_aifix9_stream import ASK as ASK_S, SWITCH, _stream
from tests.test_cause_mode_subscription import DRAFT, chat, kept, shown


@pytest.mark.asyncio
async def test_with_an_api_key_a_failed_call_after_the_closing_objects_note_leaves_the_draft(monkeypatch):
    draft = f"{DRAFT}\n\n{BROKEN}"
    turn = await chat(monkeypatch, provider="openai", question=ASK_S, env={**SWITCH, "AI_CAUSE_NO_NOTE": "true"},
                      replies=[_stream(draft), RuntimeError("planted 429"), RuntimeError("planted 429")])
    assert BROKEN in shown(turn) and not any(isinstance(e, dict) and "error" in e for e in turn.events)
    assert kept(turn)["usage"]["cause_checks"]["note_run_failed"]
