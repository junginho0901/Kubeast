"""The tenth bundle: ai.causeEndedFirst counts a subscription's turns in model responses, as a run's turn limit does (the record
says the first run's limit and why it ended), and ai.causeJsonFirst gives the closing object's note before a draft is restored.
Names here are written for this test."""
import pytest

from app.services.ai import cause_mode, noise_guard
from tests.test_cause_aifix9 import ASK, BROKEN, GOOD, a_turn  # noqa: F401  (fixture `clean` is autouse there)
from tests.test_cause_aifix9_stream import (ASK as ASK_S, ENDED_ENV, OBJECT, SWITCH, _ended_found)
from tests.test_cause_mode_subscription import (CHECKING, DESCRIBE, DRAFT, USAGE, ClaudeCode, chat, kept, notes_of, shown)


class Counted(ClaudeCode):
    """Claude Code's runs as the real turn counts them: more `num_turns` than usage lines (one line per model response)."""

    def __init__(self, *runs, num_turns=22, lines=9):
        super().__init__(*runs)
        self.num_turns, self.lines = num_turns, lines

    async def turn(self, **kw):
        out = kw["out"]
        async for event in super().turn(**kw):
            yield event
        if out.finish_reason == "stop":
            out.cc_turns, out.calls = self.num_turns, [dict(USAGE) for _ in range(self.lines)]


def _limits(cc):
    return [r["kw"].get("turn_limit") for r in cc.requests]


@pytest.mark.asyncio
async def test_a_long_run_in_claude_codes_count_still_leaves_the_note_its_calls_when_its_responses_are_few(monkeypatch):
    from app.services import claude_code

    _ended_found(monkeypatch)
    cc = Counted([(CHECKING, [DESCRIBE]), ("ENDEDCAUSE draft.", [])], [("", []), ("Still failing now: the final answer.", [])])
    turn = await chat(monkeypatch, cc=cc, env={**ENDED_ENV, "AI_CAUSE_NOTE_TURNS": "true"})
    checks = kept(turn)["usage"]["cause_checks"]
    assert checks["notes"] == 1 and "ended_missed" not in checks and checks.get("note_gate") is None
    (note,) = notes_of(cc.requests[1]["messages"])
    assert "Ended:" in note and "final answer" in shown(turn)
    assert _limits(cc) == [claude_code.max_turns() - 2, claude_code.max_turns() - 9]
    assert checks["reserve_limit"] == claude_code.max_turns() - 2 and checks["first_stop"] == "stop"
    assert checks["turns_counted"] >= 22 and checks["requests"] >= 9


@pytest.mark.asyncio
async def test_a_run_with_as_many_responses_as_its_limit_leaves_no_calls_for_the_note(monkeypatch):
    from app.services import claude_code

    _ended_found(monkeypatch)
    n = claude_code.max_turns() - 1
    cc = Counted([(CHECKING, [DESCRIBE]), ("ENDEDCAUSE draft.", [])], num_turns=n, lines=n)
    turn = await chat(monkeypatch, cc=cc, env=ENDED_ENV)
    checks = kept(turn)["usage"]["cause_checks"]
    assert len(cc.requests) == 1 and checks["ended_missed"] is True and checks["first_stop"] == "stop"


@pytest.mark.asyncio
async def test_off_the_turns_and_the_record_are_as_they_were(monkeypatch):
    _ended_found(monkeypatch)
    env = {k: v for k, v in ENDED_ENV.items() if k != "AI_CAUSE_ENDED_FIRST"}
    cc = Counted([(CHECKING, [DESCRIBE]), ("ENDEDCAUSE draft.", [])])
    turn = await chat(monkeypatch, cc=cc, env=env)
    checks = kept(turn)["usage"].get("cause_checks") or {}
    assert not ({"reserve_limit", "first_stop", "reserve_cut"} & set(checks)) and cc.requests[0]["kw"] == {}


@pytest.mark.asyncio
async def test_a_cut_first_run_leaves_the_flag_when_the_counter_checks_reserve_is_the_lower_limit(monkeypatch):
    from app.services import claude_code

    _ended_found(monkeypatch)
    monkeypatch.setattr(noise_guard, "_counter_reserve", lambda cause: noise_guard.RESERVE)
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), "max_turns"], [("ENDEDCAUSE draft.", [])], [("", []), ("Still failing: the final answer.", [])])
    turn = await chat(monkeypatch, cc=cc, env=ENDED_ENV)
    checks = kept(turn)["usage"]["cause_checks"]
    assert _limits(cc)[0] == claude_code.max_turns() - noise_guard.RESERVE
    assert checks["reserve_cut"] is True and checks["first_stop"] == "max_turns"
    assert checks["reserve_limit"] == claude_code.max_turns() - noise_guard.RESERVE


# ---- ai.causeJsonFirst ----

OBJECT_END = '{"root_cause": "Deployment/ns-1/app-1", "evidence": ["tail"]}'
JSON_ENV = {**SWITCH, "AI_CAUSE_JSON_FIRST": "true"}


def test_the_draft_is_restored_only_when_the_note_for_the_object_cannot_come(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true")
    lost = "It ran out of memory. Next steps: look."
    assert turn.json_lost(GOOD, lost, 5) is True  # off: as it was
    monkeypatch.setenv("AI_CAUSE_JSON_FIRST", "true")
    assert turn.json_lost(GOOD, lost) is True  # no count of calls given: as it was
    assert turn.json_lost(GOOD, lost, 1) is True and turn.json_lost(GOOD, lost, 2) is False
    assert turn.json_lost(GOOD, BROKEN, 5) is False and turn.json_lost(GOOD, GOOD, 5) is False
    turn.json_notes = 1
    assert turn.json_lost(GOOD, lost, 5) is True
    monkeypatch.setenv("AI_CAUSE_CLOSING_JSON", "false")
    assert turn.json_lost(GOOD, lost, 5) is False


@pytest.mark.asyncio
async def test_a_run_after_a_note_that_loses_the_object_is_given_the_note_for_it_before_the_draft_is_restored(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    lost = "The key is gone. Next steps: look."
    final = f"The key is gone.\n\n{OBJECT}"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), (lost, [])], [("", []), (final, [])])
    turn = await chat(monkeypatch, question=ASK_S, cc=cc, env=JSON_ENV)
    assert len(cc.requests) == 3
    assert "JSON" in notes_of(cc.requests[2]["messages"])[-1]
    checks = kept(turn)["usage"]["cause_checks"]
    assert checks["json_note"] == "missing" and "json_kept" not in checks
    assert OBJECT in shown(turn) and "Next steps" not in shown(turn)


@pytest.mark.asyncio
async def test_off_the_same_runs_leave_the_draft_with_the_object_as_they_did(monkeypatch):
    draft = f"{DRAFT}\n\n{OBJECT}"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), ("The key is gone. Next steps: look.", [])])
    turn = await chat(monkeypatch, question=ASK_S, cc=cc, env=SWITCH)
    assert len(cc.requests) == 2 and kept(turn)["usage"]["cause_checks"]["json_kept"] is True


def test_a_text_of_white_space_after_a_note_leaves_the_draft_even_with_the_object_first(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_CLOSING_JSON="true", AI_CAUSE_JSON_FIRST="true")
    assert turn.json_lost(GOOD, "\n\n", 5) is True and turn.json_lost(GOOD, "no object", 5) is False


@pytest.mark.asyncio
async def test_with_an_api_key_the_call_after_a_note_that_loses_the_object_is_given_the_note_for_it_first(monkeypatch):
    from tests.test_cause_aifix9_stream import _stream

    draft = f"{DRAFT}\n\n{OBJECT}"
    final = f"The key is gone.\n\n{OBJECT}"
    turn = await chat(monkeypatch, provider="openai", question=ASK_S, env=JSON_ENV,
                      replies=[_stream(draft), _stream("The key is gone. Next steps: look."), _stream(final)])
    checks = kept(turn)["usage"]["cause_checks"]
    assert checks["json_note"] == "missing" and "json_kept" not in checks
    assert OBJECT in shown(turn) and "Next steps" not in shown(turn)


@pytest.mark.asyncio
async def test_with_an_api_key_and_the_object_first_off_the_draft_stands_as_before(monkeypatch):
    from tests.test_cause_aifix9_stream import _stream

    draft = f"{DRAFT}\n\n{OBJECT}"
    turn = await chat(monkeypatch, provider="openai", question=ASK_S, env=SWITCH,
                      replies=[_stream(draft), _stream("The key is gone. Next steps: look.")])
    assert kept(turn)["usage"]["cause_checks"]["json_kept"] is True


# ---- the answer text before an ended or object note, for the record ----

def test_the_record_keeps_the_text_before_an_ended_or_object_note_with_its_cut(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    assert turn.note_before_answer(steps_left=5, draft=GOOD) is not None
    (one,) = turn.pre_note
    assert one == {"kind": "ended", "text": GOOD, "cut": False}
    assert turn.record_checks()["pre_note"] == [one]


def test_a_text_over_the_limit_keeps_its_first_and_last_parts_so_its_closing_object_stays(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    long = "first " + "x" * (cause_mode.PRE_NOTE_CHARS + 5) + "\n" + OBJECT_END
    turn._keep_pre_note("json", long)
    (one,) = turn.pre_note
    assert one["cut"] is True and one["text"].startswith("first ") and one["text"].endswith(OBJECT_END)
    assert cause_mode.PRE_NOTE_GAP in one["text"] and len(one["text"]) <= cause_mode.PRE_NOTE_CHARS + len(cause_mode.PRE_NOTE_GAP)
    exact = "y" * cause_mode.PRE_NOTE_CHARS
    turn.pre_note.clear()
    turn._keep_pre_note("ended", exact)
    assert turn.pre_note[0] == {"kind": "ended", "text": exact, "cut": False}


def test_no_text_is_kept_off_or_when_no_such_note_comes(monkeypatch):
    turn = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true")  # the switches of bundle 10 are off
    assert turn.note_before_answer(steps_left=5, draft=GOOD) is not None and turn.pre_note == []
    assert "pre_note" not in turn.record_checks()
    on = a_turn(monkeypatch, AI_CAUSE_ENDED_NOTE="true", AI_CAUSE_ENDED_FIRST="true")
    assert on.note_before_answer(steps_left=5, draft="no cause named here") is None and on.pre_note == []


@pytest.mark.asyncio
async def test_a_subscriptions_saved_record_holds_the_text_before_the_object_note(monkeypatch):
    draft = f"{DRAFT}\n\nno object"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), (f"The key is gone.\n\n{OBJECT}", [])])
    turn = await chat(monkeypatch, question=ASK_S, cc=cc, env={**JSON_ENV, "AI_CAUSE_NO_NOTE": "true"})
    (one,) = kept(turn)["usage"]["cause_checks"]["pre_note"]
    assert one["kind"] == "json" and one["text"].endswith("no object") and one["cut"] is False


@pytest.mark.asyncio
async def test_off_the_saved_record_holds_no_text_before_the_object_note(monkeypatch):
    draft = f"{DRAFT}\n\nno object"
    cc = ClaudeCode([(CHECKING, [DESCRIBE]), (draft, [])], [("", []), (f"The key is gone.\n\n{OBJECT}", [])])
    off = await chat(monkeypatch, question=ASK_S, cc=cc, env={**SWITCH, "AI_CAUSE_NO_NOTE": "true"})
    assert "pre_note" not in kept(off)["usage"]["cause_checks"]


@pytest.mark.asyncio
async def test_with_an_api_key_the_saved_record_holds_the_text_before_the_object_note(monkeypatch):
    from tests.test_cause_aifix9_stream import _stream

    draft = f"{DRAFT}\n\nno object"
    turn = await chat(monkeypatch, provider="openai", question=ASK_S, env={**JSON_ENV, "AI_CAUSE_NO_NOTE": "true"},
                      replies=[_stream(draft), _stream(f"The key is gone.\n\n{OBJECT}")])
    (one,) = kept(turn)["usage"]["cause_checks"]["pre_note"]
    assert one["kind"] == "json" and one["text"].endswith("no object")
