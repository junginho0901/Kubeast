"""dashboards_panel_state and dashboards_analysis (helm/kubeast/files/modules/dashboards.yaml): what each panel shows now and
a panel's range against the one before, by code, as the person, through the gateway and the query pool; reads bounded."""
import json

import pytest

from app.services.ai import dashboard_panel_state as ps
from app.services.ai import mcp_limits, module_ai_tools
from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_module_ai_tools import D1, WRITER, _service, gateway  # noqa: F401

STEPS = {"mode": "absolute", "steps": [{"value": None, "color": "green"}, {"value": 5, "color": "orange"}, {"value": 10, "color": "red"}]}


def _q(expr='sum(rate(x[5m])) by (pod)', ref="A", store="prometheus"):
    return {"refId": ref, "store": store, "expr": expr}


def _doc(panels, cluster="c1"):
    return {"apiVersion": "kubeast.io/dashboards/v1alpha1", "kind": "Dashboard",
            "metadata": {"id": D1, "name": "web", "title": "Web", "version": 3, "scope": {"cluster": cluster}},
            "spec": {"time": {"from": "now-6h", "to": "now"}, "panels": panels,
                     "layout": {"items": [{"panel": p, "x": 0, "y": i * 8, "w": 12, "h": 8} for i, p in enumerate(panels)]}}}


DOC = _doc({
    "cpu": {"kind": "stat", "title": "CPU", "fieldDefaults": {"thresholds": STEPS}, "queries": [_q()]},
    "idle": {"kind": "timeseries", "title": "Idle", "queries": [_q('up')]},
    "lines": {"kind": "logs", "title": "Lines", "queries": [_q('{a="b"}', store="loki")]},
    "note": {"kind": "text", "title": "Note"},
})
PATH = f"/api/v1/dashboards/{D1}"
RANGE = "/api/v1/obs/prometheus/query_range"


def _series(*lasts):
    return {"available": True, "results": [{"metric": {"pod": f"p{i}"}, "points": [{"t": 1, "v": 1.0}, {"t": 2, "v": v}]} for i, v in enumerate(lasts)]}


async def _state(gateway, doc=DOC, **args):
    gateway.answers[("GET", PATH)] = (200, {"dashboard": doc})
    return json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_state", {"id": D1, **args}))


async def test_each_panels_state_and_the_thresholds_by_the_last_value(modules_on, gateway):
    gateway.answers[("GET", RANGE)] = (200, _series(2.0, 7.0, 12.0))
    answer = await _state(gateway)
    assert answer["status"] == "ok" and answer["reads"] == 2
    by = {p["id"]: p for p in answer["panels"]}
    assert by["cpu"]["state"] == "shown"
    assert by["cpu"]["thresholds"]["states"] == {"ok": 1, "warning": 1, "critical": 1} and by["cpu"]["thresholds"]["worst"] == "critical"
    assert [o["state"] for o in by["cpu"]["thresholds"]["over"]] == ["critical", "warning"]
    assert "thresholds" not in by["idle"]
    assert by["lines"]["state"] == "not_read" and "logs" in by["lines"]["queries"][0]["reason"]
    assert by["note"]["state"] == "text"
    assert [r.url.path for r in gateway.seen].count(RANGE) == 2
    assert all(r.headers["authorization"] == "Bearer the-persons-token" for r in gateway.seen)


async def test_every_series_is_judged_and_the_cut_ones_are_said(modules_on, gateway):
    body = _series(*([1.0] * 14 + [12.0] + [1.0] * 5))
    body["more"] = 5
    gateway.answers[("GET", RANGE)] = (200, body)
    answer = await _state(gateway, panels=["cpu"])
    panel = answer["panels"][0]
    view = panel["thresholds"]
    assert view["worst"] == "critical" and view["states"] == {"ok": 19, "critical": 1}
    assert view["judged"] == 20 and view["shown"] == 1 and view["series_more"] == 5
    assert panel["queries"][0]["series"] == 20 and panel["queries"][0]["series_more"] == 5


async def test_an_instant_query_is_read_once_at_the_end_so_a_gone_series_is_not_counted(modules_on, gateway):
    panels = {"g": {"kind": "gauge", "title": "G", "fieldDefaults": {"thresholds": STEPS}, "queries": [{**_q("up"), "instant": True}]}}
    gateway.answers[("GET", RANGE)] = (200, _series(2.0, 12.0))  # the range still holds a gone pod at 12
    gateway.answers[("GET", "/api/v1/obs/prometheus/query")] = (200, {"available": True, "results": [{"metric": {"pod": "p0"}, "value": 2.0}]})
    answer = await _state(gateway, _doc(panels))
    view = answer["panels"][0]["thresholds"]
    assert view["states"] == {"ok": 1} and view["worst"] == "ok" and answer["panels"][0]["queries"][0]["series"] == 1
    sent = [r for r in gateway.seen if r.url.path.startswith("/api/v1/obs/")]
    assert [r.url.path for r in sent] == ["/api/v1/obs/prometheus/query"] and "time" in sent[0].url.params


def _formula(expression="$A / $B"):
    return {"refId": "C", "ext": {"datasource": {"type": "__expr__", "uid": "__expr__"}, "type": "math", "expression": expression}}


async def test_a_formula_panel_is_drawn_and_its_inputs_are_not_judged_for_it(modules_on, gateway):
    from app.services.ai import dashboard_plan

    panels = {"hidden": {"kind": "stat", "title": "H", "fieldDefaults": {"thresholds": STEPS},
                         "queries": [{**_q("a"), "hide": True}, {**_q("b", ref="B"), "hide": True}, _formula()]},
              "shown": {"kind": "stat", "title": "S", "fieldDefaults": {"thresholds": STEPS}, "queries": [_q("a"), _formula("$A * 2")]}}
    gateway.answers[("GET", RANGE)] = (200, _series(12.0))
    answer = await _state(gateway, _doc(panels))
    by = {p["id"]: p for p in answer["panels"]}
    assert by["hidden"]["state"] == "not_read" and by["shown"]["state"] == "shown"
    assert [q["store"] for q in by["hidden"]["queries"]] == ["expression"]
    assert [q["store"] for q in by["shown"]["queries"]] == ["prometheus", "expression"]
    assert all("not_judged" in by[p]["thresholds"] and "worst" not in by[p]["thresholds"] for p in by)
    assert "not_read_over_the_limit" not in answer
    assert [row.problem for row in dashboard_plan.panels(_doc(panels), {}, 3600)] == ["", ""]
    panels["hidden"]["queries"][2] = _formula("  ")
    assert dashboard_plan.panels(_doc(panels), {}, 3600)[0].problem.startswith("has no query")


async def test_the_answers_say_which_saved_variable_values_were_read(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster, source=""):
            return 200, json.dumps(_series(1.0)).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    doc = _doc({"v": {"kind": "timeseries", "title": "V", "queries": [_q('up{namespace="$namespace"}')]}})
    doc["spec"]["variables"] = [{"name": "namespace", "kind": "custom", "current": {"value": "shop"}}]
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    answer = await _state(gateway, doc)
    assert answer["variables"] == {"namespace": "shop"} and answer["variables_are"] == ps.SAVED_VALUES
    compared = json.loads(await _service(WRITER)._call_tool_server("dashboards_analysis", {"id": D1, "panel": "v"}))
    assert compared["variables"] == {"namespace": "shop"}
    assert "variables" not in await _state(gateway, DOC, panels=["idle"])


async def test_given_vars_are_written_into_the_queries_and_said_and_a_bad_one_reads_nothing(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    seen = []

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster, source=""):
            seen.append(expr)
            return 200, json.dumps(_series(1.0)).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    doc = _doc({"v": {"kind": "timeseries", "title": "V", "queries": [_q('up{namespace="$namespace"}')]}})
    doc["spec"]["variables"] = [{"name": "namespace", "kind": "custom", "current": {"value": "shop"}}]
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    answer = await _state(gateway, doc, vars={"namespace": "pay"})
    assert answer["variables"] == {"namespace": "pay"} and answer["variables_are"] == ps.GIVEN_VALUES
    assert [r.url.params["query"] for r in gateway.seen if r.url.path == RANGE] == ['up{namespace="pay"}']
    service = _service(WRITER)
    compared = json.loads(await service._call_tool_server("dashboards_analysis", {"id": D1, "panel": "v", "vars": {"namespace": "pay"}}))
    assert compared["variables"] == {"namespace": "pay"} and set(seen) == {'up{namespace="pay"}'}
    before = len(seen), len([r for r in gateway.seen if r.url.path == RANGE])
    for bad in ({"nope": "x"}, {"namespace": 'a"b'}):
        assert (await _state(gateway, doc, vars=bad))["status"] == "invalid"
        refused = json.loads(await service._call_tool_server("dashboards_analysis", {"id": D1, "panel": "v", "vars": bad}))
        assert refused["status"] == "invalid"
    assert (len(seen), len([r for r in gateway.seen if r.url.path == RANGE])) == before


async def test_no_data_unavailable_and_refused_reads_are_told_apart(modules_on, gateway):
    for status, body, state in ((200, {"available": True, "results": []}, "no_data"), (200, {"available": True, "results": [], "outOfScope": ["m"]}, "out_of_scope"),
                                (200, {"available": False}, "no_prometheus"), (429, {"detail": "x"}, "limited"), (403, {"detail": "x"}, "refused"),
                                (500, {}, "failed")):
        gateway.answers[("GET", RANGE)] = (status, body)
        answer = await _state(gateway, panels=["idle"])
        assert answer["panels"][0]["state"] == state, (status, answer)


async def test_a_call_reads_at_most_six_queries_and_says_which_panels_it_left(modules_on, gateway):
    panels = {f"p{i}": {"kind": "timeseries", "title": f"P{i}", "queries": [_q(f"up{i}")]} for i in range(9)}
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    answer = await _state(gateway, _doc(panels))
    assert answer["reads"] == ps.MAX_READS == 6 and [r.url.path for r in gateway.seen].count(RANGE) == 6
    assert answer["not_read_over_the_limit"] == ["p6", "p7", "p8"]
    assert [p["state"] for p in answer["panels"]].count("not_read") == 3


async def test_more_than_twelve_panels_are_cut_and_a_wrong_panel_or_list_reads_nothing(modules_on, gateway):
    panels = {f"p{i}": {"kind": "text", "title": f"P{i}"} for i in range(15)}
    answer = await _state(gateway, _doc(panels))
    assert len(answer["panels"]) == 12 and answer["panels_cut"] == 3
    before = len(gateway.seen)
    assert (await _state(gateway, panels=["nope"]))["status"] == "invalid"
    assert (await _state(gateway, panels=["cpu"] * 13))["status"] == "invalid"
    assert [r.url.path for r in gateway.seen[before:] if r.url.path == RANGE] == []


async def test_a_dashboard_of_another_cluster_or_a_refusal_reads_no_query(modules_on, gateway):
    other = await _state(gateway, _doc(DOC["spec"]["panels"], cluster="c2"))
    assert other["status"] == "forbidden"
    gateway.answers[("GET", PATH)] = (403, {"detail": "You do not hold resource.dashboard.read on c1"})
    refused = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_state", {"id": D1}))
    assert refused["status"] == "forbidden"
    assert RANGE not in [r.url.path for r in gateway.seen]


def test_threshold_states_follow_the_screens_steps():
    field = {"thresholds": STEPS}
    assert [ps.threshold_state(v, field) for v in (0, 4.9, 5, 10, 99)] == ["ok", "ok", "warning", "critical", "critical"]
    pct = {"min": 0, "max": 200, "thresholds": {"mode": "percentage", "steps": [{"value": None, "color": "state-ok"}, {"value": 50, "color": "state-warn"}]}}
    assert [ps.threshold_state(v, pct) for v in (99, 100)] == ["ok", "warning"]
    assert ps.threshold_state(1, {}) is None and ps.threshold_state(1, {"thresholds": {"steps": [{"color": "purple"}]}}) is None


async def test_the_analysis_compares_the_range_with_the_one_before_and_reads_at_most_six(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    gateway.answers[("GET", PATH)] = (200, {"dashboard": DOC})
    seen = []

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster):
            seen.append((expr, start, end, step, cluster, authorization))
            level = 1.0 if start >= end - 2 * 3600 else 5.0
            return 200, json.dumps(_series(level, level)).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    answer = json.loads(await _service(WRITER)._call_tool_server("dashboards_analysis", {"id": D1, "panel": "cpu", "from": "now-1h"}))
    assert answer["status"] == "ok" and answer["window_seconds"] == 3600 and answer["reads"] == 2 and len(seen) == 2
    assert {s[4] for s in seen} == {"c1"} and {s[5] for s in seen} == {"Bearer the-persons-token"}
    assert answer["queries"][0]["ref_id"] == "A" and answer["queries"][0]["top"]
    assert (await _analysis_status(gateway, "lines"))["queries"] == []


async def _analysis_status(gateway, panel):
    return json.loads(await _service(WRITER)._call_tool_server("dashboards_analysis", {"id": D1, "panel": panel}))


async def test_the_analysis_of_a_missing_panel_or_another_cluster_reads_nothing(modules_on, gateway):
    gateway.answers[("GET", PATH)] = (200, {"dashboard": DOC})
    assert (await _analysis_status(gateway, "zzz"))["status"] == "not_found"
    gateway.answers[("GET", PATH)] = (200, {"dashboard": _doc(DOC["spec"]["panels"], cluster="c2")})
    assert (await _analysis_status(gateway, "cpu"))["status"] == "forbidden"
    assert RANGE not in [r.url.path for r in gateway.seen]


DEC_1, DEC_2 = 1796083200, 1796169600  # 2026-12-01 and -02, 00:00 UTC
INSTANT = "/api/v1/obs/prometheus/query"


def _fixed():
    doc = _doc({"g": {"kind": "gauge", "title": "G", "fieldDefaults": {"thresholds": STEPS}, "queries": [{**_q("up"), "instant": True}]},
                "shifted": {"kind": "timeseries", "title": "S", "ext": {"timeShift": "1d"}, "queries": [_q("up")]}})
    doc["spec"]["time"] = {"from": "2026-12-01T00:00:00Z", "to": "2026-12-02T00:00:00Z"}
    return doc


async def test_every_read_ends_where_the_dashboards_time_ends_and_the_answers_say_the_range(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    gateway.answers[("GET", INSTANT)] = (200, {"available": True, "results": [{"metric": {"pod": "p0"}, "value": 2.0}]})
    gateway.answers[("GET", RANGE)] = (200, _series(2.0))
    said = {"from": "2026-12-01T00:00:00Z", "to": "2026-12-02T00:00:00Z"}
    before = {"from": "2026-11-30T00:00:00Z", "to": "2026-12-01T00:00:00Z"}

    answer = await _state(gateway, _fixed())
    instant, ranged = [r.url.params for r in gateway.seen if r.url.path.startswith("/api/v1/obs/")]
    assert int(instant["time"]) == DEC_2
    assert (int(ranged["start"]), int(ranged["end"])) == (DEC_1 - 86400, DEC_1)
    assert answer["range"] == said and answer["panels"][1]["range"] == before and "range" not in answer["panels"][0]
    assert answer["panels"][0]["thresholds"]["of"] == "the last value of each series at the end of the time"

    seen = []

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster):
            seen.append((start, end))
            return 200, json.dumps(_series(1.0)).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    compared = await _analysis_status(gateway, "g")
    assert compared["range"] == said and sorted(seen) == [(DEC_1 - 4 * 86400, DEC_1), (DEC_1, DEC_2)]  # the range before is four times as long

    seen.clear()  # a panel's own time is the analysis's too
    assert (await _analysis_status(gateway, "shifted"))["range"] == before and (DEC_1 - 86400, DEC_1) in seen

    queried = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "shifted"}))
    last = gateway.seen[-1].url.params
    assert (int(last["start"]), int(last["end"])) == (DEC_1 - 86400, DEC_1) and queried["range"] == before


async def test_what_was_not_judged_or_compared_is_said(modules_on, gateway):
    cpu = {"kind": "stat", "title": "CPU", "fieldDefaults": {"thresholds": STEPS}, "queries": [_q(), _q("b_bytes", "B")]}
    gateway.answers[("GET", RANGE)] = (200, _series(2.0))
    calls = []
    real = ps._read

    async def one_refused(client, sent, *rest):
        calls.append(sent)
        return {"state": "limited", "reason": "429"} if sent == "b_bytes" else await real(client, sent, *rest)

    ps._read = one_refused
    try:
        answer = await _state(gateway, _doc({"cpu": cpu}))
    finally:
        ps._read = real
    assert answer["panels"][0]["thresholds"]["worst"] == "ok" and "not judged" in answer["panels"][0]["thresholds"]["partial"]

    mixed = {"kind": "timeseries", "title": "M", "queries": [
        _q(), _q('{a="b"}', "B", store="loki"), _q("up{x=\"$nope\"}", "C"), {**_formula("$A * 2"), "refId": "D"}]}
    gateway.answers[("GET", PATH)] = (200, {"dashboard": _doc({"m": mixed})})
    compared = await _analysis_status(gateway, "m")
    for ref in ("B", "C", "D"):
        assert any(n.startswith(ref + ": ") for n in compared["notes"]), ref
    queried = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "m"}))
    assert [q["refId"] for q in queried["queries"] if q.get("store") == "expression"] == ["D"]


async def test_a_value_taken_in_place_of_a_saved_one_is_said_to_be_a_default(modules_on, gateway):
    doc = _doc({"v": {"kind": "timeseries", "title": "V", "queries": [_q('up{namespace="$namespace"}')]}})
    doc["spec"]["variables"] = [{"name": "namespace", "kind": "custom", "options": [{"value": "shop"}]}]
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    assert (await _state(gateway, doc))["variables"] == {"namespace": "shop (a default: none is saved)"}


@pytest.mark.parametrize("time_of, spec, ext, words", [
    ({"from": "now-6h", "to": "now"}, {"timezone": "Mars/Base"}, {}, "is not known here"),
    ({"from": "2026-12-01T00:00:00", "to": "2026-12-02T00:00:00"}, {"timezone": "Asia/Seoul"}, {}, "without an offset is read in Asia/Seoul"),
    ({"from": "now-6h", "to": "now"}, {}, {"timeFrom": "now/d"}, ps.pq.ROUNDED_IN_UTC),
    ({"from": "now-1d/d", "to": "now"}, {}, {}, ps.pq.ROUNDED_IN_UTC),
    ({"from": "now-90d", "to": "now"}, {}, {}, "only 31 days"),
    ({"from": "now-6h", "to": "1796083200000000"}, {}, {}, ps.pq.UNREAD_TIME),
    ({"from": "now-6h", "to": "soon"}, {}, {}, ps.pq.UNREAD_TIME),
])
async def test_where_a_range_may_differ_from_the_screens_the_three_tools_say_so(modules_on, gateway, monkeypatch, time_of, spec, ext, words):
    import app.api_screen_assist as assist

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster):
            return 200, json.dumps(_series(1.0)).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    doc = _doc({"u": {"kind": "timeseries", "title": "U", "ext": ext, "queries": [_q("up")]}})
    doc["spec"].update(spec, time=time_of)
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    state = await _state(gateway, doc)
    notes = [state.get("range_note", ""), state["panels"][0].get("range_note", "")]
    assert any(words in n for n in notes), state
    assert words in (await _analysis_status(gateway, "u"))["range_note"]
    queried = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "u"}))
    assert words in queried["range_note"]


async def test_a_long_range_that_ends_ahead_is_read_up_to_now_and_noted_once(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    seen = []

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster):
            seen.append((start, end))
            return 200, json.dumps(_series(1.0)).encode()
        return fetch

    now = 1812931200  # 2027-06-14 00:00 UTC
    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    monkeypatch.setattr("time.time", lambda: now)
    doc = _doc({"u": {"kind": "timeseries", "title": "U", "queries": [_q("up")]}, "note": {"kind": "text", "title": "N"}})
    doc["spec"]["time"] = {"from": "now/y", "to": "now/y"}
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    read = {"from": "2027-05-13T23:00:00Z", "to": "2027-06-14T00:00:00Z"}

    state = await _state(gateway, doc)
    assert state["range"] == read and ps.pq.ENDED_EARLY in state["range_note"] and "only 31 days" in state["range_note"]
    assert not any("range_note" in p or "range" in p for p in state["panels"])
    assert int(gateway.seen[-1].url.params["end"]) == now
    assert (await _analysis_status(gateway, "u"))["range"] == read and max(end for _start, end in seen) == now
    queried = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "u"}))
    assert queried["range"] == read and int(gateway.seen[-1].url.params["end"]) == now


@pytest.mark.parametrize("now, spec, asked_to, noted", [
    (1796000000, {"time": {"from": "now/d", "to": "now/d"}}, "2026-11-30T23:59:59Z", False),  # short: asked to its end
    (1797336000, {"time": {"from": "now/M", "to": "now/M"}}, "2026-12-31T23:59:59Z", False),  # a month of 31 days
    (1823500000, {"time": {"from": "now/M", "to": "now/M"}, "timezone": "Europe/London"}, "2027-10-31T23:59:59Z", False),  # 31 days and an hour
    (1796000000, {"time": {"from": "now+1d", "to": "now+90d"}}, "2027-02-28T00:53:20Z", False),  # all ahead
    (1799582400, {"time": {"from": "now/y", "to": "now/y"}}, "2027-01-10T12:00:00Z", True),  # ended at now, under 31 days
])
async def test_only_a_long_range_that_has_begun_is_ended_at_now_and_then_said(modules_on, gateway, monkeypatch, now, spec, asked_to, noted):
    import app.api_screen_assist as assist

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster):
            return 200, json.dumps(_series(1.0)).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    monkeypatch.setattr("time.time", lambda: now)
    doc = _doc({"u": {"kind": "timeseries", "title": "U", "queries": [_q("up")]}})
    doc["spec"].update(spec)
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    state = await _state(gateway, doc)
    assert state["range"]["to"] == asked_to, state["range"]
    assert (ps.pq.ENDED_EARLY in state.get("range_note", "")) is noted
    assert (await _analysis_status(gateway, "u"))["status"] == "ok"  # a month an hour over 31 days is still compared


@pytest.mark.parametrize("kind", ["timeseries", "text", "alertlist"])
@pytest.mark.parametrize("mark, words", [("missing", ps.plans.LIBRARY_NOT_READ), ("tooLarge", ps.plans.LIBRARY_TOO_LARGE)])
async def test_a_library_panel_that_was_not_read_is_said_so_by_the_three_tools(modules_on, gateway, kind, mark, words):
    doc = _doc({"lib": {"kind": kind, "libraryPanel": {"id": "l1", mark: True}}})
    shown = (await _state(gateway, doc))["panels"][0]
    assert (shown["state"], shown["reason"]) == ("not_read", words)
    assert (await _analysis_status(gateway, "lib"))["notes"] == [words]
    queried = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "lib"}))
    assert queried["not_read"] == words
    # the builder's check of such a document says the same, not that a query is to be added
    row = ps.plans.panels(doc, {}, 3600)[0]
    assert row.problem == (words if kind == "timeseries" else "")


async def test_a_panel_time_no_date_can_hold_leaves_the_dashboards_time(modules_on, gateway):
    doc = _doc({"u": {"kind": "timeseries", "title": "U", "ext": {"timeShift": "100000w"}, "queries": [_q("up")]}})
    gateway.answers[("GET", RANGE)] = (200, _series(1.0))
    state = await _state(gateway, doc)
    assert state["status"] == "ok" and "range" not in state["panels"][0]


@pytest.mark.parametrize("name", ["dashboards_get", "dashboards_versions", "dashboards_panel_query", "dashboards_panel_state", "dashboards_analysis"])
async def test_each_tool_marks_a_refusal_for_the_dashboards_cluster(modules_on, gateway, name):
    gateway.answers[("GET", PATH)] = (200, {"dashboard": DOC})
    gateway.answers[("GET", PATH + "/scope")] = (200, {"scope": {"cluster": "c1"}})

    def readable(cluster):
        return False

    readable.refused = []
    args = {"id": D1, **({"panel": "cpu"} if name in ("dashboards_panel_query", "dashboards_analysis") else {})}
    answer, _ = await module_ai_tools.call(module_ai_tools.get(name), args, authorization="Bearer t", cluster="c1", readable=readable)
    assert readable.refused == ["c1"] and module_ai_tools.NOT_FOUND in answer


def test_the_tools_are_not_there_while_the_module_is_off(modules_off):
    assert [module_ai_tools.get(n) for n in ("dashboards_panel_state", "dashboards_analysis")] == [None, None]


def test_the_two_new_tools_are_reads_and_the_fan_out_set_is_the_three_that_read_the_pool(modules_on):
    assert [module_ai_tools.get(n).writes for n in ("dashboards_panel_state", "dashboards_analysis")] == [False, False]
    assert ps.FAN_OUT_TOOLS == {"dashboards_panel_query", "dashboards_panel_state", "dashboards_analysis"}


def test_a_person_gets_ten_fan_out_calls_a_minute_and_each_person_has_their_own():
    clock = [100.0]
    limit = mcp_limits.FanOutLimit(10, now=lambda: clock[0])
    assert [limit.take("a") for _ in range(10)] == [None] * 10
    wait = limit.take("a")
    assert wait is not None and 1 <= wait <= 60
    assert limit.take("b") is None
    clock[0] += 61
    assert limit.take("a") is None


GRAFANA_DEFAULT = {"mode": "absolute", "steps": [{"value": None, "color": "green"}, {"value": 80, "color": "red"}]}


async def _judged(gateway, panel):
    gateway.answers[("GET", RANGE)] = (200, _series(2.5e8, 3.1e8))
    answer = await _state(gateway, _doc({"m": panel}))
    return answer["panels"][0]["thresholds"]


async def test_a_line_that_does_not_draw_its_thresholds_is_not_judged_by_a_default_step(modules_on, gateway):
    base = {"kind": "timeseries", "title": "Memory", "fieldDefaults": {"unit": "bytes", "thresholds": GRAFANA_DEFAULT}, "queries": [_q()]}
    view = await _judged(gateway, base)
    assert "not_judged" in view and "states" not in view and "critical" not in json.dumps(view)
    drawn = {**base, "ext": {"fieldConfig.defaults.custom": {"thresholdsStyle": {"mode": "dashed"}}}}
    assert (await _judged(gateway, drawn))["worst"] == "critical"


async def test_a_stat_is_judged_by_its_calc_and_not_when_mappings_overrides_or_colour_say_otherwise(modules_on, gateway):
    stat = {"kind": "stat", "title": "S", "fieldDefaults": {"thresholds": STEPS}, "queries": [_q()]}
    gateway.answers[("GET", RANGE)] = (200, {"available": True, "results": [{"metric": {"p": "a"}, "points": [{"t": 1, "v": 20.0}, {"t": 2, "v": 1.0}]}]})
    answer = await _state(gateway, _doc({"s": {**stat, "options": {"reduceOptions": {"calcs": ["max"]}}}}))
    assert answer["panels"][0]["thresholds"]["worst"] == "critical"
    answer = await _state(gateway, _doc({"s": stat}))
    assert answer["panels"][0]["thresholds"]["worst"] == "ok"
    for change, word in (({"options": {"reduceOptions": {"calcs": ["sum"]}}}, "sum"),
                         ({"fieldDefaults": {"thresholds": STEPS, "mappings": [{"type": "value"}]}}, "mappings"),
                         ({"overrides": [{"matcher": {"kind": "byName", "value": "a"}, "set": {"thresholds": STEPS}}]}, "override"),
                         ({"fieldDefaults": {"thresholds": STEPS, "color": {"mode": "palette-classic"}}}, "colour")):
        view = (await _state(gateway, _doc({"s": {**stat, **change}})))["panels"][0]["thresholds"]
        assert list(view) == ["not_judged"] and word in view["not_judged"], (word, view)


async def test_a_value_over_a_threshold_in_a_date_unit_is_told_with_its_date(modules_on, gateway):
    doc = _doc({"when": {"kind": "stat", "title": "When", "fieldDefaults": {"unit": "dateTimeAsIso", "thresholds": STEPS}, "queries": [_q()]}})
    gateway.answers[("GET", RANGE)] = (200, _series(1735372800000))
    answer = await _state(gateway, doc=doc)
    assert [o["value_date"] for o in answer["panels"][0]["thresholds"]["over"]] == ["2024-12-28 08:00:00+00:00"]
