"""The draft route with a base: what reaches the turn."""
import json
from datetime import timedelta
from types import SimpleNamespace

from app import api_dashboard_draft as api
from app.database import utcnow
from app.services.ai import dashboard_draft as draft, dashboard_material
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_draft import _post, client  # noqa: F401

DOC = {"metadata": {"title": "T"}, "spec": {"panels": {"p": {"title": "read http://admin:hunter2@store:9090"}}}}


def _db(monkeypatch, messages=(), approvals=()):
    async def get_messages(session_id):
        return list(messages)

    async def list_tool_approvals(session_id, user_id, pending_only=True):
        return list(approvals)

    async def conversation():
        return SimpleNamespace(get_messages=get_messages, list_tool_approvals=list_tool_approvals)

    monkeypatch.setattr(api, "conversation", conversation)


def test_a_base_reaches_the_turn_as_masked_material_and_operations_are_offered(client, monkeypatch):  # noqa: F811
    _db(monkeypatch, messages=[SimpleNamespace(role="assistant", tool_calls=[])])
    assert _post(client.make(), {"message": "drop the panel", "base": {"document": DOC, "from": "editor"}}).status_code == 200
    (call,) = client.stream
    block = call["extra_context_block"](None)
    assert '"title":"T"' in block and "hunter2" not in block and draft.NO_DRAFT_BEFORE in block
    assert call["system_prompt_override"] == draft.SYSTEM and draft.CHANGE_LINE not in block
    tools = call["tool_filter"]([{"type": "function", "function": {"name": "dashboards_create", "parameters": {"type": "object", "required": ["dashboard"]}}}])
    assert "operations" in tools[0]["function"]["parameters"]["properties"]


def test_without_a_base_a_new_draft_is_asked_as_before(client, monkeypatch):  # noqa: F811
    _db(monkeypatch)
    assert _post(client.make()).status_code == 200
    (call,) = client.stream
    assert "extra_context_block" not in call
    tools = call["tool_filter"]([{"type": "function", "function": {"name": "dashboards_create", "parameters": {"type": "object", "required": ["dashboard"]}}}])
    assert "operations" in tools[0]["function"]["parameters"]["properties"]


def test_what_the_turn_read_is_one_audit_row_of_counts(client, monkeypatch):  # noqa: F811
    _db(monkeypatch)

    async def read(service, authorization, cluster, message, fix=False):
        return dashboard_material.Material(cluster, text="Metric names: secret_series_total", read={"metric_names": 3}, unread=["templates: x"])

    monkeypatch.setattr(api, "read_material", read)
    assert _post(client.make()).status_code == 200
    (row,) = [r for r in client.rows if r["action"] == "ai.dashboard.material"]
    assert row["after"] == {"read": {"metric_names": 3}, "not_read": 1} and row["cluster"] == "c1" and row["target_id"] == "s1"
    assert "secret_series_total" in client.stream[0]["extra_context_block"](None)


def test_a_base_that_is_no_document_or_too_long_is_refused_before_anything_runs(client):  # noqa: F811
    c = client.make()
    for document in ({"metadata": {}}, {"spec": {"panels": {}}, "metadata": {"title": "x" * 60_001}}):
        assert _post(c, {"message": "m", "base": {"document": document, "from": "card"}}).status_code == 422
    assert client.build == 0 and client.stream == []


def test_who_sees_a_sent_card_is_the_waiting_cards_only_for_its_own_document_and_an_empty_one_is_read_as_new(client, monkeypatch):  # noqa: F811
    held = {"metadata": {"title": "T"}, "spec": {"panels": {}}}
    card = SimpleNamespace(tool="dashboards_create", cluster="c1", expires_at=utcnow() + timedelta(minutes=5),
                           args={"dashboard": held, "visibility": "shared"})
    _db(monkeypatch, approvals=[card])
    turns = []

    async def read(service, authorization, cluster, message, fix=False):
        turns.append((service, fix))

    monkeypatch.setattr(api, "read_material", read)
    app = client.make()
    for document, source in ((held, "card"), (DOC, "card"), (held, "editor")):
        assert _post(app, {"message": "m", "base": {"document": document, "from": source}}).status_code == 200
    assert all(stream["system_prompt_override"] == draft.SYSTEM for stream in client.stream)
    assert [fix for _s, fix in turns] == [False, True, False]  # a document with no panel is read for as a new one
    assert [getattr(s, "dashboard_visibility", None) for s, _fix in turns] == ["shared", None, None]


WRITTEN = {"metadata": {"title": "T"}, "source": {"raw": "imported-json-only"},
           "spec": {"panels": {"p": {"type": "text", "description": "password: hunter2-d",
                                     "options": {"content": "# notes\ntoken: hunter2-t\napi_key: hunter2-k\nkeep this"}}}}}


def test_the_base_block_masks_member_by_member_leaves_out_the_source_and_keeps_the_document():
    held = json.loads(json.dumps(WRITTEN))
    block = draft.base_block(held)
    assert "keep this" in block and "hunter2" not in block and "imported-json-only" not in block and held == WRITTEN


def test_the_draft_route_masks_the_base_and_marks_it_as_the_screens(client, monkeypatch):  # noqa: F811
    _db(monkeypatch)
    c, services, build = client.make(), [], api.build_service

    async def held(authorization, cluster):
        services.append(await build(authorization, cluster))
        return services[-1]

    monkeypatch.setattr(api, "build_service", held)
    assert _post(c, {"message": "drop the panel", "base": {"document": WRITTEN, "from": "editor"}}).status_code == 200
    block = client.stream[0]["extra_context_block"](None)
    assert "keep this" in block and "hunter2" not in block and "imported-json-only" not in block
    assert services[0].dashboard_base_from_screen is True and services[0].dashboard_base == WRITTEN


def test_a_turn_with_the_screens_document_offers_no_whole_dashboard(client, monkeypatch):  # noqa: F811
    _db(monkeypatch)
    c = client.make()
    for body, offered in (({"message": "m", "base": {"document": DOC, "from": "editor"}}, False), ({"message": "m"}, True)):
        assert _post(c, body).status_code == 200
        (tool,) = client.stream[-1]["tool_filter"]([{"type": "function", "function": {"name": "dashboards_create", "parameters": {
            "type": "object", "properties": {"dashboard": {"type": "object"}}, "required": ["dashboard"]}}}])
        properties = tool["function"]["parameters"]["properties"]
        assert ("dashboard" in properties) is offered and "operations" in properties
        assert ("send dashboard" in properties["operations"]["description"]) is offered


def test_a_colour_name_reaches_the_model_and_a_value_that_is_none_does_not():
    held = {"spec": {"panels": {"a": {"fieldDefaults": {"color": {"mode": "fixed", "token": "series-4"}},
                                      "overrides": [{"set": {"color": {"mode": "fixed", "token": "state-crit"}}}]},
                                "b": {"fieldDefaults": {"color": {"mode": "fixed", "token": "hunter2"}}, "options": {"token": "series-4"}}}}}
    written = json.loads(json.dumps(held))
    block = draft.base_block(held)
    assert '"token":"series-4"' in block and '"token":"state-crit"' in block and "hunter2" not in block
    assert block.count('"token":"series-4"') == 1 and "__colour_name__" not in block and held == written
