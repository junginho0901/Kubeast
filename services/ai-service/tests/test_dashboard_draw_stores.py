"""The builder's check of a panel's store and kind (app/services/ai/dashboard_plan.py), read as the dashboards' screens
read a query (frontend/src/modules/dashboards/queries.ts): a LogQL metric query draws in a panel of numbers and is read
through the query pool's /logsearch/logql (now, then over the dashboard's time), a LogQL log query in a logs panel only,
and each wrong pairing is an error that says what to write instead."""
import pytest

from app.services.ai import dashboard_builder
from app.services.ai import dashboard_plan as plans


def _doc(panels):
    items = [{"panel": pid, "x": 0, "y": 8 * i, "w": 24, "h": 8} for i, pid in enumerate(panels)]
    return {"apiVersion": "kubeast.io/dashboards/v1alpha1", "kind": "Dashboard", "metadata": {"name": "d", "title": "D"},
            "spec": {"time": {"from": "now-6h", "to": "now"}, "panels": panels, "layout": {"items": items}}}


def _panel(kind, expr, store, **query):
    return {"kind": kind, "title": kind, "queries": [{"refId": "A", "store": store, "expr": expr, **query}]}


METRIC = 'sum by (pod) (count_over_time({app="web"} |= "error" [$__auto]))'
LOG = '{app="web"} |= "error"'


def test_a_logql_query_is_a_metric_query_as_the_screens_tell_them_apart():
    for q in ('{app="web"}', '  {app="web"} |= "x"', '# lines\n{app="web"} | json', ""):
        assert not plans.is_logql_metric(q), q
    for q in ('rate({app="web"}[1m])', 'sum by (pod) (count_over_time({a="b"}[5m]))', '# errors\ncount_over_time({a="b"}[5m])',
              '(rate({a="b"}[1m]))', '1 + sum(rate({a="b"}[1m]))'):
        assert plans.is_logql_metric(q), q


def test_a_logql_metric_query_is_checked_in_a_panel_of_numbers_and_refused_elsewhere():
    doc = _doc({kind: _panel(kind, METRIC, "loki") for kind in plans.NUMERIC_KINDS} | {
        "logs": _panel("logs", METRIC, "loki"), "log-in-stat": _panel("stat", LOG, "loki"), "log-in-logs": _panel("logs", LOG, "loki"),
        "prom-in-logs": _panel("logs", "up", "prometheus")})
    rows = {r.id: r for r in plans.panels(doc, {}, 21600)}
    for kind in plans.NUMERIC_KINDS:
        q = rows[kind].queries[0]
        assert (q.check, q.sent) == ("pending", 'sum by (pod) (count_over_time({app="web"} |= "error" [1m]))'), kind
    assert rows["logs"].queries[0].check == "error" and "LogQL metric query draws numbers" in rows["logs"].queries[0].message
    assert "timeseries, stat, gauge, bargauge or table" in rows["logs"].queries[0].message
    assert rows["log-in-stat"].queries[0].check == "error" and "log query draws lines, in a logs panel only" in rows["log-in-stat"].queries[0].message
    assert "count_over_time" in rows["log-in-stat"].queries[0].message
    assert rows["log-in-logs"].queries[0].check == "pending"
    assert (rows["prom-in-logs"].queries[0].check, rows["prom-in-logs"].queries[0].message) == ("error", "a logs panel draws Loki queries only")


class _Answer:
    def __init__(self, status, body):
        self.status_code, self._body, self.text, self.headers = status, body, "", {}

    def json(self):
        return self._body


class _Pool:
    """The query pool's /logsearch/logql as the gateway answers it: `instant` and `range` are the bodies (or (status,
    body)) of a read at one time and of a read over the range; each request is kept."""

    def __init__(self, instant, ranged):
        self.instant, self.ranged, self.seen = instant, ranged, []

    async def request(self, method, path, params=None):
        self.seen.append((method, path, dict(params or {})))
        answer = self.instant if (params or {}).get("instant") == "true" else self.ranged
        return _Answer(*answer) if isinstance(answer, tuple) else _Answer(200, answer)


def _query(expr=METRIC):
    return plans.Query(panel="p", ref="A", store="loki", expr=expr, sent=expr.replace("$__auto", "1m"))


@pytest.mark.asyncio
async def test_a_logql_metric_query_is_read_now_then_over_the_dashboards_time():
    now = 1_796_342_400.0  # 2026-12-04T00:00:00Z
    pool = _Pool({"resultType": "vector", "series": [{"metric": {"pod": "web-1"}, "points": [{"t": now, "v": 3}]}], "seriesTotal": 1}, {})
    q = _query()
    await dashboard_builder._read(pool, q, "c1", 21600, now)
    assert (q.check, q.series) == ("ok", 1)
    assert pool.seen == [("GET", dashboard_builder.LOG_METRIC_PATH, {"q": q.sent, "start": "2026-12-03T18:00:00Z", "end": "2026-12-04T00:00:00Z", "cluster": "c1", "instant": "true"})]

    pool = _Pool({"resultType": "vector", "series": [], "seriesTotal": 0},
                 {"resultType": "matrix", "series": [{"metric": {}, "points": [{"t": now - 60, "v": 1}]}, {"metric": {}, "points": []}], "seriesTotal": 140})
    q = _query()
    await dashboard_builder._read(pool, q, "c1", 21600, now)
    assert (q.check, q.series, q.message) == ("ok", 140, "no value now: its series are in the dashboard's time")
    assert pool.seen[1][2]["step"] == 180 and "instant" not in pool.seen[1][2]

    pool = _Pool({"resultType": "vector", "series": [], "seriesTotal": 0}, {"resultType": "matrix", "series": [], "seriesTotal": 0})
    q = _query()
    await dashboard_builder._read(pool, q, "c1", 21600, now)
    assert (q.check, q.message) == ("empty", "no series now or in the dashboard's time")


@pytest.mark.asyncio
async def test_a_refused_or_misread_logql_metric_query_says_so():
    now = 1_796_342_400.0
    q = _query()
    await dashboard_builder._read(_Pool((403, {"detail": "forbidden: the cluster does not let you read pod logs in apps"}), {}), q, "c1", 3600, now)
    assert (q.check, q.message) == ("forbidden", "forbidden: the cluster does not let you read pod logs in apps")
    q = _query()
    wait = await dashboard_builder._read(_Pool((429, {"detail": "too many dashboard log queries"}), {}), q, "c1", 3600, now)
    # the query pool's minute is no answer of the query: busy (not checked), and the wait it advised comes back
    assert q.check == "busy" and "429" in q.message and wait == dashboard_builder.BUSY_WAIT_SECONDS
    q = _query()
    await dashboard_builder._read(_Pool({"resultType": "streams", "lines": []}, {}), q, "c1", 3600, now)
    assert q.check == "error" and "logs panel only" in q.message


SEARCH = '{ resource.service.name = "cart" && status = error }'
RATE = '{ resource.service.name = "cart" } | rate() by (span.http.route)'


def test_a_traceql_query_is_a_metrics_query_as_the_screens_tell_them_apart():
    for q in (SEARCH, "{}", '{ name = "rate(x)" }', '{ .a = 1 } | select(span.b)', '{ .a = 1 } | count() > 2'):
        assert not plans.is_traceql_metrics(q), q
    for q in (RATE, "{} | count_over_time()", '{ duration > 1s } | quantile_over_time(duration, .99) by (resource.service.name)',
              "{} | histogram_over_time(duration)", "{ status = error } |compare({ .a = 1 })"):
        assert plans.is_traceql_metrics(q), q


def test_a_tempo_query_is_checked_in_the_panels_that_draw_it_and_refused_elsewhere():
    doc = _doc({"search": _panel("table", SEARCH, "tempo"), "rate-stat": _panel("stat", RATE, "tempo"), "rate-table": _panel("table", RATE, "tempo"),
                "search-stat": _panel("stat", SEARCH, "tempo"), "search-logs": _panel("logs", SEARCH, "tempo"), "rate-logs": _panel("logs", RATE, "tempo"),
                "alerts": _panel("table", "x", "alertmanager")})
    rows = {r.id: r for r in plans.panels(doc, {}, 21600)}
    for pid in ("search", "rate-stat", "rate-table"):
        assert rows[pid].queries[0].check == "pending", pid
    assert rows["search-stat"].queries[0].check == "error" and "TraceQL search draws its traces in a table panel" in rows["search-stat"].queries[0].message
    assert "rate()" in rows["search-stat"].queries[0].message
    assert rows["search-logs"].queries[0].check == "error" and "table panel" in rows["search-logs"].queries[0].message
    assert rows["rate-logs"].queries[0].check == "error" and "TraceQL metrics query draws numbers" in rows["rate-logs"].queries[0].message
    assert rows["alerts"].queries[0].message == "store 'alertmanager' is not drawn yet: use prometheus, loki or tempo"


class _Paths:
    """The query pool's trace routes as the gateway answers them: path → body or (status, body); each request kept."""

    def __init__(self, answers):
        self.answers, self.seen = answers, []

    async def request(self, method, path, params=None):
        self.seen.append((method, path, dict(params or {})))
        answer = self.answers[path]
        return _Answer(*answer) if isinstance(answer, tuple) else _Answer(200, answer)


def _tempo(expr):
    return plans.Query(panel="p", ref="A", store="tempo", expr=expr, sent=expr)


@pytest.mark.asyncio
async def test_a_tempo_query_is_read_as_its_panel_reads_it():
    now = 1_796_342_400.0
    pool = _Paths({dashboard_builder.TRACE_SEARCH_PATH: {"traces": [{"traceId": "ab", "matched": 1, "spans": []}]}})
    q = _tempo(SEARCH)
    await dashboard_builder._read(pool, q, "c1", 3600, now)
    assert (q.check, q.series) == ("ok", 1)
    assert pool.seen == [("GET", dashboard_builder.TRACE_SEARCH_PATH, {"q": SEARCH, "start": "2026-12-03T23:00:00Z", "end": "2026-12-04T00:00:00Z", "cluster": "c1", "limit": 1, "spss": 1})]

    q = _tempo(SEARCH)
    await dashboard_builder._read(_Paths({dashboard_builder.TRACE_SEARCH_PATH: {"traces": []}}), q, "c1", 3600, now)
    # read once more with its resource conditions alone, which answer nothing either
    assert q.check == "empty" and q.message.startswith("no trace in the dashboard's time; none of its resource conditions")

    pool = _Paths({dashboard_builder.TRACE_METRICS_PATH: {"series": [{"metric": {}, "points": [{"t": now, "v": 0.5}]}], "seriesTotal": 3}})
    q = _tempo(RATE)
    await dashboard_builder._read(pool, q, "c1", 21600, now)
    assert (q.check, q.series) == ("ok", 3) and pool.seen[0][2]["step"] == 180

    q = _tempo(RATE)
    await dashboard_builder._read(_Paths({dashboard_builder.TRACE_METRICS_PATH: {"series": [{"metric": {}, "points": []}]}}), q, "c1", 600, now)
    assert (q.check, q.message) == ("empty", "no series in the dashboard's time")


@pytest.mark.asyncio
async def test_a_tempo_that_serves_no_traceql_metrics_or_refuses_says_so():
    now = 1_796_342_400.0
    words = "this Tempo does not serve TraceQL metrics: Tempo 3.0 or later serves them, and Tempo 2.4 to 2.x with the metrics-generator's local-blocks processor"
    q = _tempo(RATE)
    await dashboard_builder._read(_Paths({dashboard_builder.TRACE_METRICS_PATH: (404, {"detail": words})}), q, "c1", 3600, now)
    assert (q.check, q.message) == ("error", words)
    q = _tempo(SEARCH)
    await dashboard_builder._read(_Paths({dashboard_builder.TRACE_SEARCH_PATH: (403, {"detail": "your grant on this cluster is limited to namespaces"})}), q, "c1", 3600, now)
    assert q.check == "forbidden"
    q = _tempo('{ rootServiceName = "x" }')
    await dashboard_builder._read(_Paths({dashboard_builder.TRACE_SEARCH_PATH: (400, {"detail": "invalid TraceQL: \"rootServiceName\" reads spans outside your scope"})}), q, "c1", 3600, now)
    assert q.check == "error" and "outside your scope" in q.message


TRACE_ID = "0af7651916cd43dd8448eb211c80319c"


def test_a_traces_panel_takes_one_trace_id_and_nothing_else():
    assert "traces" in plans.DRAWN_KINDS and {"heatmap", "histogram", "barchart", "piechart"} <= set(plans.DRAWN_KINDS)
    assert len(plans.DRAWN_KINDS) == 30
    assert plans.trace_id_of(f" {TRACE_ID.upper()} ") == TRACE_ID and plans.trace_id_of(f'{{ trace:id = "{TRACE_ID}" }}') == TRACE_ID
    for q in ("", SEARCH, TRACE_ID + "0", f'{{ trace:id = "{TRACE_ID}" && status = error }}'):
        assert plans.trace_id_of(q) is None, q
    variables = [{"name": "traceId", "kind": "textbox", "current": {"value": TRACE_ID}}, {"name": "empty", "kind": "textbox", "current": {"value": ""}}]
    doc = _doc({"by-id": _panel("traces", TRACE_ID, "tempo"), "by-var": _panel("traces", "$traceId", "tempo"), "no-value": _panel("traces", "$empty", "tempo"),
                "search": _panel("traces", SEARCH, "tempo"), "prom": _panel("traces", "up", "prometheus"), "logs": _panel("traces", LOG, "loki")})
    doc["spec"]["variables"] = variables
    rows = {r.id: r for r in plans.panels(doc, plans.values_of(doc), 21600)}
    assert (rows["by-id"].queries[0].check, rows["by-id"].queries[0].sent) == ("pending", TRACE_ID)
    assert (rows["by-var"].queries[0].check, rows["by-var"].queries[0].sent) == ("pending", TRACE_ID)
    assert (rows["no-value"].queries[0].check, rows["no-value"].queries[0].message) == ("unchecked", "its trace ID comes from a variable with no value yet")
    assert rows["search"].queries[0].check == "error" and rows["search"].queries[0].message == plans.TRACES_QUERY
    assert rows["prom"].queries[0].check == "error" and "store tempo" in rows["prom"].queries[0].message
    assert rows["logs"].queries[0].check == "error" and "Tempo trace only" in rows["logs"].queries[0].message


@pytest.mark.asyncio
async def test_a_traces_panels_trace_is_read_by_its_id():
    now = 1_796_342_400.0
    pool = _Paths({dashboard_builder.TRACE_PATH: {"traceId": TRACE_ID, "spans": [{"spanId": "a"}, {"spanId": "b"}], "hidden": 1}})
    q = _tempo(TRACE_ID)
    await dashboard_builder._read(pool, q, "c1", 3600, now)
    assert (q.check, q.series) == ("ok", 2) and pool.seen == [("GET", dashboard_builder.TRACE_PATH, {"id": TRACE_ID, "cluster": "c1"})]
    q = _tempo(TRACE_ID)
    await dashboard_builder._read(_Paths({dashboard_builder.TRACE_PATH: (404, {"detail": "trace not found"})}), q, "c1", 3600, now)
    assert (q.check, q.message) == ("empty", "no span of this trace in the cluster or namespaces this person may read")


def _screens_list(file: str, name: str) -> tuple:
    import re
    from pathlib import Path

    src = (Path(__file__).resolve().parents[3] / "frontend/src/modules/dashboards" / file)
    if not src.exists():
        pytest.skip("the frontend is not in this checkout")
    body = re.search(name + r"[^=]*=\s*\[([^\]]*)\]", src.read_text()).group(1)
    return tuple(re.findall(r"'([A-Za-z-]+)'", body))


def test_the_kind_lists_are_the_screens_lists_and_name_the_five_state_kinds():
    assert plans.DRAWN_KINDS == _screens_list("model.ts", "DRAWN_KINDS")
    assert plans.NUMERIC_KINDS == _screens_list("queries.ts", "NUMERIC_KINDS")
    five = ("state-timeline", "status-history", "trend", "xychart", "candlestick")
    rows = {r.id: r for r in plans.panels(_doc({k: _panel(k, "up", "prometheus") for k in five}), {}, 21600)}
    for kind in five:
        assert kind in plans.DRAWN_KINDS and kind in plans.NUMERIC_KINDS
        assert rows[kind].problem == "", (kind, rows[kind].problem)


def test_the_kinds_of_numbers_are_drawn_kinds():
    assert set(plans.NUMERIC_KINDS) <= set(plans.DRAWN_KINDS)
    assert plans.DRAWN_STORES[:2] == ("prometheus", "loki")
