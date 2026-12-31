"""A dashboard of one namespace: a panel that reads every namespace is kept from the card (dashboard_namespace.py)."""
import json
from pathlib import Path

import httpx
import pytest

from app.services.ai import dashboard_builder, dashboard_material, dashboard_plan, module_ai_tools
from app.services.ai import dashboard_namespace as ns
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, _doc, _panel, _person, gateway, reads  # noqa: F401

LABELS = dashboard_builder.METRIC_NAMES_PATH
# two clusters' worth of names: nothing below is written for one of them
SETS = [
    {"ns": "shop", "other": "billing", "label": "namespace", "app": "http_requests_total", "node": "node_load1", "exporter": "monitoring"},
    {"ns": "pay-kr", "other": "logistics", "label": "k8s_namespace_name", "app": "rpc_server_calls_total", "node": "host_cpu_seconds_total",
     "exporter": "telemetry"},
]


def _store(gateway, monkeypatch, s):
    """The labels route: the app metric has the namespace label with both namespaces, the node metric only its exporter's."""
    values = {s["app"]: [s["ns"], s["other"]], s["node"]: [s["exporter"]]}
    from app.services import http_shared

    pool = http_shared._pools[(module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS)]
    before = pool._transport.handler

    def handle(request):
        if request.url.path == LABELS:
            gateway.seen.append(request)
            metric = request.url.params.get("selector", "")
            if request.url.params.get("label"):
                return httpx.Response(200, json={"values": values.get(metric, [])})
            return httpx.Response(200, json={"names": ["__name__", "pod", s["label"]] if metric in values else []})
        return before(request)

    monkeypatch.setattr(pool._transport, "handler", handle)


async def _made(doc, **args):
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc, **args},
                                        authorization=AUTH, cluster="c1")


def _problems(made):
    return {p["id"]: p.get("problem", "") for p in made.plan["panels"] if p.get("problem")}


def _board(s, held_value=None):
    held = f'{s["label"]}="{held_value or s["ns"]}"'
    return _doc({"a": _panel("timeseries", "a", f'sum(rate({s["app"]}{{{held}}}[5m]))', unit="reqps"),
                 "b": _panel("timeseries", "b", f'sum(rate({s["app"]}[5m]))', unit="reqps"),
                 "c": _panel("timeseries", "c", f'avg({s["node"]})', unit="short")})


@pytest.mark.parametrize("s", SETS)
async def test_a_panel_that_reads_every_namespace_is_kept_from_the_card(modules_on, gateway, monkeypatch, s):
    _store(gateway, monkeypatch, s)
    made = await _made(_board(s), about={"kind": "namespace", "whole": True})
    found = _problems(made)
    assert list(found) == ["b"] and made.answer and f'{s["label"]}="{s["ns"]}"' in found["b"]


@pytest.mark.parametrize("about", [{"kind": "cluster"}, {"kind": "node"}, {"kind": "other"}, None])
async def test_a_dashboard_that_is_not_of_a_namespace_is_left_alone(modules_on, gateway, monkeypatch, about):
    _store(gateway, monkeypatch, SETS[0])
    made = await _made(_board(SETS[0]), **({"about": about} if about else {}))
    assert not _problems(made) and not [r for r in reads(gateway, LABELS) if r.url.params.get("label") == "namespace" and r.url.params.get("selector")]


async def test_a_panel_that_says_it_compares_namespaces_passes(modules_on, gateway, monkeypatch):
    s = SETS[0]
    _store(gateway, monkeypatch, s)
    doc = _board(s)
    doc["spec"]["panels"]["b"]["queries"][0]["expr"] = f'sum by (namespace) (rate({s["app"]}{{namespace=~".+"}}[5m]))'
    assert not _problems(await _made(doc, about={"kind": "namespace"}))


async def test_a_change_of_a_board_of_one_namespace_keeps_to_it(modules_on, gateway, monkeypatch):
    s = SETS[1]
    _store(gateway, monkeypatch, s)
    before = _doc({"a": _panel("timeseries", "a", f'sum(rate({s["app"]}{{{s["label"]}="{s["ns"]}"}}[5m]))', unit="reqps")})
    after = _board(s)
    person = _person()
    person.dashboard_base, person.dashboard_base_from_screen = before, True
    made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"),
                                        {"operations": [{"op": "add", "path": "/spec/panels/b", "value": after["spec"]["panels"]["b"]}]},
                                        authorization=AUTH, cluster="c1")
    assert list(_problems(made)) == ["b"]


def test_what_a_query_holds():
    assert ns._open('a{namespace="x"} unless on (namespace, pod) kube_pod_info{host_network="true"}') == []
    assert ns._open('a{namespace="x"} / b') == ["b"]
    assert ns._open('a{namespace!="x"}') == ["a"]
    assert ns._open('(a{namespace="$n",exported_namespace=""} or a{exported_namespace="$n"})') == []
    assert ns.conditions('{k8s_namespace_name="x"} |= "namespace="') == [("k8s_namespace_name", "x")]
    assert ns.conditions('namespace:="x" error', True) == [("namespace", "x")]
    assert ns.one_namespace(_doc({"a": _panel("timeseries", "a", 'up{namespace="x"}'), "b": _panel("stat", "b", "up")}), {}) == set()


@pytest.mark.parametrize("narrow,wide", [("http_requests_total", "traces_spanmetrics_calls_total"),
                                          ("zz_rpc_requests_total", "aa_gateway_requests_total")])
async def test_the_listed_request_counters_say_their_count_and_keep_their_order(monkeypatch, narrow, wide):
    asked = []

    async def get(client, path, params, deadline):
        asked.append(params["query"])
        return "ok", {"results": [{"metric": {"__name__": narrow}, "value": 9}, {"metric": {"__name__": wide}, "value": 1}]}

    monkeypatch.setattr(dashboard_material, "_get", get)
    names = [narrow, wide, "node_load1", *(f"m{n:02d}_requests_total" for n in range(20))]
    listed = dashboard_material._by_signal(names, set(), {wide})
    apps = await dashboard_material._apps_of(None, "c1", listed["requests"], 0)
    (row,) = [r for r in dashboard_material._signal_lines(listed, apps) if r.startswith("- requests")]
    # the one a template reads stays first though the count prefers the other; only what is listed is counted
    assert row.startswith(f"- requests: {wide}, ") and len(asked) == 1
    assert all(n in asked[0] for n in listed["requests"]) and "m19_requests_total" not in asked[0]
    assert (f"{narrow} (9 job or service names)" in row) is (narrow in listed["requests"])
    assert await dashboard_material._apps_of(None, "c1", [narrow, "node_load1_bucket"], 0) == {} and len(asked) == 1


async def _asked(doc, named, answers=None):
    """What ns.problems says of every panel of doc, the labels route answering from answers: {metric: {label: values}}."""
    async def read(params):
        labels = (answers or {}).get(params.get("selector"), {})
        return {"values": labels.get(params["label"], [])} if params.get("label") else {"names": list(labels)}

    return await ns.problems(read, doc, set(doc["spec"]["panels"]), {named}, values={}, cluster="c1", since="1h", shown=set())


@pytest.mark.parametrize("name", ["shop", "pay-kr"])
@pytest.mark.parametrize("one_trace", ["$traceId", '{ trace:id = "4bf92f3577b34da6a3ce929d0e0e4736" }'])
async def test_a_panel_of_one_trace_needs_no_namespace(name, one_trace):
    doc = _doc({"t": _panel("table", "t", f'{{resource.k8s.namespace.name="{name}"}}', store="tempo"),
                "one": _panel("traces", "one", one_trace, store="tempo")})
    assert await _asked(doc, name) == {}


@pytest.mark.parametrize("own, other", [("monitoring", "shop"), ("telemetry", "pay-kr")])
async def test_the_label_of_the_thing_described_comes_before_the_reporters(own, other):
    metric = "kube_pod_status_phase"
    doc = _doc({"a": _panel("timeseries", "a", f"sum by (phase) ({metric})")})
    found = await _asked(doc, own, {metric: {"namespace": [own], "exported_namespace": [own, other]}})
    assert f'{metric} add exported_namespace="{own}"' in found["a"]


@pytest.mark.parametrize("name, label", [("shop", "namespace PROBE sentence with spaces."), ("pay-kr", "네임스페이스 namespace 안내 문장.")])
@pytest.mark.parametrize("store, held, plain", [
    ("loki", '{{"{label}"="{name}"}}', '{{app="web"}}'),
    ("victorialogs", '"{label}":="{name}"', 'app:="web"'),
])
async def test_only_a_label_shaped_as_one_is_said(store, held, plain, name, label):
    doc = _doc({"old": _panel("logs", "old", held.format(label=label, name=name), store=store),
                "new": _panel("logs", "new", plain, store=store)})
    assert await _asked(doc, name) == {}


@pytest.mark.parametrize("name", ["shop", "pay-kr"])
async def test_a_stored_label_longer_than_a_name_is_not_said(name):
    doc = _doc({"a": _panel("timeseries", "a", "up")})
    assert await _asked(doc, name, {"up": {"namespace_" + "x" * 550: [name]}}) == {}


@pytest.mark.parametrize("name", ["shop", "pay-kr"])
@pytest.mark.parametrize("label, written", [("k8s_namespace_name", "k8s_namespace_name"),
                                            ("resource.k8s.namespace.name", '"resource.k8s.namespace.name"')])
async def test_a_stored_label_shaped_as_a_name_is_said(name, label, written):
    doc = _doc({"a": _panel("timeseries", "a", "up")})
    found = await _asked(doc, name, {"up": {label: [name]}})
    assert f'up add {written}="{name}"' in found["a"]


@pytest.mark.parametrize("expr", ["-namespace:kube-system error", "!namespace:kube-system error", "NOT namespace:kube-system error",
                                  "- k8s.namespace.name:=monitoring 지연", 'not namespace:in("shop", "billing")'])
def test_a_negated_logsql_filter_holds_no_namespace(expr):
    assert ns.conditions(expr, True) == []


@pytest.mark.parametrize("expr, held", [
    ('namespace:in("shop") error', [("namespace", ":=", "shop")]),
    ("k8s.namespace.name:in(pay-kr, logistics)", [("k8s.namespace.name", ":~", "pay-kr|logistics")]),
    ("namespace:(shop OR billing)", [("namespace", ":~", "shop|billing")]),
    ('{namespace in ("shop","billing")} error', [("namespace", "=~", "shop|billing")]),
    ('{namespace="shop"} error', [("namespace", "=", "shop")]),
])
def test_a_list_of_namespaces_is_a_condition(expr, held):
    assert ns._held(expr, True) == held


@pytest.mark.parametrize("expr", ["namespace:in(_time:5m | fields namespace)", "namespace:(shop billing)",
                                  "namespace:(shop OR -billing)", "namespace:in(*)"])
def test_a_list_that_is_not_plain_is_not_read(expr):
    assert ns.conditions(expr, True) == []


@pytest.mark.parametrize("s", [{"ns": "kube-system", "metric": "http_requests_total"}, {"ns": "logistics", "metric": "jumun_total"}])
def test_a_board_that_leaves_a_namespace_out_is_not_of_it(s):
    board = _doc({"l": {"title": "l", "kind": "logs",
                        "queries": [{"refId": "A", "store": "victorialogs", "expr": f"-namespace:{s['ns']} error"}]}})
    assert ns.one_namespace(board, {}) == set()


@pytest.mark.parametrize("one, two", [("shop", "billing"), ("pay-kr", "logistics")])
@pytest.mark.parametrize("held", ['namespace:in("{one}", "{two}")', "namespace:({one} OR {two})"])
async def test_several_namespaces_of_a_log_query_are_said_as_a_list_of_exact_names(one, two, held):
    doc = _doc({"old": _panel("logs", "old", held.format(one=one, two=two), store="victorialogs"),
                "new": _panel("logs", "new", "error", store="victorialogs")})

    async def read(params):
        return {}

    found = await ns.problems(read, doc, {"new"}, {one, two}, values={}, cluster="c1", since="1h", shown=set())
    assert f'add namespace:in("{one}","{two}")' in found["new"] and ":~" not in found["new"]


@pytest.mark.parametrize("expr", ["!(namespace:kube-system) error", "-(namespace:kube-system OR namespace:default)",
                                  'NOT (level:error AND namespace:="kube-system")', "not (error (namespace:kube-system))"])
def test_a_negated_group_of_logsql_holds_no_namespace(expr):
    assert ns.conditions(expr, True) == []


@pytest.mark.parametrize("expr", ["(namespace:shop) error", "!(error) namespace:shop", "!(!(namespace:shop))", "error OR (namespace:shop)"])
def test_a_group_that_is_not_negated_still_holds(expr):
    assert ns.conditions(expr, True) == [("namespace", "shop")]


def _held_and_open(s, held, open_):
    panels = {f"h{n}": _panel("timeseries", f"h{n}", f'sum(rate({s["app"]}{{{s["label"]}="{s["ns"]}"}}[5m]))') for n in range(held)}
    panels |= {f"o{n}": _panel("timeseries", f"o{n}", f'sum(rate({s["app"]}[5m]))') for n in range(open_)}
    return _doc(panels)


@pytest.mark.parametrize("s", SETS)
@pytest.mark.parametrize("about, held, open_", [
    ("workload", 2, 1), ("workload", 1, 2), ("service", 1, 1), ("cluster", 2, 1), ("node", 3, 1), ("other", 2, 1), (None, 2, 1),
])
async def test_a_new_board_that_does_not_say_it_is_of_a_namespace_is_not_checked(modules_on, gateway, monkeypatch, s,
                                                                                  about, held, open_):
    _store(gateway, monkeypatch, s)
    made = await _made(_held_and_open(s, held, open_), **({"about": {"kind": about}} if about else {}))
    assert not _problems(made)


@pytest.mark.parametrize("about", ["workload", "cluster"])
async def test_a_board_that_names_two_namespaces_is_of_neither(modules_on, gateway, monkeypatch, about):
    s = SETS[0]
    _store(gateway, monkeypatch, s)
    doc = _held_and_open(s, 2, 1)
    doc["spec"]["panels"]["h1"]["queries"][0]["expr"] = f'sum(rate({s["app"]}{{namespace="{s["other"]}"}}[5m]))'
    assert not _problems(await _made(doc, about={"kind": about}))


@pytest.mark.parametrize("s", SETS)
@pytest.mark.parametrize("about, kept", [("workload", ["b"]), ("service", ["b"]), ("other", ["b"]), (None, ["b"]),
                                         ("cluster", []), ("node", [])])
async def test_a_change_of_a_board_of_one_namespace_keeps_to_it_unless_it_is_of_a_node_or_a_cluster(modules_on, gateway, monkeypatch,
                                                                                                   s, about, kept):
    _store(gateway, monkeypatch, s)
    before = _held_and_open(s, 1, 0)
    person = _person()
    person.dashboard_base, person.dashboard_base_from_screen = before, True
    added = _panel("timeseries", "b", f'sum(rate({s["app"]}[5m]))')
    made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"),
                                        {"operations": [{"op": "add", "path": "/spec/panels/b", "value": added}],
                                         **({"about": {"kind": about}} if about else {})},
                                        authorization=AUTH, cluster="c1")
    assert list(_problems(made)) == kept


TEMPLATES = sorted((Path(__file__).parents[2] / "dashboards-service-go" / "internal" / "templates" / "files").glob("*.json"))


def _template(path, namespace="shop"):
    """A shipped template as a person has it once a namespace is chosen."""
    doc = json.loads(path.read_text())["dashboard"]
    for variable in doc["spec"].get("variables", []):
        if variable["name"] == "namespace":
            variable["current"] = {"value": namespace}
    return doc


async def _blocked(doc, about, before=None):
    """The panels of doc kept from the card, every metric having the namespace label with shop and billing."""
    values = dashboard_plan.values_of(doc)
    named = ns.of_board(doc, about, before, values)
    if named is None:
        return set()

    async def read(params):
        return {"values": ["shop", "billing"]} if params.get("label") else {"names": ["namespace"]}

    return set(await ns.problems(read, doc, set(doc["spec"]["panels"]), named, values=values, cluster="c1", since="1h", shown=set()))


@pytest.mark.parametrize("path", TEMPLATES, ids=lambda p: p.stem)
@pytest.mark.parametrize("about", ["", "other", "cluster", "node", "workload", "service"])
@pytest.mark.parametrize("literal", [False, True], ids=["variable", "name"])
async def test_no_shipped_template_is_held_to_the_chosen_namespace(path, about, literal):
    assert len(TEMPLATES) == 16
    doc = _template(path)
    if literal:
        doc = json.loads(json.dumps(doc).replace("$namespace", "shop"))
    assert await _blocked(doc, about) == set()
    assert await _blocked(doc, about, before=doc) == set()


# right drafts the check kept from the card: (kind, queries naming a namespace, queries of the whole cluster)
@pytest.mark.parametrize("about, held, open_", [
    ("cluster", 3, 2), ("cluster", 2, 1), ("node", 2, 1), ("other", 2, 1), ("", 2, 1),
])
async def test_a_right_board_with_some_panels_of_one_namespace_keeps_its_whole_cluster_panels(about, held, open_):
    doc = _held_and_open(SETS[0], held, open_)
    assert await _blocked(doc, about) == set()


@pytest.mark.parametrize("s", SETS)
@pytest.mark.parametrize("about", ["workload", "service"])
async def test_a_change_of_a_workloads_board_that_already_reads_every_namespace_is_not_held(modules_on, gateway, monkeypatch, s, about):
    _store(gateway, monkeypatch, s)
    person = _person()
    person.dashboard_base, person.dashboard_base_from_screen = _held_and_open(s, 1, 1), True
    added = _panel("timeseries", "b", f'sum(rate({s["app"]}[5m]))')
    made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"),
                                        {"operations": [{"op": "add", "path": "/spec/panels/b", "value": added}],
                                         "about": {"kind": about}}, authorization=AUTH, cluster="c1")
    assert not _problems(made)


# the recorded runs of the defect: a change of an open board whose every query names the namespace
@pytest.mark.parametrize("s", SETS)
@pytest.mark.parametrize("about", ["workload", "service"])
@pytest.mark.parametrize("op, pid", [("add", "b"), ("replace", "h1")])
async def test_a_change_that_drops_the_namespace_from_a_workloads_board_is_held(modules_on, gateway, monkeypatch, s, about, op, pid):
    _store(gateway, monkeypatch, s)
    person = _person()
    person.dashboard_base, person.dashboard_base_from_screen = _held_and_open(s, 3, 0), True
    panel = _panel("timeseries", pid, f'sum(rate({s["app"]}[5m]))')
    made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"),
                                        {"operations": [{"op": op, "path": f"/spec/panels/{pid}", "value": panel}],
                                         "about": {"kind": about}}, authorization=AUTH, cluster="c1")
    assert list(_problems(made)) == [pid]


async def _asked_for(exprs, store):
    """(the panels held, the selectors the store was asked about) of a dashboard of shop with these queries; store: the
    namespaces each selector's series are in, {selector: [namespace]}."""
    asked = []

    async def read(params):
        asked.append(params["selector"])
        found = store.get(params["selector"], [])
        return {"values": found} if params.get("label") else {"names": ["namespace"] if found else []}

    doc = _doc({f"p{n}": _panel("timeseries", f"p{n}", expr) for n, expr in enumerate(exprs)})
    held = await ns.problems(read, doc, set(doc["spec"]["panels"]), {"shop"}, values={}, cluster="c1", since="1h", shown=set())
    return held, asked


@pytest.mark.parametrize("selector, elsewhere", [
    ('probe_success{instance="https://shop.example.com"}', "monitoring"),
    ('container_cpu_usage_seconds_total{pod=~"postgres-.*"}', "db"),
])
async def test_a_query_narrowed_to_series_of_another_namespace_is_not_held(selector, elsewhere):
    metric = selector.split("{")[0]
    held, asked = await _asked_for([f"sum(rate({selector}[5m]))"], {metric: ["shop", elsewhere], selector: [elsewhere]})
    assert held == {} and set(asked) == {selector}


@pytest.mark.parametrize("selector", ['up{job="api"}', 'up{namespace!="kube-system", job=~"a|b"}'])
async def test_a_query_whose_narrowed_series_are_still_of_the_namespace_is_held(selector):
    held, _ = await _asked_for([f"sum({selector})"], {selector: ["shop", "billing"]})
    assert 'up add namespace="shop"' in held["p0"]


@pytest.mark.parametrize("expr", ['sum(up{pod=~"$pod"})', 'sum(up{pod="[[pod]]"})', "sum(up{})", "sum(up)"])
async def test_a_condition_on_a_variable_is_not_asked_with(expr):
    held, asked = await _asked_for([expr], {"up": ["shop", "billing"]})
    assert list(held) == ["p0"] and set(asked) == {"up"}


async def test_one_read_of_a_metric_for_each_way_it_is_narrowed_and_no_more_than_the_cap():
    exprs = [f'sum(up{{job="j{n}"}}) + sum(up{{job="j{n}"}})' for n in range(ns.MAX_METRIC_READS + 3)]
    _, asked = await _asked_for(exprs, {})
    assert asked == [f'up{{job="j{n}"}}' for n in range(ns.MAX_METRIC_READS)]


@pytest.mark.parametrize("expr", ['!{namespace="kube-system"} error', '-{namespace="kube-system"} error', 'NOT {namespace="kube-system"} error',
                                  '!_stream:{namespace="kube-system"} error', '-_stream:{namespace="kube-system"} error',
                                  'NOT _stream:{k8s.namespace.name=~"monitoring"} 지연', 'error !{app="web",namespace="shop"}'])
def test_a_negated_stream_filter_holds_no_namespace(expr):
    assert ns.conditions(expr, True) == []


@pytest.mark.parametrize("expr", ['{namespace="shop"} error', '_stream:{namespace="shop"}', '!(!{namespace="shop"})',
                                  '!{app="web"} {namespace="shop"}', '!_stream:{app="web"} namespace:=shop'])
def test_a_stream_filter_that_is_not_negated_still_holds(expr):
    assert [value for _, value in ns.conditions(expr, True)] == ["shop"]


def _services_and_two_of_everything():
    exprs = ['sum(rate(http_requests_total{namespace="shop"}[5m]))']
    for name in ("web", "cart", "pay"):
        exprs += [f'sum(rate(http_requests_total{{service="{name}"}}[5m]))',
                  f'sum(rate(http_requests_total{{service="{name}",code=~"5.."}}[5m]))',
                  f'histogram_quantile(0.95, sum by (le) (rate(http_seconds_bucket{{service="{name}"}}[5m])))']
    return exprs + ["sum(rate(container_cpu_usage_seconds_total[5m]))", "sum(container_memory_working_set_bytes)"]


async def test_the_reads_with_no_condition_are_asked_first_and_past_the_cap_a_metric_keeps_its_label():
    both = ["shop", "billing"]

    class Every(dict):
        def get(self, selector, default=None):
            return both

    held, asked = await _asked_for(_services_and_two_of_everything(), Every())
    assert sorted(held) == sorted(f"p{n}" for n in range(1, 12))
    assert len(set(asked)) == ns.MAX_METRIC_READS
    assert set(asked) >= {"container_cpu_usage_seconds_total", "container_memory_working_set_bytes"}


async def test_past_the_cap_a_metric_whose_asked_series_have_no_namespace_holds_nothing():
    exprs = [f'sum(up{{job="j{n}"}})' for n in range(ns.MAX_METRIC_READS + 2)]
    held, _ = await _asked_for(exprs, {})
    assert held == {}


async def test_each_metric_is_asked_about_once_before_any_is_asked_about_again():
    both = ["shop", "billing"]

    class Every(dict):
        def get(self, selector, default=None):
            return both

    exprs = [f'sum(rate({metric}{{service="{name}"}}[5m]))' for metric in ("a_total", "b_total", "c_total", "d_total")
             for name in ("web", "cart", "pay")]
    held, asked = await _asked_for(exprs, Every())
    assert sorted(held, key=lambda p: int(p[1:])) == [f"p{n}" for n in range(12)]
    assert len(set(asked)) == ns.MAX_METRIC_READS and {a.split("{")[0] for a in asked} == {"a_total", "b_total", "c_total", "d_total"}


def _marked(made):
    return [n["panel"] for n in made.plan.get("filled", []) if n["code"] == "reads_every_namespace"]


@pytest.mark.parametrize("s", SETS)
@pytest.mark.parametrize("value, every", [('.+', True), ('.*', True), ('^(.+)$', True), ('{ns}|{other}', False), ('{ns}.*', False),
                                          ('{ns}', False), ('.+-system', False)])
async def test_a_panel_whose_condition_every_name_matches_is_marked_on_the_card(modules_on, gateway, monkeypatch, s, value, every):
    _store(gateway, monkeypatch, s)
    doc = _board(s)
    query = f'sum(rate({s["app"]}{{{s["label"]}=~"{value.replace("{ns}", s["ns"]).replace("{other}", s["other"])}"}}[5m]))'
    doc["spec"]["panels"]["b"]["queries"] = [{**doc["spec"]["panels"]["b"]["queries"][0], "refId": ref, "expr": query} for ref in "AB"]
    made = await _made(doc, about={"kind": "namespace"})
    assert not _problems(made) and _marked(made) == (["b"] if every else [])
    assert "reads_every_namespace" not in json.dumps(dashboard_builder.pending_fields(made.plan))


@pytest.mark.parametrize("about", [{"kind": "cluster"}, {"kind": "node"}])
async def test_a_board_that_is_not_of_a_namespace_is_not_marked(modules_on, gateway, monkeypatch, about):
    s = SETS[0]
    _store(gateway, monkeypatch, s)
    doc = _board(s)
    doc["spec"]["panels"]["b"]["queries"][0]["expr"] = f'sum(rate({s["app"]}{{namespace=~".+"}}[5m]))'
    assert _marked(await _made(doc, about=about)) == []


async def test_a_panel_the_change_leaves_as_it_was_is_not_marked(modules_on, gateway, monkeypatch):
    s = SETS[0]
    _store(gateway, monkeypatch, s)
    person = _person()
    person.dashboard_base, person.dashboard_base_from_screen = _held_and_open(s, 3, 0), True
    every = f'sum(rate({s["app"]}{{namespace=~".+"}}[5m]))'
    person.dashboard_base["spec"]["panels"]["h0"]["queries"][0]["expr"] = every
    added = _panel("timeseries", "b", every)
    made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"),
                                        {"operations": [{"op": "add", "path": "/spec/panels/b", "value": added}],
                                         "about": {"kind": "namespace"}}, authorization=AUTH, cluster="c1")
    assert _marked(made) == ["b"]


@pytest.mark.parametrize("store, expr, every", [
    ("loki", '{namespace=~".+"} |= "error"', True), ("loki", '{namespace="shop"} |= "namespace=~\\".+\\""', False),
    ("loki", '{namespace=~"shop|billing"}', False), ("victorialogs", 'namespace:~".*" error', True),
    ("victorialogs", 'namespace:in("shop", "billing")', False), ("victorialogs", '{namespace=~".+"} error', True),
    ("victorialogs", '-namespace:~".+" error', False), ("prometheus", 'up{namespace!~".+"}', False),
])
def test_a_condition_every_name_matches_in_a_log_or_metric_query(store, expr, every):
    doc = _doc({"a": _panel("timeseries", "a", expr, store=store)})
    assert ns.every_name(doc, {"a"}, {}) == ({"a"} if every else set())


@pytest.mark.parametrize("current, every", [("$__all", True), ("shop", False), (["shop", "billing"], False)])
@pytest.mark.parametrize("store, expr", [("prometheus", 'up{namespace=~"$pick"}'), ("loki", '{namespace=~"${pick}"}'),
                                         ("victorialogs", 'namespace:~"^$pick$"')])
def test_a_variable_is_read_as_what_is_chosen(store, expr, current, every):
    values = {"pick": dashboard_plan.variable_value({"kind": "query", "name": "pick", "current": {"value": current}})}
    doc = _doc({"a": _panel("timeseries", "a", expr, store=store)})
    assert ns.every_name(doc, {"a"}, values) == ({"a"} if every else set())


def test_a_variable_that_is_not_known_is_not_read_as_every_namespace():
    values = {"pick": dashboard_plan.variable_value({"kind": "query", "name": "pick"})}
    doc = _doc({"a": _panel("timeseries", "a", 'up{namespace=~"$pick"}')})
    assert ns.every_name(doc, {"a"}, values) == set()


# each reads one namespace: a condition that takes every name stands beside one that names it, or the names are no pattern of all
@pytest.mark.parametrize("store, expr", [
    ("prometheus", 'up{source_namespace="shop", destination_namespace=~".+"}'),
    ("prometheus", 'up{exported_namespace="shop", namespace=~".+"}'),
    ("prometheus", 'up{namespace="shop", namespace=~".+"}'),
    ("prometheus", 'up{namespace="shop"} * on(namespace) group_left(team) kube_namespace_labels{namespace=~".+"}'),
    ("prometheus", 'up{namespace=~".+-.+"}'),
    ("loki", '{namespace="shop"} | json | target_namespace=~".+"'),
    ("tempo", '{ resource.k8s.namespace.name = "shop" && resource.service.namespace =~ ".*" }'),
    ("victorialogs", 'namespace:="shop" target_namespace:~".+"'),
    ("victorialogs", 'namespace:~"-" timeout'),
    ("prometheus", 'up{namespace="shop"} unless on(namespace) up{namespace=~".+"}'),
    ("loki", '{app="web"} | namespace="shop" | target_namespace=~".+"'),
])
def test_a_panel_that_names_its_namespace_beside_a_condition_of_every_name_is_not_marked(store, expr):
    assert ns.every_name(_doc({"a": _panel("timeseries", "a", expr, store=store)}), {"a"}, {}) == set()


@pytest.mark.parametrize("store, expr", [
    ("prometheus", 'sum(up{namespace="shop"}) / sum(up{namespace=~".+"})'),
    ("prometheus", 'up{source_namespace=~".+", destination_namespace=~".*", code="500"}'),
    ("prometheus", 'up{namespace=~".+", namespace!="kube-system"}'),
    ("loki", '{namespace=~".+"} | json | target_namespace="shop"'),
    ("tempo", '{ resource.k8s.namespace.name =~ ".*" && duration > 1s }'),
    ("loki", '{app="web"} | namespace=~".+"'),
    ("prometheus", 'up{namespace=~".+"} unless on(namespace) up{namespace="shop"}'),
    ("prometheus", 'up{namespace=~".+"} or on(namespace) up{namespace="shop"}'),
])
def test_a_selector_whose_every_namespace_condition_takes_every_name_is_marked(store, expr):
    assert ns.every_name(_doc({"a": _panel("timeseries", "a", expr, store=store)}), {"a"}, {}) == {"a"}
