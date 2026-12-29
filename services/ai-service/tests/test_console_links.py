"""ai.toolResultDetails in ai-service (app/services/ai/console_links.py): a read tool's result starts with the console
paths of what it names. The paths are relative, on pages the console routes and kinds its drawer opens, and no value a
result or the model's arguments carry can point one at another host. Off, every result is byte for byte what came."""
import json
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services import redact
from app.security import TokenPayload
from app.services.ai import console_links, masked_writes
from app.services.ai.masked_writes import holds_placeholder
from app.services.ai.tool_dispatch import execute_function_with_context
from tests.test_switch_cases import CASES

FRONTEND = Path(__file__).resolve().parents[3] / "frontend" / "src"

ISSUES = json.dumps({
    "namespace": "shop",
    "issues": [
        {"kind": "Pod", "namespace": "shop", "name": "web-7d9f8c6b5-x2k9p", "severity": "critical"},
        {"kind": "Deployment", "namespace": "shop", "name": "web", "severity": "warning"},
        {"kind": "Collector", "namespace": "", "name": "nodes", "severity": "info"},
    ],
})
TIMELINE = json.dumps({
    "namespace": "shop",
    "events": [{"reason": "BackOff", "involved_object": {"kind": "Pod", "name": "web-1", "namespace": "shop"}}],
})
# what the dispatch sends on and what each read answers, for the results that must stay as they came
CALLS = [
    ("issues", {"namespace": "shop"}, ISSUES),
    ("timeline", {"namespace": "shop"}, TIMELINE),
    ("k8s_get_pod_logs", {"namespace": "shop", "pod_name": "web-1", "container": "app"}, "line one\nline two"),
    ("metrics_query", {"promql": "up"}, '{"promql":"up","results":[],"series":0}'),
    ("resource_graph", {"namespace": "shop"}, '{"summary":{"nodes":0},"nodes":[]}'),
    ("alerts_inbox", {"alert_id": "42"}, '{"alerts":[]}'),
]


def _service(result):
    service = SimpleNamespace()
    service.user_role = "admin"
    service.cluster_name = "self"
    service.token = TokenPayload(user_id="u", role="admin", permissions=("*",))
    service._is_tool_allowed = MagicMock(return_value=True)
    service._call_tool_server = AsyncMock(return_value=result)
    service.k8s_service = MagicMock()
    return service


def _ctx():
    return SimpleNamespace(state={}, cache={})


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(console_links.ENV, "true")


@pytest.fixture
def off(monkeypatch):
    monkeypatch.delenv(console_links.ENV, raising=False)


def test_the_switch_is_off_unset(monkeypatch):
    monkeypatch.delenv(console_links.ENV, raising=False)
    assert console_links.enabled() is False


@pytest.mark.parametrize("case", CASES, ids=lambda c: repr(c["value"]))
def test_the_switch_reads_the_one_switch_rule(monkeypatch, case):
    monkeypatch.setenv(console_links.ENV, case["value"])
    assert console_links.enabled() is case["on"]


@pytest.mark.asyncio
@pytest.mark.parametrize("name,args,result", CALLS)
async def test_off_every_result_is_what_came(off, name, args, result):
    service = _service(result)
    out = await execute_function_with_context(service, name, args, _ctx())
    assert out == result


@pytest.mark.asyncio
async def test_on_the_links_come_first_and_the_result_after_them_is_what_came(on):
    service = _service(ISSUES)
    ctx = _ctx()
    out = await execute_function_with_context(service, "issues", {"namespace": "shop"}, ctx)
    assert out.startswith('{"console_links":')
    data = json.loads(out)
    assert {k: v for k, v in data.items() if k != "console_links"} == json.loads(ISSUES)
    assert out.endswith(ISSUES[1:])  # the result's own text, byte for byte
    paths = [link["path"] for link in data["console_links"]["links"]]
    assert paths == [
        "/workloads/pods?cluster=self&detail=Pod/shop/web-7d9f8c6b5-x2k9p",
        "/workloads/deployments?cluster=self&detail=Deployment/shop/web",
    ]
    assert data["console_links"]["links"][0]["for"] == "Pod shop/web-7d9f8c6b5-x2k9p"
    assert "[text](path)" in data["console_links"]["note"]
    assert list(ctx.cache.values()) == [out]  # the cache keeps what the model read


@pytest.mark.asyncio
async def test_on_the_call_names_its_own_objects(on):
    cases = [
        ("k8s_get_pod_logs", {"namespace": "shop", "pod_name": "web-1", "container": "app"}, '{"lines":[]}',
         "/workloads/pods?cluster=self&detail=Pod/shop/web-1"),
        ("logsearch", {"namespace": "shop", "workload_kind": "StatefulSet", "workload_name": "db"}, '{"lines":[]}',
         "/workloads/statefulsets?cluster=self&detail=StatefulSet/shop/db"),
        ("k8s_describe_resource", {"resource_type": "svc", "resource_name": "web", "namespace": "shop"}, '{"x":1}',
         "/network/services?cluster=self&detail=Service/shop/web"),
        ("nodes_log", {"node": "kind-worker"}, '{"entries":[]}', "/cluster/nodes?cluster=self&detail=Node/kind-worker"),
        ("alerts_inbox", {"alert_id": "42"}, '{"alerts":[]}', "/alerts?cluster=self&alert=42"),
        ("resource_graph", {"namespace": "shop"}, '{"nodes":[]}', "/cluster/resource-graph?cluster=self&namespace=shop"),
        ("timeline", {"namespace": "shop"}, TIMELINE, "/workloads/pods?cluster=self&detail=Pod/shop/web-1"),
    ]
    for name, args, result, path in cases:
        out = await execute_function_with_context(_service(result), name, args, _ctx())
        assert path in [link["path"] for link in json.loads(out)["console_links"]["links"]], name


@pytest.mark.asyncio
async def test_on_a_result_that_is_not_an_object_or_names_nothing_stays_as_it_came(on):
    for name, args, result in [
        ("k8s_get_pod_logs", {"namespace": "shop", "pod_name": "web-1", "container": "app"}, "line one\nline two"),
        ("metrics_query", {"promql": "up"}, '{"promql":"up","results":[],"series":0}'),
        ("k8s_get_resources", {"resource_type": "pods", "namespace": "shop"}, "[1, 2]"),
        ("metrics_query", {"promql": "up"}, "{not json"),
    ]:
        assert await execute_function_with_context(_service(result), name, args, _ctx()) == result


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [
    {"status": "not_found", "reason": "pods \"web-1\" not found"},
    {"status": "unavailable", "feature": "prometheus"},
    {"status": "forbidden", "reason": "no"},
    {"error": "boom"},
])
async def test_on_a_result_with_a_status_or_an_error_gets_no_links(on, answer):
    refusal = json.dumps(answer)
    out = await execute_function_with_context(_service(refusal), "k8s_describe_resource",
                                              {"resource_type": "pod", "resource_name": "web-1", "namespace": "shop"}, _ctx())
    assert out == refusal


@pytest.mark.parametrize("namespace,name", [
    ("shop", "//other.example.com"),
    ("shop", "https://other.example.com/x"),
    ("shop", "web/../../admin"),
    ("shop", "Web"),
    ("shop", "web?x=1"),
    ("shop", "web#x"),
    ("shop", "web 1"),
    ("shop", "a" * 254),
    ("..", "web"),
    ("shop/x", "web"),
    ("", "web"),
])
def test_a_name_outside_kubernetes_rules_gets_no_link(namespace, name):
    assert console_links.object_path("self", "Pod", namespace, name) is None


def test_a_cluster_or_alert_id_outside_the_rules_gets_no_link():
    assert console_links.object_path("//x", "Pod", "shop", "web") is None
    assert console_links.object_path("a b", "Pod", "shop", "web") is None
    links = console_links.links_for("alerts_inbox", {"alert_id": "//other.example.com"}, {}, "self")
    assert links == []
    assert console_links.links_for("resource_graph", {"namespace": "Shop"}, {}, "self") == []


def test_a_kind_with_no_page_gets_no_link():
    for kind in ("Secret", "Collector", "Widget", None, "pod"):
        assert console_links.object_path("self", kind, "shop", "web") is None


def test_every_link_is_a_path_on_the_console():
    data = json.loads(ISSUES)
    data["issues"] += [{"kind": k, "namespace": "shop", "name": "x"} for k in console_links.LIST_PAGES]
    links = console_links.links_for("issues", {"namespace": "shop", "node": "n1", "alert_id": "7"}, data, "self")
    assert links
    for link in links:
        path = link["path"]
        assert path.startswith("/") and not path.startswith("//") and "\\" not in path and "://" not in path
        assert re.match(r"^/[a-z/-]+\?[A-Za-z0-9=&%/._-]+$", path), path


def test_at_most_eight_links_each_once():
    data = {"items": [{"kind": "Pod", "namespace": "shop", "name": f"web-{i}"} for i in range(30)]
            + [{"kind": "Pod", "namespace": "shop", "name": "web-0"}]}
    links = console_links.links_for("k8s_get_resources", {"resource_type": "pods"}, data, "self")
    assert len(links) == console_links.MAX_LINKS
    assert len({link["path"] for link in links}) == len(links)


def test_rows_without_a_kind_take_the_calls_resource_type():
    data = {"items": [{"namespace": "shop", "name": "web-0"}]}
    links = console_links.links_for("k8s_get_resources", {"resource_type": "pods", "namespace": "shop"}, data, "self")
    assert [link["path"] for link in links] == ["/workloads/pods?cluster=self&detail=Pod/shop/web-0"]


def test_an_empty_object_takes_the_block_alone():
    out = console_links.with_links("{}", [{"for": "Pod shop/web", "path": "/workloads/pods?cluster=self&detail=Pod/shop/web"}])
    assert json.loads(out)["console_links"]["links"][0]["for"] == "Pod shop/web"


def test_the_pages_are_routes_of_the_console_and_the_kinds_open_a_drawer():
    """Held to frontend/src: each page is a route of the console module's contract, which App.tsx serves through the
    module registry, and each kind one the drawer draws (by name or by its set)."""
    contract = (FRONTEND / "modules" / "console" / "contract.ts").read_text(encoding="utf-8")
    routes = set(re.findall(r"\{ path: '([^'*:]+)', page: ", contract))
    assert len(routes) > 70, len(routes)
    pages = set(console_links.LIST_PAGES.values()) | {console_links.ALERTS_PAGE, console_links.GRAPH_PAGE}
    for page in pages:
        assert page.lstrip("/") in routes, page
    drawer = (FRONTEND / "components" / "ResourceDetailDrawer.tsx").read_text(encoding="utf-8")
    sets = (FRONTEND / "components" / "resource-detail" / "utils.ts").read_text(encoding="utf-8")
    drawn = set(re.findall(r"kind === '([A-Za-z]+)'", drawer))
    for name in ("WORKLOAD_KINDS", "NETWORK_KINDS", "CONFIG_STORAGE_KINDS"):
        listed = re.search(name + r" = new Set\(\[([^\]]*)\]\)", sets)
        assert listed, name
        drawn |= set(re.findall(r"'([A-Za-z]+)'", listed.group(1)))
    assert set(console_links.LIST_PAGES) <= drawn, set(console_links.LIST_PAGES) - drawn
    param = (FRONTEND / "components" / "ResourceDetailProvider.tsx").read_text(encoding="utf-8")
    assert "const DETAIL = 'detail'" in param


def test_a_result_longer_than_is_read_stays_as_it_came(monkeypatch, on):
    monkeypatch.setattr(console_links, "MAX_PARSE_CHARS", 10)
    assert console_links.add("issues", {"namespace": "shop", "pod": "web"}, ISSUES, "self") == ISSUES


def test_a_summed_range_result_keeps_what_tool_server_said_of_the_cut_and_the_window():
    """The chat reads a long or charted range result as charts.for_model's summary: the details go on with it, and a
    result without them is summed up as before."""
    from app.services.ai import charts

    result = {"promql": "x", "range": True, "start": "s", "end": "e", "step_seconds": 15,
              "results": [{"metric": {"pod": "a"}, "points": [{"t": 1, "v": 1.0}, {"t": 2, "v": 2.0}]}]}
    before = charts.for_model(charts.chart_from_result({"chart": True}, json.dumps(result)))
    assert "result_details" not in charts.chart_from_result({"chart": True}, json.dumps(result))
    detailed = dict(result, cut="100 of 340 series", default_window="No window was given (since): the last 1h was read (the default).")
    chart = charts.chart_from_result({"chart": True}, json.dumps(detailed))
    summary = json.loads(charts.for_model(chart))
    assert summary["cut"] == "100 of 340 series" and summary["default_window"].startswith("No window")
    assert {k: v for k, v in summary.items() if k not in ("cut", "default_window")} == json.loads(before)


# ---- "Open in Explore": the query a metric, log or trace read ran, beside the call (explore_links) ----

HREF_CASES = json.loads((FRONTEND / "utils" / "exploreHref.cases.json").read_text(encoding="utf-8"))["cases"]
NOW = 1_796_800_000_000
CLUSTER = "kind-a"
FEATURES = {
    "modules": {"enabled": ["console", "dashboards"]},
    "prometheus": {"enabled": True},
    "logSearch": {"enabled": True, "clusters": [CLUSTER], "backend": "loki"},
    "traceStore": {"enabled": True, "clusters": [CLUSTER], "backend": "tempo"},
}
READ = json.dumps({"results": [], "series": 0})


class Token:
    def __init__(self, *held):
        self.held = set(held)

    def has_permission_for_cluster(self, perm, cluster):
        return perm in self.held and cluster == CLUSTER


OPENER = Token(console_links.EXPLORE_PERMISSION, console_links.POD_READ_PERMISSION)


def links(features=FEATURES, token=OPENER, name="metrics_query", args=None, result=READ, cluster=CLUSTER, viewer=True):
    args = {"promql": "up"} if args is None else args
    return console_links.explore_links_of(features, token, cluster, name, args, result, NOW, viewer=viewer)


@pytest.mark.parametrize("case", HREF_CASES, ids=lambda c: c["name"])
def test_the_address_is_the_one_the_frontend_writes(case):
    q = case["query"]
    assert console_links.explore_path(q["store"], q["expr"], q["kind"], q["from"], q["to"], q.get("cluster", ""), q.get("namespace", ""), q.get("source", "")) == case["href"]


def test_each_read_tool_links_its_own_query_window_cluster_and_store():
    day = NOW - 86_400_000
    cases = [
        ("metrics_query", {"promql": "sum(up)", "since": "6h", "range": True},("prometheus", "sum(up)", "timeseries", NOW - 21_600_000, NOW)),
        ("logs_query", {"logql": '{app="web"} |= "x"'}, ("loki", '{app="web"} |= "x"', "logs", NOW - 3_600_000, NOW)),
        ("traces_search", {"traceql": "{ status = error }", "since_time": "24h"}, ("tempo", "{ status = error }", "traces", day, NOW)),
        ("traces_metrics", {"traceql": "{ } | rate()", "since": "30m"}, ("tempo", "{ } | rate()", "timeseries", NOW - 1_800_000, NOW)),
        ("traces_compare", {"traceql": "{ kind = server }"}, ("tempo", "{ kind = server }", "traces", NOW - 3_600_000, NOW)),
        ("traces_get", {"trace_id": "AB12" * 8}, ("tempo", "ab12" * 8, "traces", NOW - 3_600_000, NOW)),
    ]
    for name, args, (store, expr, kind, start, end) in cases:
        found = links(name=name, args=args)
        assert found == [{"store": store, "query": expr, "path": console_links.explore_path(store, expr, kind, start, end, CLUSTER)}], name


def test_a_read_run_again_under_the_stores_own_label_links_what_was_run():
    ran = '{k8s_namespace_name="depot"}'
    said = json.dumps({"namespace_label_note": "run again", "logql": ran, "start": "2026-12-09T09:00:00Z", "end": "2026-12-09T11:00:00Z"})
    assert [f["query"] for f in links(name="logs_query", args={"logql": '{namespace="depot"}'}, result=said)] == [ran]


# What the model reads holds a placeholder in place of a masked value, and so does the query of a read run again (it is
# taken from that text) and a query the model wrote from it. An address of those letters would open another query, so the
# address holds no query; the entry stays, for the screen to draw the saved values by.
@pytest.mark.parametrize("name, arg", [("logs_query", "logql"), ("metrics_query", "promql"), ("traces_search", "traceql"), ("traces_metrics", "traceql")])
@pytest.mark.parametrize("held", ["<REDACTED:password>", "<EMAIL_1>", "<PHONE_2>"])
def test_the_address_of_a_query_holding_a_placeholder_holds_no_query(name, arg, held):
    [found] = links(name=name, args={arg: f'x{{a="{held}"}}'})
    assert found["query"] == f'x{{a="{held}"}}'
    assert "&expr=&" in found["path"]


def test_a_read_run_again_whose_query_comes_back_masked_is_in_no_address():
    ran = '{k8s_namespace_name="depot"} |= "postgres://app:s3cretpass@db"'
    said = redact.redact_text(json.dumps({"namespace_label_note": "run again", "logql": ran}), redact.Options(enabled=True, pii=True))[0]
    assert "s3cretpass" not in said and "<REDACTED:" in said
    [found] = links(name="logs_query", args={"logql": ran.replace("k8s_namespace_name", "namespace")}, result=said)
    assert "&expr=&" in found["path"] and "s3cretpass" not in json.dumps(found)


MASK_CASES = json.loads((FRONTEND / "utils" / "maskPlaceholder.cases.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", MASK_CASES, ids=lambda c: c["text"])
def test_the_screen_and_the_server_read_the_same_placeholders(case):
    assert holds_placeholder(case["text"]) is case["held"]


def test_the_screens_placeholder_rule_is_the_servers():
    written = (FRONTEND / "utils" / "exploreLinks.ts").read_text(encoding="utf-8")
    assert f"const MASKED_PLACEHOLDER = /{masked_writes._NUMBERED_PLACEHOLDER.pattern}/\n" in written
    held = " ".join(c["text"] for c in MASK_CASES if c["held"])
    assert all(f"<{kind}_" in held for kind in redact.NUMBERED_KINDS.values())


def test_a_fixed_window_keeps_its_two_times():
    found = links(name="logs_query", args={"logql": "{a=\"b\"}", "since_time": "2026-12-09T10:00:00Z", "until_time": "2026-12-09T10:05:00+00:00"})
    assert "from=1796810400000&to=1796810700000" in found[0]["path"]


def test_a_range_read_is_linked_over_the_window_tool_server_says_it_read():
    # tool-server's own `start` and `end` stand whatever the arguments were: here 2h back, though the call said 6h
    said = json.dumps({"results": [], "range": True, "start": "2026-12-09T09:00:00Z", "end": "2026-12-09T11:00:00+00:00"})
    found = links(args={"promql": "up", "range": True, "since": "6h"}, result=said)
    assert "from=1796806800000&to=1796814000000" in found[0]["path"]
    found = links(name="logs_query", args={"logql": "{a=\"b\"}"}, result=said)
    assert "from=1796806800000&to=1796814000000" in found[0]["path"]
    # an instant query and a trace read by ID keep the window the call gives, not the answer's times
    one_value = json.dumps({**json.loads(said), "range": False})
    assert f"to={NOW}" in links(args={"promql": "up"}, result=one_value)[0]["path"]
    # and the answer says which of the two it was, whatever the arguments asked: since alone can be read as one value
    assert f"to={NOW}" in links(args={"promql": "up", "since": "24h"}, result=one_value)[0]["path"]
    assert f"to={NOW}" in links(name="traces_get", args={"trace_id": "AB12" * 8}, result=said)[0]["path"]
    # until_time alone ends the window there, as tool-server's promWindow reads it, and since goes back from it
    assert "from=1796716800000&to=1796724000000" in links(args={"promql": "up", "until_time": "2026-12-08T10:00:00Z", "since": "2h"})[0]["path"]
    found = links(name="logs_query", args={"logql": "{a=\"b\"}", "until_time": "2026-12-09T10:00:00Z", "since": "30m"})
    assert "from=1796808600000&to=1796810400000" in found[0]["path"]


def test_a_victorialogs_store_is_the_stores_name_in_the_address():
    features = {**FEATURES, "logSearch": {**FEATURES["logSearch"], "backend": "victorialogs"}}
    found = links(features=features, name="logs_query", args={"logql": "{k8s.pod.name=\"p\"} error"})
    assert found[0]["store"] == "victorialogs" and found[0]["path"].startswith("/explore?store=victorialogs&")


def test_a_jaeger_trace_store_is_explored_as_tempo_is():
    features = {**FEATURES, "traceStore": {**FEATURES["traceStore"], "backend": "jaeger"}}
    found = links(features=features, name="traces_search", args={"traceql": '{ resource.service.name = "cart" }'})
    assert found[0]["store"] == "tempo"


def test_a_trace_read_links_to_the_store_it_was_read_from():
    for name, args in (("traces_search", {"traceql": "{ }", "source": "tempo-b"}), ("traces_get", {"trace_id": "ab"}), ("traces_metrics", {"traceql": "{ } | rate()"})):
        said = json.dumps({"trace_store": "tempo-b", "traces": []})
        assert links(name=name, args=args, result=said)[0]["path"].endswith("&source=tempo-b"), name
        assert "source=" not in links(name=name, args={k: v for k, v in args.items() if k != "source"})[0]["path"], name


# the conditions of the link: each of them alone takes it away

def test_with_the_dashboards_module_off_there_is_no_link():
    assert links()
    for modules in ({"enabled": ["console"]}, {"enabled": []}, {}, None, {"enabled": "dashboards"}):
        assert links(features={**FEATURES, "modules": modules}) == []
    assert links(features={k: v for k, v in FEATURES.items() if k != "modules"}) == []
    assert links(features=None) == []


def test_without_the_permission_to_open_explore_on_the_cluster_there_is_no_link():
    assert links(token=Token()) == []
    assert links(token=Token("resource.prometheus.read")) == []
    assert links(token=None) == []
    assert links(token=Token(console_links.EXPLORE_PERMISSION), cluster="other") == []


def test_only_a_store_registered_for_the_cluster_is_linked():
    assert links(features={**FEATURES, "prometheus": {"enabled": False}}) == []
    assert links(features={**FEATURES, "logSearch": {**FEATURES["logSearch"], "clusters": ["other"]}}, name="logs_query", args={"logql": "{a=\"b\"}"}) == []
    assert links(features={**FEATURES, "logSearch": {**FEATURES["logSearch"], "enabled": False}}, name="logs_query", args={"logql": "{a=\"b\"}"}) == []
    assert links(features={**FEATURES, "traceStore": {**FEATURES["traceStore"], "clusters": []}}, name="traces_search", args={"traceql": "{ }"}) == []
    assert links(features={k: v for k, v in FEATURES.items() if k != "traceStore"}, name="traces_get", args={"trace_id": "ab"}) == []


@pytest.mark.parametrize("answer", ['{"status":"unavailable"}', '{"status":"forbidden"}', '{"error":"boom"}', "not json", "[1]", None])
def test_a_read_that_answered_nothing_has_no_link(answer):
    assert links(result=answer) == []


def test_a_query_or_window_that_cannot_be_read_exactly_has_no_link():
    assert links(args={}) == []
    assert links(args={"promql": "  "}) == []
    assert links(args={"promql": "up", "range": True, "since": "yesterday"}) == []
    assert links(args={"promql": "up", "since_time": "soon"}) == []
    assert links(args={"promql": "up", "since_time": "2026-12-09T10:00:00Z", "until_time": "2026-12-09T09:00:00Z"}) == []
    assert links(args={"promql": "x" * (console_links.EXPLORE_EXPR_MAX + 1)}) == []
    assert links(name="traces_get", args={"trace_id": "not-hex"}) == []
    assert links(cluster="//x") == []


def test_other_tools_have_no_explore_link():
    for name in ("metrics_labels", "logs_labels", "logsearch", "traces_tags", "k8s_get_pod_logs", "issues"):
        assert links(name=name, args={"promql": "up", "logql": "{a=\"b\"}"}) == []


def test_the_link_is_a_path_on_the_console_whatever_the_query_holds():
    for expr in ("//evil.example.com", "https://evil.example.com/x", "up\r\nLocation: http://x", "\\\\x"):
        path = links(args={"promql": expr})[0]["path"]
        assert re.match(r"^/explore\?store=prometheus&expr=[A-Za-z0-9*._%+-]*&kind=timeseries&from=\d+&to=\d+&cluster=kind-a$", path), path


@pytest.mark.asyncio
async def test_the_service_gives_its_cluster_token_and_features(monkeypatch):
    from app.services.ai import features as features_mod
    seen = []

    async def fetch(k8s, cluster):
        seen.append(cluster)
        return FEATURES

    monkeypatch.setattr(features_mod, "fetch_features", fetch)
    service = SimpleNamespace(cluster_name=CLUSTER, token=OPENER, k8s_service=object())
    found = await console_links.explore_links(service, "metrics_query", {"promql": "up"}, READ)
    assert [f["store"] for f in found] == ["prometheus"] and seen == [CLUSTER]
    assert await console_links.explore_links(SimpleNamespace(cluster_name=CLUSTER, token=Token(), k8s_service=object()), "metrics_query", {"promql": "up"}, READ) == []
    assert await console_links.explore_links(SimpleNamespace(cluster_name="", token=OPENER, k8s_service=object()), "metrics_query", {"promql": "up"}, READ) == []
    assert await console_links.explore_links(service, "issues", {}, READ) == []


def test_an_instant_query_is_linked_at_the_call_not_over_a_window_it_ignored():
    for args in ({"promql": "up"}, {"promql": "up", "range": False}):
        path = links(args=args)[0]["path"]
        assert f"from={NOW - console_links.INSTANT_WINDOW_MS}&to={NOW}" in path, args
    for args in ({"promql": "up", "range": True}, {"promql": "up", "chart": True}, {"promql": "up", "since": "6h"},
                 {"promql": "up", "since_time": "2h"}):
        assert f"from={NOW - console_links.INSTANT_WINDOW_MS}&" not in links(args=args)[0]["path"], args


def test_a_window_past_what_the_tools_read_has_no_link():
    assert links(args={"promql": "up", "range": True, "since": "168h"})
    assert links(args={"promql": "up", "range": True, "since": "169h"}) == []
    assert links(args={"promql": "up", "range": True, "since": "999999w"}) == []
    assert links(name="logs_query", args={"logql": "{a=\"b\"}", "since_time": "30d"}) == []


def limited_to(*namespaces, cluster=CLUSTER, held=(console_links.EXPLORE_PERMISSION, console_links.POD_READ_PERMISSION)):
    token = Token(*held)
    token.namespaces = {cluster: tuple(namespaces)}
    return token


def test_a_log_or_trace_read_of_one_namespace_links_with_that_namespace():
    for name, arg, store in (("logs_query", "logql", "loki"), ("traces_search", "traceql", "tempo"), ("traces_metrics", "traceql", "tempo"), ("traces_compare", "traceql", "tempo")):
        found = links(name=name, args={arg: "{a=\"b\"}", "namespace": "shop-2"})
        assert [(f["store"], f["namespace"]) for f in found] == [(store, "shop-2")], name
        assert found[0]["path"].endswith(f"&cluster={CLUSTER}&namespace=shop-2"), name
    found = links(name="traces_get", args={"trace_id": "AB12" * 8, "namespace": "shop"})
    assert found[0]["namespace"] == "shop" and found[0]["path"].endswith("&namespace=shop")
    assert "namespace" not in links(name="logs_query", args={"logql": "{a=\"b\"}", "namespace": ""})[0]


def test_a_metrics_read_of_one_namespace_a_name_that_is_no_namespace_or_a_limited_grant_without_one_has_no_link():
    # a metrics query's address cannot carry a namespace, and the pool does not read a limited grant (namespaceScope is off)
    assert links(args={"promql": "up", "namespace": "shop"}) == []
    for bad in ("Shop", "a/b", "a b", "-a", "a" * 64, "a.b", "sh\nop"):
        assert links(name="logs_query", args={"logql": "{a=\"b\"}", "namespace": bad}) == [], bad
    assert links(token=limited_to("shop")) == []  # a metrics read
    assert links(name="logs_query", args={"logql": "{a=\"b\"}"}, token=limited_to("shop")) == []  # no namespace named
    assert links(token=limited_to("shop", cluster="other"))  # a grant on another cluster does not limit this one


def test_a_grant_limited_to_namespaces_gets_only_the_links_of_its_own_namespaces():
    args = {"logql": "{a=\"b\"}", "namespace": "shop"}
    assert [f["namespace"] for f in links(name="logs_query", args=args, token=limited_to("shop", "web"))] == ["shop"]
    assert links(name="logs_query", args=args, token=limited_to("web")) == []
    assert links(name="logs_query", args=args, token=limited_to("Shop")) == []
    assert links(name="traces_search", args={"traceql": "{ }", "namespace": "shop"}, token=limited_to("shop"))


def test_a_log_or_trace_link_needs_pod_read_and_a_metrics_link_does_not():
    dashboards_only = Token(console_links.EXPLORE_PERMISSION)
    assert links(token=dashboards_only)  # metrics
    assert links(name="logs_query", args={"logql": "{a=\"b\"}"}, token=dashboards_only) == []
    assert links(name="traces_search", args={"traceql": "{ }"}, token=dashboards_only) == []
    assert links(name="logs_query", args={"logql": "{a=\"b\"}"}, token=Token(console_links.POD_READ_PERMISSION)) == []


def test_an_investigations_links_are_made_for_no_person_and_checked_when_one_reads_the_report():
    # the investigator's own grant (auth-service InvestigatorPermissions) holds no dashboard permission
    investigator = SimpleNamespace(has_permission_for_cluster=lambda perm, cluster: perm in ("ai.tool.metrics_query", "resource.objects.read"))
    made = links(token=investigator, viewer=False)
    assert [m["store"] for m in made] == ["prometheus"]
    assert links(token=investigator) == []  # a chat asks the person
    assert links(token=investigator, viewer=False, features={**FEATURES, "modules": {"enabled": ["console"]}}) == []
    assert links(token=investigator, viewer=False, features={**FEATURES, "prometheus": {"enabled": False}}) == []
    assert links(token=investigator, viewer=False, args={"promql": "up", "namespace": "shop"}) == []
    assert console_links.links_of_viewer(made, OPENER, CLUSTER, ["dashboards"]) == made
    assert console_links.links_of_viewer(made, Token(), CLUSTER, ["dashboards"]) == []  # no grant
    assert console_links.links_of_viewer(made, OPENER, CLUSTER, []) == []  # the module is off now
    assert console_links.links_of_viewer(made, OPENER, "other", ["dashboards"]) == []
    assert console_links.links_of_viewer(made, limited_to("shop"), CLUSTER, ["dashboards"]) == []  # a metrics link, a limited grant
    assert console_links.links_of_viewer(None, OPENER, CLUSTER, ["dashboards"]) == []


def test_an_investigations_log_links_name_the_alerts_namespace_and_are_checked_for_each_reader():
    # the investigator's token is limited to the alert's namespace, yet its links are made (the reader is checked later)
    investigator = limited_to("shop", held=("ai.tool.logs_query", "resource.objects.read", "resource.pod.read"))
    made = links(token=investigator, viewer=False, name="logs_query", args={"logql": "{a=\"b\"}", "namespace": "shop"})
    assert [m["namespace"] for m in made] == ["shop"]
    on = ["dashboards"]
    assert console_links.links_of_viewer(made, OPENER, CLUSTER, on) == made  # the whole cluster
    assert console_links.links_of_viewer(made, limited_to("shop"), CLUSTER, on) == made  # a grant that holds the namespace
    assert console_links.links_of_viewer(made, limited_to("web"), CLUSTER, on) == []  # another namespace
    assert console_links.links_of_viewer(made, Token(console_links.EXPLORE_PERMISSION), CLUSTER, on) == []  # no pod read (G9)
    assert console_links.links_of_viewer(made, OPENER, CLUSTER, []) == []
    old = [{k: v for k, v in made[0].items() if k != "namespace"}]  # saved before links carried a namespace
    assert console_links.links_of_viewer(old, OPENER, CLUSTER, on) == old
    assert console_links.links_of_viewer(old, limited_to("shop"), CLUSTER, on) == []
