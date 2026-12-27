"""kubeast_ai_tool_calls_total: each tool call of Kubeast's AI, by tool and outcome.

Counted once per call where its ai.tool.call row is written, whether the row was stored or not: the chat and the floating
chat in streaming._call_tool (both loops), alert investigations in investigation.runner's call_tool. MCP calls of outside
agents are ai.mcp.call rows and not counted here. outcome is repeated (ai.refuseRepeatedReads held the call, nothing ran),
refused (an answer whose status is a refusal — forbidden, not_permitted, audit_unavailable, rate_limited, busy, namespace_required — or a
tool an investigation may not call, a report of an earlier investigation too), error (the tool answered with an error or its run failed) or ok (any other answer, a
not_found and a write waiting for approval included), as the row's result and status read. tool is the tool's name when
Kubeast has that tool, else "other", so a name the model made up adds no series. No cluster, namespace, user or model
label; no series is made before a call (no alert reads this counter).
"""
from __future__ import annotations

import json
from functools import lru_cache
from typing import Optional

from prometheus_client import Counter

from app.metrics import SERVICE
from app.services.ai import chat_steps

OK, ERROR, REFUSED, REPEATED = "ok", "error", "refused", "repeated"
OUTCOMES = (OK, ERROR, REFUSED, REPEATED)
OTHER_TOOL = "other"
# The answer statuses that are refusals (streaming.tool_outcome counts them as failed calls); not_found and unavailable
# are the tool answering.
REFUSAL_STATUSES = frozenset({"forbidden", "not_permitted", "audit_unavailable", "rate_limited", "busy", "namespace_required"})

TOOL_CALLS = Counter(
    "kubeast_ai_tool_calls_total",
    "Tool calls of the chat, the floating chat and alert investigations, by tool and outcome (ok, error, refused, "
    "repeated).",
    ["service", "tool", "outcome"],
)


@lru_cache(maxsize=1)
def known_tools() -> frozenset[str]:
    """The names of every tool Kubeast offers a model (the turned-on modules' tools, before any filter)."""
    from app.services.ai.tools import module_tools

    return frozenset(t["function"]["name"] for t in module_tools())


def tool_label(name: object) -> str:
    return name if isinstance(name, str) and name in known_tools() else OTHER_TOOL


# What the model reads for a call whose arguments are not a JSON object (cut at the answer's length, or written wrong).
UNREADABLE_ARGS = ("The arguments of this call could not be read as a JSON object, so it was not run and nothing was "
                   "read or changed. Call it again with complete arguments.")


def read_args(raw: object, *, cut: bool = False) -> Optional[dict]:
    """A call's argument text as a dict, {} for a call with no input (no text, or null). None when it cannot be read: the
    call is then not run, since with the arguments left out a read would cover more than was asked for. cut: the response
    was stopped in this call (stopped_in), so no text means its arguments had not come yet."""
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None if cut else {}
    try:
        args = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if args is None:
        return {}
    return args if isinstance(args, dict) else None


def stopped_in(finish_reason: object) -> bool:
    """Whether the response's last call may have been cut by what ended it: its length, the provider's filter, or a
    connection closed early. A server that gives no reason at all is not taken to have cut it."""
    return finish_reason in ("length", "content_filter", chat_steps.NO_END)


def sent_args(raw: object) -> str:
    """The argument text the next request holds for the call: "{}" for one that cannot be read, since a server may refuse
    the whole request for it (Ollama: "invalid tool call arguments"). The call's result says it was not read."""
    return raw if isinstance(raw, str) and raw.strip() and read_args(raw) is not None else "{}"


def unreadable_result() -> str:
    return json.dumps({"status": "invalid_arguments", "message": UNREADABLE_ARGS, "error": UNREADABLE_ARGS})


def outcome_of(answer, read=None) -> str:
    """ok, error or refused for a tool's answer, read as its ai.tool.call row reads it: read is that row's (result, error,
    status) where the caller made it otherwise (streaming.read_outcome of a call that ran, an investigation's raw-text
    reading), else streaming.tool_outcome's."""
    if read is None:
        from app.services.ai.streaming import tool_outcome

        read = tool_outcome(answer)
    result, _error, status = read
    if status in REFUSAL_STATUSES:
        return REFUSED
    return OK if result == "success" else ERROR


def counted(name: object, outcome: str) -> None:
    """Counts one call of the tool name as outcome; an outcome other than the four counts nothing."""
    if outcome in OUTCOMES:
        TOOL_CALLS.labels(SERVICE, tool_label(name), outcome).inc()
