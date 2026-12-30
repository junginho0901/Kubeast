"""Console links in a read tool's result (AI_TOOL_RESULT_DETAILS, chart ai.toolResultDetails, off by default).

The objects a call named in its arguments, and those its result lists with a kind, a namespace and a name, get the path
of their Kubeast screen: the list page of their kind with the drawer open (``?detail=<Kind>/<namespace>/<name>``,
``components/detailParam.ts``), an alert's window in Alerts, a namespace's Resource Graph. A Pod's drawer holds its
logs and metric charts, a Node's its metrics; the console has no trace screen, so a trace gets no link. Paths are
relative, built from the fixed pages below and names that pass Kubernetes' name rules, so no value a result carries can
point a link at another host. The block goes in front of the result's own keys, which stay byte for byte, so a result
cut at the model's length keeps it. Off, results are as they were."""

from __future__ import annotations

import json
import re
import time
from datetime import datetime
from typing import Any, Iterable, Optional
from urllib.parse import urlencode

from app.services import switch
from app.services.ai.masked_writes import holds_placeholder

ENV = "AI_TOOL_RESULT_DETAILS"
MAX_LINKS = 8
# items read per list of a result, and the longest result read for names (a parse costs CPU only; a longer one is left
# as it came)
MAX_ITEMS = 200
MAX_PARSE_CHARS = 512 * 1024

NOTE = ("Kubeast screens of what this result names, as paths on the console's own address. To point the user at one, "
        "link it as [text](path) with the path exactly as given.")

# The list page of each kind whose drawer the console opens from ?detail= (the console contract's routes,
# ResourceDetailDrawer kinds).
LIST_PAGES = {
    "Pod": "/workloads/pods",
    "Deployment": "/workloads/deployments",
    "StatefulSet": "/workloads/statefulsets",
    "DaemonSet": "/workloads/daemonsets",
    "ReplicaSet": "/workloads/replicasets",
    "Job": "/workloads/jobs",
    "CronJob": "/workloads/cronjobs",
    "HorizontalPodAutoscaler": "/workloads/hpas",
    "PodDisruptionBudget": "/workloads/pdbs",
    "Service": "/network/services",
    "Ingress": "/network/ingresses",
    "NetworkPolicy": "/network/networkpolicies",
    "ConfigMap": "/configuration/configmaps",
    "PersistentVolumeClaim": "/storage",
    "Node": "/cluster/nodes",
    "Namespace": "/cluster/namespaces",
}
CLUSTER_SCOPED = frozenset({"Node", "Namespace"})
ALERTS_PAGE = "/alerts"
GRAPH_PAGE = "/cluster/resource-graph"
APPLICATIONS_PAGE = "/applications"

# resource_type as the model writes it (kubectl's names) → kind
_ALIASES = {
    "po": "Pod", "deploy": "Deployment", "sts": "StatefulSet", "ds": "DaemonSet", "rs": "ReplicaSet", "cj": "CronJob",
    "hpa": "HorizontalPodAutoscaler", "pdb": "PodDisruptionBudget", "svc": "Service", "ing": "Ingress",
    "netpol": "NetworkPolicy", "cm": "ConfigMap", "pvc": "PersistentVolumeClaim", "no": "Node", "ns": "Namespace",
    "ingresses": "Ingress", "networkpolicies": "NetworkPolicy",
}
for _kind in LIST_PAGES:
    _ALIASES.setdefault(_kind.lower(), _kind)
    _ALIASES.setdefault(_kind.lower() + "s", _kind)

_LABEL = re.compile(r"^[a-z0-9]([-a-z0-9]*[a-z0-9])?$")
_SUBDOMAIN = re.compile(r"^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$")
_CLUSTER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
_ALERT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$")


def enabled() -> bool:
    return switch.env_on(ENV)


def kind_of(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    v = value.strip()
    if v in LIST_PAGES:
        return v
    return _ALIASES.get(v.lower())


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def object_path(cluster: str, kind: Optional[str], namespace: str, name: str) -> Optional[str]:
    """The drawer of one object on its kind's list page, or None when the kind has no page or a name breaks the rules."""
    if not kind or kind not in LIST_PAGES or not _CLUSTER.match(cluster):
        return None
    if len(name) > 253 or not _SUBDOMAIN.match(name):
        return None
    if kind in CLUSTER_SCOPED:
        if kind == "Namespace" and not _LABEL.match(name):
            return None
        detail = f"{kind}/{name}"
    else:
        if len(namespace) > 63 or not _LABEL.match(namespace):
            return None
        detail = f"{kind}/{namespace}/{name}"
    return f"{LIST_PAGES[kind]}?{urlencode({'cluster': cluster, 'detail': detail}, safe='/')}"


def _object_link(cluster: str, kind: Optional[str], namespace: str, name: str) -> Optional[dict]:
    path = object_path(cluster, kind, namespace, name)
    if path is None:
        return None
    label = f"{kind} {name}" if kind in CLUSTER_SCOPED else f"{kind} {namespace}/{name}"
    return {"for": label, "path": path}


def _from_args(cluster: str, function_name: str, args: dict) -> Iterable[Optional[dict]]:
    ns = _text(args.get("namespace"))
    pod = _text(args.get("pod_name")) or _text(args.get("pod"))
    if pod:
        yield _object_link(cluster, "Pod", ns, pod.split("/")[-1])
    if args.get("workload_name"):
        yield _object_link(cluster, kind_of(args.get("workload_kind")), ns, _text(args.get("workload_name")))
    if args.get("resource_name"):
        yield _object_link(cluster, kind_of(args.get("resource_type")), ns, _text(args.get("resource_name")))
    if args.get("name") and args.get("kind"):
        yield _object_link(cluster, kind_of(args.get("kind")), ns, _text(args.get("name")))
    if args.get("node"):
        yield _object_link(cluster, "Node", "", _text(args.get("node")))
    alert = _text(str(args.get("alert_id"))) if args.get("alert_id") is not None else ""
    if alert and _ALERT_ID.match(alert) and _CLUSTER.match(cluster):
        yield {"for": f"alert {alert}", "path": f"{ALERTS_PAGE}?{urlencode({'cluster': cluster, 'alert': alert})}"}
    if function_name == "applications" and _CLUSTER.match(cluster):
        yield {"for": "Applications", "path": f"{APPLICATIONS_PAGE}?{urlencode({'cluster': cluster})}"}
    if function_name == "resource_graph" and ns and _LABEL.match(ns) and _CLUSTER.match(cluster):
        yield {"for": f"Resource Graph of {ns}", "path": f"{GRAPH_PAGE}?{urlencode({'cluster': cluster, 'namespace': ns})}"}


def _named(item: Any, default_kind: Optional[str], default_ns: str) -> Optional[tuple[Optional[str], str, str]]:
    if not isinstance(item, dict):
        return None
    for key in ("involved_object", "involvedObject"):
        inner = item.get(key)
        if isinstance(inner, dict) and inner.get("name"):
            return kind_of(inner.get("kind")), _text(inner.get("namespace")) or default_ns, _text(inner.get("name"))
    name = item.get("name")
    if not isinstance(name, str) or not name:
        return None
    kind = kind_of(item.get("kind")) if item.get("kind") else default_kind
    return kind, _text(item.get("namespace")) or default_ns, name.strip()


def _from_result(cluster: str, args: dict, data: dict) -> Iterable[Optional[dict]]:
    default_kind = kind_of(args.get("resource_type"))
    default_ns = _text(args.get("namespace"))
    for value in data.values():
        if not isinstance(value, list):
            continue
        for item in value[:MAX_ITEMS]:
            named = _named(item, default_kind, default_ns)
            if named:
                yield _object_link(cluster, *named)


def _parsed(result: str) -> Optional[dict]:
    """The result as an object to add to, or None: not an object, or longer than is read for names (left as it came)."""
    if len(result) > MAX_PARSE_CHARS or not result.lstrip().startswith("{"):
        return None
    try:
        data = json.loads(result)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def links_for(function_name: str, args: Any, data: dict, cluster: str) -> list[dict]:
    """The links of one result: the call's own objects first, then those the result lists, each once, at most MAX_LINKS."""
    if not isinstance(args, dict):
        args = {}
    found: list[dict] = []
    seen: set[str] = set()
    for source in (_from_args(cluster, function_name, args), _from_result(cluster, args, data)):
        for link in source:
            if link and link["path"] not in seen:
                seen.add(link["path"])
                found.append(link)
                if len(found) >= MAX_LINKS:
                    return found
    return found


def with_links(result: str, links: list[dict]) -> str:
    """The result with {"console_links": …} as its first key and its own text after it unchanged."""
    if not links:
        return result
    rest = result.lstrip()[1:].lstrip()
    block = json.dumps({"note": NOTE, "links": links}, ensure_ascii=False)
    return '{"console_links":' + block + ("" if rest.startswith("}") else ",") + rest


def add(function_name: str, args: Any, result: Any, cluster: str) -> Any:
    """What the tool dispatch returns: the result as it was with the switch off, else with its links."""
    if not enabled() or not isinstance(result, str):
        return result
    data = _parsed(result)
    # a status (not_found, unavailable, too_large, …) or an error names nothing that is there to open
    if data is None or isinstance(data.get("status"), str) or data.get("error"):
        return result
    return with_links(result, links_for(function_name, args, data, cluster))


# ---------------------------------------------------------------------------------------------------------------------
# "Open in Explore" (dashboards module): the query a metric, log or trace read ran, as the address of Explore. It is
# made here from the call's own arguments, never by the model, and goes beside the tool call (the stream's
# function_result event and the saved call: `explore_links`), not into the result the model reads.
# ---------------------------------------------------------------------------------------------------------------------

MODULE = "dashboards"
EXPLORE_PERMISSION = "resource.dashboard.read"  # what opens the module's screens (its menu's requiredPermission)
POD_READ_PERMISSION = "resource.pod.read"  # what Explore's log and trace reads ask besides
_NAMESPACE = re.compile(r"^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$")  # a Kubernetes namespace name (a DNS label)
EXPLORE_PAGE = "/explore"
EXPLORE_EXPR_MAX = 4000
INSTANT_WINDOW_MS = 300_000
MAX_WINDOW_MS = 168 * 3_600_000  # the most any of the read tools looks back (metrics_query's 168h)

# tool → (argument holding the query, store, the tool answers a metrics query (series), not a search)
EXPLORE_TOOLS = {
    "metrics_query": ("promql", "prometheus", False),
    "logs_query": ("logql", "log", False),
    "traces_search": ("traceql", "tempo", False),
    "traces_metrics": ("traceql", "tempo", True),
    "traces_compare": ("traceql", "tempo", False),
    "traces_get": ("trace_id", "tempo", False),
}

_FORM_SAFE = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._")
_DURATION = re.compile(r"^(\d{1,6})([smhdw])$")
_UNIT_MS = {"s": 1000, "m": 60_000, "h": 3_600_000, "d": 86_400_000, "w": 604_800_000}
_TRACE_ID = re.compile(r"^[0-9a-fA-F]{1,32}$")


def _form(value: str) -> str:
    """application/x-www-form-urlencoded as the browser's URLSearchParams writes it (the frontend's exploreHref)."""
    out = []
    for ch in value:
        if ch in _FORM_SAFE:
            out.append(ch)
        elif ch == " ":
            out.append("+")
        else:
            out.extend(f"%{b:02X}" for b in ch.encode("utf-8"))
    return "".join(out)


def explore_path(store: str, expr: str, kind: str, from_ms: Any, to_ms: Any, cluster: str = "", namespace: str = "", source: str = "") -> str:
    """Explore's address of one query: the same string as frontend utils/signalLinks.ts exploreHref
    (exploreHref.cases.json, which both run)."""
    pairs = [("store", store), ("expr", expr), ("kind", kind), ("from", str(from_ms)), ("to", str(to_ms))]
    if cluster:
        pairs.append(("cluster", cluster))
    if namespace:
        pairs.append(("namespace", namespace))
    if source:
        pairs.append(("source", source))
    return f"{EXPLORE_PAGE}?" + "&".join(f"{_form(k)}={_form(v)}" for k, v in pairs)


def _moment(value: Any, now_ms: int) -> Optional[int]:
    """A time the model wrote: a duration back from now (2d, 24h) or an RFC3339 time; None when it is neither."""
    text = _text(value)
    m = _DURATION.match(text)
    if m:
        return now_ms - int(m.group(1)) * _UNIT_MS[m.group(2)]
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if when.tzinfo is None:
        return None
    return int(when.timestamp() * 1000)


def _asks_for_range(args: dict) -> bool:
    """metrics_query answers a series, not one value, with range, chart or a window (tools.py)."""
    return (any(str(args.get(k)).strip().lower() in ("true", "1") for k in ("range", "chart"))
            or any(_text(args.get(k)) for k in ("since", "since_time", "until_time")))


def _rfc3339_ms(value: Any) -> Optional[int]:
    """An RFC3339 time with its zone as milliseconds (tool-server's until_time and the start and end of its answers); None otherwise."""
    try:
        when = datetime.fromisoformat(_text(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return int(when.timestamp() * 1000) if when.tzinfo is not None else None


def _answered_window(data: dict) -> Optional[tuple[int, int]]:
    """The window tool-server says it read (`start` and `end` of its range answers), which is what the read was, whatever
    the arguments were worth; None when the answer holds none."""
    start, end = _rfc3339_ms(data.get("start")), _rfc3339_ms(data.get("end"))
    return (start, end) if start is not None and end is not None and start < end else None


def _window(args: dict, now_ms: int, instant: bool = False) -> Optional[tuple[int, int]]:
    """The window the call read, as milliseconds: since_time to until_time (default now), else since (default 1h) back
    from the call; None when it cannot be read exactly. An instant query read one value at the call, so its window is
    the minutes around the call, not `since`, which that read ignored."""
    if instant:
        return now_ms - INSTANT_WINDOW_MS, now_ms
    # as tool-server's promWindow: until_time (RFC3339) is the end, else now; since_time counts back from that end,
    # else since (default 1h) does
    end = _rfc3339_ms(args.get("until_time")) if _text(args.get("until_time")) else now_ms
    if end is None:
        return None
    if _text(args.get("since_time")):
        start = _moment(args.get("since_time"), end)
    else:
        back = _text(args.get("since")) or "1h"
        m = _DURATION.match(back)
        start = end - int(m.group(1)) * _UNIT_MS[m.group(2)] if m else None
    if start is None or end is None or start >= end:
        return None
    return start, end


def _registered(features: dict, store: str, cluster: str) -> bool:
    """The cluster has this store registered (what the tool itself is offered by, features.GATES) — and names it."""
    if not cluster:
        return False
    if store == "prometheus":
        return bool((features.get("prometheus") or {}).get("enabled"))
    section = features.get("logSearch" if store == "log" else "traceStore") or {}
    return bool(section.get("enabled")) and cluster in (section.get("clusters") or [])


def _limited_to_namespaces(token: Any, cluster: str) -> bool:
    """The grant on the cluster is limited to namespaces. Explore's query pool refuses such a grant its reads unless
    `queryPool.namespaceScope` is on, and the link cannot carry the namespaces, so it would only be refused."""
    return bool((getattr(token, "namespaces", None) or {}).get(cluster))


def may_open_explore(token: Any, cluster: str, store: str = "prometheus", namespace: str = "") -> bool:
    """The person may open this link on the cluster: the grant that opens the module's screens, `resource.pod.read` too
    for a log or trace link (Explore's reads of those ask it), and for a grant limited to namespaces only a log or trace
    link that names a namespace of the grant (Explore then reads through that namespace's console route, which the
    server holds to the grant; a metrics link cannot carry a namespace)."""
    if token is None or not _CLUSTER.match(cluster or ""):
        return False
    if not token.has_permission_for_cluster(EXPLORE_PERMISSION, cluster):
        return False
    if store != "prometheus" and not token.has_permission_for_cluster(POD_READ_PERMISSION, cluster):
        return False
    if _limited_to_namespaces(token, cluster):
        return store != "prometheus" and namespace in (token.namespaces or {}).get(cluster, ())
    return True


def _module_on(features: Any) -> bool:
    enabled = (features.get("modules") or {}).get("enabled") if isinstance(features, dict) else None
    return isinstance(enabled, list) and MODULE in enabled


def links_of_viewer(links: Any, token: Any, cluster: str, modules_on: Iterable[str]) -> list[dict]:
    """A stored call's links as one person may have them now: none unless the module is on and the person may open
    Explore on the cluster (an investigation's links are made with no person in mind and kept for whoever opens it)."""
    if not isinstance(links, list) or MODULE not in set(modules_on):
        return []
    return [link for link in links if isinstance(link, dict)
            and may_open_explore(token, cluster, _text(link.get("store")) or "prometheus", _text(link.get("namespace")))]


def explore_links_of(features: Any, token: Any, cluster: str, function_name: str, args: Any, result: Any, now_ms: int, *, viewer: bool = True) -> list[dict]:
    """The link of one finished read: [] unless the module is on, the person may open Explore (viewer; an alert
    investigation's links are made for no one in particular and checked when a person opens the report), the cluster
    has the store, the read named no namespace, the call read something (a status or an error names nothing) and its
    query and window are plain."""
    if function_name not in EXPLORE_TOOLS or not isinstance(args, dict) or not isinstance(features, dict):
        return []
    if not _CLUSTER.match(cluster or "") or not _module_on(features):
        return []
    arg, store, series = EXPLORE_TOOLS[function_name]
    # a read of one namespace: a log or trace link carries it (Explore reads through that namespace's route); a metrics
    # query cannot, so it has no link
    namespace = _text(args.get("namespace"))
    if namespace and (store == "prometheus" or not _NAMESPACE.match(namespace)):
        return []
    if not _registered(features, store, cluster):
        return []
    data = _parsed(result) if isinstance(result, str) else None
    if data is None or isinstance(data.get("status"), str) or data.get("error"):
        return []
    # a log query run again under the store's own namespace label: the one whose result this is
    expr = _text((data if data.get("namespace_label_note") and data.get(arg) else args).get(arg))
    if not expr or len(expr) > EXPLORE_EXPR_MAX:
        return []
    # a metrics answer says whether it is a range or one value; the arguments are asked only where it does not
    ran_range = data.get("range") if isinstance(data.get("range"), bool) else _asks_for_range(args)
    instant = function_name == "metrics_query" and not ran_range
    # a range read: the window its answer names, else the one its arguments give
    window = (None if instant or function_name == "traces_get" else _answered_window(data)) or _window(args, now_ms, instant=instant)
    if window is not None and window[1] - window[0] > MAX_WINDOW_MS:
        window = None
    if window is None:
        return []
    if store == "prometheus":
        kind = "timeseries"
    elif store == "log":
        store = "victorialogs" if (features.get("logSearch") or {}).get("backend") == "victorialogs" else "loki"
        kind = "logs"
    else:
        if function_name == "traces_get":
            if not _TRACE_ID.match(expr):
                return []
            expr = expr.lower()
        kind = "timeseries" if series else "traces"
    # the person who asks may open this very link (an investigation's are checked when a report is opened)
    if viewer and not may_open_explore(token, cluster, store, namespace):
        return []
    # the trace store the answer was read from (tool-server names it on a cluster with two or more): Explore opens that one
    source = _text(data.get("trace_store")) if store == "tempo" else ""
    try:
        # a query holding a placeholder for a masked value is not the query that was run, so the address holds none; the
        # entry stays, for the screen to draw the saved values by, and the screen draws no link of it
        path = explore_path(store, "" if holds_placeholder(expr) else expr, kind, window[0], window[1], cluster, namespace, source)
    except UnicodeEncodeError:
        return []
    return [{"store": store, "query": expr, "path": path, **({"namespace": namespace} if namespace else {})}]


# The stored panels that read the same metric as a metrics link's query (dashboards-service `GET /dashboards/panels`):
# one read of that route per answer and at most three panels, the answer kept a minute per person, cluster and query.
# No dashboard is opened and no query run here; the module's route lists what the person may list on the cluster.
PANEL_STORE = "dashboard"
PANEL_LINKS_MAX = 3
PANEL_CACHE_SECONDS = 60
PANEL_CACHE_MAX = 256
PANEL_READ_TIMEOUT = 5.0
_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_PANEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$")
_panel_cache: dict[tuple, tuple[float, list, bool]] = {}


async def _read_panels(authorization: str, cluster: str, expr: str) -> tuple[list, bool]:
    """The route's panels and its `more` as the person (the gateway checks the module and the grant), or ([], False)
    when it does not give an answer."""
    from app.services.ai.module_ai_tools import GATEWAY_URL
    from app.services.http_shared import ScopedClient

    client = ScopedClient(GATEWAY_URL, timeout=PANEL_READ_TIMEOUT, headers={"Authorization": authorization.strip()})
    try:
        response = await client.request("GET", "/api/v1/dashboards/panels", params={"cluster": cluster, "expr": expr})
        body = response.json() if response.status_code == 200 else {}
        items, more = body.get("items"), body.get("more") is True
    except Exception:  # the module did not answer: no panel link, never a failed turn
        return [], False
    return (items, more) if isinstance(items, list) else ([], False)


def _panel_link(item: Any, expr: str, cluster: str) -> Optional[dict]:
    if not isinstance(item, dict):
        return None
    dashboard, panel = _text(item.get("dashboard_id")), _text(item.get("panel"))
    if not _UUID.match(dashboard) or not _PANEL_NAME.match(panel):
        return None
    title = " / ".join(t for t in (_text(item.get("dashboard_title"))[:100], _text(item.get("panel_title"))[:100]) if t)
    return {"store": PANEL_STORE, "query": expr, "cluster": cluster, "title": title,
            "path": f"/dashboards/{dashboard.lower()}?{urlencode({'viewPanel': panel, 'cluster': cluster})}"}


async def panel_links(service: Any, expr: str, cluster: str, now: Optional[float] = None) -> list[dict]:
    """The panel links of one metrics link's query: the stored panels reading the same metric names, at most three for
    the whole answer (`service` is one answer's) and one read of the route for it; a query read in the last minute for
    the same person is not read again."""
    left = getattr(service, "_panel_links_left", PANEL_LINKS_MAX)
    token, authorization = getattr(service, "token", None), getattr(service, "_authorization", None)
    if left <= 0 or token is None or not isinstance(authorization, str) or not authorization.strip():
        return []
    now = time.monotonic() if now is None else now
    key = (_text(getattr(token, "user_id", "")), cluster, expr)
    kept = _panel_cache.get(key)
    if kept is not None and kept[0] > now:
        items, more = kept[1], kept[2]
    else:
        if getattr(service, "_panel_reads", 0) >= 1:
            return []
        service._panel_reads = 1
        items, more = await _read_panels(authorization, cluster, expr)
        if len(_panel_cache) >= PANEL_CACHE_MAX:
            for stale in [k for k, v in _panel_cache.items() if v[0] <= now] or list(_panel_cache)[:PANEL_CACHE_MAX // 2]:
                _panel_cache.pop(stale, None)
        _panel_cache[key] = (now + PANEL_CACHE_SECONDS, items, more)
    found = [link for link in (_panel_link(i, expr, cluster) for i in items) if link]
    links = found[:left]
    if links and (more or len(found) > left):
        links[-1]["more"] = True
    service._panel_links_left = left - len(links)
    return links


async def explore_links(service: Any, function_name: str, args: Any, result: Any, *, viewer: bool = True) -> list[dict]:
    """explore_links_of for the service's cluster and token, with the cluster's features (cached a minute)."""
    if function_name not in EXPLORE_TOOLS:
        return []
    from app.services.ai import features as features_mod  # features imports the tool tables, which import this module

    cluster = _text(getattr(service, "cluster_name", None))
    k8s = getattr(service, "k8s_service", None)
    if not cluster or k8s is None:
        return []
    found = await features_mod.fetch_features(k8s, cluster)
    links = explore_links_of(found, getattr(service, "token", None), cluster, function_name, args, result, int(time.time() * 1000), viewer=viewer)
    # a metrics link that stands (module on, the person may open it, the read answered) also names the stored panels
    # that read the same metric; an investigation's links are made for no person, so they get none
    if viewer and links and links[0]["store"] == "prometheus" and not holds_placeholder(links[0]["query"]):
        links = links + await panel_links(service, links[0]["query"], cluster)
    return links
