"""A query that names its store (`source`) is read from that store by every AI read of a saved or a written dashboard:
dashboards_panel_query, dashboards_panel_state, dashboards_analysis and the builder's check. A query with no source is
the request it always was."""
import copy
import json

from app.services.ai import dashboard_builder, module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, _doc, _panel, _person, gateway, reads  # noqa: F401
from tests.test_module_ai_tools import D1, WRITER, _service

PATH = f"/api/v1/dashboards/{D1}"
RANGE = dashboard_builder.RANGE_PATH


def _saved(source="second"):
    doc = _doc({"cpu": _panel("timeseries", "CPU", "up")}, scope={"cluster": "c1"}, id=D1, version=1)
    if source:
        doc["spec"]["panels"]["cpu"]["queries"][0]["source"] = source
    return doc


async def test_the_three_read_tools_send_the_querys_source(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    seen = []

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster, source=""):
            seen.append(source)
            return 200, json.dumps({"available": True, "results": []}).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    gateway.answers[("GET", PATH)] = (200, {"dashboard": _saved()})
    for tool in ("dashboards_panel_query", "dashboards_panel_state"):
        before = len(reads(gateway, RANGE))
        await _service(WRITER)._call_tool_server(tool, {"id": D1, "panel": "cpu"})
        assert [r.url.params["source"] for r in reads(gateway, RANGE)[before:]] == ["second"], tool
    await _service(WRITER)._call_tool_server("dashboards_analysis", {"id": D1, "panel": "cpu"})
    assert seen == ["second", "second"]

    gateway.answers[("GET", PATH)] = (200, {"dashboard": _saved(source="")})
    before = len(reads(gateway, RANGE))
    await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "cpu"})
    assert ["source" in r.url.params for r in reads(gateway, RANGE)[before:]] == [False]


async def test_the_answers_name_a_querys_other_store_and_that_the_chats_tools_do_not_read_it(modules_on, gateway, monkeypatch):
    import app.api_screen_assist as assist

    async def fetch_range(authorization):
        async def fetch(expr, start, end, step, cluster, source=""):
            return 200, json.dumps({"available": True, "results": []}).encode()
        return fetch

    monkeypatch.setattr(assist, "fetch_range", fetch_range)
    doc = _doc({"cpu": _panel("timeseries", "CPU", "up"), "lines": _panel("logs", "Lines", '{app="a"}', store="loki"),
                "traces": _panel("timeseries", "Spans", "{} | rate()", store="tempo")}, scope={"cluster": "c1"}, id=D1, version=1)
    for pid, source in (("cpu", "second"), ("lines", "audit"), ("traces", "edge")):
        doc["spec"]["panels"][pid]["queries"][0]["source"] = source
    gateway.answers[("GET", PATH)] = (200, {"dashboard": doc})

    async def told(tool, panel):
        return await _service(WRITER)._call_tool_server(tool, {"id": D1, "panel": panel})

    for tool in ("dashboards_panel_query", "dashboards_panel_state"):
        for panel, name, kind in (("lines", "audit", "log"), ("traces", "edge", "trace")):
            out = await told(tool, panel)
            assert f"of the {kind} store '{name}'; the chat's {kind} tools read only the default store" in out, (tool, panel, out)
            assert f'"source":"{name}"' in out.replace(" ", "") and "read it with" not in out, (tool, panel, out)
        out = await told(tool, "cpu")
        assert "metric store 'second'; the chat's metric tools read only the default store" in out, (tool, out)
    assert "metric store 'second'" in await told("dashboards_analysis", "cpu")
    for panel, name, kind in (("lines", "audit", "log"), ("traces", "edge", "trace")):
        out = await told("dashboards_analysis", panel)
        assert f"(it is of the {kind} store '{name}'" in out and "read with those tools" not in out, (panel, out)


async def test_the_builders_card_names_a_querys_other_store():
    from app.services.ai import dashboard_plan as plans

    doc = _saved()
    plan = plans.plan_of(doc, tool="dashboards_create", cluster="c1", rows=plans.panels(doc, plans.values_of(doc), 3600),
                         values=plans.values_of(doc), schema=[], tries={})
    assert [q.get("source") for p in plan["panels"] for q in p["queries"]] == ["second"]


async def test_the_builders_check_reads_the_store_each_query_names(modules_on, gateway):
    doc = copy.deepcopy(DOC)
    for pid in ("rate", "errors", "logs"):
        doc["spec"]["panels"][pid]["queries"][0]["source"] = "second"
    # an instant answer with no series, so the check goes on to its range read
    gateway.prom = {}
    gateway.answers[("GET", dashboard_builder.INSTANT_PATH)] = (200, {"available": True, "results": []})
    await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                 authorization=AUTH, cluster="c1", now=1_800_000_000)
    for path in (dashboard_builder.INSTANT_PATH, RANGE, dashboard_builder.LOGS_PATH):
        sent = reads(gateway, path)
        assert sent and {r.url.params.get("source") for r in sent} == {"second"}, path


async def test_the_same_query_of_two_stores_is_read_twice_in_one_answer(modules_on, gateway):
    person = _person()
    for source in ("", "second"):
        doc = _doc({"u": _panel("stat", "U", "up")})
        if source:
            doc["spec"]["panels"]["u"]["queries"][0]["source"] = source
        await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"), {"dashboard": doc}, authorization=AUTH, cluster="c1")
    assert [r.url.params.get("source") for r in reads(gateway, dashboard_builder.INSTANT_PATH)] == [None, "second"]
