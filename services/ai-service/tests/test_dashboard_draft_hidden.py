"""A change of a document whose text the model was given with values hidden: a text written again without one of them
gets no card, on the editor's document, the chat's waiting card and a saved dashboard."""
import asyncio
import copy
import json
import signal
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from starlette.requests import Request

from app import api_dashboard_draft
from app.security import TokenPayload
from app.services.ai import dashboard_builder, dashboard_draft as draft, module_ai_tools, streaming
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_cause_mode_subscription import ClaudeCode
from tests.test_dashboard_draft import BOTH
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


def test_a_long_text_that_does_not_line_up_is_answered_at_once():
    text = "".join(f"password: value{i}\n" for i in range(40)) + "token: abcdef, "

    def stop(*_):
        raise TimeoutError

    before = signal.signal(signal.SIGALRM, stop)
    signal.alarm(5)
    try:
        lost = draft.lost_hidden(_doc({"t": {"kind": "text", "title": "T", "options": {"content": text}}}),
                                 _doc({"t": {"kind": "text", "title": "T", "options": {"content": "keep"}}}))
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, before)
    assert lost == ["panels/t/options/content"]


@pytest.mark.parametrize("text, read, pieces", [
    ("a: one, b: two.", "a: <REDACTED:x>, b: <REDACTED:x>.", ["one", "two"]),
    ("onetwo", "<REDACTED:x><REDACTED:x>", ["onetwo"]),
    ("a: one", "A: <REDACTED:x>", ["a: one"]),
    ("a: one tail", "a: <REDACTED:x> end", ["a: one tail"]),
    ("a: one, a: two", "a: <REDACTED:x>, gone <REDACTED:x>", ["a: one, a: two"]),
    ("xx", "x<REDACTED:x>x", []),
])
def test_the_pieces_behind_the_placeholders(text, read, pieces):
    assert draft._hidden(text, read) == pieces


KEPT = 'count(kube_secret_info{namespace="$namespace"})'


def _wide():
    base = _base()
    base["spec"]["panels"]["two"] = {**_panel("timeseries", "Two", "up"),
                                     "queries": [{"refId": "A", "expr": QUERY}, {"refId": "B", "expr": "up"}]}
    base["spec"]["variables"].append({"name": "note", "kind": "textbox", "label": f"password: {HIDDEN}", "current": {"text": "x", "value": "x"}})
    return base


def _replace(path, value):
    return {"op": "replace", "path": path, "value": value}


@pytest.mark.parametrize("operations, names", [
    ([{"op": "move", "from": "/spec/panels/notes", "path": "/spec/panels/notes2"}, _replace("/spec/panels/notes2/options/content", "keep")], ["Notes"]),
    ([{"op": "remove", "path": "/spec/panels/notes"},
      {"op": "add", "path": "/spec/panels/login", "value": {"kind": "text", "title": "Notes", "options": {"content": "keep"}}}], ["Notes"]),
    ([_replace("/spec/panels/two/queries", [{"refId": "B", "expr": "up"}, {"refId": "A", "expr": KEPT}])], ["Two"]),
    ([{"op": "remove", "path": "/spec/panels/two/queries/0"}, {"op": "add", "path": "/spec/panels/two/queries/-", "value": {"refId": "C", "expr": KEPT}}], ["Two"]),
    ([{"op": "remove", "path": LINK}, {"op": "add", "path": "/spec/panels/m/links", "value": [{"title": "wiki", "url": "https://wiki.example/x"}]}], ["M"]),
    ([_replace("/spec/panels/two/queries/0/expr", "up")], ["Two"]),
    ([_replace("/spec/variables/2/name", "memo"), _replace("/spec/variables/2/label", "Memo")], ["note"]),
    ([{"op": "remove", "path": "/spec/panels/notes"}], ["Notes"]),
    ([_replace("/spec/panels/m/title", "MM")], []),
    ([{"op": "move", "from": "/spec/panels/notes", "path": "/spec/panels/notes2"}], []),
], ids=["moved and rewritten", "removed and added", "list reordered", "removed and appended", "link moved", "another query's text",
        "variable renamed", "panel removed", "another panel", "moved only"])
async def test_the_plan_names_where_a_value_the_model_was_not_given_drops_out(modules_on, gateway, operations, names):
    made = await _screens(operations, _wide())
    assert made.answer is None, made.answer
    assert made.plan.get("hidden_gone", []) == names
    assert HIDDEN not in json.dumps(made.plan.get("hidden_gone", []))


@pytest.mark.parametrize("from_screen, where", [(True, "it here in this editor."),
                                                (False, "it in the dashboard's editor after approving the card.")])
async def test_the_refusal_says_where_the_person_can_change_it(modules_on, gateway, from_screen, where):
    person = _person(ADMIN)
    person.dashboard_base, person.dashboard_base_from_screen = _base(), from_screen
    made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"), {"operations": LOSE},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert json.loads(made.answer)["message"].endswith(where)


async def test_a_saved_dashboards_refusal_names_its_editor(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"id": SAVED_ID, "version": 3, "visibility": "private", "dashboard": _base()})
    made = await dashboard_builder.card(_person(ADMIN), module_ai_tools.get("dashboards_patch"), {"id": SAVED_ID, "version": 3, "operations": LOSE},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert json.loads(made.answer)["message"].endswith("it in the dashboard's editor.")


@pytest.mark.parametrize("operations, names", [
    ([_replace("/spec/panels/two/queries", [{"refId": "B", "expr": "up"}, {"refId": "A", "expr": KEPT}]),
      {"op": "add", "path": "/spec/panels/new", "value": _panel("stat", "New", QUERY)}], ["Two"]),
    ([{"op": "copy", "from": "/spec/panels/notes", "path": "/spec/panels/copy"}, {"op": "remove", "path": CONTENT},
      {"op": "add", "path": "/spec/panels/notes/description", "value": "keep"}], ["Notes"]),
    ([{"op": "add", "path": "/spec/panels/n/fieldDefaults", "value": {"links": []}},
      {"op": "move", "from": LINK, "path": "/spec/panels/n/fieldDefaults/links/-"}], ["M"]),
], ids=["the same text written elsewhere", "panel copied, the first one's line left out", "link moved to another panel"])
async def test_a_panel_that_stays_is_counted_by_itself(modules_on, gateway, operations, names):
    made = await _screens(operations, _wide())
    assert made.answer is None, made.answer
    assert made.plan.get("hidden_gone", []) == names


@pytest.mark.parametrize("value, new", [("admin", "user: admin\nkeep"), ("x", "max\nkeep"), ("5", "keep 5 days")])
async def test_a_short_value_left_out_is_named(modules_on, gateway, value, new):
    base = _doc({"t": {"kind": "text", "title": "T", "options": {"content": f"user: admin\npassword: {value}\nkeep"}}}, [NAMESPACE])
    made = await _screens([_replace("/spec/panels/t/options/content", new)], base)
    assert made.answer is None, made.answer
    assert made.plan.get("hidden_gone", []) == ["T"]


def _lines(panels, each):
    return _doc({f"p{i}": {"kind": "text", "title": f"T{i}",
                           "options": {"content": "".join(f"token: k{i * each + k:x}z\n" for k in range(each))}} for i in range(panels)})


def test_twenty_thousand_hidden_pieces_are_counted_in_time():
    before = _lines(400, 50)
    after = copy.deepcopy(before)
    after["spec"]["panels"]["p0"]["title"] = "renamed"

    def stop(*_):
        raise TimeoutError

    old = signal.signal(signal.SIGALRM, stop)
    signal.alarm(5)
    try:
        lost, gone = draft.hidden_change(before, after)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)
    assert lost == [] and gone == []


async def test_the_comparison_runs_off_the_event_loop(monkeypatch, modules_on, gateway):
    real, ran = draft.hidden_change, []

    def watched(*args, **kwargs):
        ran.append(threading.current_thread() is threading.main_thread())
        return real(*args, **kwargs)

    monkeypatch.setattr(draft, "hidden_change", watched)
    await _screens([_replace("/spec/panels/m/title", "MM")], _wide())
    assert ran == [False]


async def test_a_later_waiting_card_still_says_what_an_earlier_one_dropped(monkeypatch, modules_on, gateway, db):
    async def told(ask, args):
        turn = await chat(monkeypatch, ask=ask, replies=[call("dashboards_create", args), say("ok")])
        assert cards_of(turn), results_of(turn, "dashboards_create")
        return next(e["plan"] for e in turn.events if isinstance(e, dict) and isinstance(e.get("plan"), dict)).get("hidden_gone", [])

    reordered = [{"refId": "B", "expr": "up"}, {"refId": "A", "expr": KEPT}]
    assert await told("make", {"dashboard": _wide()}) == []
    assert await told("other order", {"operations": [_replace("/spec/panels/two/queries", reordered)]}) == ["Two"]
    assert await told("name M MM", {"operations": [_replace("/spec/panels/m/title", "MM")]}) == ["Two"]
    assert await told("name M again", {"operations": [_replace("/spec/panels/m/title", "M3")]}) == ["Two"]
    assert await told("put it back", {"operations": [_replace("/spec/panels/two/queries/1/expr", QUERY)]}) == []
    assert await told("and M", {"operations": [_replace("/spec/panels/m/title", "M4")]}) == []


async def _box(monkeypatch, db, ask, operations, base):
    """One turn of the editor's draft route, with the document the screen sends ({document, from}; None: none)."""
    real = streaming.session_chat_stream

    async def none(*args, **kwargs):
        return None

    async def store():
        return db

    for name in ("authorize_session", "read_material", "require_audit_ready", "write_audit"):
        monkeypatch.setattr(api_dashboard_draft, name, none)
    monkeypatch.setattr(api_dashboard_draft, "conversation", store)

    def through(service, session, words, audit_actor=None, **ignored):
        service.session_chat_stream = lambda sid, message, **kwargs: real(service, sid, message, **kwargs)

        async def build(*args):
            return service

        monkeypatch.setattr(api_dashboard_draft, "build_service", build)
        monkeypatch.setattr(api_dashboard_draft, "audit_meta", lambda *args: (audit_actor, {"path": "/x"}))

        async def answer():
            body = api_dashboard_draft.DraftRequest(message=words, **({"base": base} if base else {}))
            request = Request({"type": "http", "method": "POST", "path": "/x", "headers": [], "query_string": b"", "client": ("1", 1)})
            user = TokenPayload(user_id="u1", role="member", email="me@x", matrix={"c1": tuple(BOTH)})
            response = await api_dashboard_draft.dashboard_draft(session, body, request, user, "Bearer t", "c1", None)
            async for piece in response.body_iterator:
                yield piece if isinstance(piece, str) else piece.decode()

        return answer()

    monkeypatch.setattr(streaming, "session_chat_stream", through)
    try:
        return await chat(monkeypatch, ask=ask, replies=[call("dashboards_create", {"operations": operations}), say("ok")])
    finally:
        monkeypatch.setattr(streaming, "session_chat_stream", real)


def _told(turn):
    assert cards_of(turn), results_of(turn, "dashboards_create")
    return next(e["plan"] for e in turn.events if isinstance(e, dict) and isinstance(e.get("plan"), dict)).get("hidden_gone", [])


@pytest.mark.parametrize("sends_the_card", [True, False], ids=["the box sends the card", "the card was not read"])
async def test_the_next_draft_and_ai_chat_still_say_what_the_first_draft_dropped(monkeypatch, modules_on, gateway, db, sends_the_card):
    reordered = [_replace("/spec/panels/two/queries", [{"refId": "B", "expr": "up"}, {"refId": "A", "expr": KEPT}])]
    first = await _box(monkeypatch, db, "other order", reordered, {"document": _wide(), "from": "editor"})
    card = (await db.list_tool_approvals("s1", "u1", pending_only=True))[-1].args["dashboard"]
    second = await _box(monkeypatch, db, "name M", [_replace("/spec/panels/m/title", "MM")],
                        {"document": json.loads(json.dumps(card)), "from": "card"} if sends_the_card else None)
    third = await chat(monkeypatch, ask="name M again", replies=[call("dashboards_create", {"operations": [_replace("/spec/panels/m/title", "M3")]}), say("ok")])
    assert [_told(first), _told(second), _told(third)] == [["Two"]] * 3


async def test_the_editors_own_document_starts_the_names_over(monkeypatch, modules_on, gateway, db):
    reordered = [_replace("/spec/panels/two/queries", [{"refId": "B", "expr": "up"}, {"refId": "A", "expr": KEPT}])]
    await _box(monkeypatch, db, "other order", reordered, {"document": _wide(), "from": "editor"})
    again = await _box(monkeypatch, db, "name M", [_replace("/spec/panels/m/title", "MM")], {"document": _wide(), "from": "editor"})
    assert _told(again) == []


async def test_large_comparisons_at_once_leave_the_shared_threads_free(monkeypatch, modules_on, gateway):
    loop, hold, running, most = asyncio.get_running_loop(), threading.Event(), [], []
    loop.set_default_executor(ThreadPoolExecutor(max_workers=2))
    real = draft.hidden_change

    def slow(*args, **kwargs):
        running.append(1)
        most.append(len(running))
        hold.wait(10)
        running.pop()
        return real(*args, **kwargs)

    monkeypatch.setattr(draft, "hidden_change", slow)
    cards = [asyncio.create_task(_screens([_replace("/spec/panels/m/title", "MM")], _wide())) for _ in range(8)]
    try:
        for _ in range(200):
            await asyncio.sleep(.01)
            if running:
                break
        await asyncio.sleep(.2)
        assert await asyncio.wait_for(asyncio.to_thread(lambda: "masked"), 2) == "masked"
    finally:
        hold.set()
        await asyncio.gather(*cards)
    assert max(most) <= 2


class _Together(ClaudeCode):
    """A run whose model response holds several calls that are run at once."""

    async def turn(self, *, messages, tools, run_tool, out, **kw):
        calls = []
        for name, args in self.runs.pop(0)[0][1]:
            cid = out.tool_calls
            out.tool_calls += 1
            out.parts.append(("tool", cid))
            calls.append((name, args, cid))
            yield f"data: {json.dumps({'function': name, 'args': args, 'call_id': cid})}\n\n"
        for events, _ in await asyncio.gather(*(run_tool(name, args, 1, cid) for name, args, cid in calls)):
            for event in events:
                yield event
        out.turns = 1


async def test_two_builder_calls_at_once_take_turns(monkeypatch, modules_on, gateway, db):
    await chat(monkeypatch, provider="claude-code", ask="make", cc=ClaudeCode([("", [("dashboards_create", {"dashboard": _wide()})]), ("ok", [])]))
    calls = [("dashboards_create", {"operations": [_replace("/spec/panels/m/title", "MM")]}),
             ("dashboards_create", {"operations": [_replace("/spec/panels/notes/title", "NN")]})]
    await chat(monkeypatch, provider="claude-code", ask="name both", cc=_Together([("", calls)]))
    newest = (await db.list_tool_approvals("s1", "u1", pending_only=True))[-1].args["dashboard"]["spec"]["panels"]
    assert (newest["m"]["title"], newest["notes"]["title"]) == ("MM", "NN")


async def test_every_name_is_in_the_plan_past_forty(modules_on, gateway):
    link = lambda i: {**_panel("stat", f"P{i}", "up"), "fieldDefaults": {"links": [{"title": "w", "url": f"https://w.example/{i}?token={HIDDEN}{i:04d}"}]}}
    made = await _screens([{"op": "remove", "path": f"/spec/panels/p{i}/fieldDefaults/links"} for i in range(50)],
                          _doc({f"p{i}": link(i) for i in range(50)}, [NAMESPACE]))
    assert made.answer is None, made.answer
    assert len(made.plan["hidden_gone"]) == 50 and len(made.plan["hidden_had"]) == 50


async def test_panels_of_one_title_are_each_counted(modules_on, gateway):
    base = _doc({f"p{i}": {"kind": "text", "title": "CPU", "options": {"content": f"user: a\npassword: hunter{i}\nkeep"}} for i in range(4)}, [NAMESPACE])
    made = await _screens([{"op": "remove", "path": f"/spec/panels/p{i}"} for i in range(3)], base)
    assert made.answer is None, made.answer
    assert made.plan["hidden_gone"] == ["CPU", "CPU", "CPU"]
