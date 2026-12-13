"""Three small switches of the cause question mode that each add a line or two to its prompt; off, the prompt is as it was.

- ai.causeMetricsFallback (AI_CAUSE_METRICS_FALLBACK): when Prometheus cannot be read, the answer says so first, and a
  latency percentile or a rate comes from the trace metrics when those are offered.
- ai.causeReverted (AI_CAUSE_REVERTED): a change that was changed again afterwards is not the cause of a symptom that goes
  on after that (the brief marks such a change, cause_brief.mark_changed_again).
- ai.causeShortTail (AI_CAUSE_SHORT_TAIL): a short closing block in AI Chat, and independent reads in one step.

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


METRICS_FALLBACK = (
    "- When prometheus_query is not offered, or a call of it is refused or fails, say so in the first line of your answer. "
    "A latency percentile or a request rate can then come from traces_metrics when it is offered; say that the figure is "
    "from the traces, not from Prometheus.\n"
)
REVERTED = (
    "- A change that the incident brief or the timeline shows changed again afterwards (changed_again, or a later entry for "
    "the same object and field) was undone or replaced: it cannot be the cause of a symptom that goes on after that. Look "
    "at what the later change left in place.\n"
)
SHORT_TAIL_CALLS = "- Calls that do not depend on one another go out together in one step.\n"
SHORT_TAIL_BLOCK = (
    "- Keep the closing block short: one sentence of at most 20 words for each hypothesis, the two calls that settle it "
    "at most under \"for\" or \"against\", and a few words for \"blocked\". Do not repeat in the text what the server "
    "lists under your answer.\n"
)


def rules(*, chat: bool = True) -> str:
    """The lines of the switches that are on, to go after the mode's rules (cause_mode.RULES); "" with all of them off.
    `chat`: AI Chat (the closing block is its hypotheses block), else an alert investigation's prompt."""
    out = ""
    if metrics_fallback_on():
        out += METRICS_FALLBACK
    if reverted_on():
        out += REVERTED
    if short_tail_on():
        out += SHORT_TAIL_CALLS
    return out


def tail(*, chat: bool = True) -> str:
    """The line on the closing block, to go after the hypotheses' lines (cause_ledger.CHAT_RULES); "" off or not in chat."""
    return "\n" + SHORT_TAIL_BLOCK.rstrip("\n") if chat and short_tail_on() else ""
