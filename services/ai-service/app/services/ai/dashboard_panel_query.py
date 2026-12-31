"""dashboards_panel_query: what one panel of a dashboard shows now, as numbers the model can read.

The dashboard is read through the gateway as the person the chat is for (so the module's own checks apply: the cluster,
the visibility, the namespace grant), the panel's Prometheus queries are written with the dashboard's variables as the
screens and the builder's check write them (dashboard_plan.panels), and each is run as a range query through the query
pool as the same person, which holds its namespaces to the person's grant. Only a summary of each series leaves here
(labels, last, minimum, maximum, mean, points), at most MAX_SERIES a query, masked as every tool answer is. The cluster
is the chat's: a dashboard of another cluster is refused, whatever the model wrote.
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai import dashboard_time
from app.services.ai import features
from app.services.ai import module_ai_tools
from app.services.ai.masked_cut import clipped, masked_cut, numbered
from app.services.k8s_client import K8sServiceClient

TOOL = "dashboards_panel_query"
FEATURES_SECONDS = 5.0  # for the stores' scrape intervals; without them the windows are those of no interval
RANGE_PATH = "/api/v1/obs/prometheus/query_range"
INSTANT_PATH = "/api/v1/obs/prometheus/query"
MAX_SERIES = 12
MAX_LABELS = 8
MAX_LABEL_CHARS = 80
MAX_QUERIES = 8
MAX_VARS = 20
RANGE_POINTS = 120
MIN_SPAN = 60
MAX_SPAN = 31 * 86400 + 3600  # the longest month, with the hour a clock turned back adds: "this month" is read as is

_FROM = re.compile(r"now-([1-9][0-9]{0,5})([smhdw])")
_SECONDS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 7 * 86400}


_CODES = {"invalid": 400, "forbidden": 403, "not_found": 404, "conflict": 409, "too_large": 413, "rate_limited": 429,
          "unavailable": 503}


def _failure(status: str, message: str) -> Dict[str, Any]:
    return {"status": status, "message": message}


def _number(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _round(value: float) -> float:
    return float(f"{value:.6g}")


_DATE_UNITS = frozenset(("dateTimeAsIso", "dateTimeAsUS", "dateTimeAsLocal", "dateTimeAsSystem", "dateTimeFromNow"))


def date_zone(unit: str, zone: str) -> str:
    """The zone the values of a query in this unit are also written as dates in, "" for a unit that is no date."""
    return zone if unit in _DATE_UNITS or unit.startswith("time:") else ""


def series_summary(item: Any, dates: str = "") -> Dict[str, Any]:
    """One series of the pool's answer ({metric, points: [{t, v}]}) as its labels and five numbers; with `dates` (a time
    zone) the last, least and greatest values are written as dates too, from the numbers before they are rounded."""
    item = item if isinstance(item, dict) else {}
    metric = item.get("metric") if isinstance(item.get("metric"), dict) else {}
    labels = {clipped(str(k), MAX_LABEL_CHARS): clipped(str(v), MAX_LABEL_CHARS) for k, v in list(metric.items())[:MAX_LABELS]}
    values = [n for p in (item.get("points") if isinstance(item.get("points"), list) else [])
              if isinstance(p, dict) for n in [_number(p.get("v"))] if n is not None]
    out: Dict[str, Any] = {"labels": labels, "points": len(values)}
    if values:
        out.update(last=_round(values[-1]), min=_round(min(values)), max=_round(max(values)),
                   mean=_round(sum(values) / len(values)))
        if dates:
            for name, value in (("last", values[-1]), ("min", min(values)), ("max", max(values))):
                if (text := dashboard_time.date_text(value, dates)) is not None:
                    out[f"{name}_date"] = text
    return out


UNREAD_TIME = "the dashboard's time does not read: the six hours up to now were read"
ROUNDED_IN_UTC = "rounded in UTC; the screen rounds in the viewer's time zone"
UNKNOWN_ZONE = "the dashboard's time zone {zone} is not known here: its time is read in UTC"
NO_OFFSET = "a time written without an offset is read in {zone}; the screen reads it in the viewer's time zone"
CUT = "only {days} days of this longer time are read; the screen reads all of it"
ENDED_EARLY = ("this time ends ahead and is read up to now: a value that uses $__range, and a panel read at one moment (the "
               "screen asks at the end of the time), may differ from the screen")


def window(args: Dict[str, Any], doc: Any, now: float) -> Tuple[dashboard_time.Range, str]:
    """(the range read, what to say of it): from `from` (now-<n><unit>) to now when it is one, else the dashboard's own
    time as its screen works it out."""
    text = args.get("from")
    found = _FROM.fullmatch(text.strip()) if isinstance(text, str) else None
    if found:
        end = int(now * 1000)
        return dashboard_time.Range(end - int(found.group(1)) * _SECONDS[found.group(2)] * 1000, end), ""
    spec = plans.spec_of(doc)
    own = dashboard_time.resolve(spec, now)
    if own is None:
        return dashboard_time.Range(int((now - plans.DEFAULT_RANGE_SECONDS) * 1000), int(now * 1000)), UNREAD_TIME
    zone = str(spec.get("timezone") or "").strip()
    time_of = plans._obj(spec.get("time"))
    said = []
    if not dashboard_time.known_zone(zone):
        said.append(UNKNOWN_ZONE.format(zone=plans._words(zone, 60)))
    if any(dashboard_time.without_offset(time_of.get(end)) for end in ("from", "to")):
        said.append(NO_OFFSET.format(zone=own.zone))
    if zone in ("", "browser") and "/" in str(time_of):
        said.append(ROUNDED_IN_UTC)
    return own, "; ".join(said)


def so_far(rng: dashboard_time.Range, now: float) -> dashboard_time.Range:
    """A range longer than is read that ends ahead, ended at now: the days read are then ones that can hold samples."""
    start, end = rng.seconds
    if end - start > MAX_SPAN and start < now < end:
        return dashboard_time.Range(rng.from_ms, int(now * 1000), rng.zone, ended_early=True)
    return rng


def panel_note(doc: Any, panel: Any, own: dashboard_time.Range, said: str) -> str:
    """What to say of one panel's range besides `said`: its own rounded time, and a time longer than is read."""
    note = [said] if said else []
    time_from = str(plans._obj(plans._obj(panel).get("ext")).get("timeFrom") or "")
    zone = str(plans.spec_of(doc).get("timezone") or "").strip()
    if zone in ("", "browser") and "/" in time_from and ROUNDED_IN_UTC not in said and not dashboard_time.unread_from(panel, own):
        note.append(ROUNDED_IN_UTC)
    start, end = own.seconds
    unread = dashboard_time.unread_notes(panel, own)
    note += unread
    if own.ended_early:
        note.append(ENDED_EARLY)
    if end - start > MAX_SPAN:
        note.append(CUT.format(days=MAX_SPAN // 86400))
    return "; ".join(note)


def read_window(rng: dashboard_time.Range) -> Tuple[int, int]:
    """(end, span) in seconds as the reads ask the range, the span within the query pool's bounds."""
    start, end = rng.seconds
    return end, max(MIN_SPAN, min(end - start, MAX_SPAN))


def said_range(rng: dashboard_time.Range) -> Dict[str, str]:
    end, span = read_window(rng)
    return {name: datetime.fromtimestamp(at, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            for name, at in (("from", end - span), ("to", end))}


def _values(doc: Any, given: Any) -> Any:
    """The dashboard's variable values with the person's `vars` over them, or the problem."""
    values = plans.values_of(doc)
    if given in (None, {}):
        return values, None
    if not isinstance(given, dict) or len(given) > MAX_VARS:
        return values, f"vars is an object of at most {MAX_VARS} variable values"
    for name, text in given.items():
        if name not in values:
            return values, f"${name} is not a variable of this dashboard"
        if not isinstance(text, str) or not plans._usable(text):
            return values, f"the value of ${name} is one text with no quote, backslash or line break"
        values[name] = plans.Value(text, shown=text)
    return values, None


def query_unit(panel: Any, ref: str) -> str:
    """The unit the read numbers of one query are in, "" where it cannot be told (the screen's queryUnits): under a
    transformation they are not what the panel draws, and an override that picks series by something other than their
    query or "every number" may or may not reach this query's."""
    panel = plans._obj(panel)
    if any(not plans._obj(t).get("disabled") for t in plans._list(panel.get("transforms"))):
        return ""
    unit = plans._obj(panel.get("fieldDefaults")).get("unit")
    unsure = []
    for override in plans._list(panel.get("overrides")):
        matcher, given = plans._obj(plans._obj(override).get("matcher")), plans._obj(plans._obj(override).get("set")).get("unit")
        if not isinstance(given, str):
            continue
        kind, value = matcher.get("kind"), matcher.get("value")
        if (kind == "byRefId" and value == ref) or (kind == "byType" and value == "number"):
            unit = given
        elif kind != "byRefId":
            unsure.append(given)  # "" too: an override may take the unit away from the lines it picks
    unit = unit if isinstance(unit, str) and unit != "none" else ""
    return "" if any(other != unit for other in unsure) else plans._words(unit, 40)


async def _run(client, sent: str, cluster: str, span: int, now: float, source: str = "", dates: str = "") -> Dict[str, Any]:
    end = int(now)
    step = max(15, -(-span // RANGE_POINTS))
    response = await client.request("GET", RANGE_PATH, params={
        "query": sent, "start": end - span, "end": end, "step": step, "cluster": cluster, **plans.source_params(source)})
    if response.status_code == 429:
        return {"not_run": "the query reads of this minute are used up (429); ask again later"}
    if not 200 <= response.status_code < 300:
        try:
            data = response.json()
        except ValueError:
            data = None
        detail = data.get("detail") if isinstance(data, dict) else None
        return {"not_run": f"the query pool answered {response.status_code}" + (f": {detail}" if isinstance(detail, str) else "")}
    try:
        data = response.json()
    except ValueError:
        data = None
    data = data if isinstance(data, dict) else {}
    if data.get("available") is False:
        return {"not_run": "this cluster has no Prometheus that Kubeast reads"}
    results = data.get("results") if isinstance(data.get("results"), list) else []
    more = data.get("more") if isinstance(data.get("more"), int) else 0
    out: Dict[str, Any] = {"series_total": len(results) + more,
                           "series": [series_summary(r, dates) for r in results[:MAX_SERIES]]}
    if len(results) > MAX_SERIES:
        out["series_cut"] = len(results) - MAX_SERIES
    out.update(store_said(data))
    if data.get("outOfScope"):
        out["note"] = "its series carry no namespace label, so they are outside the namespaces this person may read"
    return out


# tool-server's sentence beside a store's warnings (services/tool-server/store_warnings.go storeWarningsPartial).
STORE_PARTIAL = ("The store answered with part of the data: these series may be a part of what exists, so a missing series "
                 "or a low value may come from that."
                 " If your answer rests on them, for a number or for saying something is not there, tell the person once that "
                 "the data was partial.")

# tool-server's sentence beside a store's remarks (storeInfosNote there).
STORE_INFOS_NOTE = ("The store's remarks on the query. Some are false positives (a counter name without _total). One that says "
                    "samples were ignored or did not match means those samples are not in this result.")


# k8s-service's two lines about the store itself (services/pkg/storeurl): no partial answer, so each is given whole and takes
# no place of the store's own warnings, as tool-server gives them.
STORE_NOTICES = (
    "this metrics store is a Service: the cluster value and the tenant of its registration are not applied to queries, so "
    "the answer may hold other clusters' series; name the store by its URL to have them applied",
    "This store holds several clusters and this cluster has no cluster value, so the numbers may include other clusters': "
    "set it in Admin → Clusters.")


# Prometheus' remark that the query is off, not that data was left out: passed on, but no partial answer.
QUERY_WARNING = "PromQL warning: "


def _capped(said: Any) -> List[str]:
    """A store's own lines as they reach the model, bounded as tool-server's: blank ones dropped, two of 200 characters."""
    lines = [i.strip() for i in said if isinstance(i, str) and i.strip()] if isinstance(said, list) else []
    return [masked_cut(i, 200) for i in lines[:2]]


def store_said(data: Dict[str, Any]) -> Dict[str, Any]:
    """The data fields of what the store said of a query: its warnings with the sentence that the answer may be a part, and
    its remarks ("infos": not failures)."""
    out: Dict[str, Any] = {}
    said = data.get("warnings") if isinstance(data.get("warnings"), list) else []
    if notices := [w for w in said if w in STORE_NOTICES]:
        out["store_notice"] = notices[-1]
    rest = [w for w in said if isinstance(w, str) and w.strip() and w not in STORE_NOTICES]
    rest.sort(key=lambda w: w.strip().startswith(QUERY_WARNING))  # those of a part first, so the cap does not drop them
    if warnings := _capped(rest):
        out["store_warnings"] = warnings
        if not rest[0].strip().startswith(QUERY_WARNING):
            out["store_warnings_note"] = STORE_PARTIAL
    if infos := _capped(data.get("infos")):
        out["store_infos"], out["store_infos_note"] = infos, STORE_INFOS_NOTE
    return out


async def scrape_of(authorization: Optional[str], cluster: str, doc: Any) -> Dict[str, str]:
    """features.scrape_intervals of the cluster, read as the person."""
    k8s = K8sServiceClient(authorization=authorization, cluster_name=cluster)
    return await features.scrape_intervals(k8s, cluster, FEATURES_SECONDS, doc)


@numbered
async def run(tool: module_ai_tools.ModuleTool, args: Any, *, authorization: Optional[str], cluster: str,
              now: float, numbers: Any = None, statuses: Optional[List[int]] = None,
              readable: Optional[Callable[[str], bool]] = None) -> tuple:
    """(the masked answer for the model, what was masked) of a call of dashboards_panel_query; `statuses` gets the
    status code the call's audit row reads it by."""
    from app.services import redact
    from app.services.http_shared import ScopedClient

    args = args if isinstance(args, dict) else {}
    try:
        path, _query, _body = module_ai_tools.request_of(tool, args, cluster)
    except module_ai_tools.ToolInputError as e:
        if statuses is not None:
            statuses.append(400)
        return json.dumps({"error": str(e)}, ensure_ascii=False), None
    headers = {"Authorization": authorization.strip()} if authorization and authorization.strip() else {}
    client = ScopedClient(module_ai_tools.GATEWAY_URL, timeout=module_ai_tools.TIMEOUT_SECONDS, headers=headers)
    value = await _answer(client, path, args, cluster, now, readable, authorization)
    if statuses is not None:
        statuses.append(_CODES.get(value.get("status"), 200))
    masked, stats = redact.redact_object(value, redact.from_env(), numbers=numbers)
    text = json.dumps(masked, ensure_ascii=False, separators=(",", ":"))
    if len(text) > module_ai_tools.MAX_ANSWER_CHARS:
        text = text[:module_ai_tools.MAX_ANSWER_CHARS] + f"\n... (cut: the answer was {len(text)} characters)"
    return text, stats.as_dict()


async def _answer(client, path: str, args: Dict[str, Any], cluster: str, now: float,
                  readable: Optional[Callable[[str], bool]] = None, authorization: Optional[str] = None) -> Dict[str, Any]:
    try:
        response = await client.request("GET", path)
    except Exception as e:  # the gateway did not answer
        return _failure("unavailable", f"could not read the dashboard ({type(e).__name__})")
    if not 200 <= response.status_code < 300:
        data = None
        try:
            data = response.json()
        except ValueError:
            pass
        return module_ai_tools._failure(response.status_code, response.text, data)
    try:
        doc = module_ai_tools.document_of(response.json())
    except ValueError:
        doc = None
    if doc is None:
        return _failure("unavailable", "the dashboards module answered no dashboard")
    scope = plans._obj(plans._obj(doc.get("metadata")).get("scope"))
    if module_ai_tools.refused(scope, readable):
        return _failure("not_found", module_ai_tools.NOT_FOUND)
    named = scope.get("cluster")
    if isinstance(named, str) and named not in ("", "*") and named != cluster:
        return _failure("forbidden", f"this dashboard is of cluster {named}, not the cluster this chat runs on ({cluster}): its queries are not run")
    module_ai_tools.hide_panels(doc, readable)
    panel = args.get("panel")
    panels = plans.panels_of(doc)
    if not isinstance(panel, str) or panel not in panels:
        return _failure("not_found", "the dashboard has no such panel; its panels are: " + ", ".join(sorted(panels)[:60]))
    values, problem = _values(doc, args.get("vars"))
    if problem:
        return _failure("invalid", problem)
    rng, said = window(args, doc, now)
    own = so_far(dashboard_time.panel_range(panels[panel], rng), now)
    end, span = read_window(own)
    every = await scrape_of(authorization, cluster, doc)
    rows = plans.panels(doc, values, span, check={panel}, scrape=every)
    row = next((r for r in rows if r.id == panel), None)
    out: Dict[str, Any] = {"status": "ok", "dashboard": plans._words(plans._obj(doc.get("metadata")).get("title")),
                           "panel": panel, "title": row.title if row else "", "kind": row.kind if row else "",
                           "unit": "", "window_seconds": span, "range": said_range(own), "queries": []}
    units = {q.ref: query_unit(panels[panel], q.ref) for q in (row.queries if row else [])[:MAX_QUERIES]}
    if len(set(units.values())) == 1:  # the panel's one unit, only while every query is in it
        out["unit"] = next(iter(units.values()))
    note = panel_note(doc, panels[panel], own, said)
    if note:
        out["range_note"] = note
    if unread := plans.library_unread(panels[panel]):
        out["not_read"] = unread
    queries: List[Dict[str, Any]] = []
    for query in (row.queries if row else [])[:MAX_QUERIES]:
        item: Dict[str, Any] = {"refId": query.ref, "store": query.store, "expr": query.sent or query.expr}
        if len(set(units.values())) > 1 and units[query.ref]:
            item["unit"] = units[query.ref]
        if query.source:
            item["source"] = plans._words(query.source, 60)
            item["source_note"] = f"it is {plans.other_store(query.source, plans.store_kind(query.store))}"
        if query.check not in ("pending",):
            item["not_run"] = query.message or query.check
        elif query.store != "prometheus":
            # the chat's log and trace tools take no store: they are named only for a query of the default one
            item["not_run"] = f"a {query.store} query" + \
                ("" if query.source else f": read it with the {plans.store_kind(query.store)}s tools")
        else:
            try:
                item.update(await _run(client, query.sent, cluster, span, end, query.source, date_zone(units[query.ref], own.zone)))
            except Exception as e:
                item["not_run"] = f"the query pool did not answer ({type(e).__name__})"
        queries.append(item)
    queries += [{"refId": ref, "store": "expression", "not_run": plans.FORMULA_NOT_READ} for ref in (row.formulas if row else [])[:MAX_QUERIES]]
    out["queries"] = queries
    if row is not None and len(row.queries) > MAX_QUERIES:
        out["queries_cut"] = len(row.queries) - MAX_QUERIES
    return out
