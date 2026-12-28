"""The log and trace panels the code writes (dashboard_pieces, "from": "logs/levels" ...): the level's name and filter are
the ones the log store's read gave, and a store whose level is not known gets no panel that could read as "no errors"."""
import copy
import json

from app.services.ai import dashboard_builder, dashboard_fill, dashboard_material, dashboard_pieces, module_ai_tools
from app.services.ai import dashboard_plan as plans
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, _person, gateway, reads  # noqa: F401
from tests.test_module_ai_tools import WRITER  # noqa: F401

LOKI = {"lines": 100, "with_level": 90, "name": "detected_level", "kind": "metadata", "values": [{"value": "info", "lines": 90}],
        "filters": {"error": '| detected_level=~"(?i)(error|fatal)"'}, "text_filters": {"error": '|~ "level=error"'}, "failed": ""}
NO_LEVEL = {"lines": 100, "with_level": 0, "name": "", "values": [], "filters": {}, "text_filters": {"error": '|~ "level=error"'}, "failed": ""}


def board(panels):
    d = copy.deepcopy(DOC)
    d["spec"]["panels"] = panels
    d["spec"]["layout"] = {"items": []}
    d["spec"].pop("variables", None)
    return d


def piece(ref, **more):
    return {"from": ref, "where": {"namespace": "shop"} if ref.startswith("logs") else {"resource.service.name": "api"}, **more}


def sources(levels=LOKI, backend="loki", log_state="ok", trace_state="ok"):
    return dashboard_pieces.Sources(log_state=log_state, log_names=["namespace", "app"], levels=levels, backend=backend,
                                    trace_state=trace_state, trace_names=["resource.service.name", "span.http.route"],
                                    latency_state=trace_state, latency_metric="traces_spanmetrics_latency_bucket",
                                    latency_labels=["service", "status_code", "le"])


def exprs(doc):
    return {pid: p["queries"][0]["expr"] for pid, p in doc["spec"]["panels"].items()}


def test_the_queries_use_the_level_the_store_has():
    refs = {r.replace("/", "-"): piece(r) for r in dashboard_pieces.LOG_REFS + dashboard_pieces.TRACE_REFS}
    out, words, not_put, problems, taken = dashboard_pieces.expand(board(refs), sources())
    assert (words, not_put, problems, sorted(taken)) == ([], [], [], sorted(refs))
    assert exprs(out) == {
        "logs-levels": 'sum by (detected_level) (count_over_time({namespace="shop"} [5m]))',
        "logs-errors": '{namespace="shop"} | detected_level=~"(?i)(error|fatal)"',
        "traces-slow": '{ resource.service.name="api" && duration > 1s }',
        "traces-errors": '{ resource.service.name="api" && status = error }'}
    for pid, panel in out["spec"]["panels"].items():
        row = plans.panels(out | {"spec": out["spec"]}, {}, 3600, check={pid})
        assert panel["queries"][0]["store"] == ("loki" if pid.startswith("logs") else "tempo")
        assert next(r for r in row if r.id == pid).queries[0].check == "pending"
    vl = {**LOKI, "name": "log.level", "filters": {"error": 'log.level:~"(?i)^(error)$"'}}
    out = dashboard_pieces.expand(board({"a": piece("logs/levels"), "b": piece("logs/errors")}), sources(vl, "victorialogs"))[0]
    assert exprs(out) == {"a": 'namespace:="shop" | stats by ("log.level") count() lines', "b": 'namespace:="shop" log.level:~"(?i)^(error)$"'}
    assert plans.is_logsql_stats(exprs(out)["a"])


def test_a_level_that_is_not_known_is_never_read_as_no_errors():
    refs = {"levels": piece("logs/levels"), "errors": piece("logs/errors", title="Errors", description="mine")}
    out, words, not_put, _problems, _taken = dashboard_pieces.expand(board(refs), sources(NO_LEVEL))
    assert [(r["panel"], r["why"]) for r in not_put] == [("levels", "no_level")] and words == ["errors"]
    errors = out["spec"]["panels"]["errors"]
    assert errors["queries"][0]["expr"] == '{namespace="shop"} |~ "level=error"'
    assert (errors["title"], errors["description"]) == ("Errors", dashboard_pieces.WORDS_NOTE + ' Only namespace="shop".')
    for levels, why in ((None, "level_unread"), ({**LOKI, "failed": "timeout"}, "level_unread"),
                        ({**NO_LEVEL, "lines": 0}, "no_lines")):
        out, _words, not_put, _problems, _taken = dashboard_pieces.expand(board(refs), sources(levels))
        assert out["spec"]["panels"] == {} and {r["why"] for r in not_put} == {why}
    for state in ("no_store", "forbidden", "unread"):
        refs = {"a": piece("logs/levels"), "b": piece("traces/slow")}
        not_put = dashboard_pieces.expand(board(refs), sources(log_state=state, trace_state=state))[2]
        assert [r["why"] for r in not_put] == [state, state]


def test_only_names_that_were_read_and_plain_values_go_into_a_query():
    bad = {"a": piece("logs/levels", where={"pod_name": "x"}), "b": piece("logs/errors", where={"namespace": 'a"} or {x="'}),
           "c": piece("traces/slow", over="soon"), "d": {"from": "traces/slow"}}
    _out, _words, _not_put, problems, taken = dashboard_pieces.expand(board(bad), sources())
    assert taken == [] and len(problems) == 4


TAGS = json.dumps({"scopes": {"resource": ["service.name"]}})


async def card(gateway, doc, levels=LOKI, monkeypatch=None):
    gateway.answers[("GET", dashboard_builder.LOG_LABELS_PATH)] = (200, {"available": True, "values": ["namespace"], "levels": levels})
    service = _person()
    service.dashboard_material = dashboard_material.Material("c1", log_state="ok", log_names=["namespace"], levels=levels,
                                                             trace_state="ok", trace_names=["resource.service.name"])
    return await dashboard_builder.card(service, module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


async def test_the_card_holds_the_written_queries_and_says_what_was_not_put(modules_on, gateway):
    gateway.answers[("GET", dashboard_builder.TRACE_SEARCH_PATH)] = (200, {"traces": [{"traceID": "a1"}]})
    doc = board({"e": piece("logs/errors"), "l": piece("logs/levels", title="By level"), "s": piece("traces/slow")})
    made = await card(gateway, doc, NO_LEVEL)
    assert made.answer is None, made.answer
    stored = made.args["dashboard"]["spec"]["panels"]
    assert sorted(stored) == ["e", "s"] and "from" not in stored["e"]
    codes = {(n["code"], n.get("panel")) for n in made.plan["filled"]}
    assert {("level_by_words", "e"), ("not_put_no_level", "By level")} <= codes
    assert dashboard_builder.pending_fields(made.plan)["not_put"] == [{"panel": "By level", "why": "no_level"}]
    assert all(r.url.params.get("levels") == "only" for r in reads(gateway, dashboard_builder.LOG_LABELS_PATH))  # nothing read again


async def test_a_change_of_a_held_document_reads_the_log_labels_once(modules_on, gateway):
    gateway.answers[("GET", dashboard_builder.LOG_LABELS_PATH)] = (200, {"available": True, "values": ["namespace"], "levels": LOKI})
    service = _person()
    service.dashboard_material = dashboard_material.Material("c1")  # a change turn reads no log label
    made = await dashboard_builder.card(service, module_ai_tools.get("dashboards_create"), {"dashboard": board({"e": piece("logs/errors")})},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert made.answer is None, made.answer
    assert [r.url.params["levels"] for r in reads(gateway, dashboard_builder.LOG_LABELS_PATH)] == ["true"]


def test_the_panels_below_a_panel_not_put_move_up_and_a_gap_left_by_hand_stays():
    def cell(pid, x, y, w=24, h=8):
        return {"panel": pid, "x": x, "y": y, "w": w, "h": h}

    d = board({"levels": piece("logs/levels"), "errors": piece("logs/errors"), "note": {"kind": "text"}, "far": {"kind": "text"}})
    # two lines left empty by hand above "far"
    d["spec"]["layout"] = {"items": [cell("levels", 0, 0), cell("errors", 0, 8), cell("note", 0, 16), cell("far", 0, 26)],
                           "rows": [{"items": [cell("levels", 0, 0, 12), cell("errors", 12, 0, 12), cell("note", 0, 8)]}]}
    out = dashboard_pieces.expand(d, sources(NO_LEVEL))[0]
    assert [(i["panel"], i["y"]) for i in out["spec"]["layout"]["items"]] == [("errors", 0), ("note", 8), ("far", 18)]
    # a panel still beside it holds the line
    assert [(i["panel"], i["y"]) for i in out["spec"]["layout"]["rows"][0]["items"]] == [("errors", 0), ("note", 8)]


def test_a_template_panel_not_put_leaves_no_empty_lines():
    templates = [{"id": "t", "dashboard": {"spec": {"panels": {"a": {"kind": "stat", "queries": [{"refId": "A", "expr": "up_missing"}]}}}}}]
    d = board({"a": {"from": "t/a"}, "note": {"kind": "text"}})
    d["spec"]["layout"] = {"items": [{"panel": "a", "x": 0, "y": 0, "w": 24, "h": 8}, {"panel": "note", "x": 0, "y": 8, "w": 24, "h": 8}]}
    out, _taken, not_put, _problems = dashboard_fill.expand(d, templates, names=set())
    assert [r["panel"] for r in not_put] == ["a"]
    assert out["spec"]["layout"]["items"] == [{"panel": "note", "x": 0, "y": 0, "w": 24, "h": 8}]


def test_the_rows_below_a_panel_not_put_move_up_with_their_panels():
    """A panel is its row's by its line (layout.ts sectionsOf): panels that moved up alone stood in the row above."""
    def cell(pid, y):
        return {"panel": pid, "x": 0, "y": y, "w": 24, "h": 8}

    d = board({"levels": piece("logs/levels"), "a": {"kind": "text"}, "b": {"kind": "text"}, "c": {"kind": "text"}})
    d["spec"]["layout"] = {"items": [cell("a", 1), cell("levels", 9), cell("b", 18)],
                           "rows": [{"title": "Errors", "y": 0}, {"title": "Traffic", "y": 17}, {"title": "More", "y": 26, "collapsed": True, "items": [cell("c", 27)]}]}
    layout = dashboard_pieces.expand(d, sources(NO_LEVEL))[0]["spec"]["layout"]
    assert [(i["panel"], i["y"]) for i in layout["items"]] == [("a", 1), ("b", 10)]
    assert [r["y"] for r in layout["rows"]] == [0, 9, 18] and layout["rows"][2]["items"][0]["y"] == 19


def test_a_gap_left_by_hand_in_the_held_dashboard_stays_when_the_panel_put_in_it_leaves():
    def cell(pid, y):
        return {"panel": pid, "x": 0, "y": y, "w": 24, "h": 8}

    d = board({"levels": piece("logs/levels"), "a": {"kind": "text"}, "b": {"kind": "text"}})
    d["spec"]["layout"] = {"items": [cell("a", 0), cell("levels", 8), cell("b", 16)]}
    out = dashboard_pieces.expand(d, sources(NO_LEVEL), held={"items": [cell("a", 0), cell("b", 16)]})[0]
    assert [i["y"] for i in out["spec"]["layout"]["items"]] == [0, 16]
