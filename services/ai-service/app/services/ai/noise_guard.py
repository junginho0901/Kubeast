"""ai.causeNoiseGuard (AI_CAUSE_NOISE_GUARD, chart ai.causeNoiseGuard, off by default, nothing without ai.causeMode): three
lines in the cause question mode's rules (cause_mode.RULES) that keep a start-up race or the noise of the machine the
cluster runs on from becoming the main cause, and a line set aside from being closed without a call.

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
    "- Before you name a start-up race or a fault of the machine the cluster runs on (a node agent, its certificates, its "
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


RESERVE = 2  # the model calls the loop keeps for the counter check: one to read what it asks for, one to answer


def reserve(cause) -> int:
    """The last RESERVE model calls of a loop are kept for the check of the main cause (ai.causeCounterCheck, whose
    cause_counter._room gives no_call_left under two): the loop withholds the tools one call earlier, at
    max_steps - RESERVE, so the draft's note and the check's turn have the calls they need. 0 (the loop as it was) with
    the switch or the cause mode off, for no counter check, and for no tool offered."""
    if cause is None or not on() or not getattr(cause, "counter", False) or not getattr(cause, "offered", None):
        return 0
    return RESERVE


def rules() -> str:
    """RULES with the switch on (and the cause mode), else "" (the prompt as it was)."""
    return RULES if on() else ""
