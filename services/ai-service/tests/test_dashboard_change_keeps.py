"""What a write of the dashboards builder keeps and refuses: a panel moved to another namespace stays though it answers
nothing there, a unit the screens do not draw is refused with the close ones, and a rate window shorter than two
collections of its store is written as $__rate_interval."""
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
])
async def test_a_change_of_more_than_the_namespace_is_still_a_problem_when_empty(modules_on, gateway, new):
    _saved(gateway, {"mem": _panel("stat", "Memory", 'sum(container_memory_rss{namespace="quote-desk"})')})
    gateway.prom[new] = EMPTY
    made = await _patch([_replace("mem", new)])
    assert json.loads(made.answer)["status"] == "invalid"


@pytest.mark.parametrize("old,new", [
    ('{namespace="a"} |= "x"', '{namespace="b"} |= "x"'),
    ('{ resource.k8s.namespace.name = "a" && status = error }', '{ resource.k8s.namespace.name = "b" && status = error }'),
    ('up{job="j", namespace=~"a|b"}', 'up{job="j"}'),
    ('namespace:shop AND error', 'namespace:="ledger" AND error'),
])
def test_the_languages_read_the_same_but_for_the_namespace(old, new):
    assert plans.but_for_namespace(old) == plans.but_for_namespace(new)
    assert plans.but_for_namespace(old) != plans.but_for_namespace(new + " AND y")


@pytest.mark.parametrize("unit,close", [("seconds", "s"), ("Milliseconds", "ms"), ("requests/s", "reqps"), ("percentage", "percent"),
                                        ("byte", "bytes"), ("cores", None)])
def test_a_unit_the_screens_do_not_draw_is_answered_with_the_close_ones(unit, close):
    found = dashboard_units.problems(_doc({"p": _panel("stat", "P", "up", unit=unit)}))
    assert len(found) == 1 and found[0]["path"] == "/spec/panels/p/fieldDefaults/unit"
    if close:
        assert close in dashboard_units.nearest(unit)


def test_the_units_of_a_panel_that_had_them_and_words_of_ones_own_pass():
    doc = _doc({"p": _panel("stat", "P", "up", unit="cores"), "q": _panel("stat", "Q", "up", unit="suffix: jobs")})
    assert [f["path"] for f in dashboard_units.problems(doc)] == ["/spec/panels/p/fieldDefaults/unit"]
    assert dashboard_units.problems(doc, before=doc) == []


def test_the_units_are_the_ones_the_import_keeps_as_drawn():
    source = Path(__file__).parents[2] / "dashboards-service-go/internal/importer/grafana/importer.go"
    block = re.search(r"var drawnUnits = keys\((.*?)\)\n", source.read_text(), re.S).group(1)
    assert set(dashboard_units.UNITS) == set(re.findall(r'"([^"]*)"', block)) - {""}


async def test_a_unit_that_is_not_drawn_keeps_the_card_back(modules_on, gateway):
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", "up", unit="seconds")})}, authorization=AUTH, cluster="c1")
    answer = json.loads(made.answer)
    assert answer["status"] == "invalid" and "Closest: s" in answer["problems"][0]["message"]


@pytest.mark.parametrize("every,window,widened", [("1m", "1m", True), ("60s", "90s", True), ("1m", "2m", False), ("15s", "1m", False)])
def test_a_window_shorter_than_two_collections_is_widened(every, window, widened):
    doc = _doc({"p": _panel("timeseries", "P", f'sum(rate(jobs_done_total{{queue="[a]"}}[{window}]))')})
    ops, notes = dashboard_fill.fill(doc, scrape={"": every})
    expr = plans.apply_patch(doc, ops)["spec"]["panels"]["p"]["queries"][0]["expr"]
    assert ("[$__rate_interval]" in expr) is widened
    assert any(n["code"] == "window_widened" for n in notes) is widened


async def test_the_card_holds_and_reads_the_widened_window(modules_on, gateway, monkeypatch):
    async def found(_k8s, _cluster):
        return {"prometheus": {"enabled": True, "scrapeIntervals": {"": "1m"}}}

    monkeypatch.setattr(features, "fetch_features", found)
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", "sum(rate(jobs_done_total[1m]))", unit="ops")})},
                                        authorization=AUTH, cluster="c1")
    assert made.answer is None, made.answer
    saved = made.args["dashboard"]["spec"]["panels"]["p"]["queries"][0]
    assert saved["expr"] == "sum(rate(jobs_done_total[$__rate_interval]))"
    assert "[4m0s]" in reads(gateway, dashboard_builder.INSTANT_PATH)[0].url.params["query"]
