"""ai.causeTraceFirst (AI_CAUSE_TRACE_FIRST, chart ai.causeTraceFirst, off by default; nothing without ai.causeMode): where the
cluster has a trace store, the cause question mode asks for the requests before the objects, and offers traces_tags with the
other trace tools so the names a trace filter needs can be listed.

For a symptom on the requests' way (a failing or slow request, a refused or timed-out connection) the reads of the trace
tools count as an axis of their own, not as logs, so the note before the answer names the traces when none was read.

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


TRACE_TOOLS = frozenset({"traces_search", "traces_get", "traces_compare"})
# A symptom on the requests' way: a failing or slow request, a connection that is refused, reset or times out.
_REQUEST_SYMPTOM = re.compile(
    r"\b5\d\d\b|5xx|\bbad gateway\b|\bgateway time-?out\b|\bservice unavailable\b|\bupstream\b|latenc\w*|\bslow\w*|"
    r"time[sd]?[ -]?out\w*|\btiming out\b|\bconnection (?:refused|reset|errors?|failures?|failed)\b|\bconnect\w* (?:refused|reset)\b|"
    r"\brequests?\b|\bresponses?\b|\bunreachable\b|\bcan['’]?t reach\b|\bcannot reach\b|"
    r"지연|느려|느리|느린|느림|타임\s?아웃|시간\s?초과|응답|요청|연결\s?(?:거부|오류|실패|끊)|접속")


def request_symptom(text: str) -> bool:
    """Whether the text (a question, an alert's name and summary) names a symptom on the requests' way."""
    return bool(text) and _REQUEST_SYMPTOM.search(text.lower()) is not None


def axis(offered: Collection[str], symptom: str) -> bool:
    """Whether the cause mode counts the trace reads as an axis of their own: ai.causeTraceFirst is on, a trace search is
    offered and the symptom is on the requests' way (cause_mode.TRACES)."""
    return on() and "traces_search" in offered and request_symptom(symptom)


def rule_for(offered: Collection[str]) -> str:
    """RULE when the switch is on and a trace search is offered, else ""."""
    return RULE if on() and "traces_search" in offered else ""


# A double-quoted string, else a single-quoted one that holds no double quote or backslash, else any other text.
_PIECES = re.compile(r'''("(?:[^"\\]|\\.)*")|('[^'"\\]*')''')
_EQ2 = re.compile(r"(?<![=!<>~])==(?!=)")
_BARE_SERVICE = re.compile(r"(?<![\w.])service\.name")
_STATUS_HEAD = re.compile(r"(?<![\w.])(status\s*=\s*)$")


def _pieces(text: str) -> list:
    """text cut into [kind, text] pairs: "s" for a quoted string (either kind), "o" for what is between them."""
    out, at = [], 0
    for m in _PIECES.finditer(text):
        if m.start() > at:
            out.append(["o", text[at:m.start()]])
        out.append(["s", m.group(0)])
        at = m.end()
    if at < len(text):
        out.append(["o", text[at:]])
    return out


def tidy(traceql: str) -> str:
    """The filter a model wrote with the slips that no trace store reads as meant put right: single quotes around a
    value, `==`, `status = "error"` as the status itself, `service.name` without `resource.`, and the braces left out.
    A string in double quotes is never touched (a single quote inside it stays), a dotted `...status = "error"` is an
    attribute and stays, and a query with `{` or `|` outside its strings keeps its braces. Where a rule does not
    clearly apply the query is left as it is."""
    pieces = _pieces(traceql.strip())
    for p in pieces:
        if p[0] == "s" and p[1][0] == "'":
            p[1] = '"' + p[1][1:-1] + '"'
        elif p[0] == "o":
            p[1] = _BARE_SERVICE.sub("resource.service.name", _EQ2.sub("=", p[1]))
    for i in range(1, len(pieces)):
        if pieces[i][0] == "s" and pieces[i][1].lower() == '"error"' and pieces[i - 1][0] == "o" and _STATUS_HEAD.search(pieces[i - 1][1]):
            pieces[i][1] = "error"
    text = "".join(p[1] for p in pieces)
    outside = "".join(p[1] for p in pieces if p[0] == "o")
    if "{" not in outside and "|" not in outside and "=" in outside:
        text = "{ " + text + " }"
    return text
