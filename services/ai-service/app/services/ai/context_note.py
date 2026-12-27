"""What the screen is told of the conversation's context after a turn: whether this turn folded older messages into
the summary, and how full the model's context was at the turn's last call.

Display only. Nothing here changes what the model is sent: the history window, the notes and their sizes are
history.py's, and this reads the outcome it already made."""
from __future__ import annotations

from typing import Any, Optional


def _count(value: Any) -> Optional[int]:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def limit_of(service: Any) -> Optional[int]:
    """The model setting's context size in tokens (model_configs.context_tokens), or None when the setting has none."""
    options = getattr(service, "options", None)
    from_options = options.get("context_tokens") if isinstance(options, dict) else None
    return _count(getattr(service, "context_tokens", None)) or _count(from_options)


def summary_of(outcome: Any) -> Optional[dict]:
    """The notes a turn made: how many messages it folded, how many notes there are, and whether notes were merged.
    None when this turn changed no note."""
    if outcome is None or not getattr(outcome, "created", False) or getattr(outcome, "summary", None) is None:
        return None
    return {
        "folded_messages": int(outcome.new_messages),
        "notes": len(outcome.summary.entries),
        "merged": bool(outcome.compacted),
    }


def build(outcome: Any, last_input_tokens: Any, service: Any, *, omitted: bool = False) -> Optional[dict]:
    """The `context_note` event's body, or None when there is nothing to say: no note was made and the meter has no
    input count or no size to be a share of."""
    note: dict = {}
    summary = summary_of(outcome)
    if summary is not None:
        note["summary"] = summary
    if omitted:  # older messages were neither sent nor summarized: the answer was written without them
        note["omitted"] = True
    used, limit = _count(last_input_tokens), limit_of(service)
    if used is not None and limit is not None:
        note["used_tokens"], note["limit_tokens"] = used, limit
    return note or None
