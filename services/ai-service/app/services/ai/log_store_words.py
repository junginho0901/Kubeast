"""The words of the four log tools where the cluster's log store is VictoriaLogs (features.logSearch.backend).

The tools keep their names, argument names and permission keys: only the descriptions change, since logql and selector take
LogsQL there. The incoming description is the one in tools.py, with what cause discovery appended after it, which stays.
"""

from __future__ import annotations

from typing import Any, Dict, List

from app.services.ai.tools import K8S_READONLY_TOOLS

LOG_TOOL_NAMES = ("logsearch", "loki_query", "loki_labels", "loki_patterns")

VL_LOGSEARCH_SWAP = ("(Loki)", "(VictoriaLogs)")

VL_LOKI_QUERY = (
    "LogsQL on the cluster's log store (VictoriaLogs). logql takes LogsQL, not LogQL: LogQL examples elsewhere in your instructions do not apply to this store. "
    "Without a stats pipe it returns the newest lines (limit, default 100, max 200). "
    "Filters: a bare word matches a whole word (timeout), \"two words\" a phrase, ~\"re\" a regex anywhere in the line (~\"time ?out\"), i(word) any case, "
    "-word or NOT word leaves lines out, field:=value an exact value, field:~\"re\" a regex on a field, and a stream filter {<field>=~\"<start>.*\"} "
    "(=~ there matches the whole value). Parse with | unpack_json or | unpack_logfmt, then | filter <field>:=<value>. "
    "For errors or warnings add the level filter loki_labels gives, not a bare word (when that finds 0 and not every level form of the store is known, search the words too). "
    "A stats pipe returns one series per group at step, e.g. {<namespace field>=\"<ns>\"} <level filter> | stats by (<field>) count() errors for errors per group over time; "
    "add | first 5 by (errors desc) to keep the largest. "
    "Field names keep their dots: find names and values with loki_labels first instead of guessing, "
    "and a full pod name works for pods that no longer exist. "
    "Kubeast adds the cluster and namespace filter to the query and to its subqueries (effective_query shows it); options(...) is refused. Start with a short window. "
    "To show the user a stats query's trend, set chart=true with a short title and unit (same rules as prometheus_query's graph). "
    "For simple text search in known pods, logsearch is enough. "
    "{\"status\":\"unavailable\"} = no log store for this cluster; {\"status\":\"forbidden\"} = the cluster does not let the user read pod logs there; "
    "a cut result says truncated — do not answer from it. A grant limited to namespaces must name one of them. Only offered when the cluster has log search."
)

VL_LOKI_LABELS = (
    "Field names on the cluster's logs in VictoriaLogs, or the values of one field (label=…), within since (default 1h) — only of this cluster and of namespace when given; "
    "at most 200, and which ones are kept past that is not defined. "
    "Call it before writing LogsQL so the filters use names and values that exist (names keep their dots). "
    "Without label it also answers `level`: the field that holds the level of the newest lines, the values seen and the filters to add (or that no line has one). "
    "Only offered when the cluster has log search."
)

VL_LOKI_PATTERNS = (
    "Log shapes of the lines a LogsQL filter picks, from VictoriaLogs: each shape with numbers, IDs, addresses and times masked "
    "(<N>, <UUID>, <IP4>, <TIME>, <DATE>, <DATETIME>), how many lines had it, and when it was first and last seen — the kinds of errors at a glance, "
    "most frequent first (top 20; a shape is listed from its first line). "
    "selector is a LogsQL filter without | pipes, e.g. {<field>=\"<value>\"}, alone or followed by a filter; Kubeast adds the cluster and namespace filter. "
    "To read the lines of one shape, run loki_query with its fixed words. Only offered when the cluster has log search."
)

VL_PARAMS: Dict[str, Dict[str, str]] = {
    "loki_query": {"logql": "The LogsQL query (VictoriaLogs; not LogQL)"},
    "loki_labels": {"label": "List this field's values (empty = list the field names)"},
    "loki_patterns": {
        "selector": "LogsQL filter without | pipes, e.g. {<field>=~\"<start>.*\"}",
        "since": "Window, e.g. 1h, 3h (default 1h)",
    },
}

_WORDS = {"loki_query": VL_LOKI_QUERY, "loki_labels": VL_LOKI_LABELS, "loki_patterns": VL_LOKI_PATTERNS}


def _base_descriptions() -> Dict[str, str]:
    found: Dict[str, str] = {}
    for tool in K8S_READONLY_TOOLS:
        fn = (tool or {}).get("function") or {}
        if fn.get("name") in LOG_TOOL_NAMES:
            found[fn["name"]] = fn.get("description") or ""
    return found


# The descriptions tools.py gives, read once: an incoming description that does not start with its tool's is left as it came.
BASE_DESCRIPTIONS = _base_descriptions()


def vl_description(name: str, incoming: str) -> str:
    """The VictoriaLogs description for a log tool, keeping what follows the base text in incoming."""
    base = BASE_DESCRIPTIONS.get(name)
    if not base or not incoming.startswith(base):
        return incoming
    if name == "logsearch":
        old, new = VL_LOGSEARCH_SWAP
        return incoming.replace(old, new, 1)
    return _WORDS[name] + incoming[len(base):]


def vl_tool(tool: Dict[str, Any]) -> Dict[str, Any]:
    """A copy of one log tool with the VictoriaLogs descriptions; the original is not changed."""
    fn = (tool or {}).get("function") or {}
    name = fn.get("name")
    out = {**fn, "description": vl_description(name, fn.get("description") or "")}
    params = VL_PARAMS.get(name)
    if params and isinstance(fn.get("parameters"), dict):
        props = dict((fn["parameters"].get("properties") or {}))
        for key, text in params.items():
            if key in props:
                props[key] = {**props[key], "description": text}
        out["parameters"] = {**fn["parameters"], "properties": props}
    return {**tool, "function": out}


def vl_tools(tools: List[Dict]) -> List[Dict]:
    return [vl_tool(t) if ((t or {}).get("function") or {}).get("name") in LOG_TOOL_NAMES else t for t in tools]
