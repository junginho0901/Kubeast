"""Three small switches of the cause question mode that each add a line or two to its prompt; off, the prompt is as it was.

- ai.causeMetricsFallback (AI_CAUSE_METRICS_FALLBACK): when Prometheus cannot be read, the answer says so in one line, and a
  latency percentile or a rate comes from the trace metrics when those are offered.
- ai.causeReverted (AI_CAUSE_REVERTED): a change that was changed again afterwards is not the cause of a symptom that goes
  on after that, unless a container still runs with its env (the brief marks such a change, cause_brief.mark_changed_again).
- ai.causeShortTail (AI_CAUSE_SHORT_TAIL): a short closing block in AI Chat, and independent reads in one step.
- ai.causeClosingObject (AI_CAUSE_CLOSING_OBJECT, AI Chat only): the object a closing line the question asks for names as
  the cause is the one the text gives as the answer to what was asked, of the kind the question asks about.

- ai.causeClosingLabel (AI_CAUSE_CLOSING_LABEL, AI Chat only): when the question asks to pick a label from a list for how an object
  failed and none fits exactly, the label closest to the failure of the object the answer names; a label that stands for no failure
  goes with an answer that names no failed object.
- ai.causeAnswerShort (AI_CAUSE_ANSWER_SHORT, AI Chat only): the answer's text is the cause and the calls that show it in a
  paragraph or two, with at most four lines of evidence, one for each of the calls that show it best, and no command to fix it
  unless the user asks; the closing block and the JSON are as the rules have them.

Each needs the cause mode (AI_CAUSE_MODE) and is read with the one switch rule (app/services/switch.py), at each use. The
lines name no object, no log text and no outcome."""
from __future__ import annotations

from app.services import switch


def _on(name: str) -> bool:
    from app.services.ai import cause_mode

    return switch.env_on(name) and cause_mode.on()


def metrics_fallback_on() -> bool:
    return _on("AI_CAUSE_METRICS_FALLBACK")


def reverted_on() -> bool:
    return _on("AI_CAUSE_REVERTED")


def short_tail_on() -> bool:
    return _on("AI_CAUSE_SHORT_TAIL")


def closing_object_on() -> bool:
    return _on("AI_CAUSE_CLOSING_OBJECT")



def closing_label_on() -> bool:
    return _on("AI_CAUSE_CLOSING_LABEL")


def answer_short_on() -> bool:
    return _on("AI_CAUSE_ANSWER_SHORT")


METRICS_FALLBACK = (
    "- When you need a metric and prometheus_query is not offered, or every call of it was refused or failed, say so in one "
    "line of your answer. A latency percentile or a request rate can then come from traces_metrics when it is "
    "offered; say that the figure is from the traces, not from Prometheus.\n"
)
REVERTED = (
    "- A change marked changed_again was changed once more after it; one marked reverted had its earlier value put back. "
    "A reverted change cannot be the cause of a symptom that goes on after that, unless a container still runs with its "
    "env: look at what the later change left in place.\n"
)
CLOSING_OBJECT = (
    "- When the question asks for a closing line or object that names one cause, it is the object your text gives as the "
    "answer to what was asked, of the kind the question asks about; a failure you found beside it goes in the text only. "
    "The hypotheses block keeps all its entries.\n"
)
CLOSING_LABEL = (
    "- When the question asks you to pick from a list the label for how an object failed and none fits exactly, pick the label "
    "closest to the failure of the object you name. A label that stands for no failure goes only with an "
    "answer that names no failed object.\n"
)
ANSWER_SHORT = (
    "- Write the cause and the calls that show it in a paragraph or two, with at most four lines of evidence, one for each of "
    "the calls that show it best. Do not write a command to fix it unless the user asks. The closing block and the JSON stay "
    "as the rules have them.\n"
)
SHORT_TAIL_CALLS = "- Calls that do not depend on one another go out together in one step.\n"
SHORT_TAIL_BLOCK = (
    "- Keep the closing block short: one sentence of at most 20 words for each hypothesis and a few words for \"blocked\". "
    "The main cause's \"for\" holds every call that shows it; each other hypothesis takes two calls at most under \"for\" "
    "or \"against\". Do not repeat in the text what the server lists under your answer.\n"
)


def rules(*, chat: bool = False) -> str:
    """The lines of the switches that are on, to go after the mode's rules (cause_mode.RULES); "" with all of them off.
    `chat`: AI Chat's, which also takes ai.causeClosingObject's line (an alert investigation's report has its rca block) and ai.causeClosingLabel's."""
    out = ""
    if metrics_fallback_on():
        out += METRICS_FALLBACK
    if reverted_on():
        out += REVERTED
    if short_tail_on():
        out += SHORT_TAIL_CALLS
    if chat and closing_object_on():
        out += CLOSING_OBJECT
    if chat and closing_label_on():
        out += CLOSING_LABEL
    if chat and answer_short_on():
        out += ANSWER_SHORT
    return out


def tail(*, chat: bool = True) -> str:
    """The line on the closing block, to go after the hypotheses' lines (cause_ledger.CHAT_RULES); "" off or not in chat."""
    return "\n" + SHORT_TAIL_BLOCK.rstrip("\n") if chat and short_tail_on() else ""
