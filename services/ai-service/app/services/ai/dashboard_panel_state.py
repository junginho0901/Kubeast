"""dashboards_panel_state and dashboards_analysis: two reads of the dashboards module that the chat and MCP offer, each
worked out by code with no model call.

Both read the dashboard through the gateway as the person the call is for (so the module's checks apply), write the
panels' Prometheus queries as the screens and the builder's check write them (dashboard_plan.panels), and read through
the query pool as the same person, which holds its namespaces to the person's grant and its reads a minute to the
person's limit (a 429 is told as `limited`, not retried). Reads only; nothing is saved. A panel of logs or traces is
told as not read here (the logs and traces tools read those, through tool-server's masking). The cluster is the
caller's: a dashboard of another cluster is refused, whatever the model wrote.

Reads for a call are bounded: MAX_READS in all for the state, the analysis's own (screen_analysis.MAX_READS).
"""
from __future__ import annotations

import asyncio
import json
import math
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.services.ai import dashboard_panel_query as pq
from app.services.ai import dashboard_plan as plans
from app.services.ai import dashboard_time
from app.services.ai import module_ai_tools
from app.services.ai.masked_cut import numbered
from app.services.ai import screen_analysis as an
from app.services.ai import screen_assist as sa

STATE_TOOL = "dashboards_panel_state"
ANALYSIS_TOOL = an.TOOL_NAME
# The calls that read through the query pool for a person; MCP holds each person to a count of them a minute (mcp_limits).
FAN_OUT_TOOLS = frozenset({pq.TOOL, STATE_TOOL, ANALYSIS_TOOL})

MAX_PANELS = 12
# Prometheus range reads in one call of the state tool, one a query.
MAX_READS = 6
MAX_BREACHED = 3
# The kinds whose values the panel's thresholds colour (a stat, a gauge, a bar gauge, a line).
THRESHOLD_KINDS = ("stat", "gauge", "bargauge", "timeseries", "trend")

# The words of a threshold step's colour, as the screen's stat panel says them (ok, warning, critical, info).
_STATE_OF_COLOR = {"state-ok": "ok", "green": "ok", "state-warn": "warning", "orange": "warning", "yellow": "warning",
                   "state-crit": "critical", "red": "critical", "state-info": "info", "blue": "info"}
_SEVERITY = {"ok": 1, "info": 2, "warning": 3, "critical": 4}
# What a panel with no drawn query tells, the worse first when its queries differ.
_WORSE_FIRST = ("refused", "limited", "failed", "no_prometheus", "out_of_scope", "partial", "no_data", "error", "not_read")


def _failure(status: str, message: str) -> Dict[str, Any]:
    return {"status": status, "message": message}


async def _dashboard(client, path: str, cluster: str, readable: Optional[Callable[[str], bool]] = None) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """(the dashboard's document, None) or (None, the answer to give): the module's refusal, or a dashboard of another cluster."""
    try:
        response = await client.request("GET", path)
    except Exception as e:  # the gateway did not answer
        return None, _failure("unavailable", f"could not read the dashboard ({type(e).__name__})")
    if not 200 <= response.status_code < 300:
        data = None
        try:
            data = response.json()
        except ValueError:
            pass
        return None, module_ai_tools._failure(response.status_code, response.text, data)
    try:
        doc = module_ai_tools.document_of(response.json())
    except ValueError:
        doc = None
    if doc is None:
        return None, _failure("unavailable", "the dashboards module answered no dashboard")
    scope = plans._obj(plans._obj(doc.get("metadata")).get("scope"))
    if module_ai_tools.refused(scope, readable):
        return None, _failure("not_found", module_ai_tools.NOT_FOUND)
    named = scope.get("cluster")
    if isinstance(named, str) and named not in ("", "*") and named != cluster:
        return None, _failure("forbidden", f"this dashboard is of cluster {named}, not the cluster this chat runs on ({cluster}): its queries are not run")
    module_ai_tools.hide_panels(doc, readable)
    return doc, None


def _finish(value: Dict[str, Any], numbers: Any, statuses: Optional[List[int]]) -> tuple:
    from app.services import redact

    if statuses is not None:
        statuses.append(pq._CODES.get(value.get("status"), 200))
    masked, stats = redact.redact_object(value, redact.from_env(), numbers=numbers)
    text = json.dumps(masked, ensure_ascii=False, separators=(",", ":"))
    if len(text) > module_ai_tools.MAX_ANSWER_CHARS:
        text = text[:module_ai_tools.MAX_ANSWER_CHARS] + f"\n... (cut: the answer was {len(text)} characters)"
    return text, stats.as_dict()


def _client(authorization: Optional[str]):
    from app.services.http_shared import ScopedClient

    headers = {"Authorization": authorization.strip()} if authorization and authorization.strip() else {}
    return ScopedClient(module_ai_tools.GATEWAY_URL, timeout=module_ai_tools.TIMEOUT_SECONDS, headers=headers)


# --- thresholds ---------------------------------------------------------------------------------------------------------

def threshold_state(value: float, field: Any) -> Optional[str]:
    """The state word (ok, info, warning, critical) of the step a value falls in, as the screen's thresholdToken finds it
    (percentage steps read against the field's min and max, 0 and 100 when it has none); None when the panel has no
    steps or the step's colour names no state."""
    thresholds = plans._obj(plans._obj(field).get("thresholds"))
    steps = [plans._obj(s) for s in plans._list(thresholds.get("steps"))]
    if not steps or not math.isfinite(value):
        return None
    v = value
    if thresholds.get("mode") == "percentage":
        low, high = pq._number(plans._obj(field).get("min")), pq._number(plans._obj(field).get("max"))
        low, high = (0.0 if low is None else low), (100.0 if high is None else high)
        v = 0.0 if high == low else (value - low) / (high - low) * 100
    color = steps[0].get("color")
    for step in steps[1:]:
        at = pq._number(step.get("value"))
        if at is not None and v >= at:
            color = step.get("color")
    return _STATE_OF_COLOR.get(color) if isinstance(color, str) else None


# --- the state of a panel -----------------------------------------------------------------------------------------------

def _instant_series(item: Any) -> Any:
    """A series of an instant answer ({metric, value}) with its one value as a point, as series_summary reads it."""
    if isinstance(item, dict) and not item.get("points") and item.get("value") is not None:
        return {**item, "points": [{"v": item["value"]}]}
    return item


async def _read(client, sent: str, cluster: str, span: int, now: float, source: str = "", instant: bool = False,
                dates: str = "") -> Dict[str, Any]:
    """One query's read through the pool: {state, series[, more, note]} with state shown, no_data, partial (empty, and the
    store warned that it answered with part of the data), out_of_scope, no_prometheus,
    limited, refused or failed. Every series the pool answered is kept; `more` counts the ones the pool cut. An instant
    query is read once at the end of the range, as the screen reads it, so a series gone before then is not counted."""
    end = int(now)
    step = max(15, -(-span // pq.RANGE_POINTS))
    path, params = pq.RANGE_PATH, {"start": end - span, "end": end, "step": step}
    if instant:
        path, params = pq.INSTANT_PATH, {"time": end}
    try:
        response = await client.request("GET", path, params={"query": sent, **params, "cluster": cluster, **plans.source_params(source)})
    except Exception as e:  # the pool did not answer
        return {"state": "failed", "reason": f"the query pool did not answer ({type(e).__name__})"}
    code = response.status_code
    if code == 429:
        return {"state": "limited", "reason": "the query reads of this minute are used up (429); ask again later"}
    if code == 403:
        return {"state": "refused", "reason": "the person may not read this (403)"}
    if not 200 <= code < 300:
        return {"state": "failed", "reason": f"the query pool answered {code}"}
    try:
        data = response.json()
    except ValueError:
        data = None
    data = data if isinstance(data, dict) else {}
    if data.get("available") is False:
        return {"state": "no_prometheus", "reason": "this cluster has no Prometheus that Kubeast reads"}
    results = data.get("results") if isinstance(data.get("results"), list) else []
    series = [pq.series_summary(_instant_series(r) if instant else r, dates) for r in results]
    more = data.get("more") if isinstance(data.get("more"), int) else 0
    if not any(s["points"] for s in series):
        if data.get("outOfScope"):
            return {"state": "out_of_scope", "reason": "its series carry no namespace label, so they are outside the namespaces this person may read", "series": []}
        said = pq.store_said(data)
        return {"state": "partial" if "store_warnings_note" in said else "no_data", "series": [], **said}
    return {"state": "shown", "series": series, **({"more": more} if more else {}), **pq.store_said(data)}


def _worst(states: List[str]) -> str:
    for word in _WORSE_FIRST:
        if word in states:
            return word
    return states[0] if states else "no_data"


# The calcs of a stat, gauge or bar gauge that series_summary has a number for (a last value that is no null stands for both last calcs).
_CALC_KEY = {"last": "last", "lastNotNull": "last", "mean": "mean", "max": "max", "min": "min"}
# How a line panel is set to draw its thresholds (thresholdsStyle.mode): any but off or absent.
_DRAWN_STYLES = ("line", "dashed", "area", "line+area", "dashed+area")


def _not_judged(panel: Dict[str, Any], kind: str) -> Optional[str]:
    """Why the thresholds of a panel are not judged: only a panel whose screen shows its thresholds is judged as the screen
    shows them (a Grafana import carries its default step, red at 80, whether or not the graph draws it), None when it is."""
    field = plans._obj(panel.get("fieldDefaults"))
    if kind in ("timeseries", "trend"):
        custom = plans._obj(plans._obj(panel.get("ext")).get("fieldConfig.defaults.custom"))
        if plans._obj(custom.get("thresholdsStyle")).get("mode") not in _DRAWN_STYLES:
            return "the panel does not draw its thresholds (thresholdsStyle is off)"
    else:
        color = plans._obj(field.get("color")).get("mode")
        if color not in (None, "thresholds"):
            return "the panel's colour is not by thresholds"
        calcs = plans._list(plans._obj(plans._obj(panel.get("options")).get("reduceOptions")).get("calcs"))
        calc = calcs[0] if calcs and isinstance(calcs[0], str) else "lastNotNull"
        if calc not in _CALC_KEY:
            return f"the panel reduces its values by {calc}, which is not worked out here"
    if plans._list(field.get("mappings")):
        return "the panel has value mappings, whose colours come before the thresholds"
    for override in plans._list(panel.get("overrides")):
        if any("thresholds" in str(k) for k in plans._obj(plans._obj(override).get("set"))):
            return "an override of the panel sets thresholds for some series"
    return None


def _threshold_view(panel: Dict[str, Any], kind: str, series: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """The thresholds' states of a panel's series: counts for every state and, for the ones at warning or critical, the
    labels and the value (at most MAX_BREACHED); {"not_judged": why} when the screen would not show them this way; None when
    the panel has no steps."""
    field = plans._obj(panel.get("fieldDefaults"))
    if kind not in THRESHOLD_KINDS or not plans._list(plans._obj(field.get("thresholds")).get("steps")):
        return None
    why = _not_judged(panel, kind)
    if why:
        return {"not_judged": why}
    key = "last"
    if kind not in ("timeseries", "trend"):
        calcs = plans._list(plans._obj(plans._obj(panel.get("options")).get("reduceOptions")).get("calcs"))
        key = _CALC_KEY.get(calcs[0] if calcs and isinstance(calcs[0], str) else "lastNotNull", "last")
    counts: Dict[str, int] = {}
    over: List[Dict[str, Any]] = []
    for s in series:
        value = s.get(key)
        state = threshold_state(value, field) if isinstance(value, (int, float)) else None
        if state is None:
            continue
        counts[state] = counts.get(state, 0) + 1
        if _SEVERITY[state] >= _SEVERITY["warning"]:
            over.append({"labels": s["labels"], "value": value, "state": state,
                         **({"value_date": s[f"{key}_date"]} if f"{key}_date" in s else {})})
    over.sort(key=lambda r: -_SEVERITY[r["state"]])
    out: Dict[str, Any] = {"states": counts, "of": f"the {key} value of each series over the window", "judged": sum(counts.values())}
    worst = max(counts, key=lambda w: _SEVERITY[w]) if counts else None
    if worst:
        out["worst"] = worst
    if over:
        out["over"] = over[:MAX_BREACHED]
        out["shown"] = len(out["over"])
        if len(over) > MAX_BREACHED:
            out["over_more"] = len(over) - MAX_BREACHED
    return out


def _wanted(doc: Any, asked: Any) -> Tuple[List[str], Optional[str]]:
    """The panel ids to tell: the asked ones (at most MAX_PANELS, each one of the dashboard's) or the first MAX_PANELS in the
    document's order; the problem when an asked one is not there."""
    every = list(plans.panels_of(doc))
    if asked in (None, []):
        return every[:MAX_PANELS], None
    if not isinstance(asked, list) or len(asked) > MAX_PANELS or not all(isinstance(p, str) for p in asked):
        return [], f"panels is a list of at most {MAX_PANELS} panel ids"
    missing = [p for p in asked if p not in every]
    if missing:
        return [], "the dashboard has no panel " + ", ".join(missing[:5]) + "; its panels are: " + ", ".join(sorted(every)[:60])
    return list(dict.fromkeys(asked)), None


def _not_drawn_reason(row: plans.Panel, panel: Dict[str, Any]) -> Optional[Tuple[str, str]]:
    """(state, why) of a panel with nothing to read, or None when it has Prometheus queries to read."""
    if unread := plans.library_unread(panel):
        return "not_read", unread
    if row.kind == "text":
        return "text", "a text panel: it shows what its author wrote"
    if row.kind in plans.NO_QUERY_KINDS:
        return "not_read", f"a {row.kind} panel reads the console as the viewer, with no query of its own"
    if row.problem:
        return "not_drawn", row.problem
    return None


SAVED_VALUES = "the values saved with the dashboard, which may differ from what is picked on the screen"


GIVEN_VALUES = "the values given in vars, and for the other variables " + SAVED_VALUES


def _saved_variables(values: Dict[str, Optional[plans.Value]], given: Any = None) -> Dict[str, Any]:
    """What the answer says of the variables its queries were written with, at most pq.MAX_VARS of them, the ones given
    in the call first."""
    if not values:
        return {}
    named = sorted(values, key=lambda name: name not in (given or {}))[:pq.MAX_VARS]
    used = {plans._words(name, 60): (plans._words(values[name].shown, 200) + ("" if values[name].saved else " (a default: none is saved)"))
            if values[name] else "(none)" for name in named}
    return {"variables": used, "variables_are": GIVEN_VALUES if given else SAVED_VALUES,
            **({"variables_cut": len(values) - pq.MAX_VARS} if len(values) > pq.MAX_VARS else {})}


@numbered
async def run_state(tool: module_ai_tools.ModuleTool, args: Any, *, authorization: Optional[str], cluster: str, now: float,
                    numbers: Any = None, statuses: Optional[List[int]] = None,
                    readable: Optional[Callable[[str], bool]] = None) -> tuple:
    """(the masked answer for the model, what was masked) of a call of dashboards_panel_state."""
    args = args if isinstance(args, dict) else {}
    try:
        path, _query, _body = module_ai_tools.request_of(tool, args, cluster)
    except module_ai_tools.ToolInputError as e:
        if statuses is not None:
            statuses.append(400)
        return json.dumps({"error": str(e)}, ensure_ascii=False), None
    client = _client(authorization)
    doc, refused = await _dashboard(client, path, cluster, readable)
    if refused is not None:
        return _finish(refused, numbers, statuses)
    ids, problem = _wanted(doc, args.get("panels"))
    if problem:
        return _finish(_failure("invalid", problem), numbers, statuses)
    values, problem = pq._values(doc, args.get("vars"))
    if problem:
        return _finish(_failure("invalid", problem), numbers, statuses)
    rng, said = pq.window(args, doc, now)
    whole = pq.so_far(rng, now)
    end, span = pq.read_window(whole)
    said_whole = pq.panel_note(doc, {}, whole, said)  # what holds for the dashboard is said once, not on each panel
    panels = plans.panels_of(doc)

    def times(panel: Dict[str, Any]) -> Tuple[int, int]:
        return pq.read_window(pq.so_far(dashboard_time.panel_range(panel, rng), now))

    every = await pq.scrape_of(authorization, cluster, doc)
    rows = {r.id: r for r in plans.panels(doc, values, span, check=set(ids), times=times, scrape=every)}
    # which queries are read: the Prometheus ones of the panels asked, in order, at most MAX_READS in all
    jobs: List[Tuple[str, plans.Query]] = []
    for pid in ids:
        row = rows.get(pid)
        if row is None or _not_drawn_reason(row, panels[pid]):
            continue
        jobs += [(pid, q) for q in row.queries if q.check == "pending" and q.store == "prometheus"]
    chosen = jobs[:MAX_READS]
    answers = await asyncio.gather(*(_read(client, q.sent, cluster, q.span, q.end, q.source, q.instant,
                                           pq.date_zone(pq.query_unit(panels[pid], q.ref), whole.zone)) for pid, q in chosen))
    read = {(pid, q.ref): a for (pid, q), a in zip(chosen, answers)}
    out_panels: List[Dict[str, Any]] = []
    unread: List[str] = []
    for pid in ids:
        row = rows.get(pid)
        if row is None:
            continue
        item: Dict[str, Any] = {"id": pid, "title": row.title, "kind": row.kind}
        own = pq.so_far(dashboard_time.panel_range(panels[pid], rng), now)
        if own != whole:
            item["range"] = pq.said_range(own)
        note = pq.panel_note(doc, panels[pid], own, said)
        if note not in (said, said_whole):
            item["range_note"] = note
        told = _not_drawn_reason(row, panels[pid])
        if told:
            item["state"], item["reason"] = told
            out_panels.append(item)
            continue
        states: List[str] = []
        series: List[Dict[str, Any]] = []
        more = 0  # series the pool cut: they are not judged
        queries: List[Dict[str, Any]] = []
        for q in row.queries:
            entry: Dict[str, Any] = {"refId": q.ref, "store": q.store}
            answer = read.get((pid, q.ref))
            if q.source:
                entry["source"] = plans._words(q.source, 60)
                entry["source_note"] = f"it is {plans.other_store(q.source, plans.store_kind(q.store))}"
            if q.check != "pending":
                entry["state"], entry["reason"] = "error" if q.check == "error" else "not_read", q.message or q.check
            elif q.store != "prometheus":
                entry["state"] = "not_read"
                entry["reason"] = f"a {q.store} query" + \
                    ("" if q.source else f": read it with the {plans.store_kind(q.store)}s tools")
            elif answer is None:
                entry["state"], entry["reason"] = "not_read", f"over the {MAX_READS} reads of one call: ask for fewer panels"
            else:
                entry["state"] = answer["state"]
                if "reason" in answer:
                    entry["reason"] = answer["reason"]
                entry.update({k: v for k, v in answer.items() if k.startswith("store_")})
                if answer["state"] == "shown":
                    entry["series"] = len(answer["series"])
                    series += answer["series"]
                    if answer.get("more"):
                        entry["series_more"] = answer["more"]
                        more += answer["more"]
            states.append(entry["state"])
            queries.append(entry)
        item["state"] = "shown" if "shown" in states else _worst(states) if states else "not_read"
        if item["state"] == "not_read" and queries and all(e.get("reason", "").startswith("over the") for e in queries if e["state"] == "not_read"):
            unread.append(pid)
        queries += [{"refId": ref, "store": "expression", "state": "not_read", "reason": plans.FORMULA_NOT_READ} for ref in row.formulas]
        view = _threshold_view(panels[pid], row.kind, series) if "shown" in states or row.formulas else None
        if view is not None and row.formulas:
            # the screen's thresholds may be of the formula's values: judging its inputs would say another panel's state
            view = {"not_judged": "the panel shows a formula of other queries, whose values are not worked out here"}
        if view is not None:
            if "states" in view:
                if more:
                    view["series_more"] = more
                if any(e["refId"] not in row.formulas and e["state"] not in ("shown", "no_data") for e in queries):
                    view["partial"] = "some of the panel's queries were not read: their series are not judged"
                if all(q.instant for q in row.queries):
                    view["of"] = view["of"].replace("over the window", "at the end of the time")
            item["thresholds"] = view
        item["queries"] = queries
        out_panels.append(item)
    out: Dict[str, Any] = {"status": "ok", "dashboard": plans._words(plans._obj(doc.get("metadata")).get("title")),
                           "window_seconds": span, "range": pq.said_range(whole), **({"range_note": said_whole} if said_whole else {}),
                           **_saved_variables(values, args.get("vars")), "reads": len(chosen), "panels": out_panels}
    total = len(plans.panels_of(doc))
    if args.get("panels") in (None, []) and total > MAX_PANELS:
        out["panels_cut"] = total - MAX_PANELS
    if unread:
        out["not_read_over_the_limit"] = unread
    return _finish(out, numbers, statuses)


# --- the analysis -------------------------------------------------------------------------------------------------------

def analysis_window(span: int, now: float) -> Tuple[int, int, int]:
    """(start, end, step) of the span as the screen asks it: at most sa.MAX_POINTS points of a range."""
    end = int(now)
    span = min(span, sa.MAX_RANGE_SECONDS)  # the comparison's own bound, an hour under the reads' in a long month
    step = max(15, -(-span // pq.RANGE_POINTS))
    return end - span, end, step


async def run_analysis(tool: module_ai_tools.ModuleTool, args: Any, *, authorization: Optional[str], cluster: str, now: float,
                       numbers: Any = None, statuses: Optional[List[int]] = None,
                       readable: Optional[Callable[[str], bool]] = None) -> tuple:
    """(the masked answer for the model, what was masked) of a call of dashboards_analysis: one panel's chosen range
    against the range before it, the numbers made by screen_analysis (at most its MAX_READS reads)."""
    from app.api_screen_assist import fetch_range

    args = args if isinstance(args, dict) else {}
    try:
        path, _query, _body = module_ai_tools.request_of(tool, args, cluster)
    except module_ai_tools.ToolInputError as e:
        if statuses is not None:
            statuses.append(400)
        return json.dumps({"error": str(e)}, ensure_ascii=False), None
    client = _client(authorization)
    doc, refused = await _dashboard(client, path, cluster, readable)
    if refused is not None:
        return _finish(refused, numbers, statuses)
    panel = args.get("panel")
    known = plans.panels_of(doc)
    if not isinstance(panel, str) or panel not in known:
        return _finish(_failure("not_found", "the dashboard has no such panel; its panels are: " + ", ".join(sorted(known)[:60])), numbers, statuses)
    values, problem = pq._values(doc, args.get("vars"))
    if problem:
        return _finish(_failure("invalid", problem), numbers, statuses)
    rng, said = pq.window(args, doc, now)
    own = pq.so_far(dashboard_time.panel_range(known[panel], rng), now)
    end, span = pq.read_window(own)
    every = await pq.scrape_of(authorization, cluster, doc)
    row = next((r for r in plans.panels(doc, values, span, check={panel}, scrape=every) if r.id == panel), None)
    queries = [{"ref_id": q.ref, "expr": q.sent, "store": q.store, **plans.source_params(q.source)} for q in (row.queries if row else [])
               if q.check == "pending" and q.store == "prometheus" and q.sent.strip()]
    out: Dict[str, Any] = {"status": "ok", "dashboard": plans._words(plans._obj(doc.get("metadata")).get("title")), "panel": panel,
                           "title": row.title if row else "", "kind": row.kind if row else "", "window_seconds": span,
                           "range": pq.said_range(own), **({"range_note": note} if (note := pq.panel_note(doc, known[panel], own, said)) else {}),
                           **_saved_variables(values, args.get("vars"))}
    # what is not compared is said by name, so that a panel is not taken for the queries it was compared by
    left = [f"{ref}: a formula of other queries, which is not worked out or compared here" for ref in (row.formulas if row else [])]
    for q in (row.queries if row else []):
        if q.check != "pending":
            left.append(f"{q.ref}: not compared ({q.message or q.check})")
        elif q.store != "prometheus":
            left.append(f"{q.ref}: not compared, it reads {q.store} and only Prometheus queries are compared"
                        + (f" (it is {plans.other_store(q.source, plans.store_kind(q.store))})" if q.source else ""))
        elif q.source:
            left.append(f"{q.ref}: compared, it is {plans.other_store(q.source, 'metric')}")
    if not queries:
        why = plans.library_unread(known[panel]) or (
            "the panel shows a formula of other queries, which is not worked out here" if row and row.formulas else \
            "the panel has no Prometheus query to compare" + \
            ("" if row and any(q.source for q in row.queries) else " (a logs or traces panel is read with those tools)"))
        out["queries"], out["notes"], out["reads"] = [], [why, *left], 0
        return _finish(out, numbers, statuses)
    try:
        start, _end, step = analysis_window(span, end)
        window = sa.read_range({"start": start, "end": end, "step": step})
    except sa.Refused as e:
        return _finish(_failure("invalid", e.reason), numbers, statuses)
    result = await an.read_comparison(queries, window, cluster, await fetch_range(authorization or ""))
    out.update(result)
    out["queries"] = sa.masked(result["queries"])
    if left:
        out["notes"] = [*left, *out.get("notes", [])]
    return _finish(out, numbers, statuses)
