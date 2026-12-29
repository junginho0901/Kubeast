"""dashboard_fill: the minimum step, a unit the screen knows, the places and a shared read, written by the code."""
import copy
import json
import re
from pathlib import Path

import pytest

from app.services.ai import dashboard_fill as filling
from app.services.ai import dashboard_plan as plans

SCREENS = Path(__file__).resolve().parents[3] / "frontend/src/modules/dashboards"
# interval.test.ts holds the screens' $__rate_interval to the same file
WINDOWS = json.loads((SCREENS / "rateWindow.cases.json").read_text())


@pytest.mark.parametrize("case", WINDOWS, ids=[f"{c['intervalMs']}-{c['minStep']}" for c in WINDOWS])
def test_the_rate_window_is_the_screens(case):
    assert filling.go_duration(filling.rate_window(case["minStep"], case["intervalMs"])) == case["window"]


# scrapeInterval.test.ts holds the screens' requests to the same file
SCRAPED = json.loads((SCREENS / "scrapeRateWindow.cases.json").read_text())


@pytest.mark.parametrize("case", SCRAPED, ids=[f"{c['every']}-{c['minStep']}" for c in SCRAPED])
def test_the_rate_window_of_a_scraped_store_is_the_screens(case):
    sent = plans.written("rate(x_total[$__rate_interval])", {}, 3600, min_step=case["minStep"], every=case["every"])
    assert sent == f"rate(x_total[{case['window']}])"


# scrapeInterval.test.ts holds the screens' requests to the same file
STEPPED = json.loads((SCREENS / "scrapeInterval.cases.json").read_text())


@pytest.mark.parametrize("case", STEPPED, ids=[f"{c['every']}-{c['minStep']}-{c['panel']}" for c in STEPPED])
def test_the_interval_of_a_query_is_not_shorter_than_the_screens(case):
    queries = [{"refId": "A", "expr": "avg_over_time(x[$__interval]) / $__interval_ms", "minStep": case["minStep"]}]
    panel_ = {"kind": "timeseries", "queries": queries, **({"ext": {"interval": case["panel"]}} if case["panel"] else {})}
    (row,) = plans.panels(doc({"a": panel_}), {}, 3600, scrape={"": case["every"]} if case["every"] else {})
    ms = filling.parse_interval(case["ai"]) // 1_000_000
    assert row.queries[0].sent == f"avg_over_time(x[{case['ai']}]) / {ms}"


def test_the_interval_takes_the_longest_scrape_of_the_stores_a_panel_reads():
    queries = [{"refId": "A", "expr": "max_over_time(x[$__interval])"}, {"refId": "B", "source": "slow", "expr": "up"}]
    (row,) = plans.panels(doc({"a": {"kind": "timeseries", "queries": queries}}), {}, 3600, scrape={"slow": "10m"})
    assert row.queries[0].sent == "max_over_time(x[10m])"


@pytest.mark.parametrize("value, sent", [("1h", "1h"), ("often", "5m")])
def test_a_min_step_variable_is_read_as_its_value(value, sent):
    queries = [{"refId": "A", "expr": "max_over_time(x[$__interval])", "minStep": "$iv"}]
    (row,) = plans.panels(doc({"a": {"kind": "timeseries", "queries": queries}}), {"iv": plans.Value(value)}, 3600, scrape={"": "5m"})
    assert row.queries[0].sent == f"max_over_time(x[{sent}])"


# scrapeInterval.test.ts holds the screens' requests to the same file
LEAST = json.loads((SCREENS / "rateWindowPanel.cases.json").read_text())


@pytest.mark.parametrize("case", LEAST, ids=[f"{c['every']}-{c['minStep']}-{c['panel']}" for c in LEAST])
def test_the_rate_window_of_a_panel_with_a_smallest_interval_is_the_screens(case):
    queries = [{"refId": "A", "expr": "rate(x_total[$__rate_interval])", "minStep": case["minStep"]}]
    panel_ = {"kind": "timeseries", "queries": queries, "ext": {"interval": case["panel"]}}
    (row,) = plans.panels(doc({"a": panel_}), {}, 3600, scrape={"": case["every"]} if case["every"] else {})
    assert row.queries[0].sent == f"rate(x_total[{case.get('ai', case['window'])}])"


# scrapeInterval.test.ts holds the screens' requests to the same file
STORES = json.loads((SCREENS / "panelStores.cases.json").read_text())


# with and without `feeds`: the card's check reads a formula's hidden queries, the reads of one panel do not
@pytest.mark.parametrize("feeds", [True, False])
@pytest.mark.parametrize("case", STORES, ids=[c["name"] for c in STORES])
def test_the_windows_of_a_panel_that_reads_two_stores_are_the_screens(case, feeds):
    second = {"refId": "B", "source": "slow", "expr": "up", "hide": case["shape"] != "mixed"}
    formula = {"refId": "X", "expr": "", "ext": {"datasource": "__expr__", "type": "math", "expression": "$B*2"},
               "hide": case["shape"] == "fed-hidden"}
    queries = [{"refId": "A", "expr": "rate(x_total[$__rate_interval]) / $__interval", "minStep": case["minStep"]}, second,
               *([formula] if case["shape"].startswith("fed") else [])]
    panel_ = {"kind": "timeseries", "queries": queries, **({"ext": {"interval": case["panel"]}} if case["panel"] else {})}
    (row,) = plans.panels(doc({"a": panel_}), {}, 3600, scrape=case["scrape"], feeds=feeds)
    assert row.queries[0].sent == f"rate(x_total[{case['window']}]) / {case['ai']}"


@pytest.mark.parametrize("long", ["1" * 400 + "m", "9" * 5000 + "s", "9" * 5000, "1" * 400 + "d"], ids=["float", "int", "bare", "days"])
def test_an_interval_too_long_to_work_out_is_not_read_and_the_panel_is(long):
    panel_ = {"kind": "timeseries", "queries": [{"refId": "A", "expr": "up", "minStep": long}], "ext": {"interval": long}}
    (row,) = plans.panels(doc({"a": panel_}), {}, 3600)
    assert (row.queries[0].check, row.queries[0].sent) == ("pending", "up")


def test_a_window_under_a_second_is_not_read():
    panel_ = {"kind": "timeseries", "queries": [{"refId": "A", "expr": "rate(x_total[$__rate_interval])", "minStep": "100ms"}], "ext": {"interval": "500ms"}}
    (row,) = plans.panels(doc({"a": panel_}), {}, 3600)
    assert row.queries[0].check == "unchecked"


def test_a_hidden_formulas_query_counts_in_the_panels_longest_scrape_and_is_not_read():
    queries = [{"refId": "A", "expr": "rate(x_total[$__rate_interval])"}, {"refId": "B", "source": "slow", "expr": "up", "hide": True},
               {"refId": "C", "expr": "", "hide": True, "ext": {"datasource": "__expr__", "type": "math", "expression": "$A+$B"}}]
    for feeds in (True, False):
        (row,) = plans.panels(doc({"a": {"kind": "timeseries", "queries": queries}}), {}, 3600, scrape={"slow": "5m"}, feeds=feeds)
        assert [(q.ref, q.sent) for q in row.queries] == [("A", "rate(x_total[5m15s])")]


def test_a_query_takes_the_interval_of_the_store_it_names():
    queries = [{"refId": "A", "expr": "rate(x_total[$__rate_interval])"}, {"refId": "B", "source": "slow", "expr": "rate(x_total[$__rate_interval])"}]
    (row,) = plans.panels(doc({"a": {"kind": "timeseries", "queries": queries}}), {}, 3600, scrape={"slow": "2m"})
    # the first takes the other store's interval as the screen's lower limit of the panel
    assert [q.sent for q in row.queries] == ["rate(x_total[2m15s])", "rate(x_total[8m0s])"]


def panel(expr="rate(x_total[$__rate_interval])", kind="timeseries", **more):
    return {"kind": kind, "queries": [{"refId": "A", "expr": expr}], **more}


def doc(panels, items=None):
    spec = {"panels": panels}
    if items is not None:
        spec["layout"] = {"items": items}
    return {"spec": spec}


def filled(document, **kw):
    held = copy.deepcopy(document)
    ops, notes = filling.fill(document, **kw)
    assert document == held
    return plans.apply_patch(document, ops), notes


def step(document, pid):
    return document["spec"]["panels"][pid]["queries"][0].get("minStep")


def test_a_step_is_written_where_the_query_needs_one_and_has_none():
    panels = {
        "a": panel(), "b": panel("sum(rate(x[${__interval}]))"), "plain": panel("up"),
        "set": {"kind": "stat", "queries": [{"refId": "A", "expr": "rate(x[$__rate_interval])", "minStep": "30s"}]},
        "logs": {"kind": "timeseries", "queries": [{"refId": "A", "store": "loki", "expr": "rate({a=\"b\"}[$__interval])"}]},
    }
    out, notes = filled(doc(panels), slow=[("b", "A")])
    assert [step(out, p) for p in panels] == ["1m", "5m", None, "30s", None]
    assert [(n["panel"], n["why"], n["after"]) for n in notes if n["code"] == "min_step"] == [("a", "rate_window", "1m"), ("b", "slow_series", "5m")]


def test_only_the_changed_panels_are_touched():
    panels = {"old": panel(fieldDefaults={"unit": "count"}), "new": panel(fieldDefaults={"unit": "count"})}
    document = doc(panels, [{"panel": "old", "x": 0, "y": 0, "w": 12, "h": 8}])
    out, notes = filled(document, changed={"new"})
    assert json.dumps(out["spec"]["panels"]["old"]) == json.dumps(panels["old"])
    assert out["spec"]["layout"]["items"] == [{"panel": "old", "x": 0, "y": 0, "w": 12, "h": 8},
                                              {"panel": "new", "x": 0, "y": 8, "w": 24, "h": 8}]
    assert {n.get("panel") for n in notes if n["code"] != "placed"} == {"new"}


def test_the_sizes_are_the_editors():
    table = (SCREENS / "edit/layoutEdit.ts").read_text().split("const START_SIZES", 1)[1].split("\n}\n", 1)[0]
    screen = {a or b: (int(w), int(h)) for a, b, w, h in re.findall(r"^  (?:'([^']+)'|(\w+)): \{ w: (\d+), h: (\d+) \}", table, re.M)}
    assert filling.START_SIZES == screen


KINDS = ["timeseries", "stat", "table", "gauge", "piechart", "logs", "bargauge", "text", "stat", "slo", "timeseries", "heatmap"]


def cells_of(document):
    return document["spec"]["layout"]["items"]


def assert_tiled(cells):
    covered = [(x, y) for c in cells for x in range(c["x"], c["x"] + c["w"]) for y in range(c["y"], c["y"] + c["h"])]
    assert len(covered) == len(set(covered)), "overlap"
    bottom = max(c["y"] + c["h"] for c in cells)
    assert set(covered) == {(x, y) for x in range(24) for y in range(min(c["y"] for c in cells), bottom)}, "gap"


@pytest.mark.parametrize("count", range(1, 13))
def test_panels_tile_the_grid_without_a_gap_or_an_overlap(count):
    panels = {f"p{n}": panel("up", KINDS[n]) for n in range(count)}
    out, _notes = filled(doc(panels))
    assert_tiled(cells_of(out))
    assert sorted(c["panel"] for c in cells_of(out)) == sorted(panels)
    order = [c["panel"] for c in cells_of(out)]
    numbers = [p for p in panels if panels[p]["kind"] in ("stat", "gauge")]
    assert order[:len(numbers)] == numbers


def test_many_signals_and_panels_take_lines_by_signal():
    exprs = ["rate(http_requests_total[5m])", "node_cpu_seconds_total", "http_request_duration_seconds_bucket", "x_errors_total"]
    panels = {f"p{n}": panel(exprs[n % 4]) for n in range(8)}
    out, _notes = filled(doc(panels))
    assert [c["panel"] for c in cells_of(out)] == ["p0", "p4", "p3", "p7", "p2", "p6", "p1", "p5"]
    assert_tiled(cells_of(out))


def test_a_repeated_panel_takes_its_own_line():
    panels = {"a": panel("up"), "r": panel("up", repeat={"variable": "pod"}), "b": panel("up")}
    out, _notes = filled(doc(panels))
    assert [c["w"] for c in cells_of(out)] == [24, 24, 24]


def test_cells_already_written_are_kept_unless_a_new_document_cannot_be_drawn():
    panels = {"a": panel("up"), "b": panel("down")}
    ok = [{"panel": "a", "x": 0, "y": 0, "w": 24, "h": 8}, {"panel": "b", "x": 0, "y": 8, "w": 24, "h": 4}]
    out, notes = filled(doc(panels, ok))
    assert cells_of(out) == ok and not notes
    overlapping = [{"panel": "a", "x": 0, "y": 0, "w": 24, "h": 8}, {"panel": "b", "x": 0, "y": 4, "w": 6, "h": 4}]
    out, notes = filled(doc(panels, overlapping))
    assert_tiled(cells_of(out))
    assert notes == [{"code": "laid_out_again", "panels": ["a", "b"]}]
    for kw in ({"keep_layout": True}, {"changed": {"b"}}):
        out, notes = filled(doc(panels, overlapping), **kw)
        assert cells_of(out) == overlapping and not notes


def test_the_same_read_is_shared_where_the_widths_agree():
    panels = {"a": panel(), "b": panel(), "s": panel(kind="stat"), "t": panel(ext={"timeFrom": "1h"})}
    out, notes = filled(doc(panels))
    shared = {pid: p["queries"][0].get("ext", {}).get("sharedFrom") for pid, p in out["spec"]["panels"].items()}
    assert shared == {"a": None, "b": {"panel": "a", "refId": "A"}, "s": None, "t": None}
    assert [n["panel"] for n in notes if n["code"] == "shared"] == ["b"]


def test_a_second_fill_changes_nothing():
    panels = {f"p{n}": panel(kind=KINDS[n], fieldDefaults={"unit": "count"}) for n in range(9)}
    once, _notes = filled(doc(panels))
    assert filling.fill(once) == ([], [])
