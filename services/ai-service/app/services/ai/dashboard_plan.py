"""The plan of a dashboard the AI builder writes (dashboard_builder.py), as pure functions of the document.

The plan is what the person reads before a dashboard is saved: its title, cluster and time, its variables, and each
panel with its queries and what the builder's check found of them, and for a change to a saved dashboard which panels
and variables the change adds, changes, keeps or removes. The check reads each query as the dashboards' screens draw it
(frontend/src/modules/dashboards/queries.ts): a hidden query sends nothing, a Prometheus query is read in any panel but
a logs panel, a LogQL log query only in a logs panel and a LogQL metric query only in a panel that draws numbers, a
TraceQL search in a table panel and a TraceQL metrics query in a panel that draws numbers, and a panel of a kind the
screens do not draw yet draws nothing. This
module finds what keeps a panel from drawing before anything is read, writes each query as the check sends it (the
variables given a value) and puts the plan together from what the reads found.
"""
from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

# The panel kinds the screens draw (model.ts DRAWN_KINDS: the eight of v0, heatmap, histogram, barchart and piechart, the five of
# state-timeline, status-history, trend, xychart, candlestick, and the datagrid, the five lists, box plot and host map of 0.9.0); the
# model holds more, which draw "not yet". test_dashboard_draw_stores holds this list equal to the screens' DRAWN_KINDS.
DRAWN_KINDS = ("timeseries", "stat", "gauge", "bargauge", "table", "logs", "text", "traces", "heatmap", "histogram", "barchart", "piechart",
               "state-timeline", "status-history", "trend", "xychart", "candlestick", "datagrid", "alertlist", "dashlist", "annolist", "nodeGraph",
               "boxplot", "hostmap", "nativehistogram", "flamegraph", "canvas", "geomap", "issues", "slo")
# The kinds that read the console themselves and take no query (listKinds.ts SELF_READ_KINDS), as text takes none.
NO_QUERY_KINDS = ("text", "alertlist", "dashlist", "annolist", "nodeGraph", "issues")
DRAWN_STORES = ("prometheus", "loki", "tempo", "victorialogs")
# The log store a query names is the one the cluster has (features.logSearch.backend): loki, or victorialogs.
LOG_STORES = ("loki", "victorialogs")
# The kinds that draw numbers: a PromQL query, a LogQL metric query and a TraceQL metrics query draw in these
# (queries.ts NUMERIC_KINDS).
NUMERIC_KINDS = ("timeseries", "stat", "gauge", "bargauge", "table", "heatmap", "histogram", "barchart", "piechart",
                 "state-timeline", "status-history", "trend", "xychart", "candlestick", "datagrid", "boxplot", "hostmap", "flamegraph", "geomap", "slo")
# The kinds a TraceQL search draws in: a table of its traces.
TRACE_SEARCH_KINDS = ("table",)
_LOGSQL_PIPE = re.compile(r"\s*([A-Za-z_][A-Za-z0-9_]*)\s*(\()?")
_LOGSQL_STATS_FUNCTIONS = frozenset((
    "any", "avg", "count", "count_empty", "count_uniq", "count_uniq_hash", "field_max", "field_min", "histogram",
    "json_values", "max", "median", "min", "quantile", "rate", "rate_sum", "row_any", "row_max", "row_min", "stddev",
    "sum", "sum_len", "uniq_values", "values"))
_LOGQL_LEAD =re.compile(r"^(?:\s|#[^\n]*(?:\n|$))*")
_TRACEQL_METRICS = re.compile(r"\|\s*(rate|count_over_time|sum_over_time|avg_over_time|min_over_time|max_over_time|"
                              r"quantile_over_time|histogram_over_time|compare)\s*\(")
# A traces panel's query: a trace ID, or a TraceQL filter of that ID alone (queries.ts traceIdOfQuery).
_TRACE_ID = re.compile(r"[0-9a-fA-F]{1,32}")
_TRACE_ID_FILTER = re.compile(r'\{\s*trace:id\s*=\s*"([0-9a-fA-F]{1,32})"\s*\}')
TRACES_QUERY = 'a traces panel shows one trace: its query is a trace ID (often a variable, $traceId) or { trace:id = "…" }'
# What the plan shows at most: panels, the letters of a query and of a title or a message.
MAX_PANELS_SHOWN = 60
MAX_EXPR_CHARS = 500
MAX_WORDS_CHARS = 120
MAX_MESSAGE_CHARS = 300

# What a check of a query can find. The first five keep the dashboard from a card: its panel would draw nothing, or an
# error, for the person who asked. "unchecked" and "kept" do not: a query the check could not write with a value for
# each variable, past the check's number of reads, or of a panel a change keeps as it was. Nor do "time" and "busy": a
# read the check's time ran out before (dashboard_builder.CHECK_SECONDS), and one the query pool refused for the person's
# minute (429), once more after its wait.
PROBLEM_CHECKS = ("error", "empty", "forbidden", "out_of_scope", "no_store")
CHECKS = PROBLEM_CHECKS + ("ok", "unchecked", "kept", "pending", "time", "busy")

# The time units of a relative time (now-6h): Grafana's.
_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 7 * 86400, "M": 30 * 86400, "y": 365 * 86400}
_RELATIVE = re.compile(r"now-([1-9][0-9]{0,5})([smhdwMy])")
DEFAULT_RANGE_SECONDS = 6 * 3600


class PatchError(ValueError):
    """A JSON Patch operation that cannot apply to the document (RFC 6902): the module refuses the same patch."""


# --- JSON Patch (RFC 6902) and JSON Pointer (RFC 6901) -----------------------------------------------------------------

def _tokens(pointer: Any) -> List[str]:
    if not isinstance(pointer, str) or (pointer and not pointer.startswith("/")):
        raise PatchError(f"{pointer!r} is not a JSON Pointer")
    if pointer == "":
        return []
    out = []
    for raw in pointer[1:].split("/"):
        if re.search(r"~(?![01])", raw):
            raise PatchError(f"{pointer!r} holds a ~ that is neither ~0 nor ~1")
        out.append(raw.replace("~1", "/").replace("~0", "~"))
    return out


def _index(token: str, length: int, *, end: bool) -> int:
    """An array index of a pointer: digits without a leading zero, at most the length when it names where to add."""
    if end and token == "-":
        return length
    if not re.fullmatch(r"0|[1-9][0-9]*", token):
        raise PatchError(f"{token!r} is not an array index")
    i = int(token)
    if i > length or (i == length and not end):
        raise PatchError(f"index {i} is past the array's end")
    return i


def _parent(doc: Any, tokens: List[str]) -> Any:
    node = doc
    for token in tokens[:-1]:
        if isinstance(node, dict):
            if token not in node:
                raise PatchError(f"{token!r} does not exist")
            node = node[token]
        elif isinstance(node, list):
            node = node[_index(token, len(node), end=False)]
        else:
            raise PatchError(f"{token!r} is under a value that is neither an object nor an array")
    return node


def _get(doc: Any, tokens: List[str]) -> Any:
    if not tokens:
        return doc
    node = _parent(doc, tokens)
    last = tokens[-1]
    if isinstance(node, dict):
        if last not in node:
            raise PatchError(f"{last!r} does not exist")
        return node[last]
    if isinstance(node, list):
        return node[_index(last, len(node), end=False)]
    raise PatchError(f"{last!r} is under a value that is neither an object nor an array")


def _add(doc: Any, tokens: List[str], value: Any) -> Any:
    if not tokens:
        return value
    node = _parent(doc, tokens)
    last = tokens[-1]
    if isinstance(node, dict):
        node[last] = value
    elif isinstance(node, list):
        node.insert(_index(last, len(node), end=True), value)
    else:
        raise PatchError(f"{last!r} is under a value that is neither an object nor an array")
    return doc


def _remove(doc: Any, tokens: List[str]) -> Tuple[Any, Any]:
    if not tokens:
        raise PatchError("the whole document cannot be removed")
    node = _parent(doc, tokens)
    last = tokens[-1]
    if isinstance(node, dict):
        if last not in node:
            raise PatchError(f"{last!r} does not exist")
        return doc, node.pop(last)
    if isinstance(node, list):
        return doc, node.pop(_index(last, len(node), end=False))
    raise PatchError(f"{last!r} is under a value that is neither an object nor an array")


def _equal(a: Any, b: Any) -> bool:
    """JSON equality: numbers by value, true and false apart from numbers, members in any order."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_equal(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_equal(x, y) for x, y in zip(a, b))
    return type(a) is type(b) and a == b


def apply_patch(document: Any, operations: Any) -> Any:
    """A copy of document with the operations applied in order (RFC 6902), or PatchError naming the operation that does
    not apply; the document is not changed."""
    if not isinstance(operations, list):
        raise PatchError("operations is not a list")
    doc = copy.deepcopy(document)
    for n, op in enumerate(operations, 1):
        name = op.get("op") if isinstance(op, dict) else None
        path = op.get("path") if isinstance(op, dict) else None
        try:
            if name not in ("add", "remove", "replace", "move", "copy", "test"):
                raise PatchError(f"{name!r} is not an operation of RFC 6902")
            tokens = _tokens(path)
            if name in ("add", "replace", "test") and "value" not in op:
                raise PatchError("it has no value")
            if name == "add":
                doc = _add(doc, tokens, copy.deepcopy(op["value"]))
            elif name == "remove":
                doc, _removed = _remove(doc, tokens)
            elif name == "replace":
                _get(doc, tokens)
                if not tokens:
                    doc = copy.deepcopy(op["value"])
                else:
                    node = _parent(doc, tokens)
                    node[tokens[-1] if isinstance(node, dict) else _index(tokens[-1], len(node), end=False)] = copy.deepcopy(op["value"])
            elif name == "test":
                if not _equal(_get(doc, tokens), op["value"]):
                    raise PatchError("the value there is not the value it tests")
            else:
                source = _tokens(op.get("from"))
                if name == "move" and source != tokens and tokens[:len(source)] == source:
                    raise PatchError("a value cannot move into one of its own members")
                value = copy.deepcopy(_get(doc, source))
                if name == "move":
                    doc, value = _remove(doc, source)
                doc = _add(doc, tokens, value)
        except PatchError as e:
            raise PatchError(f"operation {n} ({name} {path}): {e}") from None
    return doc


# --- the document -------------------------------------------------------------------------------------------------------

def _obj(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


def _words(value: Any, limit: int = MAX_WORDS_CHARS) -> str:
    text = value if isinstance(value, str) else ("" if value is None else str(value))
    return text if len(text) <= limit else text[:limit] + "…"


def spec_of(doc: Any) -> Dict[str, Any]:
    return _obj(_obj(doc).get("spec"))


def panels_of(doc: Any) -> Dict[str, Dict[str, Any]]:
    return {k: _obj(v) for k, v in _obj(spec_of(doc).get("panels")).items() if isinstance(k, str)}


def placed(doc: Any) -> set:
    """The panels the layout places, at the top or in a row: a panel it does not place is not drawn."""
    layout = _obj(spec_of(doc).get("layout"))
    items = list(_list(layout.get("items")))
    for row in _list(layout.get("rows")):
        items += _list(_obj(row).get("items"))
    return {_obj(i).get("panel") for i in items if isinstance(_obj(i).get("panel"), str)}


def range_seconds(doc: Any) -> int:
    """The length of the dashboard's time as the check reads it: a relative from (now-6h), else six hours."""
    match = _RELATIVE.fullmatch(str(_obj(spec_of(doc).get("time")).get("from", "")).strip())
    if not match:
        return DEFAULT_RANGE_SECONDS
    return min(int(match.group(1)) * _UNITS[match.group(2)], 400 * 86400)


# --- variables: each query as the check sends it ------------------------------------------------------------------------

class Unchecked(ValueError):
    """A query the check cannot write with a value for each variable it names: shown, not read, not a problem."""


class Undeclared(ValueError):
    """A query that names a variable the dashboard does not declare: the screens send it as written, an error."""


@dataclass(frozen=True)
class Value:
    """What a variable stands for in a check: one value, a regular expression of several (or of all), or nothing known."""
    text: str
    regex: bool = False
    known: bool = True
    shown: str = ""
    saved: bool = True  # False for a value taken in place of one: none is saved with the dashboard


_ANY = Value(".*", regex=True, known=False, shown="(any)", saved=False)
# $__rate_interval is not here: it is the screen's own, from the query's minimum step (dashboard_fill.rate_window).
_BUILTINS_FIXED = {"__interval": "1m", "__interval_ms": "60000", "__auto": "1m",
                   "__auto_interval": "1m", "__user": ""}


def _plain_values(current: Any) -> List[str]:
    value = current.get("value", current.get("text")) if isinstance(current, dict) else current
    values = value if isinstance(value, list) else [value]
    return [str(v) for v in values if isinstance(v, (str, int, float)) and not isinstance(v, bool)]


def _usable(text: str) -> bool:
    """A value the check may put in a query's quoted string as it is."""
    return '"' not in text and "\\" not in text and "\n" not in text


def variable_value(variable: Dict[str, Any]) -> Optional[Value]:
    """What a variable stands for in a check, or None when it can stand for nothing the check knows (a switch, an ad hoc
    filter). A cluster variable is empty, as the screens send it in a query (the query goes to that cluster)."""
    kind = variable.get("kind")
    if kind == "cluster":
        return Value("", shown="(the dashboard's cluster)")
    default = _obj(variable.get("ext")).get("query")
    if variable.get("libraryVariable") and kind in ("textbox", "constant") and isinstance(default, str):
        # a library variable keeps no current value: the screens take its default before one of the dashboard's
        return Value(default, shown=default or '""') if _usable(default) else None
    values = _plain_values(variable.get("current"))
    if "$__all" in values:
        all_value = variable.get("allValue")
        if isinstance(all_value, str) and all_value and _usable(all_value):
            return Value(all_value, regex=True, shown="All")
        return Value(".*", regex=True, shown="All")
    values = [v for v in values if _usable(v)]
    if len(values) > 1:
        return Value("(" + "|".join(values) + ")", regex=True, shown=", ".join(values))
    if len(values) == 1:
        return Value(values[0], shown=values[0])
    options = [o for o in _list(variable.get("options")) if isinstance(_obj(o).get("value"), str) and _usable(o["value"])]
    if kind in ("custom", "interval", "constant") and options:
        return Value(options[0]["value"], shown=options[0]["value"], saved=False)
    query = _obj(variable.get("query"))
    if kind == "constant" and isinstance(query.get("expr"), str) and _usable(query["expr"]):
        return Value(query["expr"], shown=query["expr"])
    if kind == "interval":
        return Value("1m", shown="1m", saved=False)
    if kind == "textbox":
        return Value("", shown='""', saved=False)
    if kind == "query":
        return _ANY
    return None


def values_of(doc: Any) -> Dict[str, Optional[Value]]:
    out: Dict[str, Optional[Value]] = {}
    for variable in _list(spec_of(doc).get("variables")):
        variable = _obj(variable)
        if isinstance(variable.get("name"), str) and variable["name"]:
            out[variable["name"]] = variable_value(variable)
    return out


_NAME = r"[A-Za-z_]\w*"
# ASCII, as the screens' and the save's reference: in "$namespace에서" the name ends before the Korean letters
# A format is read up to 256 characters, as the screens' reference reads it, so that a long text of unclosed ones is not slow to read
_REF = re.compile(rf"\$\{{(?P<a>{_NAME})(?::[^}}]{{0,256}})?\}}|\[\[(?P<b>{_NAME})(?::[^\]]{{0,256}})?\]\]|\$(?P<c>{_NAME})", re.A)
# A matcher whose whole value is one variable (namespace="$namespace"); not LogQL's line filter |= "…", whose = is not a
# matcher's.
_MATCHER_REF = re.compile(
    rf'(?<!\|)(?P<op>=~|!~|!=|=)(?P<sp>\s*)"(?:\$\{{(?P<a>{_NAME})(?::[^}}"]*)?\}}|\[\[(?P<b>{_NAME})(?::[^\]"]*)?\]\]|\$(?P<c>{_NAME}))"', re.A)


def _builtin(name: str, range_s: int, title: str, min_step: str = "", every: str = "", interval: str = "",
             panel_least: str = "", scraped: str = "") -> Optional[str]:
    if name == "__rate_interval":
        from app.services.ai import dashboard_fill  # it imports this module

        window = dashboard_fill.panel_rate_window(min_step, every, panel_least, scraped)
        return dashboard_fill.go_duration(window) if window >= 1_000_000_000 else None  # under a second would be written 0s
    if interval and name in ("__interval", "__interval_ms"):
        from app.services.ai import dashboard_fill

        return interval if name == "__interval" else str(dashboard_fill.parse_interval(interval) // 1_000_000)
    if name in _BUILTINS_FIXED:
        return _BUILTINS_FIXED[name]
    return {"__range": f"{range_s}s", "__range_s": str(range_s), "__range_ms": str(range_s * 1000),
            "__dashboard": title}.get(name)


# field:~"^$name$", the LogsQL match of a variable of several values held to the whole field
_ANCHORED_REF = re.compile(rf'~(?P<sp>\s*)"\^\$(?P<c>{_NAME})\$"', re.A)
# what stands before the ~ of a negated match: !~, or LogsQL's -field:, !field: and not field:
_NEGATED = re.compile(r'(!|(?:^|[\s({|])(?:-|!|not\s+)\s*(?:"[^"]*"|\w[\w./-]*):)$', re.I)


def _logsql_exact(m: "re.Match[str]") -> bool:
    """Whether a matcher's = is LogsQL's field:= ."""
    return m.group("op") == "=" and m.string[max(0, m.start() - 1):m.start()] == ":"


def written(expr: str, values: Dict[str, Optional[Value]], range_s: int, title: str = "", min_step: str = "", every: str = "",
            interval: str = "", panel_least: str = "", scraped: str = "") -> str:
    """expr as the check sends it: each variable given its value, a value of several or of all as a regular expression
    with its matcher made one (= to =~, != to !~), a query variable with no value as any value, and the built-in
    $__rate_interval, $__interval and $__range a value of the dashboard's time. Undeclared for a variable the dashboard
    does not declare; Unchecked for one the check cannot give a value where it stands."""
    def matcher(m: "re.Match[str]") -> str:
        name = m.group("a") or m.group("b") or m.group("c")
        if name.startswith("__") or name not in values:
            return m.group(0)
        value = values[name]
        if value is None:
            raise Unchecked(f"${name} has no value the check can use")
        op = m.group("op")
        if value.regex:
            if not value.known and op in ("!=", "!~"):
                raise Unchecked(f"${name} has no value the check can use")
            op = "~" if _logsql_exact(m) else {"=": "=~", "!=": "!~"}.get(op, op)  # field:="…" is matched by field:~"…"
        return f'{op}{m.group("sp")}"{value.text}"'

    def anchored(m: "re.Match[str]") -> str:
        name = m.group("c")
        if name not in values:
            return m.group(0)
        value = values[name]
        if value is None:
            raise Unchecked(f"${name} has no value the check can use")
        if not value.known and _NEGATED.search(m.string[:m.start()]):  # "not anything" would leave nothing
            raise Unchecked(f"${name} has no value the check can use")
        return f'~{m.group("sp")}"^{value.text}$"'

    def other(m: "re.Match[str]") -> str:
        name = m.group("a") or m.group("b") or m.group("c")
        if name.startswith("__"):
            text = _builtin(name, range_s, title, min_step, every, interval, panel_least, scraped)
            if text is None:
                raise Unchecked(f"${name} is a built-in variable the check does not give a value")
            return text
        if name not in values:
            raise Undeclared(f"${name} is not a variable of this dashboard (spec.variables)")
        value = values[name]
        if value is None or not value.known or value.regex:
            # several values (or all) outside a matcher of its own: where it stands decides how Grafana writes them
            raise Unchecked(f"${name} has no value the check can use where it stands")
        return value.text

    return _REF.sub(other, _ANCHORED_REF.sub(anchored, _MATCHER_REF.sub(matcher, expr)))


# --- what to check ------------------------------------------------------------------------------------------------------

def is_logql_metric(expr: str) -> bool:
    """Whether a LogQL query is a metric query, as the screens tell them apart (queries.ts isLogQLMetric): a log query
    is a stream selector and its pipeline, so it starts with "{" once leading space and # comments are passed over."""
    rest = _LOGQL_LEAD.sub("", expr or "", count=1)
    return rest != "" and not rest.startswith("{")


def is_logsql_stats(expr: str) -> bool:
    """Whether a LogsQL query ends in a stats pipe, as the screens and the server tell them apart (logsql.ts
    isLogsQLStats, the server's isStats): a `| stats` outside strings, # comments and parentheses, in any case."""
    text, depth, i = expr or "", 0, 0
    while i < len(text):
        c = text[i]
        if c in "\"'`":
            i += 1
            while i < len(text) and text[i] != c:
                i += 2 if text[i] == "\\" and c != "`" else 1
        elif c == "#":
            nl = text.find("\n", i)
            if nl < 0:
                return False
            i = nl
        elif c == "(":
            depth += 1
        elif c == ")":
            depth = max(0, depth - 1)
        elif c == "|" and depth == 0 and (m := _LOGSQL_PIPE.match(text, i + 1)):
            word = m.group(1).lower()
            if word in ("stats", "by") or (m.group(2) and word in _LOGSQL_STATS_FUNCTIONS):
                return True
        i += 1
    return False


def trace_id_of(expr: str) -> Optional[str]:
    """The trace a traces panel's query names, in lower case (queries.ts traceIdOfQuery), or None."""
    text = (expr or "").strip()
    if _TRACE_ID.fullmatch(text):
        return text.lower()
    match = _TRACE_ID_FILTER.fullmatch(text)
    return match.group(1).lower() if match else None


def is_traceql_metrics(expr: str) -> bool:
    """Whether a TraceQL query is a metrics query, as the screens tell them apart (queries.ts isTraceQLMetrics): its
    pipeline holds a metrics function (rate(), count_over_time(), quantile_over_time() …)."""
    return bool(_TRACEQL_METRICS.search(expr or ""))


class LogBackend(str):
    """The kind of the cluster's default log store, with the kinds of its named stores; `unread` when neither is known."""

    def __new__(cls, default: str, *, kinds: Optional[Dict[str, str]] = None, unread: bool = False):
        self = super().__new__(cls, default)
        self.kinds, self.unread = kinds or {}, unread
        return self


def _store_kind(backend: str, store: str, source: str) -> str:
    """The kind a log query's store has to be: its named source's, else the default's. Where that is not known the
    query's own is taken (the read itself says when it is wrong)."""
    if store not in LOG_STORES or not isinstance(backend, LogBackend):
        return backend
    if backend.unread:
        return store
    if source:
        return backend.kinds.get(source) if backend.kinds.get(source) in LOG_STORES else store
    return str(backend)


def _store_problem(store: str, kind: str, expr: str, backend: str = "loki") -> str:
    """Why a query of this store does not draw in a panel of this kind, or "" when it does (queries.ts panelRequests).
    backend is the cluster's log store: a query names it, not the other one."""
    if store not in DRAWN_STORES:
        return f"store {store!r} is not drawn yet: use prometheus, {backend} or tempo"
    if store in LOG_STORES and store != backend:
        return f"this cluster's log store is {'VictoriaLogs' if backend == 'victorialogs' else 'Loki'}: use store {backend}"
    if store == "victorialogs":
        stats = is_logsql_stats(expr)
        if kind == "logs":
            return ("a LogsQL stats query draws numbers: put it in a timeseries, stat, gauge, bargauge or table panel, "
                    "not a logs panel") if stats else ""
        if kind not in NUMERIC_KINDS:
            return f"a VictoriaLogs query does not draw in a {kind} panel"
        return "" if stats else ("a LogsQL filter draws lines, in a logs panel only: in this panel write a stats query "
                                 "such as {…} | stats count() n, or make it a logs panel")
    if kind == "traces":
        if store != "tempo":
            return "a traces panel draws a Tempo trace only: its query is a trace ID of store tempo"
        # a variable's value is read once the query is written (panels)
        return "" if trace_id_of(expr) or _REF.search(expr or "") else TRACES_QUERY
    if store == "prometheus":
        return "a logs panel draws Loki queries only" if kind == "logs" else ""
    if store == "tempo":
        if is_traceql_metrics(expr):
            return "" if kind in NUMERIC_KINDS else ("a TraceQL metrics query draws numbers: put it in a timeseries, stat, "
                                                     "gauge, bargauge or table panel")
        if kind in TRACE_SEARCH_KINDS:
            return ""
        return ("a TraceQL search draws its traces in a table panel: in this panel write a TraceQL metrics query such as "
                "{…} | rate(), or make it a table panel")
    metric = is_logql_metric(expr)
    if kind == "logs":
        return ("a LogQL metric query draws numbers: put it in a timeseries, stat, gauge, bargauge or table panel, "
                "not a logs panel") if metric else ""
    if kind not in NUMERIC_KINDS:
        return f"a Loki query does not draw in a {kind} panel"
    return "" if metric else ("a LogQL log query draws lines, in a logs panel only: in this panel write a metric query "
                              "such as sum(count_over_time({…}[5m])), or make it a logs panel")


_IDENT = re.compile(r"[A-Za-z_:][A-Za-z0-9_:]*")
_RATE_FUNCTIONS = frozenset(("rate", "irate", "increase", "delta", "idelta", "changes", "resets", "deriv"))
# what the eval grader takes of a counter (promql.go readsCounter): they read its presence or count, not its value
_COUNTING_FUNCTIONS = frozenset(("count", "count_values", "group", "absent", "timestamp"))
_LABEL_CLAUSES = frozenset(("by", "without", "on", "ignoring", "group_left", "group_right"))
RAW_COUNTER = "a counter drawn raw: use rate() or increase() of it"


def raw_counter(expr: str, gauges: Sequence[str] = ()) -> str:
    """The first metric named `...total` that a PromQL query reads outside rate(), irate(), increase(), delta(),
    changes(), resets(), deriv(), the `..._over_time` functions and the ones that only count it (count, group, absent,
    timestamp), else "". A name inside braces, quotes, a comment or a by/on clause, a recording rule (its name holds a
    colon), a function and a name of `gauges` (the store says it is none) are not one."""
    stack: List[bool] = []  # one per open parenthesis: whether it is a call that reads a counter right
    depth_skip = 0  # inside braces: names are labels
    i, n = 0, len(expr or "")
    carried = False  # the function whose parenthesis (or by/without clause, then parenthesis) comes next
    while i < n:
        c = expr[i]
        if c in "\"'`":
            i += 1
            while i < n and expr[i] != c:
                i += 2 if expr[i] == "\\" else 1
            i += 1
        elif c == "#":
            while i < n and expr[i] != "\n":
                i += 1
        elif c == "{":
            depth_skip += 1
            i += 1
        elif c == "}":
            depth_skip = max(0, depth_skip - 1)
            i += 1
        elif c == "(":
            stack.append(carried)
            carried = False
            i += 1
        elif c == ")":
            if stack:
                stack.pop()
            i += 1
        elif m := _IDENT.match(expr, i):
            name, i = m.group(0), m.end()
            rest = expr[i:].lstrip()
            if name.lower() in _LABEL_CLAUSES and rest.startswith("("):
                j, level = expr.index("(", i), 0
                while j < n:
                    level += expr[j] == "("
                    level -= expr[j] == ")"
                    j += 1
                    if level == 0:
                        break
                i = j
            elif not depth_skip and (name in _RATE_FUNCTIONS or name.lower() in _COUNTING_FUNCTIONS
                                     or name.endswith("_over_time")):
                carried = True  # carried by the "(" read next
            else:
                carried = False
                if (not depth_skip and not rest.startswith("(") and ":" not in name and name.endswith("_total") and name not in gauges
                        and not any(stack) and not rest.startswith(("=", "!="))):
                    return name
        else:
            i += 1
    return ""


def source_params(source: str) -> Dict[str, str]:
    """The read parameter of a query that names its store (`source`), sent only when set: a read of the cluster's default
    store is the request it always was. The gateway route checks the name as it does for a panel's own read."""
    return {"source": source} if source else {}


def other_store(source: str, kind: str) -> str:
    """Said of a query of a store other than the cluster's default one: no tool of the chat reads that store."""
    return f"of the {kind} store {_words(source, 60)!r}; the chat's {kind} tools read only the default store"


def store_kind(store: str) -> str:
    return "log" if store in LOG_STORES else "metric" if store == "prometheus" else "trace"


@dataclass
class Query:
    """One query of a panel and what the check found of it."""
    panel: str
    ref: str
    store: str
    expr: str
    sent: str = ""
    check: str = "pending"
    series: int = 0
    message: str = ""
    source: str = ""
    instant: bool = False  # the screen reads it once at the end of the range, not as a range
    span: int = 0  # the seconds its panel reads, 0 for the dashboard's
    end: Optional[int] = None  # where its panel's range ends (seconds), None for now
    now: List[Dict[str, Any]] = field(default_factory=list)  # its largest values at the read, for the person alone
    drawn: bool = True  # its values are drawn in the panel's unit: no formula's hidden input, transform or override unit
    selection: Optional[str] = None  # a panel the code wrote: its "where" alone, read when it answers nothing ("": not read)
    stays: bool = False  # empty, and said to be, but no problem: the change did not write what leaves it empty


@dataclass
class Panel:
    id: str
    title: str
    kind: str
    unit: str
    queries: List[Query]
    problem: str = ""
    change: str = ""
    formulas: List[str] = field(default_factory=list)  # refIds of the shown formulas (not in queries: they send nothing)


FORMULA_NOT_READ = "a value the screen works out from other queries: it is not read here"


def is_formula(query: Any) -> bool:
    """A query the screen works out from other queries' series (a Math or a Reduce of Grafana's expression data source,
    frontend expressions.ts isExpression): it has no expr and sends nothing."""
    ext = _obj(_obj(query).get("ext"))
    source = ext.get("datasource")
    if isinstance(source, dict):
        source = "__expr__" if "__expr__" in (source.get("uid"), source.get("type")) else None
    text = ext.get("expression")
    return source == "__expr__" and ext.get("type") in ("math", "reduce") and isinstance(text, str) and bool(text.strip())


_FORMULA_REF = re.compile(r"\$(?:\{([^}]+)\}|([A-Za-z_]\w*))")
_BARE_REF = re.compile(r"\$([A-Za-z_]\w*)")


def _formula_reads(query: Dict[str, Any]) -> List[str]:
    """The refIds one formula reads."""
    ext = query["ext"]
    text = ext["expression"].strip()
    if ext["type"] == "reduce":
        return [re.sub(r"^\$\{?|\}?$", "", text)]
    closed = text.rfind("}") + 1  # a brace after the last one that closes names nothing
    return [*(a or b for a, b in _FORMULA_REF.findall(text[:closed])), *_BARE_REF.findall(text[closed:])]


def _reads_itself(queries: List[Any], fed: set) -> List[str]:
    """The formulas among `fed` that read themselves, directly or through others: the screen cannot work them out."""
    formulas = {str(q.get("refId")): q for q in map(_obj, queries) if is_formula(q)}
    out = []
    for start in sorted(fed & set(formulas)):
        seen: set = set()
        left = _formula_reads(formulas[start])
        while left:
            ref = left.pop()
            if ref in formulas and ref not in seen:
                seen.add(ref)
                left += _formula_reads(formulas[ref])
        if start in seen:
            out.append(start)
    return out


def formula_feeds(queries: List[Any]) -> set:
    """The refIds the panel's shown formulas read, through any formulas between them (frontend expressions.ts
    expressionInputs): the hidden queries among them are read for the screen's formulas."""
    formulas = {str(q.get("refId")): q for q in map(_obj, queries) if is_formula(q)}
    feeds: set = set()
    left = [ref for ref, q in formulas.items() if not q.get("hide")]
    while left:
        for ref in _formula_reads(formulas[left.pop()]):
            if ref not in feeds:
                feeds.add(ref)
                if ref in formulas:
                    left.append(ref)
    return feeds


LIBRARY_NOT_READ = "it shows a library panel that cannot be read here, so its queries are not known"
# The screen's words for the same (dashboards.library.panelTooLarge).
LIBRARY_TOO_LARGE = ("it shows a library panel that was not loaded: the library panels of this dashboard together are more than "
                     "a read fills in, so its queries, state and values are not known")


def library_unread(panel: Any) -> str:
    """Why the module left a library panel's content out of the document, "" when it did not."""
    link = _obj(_obj(panel).get("libraryPanel"))
    return LIBRARY_NOT_READ if link.get("missing") else LIBRARY_TOO_LARGE if link.get("tooLarge") else ""


def _panel_problem(pid: str, panel: Dict[str, Any], placed_ids: set) -> str:
    kind = panel.get("kind")
    if kind not in DRAWN_KINDS:
        return f"kind {kind!r} is not drawn yet: use {', '.join(DRAWN_KINDS)}"
    if pid not in placed_ids:
        return "is not placed in spec.layout (items, or the items of a row), so it is not drawn"
    visible = [q for q in _list(panel.get("queries"))
               if not _obj(q).get("hide") and (str(_obj(q).get("expr") or "").strip() or is_formula(q))]
    if kind not in NO_QUERY_KINDS and not visible:
        if unread := library_unread(panel):
            return unread
        return "has no query: every panel but text and the lists (alertlist, dashlist, annolist, nodeGraph, issues) needs one"
    return ""


def _longest_scrape(panel: Dict[str, Any], scrape: Optional[Dict[str, str]]) -> str:
    """The longest scrape interval among the stores the panel's sent Prometheus queries read (storeScrape.ts panelScrape):
    a hidden query counts where any formula reads it, a hidden formula too (expressions.ts feedsOf)."""
    from app.services.ai import dashboard_fill

    fed = {ref for q in map(_obj, _list(panel.get("queries"))) if is_formula(q) for ref in _formula_reads(q)}
    found = [(scrape or {}).get(str(q.get("source") or ""), "") for q in map(_obj, _list(panel.get("queries")))
             if str(q.get("store") or "prometheus") == "prometheus" and str(q.get("expr") or "").strip() and not is_formula(q)
             and (not q.get("hide") or str(q.get("refId")) in fed)]
    return max((every for every in found if every), key=lambda every: dashboard_fill.parse_interval(every) or 0, default="")


def _interval(panel: Dict[str, Any], q: Dict[str, Any], values: Dict[str, Optional[Value]], scraped: str, every: str) -> str:
    """dashboard_fill.least_step of a query, a min step that is a variable read as the value chosen."""
    from app.services.ai import dashboard_fill

    min_step = str(q.get("minStep") or "")
    if (m := _REF.fullmatch(min_step)) and not (name := m.group("a") or m.group("b") or m.group("c")).startswith("__"):
        value = values.get(name)
        min_step = value.text if value and dashboard_fill.parse_interval(value.text) else ""
    elif min_step and not min_step.startswith(("$", "-")) and dashboard_fill.parse_interval(min_step) is None:
        min_step = ""
    return dashboard_fill.least_step(min_step, str(_obj(panel.get("ext")).get("interval") or ""), scraped, every)


def panels(doc: Any, values: Dict[str, Optional[Value]], range_s: int, *, check: Optional[set] = None,
           backend: str = "loki", counters: bool = False, before: Any = None, feeds: bool = False,
           times: Optional[Callable[[Dict[str, Any]], Tuple[Optional[int], int]]] = None,
           scrape: Optional[Dict[str, str]] = None) -> List[Panel]:
    """The panels of doc in their order with their queries written as the check sends them, each query "pending" (to
    read), already found ("error" for an undeclared variable, "unchecked") or, for a panel outside `check`, "kept".
    Hidden queries are left out, but with `feeds` those a shown formula reads are in. `times` answers (end, seconds) of a
    panel's own range, the end None for now; without it every panel reads `range_s` up to now. `scrape`: how often each
    metrics store is scraped, by source (features.scrape_intervals)."""
    title = _words(_obj(_obj(doc).get("metadata")).get("title"))
    placed_ids = placed(doc)
    kept = panels_of(before) if before is not None else {}
    out = []
    for pid, panel in panels_of(doc).items():
        old = {str(_obj(q).get("expr") or "") for q in _list(_obj(kept.get(pid)).get("queries"))}
        kind = str(panel.get("kind") or "")
        row = Panel(id=pid, title=_words(panel.get("title")), kind=kind,
                    unit=_words(_obj(panel.get("fieldDefaults")).get("unit"), 40), queries=[])
        looked = check is None or pid in check
        row.problem = _panel_problem(pid, panel, placed_ids) if looked else ""
        fed = formula_feeds(_list(panel.get("queries"))) if feeds else set()
        unknown = fed - {str(_obj(q).get("refId")) for q in _list(panel.get("queries"))}
        if unknown and looked and not row.problem:  # the screen says the formula failed
            row.problem = f"a formula reads {', '.join('$' + _words(r, 20) for r in sorted(unknown)[:5])}, which is no query of the panel"
        cycle = _reads_itself(_list(panel.get("queries")), fed)
        if cycle and looked and not row.problem:
            row.problem = f"the formula {', '.join('$' + _words(r, 20) for r in cycle[:5])} reads itself, so it has no value"
        end, span = times(panel) if times else (None, range_s)
        scraped = _longest_scrape(panel, scrape)
        for q in _list(panel.get("queries")):
            q = _obj(q)
            expr = str(q.get("expr") or "")
            if not q.get("hide") and is_formula(q):
                row.formulas.append(_words(q.get("refId"), 20))
            # a formula sends nothing, whatever expr was left on it (frontend queries.ts)
            if (q.get("hide") and str(q.get("refId")) not in fed) or not expr.strip() or is_formula(q):
                continue
            query = Query(panel=pid, ref=_words(q.get("refId"), 20), store=str(q.get("store") or "prometheus"),
                          expr=_words(expr, MAX_EXPR_CHARS), source=str(q.get("source") or ""),
                          instant=q.get("instant") is True, span=span, end=end,
                          drawn=not (q.get("hide") or _list(panel.get("transforms"))
                                     or any(_obj(_obj(o).get("set")).get("unit") for o in _list(panel.get("overrides")))))
            row.queries.append(query)
            if not looked:
                query.check = "kept"
            elif row.problem and kind not in DRAWN_KINDS:
                query.check, query.message = "unchecked", "its panel is not drawn"
            elif wrong := _store_problem(query.store, kind, expr, _store_kind(backend, query.store, query.source)):
                query.check, query.message = "error", wrong
            else:
                try:
                    every = (scrape or {}).get(str(q.get("source") or ""), "") if query.store == "prometheus" else ""
                    interval = _interval(panel, q, values, scraped, every) if query.store == "prometheus" else ""
                    query.sent = written(expr, values, span, title, str(q.get("minStep") or ("1m" if expr in old else "")), every,
                                         interval, str(_obj(panel.get("ext")).get("interval") or ""), scraped)
                except Undeclared as e:
                    query.check, query.message = "error", str(e)
                except Unchecked as e:
                    query.check, query.message = "unchecked", str(e)
                if kind == "traces" and query.check == "pending" and not trace_id_of(query.sent):
                    if query.sent.strip():
                        query.check, query.message = "error", TRACES_QUERY
                    else:
                        query.check, query.message = "unchecked", "its trace ID comes from a variable with no value yet"
                elif kind == "traces" and query.check == "pending":
                    query.sent = trace_id_of(query.sent) or query.sent
                elif (counters and not q.get("hide") and query.store == "prometheus" and query.check == "pending" and expr not in old
                      and (name := raw_counter(query.sent))):
                    query.check, query.message = "error", f"{name}: {RAW_COUNTER}"
        out.append(row)
    return out


MAX_DUPLICATES_SHOWN = 20


def duplicate_queries(doc: Any) -> List[Dict[str, Any]]:
    """The queries written a second time (or more) in another panel, in the order of the panels, each with the earlier
    query it repeats: it can say ext.sharedFrom = {panel, refId} and read nothing of its own. A query that already
    shares, is hidden or is empty is not one; a text panel has none."""
    first: Dict[str, tuple] = {}
    out: List[Dict[str, Any]] = []
    for pid, panel in panels_of(doc).items():
        if panel.get("kind") == "text":
            continue
        for q in map(_obj, _list(panel.get("queries"))):
            expr = str(q.get("expr") or "").strip()
            if q.get("hide") or not expr or _obj(q.get("ext")).get("sharedFrom"):
                continue
            key = repr((str(q.get("store") or "prometheus"), str(q.get("source") or ""), expr, bool(q.get("instant")), q.get("minStep") or ""))
            known = first.get(key)
            if known is None:
                first[key] = (pid, _words(q.get("refId"), 20))
            elif known[0] != pid:
                out.append({"panel": _words(pid, 60), "refId": _words(q.get("refId"), 20),
                            "sharedFrom": {"panel": _words(known[0], 60), "refId": known[1]}})
    return out


def changed_ids(before: Any, after: Any) -> Dict[str, str]:
    """For a change of a saved dashboard: each panel of either document as added, changed, kept or removed."""
    old, new = panels_of(before), panels_of(after)
    marks = {pid: ("kept" if pid in old and _equal(old[pid], panel) else "changed" if pid in old else "added")
             for pid, panel in new.items()}
    marks.update({pid: "removed" for pid in old if pid not in new})
    return marks


# A query variable's own read (label values or label names of Prometheus), once per variable in a draft, at most this many
# variables: the rest are shown as not checked. A variable's answer is a note on the plan, never a problem that keeps the card.
MAX_VARIABLE_CHECKS = 8
VARIABLE_FNS = ("label_values", "label_names")
# Each thing a variable's row can say of its read. The screen keeps only these (dashboardPlan.ts VARIABLE_CHECKS).
VARIABLE_CHECKS = ("ok", "empty", "error", "forbidden", "no_store", "unchecked", "time", "busy", "not_checked")


@dataclass
class VarCheck:
    """One query variable's read: what the check asks and what the store answered."""
    name: str
    fn: str
    label: str
    selector: str
    check: str = "pending"
    values: int = 0
    truncated: bool = False  # the store cut the list at its limit: there are more than values
    message: str = ""
    source: str = ""


def variable_checks(doc: Any, values: Dict[str, Optional[Value]], range_s: int, *, before: Any = None) -> List[VarCheck]:
    """The query variables of doc (a change: only the variables it adds or changes). The check reads Prometheus
    label_values and label_names, another store or function is "unchecked"; of those it reads, the first MAX_VARIABLE_CHECKS "pending" with their selector written as the check sends a
    query, the rest "not_checked". A selector the check cannot write is "unchecked" and read no more."""
    old = {v.get("name"): v for v in map(_obj, _list(spec_of(before).get("variables")))} if before is not None else None
    out: List[VarCheck] = []
    for variable in map(_obj, _list(spec_of(doc).get("variables"))):
        name, query = variable.get("name"), _obj(variable.get("query"))
        if not isinstance(name, str) or variable.get("kind") != "query":
            continue
        fn = query.get("fn") if isinstance(query.get("fn"), str) else ""
        if old is not None and name in old and _same_variable(old[name], variable):
            continue
        label = query.get("label") if isinstance(query.get("label"), str) else ""
        found = VarCheck(name=name, fn=fn, label=label, selector="", source=str(variable.get("source") or ""))
        if variable.get("store") not in (None, "", "prometheus") or fn not in VARIABLE_FNS:
            found.check, found.message = "unchecked", "not read: the check reads only label_values and label_names variables of Prometheus"
        elif len([c for c in out if c.check == "pending"]) >= MAX_VARIABLE_CHECKS:
            found.check, found.message = "not_checked", f"not read: a draft's check reads at most {MAX_VARIABLE_CHECKS} variables"
        elif fn == "label_values" and not label:
            found.check, found.message = "unchecked", "no label to read the values of"
        else:
            try:
                found.selector = written(query["expr"], values, range_s) if isinstance(query.get("expr"), str) and query["expr"] else ""
            except Undeclared as e:
                found.check, found.message = "error", str(e)
            except Unchecked as e:
                found.check, found.message = "unchecked", str(e)
        out.append(found)
    return out


def _variable_rows(doc: Any, values: Dict[str, Optional[Value]], before: Any = None,
                   read: Sequence[VarCheck] = ()) -> List[Dict[str, Any]]:
    old = {v.get("name"): v for v in map(_obj, _list(spec_of(before).get("variables")))} if before is not None else None
    found = {c.name: c for c in read}
    rows = []
    for variable in map(_obj, _list(spec_of(doc).get("variables"))):
        name = variable.get("name")
        if not isinstance(name, str):
            continue
        value = values.get(name)
        row = {"name": _words(name, 60), "kind": _words(variable.get("kind"), 20),
               "value": _words(value.shown if value is not None else "(none)", 80)}
        if _link_of(variable) is not None:
            row["library"] = True
        if name in found:
            c = found[name]
            row["check"] = c.check
            if c.check == "ok":
                row["values"] = c.values
                if c.truncated:
                    row["truncated"] = True
            if c.message:
                row["message"] = _words(c.message, MAX_MESSAGE_CHARS)
        if old is not None:
            row["change"] = "kept" if name in old and _same_variable(old[name], variable) else "changed" if name in old else "added"
        rows.append(row)
    if old is not None:
        names = {r["name"] for r in rows}
        rows += [{"name": _words(n, 60), "kind": _words(_obj(v).get("kind"), 20), "value": "", "change": "removed"}
                 for n, v in old.items() if isinstance(n, str) and n not in names]
    return rows


def problems(rows: Sequence[Panel], schema: Sequence[Dict[str, Any]], tries: Dict[str, int]) -> List[Dict[str, Any]]:
    """What keeps the dashboard from a card, for the model: the schema's problems, then each panel's, then each query's,
    with how many checks of this answer found its panel failing (tries)."""
    out: List[Dict[str, Any]] = [{"path": _words(p.get("path"), 120), "message": _words(p.get("message"), MAX_MESSAGE_CHARS)}
                                 for p in schema]
    for row in rows:
        if row.problem:
            out.append({"panel": row.id, "problem": row.problem, "tries": tries.get(row.id, 0)})
        for q in row.queries:
            if q.check in PROBLEM_CHECKS and not q.stays:
                out.append({"panel": row.id, "refId": q.ref, "expr": q.expr, "check": q.check,
                            "message": _words(q.message, MAX_MESSAGE_CHARS), "tries": tries.get(row.id, 0)})
    return out


def failing(rows: Sequence[Panel]) -> List[str]:
    return [row.id for row in rows if row.problem or any(q.check in PROBLEM_CHECKS and not q.stays for q in row.queries)]


# strings whole (closed or not), so no `{` or name inside one is read as the query's; `:` is part of a PromQL name and an
# operator of LogsQL
_STRINGS = r""""(?:\\.|[^"\\])*(?:"|\\?$)|'(?:\\.|[^'\\])*(?:'|\\?$)|`[^`]*(?:`|$)"""
_TOKEN = re.compile(_STRINGS + r"|=~|!~|!=|[\w.$*:-]+|\S", re.S)
_LOGSQL_TOKEN = re.compile(_STRINGS + r"|=~|!~|!=|:=|[\w.$*-]+|\S", re.S)
# namespace, exported_namespace, k8s.namespace.name; not another label with the word in it (label_namespace_team)
_NAMESPACE_LABEL = re.compile(r"namespace(?:[._]name)?$")


def _namespace_apart(expr: str, logsql: bool) -> Tuple[list, list]:
    """(the query's tokens with each value a namespace is matched against left out, those values)."""
    tokens = (_LOGSQL_TOKEN if logsql else _TOKEN).findall(expr)
    operators = ("=", "=~", "!~", "!=", ":", ":=") if logsql else ("=", "=~", "!~", "!=")
    values = []
    for n in range(2, len(tokens)):
        if tokens[n - 1] in operators and _NAMESPACE_LABEL.search(tokens[n - 2].strip("\"'`").lower()) and (logsql or tokens[n][0] in "\"'`"):
            values.append(tokens[n])
            tokens[n] = "?"
    return tokens, values


def moved_only(old: Any, new: Any, had_values: Any = None, has_values: Any = None) -> bool:
    """Whether a panel's queries differ from the ones it had in the values its namespaces are matched against, and in
    nothing else."""
    def read(panel: Any, variables: Any) -> Tuple[list, list]:
        kept, values = [], []
        fill = lambda m: getattr((variables or {}).get(m["a"] or m["b"] or m["c"]), "text", m.group(0))
        for q in map(_obj, _list(_obj(panel).get("queries"))):
            store = str(q.get("store") or "prometheus")
            tokens, found = _namespace_apart(_REF.sub(fill, str(q.get("expr") or "")), store == "victorialogs")
            kept.append((str(q.get("refId")), store, str(q.get("source") or ""), tokens))
            values.append(found)
        return kept, values

    (had, was), (has, now) = read(old, had_values), read(new, has_values)
    return had == has and was != now


def plan_of(doc: Any, *, tool: str, cluster: str, rows: Sequence[Panel], values: Dict[str, Optional[Value]],
            schema: Sequence[Dict[str, Any]], tries: Dict[str, int], before: Any = None,
            variable_reads: Sequence[VarCheck] = ()) -> Dict[str, Any]:
    """The plan the person reads: on the approval card when the check passed, under the call when it did not."""
    metadata = _obj(_obj(doc).get("metadata"))
    time = _obj(spec_of(doc).get("time"))
    marks = changed_ids(before, doc) if before is not None else {}
    shown = []
    for row in rows[:MAX_PANELS_SHOWN]:
        panel: Dict[str, Any] = {"id": _words(row.id, 60), "title": row.title, "kind": _words(row.kind, 30), "unit": row.unit,
                                 "queries": [{"refId": q.ref, "store": q.store, "expr": q.expr, "check": q.check,
                                              "series": q.series, "message": _words(q.message, MAX_MESSAGE_CHARS),
                                              **({"now": q.now} if q.now and q.drawn else {}),
                                              **({"source": _words(q.source, 60)} if q.source else {})}
                                             for q in row.queries]}
        if row.problem:
            panel["problem"] = row.problem
        if row.id in marks:
            panel["change"] = marks[row.id]
        if tries.get(row.id):
            panel["tries"] = tries[row.id]
        shown.append(panel)
    found = problems(rows, schema, tries)
    queries = [q for row in rows for q in row.queries]
    plan: Dict[str, Any] = {
        "tool": tool, "title": _words(metadata.get("title")), "name": _words(metadata.get("name"), 60),
        "cluster": _words(cluster, 120), "time": {"from": _words(time.get("from"), 40), "to": _words(time.get("to"), 40)},
        "variables": _variable_rows(doc, values, before, variable_reads), "panels": shown,
        "schema": [{"path": p["path"], "message": p["message"]} for p in found if "path" in p],
        "problems": len(found),
        "checked": {"panels": len(rows), "queries": len(queries),
                    **{check: n for check in CHECKS if (n := sum(1 for q in queries if q.check == check))}},
    }
    if len(rows) > MAX_PANELS_SHOWN:
        plan["more_panels"] = len(rows) - MAX_PANELS_SHOWN
    if duplicates := duplicate_queries(doc):
        plan["duplicate_queries"] = duplicates[:MAX_DUPLICATES_SHOWN]
        plan["duplicate_queries_note"] = ("These queries repeat an earlier panel's and are read again. Set the query's "
                                          "ext.sharedFrom to {panel, refId} of the earlier one to read it once.")
    if before is not None:
        removed = panels_of(before)
        plan["removed"] = [{"id": _words(pid, 60), "title": _words(removed[pid].get("title"))}
                           for pid, mark in marks.items() if mark == "removed"]
    return plan


# --- what else a write sets or changes ----------------------------------------------------------------------------------

# The members of a dashboard outside its panels and variables that the plan names, by these names and in this order.
# Any other member a write sets or changes is named by its path after them.
FIELDS = (("title", ("metadata", "title")), ("name", ("metadata", "name")), ("description", ("metadata", "description")),
          ("folder", ("metadata", "folder")), ("tags", ("metadata", "tags")), ("namespaces", ("metadata", "scope", "namespaces")),
          ("time", ("spec", "time")), ("refresh", ("spec", "refresh")), ("timezone", ("spec", "timezone")),
          ("cursorSync", ("spec", "cursorSync")), ("links", ("spec", "links")), ("annotations", ("spec", "annotations")),
          ("layout", ("spec", "layout")))
# Members the plan shows in its own rows (the panels, the variables, the cluster) or that a write does not choose (the id
# and the version, dashboards-service's; apiVersion and kind, the schema's).
_SHOWN_ELSEWHERE = {("spec", "panels"), ("spec", "variables"), ("metadata", "scope", "cluster"), ("metadata", "id"),
                    ("metadata", "version"), ("apiVersion",), ("kind",)}
# What a field shows at most: the items of a list and the letters of its text, the rest counted (more, cut); and how many
# fields, the rest counted (more_fields).
MAX_FIELD_ITEMS = 10
MAX_FIELD_CHARS = 300
MAX_FIELDS_SHOWN = 40
_MISSING = object()


def _at(doc: Any, path: Tuple[str, ...]) -> Any:
    node = doc
    for key in path:
        if not isinstance(node, dict) or key not in node:
            return _MISSING
        node = node[key]
    return node


def _member_paths(doc: Any) -> List[Tuple[str, ...]]:
    """Each member of the document's top level, of metadata, of metadata.scope and of spec, as a path."""
    doc, metadata = _obj(doc), _obj(_obj(doc).get("metadata"))
    return ([(k,) for k in doc if k not in ("metadata", "spec")] + [("metadata", k) for k in metadata if k != "scope"]
            + [("metadata", "scope", k) for k in _obj(metadata.get("scope"))] + [("spec", k) for k in spec_of(doc)])


def _text(value: Any) -> str:
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def field_value(value: Any) -> Dict[str, Any]:
    """A field's value as the plan shows it: its text (a list's items joined), and past what it shows, how many items
    (more) and letters (cut) it leaves out."""
    items = value if isinstance(value, list) else None
    text = ", ".join(_text(v) for v in items[:MAX_FIELD_ITEMS]) if items is not None else _text(value)
    shown: Dict[str, Any] = {"text": text[:MAX_FIELD_CHARS]}
    if items is not None and len(items) > MAX_FIELD_ITEMS:
        shown["more"] = len(items) - MAX_FIELD_ITEMS
    if len(text) > MAX_FIELD_CHARS:
        shown["cut"] = len(text) - MAX_FIELD_CHARS
    return shown


def fields_of(doc: Any, *, before: Any = None, visibility: Optional[str] = None,
              edit_access: Optional[str] = None) -> Tuple[List[Dict[str, Any]], int]:
    """What a write sets or changes besides its panels and variables, and how many more fields it leaves out: for a
    create (before None), the visibility and each member the document sets; for a change of a saved dashboard, each
    member whose value differs from the saved one, added, changed or removed, with its value before and after."""
    known = {path: name for name, path in FIELDS}
    docs = (doc,) if before is None else (before, doc)
    others = sorted({p for d in docs for p in _member_paths(d)} - set(known) - _SHOWN_ELSEWHERE)
    rows: List[Dict[str, Any]] = []
    if before is None and visibility is not None:
        rows.append({"field": "visibility", "after": field_value(visibility)})
    if before is None and edit_access == "owner":
        rows.append({"field": "edit_access", "after": field_value(edit_access)})
    for path in [p for _name, p in FIELDS] + others:
        name, after = known.get(path, ".".join(path)), _at(doc, path)
        if before is None:
            if after is not _MISSING:
                rows.append({"field": name, "after": field_value(after)})
            continue
        old = _at(before, path)
        if (old is _MISSING and after is _MISSING) or (old is not _MISSING and after is not _MISSING and _equal(old, after)):
            continue
        row: Dict[str, Any] = {"field": name, "change": "added" if old is _MISSING else "removed" if after is _MISSING else "changed"}
        if old is not _MISSING:
            row["before"] = field_value(old)
        if after is not _MISSING:
            row["after"] = field_value(after)
        rows.append(row)
    return rows[:MAX_FIELDS_SHOWN], max(0, len(rows) - MAX_FIELDS_SHOWN)


# --- variables linked to the library ------------------------------------------------------------------------------------

# dashboards-service's cap on the linked variables of a dashboard (maxVariableLinks) and its one sentence for every link
# that may not be made: neither says anything of a library variable.
MAX_VARIABLE_LINKS = 20
NO_LIBRARY_VARIABLE = "no library variable you may use has this id: unlink or remove it"
_LINK_ID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
# What a linked variable holds of its own; the rest is the library's definition.
_OWN_MEMBERS = ("name", "kind", "current", "hide", "libraryVariable")


def _link_of(variable: Any) -> Optional[str]:
    ref = _obj(variable).get("libraryVariable")
    if ref is None:
        return None
    found = _obj(ref).get("id")
    return found.lower() if isinstance(found, str) else ""


def _definition(variable: Any) -> Dict[str, Any]:
    """A variable's definition members, an empty one left out as dashboards-service leaves it out."""
    return {k: v for k, v in _obj(variable).items() if k not in _OWN_MEMBERS and v not in (None, False, 0, "", [], {})}


def _linked(doc: Any) -> List[Tuple[int, Dict[str, Any], str]]:
    return [(i, v, link) for i, v in enumerate(_list(spec_of(doc).get("variables")))
            if (link := _link_of(v)) is not None and isinstance(v, dict)]


def links_to_read(doc: Any, before: Any = None) -> Tuple[List[str], Optional[Dict[str, str]]]:
    """(the ids of the library variables doc links and before does not, each once, to be read; the problem that keeps
    them from being read: a new link past the cap)."""
    links, had = _linked(doc), {link for _i, _v, link in _linked(before)}
    new = list(dict.fromkeys(link for _i, _v, link in links if link not in had and _LINK_ID.fullmatch(link)))
    added = [i for i, _v, link in links if link not in had]
    if len(links) > MAX_VARIABLE_LINKS and (added or len(links) > len(_linked(before))):
        at = added[0] if added else links[-1][0]
        return [], {"path": f"spec.variables[{at}].libraryVariable.id",
                    "message": f"a dashboard links at most {MAX_VARIABLE_LINKS} library variables"}
    return new, None


_FIELD_REF = re.compile(r"\$\{([A-Za-z_]\w*)[.\[][^}]{0,256}\}")


def _read_names(text: Any) -> List[str]:
    """variables_named, a reference to a field of a variable (${name.text}) among them, as the save reads it."""
    return variables_named(_FIELD_REF.sub(r"${\1}", str(text or "")))


def defined_links(doc: Any) -> Any:
    """doc without the linked variables that hold neither a definition nor missing: a card's document holds bare links."""
    if not isinstance(doc, dict):
        return None
    kept = [v for v in _list(spec_of(doc).get("variables"))
            if _link_of(v) is None or _definition(v) or _obj(_obj(v).get("libraryVariable")).get("missing")]
    return {**doc, "spec": {**spec_of(doc), "variables": kept}}


def _same_variable(a: Any, b: Any) -> bool:
    """_equal of two variables, a link compared by its id alone: a read adds the library's name, version and uses."""
    return _equal(*({**_obj(v), "libraryVariable": _link_of(v)} if _link_of(v) is not None else v for v in (a, b)))


def fill_links(doc: Any, found: Dict[str, Dict[str, Any]], *, before: Any = None, cluster: str = "*",
               visibility: str = "", owner: str = "") -> Tuple[Any, List[Dict[str, str]]]:
    """(doc with each linked variable given its definition, for the check and the plan; the links dashboards-service
    would refuse at the save). found is the library's answer by id for the new links (links_to_read); a link before
    already holds is filled from before, which the read filled in. doc itself is not changed."""
    had = {link: v for _i, v, link in _linked(before)}
    variables_ = list(_list(spec_of(doc).get("variables")))
    names = [_obj(v).get("name") for v in variables_]
    problems_: List[Dict[str, str]] = []
    for i, own, link in _linked(doc):
        def refuse(message: str, at: int = i) -> None:
            problems_.append({"path": f"spec.variables[{at}].libraryVariable.id", "message": message})

        kept = link in had
        if kept:
            source = had[link]
            missing = _obj(source.get("libraryVariable")).get("missing")
            source = None if missing else source
            version = _obj(_obj(source).get("libraryVariable")).get("version")
        else:
            envelope = found.get(link)
            if envelope is None:
                refuse(NO_LIBRARY_VARIABLE)
                continue
            source, version = _obj(envelope.get("variable")), envelope.get("version")
            of = envelope.get("cluster") or "*"
            if of not in ("*", cluster or "*"):
                refuse("this library variable is of another cluster: a dashboard links only library variables of its own "
                       "cluster or of every cluster")
                continue
            if envelope.get("visibility") != "shared" and (
                    visibility not in ("", "private") or (owner and envelope.get("owner_user_id") != owner)):
                refuse("this library variable is private: only a private dashboard of its owner links it")
                continue
        sent = _definition(own)
        if source is None:
            if sent:
                refuse(NO_LIBRARY_VARIABLE)
            continue
        asked = _obj(own.get("libraryVariable")).get("version")
        if (sent and asked in (None, 0, version) and not (own.get("kind") == source.get("kind") and _equal(sent, _definition(source)))) or (
                asked and asked == version and own.get("kind") != source.get("kind")):
            refuse("the variable differs from its library variable: send {name, kind, libraryVariable: {id}} with no "
                   "definition of its own, or remove libraryVariable to make the definition this dashboard's own")
            continue
        if not kept:
            expr = _read_names(_obj(source.get("query")).get("expr"))
            for name in expr:
                if name not in names[:i]:
                    refuse(f"it reads ${_words(name, 60)}: add a variable of that name above it first")
            for name in _read_names(source.get("allValue")):
                if name not in names and name not in expr:
                    refuse(f"it reads ${_words(name, 60)}: add a variable of that name")
        if not sent or asked not in (None, 0, version):  # the save drops an older version's definition: the link wins
            filled = {**_definition(source), **{k: own[k] for k in _OWN_MEMBERS if k in own}}
            filled["kind"] = source.get("kind")
            variables_[i] = filled
    if not isinstance(doc, dict) or not variables_:
        return doc, problems_
    return {**doc, "spec": {**spec_of(doc), "variables": variables_}}, problems_


# --- a variable a change removes ----------------------------------------------------------------------------------------

def variables_named(expr: str) -> List[str]:
    """The dashboard variables a query names, each once in the order it names them (not the built-in $__ ones)."""
    out: List[str] = []
    for m in _REF.finditer(expr):
        name = m.group("a") or m.group("b") or m.group("c")
        if not name.startswith("__") and name not in out:
            out.append(name)
    return out


def variable_names(doc: Any) -> set:
    return {v["name"] for v in map(_obj, _list(spec_of(doc).get("variables"))) if isinstance(v.get("name"), str) and v["name"]}


def removed_variables_in_kept(rows: Sequence[Panel], before: Any, after: Any) -> None:
    """For a change of a saved dashboard: each query of a panel the change keeps that names a variable the change
    removes becomes an error naming it, as the screens send such a query as written (Undeclared). Its whole text is read
    from the document, not the plan's shortened one."""
    removed = variable_names(before) - variable_names(after)
    if not removed:
        return
    docs = panels_of(after)
    for row in rows:
        whole = [(_words(q.get("refId"), 20), _words(str(q.get("expr") or ""), MAX_EXPR_CHARS), str(q.get("expr") or ""))
                 for q in map(_obj, _list(docs.get(row.id, {}).get("queries")))]
        for query in row.queries:
            if query.check != "kept":
                continue
            expr = next((text for ref, shown, text in whole if ref == query.ref and shown == query.expr), query.expr)
            named = ["$" + n for n in _read_names(expr) if n in removed]
            if named:
                query.check = "error"
                query.message = (f"{named[0]} is not a variable of this dashboard any more: this change removes it from spec.variables"
                                 if len(named) == 1 else
                                 f"{', '.join(named)} are not variables of this dashboard any more: this change removes them from spec.variables")
