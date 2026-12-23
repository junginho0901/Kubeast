"""A dashboards builder's new card replaces the older card of the same chat that still waits: a dashboards_create card
any earlier waiting dashboards_create card of the conversation, a dashboards_patch card the earlier waiting
dashboards_patch cards of the same dashboard (app/services/ai/dashboard_builder.py supersede). The older card ends
expired with the reason the card shows (result_key "superseded") and can no longer be approved; the chat is told its id
on the stream. A card of another chat, of another dashboard, or of the other write is left waiting. Each on the API-key
loop and on Claude Code (a subscription), with the model stood in."""
import copy
import json
import logging
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.database import SUPERSEDED_RESULT
from tests.module_tools_on import contract_tools, forget, modules_off, modules_on  # noqa: F401
from tests.test_cause_mode_subscription import ClaudeCode
from tests.test_dashboard_builder import (
    AUTH, DOC, NAMESPACE, SAVED_ID, _doc, _panel, call, cards_of, chat, gateway, say, writes,  # noqa: F401
)
from tests.test_module_ai_tools import WRITER, _approving, db  # noqa: F401

PATHS = ["anthropic", "claude-code"]
OTHER_ID = "00000000-0000-4000-8000-0000000000bb"


async def turn_of(monkeypatch, provider, tool, args, session="s1"):
    """One AI Chat turn whose model makes one call of `tool`, on the API-key loop or on Claude Code."""
    if provider == "claude-code":
        cc = ClaudeCode([("", [(tool, args)]), ("It waits for your approval.", [])])
        return await chat(monkeypatch, provider="claude-code", cc=cc, session=session)
    return await chat(monkeypatch, replies=[call(tool, args), say("It waits for your approval.")], session=session)


def card_id(turn):
    (card,) = cards_of(turn)
    return card["approval_required"]


def superseded_on(turn):
    return [e["approvals_superseded"] for e in turn.events if isinstance(e, dict) and "approvals_superseded" in e]


def retitled(doc, title):
    return {**copy.deepcopy(doc), "metadata": {**doc["metadata"], "title": title}}


@pytest.mark.parametrize("provider", PATHS)
async def test_a_new_create_card_replaces_the_waiting_create_card_of_the_same_chat(monkeypatch, modules_on, gateway, db, provider):
    await db.create_session("s2", user_id="u1", title="another chat")
    first = card_id(await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": DOC}))
    other_chat = card_id(await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": DOC}, session="s2"))
    newer_turn = await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": retitled(DOC, "Web RED, with p99")})
    newer = card_id(newer_turn)
    assert superseded_on(newer_turn) == [[first]]
    older = await db.get_tool_approval(first)
    assert (older.status, older.result) == ("expired", SUPERSEDED_RESULT) and older.decided_at is not None
    assert (await db.get_tool_approval(newer)).status == "pending"
    assert (await db.get_tool_approval(other_chat)).status == "pending"
    # what the card reads of it: expired, with the reason's key
    api, rows = _approving(monkeypatch, WRITER)
    shown = await api.get_tool_approval(first, authorization=AUTH)
    assert (shown["status"], shown["result_key"]) == ("expired", "superseded")
    # it can no longer be approved, and nothing runs; the newer card is approved
    with pytest.raises(HTTPException) as refused:
        await api.approve_tool_approval(first, request=SimpleNamespace(), authorization=AUTH)
    assert refused.value.status_code == 409 and refused.value.detail == "Approval is expired"
    assert [(r["action"], r.get("result")) for r in rows] == [("ai.tool.approve", "failure")]
    assert writes(gateway) == []
    created = {**retitled(DOC, "Web RED, with p99"), "metadata": {**DOC["metadata"], "title": "Web RED, with p99", "id": SAVED_ID, "version": 1, "scope": {"cluster": "c1"}}}
    gateway.answers[("POST", "/api/v1/dashboards/")] = (201, {"dashboard": created, "visibility": "private"})
    assert (await api.approve_tool_approval(newer, request=SimpleNamespace(), authorization=AUTH))["status"] == "executed"
    assert [(r.method, r.url.path) for r in writes(gateway)] == [("POST", "/api/v1/dashboards/")]


@pytest.mark.parametrize("provider", PATHS)
async def test_a_new_change_card_replaces_the_waiting_change_of_the_same_dashboard_only(monkeypatch, modules_on, gateway, db, provider):
    for did, title in ((SAVED_ID, "Web"), (OTHER_ID, "API")):
        saved = _doc({"rate": _panel("timeseries", "Requests", 'sum(rate(http_requests_total{job="web"}[5m]))')}, [NAMESPACE],
                     id=did, version=3, title=title, scope={"cluster": "c1"})
        gateway.answers[("GET", f"/api/v1/dashboards/{did}")] = (200, {"dashboard": saved, "visibility": "shared"})

    def retitle(did, title):
        return {"id": did, "version": 3, "operations": [{"op": "replace", "path": "/metadata/title", "value": title}]}

    change = card_id(await turn_of(monkeypatch, provider, "dashboards_patch", retitle(SAVED_ID, "Web 2")))
    other_dashboard = card_id(await turn_of(monkeypatch, provider, "dashboards_patch", retitle(OTHER_ID, "API 2")))
    create = card_id(await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": DOC}))
    newer_turn = await turn_of(monkeypatch, provider, "dashboards_patch", retitle(SAVED_ID, "Web 3"))
    newer = card_id(newer_turn)
    assert superseded_on(newer_turn) == [[change]]
    assert [(await db.get_tool_approval(a)).status for a in (change, other_dashboard, create, newer)] == ["expired", "pending", "pending", "pending"]
    assert (await db.get_tool_approval(change)).result == SUPERSEDED_RESULT


async def test_a_card_that_was_decided_is_not_replaced(monkeypatch, modules_on, gateway, db):
    first = card_id(await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": DOC}))
    api, _rows = _approving(monkeypatch, WRITER)
    await api.reject_tool_approval(first, request=SimpleNamespace(), authorization=AUTH)
    newer_turn = await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": retitled(DOC, "Web RED 2")})
    assert superseded_on(newer_turn) == []
    rejected = await db.get_tool_approval(first)
    assert (rejected.status, rejected.result) == ("rejected", None)


async def test_a_replace_that_fails_leaves_the_new_card_and_says_so_in_the_log(monkeypatch, modules_on, gateway, db, caplog):
    first = card_id(await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": DOC}))

    async def broken(**_kw):
        raise RuntimeError("the database went away")

    monkeypatch.setattr(db, "supersede_tool_approvals", broken)
    with caplog.at_level(logging.WARNING, logger="kubeast.ai"):
        newer_turn = await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": retitled(DOC, "Web RED 2")})
    assert superseded_on(newer_turn) == [] and (await db.get_tool_approval(card_id(newer_turn))).status == "pending"
    assert (await db.get_tool_approval(first)).status == "pending"
    lines = [r.getMessage() for r in caplog.records if r.name == "kubeast.ai"]
    assert "dashboards builder: could not replace the waiting cards: RuntimeError" in lines
    assert not any("database went away" in line for line in lines)


def test_the_note_says_a_new_card_replaces_the_waiting_one():
    from app.services.ai import dashboard_builder

    assert ("The new card replaces only the waiting card for the same target (a new dashboard of the same name in the same "
            "folder, a change of the same dashboard), which can no longer be approved; a card for another target stays.") in dashboard_builder.NOTE
    assert "the user rejects the card they no longer want" not in dashboard_builder.NOTE
    assert json.dumps(dashboard_builder.NOTE).isascii()
