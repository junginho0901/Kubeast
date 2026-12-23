"""ai.causeClosingJson: a run or call that writes nothing after the closing object's note leaves the draft. Names here are written for this test."""
import pytest

from tests.test_cause_aifix9_stream import ASK as ASK_S, OBJECT, SWITCH, _stream
from tests.test_cause_mode_subscription import CHECKING, DESCRIBE, DRAFT, ClaudeCode, chat, kept, shown


@pytest.mark.asyncio
async def test_a_subscription_run_that_writes_nothing_after_the_note_leaves_the_draft(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), ("", [])])
    turn = await chat(monkeypatch, question=ASK_S, cc=cc, env=SWITCH)
    assert len(cc.requests) == 2 and OBJECT in shown(turn)
    assert kept(turn)["usage"]["cause_checks"]["json_kept"] is True


@pytest.mark.asyncio
async def test_an_api_call_that_writes_nothing_after_the_note_leaves_the_draft(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    turn = await chat(monkeypatch, provider="openai", question=ASK_S, env=SWITCH,
                      replies=[_stream(draft), []])
    assert OBJECT in shown(turn) and "wrote no answer" not in shown(turn)
    assert kept(turn)["usage"]["cause_checks"]["json_kept"] is True
