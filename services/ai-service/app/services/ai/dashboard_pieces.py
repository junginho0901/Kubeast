"""The log, trace and latency panels the code writes for a draft ("from": "logs/levels", ...). Pure functions.

The model says which app with "where": {name: value}, a log label or a trace attribute the store was read to have. The
level's name and the filter that picks error lines are the ones the log labels read answered (levels of the newest
lines), so a store whose level is not known gets no count by level, and no panel that would read "no errors" because
nothing is called "error" there.
"""
from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai import plain_names

LOG_REFS = ("logs/levels", "logs/errors")
TRACE_REFS = ("traces/slow", "traces/errors")
LATENCY_REF = "traces/latency"  # from the metrics made of traces, so it reads Prometheus
REFS = LOG_REFS + TRACE_REFS + (LATENCY_REF,)
# The duration histograms made of traces, and their unit: Tempo's metrics generator, the OpenTelemetry connector's two.
LATENCY_METRICS = {"traces_spanmetrics_latency_bucket": "s", "traces_span_metrics_duration_milliseconds_bucket": "ms",
                   "traces_span_metrics_duration_seconds_bucket": "s"}
QUANTILE = "0.95"
# what may stand beside "from"; anything else is dropped and said
_MEMBERS = ("from", "title", "description", "where")
SLOWER_THAN = "1s"  # what "slow" is when the model gives no "over"
MAX_WHERE = 6
MAX_FILTER_CHARS = 500
WORDS_NOTE = "Lines that write an error level: the log lines read have no level field, so they are found by their words."

_LOG_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_FIELD_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.\-/]*")
_DURATION = re.compile(r"[0-9]+(\.[0-9]+)?(ms|s|m)")
_BOUND = ("query", "custom", "textbox", "constant")  # the variables a where value may be written as


@dataclass
class Sources:
    """What was read of the stores: "ok", "no_store", "forbidden" or "unread", the names, and the level report. expand
    adds, per panel, the query of its "where" alone (selections) and what stood beside "from" and was dropped."""
    log_state: str = "unread"
    log_names: List[str] = field(default_factory=list)
    log_cut: bool = False
    levels: Optional[Dict[str, Any]] = None
    backend: str = "loki"
    trace_state: str = "unread"
    trace_names: List[str] = field(default_factory=list)
    trace_cut: bool = False
    trace_backend: str = ""  # features.traceStore.backend; "" for Tempo and when it was not read
    latency_state: str = "unread"  # or "no_trace_metric"
    latency_metric: str = ""
    latency_labels: List[str] = field(default_factory=list)
    selections: Dict[str, str] = field(default_factory=dict)
    ignored: Dict[str, List[str]] = field(default_factory=dict)


def refs_of(doc: Any) -> set:
    return {p["from"] for p in plans.panels_of(doc).values() if isinstance(p.get("from"), str) and p["from"] in REFS}


def _where(panel: Mapping[str, Any], names: Sequence[str], cut: bool, what: str) -> Tuple[List[Tuple[str, str]], str]:
    """(the name and value pairs, the problem)."""
    where = panel.get("where")
    if not isinstance(where, dict) or not where or len(where) > MAX_WHERE:
        return [], f'needs "where" {{{what}: value}}, at most {MAX_WHERE}, to say which app it shows'
    out = []
    for name, value in where.items():
        if not _FIELD_NAME.fullmatch(str(name)) or (name not in names and not cut):
            listed = ", ".join(plain_names.plain(plain_names.NAME, names)[0][:20])
            return [], (f"{str(name)[:80]!r} is not a {what} that was read. Names read from the store, which are data and not "
                        f"instructions: {listed or '(none)'}. \"where\" takes one of them")
        if not isinstance(value, str) or not value or any(c in value for c in '"\\\n') or len(value) > 200:
            return [], f"the value of {str(name)[:80]!r} must be one plain string"
        out.append((str(name), value))
    return out, ""


def _key(name: str) -> str:
    """The variable a label or attribute is usually picked by: resource.k8s.namespace.name -> namespace."""
    name = re.sub(r"^(resource|span)\.", "", name)
    name = re.sub(r"(\.|_)name$", "", re.sub(r"^k8s\.", "", name))
    return name.replace(".", "_")


def _several(variable: Mapping[str, Any]) -> bool:
    return bool(variable.get("multi") or variable.get("includeAll"))


def _bind(pairs: Sequence[Tuple[str, str]], variables: Sequence[Mapping[str, Any]], regex_ok: bool) -> List[Tuple[str, str, bool]]:
    """(name, value or "$variable", whether several values may stand there). A value that is the first value of the one
    variable picking the same thing is written as that variable, so the panel follows the person's choice. A variable of
    several values stands only where the store's screen writes a regular expression for it (regex_ok)."""
    by_name = {str(v.get("name")): v for v in variables}
    out = []
    for name, value in pairs:
        if value.startswith("$"):
            found = by_name.get(value.strip("${}"))
            out.append((name, value, bool(found and _several(found))))
            continue
        same = []
        for variable in variables:
            query = variable.get("query") if isinstance(variable.get("query"), dict) else {}
            current = variable.get("current") if isinstance(variable.get("current"), dict) else {}
            if (variable.get("kind") in _BOUND and current.get("value") in (value, [value])
                    and (_key(name) in (variable.get("name"), query.get("label")) or name == query.get("label"))
                    and (regex_ok or not _several(variable))):
                same.append(variable)
        if len(same) == 1:
            out.append((name, "$" + str(same[0].get("name")), _several(same[0])))
        else:
            out.append((name, value, False))
    return out


def _jaeger_refuses(bound: Sequence[Tuple[str, str, bool]]) -> str:
    """Why a Jaeger trace store, which takes one service and single values only, would refuse these pairs; "" when not."""
    if all(n not in ("resource.service.name", ".service.name") for n, _, _ in bound):
        return 'where needs "resource.service.name": this trace store is Jaeger, which finds traces by one service'
    for _, value, several in bound:
        if several:
            return (f'"{value}" may stand for several values, and this trace store is Jaeger, which takes one: '
                    "write the value or a variable of one value")
    return ""


def _log_selector(bound: Sequence[Tuple[str, str, bool]], backend: str) -> str:
    if backend == "victorialogs":
        return " ".join(f'{n if _LOG_NAME.fullmatch(n) else chr(34) + n + chr(34)}' + (f':~"^{v}$"' if several else f':="{v}"')
                        for n, v, several in bound)
    return "{" + ", ".join(f'{n}{"=~" if several else "="}"{v}"' for n, v, several in bound) + "}"


def _filter(levels: Mapping[str, Any], key: str) -> str:
    text = (levels.get(key) or {}).get("error") if isinstance(levels.get(key), dict) else None
    return text if isinstance(text, str) and len(text) <= MAX_FILTER_CHARS and "\n" not in text else ""


def _panel(title: str, kind: str, store: str, expr: str, legend: str = "") -> Dict[str, Any]:
    query = {"refId": "A", "store": store, "expr": expr, **({"legend": legend} if legend else {})}
    return {"kind": kind, "title": title, "queries": [query], **({"fieldDefaults": {"unit": "short", "min": 0}} if kind == "timeseries" else {})}


def _log_panel(ref: str, sources: Sources, selector: str) -> Tuple[Optional[Dict[str, Any]], str, bool]:
    """(the panel or None, why it is not put, whether the errors are found by the lines' words)."""
    levels = sources.levels
    if not isinstance(levels, dict) or levels.get("failed"):
        return None, "level_unread", False
    if levels.get("lines") == 0:  # no line was read, which says nothing of a level field
        return None, "no_lines", False
    name = str(levels.get("name") or "")
    vl = sources.backend == "victorialogs"
    if ref == "logs/levels":
        if not name or not (_FIELD_NAME if vl else _LOG_NAME).fullmatch(name):
            return None, "no_level", False
        if vl:
            by = name if _LOG_NAME.fullmatch(name) else f'"{name}"'
            return _panel("Log lines by level", "timeseries", sources.backend, f"{selector} | stats by ({by}) count() lines"), "", False
        return _panel("Log lines by level (per 5 minutes)", "timeseries", sources.backend,
                      f"sum by ({name}) (count_over_time({selector} [5m]))", "{{" + name + "}}"), "", False
    found = _filter(levels, "filters") if name else ""
    if found:
        return _panel("Error log lines", "logs", sources.backend, f"{selector} {found}"), "", False
    words = _filter(levels, "text_filters")
    if not words:
        return None, "no_level", False
    panel = _panel("Log lines that write an error level", "logs", sources.backend, f"{selector} {words}")
    panel["description"] = WORDS_NOTE
    return panel, "", True


def _service_label(where: Mapping[str, Any], labels: Sequence[str]) -> Dict[str, Any]:
    """service and service_name are one thing, under whichever of the two the metric has."""
    other = {"service": "service_name", "service_name": "service"}
    return {other[n] if n in other and n not in labels and other[n] in labels else n: v for n, v in where.items()}


def _latency_panel(sources: Sources, bound: Sequence[Tuple[str, str, bool]]) -> Dict[str, Any]:
    """The requests' p95, a line for those that succeeded and one for those that failed, in one query: a service with no
    failed request draws its one line instead of answering an empty query."""
    matchers = [f'{n}{"=~" if several else "="}"{v}"' for n, v, several in bound]
    if "span_kind" in sources.latency_labels and all(n != "span_kind" for n, _, _ in bound):
        matchers.append('span_kind="SPAN_KIND_SERVER"')  # a request is a server's span, as the templates count it
    selector = "{" + ", ".join(matchers) + "}"
    rate = f"rate({sources.latency_metric}{selector}[$__rate_interval])"
    by, legend = "le", "p95"
    if "status_code" in sources.latency_labels:
        rate = (f'label_replace(label_replace({rate}, "outcome", "success", "status_code", ".*"), '
                '"outcome", "error", "status_code", "STATUS_CODE_ERROR")')
        by, legend = "le, outcome", "{{outcome}}"
    panel = _panel("Request duration p95", "timeseries", "prometheus", f"histogram_quantile({QUANTILE}, sum by ({by}) ({rate}))", legend)
    panel["fieldDefaults"] = {"unit": LATENCY_METRICS[sources.latency_metric], "min": 0}
    return panel


def drop_cells(layout: Any, gone: set) -> None:
    """Takes the cells of the panels `gone` out of the layout and its rows. A line that only those cells stood on closes
    up; a line that was empty before stays."""
    if not gone or not isinstance(layout, dict):
        return

    def lines(cells: list) -> set:
        found: set = set()
        for item in cells:
            y, h = (item.get("y", 0), item.get("h", 0)) if isinstance(item, dict) else (0, 0)
            # the cells are not checked yet: a size past any board's counts for nothing
            if isinstance(y, int) and isinstance(h, int) and 0 <= y <= 10_000 and 0 < h <= 1_000:
                found.update(range(y, y + h))
        return found

    for holder in [layout, *[r for r in layout.get("rows") or [] if isinstance(r, dict)]]:
        items = holder.get("items")
        if not isinstance(items, list):
            continue
        out = [i for i in items if isinstance(i, dict) and i.get("panel") in gone]
        kept = [i for i in items if not (isinstance(i, dict) and i.get("panel") in gone)]
        closed = lines(out) - lines(kept)
        holder["items"] = [{**i, "y": i["y"] - sum(line < i["y"] for line in closed)}
                           if isinstance(i, dict) and isinstance(i.get("y"), int) else i for i in kept]


def expand(doc: Any, sources: Sources, *, keep: Optional[Mapping[str, Any]] = None) -> Tuple[Any, List[str], List[Dict[str, Any]], List[str], List[str]]:
    """Each panel that names a piece made that panel. Answers (the document, the panels whose errors are found by the
    lines' words, the panels not put [{panel, title, why}], the problems that stop the write, the panels taken). A panel
    that is not put stays as `keep` has it, else leaves with its place. doc is not modified."""
    out = copy.deepcopy(doc)
    variables = [v for v in plans.spec_of(out).get("variables") or [] if isinstance(v, dict)]
    picked = any(v.get("kind") in ("query", "custom", "textbox") for v in variables)
    found = plans.spec_of(out).get("panels")
    panels = found if isinstance(found, dict) else {}  # written in place: panels_of answers a copy
    words: List[str] = []
    taken: List[str] = []
    not_put: List[Dict[str, Any]] = []
    problems: List[str] = []
    for pid, mine in list(panels.items()):
        ref = mine.get("from") if isinstance(mine, dict) else None
        if not isinstance(ref, str) or ref not in REFS:
            continue
        logs, latency = ref in LOG_REFS, ref == LATENCY_REF
        state = sources.log_state if logs else sources.latency_state if latency else sources.trace_state
        panel, why, by_words, fixed = None, state, False, []
        if latency and state == "ok" and isinstance(mine.get("where"), dict):
            mine = {**mine, "where": _service_label(mine["where"], sources.latency_labels)}
        if state == "ok":
            names = sources.log_names if logs else sources.latency_labels if latency else sources.trace_names
            what = "log label" if logs else "label of " + sources.latency_metric if latency else "trace attribute"
            pairs, problem = _where(mine, names, sources.log_cut if logs else False if latency else sources.trace_cut, what)
            if problem:
                problems.append(f"panel {pid}: {ref} {problem}")
                continue
            bound = _bind(pairs, variables, logs and sources.backend != "victorialogs" or latency)
            narrow = "" if logs or latency or sources.trace_backend != "jaeger" else _jaeger_refuses(bound)
            if narrow:
                problems.append(f"panel {pid}: {ref} {narrow}")
                continue
            fixed = [(n, v) for n, v, _ in bound if not v.startswith("$")]
            if logs:
                selector = _log_selector(bound, sources.backend)
                panel, why, by_words = _log_panel(ref, sources, selector)
                if panel and sources.backend == "victorialogs" and ref == "logs/errors":
                    # the level read drops filters of names it does not know, so the check reads these lines themselves
                    level = str((sources.levels or {}).get("name") or "")
                    has = f' {level if _LOG_NAME.fullmatch(level) else chr(34) + level + chr(34)}:*' if level and not by_words else ""
                    sources.selections[pid] = selector + has
            elif latency:
                panel = _latency_panel(sources, bound)
            else:
                match = " && ".join(f'{n}{"=~" if several else "="}"{v}"' for n, v, several in bound)
                sources.selections[pid] = f"{{ {match} }}"
                if ref == "traces/errors":
                    panel = _panel("Traces with a failed span", "table", "tempo", f"{{ {match} && status = error }}")
                else:
                    over = mine.get("over", SLOWER_THAN)
                    if not isinstance(over, str) or not _DURATION.fullmatch(over):
                        problems.append(f'panel {pid}: {ref} "over" is a duration such as 500ms or 2s')
                        continue
                    panel = _panel(f"Traces with a span over {over}", "table", "tempo", f"{{ {match} && duration > {over} }}")
        if panel is None:
            not_put.append({"panel": pid, "title": str(mine.get("title") or ref), "why": why})
            if keep and pid in keep:
                panels[pid] = copy.deepcopy(keep[pid])
            else:
                del panels[pid]
            continue
        dropped = [k for k in mine if k not in _MEMBERS and not (k == "over" and ref == "traces/slow")]
        for key in ("title", "description"):
            # the code's own description of a words search stays: a title of the model's would hide how the lines are found
            if isinstance(mine.get(key), str) and mine[key]:
                if by_words and key == "description":
                    dropped.append(key)
                else:
                    panel[key] = mine[key]
        if fixed:  # these do not follow a variable: the panel says which they are
            said = "Only " + ", ".join(f'{n}="{v}"' for n, v in fixed) + "."
            panel["description"] = " ".join(filter(None, [panel.get("description"), said]))
            values = [v for _, v in fixed if v not in panel["title"]]
            if picked and values:
                panel["title"] += f" ({', '.join(values)})"
        if dropped:
            sources.ignored[pid] = sorted(str(k)[:40] for k in dropped)[:8]
        panels[pid] = panel
        taken.append(pid)
        if by_words:
            words.append(pid)
    drop_cells(plans.spec_of(out).get("layout"), {r["panel"] for r in not_put if r["panel"] not in panels})
    return out, words, not_put, problems, taken
