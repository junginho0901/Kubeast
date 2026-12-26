"""A caller whose way in reaches some clusters only (the MCP server's ai.mcp.use) reads no dashboard scoped to another
one: every read of a dashboard answers it as not found, a search leaves it out, and no query of it runs. A dashboard of no
one cluster, and a caller held to nothing (the chat), read as before."""
import copy
import json

from app.services.ai import module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_panel_query import DASHBOARD, RANGE, RANGE_PATH
from tests.test_module_ai_tools import D1, gateway  # noqa: F401

PATH = f"/api/v1/dashboards/{D1}"
AUTH = "Bearer t"
READS = (("dashboards_get", {}), ("dashboards_versions", {}), ("dashboards_version_get", {"version": 2}),
         ("dashboards_panel_query", {"panel": "rate"}), ("dashboards_panel_state", {}), ("dashboards_analysis", {"panel": "rate"}))


def _answers(gateway, cluster):
    doc = copy.deepcopy(DASHBOARD)
    doc["metadata"]["scope"] = {"cluster": cluster}
    gateway.answers[("GET", PATH)] = (200, {"dashboard": doc})
    gateway.answers[("GET", PATH + "/scope")] = (200, {"id": D1, "scope": {"cluster": cluster}})
    gateway.answers[("GET", PATH + "/versions")] = (200, {"items": [{"version": 2, "message": "kept"}]})
    gateway.answers[("GET", PATH + "/versions/2")] = (200, {"version": 2, "dashboard": doc})
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)


async def _call(name, args, readable):
    statuses = []
    text, _ = await module_ai_tools.call(module_ai_tools.get(name), {"id": D1, **args}, authorization=AUTH,
                                         cluster="c1", statuses=statuses, readable=readable)
    return json.loads(text), statuses


async def test_a_dashboard_of_a_cluster_not_readable_is_not_found(modules_on, gateway):
    _answers(gateway, "c2")
    for name, args in READS:
        before = len(gateway.seen)
        answer, statuses = await _call(name, args, lambda c: c == "c1")
        assert (answer, statuses) == ({"status": "not_found", "message": module_ai_tools.NOT_FOUND}, [404]), name
        # one read, of the dashboard or of its scope: no query of it ran and no version of it was read
        assert [r.url.path for r in gateway.seen[before:]] == [PATH + ("/scope" if name in module_ai_tools.HISTORY_READS else "")], name


async def test_a_readable_cluster_a_dashboard_of_no_one_cluster_and_the_chat_read_as_before(modules_on, gateway):
    for scope, readable in (("c1", lambda c: c == "c1"), ("*", lambda c: False), ("", lambda c: False), ("c2", None)):
        _answers(gateway, scope)
        for name, args in READS[:3]:
            answer, statuses = await _call(name, args, readable)
            assert statuses == [200] and answer.get("status") != "not_found", (scope, name)
    before = len(gateway.seen)
    await _call("dashboards_versions", {}, None)
    assert [r.url.path for r in gateway.seen[before:]] == [PATH + "/versions"]


async def test_a_version_saved_in_a_cluster_not_readable_is_left_out_of_the_list_whole(modules_on, gateway):
    _answers(gateway, "c1")
    gateway.answers[("GET", PATH + "/versions")] = (200, {"items": [
        {"version": 4, "message": "now", "cluster": "c1"}, {"version": 3, "message": "of c2", "cluster": "c2"},
        {"version": 2, "message": "every", "cluster": "*"}, {"version": 1, "message": "unnamed"}]})
    answer, statuses = await _call("dashboards_versions", {}, lambda c: c == "c1")
    assert statuses == [200] and [v["version"] for v in answer["items"]] == [4, 2]
    assert gateway.seen[-1].url.params["with_cluster"] == "1"
    before = len(gateway.seen)
    answer, _ = await _call("dashboards_versions", {}, None)
    assert [v["version"] for v in answer["items"]] == [4, 3, 2, 1]
    assert [dict(r.url.params) for r in gateway.seen[before:]] == [{}]


async def test_a_library_panel_of_a_cluster_not_readable_has_no_name_and_no_query_of_it_runs(modules_on, gateway):
    _answers(gateway, "*")
    doc = gateway.answers[("GET", PATH)][1]["dashboard"]
    doc["spec"]["panels"]["rate"]["libraryPanel"] = {"id": "lib1", "name": "C2 rate", "version": 3, "cluster": "c2"}
    readable = lambda c: c == "c1"
    for name, args in (("dashboards_get", {}), ("dashboards_version_get", {"version": 2})):
        answer, statuses = await _call(name, args, readable)
        shown = module_ai_tools.document_of(answer)["spec"]["panels"]["rate"]
        assert statuses == [200] and shown == {"kind": "timeseries", "libraryPanel": {"id": "lib1", "missing": True}}, name
        assert "C2 rate" not in json.dumps(answer) and "http_total" not in json.dumps(answer)
    before = len(gateway.seen)
    for name, args in (("dashboards_panel_query", {"panel": "rate"}), ("dashboards_panel_state", {}), ("dashboards_analysis", {"panel": "rate"})):
        answer, _ = await _call(name, args, readable)
        assert "C2 rate" not in json.dumps(answer) and "http_total" not in json.dumps(answer), name
    assert not [r for r in gateway.seen[before:] if r.url.path.startswith("/api/v1/obs/")]
    answer, _ = await _call("dashboards_get", {}, None)
    assert "C2 rate" in json.dumps(answer)


async def test_a_search_with_only_unreadable_library_variables_is_the_answer_without_any(modules_on, gateway):
    async def search(extra):
        gateway.answers[("GET", "/api/v1/dashboards/")] = (200, {"items": [], "total": 0, "library_panels": [], **extra})
        text, _ = await module_ai_tools.call(module_ai_tools.get("dashboards_search"), {}, authorization=AUTH,
                                             cluster="c1", readable=lambda c: c == "c1")
        return text.encode()

    assert await search({"library_variables": [{"id": "x1", "cluster": "c2"}]}) == await search({})


async def test_a_search_leaves_out_what_is_not_readable(modules_on, gateway):
    gateway.answers[("GET", "/api/v1/dashboards/")] = (200, {
        "items": [{"id": "a", "scope": {"cluster": "c1"}}, {"id": "b", "scope": {"cluster": "c2"}}, {"id": "c", "scope": {"cluster": "*"}}],
        "total": 3, "more": False,
        "saved_views": [{"id": "v1", "cluster": "c2"}, {"id": "v2", "cluster": "c1"}],
        "library_panels": [{"id": "l1", "cluster": "c2"}, {"id": "l2"}],
        "library_variables": [{"id": "x1", "cluster": "c2"}, {"id": "x2", "cluster": "*"}]})
    text, _ = await module_ai_tools.call(module_ai_tools.get("dashboards_search"), {}, authorization=AUTH, cluster="c1",
                                         readable=lambda c: c == "c1")
    answer = json.loads(text)
    assert [r["id"] for r in answer["items"]] == ["a", "c"] and answer["total"] == 2
    assert [r["id"] for r in answer["saved_views"]] == ["v2"] and [r["id"] for r in answer["library_panels"]] == ["l2"]
    assert [r["id"] for r in answer["library_variables"]] == ["x2"]
