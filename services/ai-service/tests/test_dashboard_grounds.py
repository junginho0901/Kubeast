"""dashboard_grounds: a threshold with no ground is removed and said."""
import copy

import pytest

from app.services.ai import dashboard_grounds as grounds
from app.services.ai import dashboard_plan as plans


def doc(unit, *values, expr="x", mode="absolute"):
    steps = [{"color": "state-ok"}] + [{"value": v, "color": "state-crit"} for v in values]
    return {"spec": {"panels": {"p": {"kind": "stat", "queries": [{"refId": "A", "expr": expr}],
                                      "fieldDefaults": {"unit": unit, "thresholds": {"mode": mode, "steps": steps}}}}}}


def left(document, **kw):
    held = copy.deepcopy(document)
    ops, notes = grounds.ground(document, **kw)
    assert document == held
    out = plans.apply_patch(document, ops)["spec"]["panels"]["p"]["fieldDefaults"].get("thresholds")
    values = [s["value"] for s in out["steps"] if "value" in s] if out else []
    dropped = [v for n in notes for v in n["before"]]
    return values, dropped


def test_a_number_nobody_gave_is_removed_and_said():
    ops, notes = grounds.ground(doc("percent", 80, 90))
    assert ops == [{"op": "remove", "path": "/spec/panels/p/fieldDefaults/thresholds"}]
    assert notes == [{"code": "threshold_removed", "why": "no_ground", "panel": "p", "before": [80, 90]}]


@pytest.mark.parametrize("unit,value,words", [
    ("percent", 80, "turn red over 80%"), ("percentunit", 0.8, "80% 넘으면 빨갛게"), ("percentunit", 0.8, "warn at 80"),
    ("s", 0.5, "500ms 넘으면"), ("ms", 500, "over 0.5 seconds"), ("s", 300, "5분 넘게"), ("bytes", 536870912, "above 512 MiB"),
    ("decbytes", 2e9, "2GB 넘으면"), ("short", 1000, "over 1,000 requests"), ("short", 2000, "2천 개"), ("reqps", 100, "100 넘으면"), ("short", 1, "1일 때 빨갛게"),
])
def test_a_number_the_person_said_stays_in_any_unit(unit, value, words):
    assert left(doc(unit, value), said=[words]) == ([value], [])


@pytest.mark.parametrize("unit,value,words", [
    ("short", 99, "p99 latency of http_5xx"), ("short", 6, "the last 6 hours"), ("s", 80, "80% 넘으면"),
    ("bytes", 500, "500ms"),
])
def test_a_number_that_is_something_else_is_never_kept_without_a_word(unit, value, words):
    _ops, notes = grounds.ground(doc(unit, value, expr="y"), said=[words])
    assert [(n["code"], n["before"]) for n in notes] == [("threshold_unsure", [value])]


def test_the_same_panel_of_the_base_or_the_template():
    was = doc("percentunit", 0.8, 0.9)["spec"]["panels"]
    assert left(doc("percentunit", 0.8, 0.9, 0.95), before=was) == ([0.8, 0.9], [0.95])
    assert left(doc("percent", 80), before=was) == ([80], [])  # the same number in the panel's new unit
    assert left(doc("s", 0.8), before=was) == ([], [0.8])


@pytest.mark.parametrize("unit,value,expr,stays", [
    ("short", 1, "count(kube_node_spec_unschedulable == 1)", True),
    ("short", 1, "sum by (pod) (changes(x[5m]))", True),
    ("short", 1, "node_load1", False),
    ("percentunit", 1, "sum(u) / sum(kube_pod_container_resource_limits)", True),
    ("percent", 100, "100 * a / on (node) kube_node_status_allocatable", True),
    ("percentunit", 1, 'node_filesystem_avail_bytes{mountpoint="/limit"} / node_filesystem_size_bytes', False),
    ("percentunit", 0.9, "a / b_limit_bytes", False),
])
def test_what_the_kind_of_value_gives(unit, value, expr, stays):
    assert left(doc(unit, value, expr=expr))[0] == ([value] if stays else [])


def test_an_alert_rule_over_the_same_metrics():
    expr = "sum(rate(errors_total[5m])) / sum(rate(requests_total[5m]))"
    rules = ["rate(other_total[5m]) > 0.2", "sum(rate(requests_total[5m])) > 100"]
    assert left(doc("percentunit", 0.05, 0.2, 100, expr=expr), rules=rules) == ([], [0.05, 0.2, 100])
    rules = ['sum(rate(errors_total{job="a"}[5m])) / sum(rate(requests_total[5m])) > 0.05 and on() vector(1)']
    assert left(doc("percentunit", 0.05, expr=expr), rules=rules) == ([0.05], [])
    assert left(doc("percent", 5, expr=expr), rules=rules) == ([5], [])


def test_percentage_mode_overrides_and_unchanged_panels():
    assert left(doc("bytes", 80, mode="percentage"), said=["80%"]) == ([80], [])
    document = doc("s")
    document["spec"]["panels"]["p"]["overrides"] = [{"set": {"thresholds": {"steps": [{"color": "a"}, {"value": 7, "color": "b"}]}}}]
    ops, _notes = grounds.ground(document)
    assert ops == [{"op": "remove", "path": "/spec/panels/p/overrides/0/set/thresholds"}]
    assert grounds.ground(doc("s", 7), changed=set()) == ([], [])
