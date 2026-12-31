"""A dashboard that is view only for the person gets no card from dashboards_patch or dashboards_restore, and a create
may name edit_access."""
import copy
import json
from datetime import timedelta
from types import SimpleNamespace

from app import api_dashboard_draft as api
from app.database import utcnow
from app.services.ai import dashboard_builder, dashboard_plan, module_ai_tools
from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_dashboard_builder import _person, gateway, reads  # noqa: F401
from tests.test_dashboard_draft import _post, client  # noqa: F401
from tests.test_dashboard_draft_reads import _base, _card
from tests.test_dashboard_draft_reads_route import _db
from tests.test_dashboard_panel_query import DASHBOARD
from tests.test_module_ai_tools import ADMIN, D1

PATCH = {"id": D1, "version": 3, "operations": [{"op": "replace", "path": "/metadata/title", "value": "x"}]}


async def _changed(gateway, tool="dashboards_patch", locked=False, **envelope):
    doc = copy.deepcopy(DASHBOARD)
    if locked:
        doc["spec"]["ext"] = {"editable": False}
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc, **envelope})
    return await module_ai_tools.changed_document(module_ai_tools.get(tool), PATCH, authorization="Bearer t", cluster="c1")


async def test_a_view_only_dashboard_gets_no_card_and_says_who_to_ask(modules_on, gateway):
    for tool in ("dashboards_patch", "dashboards_restore"):
        _named, answer, document = await _changed(gateway, tool, edit_access="owner", can_edit=False)
        body = json.loads(answer)
        assert body["status"] == "view_only" and document is None
        assert "owner or an administrator" in body["message"] and "copy" in body["message"]


async def test_view_only_is_said_before_the_lock(modules_on, gateway):
    _named, answer, _document = await _changed(gateway, locked=True, edit_access="owner", can_edit=False)
    assert json.loads(answer)["status"] == "view_only"


async def test_one_who_may_edit_and_an_older_service_go_on(modules_on, gateway):
    for envelope in ({"edit_access": "owner", "can_edit": True}, {"edit_access": "inherit", "can_edit": False}, {}):
        _named, answer, document = await _changed(gateway, **envelope)
        assert answer is None and document is not None


def test_a_create_names_edit_access_and_the_plan_shows_it(modules_on):
    assert "edit_access" in module_ai_tools.get("dashboards_create").parameters["properties"]
    closed = dashboard_builder._settings(DASHBOARD, None, {"edit_access": "owner"})["fields"]
    assert any(f["field"] == "edit_access" for f in closed)
    open_ = dashboard_builder._settings(DASHBOARD, None, {})["fields"]
    assert not any(f["field"] == "edit_access" for f in open_)
    assert not any(f["field"] == "edit_access" for f in dashboard_plan.fields_of(DASHBOARD, before=DASHBOARD)[0])


def test_the_draft_route_keeps_a_waiting_cards_edit_access_with_its_document(client, monkeypatch):  # noqa: F811
    held = {"metadata": {"title": "T"}, "spec": {"panels": {}}}
    other = {"metadata": {"title": "U"}, "spec": {"panels": {}}}
    card = SimpleNamespace(tool="dashboards_create", cluster="c1", expires_at=utcnow() + timedelta(minutes=5),
                           args={"dashboard": held, "visibility": "shared", "edit_access": "owner"})
    _db(monkeypatch, approvals=[card])
    turns = []

    async def read(service, authorization, cluster, message, fix=False):
        turns.append(service)

    monkeypatch.setattr(api, "read_material", read)
    app = client.make()
    assert _post(app, {"message": "one more panel"}).status_code == 200
    for document, source in ((held, "card"), (other, "card"), (held, "editor")):
        assert _post(app, {"message": "one more panel", "base": {"document": document, "from": source}}).status_code == 200
    assert [getattr(s, "dashboard_edit_access", None) for s in turns] == ["owner", "owner", None, None]


async def test_a_card_changed_by_operations_stays_view_only(modules_on, gateway):  # noqa: F811
    service = _person(ADMIN)
    service.dashboard_base, service.dashboard_visibility, service.dashboard_edit_access = _base(), "shared", "owner"
    card = await _card(service, {"operations": [{"op": "remove", "path": "/spec/panels/mem"}]})
    assert card.answer is None and card.args["edit_access"] == "owner" and card.args["visibility"] == "shared"
