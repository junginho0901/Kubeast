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
from app.services.ai.screen_assist_scope import strings_of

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
# Two rules. A word that names a failing or slow request by itself (an HTTP status, a gateway error, latency), or a
# symptom word (timeout, slow, refused, fail, error) with a word of the requests' way (request, response, connection,
# upstream, an HTTP or gRPC call) in the same sentence. A bare "requests" or "timeout" is neither: a pod's resource
# requests or a mount that timed out are not on the requests' way.
# Their \b, \w and \s are ASCII's (re.ASCII): a Korean particle written onto a number or an English word ("502가",
# "timeout이") is then past the word's end, where a Unicode \b finds none. A count word written onto the number
# ("503개", "503초") makes it a quantity. _NOT_REQUESTS stays Unicode: it takes out a phrase up to the end of its
# sentence, and one written with a particle was not taken out before.
_STRONG = re.compile(
    r"\b5\d\d(?:s|['’]s)?\b(?!개|건|회|초|명|번째|퍼센트|밀리|바이트|메가|기가|코어|줄|분|시간|킬로|마이크로|만(?:건|개|명|회)|만\s(?:건|개|명|회)(?:$|[^가-힣]|[이가을를은는의도씩](?:$|[^가-힣]))|[µμ]s|件|秒|個)(?!\s*(?:%|(?:[kmgt]i?b?|bytes?|ms|seconds?|times|restarts?|cores?)\b))|"
    r"5xx|\bbad gateway\b|\bgateway time-?out\b|\bservice unavailable\b|latenc\w*|\bp9\d\b|error[ _-]?rate|"
    r"\bconnection (?:refused|reset|errors?|failures?|failed)\b|\bconnect(?u:\w)* (?:refused|reset)\b|"
    r"\bunreachable\b|\bcan['’]?t reach\b|\bcannot reach\b|\bno healthy upstream\b|\beconn(?:refused|reset)\b|"
    r"\bdeadline[ _]exceeded\b|"
    r"연결\s?(?:거부|오류|실패|끊)|(?:응답|요청|호출)\s?(?:이\s?|가\s?)?(?:실패|오류|없|거부)|접속\s?(?:불가|실패|오류)|"
    r"(?:접속|연결|응답)\s?(?:이\s?|가\s?)?안\s?(?:돼|됩|된)", re.ASCII)
_SYMPTOM = re.compile(r"time[sd]?[ -]?out\w*|\btiming out\b|\bslow\w*|\brefus\w*|\breset\b|\bfail\w*|\berror\w*|\bhang\w*|\bhung\b|"
                      r"타임\s?아웃|시간\s?초과|지연|느려|느리|느린|느림|에러|오류", re.ASCII)
_WAY = re.compile(r"\brequests?\b|\brespon\w*|\bcalls?\b|\bcalled\b|\bcalling\b|\bconnections?\b|\bendpoints?\b|\bupstream\b|\bhttps?\b|\bgrpc\b|\bpages?\b|"
                  r"\bapi\b|\bingress\b|\bgateway\b|요청|응답|호출|접속|연결", re.ASCII)
_RESOURCE_REQUESTS = re.compile(r"\b(?:cpu|memory|resource|storage)\s+requests?\b|\brequests?\s+and\s+limits?\b")
# With a particle written onto it ("cpu request가") the phrase above does not see the word, and the ASCII rules would:
# only the word of the requests' way is taken out, as it counted for nothing before.
_RESOURCE_PARTICLE = re.compile(r"\b((?:cpu|memory|resource|storage)\s+)requests?(?=[^\x00-\x7f])")
# Text that holds a word of the requests' way without being one: an address, the cluster's own API server or etcd, an
# admission webhook, an image pull and its registry.
_NOT_REQUESTS = re.compile(r"https?://\S+|\bapi[ -]?server\b(?:\s+latenc\w*)?|\betcd\b(?:(?!\band\b|\bbut\b)[^.,;\n])*|\bingress[ -]controller\b[^.\n]*|노드\s?접속|\badmission webhooks?\b[^.\n]*|"
                           r"\bpull\w*\s+(?:the\s+)?image\b[^\n]*|\bfailed to do request\b|\bregistry\b|"
                           # likewise where a particle is written onto it
                           r"(?<=\bfailed to do )request(?=[^\x00-\x7f])")
# a no-break or full-width space: \s of the ASCII rules does not see one
_WIDE_SPACE = re.compile(r"(?![\x00-\x7f])\s")
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")


def request_symptom(text: str) -> bool:
    """Whether the text (a question, an alert's name and summary) names a symptom on the requests' way."""
    if not text:
        return False
    for part in _SENTENCE.split(_NOT_REQUESTS.sub(" ", _RESOURCE_PARTICLE.sub(r"\1 ", _RESOURCE_REQUESTS.sub(" ", _WIDE_SPACE.sub(" ", text.lower()))))):
        if _STRONG.search(part) or (_SYMPTOM.search(part) and _WAY.search(part)):
            return True
    return False


def axis(offered: Collection[str], symptom: str) -> bool:
    """Whether the cause mode counts the trace reads as an axis of their own: ai.causeTraceFirst is on, a trace search is
    offered and the symptom is on the requests' way (cause_mode.TRACES)."""
    return on() and "traces_search" in offered and request_symptom(symptom)


def rule_for(offered: Collection[str]) -> str:
    """RULE when the switch is on and a trace search is offered, else ""."""
    return RULE if on() and "traces_search" in offered else ""


# A double-quoted string, else a single-quoted one that holds no double quote or backslash, else any other text.
_QUOTE = re.compile("[\"']")
_READ = re.compile(r'''"(?:[^"\\]|\\.)*("?)|'[^'"\\]*('?)''')
_EQ2 = re.compile(r"(?<![=!<>~])==(?!=)")
_BARE_SERVICE = re.compile(r"(?<![\w.])service\.name")
_STATUS_HEAD = re.compile(r"(?<![\w.])(status\s*=\s*)$")


def _pieces(text: str) -> list:
    """text cut into [kind, text] pairs: "s" for a quoted string (either kind), "o" for what is between them."""
    out, at = [], 0
    for start, end in strings_of(text, _QUOTE, _READ):
        if start > at:
            out.append(["o", text[at:start]])
        out.append(["s", text[start:end]])
        at = end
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
