"""dashboard_signals: the signals of a query as the coverage map reads them, and the checklist of a whole look."""
import json
from pathlib import Path

import pytest

from app.services.ai import dashboard_signals as signals

# classify.test.ts holds the screens' signalsOf to the same file
CASES = json.loads((Path(__file__).resolve().parents[3] / "frontend/src/modules/dashboards/coverage/signals.cases.json").read_text())
OK = {"metrics": "ok", "logs": "ok", "traces": "ok"}


@pytest.mark.parametrize("case", CASES, ids=[c["expr"][:60] for c in CASES])
def test_signals_are_the_screens(case):
    assert signals.signals_of(case["store"], case["expr"], case.get("kind", "")) == case["signals"]


def doc(*queries, kind="timeseries"):
    return {"spec": {"panels": {f"p{n}": {"kind": kind, "queries": [q]} for n, q in enumerate(queries)}}}


def rows(document, about=None, **kw):
    kw.setdefault("stores", OK)
    kw.setdefault("names", [])
    out = signals.checklist(document, about or {"kind": "workload", "whole": True}, **kw)
    return {r["signal"]: r for r in out["rows"]}


def test_each_state_of_a_row():
    found = rows(doc({"expr": "rate(http_requests_total[5m])"}), stores={"metrics": "ok", "logs": "forbidden", "traces": "ok"},
                 names=["http_requests_total", "container_cpu_usage_seconds_total"])
    assert found["requests"] == {"signal": "requests", "state": "present"}
    assert found["errors"] == {"signal": "errors", "state": "unknown", "why": "label_only"}  # a code label may hold them
    assert found["latency"] == {"signal": "latency", "state": "unavailable", "why": "no_metric_name"}
    assert found["saturation"] == {"signal": "saturation", "state": "left_out", "addable": True}
    assert found["logs"] == {"signal": "logs", "state": "unavailable", "why": "forbidden"}
    assert found["traces"] == {"signal": "traces", "state": "left_out", "addable": True}


@pytest.mark.parametrize("status", ["no_store", "forbidden", "unread"])
def test_a_store_that_cannot_be_read_says_why(status):
    found = rows(doc(), stores={"metrics": status, "logs": status, "traces": status}, names=["http_requests_total"])
    assert {r["why"] for r in found.values()} == {status}


def test_a_cut_or_unread_name_list_never_says_there_is_none():
    cut = rows(doc(), names=["up"], truncated=True)
    assert cut["latency"] == {"signal": "latency", "state": "unknown", "why": "names_truncated"}
    unread = rows(doc(), names=None)
    assert unread["latency"]["why"] == "names_unread"
    unsaid = rows(doc(), stores={}, names=[])
    assert unsaid["logs"] == {"signal": "logs", "state": "unknown", "why": "not_checked"}


def test_a_node_is_looked_at_by_resource():
    found = rows(doc({"expr": "1 - node_filesystem_avail_bytes / node_filesystem_size_bytes"}), {"kind": "node", "whole": True},
                 names=["node_cpu_seconds_total", "kube_node_status_condition"])
    assert list(found) == list(signals.NODE_SIGNALS)
    assert found["disk"]["state"] == "present"
    assert found["cpu"]["state"] == found["not_ready"]["state"] == "left_out"
    assert found["restarts"]["why"] == "no_metric_name"


def test_a_narrow_question_has_no_rows_but_keeps_what_was_left_out():
    out = signals.checklist(doc(), {"kind": "workload", "whole": False}, stores={"logs": "no_store"}, names=None,
                            left_out=[{"what": "error lines", "why": "no such metric", "signal": "logs"}, {"what": " "}, 3])
    assert out == {"rows": [], "asked": [{"what": "error lines", "signal": "logs", "why_code": "no_store"}]}


def test_the_models_words_are_bounded_and_an_unknown_kind_is_other():
    assert signals.about_of({"kind": "galaxy", "whole": "yes"}) == {"kind": "other", "whole": False}
    assert signals.about_of(None) == {"kind": "other", "whole": False}
    many = signals.left_out_of([{"what": "x" * 500, "signal": "nonsense"}] * 20)
    assert len(many) == signals.MAX_LEFT_OUT and many[0] == {"what": "x" * 120}


def test_a_hidden_query_is_not_on_the_board():
    assert signals.panel_signals({"kind": "stat", "queries": [{"expr": "http_requests_total", "hide": True}]}) == set()
