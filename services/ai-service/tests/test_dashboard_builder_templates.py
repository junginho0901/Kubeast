"""The card of a new dashboard names a template of the dashboards module when the cluster has every metric the template
reads and the dashboard's queries share its metric names (dashboard_builder._templates_plan, template_hints): two reads
as the person (the templates, the cluster's metric names), no model call, and a read that fails leaves the plan as it was."""
import copy
import glob
import json
import os

from app.services.ai import dashboard_builder, module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, SAVED_ID, _doc, _panel, _person, ERRORS, gateway, reads  # noqa: F401
from tests.test_module_ai_tools import WRITER  # noqa: F401

TEMPLATES = [
    {"id": "k8s-nodes", "title": "Kubernetes nodes", "requires": ["node_cpu_seconds_total", "node_load1"]},
    {"id": "k8s-network", "title": "Kubernetes pod network", "requires": ["container_network_receive_bytes_total"]},
    {"id": "service-overview", "title": "Service overview", "requires": ["traces_spanmetrics_calls_total", "traces_spanmetrics_latency_bucket"]},
]


def doc_reading(*exprs):
    d = copy.deepcopy(DOC)
    d["spec"]["panels"] = {f"p{i}": {"kind": "timeseries", "title": f"P{i}", "queries": [{"refId": "A", "store": "prometheus", "expr": e}]} for i, e in enumerate(exprs)}
    d["spec"]["layout"] = {"items": [{"panel": f"p{i}", "x": 0, "y": 8 * i, "w": 12, "h": 8} for i in range(len(exprs))]}
    d["spec"].pop("variables", None)
    return d


async def card(doc, gateway, names, templates=TEMPLATES):
    gateway.answers[("GET", dashboard_builder.TEMPLATES_PATH)] = (200, {"items": templates})
    gateway.answers[("GET", dashboard_builder.METRIC_NAMES_PATH)] = (200, {"available": True, "values": names})
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


NODE_DOC = ("1 - avg(rate(node_cpu_seconds_total{mode=\"idle\"}[5m]))", "node_load1")


async def test_a_dashboard_that_shares_a_template_s_metrics_gets_it_named_on_the_card(modules_on, gateway):
    made = await card(doc_reading(*NODE_DOC), gateway, ["node_cpu_seconds_total", "node_load1", "up"])
    assert made.plan["templates"] == [{"id": "k8s-nodes", "title": "Kubernetes nodes", "shared": ["node_cpu_seconds_total", "node_load1"]}]
    (templates,) = reads(gateway, dashboard_builder.TEMPLATES_PATH)
    (names,) = reads(gateway, dashboard_builder.METRIC_NAMES_PATH)
    assert (templates.url.params["cluster"], names.url.params["cluster"], names.url.params["label"]) == ("c1", "c1", "__name__")
    assert {r.headers["authorization"] for r in (templates, names)} == {AUTH}


async def test_queries_of_a_named_store_offer_no_template_of_the_default_store(modules_on, gateway):
    """A template is drawn from the default store, whose metric names say nothing of a named store's."""
    doc = doc_reading(*NODE_DOC)
    for panel in doc["spec"]["panels"].values():
        panel["queries"][0]["source"] = "second"
    made = await card(doc, gateway, ["node_cpu_seconds_total", "node_load1"])
    assert made.plan and "templates" not in made.plan
    assert not reads(gateway, dashboard_builder.METRIC_NAMES_PATH) and not reads(gateway, dashboard_builder.TEMPLATES_PATH)


async def test_a_new_dashboard_card_makes_exactly_two_template_reads_and_a_change_card_none(modules_on, gateway):
    made = await card(doc_reading(*NODE_DOC), gateway, ["node_cpu_seconds_total", "node_load1"])
    assert made.plan["templates"]
    both = (dashboard_builder.TEMPLATES_PATH, dashboard_builder.METRIC_NAMES_PATH)
    assert sorted(r.url.path for r in gateway.seen if r.url.path in both) == sorted(both)
    gateway.seen.clear()
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"dashboard": _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3), "visibility": "shared"})
    gateway.answers[("GET", dashboard_builder.TEMPLATES_PATH)] = (200, {"items": TEMPLATES})
    gateway.answers[("GET", dashboard_builder.METRIC_NAMES_PATH)] = (200, {"available": True, "values": ["node_cpu_seconds_total", "node_load1"]})
    patched = await dashboard_builder.card(_person(WRITER), module_ai_tools.get("dashboards_patch"),
                                           {"id": SAVED_ID, "version": 3, "operations": [{"op": "replace", "path": "/metadata/title", "value": "Web 2"}]},
                                           authorization=AUTH, cluster="c1")
    assert patched.plan is not None and "templates" not in patched.plan
    assert [r.url.path for r in gateway.seen if r.url.path in both] == []


async def test_a_template_whose_metric_the_cluster_lacks_is_not_named(modules_on, gateway):
    made = await card(doc_reading(*NODE_DOC), gateway, ["node_cpu_seconds_total"])
    assert "templates" not in made.plan


async def test_a_dashboard_that_shares_too_little_is_named_none(modules_on, gateway):
    made = await card(doc_reading("rate(node_cpu_seconds_total[5m])"), gateway, ["node_cpu_seconds_total", "node_load1"])
    assert "templates" not in made.plan, "one shared name of two is below the minimum"
    made = await card(doc_reading("rate(container_network_receive_bytes_total[5m])"), gateway, ["container_network_receive_bytes_total"])
    assert [t["id"] for t in made.plan["templates"]] == ["k8s-network"], "a template that reads one metric needs that one"


async def test_a_failed_read_or_an_unanswered_store_leaves_the_plan_as_it_was(modules_on, gateway):
    gateway.fail.add(dashboard_builder.METRIC_NAMES_PATH)
    made = await card(doc_reading(*NODE_DOC), gateway, ["node_cpu_seconds_total", "node_load1"])
    assert made.answer is None and "templates" not in made.plan
    gateway.fail.clear()
    gateway.answers[("GET", dashboard_builder.TEMPLATES_PATH)] = (200, {"items": TEMPLATES})
    gateway.answers[("GET", dashboard_builder.METRIC_NAMES_PATH)] = (200, {"available": False})
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc_reading(*NODE_DOC)},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert "templates" not in made.plan


def test_at_most_two_templates_are_named_most_shared_first():
    many = [{"id": f"t{i}", "title": f"T{i}", "requires": ["a", "b", "c"][: 2 + (i % 2)]} for i in range(5)]
    got = dashboard_builder.template_hints(many, frozenset("abc"), {"a", "b", "c"})
    assert [h["id"] for h in got] == ["t1", "t3"]
    assert dashboard_builder.template_hints("no", frozenset(), {"a"}) == [] and dashboard_builder.template_hints([], None, {"a"}) == []


def test_the_templates_the_service_ships_are_the_ones_the_hints_know():
    # the hints read the service's own list at run time; this holds the shipped ids to the fixed words a person reads
    here = os.path.dirname(__file__)
    files = glob.glob(os.path.join(here, "..", "..", "dashboards-service-go", "internal", "templates", "files", "*.json"))
    ids = sorted(json.load(open(f))["id"] for f in files)
    assert ids == ["aws-alb", "aws-exporter", "aws-nat", "aws-nlb", "aws-rds", "k8s-app", "k8s-cluster-overview", "k8s-network", "k8s-nodes", "k8s-pod-health", "k8s-workloads", "service-detail", "service-detail-http", "service-detail-otel", "service-overview", "service-overview-otel"]
