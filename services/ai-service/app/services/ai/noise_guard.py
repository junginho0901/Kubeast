"""ai.causeNoiseGuard (AI_CAUSE_NOISE_GUARD, chart ai.causeNoiseGuard, off by default, nothing without ai.causeMode): three
lines in the cause question mode's rules (cause_mode.RULES) that keep a start-up race or a node-level fault from
becoming the main cause, and a line set aside from being closed without a call.

What the lines say, in general terms only:
- before such a finding is named the main cause it is set beside what still happens now (the current issue rows, the
  endpoints, the error lines that keep coming): a cause that explains only a moment that is over, or a line off the
  request path, is a side finding;
- a line read as decisive for an object on the symptom's way is set aside as unrelated only with a call that shows it
  does not hold or does not connect to the symptom; what cannot be connected and cannot be disproved stays open;
- when the calls run short, the read that can refute the main cause comes before the wide reads, and a main cause no call
  tried to refute is said to be a guess.

The lines name no tool to call, no object, no log text and no outcome. They go after RULES in the chat's prompt
(cause_mode.chat_turn) and in an alert investigation's (investigation/prompt.py); off, neither is changed by a byte. The
checks of cause_verify are not changed: start_up_only already reads an answer whose evidence is only a start-up error that
ended, and unaddressed one that leaves a failing object unnamed; what these lines add is the weighing before the answer.
"""
from __future__ import annotations

from app.services import switch


def on() -> bool:
    """AI_CAUSE_NOISE_GUARD (chart ai.causeNoiseGuard, off by default) while AI_CAUSE_MODE is on, read with the one switch
    rule (app/services/switch.py), at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_NOISE_GUARD") and cause_mode.on()


RULES = (
    "- Before you name a start-up race or a node-level fault (the node agent, its certificates, its "
    "clock or disk housekeeping) as the main cause, set it beside what still happens now: the current issue rows, the "
    "endpoints, the error lines that keep coming. A main cause has to be able to produce what was reported and what goes "
    "on now; one that explains only a moment that is over, or a line that is not on the request's way, is a side finding: "
    "keep looking.\n"
    "- A line you read for an object on the symptom's way is set aside as unrelated only with a call whose result shows "
    "that what it states does not hold or does not connect to the symptom. A line you cannot connect and cannot disprove "
    "stays open; do not close it for how it looks.\n"
    "- When few calls are left, make the read that could refute the main cause first and the wide reads after it. A main "
    "cause no call tried to refute is a guess: say so.\n"
)


PART = 2  # the model calls one note's run or the check's run takes: one to read what it asks for, one to answer
RESERVE = 2 * PART  # a draft's note (when one comes before the check) and then the check: each a draft, then PART calls


def reserve(cause) -> int:
    """The last RESERVE model calls of a loop are kept for the check of the main cause (ai.causeCounterCheck, whose
    cause_counter._room gives no_call_left under two) while it may still be asked: the first draft is written at
    max_steps - RESERVE with no tool, a note given for it is followed by PART calls and the second draft, written at
    max_steps - PART with no tool, meets the check with PART calls left. 0 (the loop as it was) with the switch or the
    cause mode off, for no counter check, once it was asked or the notes are used, and for no tool offered."""
    return _counter_reserve(cause) or _ended_reserve(cause)


def _counter_reserve(cause) -> int:
    from app.services.ai import cause_mode

    if cause is None or not on() or not getattr(cause, "counter", False) or not getattr(cause, "offered", None):
        return 0
    if getattr(cause, "countered", False) or getattr(cause, "notes", 0) >= cause_mode.max_notes():
        return 0
    return RESERVE


def _ended_reserve(cause) -> int:
    """ai.causeEndedFirst: PART calls kept on a Claude subscription for the ended note while it may still come (the run's limit
    is lower by them, and a run stopped there writes its draft with no tool, as with the counter check); 0 otherwise."""
    from app.services.ai import cause_ended_note

    if cause is None or not getattr(cause, "offered", None) or not cause_ended_note.first_on():
        return 0
    return PART if cause._ended_note_open() else 0


def withheld(cause, step: int, max_steps: int) -> bool:
    """Whether the tools are withheld from call `step` of `max_steps` (the API-key loops): at the two draft calls of
    reserve(), when the loop has a reading call before the first."""
    if not _counter_reserve(cause) or max_steps - RESERVE < 2:
        return False
    return step in (max_steps - RESERVE, max_steps - PART)


def rules() -> str:
    """RULES with the switch on (and the cause mode), else "" (the prompt as it was)."""
    return RULES if on() else ""
