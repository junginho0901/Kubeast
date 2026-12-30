"""The dashboards builder's check before its card (app/services/ai/dashboard_builder.py) refuses what dashboards-service
always refuses of the write (services/dashboards-service-go/internal/api): more operations than a patch takes, a change
at a version the dashboard is no longer at, a grant limited to namespaces, and a rename or a move to another folder by a
person who is not the dashboard's owner. Each gets a message for the model and no card, and nothing is read for it past
the dashboard."""
import json
import re
from pathlib import Path

from app.services.ai import dashboard_builder
from app.services.ai import module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import (AUTH, DOC, ERRORS, SAVED_ID, _doc, _panel, _person, call, cards_of, chat,  # noqa: F401
                                          gateway, results_of, say, tool_messages)
from tests.test_module_ai_tools import WRITER, _token, db  # noqa: F401

SAVED = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3, scope={"cluster": "c1"}, folder="team-a")
TITLE = [{"op": "replace", "path": "/metadata/title", "value": "Web, changed"}]
WRITES = ["resource.*.read", "resource.dashboard.write", "ai.tool.*"]
LIMITED_HERE = _token({"c1": WRITES}, {"c1": ("web",)})
LIMITED_ELSEWHERE = _token({"c1": WRITES, "c2": WRITES}, {"c2": ("web",)})


def _saved(gateway, owner="u1", doc=SAVED):
    envelope = {"dashboard": doc, "visibility": "shared"}
    if owner is not None:
        envelope["owner_user_id"] = owner
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, envelope)


async def _patch(ops, version=3, token=WRITER):
    return await dashboard_builder.card(_person(token), module_ai_tools.get("dashboards_patch"),
                                        {"id": SAVED_ID, "version": version, "operations": ops}, authorization=AUTH, cluster="c1")


def _refused(made, status, message):
    answer = json.loads(made.answer)
    assert (answer["status"], answer["message"]) == (status, message) and answer["error"], answer
    assert made.plan is None


def _past_the_dashboard(gateway):
    return [r.url.path for r in gateway.seen if r.url.path != f"/api/v1/dashboards/{SAVED_ID}"]


async def test_a_change_of_more_operations_than_a_patch_takes_gets_no_card(modules_on, gateway):
    _saved(gateway)
    made = await _patch(TITLE * (dashboard_builder.MAX_OPERATIONS + 1))
    _refused(made, "invalid", dashboard_builder.TOO_MANY.format(max=100, n=101))
    assert _past_the_dashboard(gateway) == []
    assert (await _patch(TITLE * dashboard_builder.MAX_OPERATIONS)).answer is None


async def test_a_change_at_a_version_the_dashboard_is_no_longer_at_gets_no_card(modules_on, gateway):
    _saved(gateway)
    _refused(await _patch(TITLE, version=2), "conflict", dashboard_builder.STALE.format(current=3, asked=2))
    assert _past_the_dashboard(gateway) == []
    assert (await _patch(TITLE, version=3)).answer is None


async def test_a_grant_limited_to_namespaces_gets_no_card_for_a_change_or_a_new_dashboard(modules_on, gateway):
    _saved(gateway)
    _refused(await _patch(TITLE, token=LIMITED_HERE), "forbidden", dashboard_builder.LIMITED.format(where="cluster c1", does="changes"))
    made = await dashboard_builder.card(_person(LIMITED_HERE), module_ai_tools.get("dashboards_create"), {"dashboard": DOC},
                                        authorization=AUTH, cluster="c1")
    _refused(made, "forbidden", dashboard_builder.LIMITED.format(where="cluster c1", does="makes"))
    assert _past_the_dashboard(gateway) == []
    assert (await _patch(TITLE, token=LIMITED_ELSEWHERE)).answer is None, "a grant limited on another cluster changes this one's"
    every = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3, scope={"cluster": "*"})
    _saved(gateway, doc=every)
    limited_everywhere = _token({"*": WRITES}, {"*": ("web",)})
    _refused(await _patch(TITLE, token=limited_everywhere), "forbidden", dashboard_builder.LIMITED.format(where="every cluster", does="changes"))


async def test_a_person_with_no_write_permission_on_the_dashboards_cluster_gets_no_card(modules_on, gateway):
    _saved(gateway)
    reads_only = _token({"c1": ["resource.*.read", "ai.tool.*"]})
    where = "cluster c1"
    refused = dashboard_builder.NO_WRITE.format(permission="resource.dashboard.write", where=where)
    _refused(await _patch(TITLE, token=reads_only), "forbidden", refused)
    made = await dashboard_builder.card(_person(reads_only), module_ai_tools.get("dashboards_create"), {"dashboard": DOC},
                                        authorization=AUTH, cluster="c1")
    _refused(made, "forbidden", refused)
    assert _past_the_dashboard(gateway) == []
    writes_elsewhere = _token({"c1": ["resource.*.read", "ai.tool.*"], "c2": WRITES})
    _refused(await _patch(TITLE, token=writes_elsewhere), "forbidden", refused)
    assert (await _patch(TITLE, token=_token({"c1": WRITES}))).answer is None, "write on the dashboard's own cluster"
    every = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3, scope={"cluster": "*"})
    _saved(gateway, doc=every)
    _refused(await _patch(TITLE, token=_token({"c1": WRITES})), "forbidden",
             dashboard_builder.NO_WRITE.format(permission="resource.dashboard.write", where="every cluster"))
    assert (await _patch(TITLE, token=_token({"*": WRITES}))).answer is None, "a grant on every cluster writes a dashboard of every cluster"


async def test_a_rename_or_a_move_to_another_folder_by_someone_not_the_owner_gets_no_card(modules_on, gateway):
    _saved(gateway, owner="u2")
    for ops in ([{"op": "replace", "path": "/metadata/name", "value": "web-blue"}],
                [{"op": "replace", "path": "/metadata/folder", "value": "team-b"}],
                [{"op": "remove", "path": "/metadata/folder"}]):
        gateway.seen.clear()
        _refused(await _patch(ops), "forbidden", dashboard_builder.OWNER_ONLY)
        assert _past_the_dashboard(gateway) == [], ops
    assert (await _patch(TITLE)).answer is None, "another writer changes the title"
    assert (await _patch([{"op": "replace", "path": "/metadata/folder", "value": "team-a"}])).answer is None, "the same folder written again"
    for owner in ("u1", None):
        _saved(gateway, owner=owner)
        made = await _patch([{"op": "replace", "path": "/metadata/name", "value": "web-blue"}])
        assert made.answer is None, f"owner {owner}: the owner renames, and an answer naming no owner is the route's to decide"


async def test_who_manages_a_shared_dashboard_renames_it_and_no_other_kind(modules_on, gateway):
    rename = [{"op": "replace", "path": "/metadata/name", "value": "web-blue"}]
    for visibility, can_manage, card in (("shared", True, True), ("shared", False, False), ("team", True, False),
                                         ("private", True, False)):
        gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (
            200, {"dashboard": SAVED, "visibility": visibility, "owner_user_id": "u2", "can_manage": can_manage})
        made = await _patch(rename)
        if card:
            assert made.answer is None, (visibility, can_manage)
        else:
            _refused(made, "forbidden", dashboard_builder.OWNER_ONLY)


def test_the_operations_a_patch_takes_are_the_routes():
    source = Path(__file__).resolve().parents[2] / "dashboards-service-go" / "internal" / "jsonpatch" / "jsonpatch.go"
    found = re.search(r"^const MaxOperations = (\d+)$", source.read_text(encoding="utf-8"), re.M)
    assert found and int(found.group(1)) == dashboard_builder.MAX_OPERATIONS


async def test_in_the_chat_a_write_the_route_refuses_gets_no_card(monkeypatch, modules_on, gateway, db):
    turn = await chat(monkeypatch, token=LIMITED_HERE, replies=[call("dashboards_create", {"dashboard": DOC}), say("Your grant changes none.")])
    (result,) = results_of(turn, "dashboards_create")
    assert cards_of(turn) == [] and "plan" not in result
    answer = json.loads(tool_messages(turn.sent[1])[-1]["content"])
    assert answer["message"] == dashboard_builder.LIMITED.format(where="cluster c1", does="makes")
    assert [r["result"] for r in turn.rows if r["action"] == "ai.tool.call"] == ["failure"]


def test_the_builders_rule_says_a_new_card_replaces_only_the_waiting_card_for_the_same_target():
    assert "The new card replaces only the waiting card for the same target" in dashboard_builder.NOTE
    assert json.dumps(dashboard_builder.NOTE).isascii()
