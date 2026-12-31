"""What the code reads for a new-dashboard turn before the first model call: the names a draft is made of, as the person.

Five reads (metric names, templates, namespaces, log label names with the newest lines' level, trace attribute names)
and, where the list of metric names was cut, one more of the names the templates read; all within SECONDS, and only what
a tool this turn offers would read. Names and counts only, no value of a series and no log line. A read that was refused,
is not served or did not answer is said so, never left out as if there were nothing. The metric names and the templates
are kept for the turn, so the builder's card does not read them again (dashboard_builder.card).
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Mapping, Optional, Sequence

from app.services.ai import dashboard_builder as builder
from app.services.ai import dashboard_signals, module_ai_tools, plain_names, store_words

SECONDS = 4.0
MAX_CHARS = 6000
PER_SIGNAL = 6
MAX_NAMESPACES = 200
_NAMESPACE_NAME = re.compile(r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?")  # the metric names route's
NAMES_LISTED = 200  # names of the read that lists the asked namespaces' first and one of each family in turn
MAX_NAMESPACES_ASKED = 5  # as the route takes
MAX_LABELS = 40
MAX_TRACE_NAMES = 40
MAX_TEMPLATE_PANELS = 30
MAX_NAMESPACE_CHARS = 2000  # of MAX_CHARS, so a long list does not push out the logs and the traces behind it
MAX_LOOKED_UP = 200  # the names one read of the store answers (k8s-service promValuesMax)
MAX_FILTER_CHARS = 500  # a level filter is given whole or not at all: the longest the log door writes is about 300
TAGS_TOOL = "traces_tags"
# the tool whose reading each part is, when the turn offers it
METRICS_TOOL, LABELS_TOOL, LOGS_TOOL = "metrics_names", "metrics_labels", "logs_labels"
_METRIC_NAME = re.compile(r"[A-Za-z_:][A-Za-z0-9_:]*")
_LEVEL_KINDS = ("label", "metadata", "field")
_WHY = {"no_store": "Kubeast reads no such store for this cluster", "forbidden": "this user may not read them",
        "unread": "could not be read this time"}


@dataclass
class Material:
    cluster: str
    text: str = ""
    read: Dict[str, int] = field(default_factory=dict)  # what was read, how many of each: the audit row
    unread: List[str] = field(default_factory=list)
    names: Optional[tuple] = None  # _names_reader's answer, when it was read
    templates: Any = None  # the template list's answer, when it was read
    # what the log and trace pieces are written from (dashboard_pieces): a state is None where the read was not made
    log_state: Optional[str] = None
    log_names: List[str] = field(default_factory=list)
    log_cut: bool = False
    levels: Optional[Dict[str, Any]] = None
    trace_state: Optional[str] = None
    trace_names: List[str] = field(default_factory=list)
    trace_cut: bool = False
    log_backend: str = ""  # as the labels read answered it, "" when it did not say


def _line(value: Any, limit: int = 100) -> str:
    return " ".join(str(value).split())[:limit]


def _left(count: int) -> str:
    return f" (left out as not plain names: {count})" if count else ""


async def _get(client, path: str, params: Dict[str, str], deadline: float) -> tuple:
    """(status, data) of one read: "ok", "no_store", "forbidden" or "unread"."""
    try:
        response = await asyncio.wait_for(client.request("GET", path, params=params), max(0.0, deadline - time.monotonic()))
    except Exception:
        return "unread", None
    if response.status_code == 403:
        return "forbidden", None
    data = builder._data(response) if 200 <= response.status_code < 300 else None
    if not isinstance(data, dict):
        return "unread", None
    return ("no_store", None) if data.get("available") is False else ("ok", data)


async def _apps_of(client, cluster: str, listed: Sequence[str], deadline: float) -> Dict[str, int]:
    """Under how many job, service or service_name values each of the listed request counters has series, in one read,
    where there are two or more to choose from. A count of one is left out: the apps of such a metric may stand under
    another label (a proxy's or a mesh's), so it says nothing. Empty when the read did not answer."""
    asked = [n for n in listed if _METRIC_NAME.fullmatch(n) and not n.endswith(("_bucket", "_sum"))]
    if len(asked) < 2:
        return {}
    state, data = await _get(client, builder.INSTANT_PATH, {"cluster": cluster, "query":
        'count by (__name__) (count by (__name__, job, service, service_name) ({__name__=~"' + "|".join(asked) + '"}))'}, deadline)
    rows = data.get("results") if state == "ok" else None
    out: Dict[str, int] = {}
    for row in rows if isinstance(rows, list) else []:
        metric, value = (row.get("metric"), row.get("value")) if isinstance(row, dict) else (None, None)
        if isinstance(metric, dict) and metric.get("__name__") in asked and isinstance(value, (int, float)) and value >= 2:
            out[metric["__name__"]] = int(value)
    return out


def _held_in(words: set, text: str) -> int:
    """How many of the person's words the text holds, one or many."""
    return sum(store_words.either_number(w) in text for w in words)


async def _names_first(client, cluster: str, namespaces: Sequence[str], deadline: float) -> tuple:
    """(the names of the metric names route's own choice for a cut list, how many of the first are the namespaces'):
    those of the namespaces' series first, one of each first word in turn. Empty when it did not answer."""
    asked = {"cluster": cluster, "limit": str(NAMES_LISTED), "spread": "1"}
    if namespaces:
        asked["namespace"] = ",".join(namespaces[:MAX_NAMESPACES_ASKED])
    state, data = await _get(client, builder.METRIC_INFO_PATH, asked, deadline)
    rows = data.get("metrics") if state == "ok" else None
    names = [m["name"] for m in rows if isinstance(m, dict) and isinstance(m.get("name"), str)] if isinstance(rows, list) else []
    inside = data.get("namespace_names") if names else 0
    return names, inside if isinstance(inside, int) and namespaces else 0


def _by_signal(names: Sequence[str], words: set, used: set, first: Sequence[str] = (), inside: int = 0) -> Dict[str, List[str]]:
    """PER_SIGNAL names of each signal: those of the asked namespaces (the first `inside` of `first`), then those a
    template reads, those the person's words are in, and the rest as `first` has them, else by name."""
    of_namespace, place = set(first[:inside]), {n: i for i, n in enumerate(first)}
    ordered = sorted(names, key=lambda n: (n not in of_namespace, n not in used, not _held_in(words, n.lower()),
                                           place.get(n, len(place)), n))
    found: Dict[str, List[str]] = {}
    for name in plain_names.plain(plain_names.METRIC, ordered)[0]:
        for signal in dashboard_signals._of_query("prometheus", name, ""):
            row = found.setdefault(signal, [])
            if len(row) < PER_SIGNAL:
                row.append(name)
    return found


def _signal_lines(found: Dict[str, List[str]], apps: Dict[str, int]) -> List[str]:
    def said(signal: str, name: str) -> str:
        counted = signal == "requests" and name in apps
        return _line(name) + (f" ({apps[name]} job or service names)" if counted else "")

    return [f"- {signal}: {', '.join(said(signal, n) for n in row)}" for signal, row in sorted(found.items())]


def _plain_values(answer: tuple) -> List[str]:
    values = answer[1].get("values") if answer[0] == "ok" else None
    return plain_names.plain(plain_names.NAMESPACE, values)[0] if isinstance(values, list) else []


def _template_panels(templates: Any, names: set, words: set) -> tuple:
    """(the panels of the templates whose metrics are all here, those the person's words are in first; the units left out)."""
    out: List[tuple] = []
    left = 0
    for t in templates if isinstance(templates, list) else []:
        requires = t.get("requires") if isinstance(t, dict) else None
        if not isinstance(requires, list) or not requires or any(r not in names for r in requires):
            continue
        spec = ((t.get("dashboard") or {}).get("spec") or {}) if isinstance(t.get("dashboard"), dict) else {}
        for pid, panel in (spec.get("panels") or {}).items():
            if not isinstance(panel, dict):
                continue
            unit = (panel.get("fieldDefaults") or {}).get("unit")
            row = f'- {_line(t.get("id"), 60)}/{_line(pid, 40)}: {_line(panel.get("title"), 60)}'
            near = f'{row} {t.get("title") or ""}'.lower()
            units, dropped = plain_names.plain(plain_names.UNIT, [unit])
            left += dropped
            out.append((-_held_in(words, near), row + (f" ({units[0]})" if units else "")))
    return [row for _score, row in sorted(out, key=lambda pair: pair[0])], left


def _filters(found: Any) -> str:
    """The level read's own filters for a class of lines, to be copied into a query as they are: never a cut one."""
    if not isinstance(found, dict):
        return ""
    rows = [f"{_line(kind, 30)}: {text}" for kind, text in list(found.items())[:4]
            if isinstance(text, str) and text and len(text) <= MAX_FILTER_CHARS and "\n" not in text]
    return f"; filters to copy ({'; '.join(rows)})" if rows else ""


def _numbers_left_out(levels: Mapping[str, Any]) -> str:
    """Lines that write their level as a number which the filters above do not find."""
    numbered = levels.get("numbered")
    if not isinstance(numbered, dict) or numbered.get("numbers"):
        return ""
    name = str(numbered.get("name") or "")
    if not plain_names.shaped(plain_names.NAME, name):
        return ""
    return (f"; {int(numbered.get('lines') or 0)} of the newest {levels.get('lines')} lines write their level as a number in "
            f"{name}; these filters leave them out")


def _level(levels: Any) -> str:
    if not isinstance(levels, dict) or levels.get("failed"):
        return "the level of the newest lines could not be read"
    if not levels.get("lines"):
        return "no line in the newest read, so no level was seen"
    name = str(levels.get("name") or "")
    if name and not plain_names.shaped(plain_names.NAME, name):  # its filters hold it too
        return "the name the newest lines give their level is not a plain name"
    if not name:
        return f"none of the newest {levels.get('lines')} lines has a level name{_filters(levels.get('text_filters'))}{_numbers_left_out(levels)}"
    values, left = plain_names.plain(plain_names.LEVEL, [v.get("value") for v in levels.get("values") or [] if isinstance(v, dict)])
    seen = f", values seen: {', '.join(values[:8]) or 'none shown'}{_left(left)}" if values or left else ""
    kind = levels.get("kind") if levels.get("kind") in _LEVEL_KINDS else "name"
    return f"level is the {kind} {name}{seen}{_filters(levels.get('filters'))}{_numbers_left_out(levels)}"


async def _names_among(client, cluster: str, wanted: Sequence[str], deadline: float) -> Optional[List[str]]:
    """Which of `wanted` the cluster has, in one read; None when it did not answer."""
    asked = [n for n in dict.fromkeys(wanted) if _METRIC_NAME.fullmatch(n)][:MAX_LOOKED_UP]
    if not asked:
        return []
    state, data = await _get(client, builder.METRIC_NAMES_PATH, {
        "label": "__name__", "selector": '{__name__=~"' + "|".join(asked) + '"}', "cluster": cluster}, deadline)
    values = data.get("values") if state == "ok" else None
    return [v for v in values if isinstance(v, str)] if isinstance(values, list) else None


async def read_log_labels(client, cluster: str, deadline: float) -> tuple:
    """(status, data) of the log label names with the level of the newest lines of the last hour."""
    now = int(time.time())
    return await _get(client, builder.LOG_LABELS_PATH, {"levels": "true", "cluster": cluster, "start": builder._rfc3339(now - 3600),
                                                        "end": builder._rfc3339(now)}, deadline)


async def read_trace_names(traces: Callable[[], Awaitable[str]], deadline: float) -> tuple:
    """(status, names as scope.name, whether the list was cut) of the trace attribute names."""
    try:
        data = json.loads(await asyncio.wait_for(traces(), max(0.0, deadline - time.monotonic())))
    except Exception:
        return "unread", None, False
    # the tool says why it read nothing instead of answering names
    status = data.get("status") if isinstance(data, dict) else None
    if status in ("unavailable", "forbidden"):
        if status == "forbidden":
            return "forbidden", None, False
        # a store that is set and does not give its names is unavailable too: that one is not "no store"
        reason = str(data.get("reason") or "")
        return "unread" if reason and "not configured" not in reason else "no_store", None, False
    scopes = data.get("scopes") if isinstance(data, dict) else None
    if not isinstance(scopes, dict):
        return "unread", None, False
    names = [f"{scope}.{n}" for scope, row in scopes.items() if scope in ("resource", "span") and isinstance(row, list) for n in row]
    return "ok", names, bool(data.get("truncated"))


async def _not_offered() -> tuple:
    return "not_offered", None, False


async def gather(service, client, cluster: str, message: str, traces: Optional[Callable[[], Awaitable[str]]],
                 seconds: float = SECONDS, offered: Optional[set] = None, fix: bool = False) -> Material:
    """The material of one turn. traces: the trace attribute names' read (the chat's traces_tags tool, as this person),
    None where the turn does not offer it. offered: the names of the tools the turn offers, so the model is given no name
    it could not have read itself; None, all of them. fix: the turn changes a document it holds, so only the metric names
    (and the templates, which say which names to ask for past a cut list) are read; the rest the tools find when needed."""
    def may(tool: str) -> bool:
        return offered is None or tool in offered

    out = Material(cluster)
    deadline = time.monotonic() + seconds
    names_read = builder._names_reader(client, cluster, deadline)
    metrics = may(METRICS_TOOL) or may(LABELS_TOOL)

    async def metric_names() -> tuple:
        return await names_read() if metrics else ("not_offered", None, False)

    async def names_and_templates() -> tuple:
        """The names, the templates, the names these read and, past a cut list, which of those are there (None: not
        answered). Beside the other reads, so a slow log store does not take the last one's time."""
        (state, names, cut), templates = await asyncio.gather(
            metric_names(), _get(client, builder.TEMPLATES_PATH, {"cluster": cluster}, deadline))
        items = templates[1].get("items") if templates[0] == "ok" else None
        used = {r for t in items or [] if isinstance(t, dict) for r in t.get("requires") or [] if isinstance(r, str)}
        # the store answers the first names of the alphabet: the ones the templates read are asked for by name
        more = await _names_among(client, cluster, sorted(used), deadline) if cut and names is not None else []
        return state, names, cut, templates, items, used, more

    async def trace_names() -> tuple:
        if traces is None:
            return "not_offered", None, False
        return await read_trace_names(traces, deadline)

    (names_state, names, cut, templates, items, used, more_names), spaces, logs, tags = await asyncio.gather(
        names_and_templates(),
        _get(client, builder.METRIC_NAMES_PATH, {"label": "namespace", "cluster": cluster}, deadline) if may(LABELS_TOOL) and not fix else _not_offered(),
        read_log_labels(client, cluster, deadline) if may(LOGS_TOOL) and not fix else _not_offered(),
        trace_names() if not fix else _not_offered())

    if not fix:
        out.log_state, out.trace_state = logs[0], tags[0]
        if logs[0] == "ok":
            out.log_names = [v for v in logs[1].get("values") or [] if isinstance(v, str)]
            out.log_cut, out.levels = bool(logs[1].get("truncated")), logs[1].get("levels")
        if logs[0] == "ok":
            out.log_backend = str(logs[1].get("backend") or "")
        if tags[0] == "ok":
            out.trace_names, out.trace_cut = [str(v) for v in tags[1]], tags[2]

    words = {w for w in re.findall(r"[a-z0-9][a-z0-9_.-]+[a-z0-9]", message.lower())}
    parts: List[str] = []
    if items is not None:
        out.templates = templates[1]
    known = more_names is not None  # whether every template's metrics were looked for
    if names is not None:
        if cut:
            names = sorted({*names, *(more_names or [])})
        out.names = (names_state, names, cut)
        out.read["metric_names"] = len(names)
        first, inside = [], 0
        # only what the route takes as a namespace: it refuses the whole read for another shape
        namespaces = [v for v in _plain_values(spaces) if v in words and _NAMESPACE_NAME.fullmatch(v)]
        if metrics and cut:
            first, inside = await _names_first(client, cluster, namespaces, deadline)
            names = sorted({*names, *first})
            out.names = (names_state, names, cut)
            out.read["metric_names"] = len(names)
        total = f"{len(names)} read, the list was cut, so more are there" if cut else f"{len(names)} in all"
        left = _left(plain_names.plain(plain_names.METRIC, names)[1])
        listed = _by_signal(names, words, used, first, inside)
        apps = await _apps_of(client, cluster, listed.get("requests") or [], deadline)
        parts += [f"Metric names ({total}){left}, some of each signal:", *_signal_lines(listed, apps)]
    elif names_state != "not_offered":
        out.unread.append(f"metric names: {_WHY.get(names_state, _WHY['unread'])}")
    if items is None:
        out.unread.append(f"templates: {_WHY.get(templates[0], _WHY['unread'])}")
    elif names is not None:
        panels, odd_units = ([], 0) if fix else _template_panels(items, set(names), words)
        out.read["templates"] = len(items)
        if not known:
            out.unread.append(f"which templates' metrics are here: {_WHY['unread']}")
        if panels:
            more = f" (the first {MAX_TEMPLATE_PANELS} of {len(panels)})" if len(panels) > MAX_TEMPLATE_PANELS else ""
            parts += [f"Template panels whose metrics are all here{more}{_left(odd_units)}:", *panels[:MAX_TEMPLATE_PANELS]]
    if spaces[0] == "ok" and isinstance(spaces[1].get("values"), list):
        values, left = plain_names.plain(plain_names.NAMESPACE, spaces[1]["values"])
        named = [v for v in values if v.lower() in words]
        shown = list(dict.fromkeys(named + values))[:MAX_NAMESPACES]
        while len(", ".join(shown)) > MAX_NAMESPACE_CHARS:
            shown = shown[:len(shown) * 9 // 10]
        out.read["namespaces"] = len(values) + left
        more = " and more" if len(values) > len(shown) or spaces[1].get("truncated") else ""
        parts.append(f"Namespaces ({len(values) + left}): {', '.join(shown) or 'none shown'}{more}{_left(left)}")
    elif spaces[0] != "not_offered":
        out.unread.append(f"namespaces: {_WHY.get(spaces[0], _WHY['unread'])}")
    if logs[0] == "ok" and isinstance(logs[1].get("values"), list):
        values, left = plain_names.plain(plain_names.NAME, logs[1]["values"])
        out.read["log_labels"] = len(values) + left
        more = " and more" if len(values) > MAX_LABELS or logs[1].get("truncated") else ""
        parts.append(f"Log label names: {', '.join(values[:MAX_LABELS]) or 'none shown'}{more}{_left(left)}; {_level(logs[1].get('levels'))}")
    elif logs[0] != "not_offered":
        out.unread.append(f"log labels: {_WHY.get(logs[0], _WHY['unread'])}")
    if tags[0] == "ok":
        values, left = plain_names.plain(plain_names.NAME, tags[1])
        out.read["trace_attributes"] = len(values) + left
        more = " and more" if len(values) > MAX_TRACE_NAMES else ""
        parts.append(f"Trace attribute names: {', '.join(values[:MAX_TRACE_NAMES]) or 'none shown'}{more}{_left(left)}")
    elif tags[0] != "not_offered":  # why a tool is not offered is said by the turn's own note (facts.missing_tools)
        # the names are read for the whole cluster; a person held to namespaces still has the tool for theirs
        why = "this user may not read them for the whole cluster; traces_tags with a namespace may still answer" if tags[0] == "forbidden" else _WHY.get(tags[0], _WHY["unread"])
        out.unread.append(f"trace attributes: {why}")

    head = (f"Read from cluster {_line(cluster, 63)} before this turn: names and counts, to write queries with. A name not "
            "listed here may still be there: look it up with the tools.")
    not_read = [f"Not read (do not take this as none): {'; '.join(out.unread)}."] if out.unread else []
    text = "\n".join([head, *not_read, *parts])
    out.text = text if len(text) <= MAX_CHARS else text[:MAX_CHARS].rsplit("\n", 1)[0] + "\n(the rest is cut)"
    return out


def reader(authorization: Optional[str]):
    """The builder's client: the gateway, as the person, counted as the AI's reads."""
    from app.services.http_shared import ScopedClient

    headers = {"Authorization": authorization.strip()} if authorization and authorization.strip() else {}
    headers["X-Kubeast-Query-Origin"] = "ai"
    return ScopedClient(module_ai_tools.GATEWAY_URL, timeout=module_ai_tools.TIMEOUT_SECONDS, headers=headers)
