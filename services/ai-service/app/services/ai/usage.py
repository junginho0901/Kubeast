"""Per-turn usage accounting for chat streams.

A chat turn can call the model several times (tool-calling iterations and
length continuations). The totals collected here become the `after` payload of
the `ai.chat.complete` audit record, which the admin AI-usage view aggregates.
There is no hard limit on purpose: the operator looks at who used how much.

Two numbers describe the input side. `prompt_tokens` is what the provider
billed (Ollama reports only the tokens it evaluated this call, so a KV-cache
hit makes it small); `prompt_chars` is the size of what we sent — system
prompt, tool definitions, history and the message — counted here, so the
effect of history windows, summaries and tool-description changes is visible
regardless of the provider. `cached_tokens` is the part of the prompt the
provider served from its cache (Anthropic cache_read_input_tokens, OpenAI
prompt_tokens_details.cached_tokens).
"""
from __future__ import annotations

import json
from contextvars import ContextVar
from typing import Any, Optional

# The model configs a turn's calls moved from and to (model_fallback.py), as {from, to, kind}. One list per request
# context, made by the first new_turn_usage there: a list nobody made takes no note.
_turn_fallbacks: ContextVar[Optional[list]] = ContextVar("turn_fallbacks", default=None)


def note_fallback(frm: str, to: str, kind: str) -> None:
    moved = _turn_fallbacks.get()
    if moved is not None:
        moved.append({"from": frm, "to": to, "kind": kind})


def turn_fallbacks() -> list[dict[str, str]]:
    return list(_turn_fallbacks.get() or [])


def new_turn_usage() -> dict[str, Any]:
    if _turn_fallbacks.get() is None:
        _turn_fallbacks.set([])
    return {
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "cached_tokens": 0,
        "cache_creation_tokens": 0,
        "prompt_chars": 0,
        "model_calls": 0,
        "seen": False,
    }


def _field(usage: Any, name: str) -> int:
    value = usage.get(name) if isinstance(usage, dict) else getattr(usage, name, None)
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _cached_tokens(usage: Any) -> int:
    """prompt_tokens_details.cached_tokens as an OpenAI object or a dict."""
    details = usage.get("prompt_tokens_details") if isinstance(usage, dict) else getattr(usage, "prompt_tokens_details", None)
    if details is None:
        return 0
    return _field(details, "cached_tokens")


def _without_image_urls(messages: Any) -> tuple[Any, int]:
    """The messages with each image's data URL (a chat question's files, ai/attachments.py) left empty, and the URLs'
    length: base64 needs no escaping in JSON, so the count is the same without writing megabytes of it again. Messages
    without an image are the list given."""
    if not isinstance(messages, list) or not any(
            isinstance(m, dict) and isinstance(m.get("content"), list) for m in messages):
        return messages, 0
    out, urls = [], 0
    for m in messages:
        content = m.get("content") if isinstance(m, dict) else None
        if isinstance(content, list):
            parts = []
            for p in content:
                url = p.get("image_url", {}).get("url") if isinstance(p, dict) and p.get("type") == "image_url" else None
                if isinstance(url, str):
                    urls += len(url)
                    p = {**p, "image_url": {**p["image_url"], "url": ""}}
                parts.append(p)
            m = {**m, "content": parts}
        out.append(m)
    return out, urls


def prompt_chars(messages: Any, tools: Any = None) -> int:
    """The size of a model request as we send it: every message (role, content,
    tool calls) plus the tool definitions, as JSON characters."""
    total = 0
    messages, urls = _without_image_urls(messages)
    total += urls
    for part in (messages, tools):
        if not part:
            continue
        try:
            total += len(json.dumps(part, ensure_ascii=False, default=str))
        except (TypeError, ValueError):
            total += len(str(part))
    return total


def add_usage(totals: dict[str, Any], usage: Any, *, prompt_chars: int = 0) -> dict[str, Any]:
    """Add one model call's usage (OpenAI-style object or dict; None is ignored)
    and the size of the prompt that call was sent."""
    totals["model_calls"] = totals.get("model_calls", 0) + 1
    totals["prompt_chars"] = totals.get("prompt_chars", 0) + max(0, int(prompt_chars or 0))
    if usage is None:
        return totals
    totals["prompt_tokens"] += _field(usage, "prompt_tokens")
    totals["completion_tokens"] += _field(usage, "completion_tokens")
    total = _field(usage, "total_tokens")
    if total == 0:
        total = _field(usage, "prompt_tokens") + _field(usage, "completion_tokens")
    totals["total_tokens"] += total
    totals["cached_tokens"] = totals.get("cached_tokens", 0) + _cached_tokens(usage)
    totals["cache_creation_tokens"] = totals.get("cache_creation_tokens", 0) + _field(usage, "cache_creation_input_tokens")
    totals["seen"] = True
    return totals


def add_failed_run(totals: dict[str, Any], err: BaseException, *, prompt_chars: int = 0) -> bool:
    """Add what a Claude subscription's run that failed had used, as its error carries it (claude_code._with_spent):
    its tokens and its model calls. False, and nothing added, for any other error, which carries none."""
    spent = getattr(err, "run_usage", None)
    if spent is None:
        return False
    add_usage(totals, spent, prompt_chars=prompt_chars)
    totals["model_calls"] += max(0, int(getattr(err, "run_calls", 1) or 1) - 1)
    return True


_SUMMED = ("prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "cache_creation_tokens", "prompt_chars",
           "model_calls")


def since(totals: dict[str, Any], part: dict[str, Any]) -> dict[str, Any]:
    """What a turn's `totals` hold beyond `part` (a copy taken earlier, or the share of some of its calls): the share of
    the other calls, `seen` when one of them reported tokens."""
    out: dict[str, Any] = {k: int(totals.get(k, 0) or 0) - int(part.get(k, 0) or 0) for k in _SUMMED}
    out["seen"] = bool(totals.get("seen")) and any(out[k] for k in ("prompt_tokens", "completion_tokens", "total_tokens"))
    return out


def add_share(totals: dict[str, Any], share: dict[str, Any]) -> dict[str, Any]:
    """Adds a share of calls (`since`) to totals of the same form."""
    for k in _SUMMED:
        totals[k] = int(totals.get(k, 0) or 0) + int(share.get(k, 0) or 0)
    totals["seen"] = bool(totals.get("seen")) or bool(share.get("seen"))
    return totals


def share_of(usage: dict[str, Any], *, provider: Optional[str], model: Optional[str]) -> dict[str, Any]:
    """One model's share of a turn as a row names it: the tokens null when none of its calls reported any."""
    seen = bool(usage.get("seen"))
    return {
        "provider": provider,
        "model": model,
        "prompt_tokens": int(usage.get("prompt_tokens", 0)) if seen else None,
        "completion_tokens": int(usage.get("completion_tokens", 0)) if seen else None,
        "total_tokens": int(usage.get("total_tokens", 0)) if seen else None,
        "cached_tokens": int(usage.get("cached_tokens", 0)) if seen else None,
        "model_calls": int(usage.get("model_calls", 0)),
    }


def usage_event(usage: Any, *, prompt_chars: int = 0) -> dict[str, Any]:
    """One model call's usage as the SSE `usage` event carries it."""
    event = {
        "prompt_tokens": _field(usage, "prompt_tokens"),
        "completion_tokens": _field(usage, "completion_tokens"),
        "total_tokens": _field(usage, "total_tokens") or (_field(usage, "prompt_tokens") + _field(usage, "completion_tokens")),
        "cached_tokens": _cached_tokens(usage),
        "prompt_chars": int(prompt_chars or 0),
    }
    created = _field(usage, "cache_creation_input_tokens")
    if created:  # written to the provider's cache this call, a part of prompt_tokens (a run of Claude Code reports it)
        event["cache_creation_tokens"] = created
    return event


def message_usage(usage: dict[str, Any], *, model: Optional[str]) -> Optional[dict[str, Any]]:
    """What the answer message keeps of its turn (messages.usage, shown under the
    answer): the same token sums as the turn's ai.chat.complete row, or None
    when the provider sent no usage."""
    if not usage.get("seen"):
        return None
    out = {
        "prompt_tokens": int(usage["prompt_tokens"]),
        "completion_tokens": int(usage["completion_tokens"]),
        "cached_tokens": int(usage.get("cached_tokens", 0)),
        "model_calls": int(usage.get("model_calls", 0)),
        "model": model,
    }
    moved = turn_fallbacks()
    if moved:  # only a turn whose model moved to another config of an administrator's list has this key
        out["fallback"] = moved
    return out


def chat_complete_payload(
    *,
    session_id: Optional[str],
    provider: Optional[str],
    model: Optional[str],
    cluster: Optional[str],
    usage: dict[str, Any],
    tool_calls: int,
    iterations: int,
    duration_ms: int,
    finish_reason: Optional[str] = None,
    message_length: int = 0,
    phase: str = "chat",
    rule_cards: Optional[list] = None,
    cause_conclusion: Optional[dict] = None,
) -> dict[str, Any]:
    """The `after` payload of ai.chat.complete. Token fields are null when the
    provider sent no usage (an OpenAI-compatible endpoint that ignores
    stream_options.include_usage), so sums in the admin view skip them;
    prompt_chars and model_calls are ours and always present.
    `phase` is `chat` for a chat turn and `optimization` for the Optimization
    page's AI explanation, which has no session. `rule_cards`: the kinds of the
    rule cards the turn was given (ai.ruleCards.chat), added only when that is on.
    `cause_conclusion`: with a config chosen for it, who wrote the answer and why,
    and each model's share of the tokens, which the sums above hold together
    (app/services/ai/cause_conclusion.py)."""
    seen = bool(usage.get("seen"))
    payload = {
        "phase": phase,
        "session_id": session_id,
        "provider": provider,
        "model": model,
        "cluster": cluster,
        "prompt_tokens": usage["prompt_tokens"] if seen else None,
        "completion_tokens": usage["completion_tokens"] if seen else None,
        "total_tokens": usage["total_tokens"] if seen else None,
        "cached_tokens": usage.get("cached_tokens", 0) if seen else None,
        "cache_creation_tokens": usage.get("cache_creation_tokens", 0) if seen else None,
        "prompt_chars": int(usage.get("prompt_chars", 0)),
        "model_calls": int(usage.get("model_calls", 0)),
        "tool_calls": int(tool_calls),
        "iterations": int(iterations),
        "duration_ms": int(duration_ms),
        "finish_reason": finish_reason,
        "message_length": int(message_length),
    }
    if rule_cards is not None:
        payload["rule_cards"] = list(rule_cards)
    if cause_conclusion is not None:
        payload["cause_conclusion"] = cause_conclusion
    return payload
