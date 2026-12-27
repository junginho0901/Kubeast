"""What a draft's written and template panels must not do: say a store is not there when it was not read, leave the
board's variables behind, pass an app that does not exist as zero, block a healthy one, or drop what the model wrote
without saying. Each through the card, against a gateway that refuses what the dashboards service refuses."""
import copy
import json
import time

import pytest

from app.services.ai import dashboard_builder, dashboard_draft, dashboard_fill, dashboard_material, dashboard_pieces, features, module_ai_tools
from app.services.ai import dashboard_plan as plans
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, _person, gateway, reads  # noqa: F401
from tests.test_dashboard_pieces import LOKI, board, piece, sources
from tests.test_dashboard_templates_from import TEMPLATES
from tests.test_module_ai_tools import WRITER  # noqa: F401

LOGS, LABELS = dashboard_builder.LOGS_PATH, dashboard_builder.LOG_LABELS_PATH
NAMES, PROM = dashboard_builder.METRIC_NAMES_PATH, dashboard_builder.INSTANT_PATH
SEARCH = dashboard_builder.TRACE_SEARCH_PATH
NO_LINES = (200, {"lines": []})


def material(**kw):
    base = dict(log_state="ok", log_names=["namespace", "app"], levels=LOKI, trace_state="ok",
                trace_names=["resource.service.name", "span.app"])
    return dashboard_material.Material("c1", **{**base, **kw})


def serve(gateway, names=("up",), templates=True):
    if templates:
        gateway.answers[("GET", dashboard_builder.TEMPLATES_PATH)] = (200, {"items": TEMPLATES})
    gateway.answers[("GET", NAMES)] = (200, {"available": True, "values": list(names), "names": ["service", "status_code", "le"]})


def cpu_names():
    spec = next(t for t in TEMPLATES if t["id"] == "k8s-app")["dashboard"]["spec"]
    return sorted({n for q in spec["panels"]["cpu"]["queries"] for n in dashboard_fill.metric_names_of(q["expr"])})


async def card(doc, held=None, service=None, **args):
    service = service or _person()
    service.dashboard_material = held if held is not None else material()
    return await dashboard_builder.card(service, module_ai_tools.get("dashboards_create"), {"dashboard": doc, **args},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


def panels(made):
    return made.args["dashboard"]["spec"]["panels"]


def codes(made):
    return [n["code"] for n in made.plan.get("filled") or []]


def answer(made):
    return json.loads(made.answer)


def shop(**current):
    return [{"name": name, "current": value} for name, value in current.items()]


def with_variables(panels_, variables):
    d = board(panels_)
    d["spec"]["variables"] = variables
    return d


# --- a store that was not read is not one that is not there -------------------------------------------------------------

async def test_a_store_not_offered_is_told_apart_from_one_not_read(modules_on, gateway, monkeypatch):
    serve(gateway)
    doc = with_variables({"e": piece("logs/errors"), "a": {"kind": "timeseries", "title": "Up", "queries": [
        {"refId": "A", "store": "prometheus", "expr": "up"}]}}, [])
    off = material(log_state="not_offered", trace_state="not_offered")

    async def unknown(*_a):
        return None

    monkeypatch.setattr(features, "fetch_features", unknown)
    service = _person()
    service.k8s_service = object()
    made = await card(doc, off, service)
    assert dashboard_builder.pending_fields(made.plan)["not_put"][0]["why"] == "unread"

    async def none(*_a):
        return {}

    monkeypatch.setattr(features, "fetch_features", none)
    made = await card(doc, material(log_state="not_offered"), service)
    assert dashboard_builder.pending_fields(made.plan)["not_put"][0]["why"] == "no_store"


async def test_a_role_that_may_not_read_a_store_gets_no_panel_of_it(modules_on, gateway):
    serve(gateway)
    from app.services.ai import permissions

    real = permissions.tool_refusal
    permissions.tool_refusal = lambda service, tool, args=None: "no" if tool in ("loki_labels", "traces_tags") else real(service, tool, args)
    try:
        made = await card(board({"e": piece("logs/errors"), "s": piece("traces/slow"), "u": {"kind": "timeseries", "title": "Up",
                                 "queries": [{"refId": "A", "store": "prometheus", "expr": "up"}]}}))
    finally:
        permissions.tool_refusal = real
    assert [r["why"] for r in dashboard_builder.pending_fields(made.plan)["not_put"]] == ["forbidden", "forbidden"]
    assert list(panels(made)) == ["u"]


# --- variables ----------------------------------------------------------------------------------------------------------

async def test_a_template_variable_the_person_must_choose_needs_its_first_value(modules_on, gateway):
    serve(gateway, names=cpu_names())
    written = board({"a": {"from": "k8s-app/cpu"}})
    service = _person()
    made = await card(written, service=service)
    assert made.plan is None and "$namespace" not in answer(made)["problems"][0]
    assert '"name": "namespace"' in answer(made)["problems"][0] and '"name": "deployment"' in answer(made)["problems"][0]
    assert service.dashboard_sent["spec"]["panels"] == written["spec"]["panels"]  # operations apply to what was written
    made = await card(with_variables({"a": {"from": "k8s-app/cpu"}}, shop(namespace="shop", deployment="web")), service=service)
    assert made.answer is None, made.answer
    assert "from" not in service.dashboard_sent["spec"]["panels"]["a"]


async def test_a_template_variable_that_need_not_be_chosen_opens_at_the_first_and_is_said(modules_on, gateway):
    exprs = next(t for t in TEMPLATES if t["id"] == "k8s-workloads")["dashboard"]["spec"]["panels"]
    pid = next(p for p, v in exprs.items() if "$namespace" in json.dumps(v))
    serve(gateway, names=sorted({n for q in exprs[pid]["queries"] for n in dashboard_fill.metric_names_of(q["expr"])}))
    made = await card(board({"a": {"from": f"k8s-workloads/{pid}"}}))
    assert made.plan and "first_value_unset" in codes(made)
    assert dashboard_builder.pending_fields(made.plan)["open_at_the_first_of_the_list"] == "$namespace"
    assert any(n["before"] == "$namespace" for n in made.plan["filled"] if n["code"] == "first_value_unset")


def test_a_where_that_is_a_variable_s_first_value_follows_the_variable():
    namespace = {"name": "namespace", "kind": "query", "query": {"fn": "label_values", "label": "namespace"},
                 "current": {"text": "shop", "value": "shop"}}
    doc = with_variables({"e": piece("logs/errors", where={"namespace": "shop", "app": "web"}),
                          "s": piece("traces/slow", where={"resource.k8s.namespace.name": "shop"})}, [namespace])
    src = sources()
    src.log_names, src.trace_names = ["namespace", "app"], ["resource.k8s.namespace.name"]
    out, *_ = dashboard_pieces.expand(doc, src)
    error = out["spec"]["panels"]["e"]
    assert error["queries"][0]["expr"].startswith('{namespace="$namespace", app="web"}')
    assert error["title"] == "Error log lines (web)" and error["description"] == 'Only app="web".'
    assert out["spec"]["panels"]["s"]["queries"][0]["expr"] == '{ resource.k8s.namespace.name="$namespace" && duration > 1s }'
    several = {**namespace, "multi": True, "current": {"text": "shop", "value": ["shop"]}}
    doc = with_variables({"e": piece("logs/errors"), "s": piece("traces/slow", where={"resource.k8s.namespace.name": "shop"})}, [several])
    out, *_ = dashboard_pieces.expand(doc, src)
    assert out["spec"]["panels"]["e"]["queries"][0]["expr"].startswith('{namespace=~"$namespace"}')
    assert '"shop"' in out["spec"]["panels"]["s"]["queries"][0]["expr"]  # the trace screen writes no regex for it
    src.backend = "victorialogs"
    out, *_ = dashboard_pieces.expand(doc, src)
    assert out["spec"]["panels"]["e"]["queries"][0]["expr"].startswith('namespace:="shop"')
    out, *_ = dashboard_pieces.expand(with_variables({"e": piece("logs/errors", where={"namespace": "$namespace"})}, [several]), src)
    assert out["spec"]["panels"]["e"]["queries"][0]["expr"].startswith('namespace:~"^$namespace$"')


def test_a_logsql_exact_match_becomes_a_regular_expression_for_several_values():
    expr = 'namespace:="$namespace" x'
    value = plans.Value("shop|web", regex=True)
    assert plans.written(expr, {"namespace": value}, 60) == 'namespace:~"shop|web" x'
    assert plans.written('up{namespace="$namespace"}', {"namespace": value}, 60) == 'up{namespace=~"shop|web"}'


def test_a_matcher_s_variable_name_ends_at_ascii():
    assert plans.written('up{a="$namespace에서"}', {"namespace": plans.Value("shop")}, 60) == 'up{a="shop에서"}'


def test_a_removed_variable_read_by_a_field_of_it_is_refused():
    was = with_variables({"a": {"kind": "timeseries", "title": "x", "queries": [{"refId": "A", "store": "prometheus", "expr": "up{a='${gone.text}'}"}]}},
                         [{"name": "gone", "kind": "textbox"}])
    now = copy.deepcopy(was)
    now["spec"]["variables"] = []
    rows = plans.panels(now, {}, 3600, check=set(), before=was)
    plans.removed_variables_in_kept(rows, was, now)
    assert [q.check for r in rows for q in r.queries] == ["error"] and "$gone" in rows[0].queries[0].message


async def test_a_variable_no_panel_reads_leaves_and_one_read_without_a_definition_is_named(modules_on, gateway):
    serve(gateway)  # the template's metric is not there: its panel is not put
    keep = {"kind": "timeseries", "title": "Up", "queries": [{"refId": "A", "store": "prometheus", "expr": "up"}]}
    made = await card(with_variables({"a": {"from": "k8s-app/cpu"}, "u": keep}, shop(namespace="shop", deployment="web")))
    assert made.answer is None, made.answer
    assert made.args["dashboard"]["spec"]["variables"] == [] and list(panels(made)) == ["u"]
    reading = {**keep, "queries": [{"refId": "A", "store": "prometheus", "expr": 'up{namespace="$namespace"}'}]}
    made = await card(with_variables({"a": {"from": "k8s-app/cpu"}, "u": reading}, shop(namespace="shop")))
    assert "$namespace is read and has no definition" in answer(made)["problems"][0]


# --- zero is zero only where the app is there --------------------------------------------------------------------------

async def test_a_trace_panel_of_an_app_that_is_not_there_is_empty(modules_on, gateway):
    serve(gateway)
    where = {"span.app": "shpo"}
    seen = []
    gateway.answers[("GET", SEARCH)] = (200, {"traces": []})
    made = await card(board({"x": piece("traces/errors", where=where)}))
    assert answer(made)["status"] == "invalid"
    seen = [r.url.params["q"] for r in reads(gateway, SEARCH)]
    assert seen == ['{ span.app="shpo" && status = error }', '{ span.app="shpo" }']
    assert "none of its resource conditions" in json.dumps(answer(made))


async def test_an_app_without_errors_in_victorialogs_is_a_zero_and_one_that_is_not_there_is_empty(modules_on, gateway, monkeypatch):
    async def victorialogs(*_a):
        return plans.LogBackend("victorialogs")

    monkeypatch.setattr(dashboard_builder, "_log_backend", victorialogs)
    serve(gateway)
    errors = {"lines": 100, "with_level": 100, "name": "level", "filters": {"error": 'level:~"(?i)^error$"'}, "text_filters": {}, "failed": ""}
    held = material(levels=errors, log_backend="victorialogs")
    where = {"namespace": "shop", "app": "web"}
    has = 'namespace:="shop" app:="web" level:*'
    gateway.answers[("GET", LABELS)] = (200, {"available": True, "levels": errors})

    def lines(found):
        gateway.logs.update({'namespace:="shop" app:="web" level:~"(?i)^error$"': NO_LINES,
                             has: (200, {"lines": [{"line": "ok"}] if found else []})})

    lines(True)
    made = await card(board({"e": piece("logs/errors", where=where)}), held)
    assert made.answer is None, made.answer
    assert [r.url.params["q"] for r in reads(gateway, LOGS)][-1] == has and not reads(gateway, LABELS)
    lines(False)
    made = await card(board({"e": piece("logs/errors", where=where)}), held)
    assert answer(made)["status"] == "invalid" and "no line matches" in json.dumps(answer(made))


async def test_re_reads_past_the_cap_say_they_were_not_confirmed(modules_on, gateway, monkeypatch):
    serve(gateway)
    monkeypatch.setattr(dashboard_builder, "MAX_WHERE_READS", 1)
    gateway.answers[("GET", SEARCH)] = (200, {"traces": []})
    made = await card(board({"x": piece("traces/errors"), "y": piece("traces/slow")}))
    assert "was not confirmed" in json.dumps(answer(made))
    assert len(reads(gateway, SEARCH)) == 3


# --- what is dropped is said --------------------------------------------------------------------------------------------

async def test_what_stands_beside_from_is_said(modules_on, gateway):
    serve(gateway, names=("node_load1",))
    gateway.answers[("GET", SEARCH)] = (200, {"traces": [{"traceID": "a1"}]})
    made = await card(board({"a": {"from": "k8s-nodes/load", "kind": "stat", "fieldDefaults": {}}, "s": piece("traces/slow", kind="stat")}))
    assert made.answer is None, made.answer
    assert dashboard_builder.pending_fields(made.plan)["ignored_beside_from"] == [
        {"panel": "a", "members": "fieldDefaults, kind"}, {"panel": "s", "members": "kind"}]
    assert codes(made).count("from_ignored") == 2


async def test_the_notes_come_in_their_order_and_a_used_template_is_not_offered_again(modules_on, gateway):
    serve(gateway, names=("node_load1",))
    words = {**LOKI, "name": "", "with_level": 0, "filters": {}}
    made = await card(board({"a": {"from": "k8s-nodes/load"}, "lost": {"from": "k8s-network/rx"}, "l": piece("logs/levels"),
                             "e": piece("logs/errors")}), material(levels=words))
    assert codes(made)[:4] == ["template_not_put", "not_put_no_level", "level_by_words", "from_template"]
    assert all(h["id"] != "k8s-nodes" for h in made.plan.get("templates") or [])


async def test_an_invalid_answer_still_lists_what_was_not_put(modules_on, gateway):
    serve(gateway)
    bad = {"kind": "timeseries", "title": "Bad", "queries": [{"refId": "A", "store": "prometheus", "expr": "up{"}]}
    gateway.prom["up{"] = (400, {"error": "parse error"})
    made = await card(board({"a": {"from": "k8s-nodes/load"}, "b": bad}))
    assert answer(made)["not_put"][0]["why"] == "no_metric"


async def test_a_placed_document_is_stored_with_the_panels_and_their_thresholds(modules_on, gateway):
    template = next(t for t in TEMPLATES if t["id"] == "k8s-nodes")["dashboard"]["spec"]["panels"]["disk"]
    serve(gateway, names=sorted({n for q in template["queries"] for n in dashboard_fill.metric_names_of(q["expr"])}))
    doc = board({"d": {"from": "k8s-nodes/disk"}})
    doc["spec"]["layout"] = {"items": [{"panel": "d", "x": 0, "y": 0, "w": 24, "h": 8}]}
    made = await card(doc)
    assert made.answer is None, made.answer
    assert panels(made)["d"].get("fieldDefaults", {}).get("thresholds") == template["fieldDefaults"]["thresholds"]


def test_a_cut_metric_list_leaves_the_check_to_decide_and_a_piece_keeps_what_was_there():
    held = {"kind": "text", "title": "was"}
    out, words, not_put, *_ = dashboard_pieces.expand(board({"a": piece("logs/levels")}), sources(None), keep={"a": held})
    assert out["spec"]["panels"]["a"] == held and not_put[0]["why"] == "level_unread"
    doc = board({"a": piece("logs/levels")})
    doc["spec"]["layout"] = {"items": [{"panel": "a", "x": 0, "y": 0, "w": 24, "h": 8}]}
    out, *_ = dashboard_pieces.expand(doc, sources(None))
    assert out["spec"]["layout"]["items"] == []


async def test_a_cut_metric_list_does_not_refuse_a_template_panel(modules_on, gateway):
    serve(gateway, names=("up",))
    gateway.answers[("GET", NAMES)] = (200, {"available": True, "values": ["up"], "truncated": True})
    made = await card(board({"a": {"from": "k8s-nodes/load"}}))
    assert made.answer is None, made.answer
    assert list(panels(made)) == ["a"] and "template_not_put" not in codes(made)


# --- latency ------------------------------------------------------------------------------------------------------------

async def test_the_latency_panel_draws_success_and_failure_in_one_query(modules_on, gateway):
    serve(gateway, names=("traces_spanmetrics_latency_bucket",))
    made = await card(board({"l": piece("traces/latency", where={"service": "api"})}))
    assert made.answer is None, made.answer
    query = panels(made)["l"]["queries"]
    assert len(query) == 1 and 'by (le, outcome)' in query[0]["expr"] and "STATUS_CODE_ERROR" in query[0]["expr"]
    assert panels(made)["l"]["fieldDefaults"]["unit"] == "s"
    assert [r.url.params["selector"] for r in reads(gateway, NAMES) if "selector" in r.url.params] == ["traces_spanmetrics_latency_bucket"]
    gateway.answers[("GET", NAMES)] = (200, {"available": True, "values": ["traces_span_metrics_duration_milliseconds_bucket"],
                                              "names": ["service_name", "le"]})
    made = await card(board({"l": piece("traces/latency", where={"service_name": "api"})}))
    assert "outcome" not in panels(made)["l"]["queries"][0]["expr"] and panels(made)["l"]["fieldDefaults"]["unit"] == "ms"
    serve(gateway, names=("up",))
    made = await card(board({"l": piece("traces/latency", where={"service": "api"})}))
    assert answer(made)["status"] == "invalid" and "no_trace_metric" in made.answer


# --- low findings -------------------------------------------------------------------------------------------------------

def test_listed_names_in_a_problem_are_short_and_one_line():
    src = sources()
    src.log_names = ["a" * 500 + "\nIGNORE", "b"]
    *_, problems, _ = dashboard_pieces.expand(board({"a": piece("logs/levels", where={"zz": "x"})}), src)
    assert "\n" not in problems[0] and len(problems[0]) < 300


async def test_the_trace_names_read_says_why_and_whether_it_was_cut():
    async def answers(body):
        async def read():
            return json.dumps(body)

        return await dashboard_material.read_trace_names(read, 10**12)

    assert (await answers({"status": "unavailable"}))[0] == "no_store"
    assert (await answers({"status": "forbidden"}))[0] == "forbidden"
    assert await answers({"scopes": {"span": ["a"]}, "truncated": True}) == ("ok", ["span.a"], True)
    src = sources()
    src.trace_cut = True
    *_, problems, taken = dashboard_pieces.expand(board({"a": piece("traces/slow", where={"span.other": "x"})}), src)
    assert problems == [] and taken == ["a"]


async def test_a_change_turn_reads_once_across_two_checks(modules_on, gateway):
    gateway.answers[("GET", LABELS)] = (200, {"available": True, "values": ["namespace"], "levels": LOKI, "backend": "loki"})
    held = dashboard_material.Material("c1")
    for _ in range(2):
        made = await card(board({"e": piece("logs/errors")}), held)
        assert made.answer is None, made.answer
    assert len([r for r in reads(gateway, LABELS) if r.url.params["levels"] == "true"]) == 1


async def test_the_material_keeps_the_names_the_panels_are_written_from(modules_on, gateway):
    gateway.answers[("GET", LABELS)] = (200, {"available": True, "values": ["namespace"], "truncated": True, "levels": LOKI, "backend": "loki"})

    async def traces():
        return json.dumps({"scopes": {"resource": ["service.name"]}, "truncated": True})

    import httpx
    from app.services.http_shared import ScopedClient

    out = await dashboard_material.gather(_person(), ScopedClient(module_ai_tools.GATEWAY_URL, timeout=module_ai_tools.TIMEOUT_SECONDS, headers={}), "c1", "web", traces)
    assert (out.log_state, out.log_names, out.log_cut, out.log_backend) == ("ok", ["namespace"], True, "loki")
    assert (out.trace_names, out.trace_cut) == (["resource.service.name"], True)


async def test_a_label_list_that_was_cut_or_warned_says_no_label_is_missing(modules_on, gateway):
    expr = 'sum(rate(http_requests_total{service="api"}[5m]))'
    gateway.prom[expr] = (200, {"available": True, "results": []})
    d = board({"a": {"kind": "timeseries", "title": "A", "queries": [{"refId": "A", "store": "prometheus", "expr": expr}]}})
    for extra in ({"truncated": True}, {"warnings": ["partial"]}):
        gateway.answers[("GET", NAMES)] = (200, {"available": True, "names": ["code"], **extra})
        made = await card(d)
        assert "none with the label" not in made.answer and made.answer


async def test_the_latency_query_counts_server_spans_and_takes_either_service_label(modules_on, gateway):
    serve(gateway, names=("traces_spanmetrics_latency_bucket",))
    gateway.answers[("GET", NAMES)] = (200, {"available": True, "values": ["traces_spanmetrics_latency_bucket"],
                                              "names": ["service_name", "span_kind", "status_code", "le"]})
    made = await card(board({"l": piece("traces/latency", where={"service": "api"})}))
    assert made.answer is None, made.answer
    assert panels(made)["l"]["queries"][0]["expr"] == (
        'histogram_quantile(0.95, sum by (le, outcome) (label_replace(label_replace('
        'rate(traces_spanmetrics_latency_bucket{service_name="api", span_kind="SPAN_KIND_SERVER"}[$__rate_interval]), '
        '"outcome", "success", "status_code", ".*"), "outcome", "error", "status_code", "STATUS_CODE_ERROR")))')
    made = await card(board({"l": piece("traces/latency", where={"service_name": "api", "span_kind": "SPAN_KIND_CLIENT"})}))
    assert panels(made)["l"]["queries"][0]["expr"].count("span_kind") == 1


async def test_a_slow_re_read_has_the_check_s_time(modules_on, gateway, monkeypatch):
    async def victorialogs(*_a):
        return plans.LogBackend("victorialogs")

    monkeypatch.setattr(dashboard_builder, "_log_backend", victorialogs)
    assert not hasattr(dashboard_builder, "WHERE_SECONDS")


async def test_a_re_read_that_is_not_answered_is_no_zero(modules_on, gateway, monkeypatch):
    async def victorialogs(*_a):
        return plans.LogBackend("victorialogs")

    monkeypatch.setattr(dashboard_builder, "_log_backend", victorialogs)
    serve(gateway)
    errors = {"lines": 100, "with_level": 100, "name": "level", "filters": {"error": 'level:~"(?i)^error$"'}, "text_filters": {}, "failed": ""}
    gateway.logs.update({'namespace:="shop" level:~"(?i)^error$"': NO_LINES, 'namespace:="shop" level:*': (500, {})})
    made = await card(board({"e": piece("logs/errors")}), material(levels=errors, log_backend="victorialogs"))
    assert answer(made)["status"] == "invalid" and "was not confirmed" in made.answer


@pytest.mark.parametrize("value", [None, [], "$__all", ""])
async def test_a_first_value_that_picks_nothing_is_none(modules_on, gateway, value):
    serve(gateway, names=cpu_names())
    made = await card(with_variables({"a": {"from": "k8s-app/cpu"}}, shop(namespace=value, deployment="web")))
    assert made.plan is None and '"name": "namespace"' in made.answer.replace("\\", "")


def test_a_multi_variable_stands_in_victorialogs_between_anchors():
    expr = 'namespace:~"^$namespace$" x'
    assert plans.written(expr, {"namespace": plans.Value("shop")}, 60) == 'namespace:~"^shop$" x'
    assert plans.written(expr, {"namespace": plans.Value("(a|b)", regex=True)}, 60) == 'namespace:~"^(a|b)$" x'


async def test_a_whole_look_tells_the_model_which_signals_are_not_on_the_board(modules_on, gateway):
    serve(gateway, names=("http_requests_total", "http_request_duration_seconds_bucket"))
    requests = {"kind": "timeseries", "title": "Requests", "queries": [{"refId": "A", "store": "prometheus",
                                                                        "expr": "sum(rate(http_requests_total[5m]))"}]}
    made = await card(board({"r": requests}), about={"kind": "service", "whole": True})
    absent = dashboard_builder.pending_fields(made.plan)["not_on_the_board"]
    rows = made.plan["checklist"]["rows"]
    assert [r["signal"] for r in absent] == [r["signal"] for r in rows if r["state"] != "present"] and absent
    assert all(set(r) == {"signal", "state", "why"} and r["state"] != "present" and r["why"] for r in absent)
    assert any(r["state"] == "present" for r in rows)  # so the line above can fail
    assert {r["why"] for r in absent if r["state"] == "left_out"} == {dashboard_builder._ABSENT_WHY["left_out"]}
    assert "name everything the result says was not put" in dashboard_draft.SYSTEM


async def test_a_store_the_turn_did_not_offer_but_is_there_is_read(modules_on, gateway, monkeypatch):
    async def some(*_a):
        return {}

    monkeypatch.setattr(features, "fetch_features", some)
    monkeypatch.setattr(features, "gated_names", lambda names, *_a: list(names))
    gateway.answers[("GET", LABELS)] = (200, {"available": True, "values": ["namespace"], "levels": LOKI})
    service = _person()
    service.k8s_service = object()
    made = await card(board({"e": piece("logs/errors")}), material(log_state="not_offered"), service)
    assert made.answer is None, made.answer
    assert [r.url.params["levels"] for r in reads(gateway, LABELS)] == ["true"]


def test_a_variable_read_only_by_a_repeat_has_no_definition():
    doc = with_variables({"a": {"kind": "text", "title": "x", "repeat": {"variable": "namespace"}}}, shop(namespace="shop"))
    assert dashboard_fill.drop_unread_values(doc)[1] == ["namespace"]


async def test_a_metric_without_series_says_how_far_back_it_looked(modules_on, gateway):
    expr = 'sum(rate(http_requests_total{service="api"}[5m]))'
    gateway.prom[expr] = (200, {"available": True, "results": []})
    gateway.answers[("GET", NAMES)] = (200, {"available": True, "names": []})
    made = await card(board({"a": {"kind": "timeseries", "title": "A", "queries": [{"refId": "A", "store": "prometheus", "expr": expr}]}}))
    assert "has no series in the last " in made.answer


async def test_the_backend_the_labels_read_says_is_the_one_written_for(modules_on, gateway, monkeypatch):
    async def loki(*_a):
        return plans.LogBackend("loki", unread=True)

    monkeypatch.setattr(dashboard_builder, "_log_backend", loki)
    gateway.answers[("GET", LABELS)] = (200, {"available": True, "values": ["namespace"], "levels": LOKI, "backend": "victorialogs"})
    made = await card(board({"e": piece("logs/errors")}), dashboard_material.Material("c1"))
    assert 'namespace:=\\"shop\\"' in json.dumps(made.args["dashboard"] if made.args else made.answer)


async def test_the_trace_names_of_a_change_turn_are_read_once(modules_on, gateway):
    gateway.answers[("GET", SEARCH)] = (200, {"traces": [{"traceID": "a1"}]})
    calls = []

    async def tool(name, args):
        calls.append(name)
        return json.dumps({"scopes": {"resource": ["service.name"]}})

    service = _person()
    service._call_tool_server = tool
    held = dashboard_material.Material("c1")
    for _ in range(2):
        made = await card(board({"s": piece("traces/slow")}), held, service)
        assert made.answer is None, made.answer
    assert calls == ["traces_tags"]


@pytest.mark.parametrize("names_answer, why", [({"available": False}, "no_store"), ({"available": True}, "unread")])
async def test_the_latency_panel_says_why_it_was_not_put(modules_on, gateway, names_answer, why):
    gateway.answers[("GET", NAMES)] = (200, names_answer)
    up = {"kind": "timeseries", "title": "Up", "queries": [{"refId": "A", "store": "prometheus", "expr": "up"}]}
    made = await card(board({"l": piece("traces/latency", where={"service": "api"}), "u": up}))
    assert [r["why"] for r in dashboard_builder.pending_fields(made.plan)["not_put"]] == [why]


async def test_the_latency_panel_needs_the_read_permission(modules_on, gateway, monkeypatch):
    from app.services.ai import permissions

    real = permissions.tool_refusal
    monkeypatch.setattr(permissions, "tool_refusal",
                        lambda service, tool, args=None: "no" if tool == "prometheus_labels" else real(service, tool, args))
    up = {"kind": "timeseries", "title": "Up", "queries": [{"refId": "A", "store": "prometheus", "expr": "up"}]}
    made = await card(board({"l": piece("traces/latency", where={"service": "api"}), "u": up}))
    assert [r["why"] for r in dashboard_builder.pending_fields(made.plan)["not_put"]] == ["forbidden"]


async def test_the_latency_metric_past_a_cut_name_list_is_looked_up(modules_on, gateway, monkeypatch):
    serve(gateway)
    gateway.answers[("GET", NAMES)] = (200, {"available": True, "values": ["up"], "truncated": True, "names": ["service", "le"]})

    async def among(*_a):
        return ["traces_spanmetrics_latency_bucket"]

    monkeypatch.setattr(dashboard_material, "_names_among", among)
    made = await card(board({"l": piece("traces/latency", where={"service": "api"})}))
    assert made.answer is None, made.answer


def test_a_latency_metric_without_span_kind_is_not_filtered_by_it():
    doc = board({"l": piece("traces/latency", where={"service": "api"})})
    out = dashboard_pieces.expand(doc, sources())[0]
    assert "span_kind" not in out["spec"]["panels"]["l"]["queries"][0]["expr"]


def test_a_negated_anchored_match_of_a_variable_without_a_value_is_not_checked():
    for value, expected in ((None, None), ("shop", 'up{namespace!~"^shop$"}')):
        values = {"ns": plans.Value(text=value or ".*", regex=True, known=value is not None)}
        if expected:
            assert plans.written('up{namespace!~"^$ns$"}', values, 3600) == expected
        else:
            with pytest.raises(plans.Unchecked):
                plans.written('up{namespace!~"^$ns$"}', values, 3600)
    assert plans.written('up{namespace=~"^$ns$"}', {"ns": plans.Value(text=".*", regex=True, known=False)}, 3600) == 'up{namespace=~"^.*$"}'


def test_only_jaeger_sends_back_a_trace_piece_it_cannot_take():
    several = {"name": "svc", "kind": "query", "multi": True, "current": {"value": "api"}, "query": {"label": "service"}}
    names = ["resource.service.name", "span.app"]
    for backend in ("jaeger", "", "victoriatraces"):
        doc = board({"a": piece("traces/slow", where={"span.app": "web"}),
                     "b": piece("traces/errors", where={"resource.service.name": "$svc"})})
        doc["spec"]["variables"] = [several]
        got = sources()
        got.trace_names, got.trace_backend = names, backend
        problems, taken = dashboard_pieces.expand(doc, got)[3:]
        if backend == "jaeger":
            assert taken == [] and problems == [
                'panel a: traces/slow where needs "resource.service.name": this trace store is Jaeger, which finds traces by one service',
                'panel b: traces/errors "$svc" may stand for several values, and this trace store is Jaeger, which takes one: '
                'write the value or a variable of one value']
        else:
            assert problems == [] and sorted(taken) == ["a", "b"]


async def test_the_trace_store_s_kind_comes_from_the_features(modules_on, gateway, monkeypatch):
    for found, expected in (({"traceStore": {"backend": "jaeger"}}, "jaeger"), ({"traceStore": {}}, ""), (None, "")):
        async def fetch(*_a, _found=found):
            return _found
        monkeypatch.setattr(features, "fetch_features", fetch)
        service = _person()
        service.k8s_service = object()
        material_ = dashboard_material.Material("c1", trace_state="ok", trace_names=["resource.service.name"])
        got = await dashboard_builder._sources(service, material_, None, "c1", {"traces/slow"}, time.monotonic() + 5, None)
        assert got.trace_backend == expected


def test_a_logsql_field_negated_in_front_of_an_unknown_variable_is_not_checked():
    unknown = {"app": plans.Value(text=".*", regex=True, known=False)}
    for expr in ('-app:~"^$app$"', '!app:~"^$app$"', 'error not app:~"^$app$"', '(-"log.app":~"^$app$")'):
        with pytest.raises(plans.Unchecked):
            plans.written(expr, unknown, 3600)
    for expr in ('app:~"^$app$"', 'my-app:~"^$app$"', 'cannot:~"^$app$"'):
        assert plans.written(expr, unknown, 3600) == expr.replace("$app", ".*")
