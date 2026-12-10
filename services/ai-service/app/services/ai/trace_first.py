"""ai.causeTraceFirst (AI_CAUSE_TRACE_FIRST, chart ai.causeTraceFirst, off by default; nothing without ai.causeMode): where the
cluster has a trace store, the cause question mode asks for the requests before the objects, and offers traces_tags with the
other trace tools so the names a trace filter needs can be listed.

Nothing is added where no trace tool is offered: the rule is written only for a set of offered tools that holds
traces_search, and the order of the tools changes only where traces_tags is among them.
"""
from __future__ import annotations

import re
from typing import Collection

from app.services import switch

RULE = (
    "- Where traces_search is offered, look at the requests before the objects: traces_tags(tag=\"service.name\") lists the "
    "service names a trace filter needs, traces_search with status = error (or traces_compare for slow requests) on the "
    "service asked about or the one failing shows which call failed or spent the time, and traces_get opens one such "
    "trace. Then read the logs and the state of the service the trace points at. A search that finds no trace is not a "
    "reason to rule a cause out: the window or the sampling may miss it.\n"
)


def on() -> bool:
    """Read at each use: AI_CAUSE_TRACE_FIRST while AI_CAUSE_MODE is on."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_TRACE_FIRST") and cause_mode.on()


def rule_for(offered: Collection[str]) -> str:
    """RULE when the switch is on and a trace search is offered, else ""."""
    return RULE if on() and "traces_search" in offered else ""


def insights_on() -> bool:
    """AI_TRACE_INSIGHTS (chart ai.traceInsights, off by default), read at each use."""
    return switch.env_on("AI_TRACE_INSIGHTS")


INSIGHT_ARGS = {"traces_search": ("group",), "traces_compare": ("slow_trace_id", "base_trace_id")}
_SEARCH_WORDS = (
    " With group=\"exceptions\" it opens the newest matching traces (up to 10) and counts their failed spans by service, span "
    "name and what failed (error.type, exception.type, status code or message), each with a sample trace ID, instead of "
    "listing the traces."
)
_COMPARE_WORDS = (
    " With slow_trace_id and base_trace_id (two trace IDs, traceql not needed) it compares the two traces by service and span "
    "name: the ms each takes in each, the largest differences first, and the spans only one of them has."
)


def offer_insights(tools: list) -> list:
    """tools as the model is offered them: with AI_TRACE_INSIGHTS on, traces_search with `group` and traces_compare with
    two trace IDs, with their words, where those tools are offered at all (so after the trace store's gate); else as they are."""
    if not insights_on():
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


_QUOTED = re.compile(r'("(?:[^"\\]|\\.)*")')
_SINGLE = re.compile(r"'([^'\"\\]*)'")
_STATUS = re.compile(r'(status\s*=\s*)"error"', re.I)
_BARE_SERVICE = re.compile(r"(?<![\w.])service\.name")


def tidy(traceql: str) -> str:
    """The filter a model wrote with the slips that no trace store reads as meant put right: single quotes, `==`,
    `status = "error"`, `service.name` without `resource.`, and the braces left out. Text inside double quotes is
    never touched; a query with `{` or `|` keeps its braces."""
    text = _SINGLE.sub(r'"\1"', traceql.strip())
    parts = _QUOTED.split(text)
    for i in range(0, len(parts), 2):
        parts[i] = _BARE_SERVICE.sub("resource.service.name", re.sub(r"(?<![=!<>~])==(?!=)", "=", parts[i]))
    text = _STATUS.sub(r"\1error", "".join(parts))
    if "{" not in text and "|" not in text and "=" in text:
        text = "{ " + text + " }"
    return text
