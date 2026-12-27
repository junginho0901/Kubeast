"""A change of a document whose text the model was given with values hidden: a text written again without one of them
gets no card, on the editor's document, the chat's waiting card and a saved dashboard."""
import copy
import json

import pytest

from app.services.ai import dashboard_builder, dashboard_draft as draft, module_ai_tools, streaming
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import (AUTH, NAMESPACE, SAVED_ID, _doc, _panel, _person, call, cards_of, chat,  # noqa: F401
                                          db, gateway, results_of, say)
from tests.test_module_ai_tools import ADMIN

HIDDEN = "hunter2value"
QUERY = 'count(kube_secret_info{namespace="$namespace", secret=~"$secret"})'
CONTENT = "/spec/panels/notes/options/content"
LINK = "/spec/panels/m/fieldDefaults/links/0"
LOSE = [{"op": "replace", "path": CONTENT, "value": "# Log in\nkeep"}]


def _base():
    return _doc({"notes": {"kind": "text", "title": "Notes", "options": {"content": f"# login\npassword: {HIDDEN}\nkeep"}},
                 "n": _panel("stat", "Secrets", QUERY),
                 "m": {**_panel("stat", "M", "up"), "fieldDefaults": {"links": [{"title": "wiki", "url": f"https://wiki.example/x?token={HIDDEN}"}]}}},
                [NAMESPACE, {"name": "secret", "kind": "textbox", "current": {"text": ".*", "value": ".*"}}])


async def _screens(operations, base=None, args=None):
    person = _person(ADMIN)
    person.dashboard_base, person.dashboard_base_from_screen = base or _base(), True
    return await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"), args or {"operations": operations},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


@pytest.mark.parametrize("operations, place", [
    (LOSE, "panels/notes/options/content"),
    ([{"op": "replace", "path": "/spec/panels/n/queries/0/expr", "value": 'sum(count(kube_secret_info{namespace="$namespace"}))'}],
     "panels/n/queries/0/expr"),
    ([{"op": "replace", "path": LINK, "value": {"title": "Wiki", "url": "https://wiki.example/x"}}], "panels/m/fieldDefaults/links/0/url"),
    ([{"op": "replace", "path": "/spec/panels/notes", "value": {"kind": "text", "title": "N", "options": {"content": "keep"}}}],
     "panels/notes/options/content"),
])
async def test_a_text_written_again_without_what_was_hidden_gets_no_card(modules_on, gateway, operations, place):
    made = await _screens(operations)
    answer = json.loads(made.answer)
    assert made.plan is None and answer["error"] == "hidden_value" and answer["problems"][0]["path"] == place
    assert place in answer["message"] and HIDDEN not in made.answer and "$secret" not in made.answer


@pytest.mark.parametrize("operations", [
    [{"op": "replace", "path": "/spec/panels/n/queries/0/expr", "value": f"sum({QUERY})"}],
    [{"op": "remove", "path": "/spec/panels/notes"}],
    [{"op": "remove", "path": CONTENT}],
    [{"op": "remove", "path": LINK}],
    [{"op": "replace", "path": "/spec/panels/m/title", "value": "MM"}],
    [{"op": "replace", "path": "/spec/panels/notes/title", "value": "NN"}],
    [{"op": "move", "from": "/spec/panels/notes", "path": "/spec/panels/notes2"}],
    [{"op": "add", "path": LINK, "value": {"title": "a", "url": "https://a.example/"}}],
], ids=["put back right", "panel removed", "text removed", "link removed", "another panel", "title only", "panel moved", "link before"])
async def test_removing_moving_and_other_places_still_make_a_card(modules_on, gateway, operations):
    made = await _screens(operations)
    assert made.answer is None, made.answer


async def test_a_variable_is_matched_by_its_name(modules_on, gateway):
    base = _doc({"a": _panel("stat", "A", "up")}, [{"name": "zz", "kind": "textbox", "current": {"text": "x", "value": "x"}},
                                                    {"name": "note", "kind": "textbox", "label": f"password: {HIDDEN}"}])
    moved = await _screens([{"op": "remove", "path": "/spec/variables/0"}], base)
    assert moved.answer is None, moved.answer
    lost = await _screens([{"op": "replace", "path": "/spec/variables/1/label", "value": "Note"}], base)
    assert json.loads(lost.answer)["problems"][0]["path"] == "variables/note/label"


async def test_the_draft_route_turn_is_refused_too(monkeypatch, modules_on, gateway, db):
    real = streaming.session_chat_stream

    def over(service, *args, **kwargs):
        service.dashboard_base, service.dashboard_base_from_screen = _base(), True
        return real(service, *args, system_prompt_override=draft.SYSTEM, tool_filter=lambda t: draft.with_fields(draft.tool_filter(t)),
                    extra_context_block=lambda numbers: draft.base_block(_base(), numbers), **kwargs)

    monkeypatch.setattr(streaming, "session_chat_stream", over)
    turn = await chat(monkeypatch, ask="change login to Log in", replies=[call("dashboards_create", {"operations": LOSE}, "a"), say("done")])
    assert not cards_of(turn) and "hidden_value" in str(results_of(turn, "dashboards_create"))
    assert HIDDEN not in json.dumps(turn.sent)


@pytest.mark.parametrize("args", [{"operations": LOSE}, {"dashboard": "whole"}], ids=["operations", "a whole document"])
async def test_the_chats_waiting_card_is_read_hidden_and_keeps_its_text(monkeypatch, modules_on, gateway, db, args):
    await chat(monkeypatch, replies=[call("dashboards_create", {"dashboard": _base()}), say("waits")])
    if "dashboard" in args:
        args = {"dashboard": _base()}
        del args["dashboard"]["spec"]["panels"]["m"]  # what the model writes holds no value it was not given
        args["dashboard"]["spec"]["panels"]["notes"]["options"]["content"] = "# Log in\nkeep"
    turn = await chat(monkeypatch, ask="change login to Log in", replies=[call("dashboards_create", args, "c9"), say("done")])
    assert HIDDEN not in json.dumps(turn.sent)
    assert not cards_of(turn) and "hidden_value" in str(results_of(turn, "dashboards_create"))


async def test_a_saved_dashboards_patch_is_refused_too(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"id": SAVED_ID, "version": 3, "visibility": "private", "dashboard": _base()})
    made = await dashboard_builder.card(_person(ADMIN), module_ai_tools.get("dashboards_patch"), {"id": SAVED_ID, "version": 3, "operations": LOSE},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert made.plan is None and json.loads(made.answer)["error"] == "hidden_value" and HIDDEN not in made.answer


async def test_a_bare_link_of_the_base_is_read_from_the_library(modules_on, gateway):
    link = "11111111-1111-1111-1111-111111111111"
    base = _doc({"a": _panel("stat", "A", "up")}, [{"name": "linked", "kind": "query", "libraryVariable": {"id": link}}])
    await _screens([{"op": "replace", "path": "/spec/panels/a/title", "value": "B"}], base)
    assert any(r.url.path == dashboard_builder.LIBRARY_VARIABLE_PATH + link for r in gateway.seen)
