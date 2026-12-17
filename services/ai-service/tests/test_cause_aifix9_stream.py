"""ai.causeClosingJson through a Claude subscription's AI Chat turn: the note for an ending object that does not parse, and the draft
that stands when the run after a note loses its object. Names here are written for this test."""
import pytest

from tests.test_cause_mode_subscription import (CHECKING, DESCRIBE, DRAFT, ClaudeCode, chat, kept, notes_of, shown)

ASK = "Why is ordering-api failing? End with a JSON object."
OBJECT = '{"root_cause": "ConfigMap/ordering/ordering-settings", "evidence": ["lost its key"]}'
BROKEN = '{"root_cause": "ConfigMap/ordering/ordering-settings", "evidence": ["lost "its" key"]}'
SWITCH = {"AI_CAUSE_CLOSING_JSON": "true"}


@pytest.mark.asyncio
async def test_a_draft_whose_object_does_not_parse_is_written_again_once(monkeypatch):
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (f"The key is gone.\n\n{BROKEN}", [])], [("", []), (f"The key is gone.\n\n{OBJECT}", [])])
    turn = await chat(monkeypatch, question=ASK, cc=cc, env={**SWITCH, "AI_CAUSE_NO_NOTE": "true"})
    assert len(cc.requests) == 2
    (note,) = notes_of(cc.requests[1]["messages"])
    assert "does not parse" in note
    assert OBJECT in shown(turn) and BROKEN not in shown(turn)
    assert kept(turn)["usage"]["cause_checks"]["json_note"] == "broken"


@pytest.mark.asyncio
async def test_a_run_after_a_note_that_loses_the_object_leaves_the_draft_that_had_it(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), ("The key is gone. Next steps: look.", [])])
    turn = await chat(monkeypatch, question=ASK, cc=cc, env=SWITCH)
    assert len(cc.requests) == 2 and notes_of(cc.requests[1]["messages"])
    assert OBJECT in shown(turn) and "Next steps" not in shown(turn)
    assert kept(turn)["usage"]["cause_checks"]["json_kept"] is True


@pytest.mark.asyncio
async def test_off_the_same_runs_end_with_the_run_after_the_note(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), ("The key is gone. Next steps: look.", [])])
    turn = await chat(monkeypatch, question=ASK, cc=cc)
    assert "Next steps" in shown(turn) and "json_kept" not in kept(turn)["usage"]["cause_checks"]


@pytest.mark.asyncio
async def test_with_the_ended_check_first_the_first_run_leaves_two_turns_and_off_it_leaves_none(monkeypatch):
    from app.services import claude_code

    env = {"AI_CAUSE_NO_NOTE": "true", "AI_CAUSE_ENDED_NOTE": "true"}
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), ("The key is gone.", [])])
    await chat(monkeypatch, cc=cc, env=env)
    assert cc.requests[0]["kw"] == {}
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), ("The key is gone.", [])])
    await chat(monkeypatch, cc=cc, env={**env, "AI_CAUSE_ENDED_FIRST": "true"})
    assert cc.requests[0]["kw"] == {"turn_limit": claude_code.max_turns() - 2}


def _ended_found(monkeypatch):
    from app.services.ai import cause_ended_note, cause_verify as cv

    monkeypatch.setattr(cause_ended_note, "find", lambda draft, calls, main=None: (
        cv.Found("cause_marked_ended", "- Ended: the cause shows only as ended.", []) if "ENDEDCAUSE" in draft else None))


ENDED_ENV = {"AI_CAUSE_NO_NOTE": "true", "AI_CAUSE_ENDED_NOTE": "true", "AI_CAUSE_ENDED_FIRST": "true"}


@pytest.mark.asyncio
async def test_a_first_run_cut_at_the_reserved_limit_writes_its_draft_with_no_tool_then_gets_the_ended_note(monkeypatch):
    from app.services import claude_code

    _ended_found(monkeypatch)
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), "max_turns"], [("ENDEDCAUSE draft.", [])], [("", []), ("Still failing now: the final answer.", [])])
    turn = await chat(monkeypatch, cc=cc, env=ENDED_ENV)
    limits = [r["kw"].get("turn_limit") for r in cc.requests]
    assert limits == [claude_code.max_turns() - 2, 1, 2] and cc.requests[1]["tools"] == []
    (note,) = notes_of(cc.requests[2]["messages"])
    assert "Ended:" in note
    assert "final answer" in shown(turn) and "ENDEDCAUSE" not in shown(turn)
    checks = kept(turn)["usage"]["cause_checks"]
    assert checks["reserve_cut"] is True and checks["notes"] == 1 and "ended_missed" not in checks


@pytest.mark.asyncio
async def test_a_cut_first_run_with_no_ended_cause_leaves_its_draft_as_the_answer(monkeypatch):
    _ended_found(monkeypatch)
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), "max_turns"], [("A plain draft.", [])])
    turn = await chat(monkeypatch, cc=cc, env=ENDED_ENV)
    assert len(cc.requests) == 2 and "A plain draft." in shown(turn)
    assert kept(turn)["usage"]["cause_checks"]["reserve_cut"] is True and kept(turn)["usage"]["cause_checks"]["notes"] == 0


@pytest.mark.asyncio
async def test_off_a_run_cut_at_its_limit_is_closed_as_it_was_and_records_no_flag(monkeypatch):
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), "max_turns"], [("A closing answer.", [])])
    turn = await chat(monkeypatch, cc=cc, env={"AI_CAUSE_NO_NOTE": "true", "AI_CAUSE_ENDED_NOTE": "true"})
    assert "reserve_cut" not in (kept(turn)["usage"].get("cause_checks") or {})
    assert cc.requests[0]["kw"] == {}


# ---- the API-key loop ----

def _stream(text):
    from tests.test_cause_mode_subscription import text_chunk
    return [text_chunk(text)]


@pytest.mark.asyncio
async def test_with_an_api_key_the_call_after_a_note_that_loses_the_object_leaves_the_draft_that_had_it(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    turn = await chat(monkeypatch, provider="openai", question=ASK, env=SWITCH,
                      replies=[_stream(draft), _stream("The key is gone. Next steps: look.")])
    assert OBJECT in shown(turn) and "Next steps" not in shown(turn)
    assert kept(turn)["usage"]["cause_checks"]["json_kept"] is True
