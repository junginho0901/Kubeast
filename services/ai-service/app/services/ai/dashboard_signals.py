"""What a dashboard draft looks at and what it leaves out, as pure functions of the document.

signals_of is the reading of the coverage map (frontend/src/modules/dashboards/coverage/classify.ts signalsOf), held to
it by coverage/signals.cases.json. It reads a query's text alone, so it is a guess: a query it cannot place counts for
no signal, and a signal no metric name reads as is said to have no such name, not that nothing measures it.
"""
from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

from app.services.ai import dashboard_plan as plans
from app.services.ai.screen_assist_scope import replaced, strings_of, sub_closed

# a matcher, or a name that is none's: it has no operator
_MATCHER = re.compile(r'([A-Za-z_][\w.]*)(?:\s*(=~|!~|!=|=)\s*(?:"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\'|`([^`]*)`))?', re.A)
_MATCHING_LIST = re.compile(r"\b(?:on|ignoring|group_left|group_right)\s*\([^)]*\)", re.I | re.A)
_BY_CLAUSE = re.compile(r"\b(?:by|without)\s*\(([^)]*)\)", re.I | re.A)
_RANGE = re.compile(r"\[[^\]]*\]")
_DURATION = re.compile(r"\b\d+(?:\.\d+)?[smhdwy]\b", re.A)
_IDENT = re.compile(r"[A-Za-z_:][A-Za-z0-9_:]*")

_ERROR_NAME = re.compile(r"(error|errors|failed|failure|failures|fail_|5xx|restarts?|oom|crashloop|exception|panic|reject|timeout|timed_out|unavailable)", re.I)
_ERROR_LABELS = ("code", "status", "status_code", "response_code", "grpc_code", "grpc_status", "http_status_code", "http_response_status_code", "result", "outcome", "level", "severity")
_ERROR_VALUE = re.compile(r"(5\d\d|5\.\.|5xx|5\.\*|error|err|fail(ed|ure)?|critical|fatal|unavailable|internal)", re.I | re.A)
_LATENCY_NAME = re.compile(r"(duration|latency|_bucket|response_time|request_time|rtt|_time_seconds|histogram_quantile)", re.I)
_REQUEST_NAME = re.compile(r"(requests?_total|request_count|requests_count|_requests$|http_requests|rq_total|rps|hits|invocations|calls_total|http_server_request|_rate$|requests_per)", re.I)
_NOT_REQUEST = re.compile(r"(resource_requests|resource_limits|requests_cpu|requests_memory|requests_bytes|request_size|request_bytes)", re.I)
_SATURATION_NAME = re.compile(r"(cpu|memory|working_set|throttl|resource_limits|resource_requests|disk|filesystem|fs_usage|network_(receive|transmit)|connections|queue|pool|saturation|utilization|hpa|horizontalpodautoscaler|fd_|file_descriptors|goroutines|threads)", re.I)
_DEPENDENCY_NAME = re.compile(r"(upstream|downstream|outbound|egress|service_graph|dependency|dependencies|_client_|^client_|_client$|grpc_client|db_client|redis|postgres|mysql|kafka|rabbitmq|mongo|elasticsearch|opensearch)", re.I)
_DEPENDENCY_LABELS = ("destination_workload", "destination_service_name", "destination_service", "upstream_cluster", "peer_service", "server_address", "db_system")
_FUNCTIONS = frozenset((
    "sum avg min max count rate irate increase delta idelta deriv topk bottomk quantile stddev stdvar group by without on "
    "ignoring and or unless bool offset histogram_quantile label_replace label_join clamp_max clamp_min abs ceil floor round "
    "sort sort_desc time vector scalar absent avg_over_time sum_over_time max_over_time min_over_time count_over_time "
    "quantile_over_time last_over_time predict_linear changes resets timestamp group_left group_right inf nan count_values").split())
TRACE_STORES = ("tempo", "jaeger", "victoriatraces")


def _matchers(expr: str) -> List[tuple]:
    return [(m.group(1), m.group(2), next((g for g in m.groups()[2:] if g is not None), ""))
            for m in _MATCHER.finditer(expr) if m.group(2)]


_CALL_AHEAD = re.compile(r"\s*\(")


def metric_names_of(expr: str) -> List[str]:
    """The metric names an expression reads (classify.ts metricNamesOf)."""
    labels = {m[0] for m in _matchers(expr)}
    bare = _MATCHER.sub(lambda m: " " if m.group(2) else m.group(), expr)
    bare = sub_closed(_MATCHING_LIST, " ", replaced(bare, strings_of(bare), " "), ")")
    bare = _DURATION.sub(" ", sub_closed(_RANGE, " ", bare, "]"))
    names: Dict[str, None] = {}
    for m in _IDENT.finditer(bare):
        word = m.group(0)
        if word.lower() in _FUNCTIONS or word in labels or _CALL_AHEAD.match(bare, m.end()):
            continue
        names[word] = None
    by_lists = {x.strip() for m in _BY_CLAUSE.finditer(bare[:bare.rfind(")") + 1]) for x in m.group(1).split(",")}
    return [n for n in names if n not in by_lists]


def signals_of(store: str, expr: str, kind: str = "") -> List[str]:
    """The signals one query speaks of (classify.ts signalsOf): requests, errors, latency, saturation, logs, dependencies."""
    out: Dict[str, None] = {}
    if kind == "logs" or store in plans.LOG_STORES:
        out["logs"] = None
    if kind == "nodeGraph":
        out["dependencies"] = None
    if store in TRACE_STORES:
        out["dependencies"] = None
        if re.search(r"status\s*=\s*error", expr, re.I) or any(
                re.search("status", label, re.I) and re.search("error", value, re.I) for label, _op, value in _matchers(expr)):
            out["errors"] = None
        if re.search(r"\bduration\b", expr, re.I | re.A):
            out["latency"] = None
    if store in ("", "prometheus"):
        ms = _matchers(expr)
        error_matcher = any(label in _ERROR_LABELS and op in ("=", "=~")
                            and any(_ERROR_VALUE.fullmatch(v.strip()) for v in value.split("|")) for label, op, value in ms)
        for name in metric_names_of(expr):
            if error_matcher or _ERROR_NAME.search(name):
                out["errors"] = None
            # the _count of a duration histogram counts requests: it times nothing
            if (_LATENCY_NAME.search(name) and not name.endswith("_count")) or re.search(r"histogram_quantile\s*\(", expr):
                out["latency"] = None
            if _REQUEST_NAME.search(name) and not _NOT_REQUEST.search(name) and not error_matcher:
                out["requests"] = None
            if _SATURATION_NAME.search(name) and not re.search("oom", name, re.I):
                out["saturation"] = None
            if _DEPENDENCY_NAME.search(name):
                out["dependencies"] = None
        if any(label in _DEPENDENCY_LABELS for label, _op, _value in ms):
            out["dependencies"] = None
        if error_matcher:
            out.pop("requests", None)
    return list(out)


# --- the checklist of a whole look ---------------------------------------------------------------------------------------

KINDS = ("service", "workload", "namespace", "node", "cluster", "other")
APP_SIGNALS = ("requests", "errors", "latency", "saturation", "logs", "traces")
NODE_SIGNALS = ("cpu", "memory", "disk", "network", "restarts", "not_ready")
# Which resource a node's or a cluster's metric name is about: the coverage map has one "saturation" for all of them.
_RESOURCE_NAME = {
    "cpu": re.compile(r"cpu", re.I),
    "memory": re.compile(r"memory|(^|_)mem_", re.I),
    "disk": re.compile(r"disk|filesystem|(^|_)fs_", re.I),
    "network": re.compile(r"network|(^|_)net_", re.I),
    "restarts": re.compile(r"restart", re.I),
    "not_ready": re.compile(r"kube_node_status_condition|unschedulable|^(?:(?!node).)*node.*ready", re.I),
}
# The reasons the code knows from the stores themselves; each outranks the model's words for the same signal.
STORE_REASONS = ("no_store", "forbidden", "unread")
MAX_LEFT_OUT = 6
_MAX_WORDS = 120


def _family(signal: str) -> str:
    return signal if signal in ("logs", "traces") else "metrics"


def _of_query(store: str, expr: str, kind: str) -> set:
    found = set(signals_of(store, expr, kind))
    if store in TRACE_STORES or kind == "traces":
        found.add("traces")
    if store in ("", "prometheus"):
        names = metric_names_of(expr)
        # a name picked by a matcher ({__name__=~"(container|node)_memory.+"}) is read too, as far as its words are written
        picked = [word for label, op, value in _matchers(expr) if label == "__name__" and op in ("=", "=~")
                  for word in _IDENT.findall(value)]
        for name in picked:
            found |= set(signals_of(store, name))
        found |= {signal for signal, pattern in _RESOURCE_NAME.items() if any(pattern.search(n) for n in names + picked)}
    return found


def panel_signals(panel: Any) -> set:
    """The signals the shown queries of one panel speak of."""
    panel = panel if isinstance(panel, dict) else {}
    kind = str(panel.get("kind") or "")
    found: set = set()
    queries = panel.get("queries") if isinstance(panel.get("queries"), list) else []
    for q in queries:
        if isinstance(q, dict) and not q.get("hide") and str(q.get("expr") or "").strip():
            found |= _of_query(str(q.get("store") or "prometheus"), str(q["expr"]), kind)
    return found


def about_of(value: Any) -> Dict[str, Any]:
    """The model's `about`: a kind the checklist knows ("other" for anything else) and whether the whole of it was asked."""
    value = value if isinstance(value, dict) else {}
    kind = value.get("kind")
    return {"kind": kind if kind in KINDS else "other", "whole": value.get("whole") is True}


def left_out_of(value: Any) -> List[Dict[str, str]]:
    """The model's `left_out`, bounded: what was asked and not put, and why, with the signal where it names one."""
    out: List[Dict[str, str]] = []
    for item in value if isinstance(value, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("what"), str) or not item["what"].strip():
            continue
        row = {"what": item["what"].strip()[:_MAX_WORDS]}
        if isinstance(item.get("why"), str) and item["why"].strip():
            row["why"] = item["why"].strip()[:_MAX_WORDS]
        if item.get("signal") in APP_SIGNALS + NODE_SIGNALS:
            row["signal"] = item["signal"]
        out.append(row)
        if len(out) == MAX_LEFT_OUT:
            break
    return out


def checklist(doc: Any, about: Any, *, stores: Mapping[str, str], names: Optional[Sequence[str]],
              truncated: bool = False, left_out: Any = None) -> Dict[str, Any]:
    """{"rows": [...], "asked": [...]}: for a whole look at something, one row per signal of its kind, and what the model
    says it left out. `stores` says of "metrics", "logs" and "traces" whether each is "ok", "no_store", "forbidden" or
    "unread" (absent: not looked at); `names` is every metric name of the cluster, None when the list was not read.

    A row is {signal, state, why?, addable?}. state: "present"; "unavailable" (why: no_store, forbidden, unread,
    names_unread, no_metric_name); "left_out" (there to be had, not on this board); "unknown" (why: not_checked,
    names_truncated, label_only). A row carries codes and no sentence."""
    about = about_of(about)
    signals = () if not about["whole"] or about["kind"] == "other" else (
        NODE_SIGNALS if about["kind"] in ("node", "cluster") else APP_SIGNALS)
    present: set = set()
    for panel in plans.panels_of(doc).values():
        present |= panel_signals(panel)
    named: set = set()
    if signals and names is not None:
        for name in names:
            named |= _of_query("prometheus", name, "")
    rows: List[Dict[str, Any]] = []
    for signal in signals:
        rows.append(_row(signal, present, named, stores, names is not None, truncated))
    by_signal = {r["signal"]: r for r in rows}
    asked = left_out_of(left_out)
    for item in asked:
        signal = item.get("signal")
        if not signal:
            continue
        known = stores.get(_family(signal))
        if signal in present:  # the board has the signal: no reason against it holds
            item.pop("why", None)
        elif known in STORE_REASONS:
            item["why_code"] = known
            item.pop("why", None)
        elif signal in by_signal and "why" in by_signal[signal]:
            item["why_code"] = by_signal[signal]["why"]
            item.pop("why", None)
    return {"rows": rows, "asked": asked}


def _row(signal: str, present: set, named: Iterable[str], stores: Mapping[str, str], listed: bool,
         truncated: bool) -> Dict[str, Any]:
    if signal in present:
        return {"signal": signal, "state": "present"}
    family = _family(signal)
    status = stores.get(family)
    if status in STORE_REASONS:
        return {"signal": signal, "state": "unavailable", "why": status}
    if family != "metrics":
        if status != "ok":
            return {"signal": signal, "state": "unknown", "why": "not_checked"}
        return {"signal": signal, "state": "left_out", "addable": True}
    if not listed:
        return {"signal": signal, "state": "unavailable", "why": "names_unread"}
    if signal in named:
        return {"signal": signal, "state": "left_out", "addable": True}
    if truncated:
        return {"signal": signal, "state": "unknown", "why": "names_truncated"}
    if signal == "errors" and "requests" in named:  # errors may be a label of the request counter: a name cannot tell
        return {"signal": signal, "state": "unknown", "why": "label_only"}
    return {"signal": signal, "state": "unavailable", "why": "no_metric_name"}
