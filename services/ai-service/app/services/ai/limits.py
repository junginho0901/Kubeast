"""A model's own limits, saved in its options (AI Models → Limits): the longest answer in tokens (max_tokens) and the
longest tool result the model is given, in characters (tool_result_chars). Empty means the call's own default.

ai.causeMode: a request that looks for a cause (a cause question in AI Chat, an alert investigation — cause_mode.chat_turn,
investigation_turn) is marked with mark_cause, and its default is CAUSE_TOOL_RESULT_CHARS: every place that cuts a result
for the model or tells tool-server how much the model reads (issues' result_chars) reads it through tool_result_chars, so
they agree. A model's own tool_result_chars stands either way."""

from typing import Any, Mapping, Optional

TOOL_RESULT_CHARS = 6000
# Twice the default: an issues row with its timing and changed_near takes about 1,000 characters, so 6,000 held five or six
# of a namespace's rows. The references give a result about 25,000 tokens; the 0.8.2 gate holds an answer's median tokens to
# 1.3 times 0.8.1's, and the chat's cause-mode instructions, about 10,700 characters shorter (some 2,700 tokens a model call),
# pay for about two results grown to this length in each call's context. Only results past 6,000 grow.
CAUSE_TOOL_RESULT_CHARS = 12000
_CAUSE = "_kubeast_cause_call"
ANSWER_TOKENS_RANGE = (1, 1_000_000)
TOOL_RESULT_CHARS_RANGE = (1_000, 200_000)
RANGES = {"max_tokens": ANSWER_TOKENS_RANGE, "tool_result_chars": TOOL_RESULT_CHARS_RANGE}
# Read by Kubeast only, never sent to a provider: OpenAI refuses a parameter it does not know.
KUBEAST_KEYS = frozenset({"tool_result_chars"})


def _value(options: Optional[Mapping[str, Any]], key: str) -> Optional[int]:
    v = (options or {}).get(key)
    lo, hi = RANGES[key]
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
        return None
    return v


def answer_tokens(service: Any, default: int) -> int:
    return _value(getattr(service, "options", None), "max_tokens") or default


def own_answer_tokens(options: Optional[Mapping[str, Any]]) -> Optional[int]:
    """The answer length the options set, or None (a Claude subscription then keeps Claude Code's own)."""
    return _value(options, "max_tokens")


def mark_cause(service: Any, on: bool) -> None:
    """Marks the request's service (the chat's copy of the shared one, an investigation's own) as one that looks for a cause."""
    setattr(service, _CAUSE, bool(on))


def in_cause_call(service: Any) -> bool:
    return getattr(service, _CAUSE, False) is True


def tool_result_chars(service: Any) -> int:
    own = _value(getattr(service, "options", None), "tool_result_chars")
    if own:
        return own
    return CAUSE_TOOL_RESULT_CHARS if in_cause_call(service) else TOOL_RESULT_CHARS


def check(options: Optional[Mapping[str, Any]]) -> None:
    """Refuses a limit that is not a whole number in its range (on save; a row written before is read as empty)."""
    for key, (lo, hi) in RANGES.items():
        if options is None or options.get(key) is None:
            continue
        if _value(options, key) is None:
            raise ValueError(f"options.{key} must be a whole number from {lo} to {hi}")
