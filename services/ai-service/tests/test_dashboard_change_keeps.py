"""What a write of the dashboards builder keeps and refuses: a panel moved to another namespace stays though it answers
nothing there, a unit written by another name is refused with the screens' own, and a rate window that answers nothing
because it is shorter than two collections of its store is written as $__rate_interval."""
import json
import re
from pathlib import Path

import pytest

from app.services.ai import dashboard_builder, dashboard_fill, dashboard_units, features
from app.services.ai import dashboard_plan as plans
from app.services.ai import module_ai_tools
from tests.module_tools_on import forget, modules_on  # noqa: F401
from tests.test_dashboard_builder import (ADMIN, AUTH, SAVED_ID, _doc, _panel, _person, gateway, reads)  # noqa: F401

EMPTY = (200, {"available": True, "results": []})


def _saved(gateway, panels):
    saved = _doc(panels, id=SAVED_ID, version=3, scope={"cluster": "*"})
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"dashboard": saved, "visibility": "shared"})


async def _patch(ops):
    return await dashboard_builder.card(_person(ADMIN), module_ai_tools.get("dashboards_patch"),
                                        {"id": SAVED_ID, "version": 3, "operations": ops}, authorization=AUTH, cluster="c1")


def _replace(pid, expr):
    return {"op": "replace", "path": f"/spec/panels/{pid}/queries/0/expr", "value": expr}


async def test_a_panel_moved_to_a_namespace_with_no_data_stays_and_is_said_empty(modules_on, gateway):
    old = 'sum(container_memory_rss{namespace="quote-desk", container!=""})'
    new = 'sum(container_memory_rss{namespace="ledger-batch", container!=""})'
    _saved(gateway, {"mem": _panel("stat", "Memory", old, unit="bytes")})
    gateway.prom[new] = EMPTY
    made = await _patch([_replace("mem", new)])
    assert made.answer is None, made.answer
    (panel,) = made.plan["panels"]
    assert panel["queries"][0]["check"] == "empty" and "stays" in panel["queries"][0]["message"]
    assert made.plan["problems"] == 0 and "tries" not in panel


@pytest.mark.parametrize("new", [
    'sum(container_memory_rsz{namespace="ledger-batch"})',  # another metric too
    'sum(container_memory_rss{namespace="ledger-batch", pod="a"})',  # another condition too
    'sum(container_memory_rss{k8s_ns_namespace="ledger-batch"})',  # another label
    'sum(container_memory_rss{namespace=~"ledger-batch"})',  # another operator
])
async def test_a_change_of_more_than_the_namespace_is_still_a_problem_when_empty(modules_on, gateway, new):
    _saved(gateway, {"mem": _panel("stat", "Memory", 'sum(container_memory_rss{namespace="quote-desk"})')})
    gateway.prom[new] = EMPTY
    made = await _patch([_replace("mem", new)])
    assert json.loads(made.answer)["status"] == "invalid"


async def test_a_change_of_the_title_alone_keeps_nothing(modules_on, gateway):
    old = 'sum(container_memory_rss{namespace="quote-desk"})'
    _saved(gateway, {"mem": _panel("stat", "Memory", old, unit="bytes")})
    gateway.prom[old] = EMPTY
    made = await _patch([{"op": "replace", "path": "/spec/panels/mem/title", "value": "Desk memory"}])
    assert json.loads(made.answer)["status"] == "invalid"


def _queries(expr, store="prometheus"):
    return {"queries": [{"refId": "A", "store": store, "expr": expr}]}


@pytest.mark.parametrize("old,new,store", [
    ('sum(m{namespace="a"}) by (pod)', 'sum(m{namespace="b"})  by (pod)', "prometheus"),
    ('up{job="j", exported_namespace=~"a|b"}', 'up{job="j", exported_namespace=~"$namespace"}', "prometheus"),
    ('{"k8s.namespace.name"="a", __name__="up"}', '{"k8s.namespace.name"="b", __name__="up"}', "prometheus"),
    ('{namespace="a"} |= "x"', '{namespace="b"} |= "x"', "loki"),
    ('{ resource.k8s.namespace.name = "a" && status = error }', '{ resource.k8s.namespace.name = "b" && status = error }', "tempo"),
    ('namespace:shop AND error', 'namespace:ledger AND error', "victorialogs"),
    ('k8s.namespace.name:="a" error', 'k8s.namespace.name:="b" error', "victorialogs"),
])
def test_only_the_namespace_values_differ(old, new, store):
    assert plans.moved_only(_queries(old, store), _queries(new, store))
    assert not plans.moved_only(_queries(old, store), _queries(old, store))
    assert not plans.moved_only(_queries(old, store), _queries(new + " or y", store))


@pytest.mark.parametrize("old,new", [
    ("sum(namespace_cpu:requests:sum{c=\"c\"})", "sum(namespace_memory:requests:sum{c=\"c\"})"),  # a rule's name
    ('sum(m{pod="x"})', 'sum(m{pod="x", namespace="shop"})'),  # a condition it did not have
    ('sum(m{destination_namespace="a"})', 'sum(m{source_namespace="a"})'),
    ('up{namespace="a"}', 'up{namespace!="a"}'),
    ('{app="a"} |= "namespace=foo"', '{app="a"} |= "namespace=bar"'),  # text of a line filter
    ('up{namespace="a"}', 'up'),
    ('kube_node_labels{label_namespace_team="a"}', 'kube_node_labels{label_namespace_team="b"}'),  # another label
])
def test_anything_else_is_a_change_of_its_own(old, new):
    assert not plans.moved_only(_queries(old), _queries(new))


@pytest.mark.parametrize("unit,same", [("seconds", "s"), ("Milliseconds", "ms"), ("requests/s", "reqps"), ("percentage", "percent"),
                                       ("%", "percent"), ("B/s", "Bps"), ("bytes per second", "Bps"), ("MiB", "mbytes"),
                                       ("Bytes", "bytes"), ("RPS", "reqps"), ("\u03bcs", "µs")])
def test_another_name_of_a_drawn_unit_is_answered_with_that_unit(unit, same):
    (found,) = dashboard_units.problems(_doc({"p": _panel("stat", "P", "up", unit=unit)}))
    assert found["path"] == "/spec/panels/p/fieldDefaults/unit" and f"write {same}." in found["message"]
    assert len(found["message"]) <= plans.MAX_MESSAGE_CHARS


def test_a_word_no_drawn_unit_means_is_left_as_written():
    for unit in ("BPS", "rps", "cores", "pods", "messages", "millicores", "errors/s", "Mb", "M", "H", "D", "S", "ratio", "suffix: jobs", "Bps", "MWatt", "MOhm", "RPM"):
        assert dashboard_units.problems(_doc({"p": _panel("stat", "P", "up", unit=unit)})) == [], unit
    doc = _doc({"p": _panel("stat", "P", "up", unit="seconds")})
    assert dashboard_units.problems(doc, before=doc) == []


def test_the_units_are_the_ones_the_import_keeps_as_drawn():
    source = Path(__file__).parents[2] / "dashboards-service-go/internal/importer/grafana/units.go"
    block = re.search(r"var drawnUnits = keys\((.*?)\)\n", source.read_text(), re.S).group(1)
    assert set(dashboard_units.UNITS) == set(re.findall(r'"([^"]*)"', block)) - {""}


async def test_a_unit_that_is_not_drawn_keeps_the_card_back(modules_on, gateway):
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", "up", unit="seconds")})}, authorization=AUTH, cluster="c1")
    answer = json.loads(made.answer)
    assert answer["status"] == "invalid" and "write s." in answer["problems"][0]["message"]


@pytest.mark.parametrize("every,window,widened", [("1m", "1m", True), ("60s", "90s", True), ("1m", "2m", False), ("15s", "1m", False)])
def test_a_window_shorter_than_two_collections_can_be_widened(every, window, widened):
    doc = _doc({"p": _panel("timeseries", "P", f'sum(rate(jobs_done_total{{queue="[a]"}}[{window}]))')})
    ops, notes = dashboard_fill.fill(doc, scrape={"": every}, wide={("p", "A")})
    expr = plans.apply_patch(doc, ops)["spec"]["panels"]["p"]["queries"][0]["expr"]
    assert ("[$__rate_interval]" in expr) is widened
    assert any(n["code"] == "window_widened" for n in notes) is widened
    # not without the check's say: only an empty answer asks for it
    assert dashboard_fill.window_of({"expr": "sum(increase(jobs_done_total[1m]))", "refId": "A"}, [], {"": "1m"}) is None
    assert not [n for n in dashboard_fill.fill(doc, scrape={"": every})[1] if n["code"] == "window_widened"]


@pytest.mark.parametrize("answers", [True, False])
async def test_the_card_widens_a_window_only_where_the_one_written_answers_nothing(modules_on, gateway, monkeypatch, answers):
    async def found(_k8s, _cluster):
        return {"prometheus": {"enabled": True, "scrapeIntervals": {"": "1m"}}}

    monkeypatch.setattr(features, "fetch_features", found)
    written = "sum(rate(jobs_done_total[1m]))"
    if not answers:
        gateway.prom[written] = EMPTY
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", written, unit="ops")})}, authorization=AUTH, cluster="c1")
    assert made.answer is None, made.answer
    # the code's arguments are there only where it wrote something of its own
    saved = made.args["dashboard"]["spec"]["panels"]["p"]["queries"][0]["expr"] if made.args else written
    sent = [r.url.params["query"] for r in reads(gateway, dashboard_builder.INSTANT_PATH)]
    assert sent[0] == written
    (query,) = made.plan["panels"][0]["queries"]
    assert query["check"] == "ok" and not query.get("message")
    if answers:
        assert saved == written and len(sent) == 1
    else:
        assert saved == "sum(rate(jobs_done_total[$__rate_interval]))" and "[4m0s]" in sent[1]


def test_a_namespace_moved_by_a_variable_is_read_with_each_documents_value():
    def doc(value, expr='up{namespace="$namespace"}'):
        variables = [{"name": "namespace", "kind": "custom", "current": {"text": value, "value": value}}]
        return _doc({"p": _panel("stat", "P", expr)}, variables=variables)

    for new, stays in ((doc("ledger-batch"), True), (doc("ledger-batch", 'up{namespace="$namespace", pod="a"}'), False), (doc("quote-desk"), False)):
        row = plans.Panel("p", "P", "stat", "", [plans.Query("p", "A", "prometheus", "up", check="empty")])
        dashboard_builder._keep_moved([row], new, doc("quote-desk"))
        assert row.queries[0].stays is stays


async def test_a_widened_window_that_does_not_fit_the_change_is_not_shown_as_saved(modules_on, gateway, monkeypatch):
    async def found(_k8s, _cluster):
        return {"prometheus": {"enabled": True, "scrapeIntervals": {"": "1m"}}}

    monkeypatch.setattr(features, "fetch_features", found)
    written = "sum(rate(jobs_done_total[1m]))"
    _saved(gateway, {"p": _panel("stat", "P", "up", unit="ops")})
    gateway.prom[written] = EMPTY
    titles = [{"op": "replace", "path": "/spec/panels/p/title", "value": f"Jobs {n}"} for n in range(dashboard_builder.MAX_OPERATIONS - 1)]
    made = await _patch([_replace("p", written), *titles])
    answer = json.loads(made.answer)
    assert answer["status"] == "invalid" and answer["problems"][0]["expr"] == written
