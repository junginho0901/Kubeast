"""ai.traceInsights (AI_TRACE_INSIGHTS, chart ai.traceInsights, off by default): where the cluster has a trace store,
traces_search takes group "exceptions" and traces_compare takes two trace IDs. No new tool: the two tools take more
arguments, so the tool names, routes and permission rows are the ones there were.
"""
from __future__ import annotations

from app.services import switch


def on() -> bool:
    """AI_TRACE_INSIGHTS, read at each use."""
    return switch.env_on("AI_TRACE_INSIGHTS")


INSIGHT_ARGS = {"traces_search": ("group",), "traces_compare": ("slow_trace_id", "base_trace_id")}
_SEARCH_WORDS = (
    " With group=\"exceptions\" it opens the newest matching traces (up to 10) and counts their failed spans by service, span "
    "name and what failed (error.type, exception.type, status code or message), each with a sample trace ID, instead of "
    "listing the traces. Traces it could not read are left out and counted in traces_unread."
)
_COMPARE_WORDS = (
    " With slow_trace_id and base_trace_id (two trace IDs, traceql not needed) it compares the two traces by service and span "
    "name: the ms each takes in each, the largest differences first, and the spans only one of them has."
)


def offer_insights(tools: list) -> list:
    """tools as the model is offered them: with AI_TRACE_INSIGHTS on, traces_search with `group` and traces_compare with
    two trace IDs, with their words, where those tools are offered at all (so after the trace store's gate); else as they are."""
    if not on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        name = fn.get("name")
        if name not in INSIGHT_ARGS:
            out.append(t)
            continue
        params = dict(fn.get("parameters") or {})
        props = dict(params.get("properties") or {})
        if name == "traces_search":
            props["group"] = {"type": "string", "enum": ["exceptions"], "description": "exceptions: count the failed spans of the matching traces by what failed"}
        else:
            props["slow_trace_id"] = {"type": "string", "description": "The slower trace's ID, to compare with base_trace_id"}
            props["base_trace_id"] = {"type": "string", "description": "The ordinary trace's ID"}
            params["required"] = []
        params["properties"] = props
        words = _SEARCH_WORDS if name == "traces_search" else _COMPARE_WORDS
        out.append({**t, "function": {**fn, "description": (fn.get("description") or "") + words, "parameters": params}})
    return out
