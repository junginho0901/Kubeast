"""Review of the dashboards module's AI tools (v0.9.0 V6): cases the module's own tests leave out."""
import copy
import posixpath
from types import SimpleNamespace
from urllib.parse import unquote

import pytest

from app.services.ai import module_ai_tools, permissions
from app.services.ai import tools as catalog
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_module_ai_tools import (D1, D2, DOC, NO_AI_TOOL, OPS, WRITES_ELSEWHERE, _approving, _names, _token, db,  # noqa: F401
                                        gateway)


def _as_the_gateway_matches_it(path: str) -> str:
    """The URI nginx matches a location against: the %XX forms decoded, "." and ".." resolved, slashes merged (nginx
    docs, "location"); a location whose proxy_pass names a URI sends this URI on (nginx docs, "proxy_pass"), as
    /api/v1/namespaces, /api/v1/cluster, /api/v1/sessions and /api/v1/auth do in helm/kubeast/files/nginx.conf."""
    return posixpath.normpath(unquote(path))


@pytest.mark.parametrize("tool,args", [
    ("dashboards_get", {"id": "../sessions"}),
    ("dashboards_get", {"id": "../namespaces/kube-system/pods"}),
    ("dashboards_patch", {"id": "../namespaces/prod/cronjobs/nightly/suspend", "version": 1, "operations": OPS}),
], ids=["get-to-session-service", "get-to-k8s-service", "patch-to-a-cronjob"])
def test_a_path_parameter_from_the_model_stays_inside_the_modules_api(modules_on, tool, args):
    try:
        path, _query, _body = module_ai_tools.request_of(module_ai_tools.get(tool), args, "c1")
    except module_ai_tools.ToolInputError:
        return  # refused before the gateway: no other route is called
    assert _as_the_gateway_matches_it(path).startswith("/api/v1/dashboards/"), (path, _as_the_gateway_matches_it(path))


async def test_an_approval_runs_no_module_write_once_the_role_lost_its_ai_tool_key(modules_on, gateway, db, monkeypatch):
    # The card was made while the role held ai.tool.dashboards_patch; the key was taken away and resource.dashboard.write
    # kept. A console write's run is checked for ai.tool.<name> again by tool-server (api.approve_tool_approval, C1).
    api, _rows = _approving(monkeypatch, NO_AI_TOOL)
    # A UUID: an id of another shape is refused before any request (F1), which would pass this case for another reason.
    gateway.answers[("PATCH", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": {**DOC, "metadata": {**DOC["metadata"], "id": D1, "version": 2}}})
    row = await db.create_tool_approval(session_id="s1", user_id="u1", user_email="u1@example.com", cluster="c1",
                                        tool="dashboards_patch", args={"id": D1, "version": 1, "operations": copy.deepcopy(OPS)})
    answer = await api.approve_tool_approval(row.id, request=SimpleNamespace(), authorization="Bearer the-persons-token")
    assert gateway.seen == [] and answer["status"] == "failed", (answer["status"], [r.url.path for r in gateway.seen])


async def test_the_execute_row_of_a_patch_names_the_cluster_whose_dashboard_changed(modules_on, gateway, db, monkeypatch):
    # A chat on c1 changes a dashboard of c2, where the person writes dashboards (the module decides on the dashboard's
    # cluster): the module's own row says c2.
    api, rows = _approving(monkeypatch, WRITES_ELSEWHERE)
    changed = {**DOC, "metadata": {**DOC["metadata"], "id": D2, "version": 2, "scope": {"cluster": "c2"}}}
    gateway.answers[("PATCH", f"/api/v1/dashboards/{D2}")] = (200, {"dashboard": changed, "visibility": "shared"})
    row = await db.create_tool_approval(session_id="s1", user_id="u1", user_email="u1@example.com", cluster="c1",
                                        tool="dashboards_patch", args={"id": D2, "version": 1, "operations": copy.deepcopy(OPS)})
    answer = await api.approve_tool_approval(row.id, request=SimpleNamespace(), authorization="Bearer the-persons-token")
    if answer["status"] != "executed":
        return  # not changed from a chat on another cluster
    (execute,) = [r for r in rows if r["action"] == "ai.tool.execute"]
    assert execute["cluster"] == "c2", (execute["cluster"], execute["after"].get("cluster"))


def test_the_note_of_what_a_role_may_not_do_leaves_out_the_writes_it_is_offered(modules_on):
    editor = _token({"c1": ["resource.*.read", "resource.dashboard.write", "ai.tool.dashboards_search", "ai.tool.dashboards_get",
                            "ai.tool.dashboards_create", "ai.tool.dashboards_patch", "ai.tool.dashboards_import_grafana"]})
    service = SimpleNamespace(token=editor, cluster_name="c1", user_role="read")
    offered = _names(permissions.filter_tools_by_role(service, catalog.module_tools()))
    assert {"dashboards_create", "dashboards_patch", "dashboards_import_grafana"} <= set(offered)
    note = permissions.unavailable_note(service) or ""
    assert "cannot change anything" not in note, note
