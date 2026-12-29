"""A dashboard of one namespace: a panel that reads every namespace is kept from the card (dashboard_namespace.py)."""
import httpx
import pytest

from app.services.ai import dashboard_builder, dashboard_material, module_ai_tools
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
