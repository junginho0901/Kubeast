"""A Grafana import's approval card (app/services/ai/dashboard_builder.py import_card): the person reads the conversion
report the import screen shows after "Check" (POST /import/preview, as the person, nothing stored) before approving, and a
person whose grant is limited to namespaces gets no card, as the screen hides its button. An invalid document gives the
model its problems and no card."""
import json

from app.services.ai import dashboard_builder, module_ai_tools
from app.services.ai.dashboard_builder import IMPORT_PREVIEW_PATH
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, ERRORS, _doc, _panel, _person, gateway  # noqa: F401
from tests.test_module_ai_tools import GRAFANA, WRITER, _token  # noqa: F401

WRITES = ["resource.*.read", "resource.dashboard.write", "ai.tool.*"]
LIMITED = _token({"c1": WRITES}, {"c1": ("web",)})
CONVERTED = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, scope={"cluster": "c1"})
REPORT = {"panels": 1, "preserved": ["a", "b"], "dropped": ["x"], "adjusted": [{"path": "/p", "reason": "unit"}], "unsupported": []}


async def _card(token=WRITER):
    return await dashboard_builder.import_card(
        _person(token), module_ai_tools.get("dashboards_import_grafana"), {"grafana": GRAFANA}, authorization=AUTH, cluster="c1")


def _preview(gateway, status=200, body=None):
    gateway.answers[("POST", IMPORT_PREVIEW_PATH)] = (status, body if body is not None else {"valid": True, "problems": [], "dashboard": CONVERTED, "visibility": "private", "report": REPORT})


async def test_the_card_carries_the_conversion_report_and_the_preview_stores_nothing(modules_on, gateway):
    _preview(gateway)
    made = await _card()
    assert made.answer is None and made.cluster == "c1"
    plan = made.plan
    assert plan["tool"] == "dashboards_import_grafana" and plan["panels"][0]["queries"][0]["check"] == "kept"
    assert plan["report"]["panels"] == 1 and plan["report"]["counts"] == {"preserved": 2, "dropped": 1, "adjusted": 1, "unsupported": 0}
    assert plan["report"]["adjusted"] == [{"path": "/p", "reason": "unit"}]
    assert [(r.method, r.url.path) for r in gateway.seen if r.url.path == IMPORT_PREVIEW_PATH] == [("POST", IMPORT_PREVIEW_PATH)]
    sent = json.loads([r for r in gateway.seen if r.url.path == IMPORT_PREVIEW_PATH][0].content)
    assert sent["grafana"] == GRAFANA and sent["cluster"] == "c1"
    assert not [r for r in gateway.seen if r.url.path == "/api/v1/dashboards/import"]


async def test_a_grant_limited_to_namespaces_gets_no_card_and_nothing_is_read(modules_on, gateway):
    made = await _card(LIMITED)
    answer = json.loads(made.answer)
    assert made.plan is None and answer["status"] == "forbidden"
    assert answer["message"] == dashboard_builder.LIMITED.format(where="cluster c1", does="makes")
    assert gateway.seen == []


async def test_an_invalid_document_gives_the_model_its_problems_and_no_card(modules_on, gateway):
    _preview(gateway, body={"valid": False, "problems": [{"path": "/title", "message": "is required"}], "dashboard": None, "visibility": "private", "report": None})
    made = await _card()
    answer = json.loads(made.answer)
    assert made.plan is None and answer["status"] == "invalid" and answer["problems"] == [{"path": "/title", "message": "is required"}]


async def test_a_service_without_the_preview_route_gives_a_card_without_the_report_and_another_failure_none(modules_on, gateway):
    _preview(gateway, 404, {"detail": "not found"})
    made = await _card()
    assert made.answer is None and made.plan is None
    _preview(gateway, 413, {"detail": "too large"})
    made = await _card()
    assert made.plan is None and "too large" in made.answer


def _with_gnet_id(monkeypatch):
    """The chart's aiTools with modules.dashboards.grafanaCom.enabled: gnet_id beside grafana, neither required, no
    top-level anyOf (kubeast.moduleAITools)."""
    from tests.module_tools_on import contract_tools, forget, turn_on

    tools = contract_tools()
    for tool in tools["dashboards"]:
        if tool["name"] == "dashboards_import_grafana":
            tool["input"]["properties"]["gnet_id"] = {"type": "integer", "minimum": 1}
            tool["input"].pop("required", None)
    turn_on(monkeypatch, tools)
    return forget


async def test_with_the_grafana_com_switch_on_a_number_makes_a_card_without_a_report_and_the_approval_sends_it_once(modules_on, gateway, monkeypatch):
    forget = _with_gnet_id(monkeypatch)
    try:
        tool = module_ai_tools.get("dashboards_import_grafana")
        assert "anyOf" not in tool.parameters and "gnet_id" in tool.parameters["properties"]
        _preview(gateway, 405, {"detail": "method not allowed"})
        made = await dashboard_builder.import_card(_person(WRITER), tool, {"gnet_id": 1860}, authorization=AUTH, cluster="c1")
        assert made.answer is None and made.plan is None and made.cluster == "c1"
        previews = [r for r in gateway.seen if r.url.path == IMPORT_PREVIEW_PATH]
        assert len(previews) == 1 and json.loads(previews[0].content) == {"gnet_id": 1860, "cluster": "c1"}
        assert not [r for r in gateway.seen if r.url.path == "/api/v1/dashboards/import"]
        path, _query, body = module_ai_tools.request_of(tool, {"gnet_id": 1860}, "c1")
        assert body == {"gnet_id": 1860, "cluster": "c1"} and "grafana" not in body
    finally:
        forget()


async def test_a_preview_that_refuses_the_folder_gives_no_card(modules_on, gateway):
    _preview(gateway, body={"valid": True, "problems": [], "dashboard": CONVERTED, "visibility": "shared", "report": REPORT,
                            "refusals": [{"code": "dashboard_folder", "path": "metadata.folder", "message": "x"}]})
    made = await _card()
    answer = json.loads(made.answer)
    assert made.plan is None and answer["status"] == "invalid"
    assert answer["problems"] == [{"path": "metadata.folder", "message": dashboard_builder.FOLDER_SAYS["dashboard_folder"]}]


async def test_the_check_sends_a_creates_visibility_and_counts_a_folder_refusal_as_a_problem(modules_on, gateway):
    gateway.answers[("POST", dashboard_builder.VALIDATE_PATH)] = (200, {"valid": True, "problems": [],
        "refusals": [{"code": "dashboard_widens", "path": "metadata.folder", "message": "x"}]})
    from app.services.http_shared import ScopedClient

    client = ScopedClient(module_ai_tools.GATEWAY_URL, timeout=module_ai_tools.TIMEOUT_SECONDS, headers={})
    problems, refused = await dashboard_builder._schema(client, CONVERTED, "shared")
    assert refused is None and problems == [{"path": "metadata.folder", "message": dashboard_builder.FOLDER_SAYS["dashboard_widens"]}]
    await dashboard_builder._schema(client, CONVERTED)
    asked = [r.url.params.get("visibility") for r in gateway.seen if r.url.path == dashboard_builder.VALIDATE_PATH]
    assert asked == ["shared", None]


def test_the_report_counts_the_defaults_the_import_writes():
    report = dashboard_builder.report_of({**REPORT, "filled": [{"path": "panels.p1.options.showControls", "reason": "false"}] * 3})
    assert report["counts"]["filled"] == 3
    assert "filled" not in dashboard_builder.report_of(REPORT)["counts"]
