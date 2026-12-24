"""The builder's check finds a query written twice in a dashboard and says which panel's it can share (5-4)."""
from app.services.ai import dashboard_plan as plans


def _doc(panels):
    return {"metadata": {"title": "t"}, "spec": {"panels": panels}}


def _q(expr, ref="A", **more):
    return {"refId": ref, "store": "prometheus", "expr": expr, **more}


def test_a_query_written_in_two_panels_is_found_with_the_panel_it_can_use():
    doc = _doc({
        "p1": {"kind": "timeseries", "queries": [_q("up")]},
        "p2": {"kind": "stat", "queries": [_q("up", ref="B")]},
    })
    assert plans.duplicate_queries(doc) == [{"panel": "p2", "refId": "B", "sharedFrom": {"panel": "p1", "refId": "A"}}]


def test_shared_hidden_empty_text_and_different_queries_are_not_duplicates():
    doc = _doc({
        "p1": {"kind": "timeseries", "queries": [_q("up"), _q("rate(x[5m])", ref="B"), _q("up", ref="C", instant=True)]},
        "p2": {"kind": "stat", "queries": [_q("up", ext={"sharedFrom": {"panel": "p1", "refId": "A"}}), _q("up", ref="B", hide=True),
                                           _q("  ", ref="C")]},
        "p3": {"kind": "text", "queries": [_q("up")]},
        "p4": {"kind": "stat", "queries": [_q("up", ref="D", store="other")]},
        "p5": {"kind": "stat", "queries": [_q("up", ref="E", source="thanos")]},
    })
    assert plans.duplicate_queries(doc) == []


def test_the_same_text_in_two_named_stores_is_not_a_duplicate():
    doc = _doc({
        "p1": {"kind": "timeseries", "queries": [_q("up", source="thanos")]},
        "p2": {"kind": "stat", "queries": [_q("up", source="mimir")]},
        "p3": {"kind": "stat", "queries": [_q("up", source="thanos")]},
    })
    assert plans.duplicate_queries(doc) == [{"panel": "p3", "refId": "A", "sharedFrom": {"panel": "p1", "refId": "A"}}]


def test_the_plan_carries_the_duplicates_and_how_to_share():
    doc = _doc({"p1": {"kind": "timeseries", "queries": [_q("up")]}, "p2": {"kind": "stat", "queries": [_q("up")]}})
    plan = plans.plan_of(doc, tool="dashboards_create", cluster="c1", rows=[], values={}, schema=[], tries={})
    assert plan["duplicate_queries"][0]["sharedFrom"] == {"panel": "p1", "refId": "A"}
    assert "sharedFrom" in plan["duplicate_queries_note"]
    clean = plans.plan_of(_doc({"p1": {"kind": "stat", "queries": [_q("up")]}}), tool="dashboards_create", cluster="c1",
                          rows=[], values={}, schema=[], tries={})
    assert "duplicate_queries" not in clean
