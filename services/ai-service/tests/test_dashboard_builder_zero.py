"""A log or trace query of a draft that answers nothing is read once more with only what selects (the log store's labels
read with levels=only, a TraceQL query's resource conditions), so that "no error line" keeps no dashboard from its card
while a name nothing has still does (app/services/ai/dashboard_builder.py)."""
import json

import httpx
import pytest

from app.services.ai import dashboard_builder, dashboard_plan as plans
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import _doc, _panel, _person  # noqa: F401
from tests.test_dashboard_builder_fix import _create, _pool, _valid_or

NOW = 1_796_342_400.0
LABELS = "/api/v1/obs/logsearch/labels"
NAMES = ["detected_level", "severity", "log.level", "lvl"]
TEXT = {"error": '|~ "level=err"', "warning": '|~ "level=warn"', "warning_or_worse": '|~ "level=(warn|err)"'}


def _levels(name="detected_level", lines=100, with_level=88, values=("info", "error"), **more):
    return {"lines": lines, "with_level": with_level, "name": name if with_level else "", "kind": "metadata",
            "values": [{"value": v, "lines": 1} for v in values] if with_level else [], "metadata_names": [name] if with_level else [],
            "filters": {}, "text_filters": TEXT, "unclassified": [], "failed": "", **more}


class _Answer:
    def __init__(self, status, body):
        self.status_code, self._body, self.text, self.headers = status, body, "", {}

    def json(self):
        return self._body


class _Pool:
    """A log store with nothing for the query itself, and `labels` for the read of what selects."""

    def __init__(self, labels=None, status=200, traces=(), selector=""):
        self.labels, self.status, self.traces, self.seen = labels, status, list(traces), []
        self.selector = selector  # what the level read says it selected

    async def request(self, method, path, params=None):
        self.seen.append((path, dict(params or {})))
        if path == LABELS:
            return _Answer(self.status, {"values": ["app"]} if self.labels is None else {"values": ["app"], "levels": self.labels, "selector": self.selector})
        if path == dashboard_builder.TRACE_SEARCH_PATH:
            return _Answer(200, {"traces": self.traces.pop(0) if self.traces else []})
        if path == dashboard_builder.LOG_METRIC_PATH:
            return _Answer(200, {"resultType": "matrix", "series": []})
        return _Answer(200, {"lines": [], "series": []})


async def _read(expr, pool, store="loki"):
    q = plans.Query(panel="p", ref="A", store=store, expr=expr, sent=expr)
    await dashboard_builder._read(pool, q, "c1", 3600, NOW)
    return q


def _errors(name, value="error"):
    return f'{{app="shop"}} | {name}=~"(?i)({value}|err)"'


@pytest.mark.parametrize("name", NAMES)
@pytest.mark.parametrize("counted", [False, True])
async def test_lines_that_are_there_with_no_error_among_them_are_a_true_zero(name, counted):
    expr = f"sum(count_over_time({_errors(name)}[5m]))" if counted else _errors(name)
    pool = _Pool(_levels(name, values=("info",)))
    q = await _read(expr, pool)
    assert (q.check, q.series) == ("ok", 0) and "are there" in q.message
    (params,) = [p for path, p in pool.seen if path == LABELS]
    assert (params["levels"], params["q"], params["cluster"]) == ("only", expr, "c1") and params["start"] < params["end"]


async def test_selectors_that_match_no_line_stay_empty_and_name_them():
    q = await _read(_errors("detected_level"), _Pool(_levels(lines=0, with_level=0)))
    assert q.check == "empty" and '{app="shop"}' in q.message


@pytest.mark.parametrize("values, key", [("error|fatal", "error"), ("warn", "warning"), ("warn|error", "warning_or_worse")])
async def test_a_level_filter_on_lines_with_no_level_is_empty_with_the_text_filter(values, key):
    q = await _read(f'{{app="shop"}} | detected_level=~"{values}"', _Pool(_levels(with_level=0)))
    assert q.check == "empty" and q.message.endswith(TEXT[key]) and len(q.message) <= plans.MAX_MESSAGE_CHARS


async def test_a_word_in_lines_with_no_level_is_a_true_zero():
    q = await _read('{app="shop"} |= "level=error"', _Pool(_levels(with_level=0)))
    assert q.check == "ok"


@pytest.mark.parametrize("expr, values", [('{app="a"} | severity="eror"', ("info",)), ('{app="a"} | severity=~"E5"', ("info",)),
                                          ('{app="a"} | severity="error"', ("ERROR", "INFO"))])
async def test_a_level_value_nothing_writes_is_empty_with_the_values_seen(expr, values):
    q = await _read(expr, _Pool(_levels("severity", values=values)))
    assert q.check == "empty" and values[0] in q.message


async def test_a_level_under_a_name_the_lines_do_not_carry_is_empty():
    q = await _read('{app="a"} | level="error"', _Pool(_levels("log.severity")))
    assert q.check == "empty" and "log.severity" in q.message


@pytest.mark.parametrize("expr", ['{app="a"} severity:~"(?i)^(error|err)$"', '{app="a"} severity:error', '{app="a"} "severity":="error"',
                                  '{app="a"} severity:in(error,fatal)', '{app="a"} -severity:debug'])
async def test_logsql_level_filters_are_read(expr):
    q = await _read(expr, _Pool(_levels("severity", values=("info",)), selector='{app="a"}'), store="victorialogs")
    assert q.check == "ok"
    if "-severity" not in expr:
        q = await _read(expr, _Pool(_levels("severity", with_level=0)), store="victorialogs")
        assert q.check == "empty"


async def test_a_parsed_level_cannot_be_told_and_stays_empty():
    q = await _read('{app="a"} | json | level="error"', _Pool(_levels()))
    assert q.check == "empty"


@pytest.mark.parametrize("pool", [_Pool(None), _Pool({"failed": "timeout", "lines": 0}), _Pool(_levels(), status=500)])
async def test_without_the_levels_answer_the_query_stays_empty_as_before(pool):
    q = await _read(_errors("detected_level"), pool)
    assert (q.check, q.message) == ("empty", "no log line in the dashboard's time")


async def test_a_refused_read_of_what_selects_leaves_the_query_empty():
    q = await _read(_errors("detected_level"), _Pool(_levels(), status=429))
    assert q.check == "empty" and "429" in q.message


@pytest.mark.parametrize("expr, selected", [
    ('{ resource.service.name = "cart" && status = error }', '{ resource.service.name = "cart" }'),
    ('{ resource.service.name="cart" && duration > 1s } | rate()', '{ resource.service.name="cart" }'),
    ("{ status = error }", "{ }")])
async def test_a_trace_query_is_read_again_with_its_resource_conditions(expr, selected):
    found = [{"traceId": "ab"}]
    pool = _Pool(traces=([found] if "rate" in expr else [[], found]))
    pool.labels = None
    original = pool.request

    async def request(method, path, params=None):
        if path == dashboard_builder.TRACE_METRICS_PATH:
            return _Answer(200, {"series": []})
        return await original(method, path, params)

    pool.request = request
    q = await _read(expr, pool, store="tempo")
    assert (q.check, q.series) == ("ok", 0) and pool.seen[-1][1]["q"] == selected
    none = _Pool()
    q = await _read(expr.replace(" | rate()", ""), none, store="tempo")
    assert q.check == "empty" and none.seen[-1][1]["q"] == selected


@pytest.mark.parametrize("expr", ['{ status = error } || { resource.a = "b" }', '{ .a = 1 } >> { status = error }',
                                  '{ resource.a = "b" || status = error }', '{ .service.name = "cart" && status = error }',
                                  '{ resource.service.name = "cart" }'])
async def test_a_trace_query_that_cannot_be_parted_stays_empty_with_one_read(expr):
    pool = _Pool()
    q = await _read(expr, pool, store="tempo")
    assert q.check == "empty" and len(pool.seen) == 1


async def test_no_error_line_in_a_namespace_makes_a_card_and_a_wrong_name_does_not(modules_on, monkeypatch):
    def store(request):
        if request.url.path == LABELS:
            there = 'app="shop"' in request.url.params["q"]
            return httpx.Response(200, json={"values": [], "levels": _levels(values=("info",)) if there else _levels(lines=0, with_level=0)})
        if request.url.path == dashboard_builder.LOG_METRIC_PATH:
            return httpx.Response(200, json={"resultType": "matrix", "series": []})
        return httpx.Response(200, json={"lines": []})

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, store))
    try:
        made = await _create(_person(), _doc({"logs": _panel("logs", "Errors", _errors("detected_level"), store="loki")}), now=NOW)
        wrong = await _create(_person(), _doc({"logs": _panel("logs", "Errors", '{app="shpo"}', store="loki")}), now=NOW)
    finally:
        await client.aclose()
    assert made.answer is None and "are there" in made.plan["panels"][0]["queries"][0]["message"]
    assert json.loads(wrong.answer)["problems"][0]["check"] == "empty"


async def test_a_query_that_selects_and_nothing_more_is_no_true_zero():
    for expr in ('sum(rate({app="web"}[5m]))', 'sum(rate({app="web"} | json [5m]))',
                 'sum(avg_over_time({app="web"} | logfmt | unwrap durationn [5m]))',
                 'sum(avg_over_time({app="web"} |= "x" | unwrap durationn [5m]))'):
        q = await _read(expr, _Pool(_levels()))
        assert q.check == "empty", expr
    for expr in ('sum(count_over_time({app="web"}[5m])) > 10', '{app="web"} | pod_name="x"'):
        q = await _read(expr, _Pool(_levels()))
        assert q.check == "ok", expr


@pytest.mark.parametrize("expr", ['{ resource.service.name = "web" } | rate()',
                                  '{ resource.service.name = "web" } | quantile_over_time(duration, .95)',
                                  '{ resource.service.name = "web" } | rate() with (sample=true)'])
async def test_a_metric_of_a_service_alone_is_no_true_zero(expr):
    pool = _Pool(traces=[[{"traceId": "ab"}]])
    q = await _read(expr, pool, store="tempo")
    assert q.check == "empty" and not [p for p, _ in pool.seen if p == dashboard_builder.TRACE_SEARCH_PATH]


@pytest.mark.parametrize("expr, selected", [
    ('{ resource.service.name =~ "nosuch.*" && status = error }', '{ resource.service.name =~ "nosuch.*" }'),
    ('{ resource.service.name =~ "nosuch|gone" && status = error }', '{ resource.service.name =~ "nosuch|gone" }'),
    ('{ resource.service.name = "web" && resource.k8s.namespace.name =~ "nosuch" && status = error }',
     '{ resource.service.name = "web" && resource.k8s.namespace.name =~ "nosuch" }'),
    ('{ rootServiceName = "nosuch" && status = error }', None), ('{ trace:rootService =~ "no.*" && status = error }', None)])
async def test_a_service_picked_by_a_regex_or_as_the_root_that_nothing_has_stays_empty(expr, selected):
    pool = _Pool()
    q = await _read(expr, pool, store="tempo")
    assert q.check == "empty"
    assert pool.seen[-1][1]["q"] == (selected or expr)


@pytest.mark.parametrize("expr", ['kubernetes.namespace_name:="nosuch" severity:="error"', 'namespace:=nosuch'])
async def test_logsql_without_a_stream_selector_selects_nothing_to_compare(expr):
    q = await _read(expr, _Pool(_levels("severity")), store="victorialogs")
    assert q.check == "empty" and "are there" not in q.message


@pytest.mark.parametrize("expr", ['{app="a"} severity:i(error)', '{app="a"} severity:contains_any(error, fatal)',
                                  '{app="a"} lvl:(error OR fatal)'])
async def test_a_level_filtered_through_a_function_is_not_judged(expr):
    q = await _read(expr, _Pool(_levels("severity")), store="victorialogs")
    assert (q.check, q.message) == ("empty", "no log line in the dashboard's time")


async def test_a_level_not_seen_says_how_many_lines_were_looked_at():
    q = await _read('{app="web"} | detected_level="debug"', _Pool(_levels(values=("info",))))
    assert q.check == "empty" and "none of the newest 100 lines" in q.message and "nothing writes" not in q.message


# the selector a VictoriaLogs level read answers: the person's scope, then the query's stream and own-name filters
# (k8s-service logsearch vlSelecting)
@pytest.mark.parametrize("expr,selector,check", [
    ('{app="web"} level:=error', '{app="web"}', "ok"),
    ('{app="web"} level:=error | stats count() n', '{app="web"}', "ok"),
    ('{app="web"} level:=error', '{"namespace"="shop"} {app="web"}', "ok"),
    ('namespace:=shop level:=error', 'namespace:=shop', "ok"),
    ('{app="web"} -pod:=x level:=error', '{app="web"} -pod:=x', "ok"),
    ('{app="web"} not pod:=x level:=error', '{app="web"} not pod:=x', "ok"),
    ('{app="web"} level:=error namspace:=nosuch', '{app="web"}', "empty"),
    ('{app="web"} level:=error "no such words"', '{app="web"}', "empty"),
    ('{app="web"} level:=error | namspace:=nosuch | stats count() n', '{app="web"}', "empty"),
])
async def test_a_victorialogs_error_zero_is_true_only_where_the_level_read_held_the_other_filters(expr, selector, check):
    q = await _read(expr, _Pool(_levels("level", values=("info",)), selector=selector), store="victorialogs")
    assert q.check == check
