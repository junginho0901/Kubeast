"""ai.causeLeanNote (AI_CAUSE_LEAN_NOTE, chart ai.causeLeanNote, off by default, nothing without ai.causeMode): two changes to
the note the cause question mode gives before an answer is kept (cause_mode.Turn.note_before_answer).

- A note that holds only axes no call read, or objects of the symptom's way not opened (no check failed, no hypothesis is
  open), is not given when the draft already stands: its hypotheses block is closed, "main" names a hypothesis in the state
  cause and no hypothesis is blocked. The run after a note sends every tool result again, and such a draft already weighed
  them; the draft is then the answer. An answer without a hypotheses block (an alert investigation's report) is never
  taken to stand, and an axis of the requests' traces (ai.causeTraceFirst) not read keeps its note.
- The note that is given tells the model its reader has not seen the draft, and asks for the whole answer again, the cause
  first, then the chain, then the evidence, where it asked for what the checks found to be corrected (an investigation's
  report is asked for again under its own headings). The notes of the second check (cause_counter.note) say the same.
- With ai.causeTraceFirst, a draft that stands whose only unread axis is the traces gets a note that names the traces alone.

Both are the note's words and its being given, so the chat's loop, a Claude subscription's run and an investigation's loop,
which all take the note from Turn.note_before_answer, behave the same. Off, the notes are as they were to the byte.
"""
from __future__ import annotations

from typing import Any, Optional

from app.services import switch

# What the reader is told in place of "Then write your whole answer.", and what the checks' line asks in place of
# "or correct the answer".
WHOLE_END = ("Then write your whole {what} again for a reader who has not seen the one above: the cause first, then the "
             "chain from it to the symptom, then the evidence.")
WHOLE_CHECKS_ASK = ("Check each with the tools, then write the whole answer again; where a call already settles one, say so "
                    "in one short line.")


WHOLE_CHECKS_ASK_REPORT = ("Check each with the tools, then write the whole report again, under its headings; where a call "
                           "already settles one, say so in one short line.")


def keeps_form_on() -> bool:
    """AI_CAUSE_NOTE_KEEPS_FORM (chart ai.causeNoteKeepsForm, off by default) while AI_CAUSE_MODE is on, at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_NOTE_KEEPS_FORM") and cause_mode.on()


# ai.causeNoteKeepsForm: the note's last sentence of an answer (not of a report, which has its headings) also says the
# form the question set is the form the new answer ends in.
KEEPS_FORM = " If the question set the form of the answer (how it ends, a table, a block), the answer you write again ends in that form."


def form(report: bool) -> str:
    """The words ai.causeNoteKeepsForm adds after a note's request for the whole answer; "" off and for a report."""
    return KEEPS_FORM if keeps_form_on() and not report else ""


def keep_draft_on() -> bool:
    """AI_CAUSE_NOTE_KEEP_DRAFT (chart ai.causeNoteKeepDraft, off by default) while AI_CAUSE_MODE is on, at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_NOTE_KEEP_DRAFT") and cause_mode.on()


# ai.causeNoteKeepDraft: the note's last sentence of an answer (not of a report) asks for the whole answer again only when what
# was checked changes the cause, the chain from it to the symptom or what went wrong with that object, else for KEEP_DRAFT alone.
KEEP_DRAFT = "KEEP_DRAFT"
WHOLE_END_KEEP = ("Then, if what you checked changes the cause, the chain from it to the symptom, or what went wrong with that "
                  "object, write your whole {what} again for a reader who has not seen the one above: the cause first, then "
                  "the chain from it to the symptom, then the evidence; if it changes none of these, write only KEEP_DRAFT.")
PLAIN_END_KEEP = ("Then, if what you checked changes the cause, the chain from it to the symptom, or what went wrong with that "
                  "object, write your whole {what}; if it changes none of these, write only KEEP_DRAFT.")
WHOLE_CHECKS_ASK_KEEP = ("Check each with the tools; where a call already settles one, say so in one short line of the answer "
                         "you write again, and if you write none, write only KEEP_DRAFT.")


def checks_ask(report: bool, *, keep: bool = True) -> str:
    if report:
        return WHOLE_CHECKS_ASK_REPORT
    return WHOLE_CHECKS_ASK_KEEP if keep and keep_draft_on() else WHOLE_CHECKS_ASK


def on() -> bool:
    """AI_CAUSE_LEAN_NOTE (chart ai.causeLeanNote, off by default) while AI_CAUSE_MODE is on, read with the one switch rule
    (app/services/switch.py), at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_LEAN_NOTE") and cause_mode.on()


REPORT_END = "Then write your whole report again, under its headings, for a reader who has not seen the one above."


def end(report: bool, *, keep: bool = True) -> str:
    """The note's last sentence. A report keeps its own headings and their order, so it is asked for no other order.
    `keep` is False for the notes of the second check, which ai.causeNoteKeepDraft leaves as they are."""
    if report:
        return REPORT_END
    return (WHOLE_END_KEEP if keep and keep_draft_on() else WHOLE_END).format(what="answer") + form(report)


def stands(got: Optional[Any]) -> bool:
    """Whether a draft's hypotheses (cause_ledger.Read) are closed with a main cause that is one of them in the state cause
    and no hypothesis blocked: what was weighed is settled, and a note of axes left unread adds a run, not a reading."""
    if got is None or got.status != "ok" or got.problems or not got.closed:
        return False
    if any(h.get("state") == "blocked" for h in got.hypotheses):
        return False
    return any(h.get("id") == got.main and h.get("state") == "cause" for h in got.hypotheses)
