"""The dashboards builder's check before its card (app/services/ai/dashboard_builder.py, dashboard_plan.py), past its
first version: a change that would move the dashboard, the card's call, what the plan names besides panels and
variables, a variable a change removes, the query pool's minute, the dashboard's whole time, the check's own time and the
checks of one panel in one answer."""
import asyncio
import copy
import json
import time
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from app.database import SUPERSEDED_RESULT
from app.services import http_shared
from app.services.ai import dashboard_builder
from app.services.ai import dashboard_plan as plans
from app.services.ai import features
from app.services.ai import module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_builder_supersede import PATHS, card_id, superseded_on, turn_of
from tests.test_cause_mode_subscription import ClaudeCode
from tests.test_dashboard_builder import (AUTH, DOC, ERRORS, LOGS, NAMESPACE, RATE, SAVED_ID, TYPO, _doc, _panel, _person,  # noqa: F401
                                          call, cards_of, chat, gateway, reads, results_of, say, tool_messages, writes)
from tests.test_module_ai_tools import WRITER, WRITES_ELSEWHERE, _approving, db  # noqa: F401


def _saved(gateway, doc, visibility="shared"):
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"dashboard": doc, "visibility": visibility})


async def _patch(ops, version=3, cluster="c1", person=None):
    return await dashboard_builder.card(person or _person(), module_ai_tools.get("dashboards_patch"),
                                        {"id": SAVED_ID, "version": version, "operations": ops}, authorization=AUTH, cluster=cluster)


# --- a change that would move the dashboard to another cluster ---------------------------------------------------------

MOVES = {
    "replace the cluster": [{"op": "replace", "path": "/metadata/scope/cluster", "value": "prod"}],
    "replace the scope": [{"op": "replace", "path": "/metadata/scope", "value": {"cluster": "*"}}],
    "remove the cluster": [{"op": "remove", "path": "/metadata/scope/cluster"}],
    "a title, then the cluster": [{"op": "replace", "path": "/metadata/title", "value": "Web"},
                                  {"op": "add", "path": "/metadata/scope/cluster", "value": "prod"}],
}


async def test_a_change_that_moves_the_dashboard_is_refused_at_the_check_before_any_read(modules_on, gateway):
    _saved(gateway, _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3, scope={"cluster": "c2"}))
    for name, ops in MOVES.items():
        gateway.seen.clear()
        made = await _patch(ops, person=_person(WRITES_ELSEWHERE))
        answer = json.loads(made.answer)
        assert answer["status"] == "invalid" and answer["message"] == dashboard_builder.MOVED, name
        assert answer["problems"] == [{"path": "metadata.scope.cluster", "message": "is not changed by a change: leave it out"}], name
        assert made.plan is None, f"{name}: no plan names a cluster for a move"
        assert "c2" not in made.answer and "prod" not in made.answer, f"{name}: the answer names no cluster"
        assert [r.url.path for r in gateway.seen] == [f"/api/v1/dashboards/{SAVED_ID}"], f"{name}: nothing is read past the dashboard"
    gateway.seen.clear()
    same = await _patch([{"op": "replace", "path": "/metadata/scope/cluster", "value": "c2"}], person=_person(WRITES_ELSEWHERE))
    assert same.answer is None and same.cluster == "c2" and same.plan["cluster"] == "c2", "its own cluster written again moves nothing"


async def test_in_the_chat_a_move_gets_no_card_and_no_plan(monkeypatch, modules_on, gateway, db):
    _saved(gateway, _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3, scope={"cluster": "c2"}))
    args = {"id": SAVED_ID, "version": 3, "operations": MOVES["replace the cluster"]}
    turn = await chat(monkeypatch, token=WRITES_ELSEWHERE, replies=[call("dashboards_patch", args), say("A change does not move it.")])
    (result,) = results_of(turn, "dashboards_patch")
    assert cards_of(turn) == [] and "plan" not in result
    assert json.loads(tool_messages(turn.sent[1])[-1]["content"])["message"] == dashboard_builder.MOVED
    assert [r["result"] for r in turn.rows if r["action"] == "ai.tool.call"] == ["failure"]


# --- the card goes on its own call -------------------------------------------------------------------------------------

async def test_the_card_event_names_the_call_whose_check_passed_on_both_loops(monkeypatch, modules_on, gateway, db):
    gateway.prom[TYPO] = (200, {"available": True, "results": []})
    held = {"dashboard": _doc({"t": _panel("stat", "T", TYPO)})}
    api = await chat(monkeypatch, replies=[call("dashboards_create", held, "c0"), call("dashboards_create", {"dashboard": DOC}, "c1"), say("Waits.")])
    cc = await chat(monkeypatch, provider="claude-code", session="s1",
                    cc=ClaudeCode([("", [("dashboards_create", held)]), ("", [("dashboards_create", {"dashboard": DOC})]), ("Waits.", [])]))
    for name, turn in (("API key", api), ("subscription", cc)):
        (card,) = cards_of(turn)
        first, second = results_of(turn, "dashboards_create")
        assert (first["plan"]["problems"], second["plan"]["problems"]) == (1, 0), name
        assert card["call_id"] == second["call_id"] != first["call_id"], name


# --- what the plan names besides panels and variables ------------------------------------------------------------------

async def test_a_creates_plan_names_its_visibility_and_each_field_it_sets_folding_long_ones_with_a_count(modules_on, gateway):
    doc = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, folder="web", description="d" * 1000)
    doc["metadata"]["tags"] = [f"t{i}" for i in range(15)]
    doc["spec"].update(refresh="30s", links=[{"title": "Runbook", "url": "https://runbook.example.invalid/web"}])
    shared = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc, "visibility": "shared"},
                                          authorization=AUTH, cluster="c1")
    fields = {f["field"]: f for f in shared.plan["fields"]}
    assert list(fields) == ["visibility", "title", "name", "description", "folder", "tags", "time", "refresh", "links", "layout"]
    assert fields["visibility"] == {"field": "visibility", "after": {"text": "shared"}}
    assert fields["tags"]["after"] == {"text": ", ".join(f"t{i}" for i in range(10)), "more": 5}, "items past ten are counted"
    assert fields["description"]["after"] == {"text": "d" * plans.MAX_FIELD_CHARS, "cut": 1000 - plans.MAX_FIELD_CHARS}
    assert fields["links"]["after"]["text"] == '{"title":"Runbook","url":"https://runbook.example.invalid/web"}'
    assert fields["time"]["after"]["text"] == '{"from":"now-6h","to":"now"}' and "change" not in fields["refresh"]
    default = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc}, authorization=AUTH, cluster="c1")
    assert default.plan["fields"][0] == {"field": "visibility", "after": {"text": "private"}}, "a create is private unless it says shared"
    assert "more_fields" not in default.plan


async def test_a_changes_plan_names_every_field_it_adds_changes_or_removes_and_none_it_keeps(modules_on, gateway):
    saved = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, id=SAVED_ID, version=3, scope={"cluster": "c1"}, folder="ops", description="old")
    saved["spec"]["refresh"] = "30s"
    _saved(gateway, saved)
    link = {"title": "Runbook", "url": "https://runbook.example.invalid/login"}
    made = await _patch([{"op": "add", "path": "/spec/links", "value": [link]}, {"op": "replace", "path": "/spec/refresh", "value": "1m"},
                         {"op": "replace", "path": "/spec/time/from", "value": "now-7d"}, {"op": "replace", "path": "/metadata/title", "value": "Web"},
                         {"op": "remove", "path": "/metadata/description"}, {"op": "add", "path": "/metadata/tags/-", "value": "team-a"},
                         {"op": "replace", "path": "/metadata/folder", "value": "web"}, {"op": "add", "path": "/spec/ext", "value": {"x": 1}}])
    assert made.answer is None
    rows = [(f["field"], f["change"], (f.get("before") or {}).get("text"), (f.get("after") or {}).get("text")) for f in made.plan["fields"]]
    assert rows == [("title", "changed", "Web RED", "Web"), ("description", "removed", "old", None), ("folder", "changed", "ops", "web"),
                    ("tags", "changed", "web", "web, team-a"), ("time", "changed", '{"from":"now-6h","to":"now"}', '{"from":"now-7d","to":"now"}'),
                    ("refresh", "changed", "30s", "1m"), ("links", "added", None, json.dumps(link, separators=(",", ":"))),
                    ("spec.ext", "added", None, '{"x":1}')]
    gateway.seen.clear()
    panels_only = await _patch([{"op": "replace", "path": "/spec/panels/rate/title", "value": "Rate"}])
    assert panels_only.plan["fields"] == [], "a change of a panel alone names no other field"


def test_past_forty_fields_the_plan_counts_the_rest():
    doc = _doc({})
    doc["spec"]["ext"] = {}
    for i in range(45):
        doc["metadata"][f"x{i:02d}"] = i
    rows, more = plans.fields_of(doc, visibility="private")
    # the visibility, title, name, tags, time and layout, then the 45 members of metadata and spec.ext by path
    assert len(rows) == plans.MAX_FIELDS_SHOWN and more == 6 + 45 + 1 - plans.MAX_FIELDS_SHOWN
    assert [r["field"] for r in rows[:7]] == ["visibility", "title", "name", "tags", "time", "layout", "metadata.x00"]
    assert rows[-1]["field"] == "metadata.x33"


# --- a variable a change removes ---------------------------------------------------------------------------------------

JOB = {"name": "job", "kind": "custom", "current": {"value": "web"}}
LONG = 'sum(up{path="' + "a" * 600 + '"}) + up{namespace="$namespace"}'


async def test_a_change_that_removes_a_variable_makes_each_kept_query_naming_it_an_error(modules_on, gateway):
    saved = _doc({"rate": _panel("timeseries", "Requests", RATE), "errors": _panel("stat", "Errors", ERRORS),
                  "logs": _panel("logs", "Logs", LOGS, store="loki"), "long": _panel("stat", "Long", LONG),
                  "notes": {"kind": "text", "title": "Notes"}}, [NAMESPACE, JOB], id=SAVED_ID, version=3, scope={"cluster": "c1"})
    _saved(gateway, saved)
    made = await _patch([{"op": "remove", "path": "/spec/variables/0"}])
    answer = json.loads(made.answer)
    assert answer["status"] == "invalid" and {(p["panel"], p["check"]) for p in answer["problems"]} == {
        ("rate", "error"), ("logs", "error"), ("long", "error")}
    assert {p["message"] for p in answer["problems"]} == {
        "$namespace is not a variable of this dashboard any more: this change removes it from spec.variables"}
    assert {p["id"]: [q["check"] for q in p["queries"]] for p in made.plan["panels"]} == {
        "rate": ["error"], "errors": ["kept"], "logs": ["error"], "long": ["error"], "notes": []}
    assert reads(gateway, dashboard_builder.INSTANT_PATH) == [] and reads(gateway, dashboard_builder.LOGS_PATH) == [], "nothing is read"
    # a rename that one panel follows: the kept panels still naming the old name are errors
    renamed = await _patch([{"op": "replace", "path": "/spec/variables/0/name", "value": "ns"},
                            {"op": "replace", "path": "/spec/panels/rate/queries/0/expr", "value": RATE.replace("$namespace", "$ns")}])
    assert {p["panel"] for p in json.loads(renamed.answer)["problems"]} == {"logs", "long"}
    # a variable no kept panel names
    unused = await _patch([{"op": "remove", "path": "/spec/variables/1"}])
    assert unused.answer is None and [v["change"] for v in unused.plan["variables"]] == ["kept", "removed"]


def test_the_variables_a_query_names_are_read_in_every_way_the_screens_write_them():
    assert plans.variables_named('up{a="$x", b="${y:regex}", c="[[z]]"} / $__rate_interval + $x') == ["x", "y", "z"]
    assert plans.variables_named('label_replace(up, "a", "$1", "b", "(.*)")') == []


# --- the query pool as a test answers it, with a handler that may wait --------------------------------------------------

def _pool(monkeypatch, handle):
    """The gateway answering through handle (sync or async), each request kept in the list it returns."""
    seen = []

    async def kept(request):
        if request.url.path in (dashboard_builder.TEMPLATES_PATH, dashboard_builder.METRIC_NAMES_PATH):
            return httpx.Response(404)  # the card's template hints (test_dashboard_builder_templates.py) are not what these count
        seen.append(request)
        answer = handle(request)
        return await answer if asyncio.iscoroutine(answer) else answer

    client = httpx.AsyncClient(base_url=module_ai_tools.GATEWAY_URL, transport=httpx.MockTransport(kept))
    monkeypatch.setitem(http_shared._pools, (module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS), client)
    return seen, client


def _valid_or(request, prom):
    if request.url.path == dashboard_builder.VALIDATE_PATH:
        return httpx.Response(200, json={"valid": True, "problems": []})
    return prom(request)


ONE_SERIES = {"available": True, "results": [{"metric": {"pod": "web-1"}, "value": 1}]}


# --- the check's own time ----------------------------------------------------------------------------------------------

async def test_past_the_checks_time_the_reads_not_made_are_not_checked_and_keep_no_dashboard_from_its_card(modules_on, monkeypatch):
    monkeypatch.setattr(dashboard_builder, "CHECK_SECONDS", 0.5)

    async def slow(request):
        if request.url.params["query"].startswith("slow"):
            await asyncio.sleep(5)
        return httpx.Response(200, json=ONE_SERIES)

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, slow))
    panels = {"fast": _panel("stat", "Fast", "up"), **{f"s{i}": _panel("stat", f"S{i}", f"slow_{i}") for i in range(8)}}
    person, started = _person(), time.monotonic()
    try:
        made = await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"), {"dashboard": _doc(panels)},
                                            authorization=AUTH, cluster="c1")
    finally:
        await client.aclose()
    assert time.monotonic() - started < 3, "the check ends at its time, not at the slow reads' end"
    assert made.answer is None, "a query the check's time ran out before is not a problem"
    checks = {p["id"]: (p["queries"][0]["check"], p["queries"][0]["message"]) for p in made.plan["panels"]}
    assert checks.pop("fast") == ("ok", "")
    assert set(checks.values()) == {("time", "not checked: the check's 0.5 seconds ran out")}
    assert made.plan["checked"] == {"panels": 9, "queries": 9, "ok": 1, "time": 8}
    assert not getattr(person, "_dashboard_builder_tries", {}), "no panel's failure is counted"


async def test_a_schema_check_that_takes_the_checks_whole_time_makes_no_card(modules_on, monkeypatch):
    monkeypatch.setattr(dashboard_builder, "CHECK_SECONDS", 0.3)

    async def validate(request):
        await asyncio.sleep(5)
        return httpx.Response(200, json={"valid": True, "problems": []})

    seen, client = _pool(monkeypatch, validate)
    try:
        made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": DOC},
                                            authorization=AUTH, cluster="c1")
    finally:
        await client.aclose()
    assert json.loads(made.answer) == {"error": "could not check the dashboard (TimeoutError)"} and made.plan is None
    assert [r.url.path for r in seen] == [dashboard_builder.VALIDATE_PATH]


# --- the query pool's minute (429) -------------------------------------------------------------------------------------

BUSY = "not checked: your query reads for this minute are used up (429)"


def _refused(seconds):
    # k8s-service QueryLimit.Middleware's answer once the person's reads a minute are taken
    return httpx.Response(429, headers={"Retry-After": seconds},
                          json={"detail": "too many dashboard queries: 240 a minute for each person on this server; the next in 1 s"})


async def _create(person, doc, **kw):
    return await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"), {"dashboard": doc}, authorization=AUTH,
                                        cluster="c1", **kw)


async def test_a_read_the_pools_minute_refuses_is_read_once_more_after_the_wait_it_advises(modules_on, monkeypatch):
    times = []

    def prom(request):
        times.append(time.monotonic())
        return _refused("1") if len(times) == 1 else httpx.Response(200, json=ONE_SERIES)

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, prom))
    try:
        made = await _create(_person(), _doc({"up": _panel("stat", "Up", "up")}))
    finally:
        await client.aclose()
    assert made.answer is None and made.plan["panels"][0]["queries"][0]["check"] == "ok"
    assert len(times) == 2 and round(times[1] - times[0], 1) >= 1, "read again after the advised second"


async def test_a_read_the_pools_minute_keeps_refusing_is_busy_never_a_failure_and_keeps_no_card(modules_on, monkeypatch):
    paths = []

    def refuse(request):
        paths.append(request.url.path)
        return _refused("0")

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, refuse))
    person = _person()
    doc = _doc({"up": _panel("stat", "Up", "up"), "logs": _panel("logs", "Logs", '{app="web"}', store="loki")})
    try:
        for n in range(dashboard_builder.MAX_TRIES + 1):
            made = await _create(person, doc)
            assert made.answer is None, f"check {n + 1}: the pool's minute alone keeps no dashboard from its card"
            assert [(q["check"], q["message"]) for p in made.plan["panels"] for q in p["queries"]] == [("busy", BUSY)] * 2
            assert made.plan["checked"] == {"panels": 2, "queries": 2, "busy": 2}
    finally:
        await client.aclose()
    assert not person._dashboard_builder_tries, "no panel's failure is counted"
    assert sorted(paths) == sorted([dashboard_builder.INSTANT_PATH, dashboard_builder.LOGS_PATH] * 2 * (dashboard_builder.MAX_TRIES + 1)), (
        "each read is made once more, once")


async def test_a_wait_past_the_checks_time_is_not_waited(modules_on, monkeypatch):
    monkeypatch.setattr(dashboard_builder, "CHECK_SECONDS", 0.5)
    paths = []

    def refuse(request):
        paths.append(request.url.path)
        return _refused("30")

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, refuse))
    started = time.monotonic()
    try:
        made = await _create(_person(), _doc({"up": _panel("stat", "Up", "up")}))
    finally:
        await client.aclose()
    assert time.monotonic() - started < 2 and paths == [dashboard_builder.INSTANT_PATH]
    assert made.answer is None and made.plan["panels"][0]["queries"][0]["check"] == "busy"


# --- the dashboard's whole time ----------------------------------------------------------------------------------------

NOW = 1_800_000_000
WEEKLY = 'kube_job_status_failed{job_name=~"weekly-.*"} > 0'


def _past_series(days_before_end):
    """Instant reads answer nothing; a range read answers one series when its range reaches days_before_end."""
    def prom(request):
        path, params = request.url.path, request.url.params
        if path == dashboard_builder.RANGE_PATH:
            reach = int(params["end"]) - int(params["start"]) >= days_before_end * 86400
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "values": [[1, "1"]]}] if reach else []})
        if path == dashboard_builder.LOGS_PATH:
            return httpx.Response(200, json={"lines": [], "truncated": False, "bytes": 0})
        return httpx.Response(200, json={"available": True, "results": []})
    return lambda r: _valid_or(r, prom)


def _for(doc, since):
    doc["spec"]["time"] = {"from": since, "to": "now"}
    return doc


async def test_a_query_with_series_in_a_weeks_dashboard_but_not_in_its_last_day_is_read_over_the_week(modules_on, monkeypatch):
    seen, client = _pool(monkeypatch, _past_series(3))
    try:
        made = await _create(_person(), _for(_doc({"failed": _panel("stat", "Failed weekly jobs", WEEKLY)}), "now-7d"), now=NOW)
    finally:
        await client.aclose()
    (query,) = made.plan["panels"][0]["queries"]
    assert made.answer is None and (query["check"], query["message"]) == ("ok", "no value now: its series are in the dashboard's time")
    (ranged,) = [r for r in seen if r.url.path == dashboard_builder.RANGE_PATH]
    start, end, step = (int(ranged.url.params[k]) for k in ("start", "end", "step"))
    assert (start, end) == (NOW - 7 * 86400, NOW) and (end - start) / step <= dashboard_builder.RANGE_POINTS
    assert "shortened" not in made.plan


async def test_past_the_longest_range_the_plan_and_the_problem_say_how_much_was_read(modules_on, monkeypatch):
    seen, client = _pool(monkeypatch, _past_series(45))
    doc = _for(_doc({"failed": _panel("stat", "Failed", WEEKLY), "logs": _panel("logs", "Logs", '{app="web"}', store="loki")}), "now-90d")
    try:
        made = await _create(_person(), doc, now=NOW)
    finally:
        await client.aclose()
    answer = json.loads(made.answer)
    assert {p["panel"]: p["message"] for p in answer["problems"]} == {
        "failed": "no series now or in the last 30d of the dashboard's 90d", "logs": "no log line in the last 1d of the dashboard's 90d"}
    assert made.plan["shortened"] == [{"store": "loki", "read_seconds": 86400, "time_seconds": 90 * 86400},
                                      {"store": "prometheus", "read_seconds": 30 * 86400, "time_seconds": 90 * 86400}]
    ranged, bare = [r for r in seen if r.url.path == dashboard_builder.RANGE_PATH]  # the comparison read once more, over the same range
    assert (int(ranged.url.params["start"]), int(ranged.url.params["step"])) == (NOW - 30 * 86400, 30 * 86400 // dashboard_builder.RANGE_POINTS)
    assert bare.url.params["query"] == WEEKLY[:-4] and bare.url.params["start"] == ranged.url.params["start"]
    (logs,) = [r for r in seen if r.url.path == dashboard_builder.LOGS_PATH]
    assert logs.url.params["start"] == "2027-01-14T08:00:00Z" and logs.url.params["end"] == "2027-01-15T08:00:00Z"


def _with_log_range(minutes, asked=None):
    """A person whose cluster's features (k8s-service /features, as the chat reads them) give the log search's longest
    range in minutes, or none; each read of them goes into asked."""
    async def get_features():
        if asked is not None:
            asked.append("features")
        log_search = {"enabled": True, "clusters": ["c1"], **({} if minutes is None else {"maxRangeMinutes": minutes})}
        return {"logSearch": log_search}
    person = _person()
    person.k8s_service = SimpleNamespace(get_features=get_features)
    return person


@pytest.mark.parametrize("minutes, read", [(3 * 1440, 3 * 86400), (60, 3600), (None, 86400), (0, 86400)])
async def test_a_log_query_is_read_over_the_log_searchs_own_longest_range_else_a_day(modules_on, monkeypatch, minutes, read):
    monkeypatch.setattr(features, "_cache", {})
    seen, client = _pool(monkeypatch, _past_series(45))
    doc = _for(_doc({"logs": _panel("logs", "Logs", '{app="web"}', store="loki")}), "now-90d")
    try:
        made = await _create(_with_log_range(minutes), doc, now=NOW)
    finally:
        await client.aclose()
    (logs,) = [r for r in seen if r.url.path == dashboard_builder.LOGS_PATH]
    assert (logs.url.params["start"], logs.url.params["end"]) == (dashboard_builder._rfc3339(NOW - read), dashboard_builder._rfc3339(NOW))
    assert made.plan["shortened"] == [{"store": "loki", "read_seconds": read, "time_seconds": 90 * 86400}]
    assert {p["panel"]: p["message"] for p in json.loads(made.answer)["problems"]} == {
        "logs": f"no log line in the last {dashboard_builder.span_words(read)} of the dashboard's 90d"}


async def test_the_log_searchs_range_is_read_only_for_a_log_query_and_a_longer_one_shortens_nothing(modules_on, monkeypatch):
    monkeypatch.setattr(features, "_cache", {})
    asked = []
    seen, client = _pool(monkeypatch, _past_series(1))
    try:
        await _create(_with_log_range(3 * 1440, asked), _for(_doc({"failed": _panel("stat", "Failed", WEEKLY)}), "now-7d"), now=NOW)
        assert asked == [], "no log query, no read of the features"
        made = await _create(_with_log_range(3 * 1440, asked), _for(_doc({"logs": _panel("logs", "Logs", '{app="web"}', store="loki")}), "now-2d"), now=NOW)
    finally:
        await client.aclose()
    assert asked == ["features"]
    (logs,) = [r for r in seen if r.url.path == dashboard_builder.LOGS_PATH]
    assert logs.url.params["start"] == dashboard_builder._rfc3339(NOW - 2 * 86400) and "shortened" not in made.plan


async def test_a_query_answering_now_is_not_read_over_a_range_and_shortens_nothing(modules_on, gateway):
    made = await _create(_person(), _for(_doc({"up": _panel("stat", "Up", "up")}), "now-90d"), now=NOW)
    assert made.answer is None and "shortened" not in made.plan and reads(gateway, dashboard_builder.RANGE_PATH) == []


def test_a_length_of_time_is_written_as_a_dashboards_time_writes_it():
    assert [dashboard_builder.span_words(s) for s in (86400, 30 * 86400, 21600, 900, 90, 59)] == ["1d", "30d", "6h", "15m", "90s", "59s"]


# --- the checks of one panel in one answer -----------------------------------------------------------------------------

def _two(errors_expr):
    return _doc({"rate": _panel("timeseries", "Requests", ERRORS), "errors": _panel("stat", "Errors", errors_expr)})


async def test_a_panel_is_checked_three_times_at_most_in_an_answer_and_a_fourth_check_is_refused_unread(modules_on, gateway):
    tries = [TYPO, TYPO, "sum(rate(http_requestx_total[5m]))"]
    for expr in tries:
        gateway.prom[expr] = (200, {"available": True, "results": []})
    person = _person()
    for n, expr in enumerate(tries, 1):
        made = await _create(person, _two(expr))
        assert {p["panel"]: p["tries"] for p in json.loads(made.answer)["problems"]} == {"errors": n}
    assert [r.url.params["query"] for r in reads(gateway, dashboard_builder.INSTANT_PATH)].count(ERRORS) == 1, (
        "a query that answered is not read again in the answer")
    gateway.seen.clear()
    fourth = await _create(person, _two('sum(rate(http_requests_total{job="web"}[5m]))'))
    answer = json.loads(fourth.answer)
    assert answer["status"] == "invalid" and answer["problems"] == [
        {"panel": "errors", "problem": dashboard_builder.LIMIT.format(n=dashboard_builder.MAX_CHECKS), "tries": 3}]
    assert "the most for one panel" in answer["problems"][0]["problem"] and "Leave it out" in answer["problems"][0]["problem"]
    assert {p["id"]: [q["check"] for q in p["queries"]] for p in fourth.plan["panels"]} == {"rate": ["ok"], "errors": ["unchecked"]}
    assert reads(gateway, dashboard_builder.INSTANT_PATH) == [], "the fourth check of the panel reads nothing"
    fifth = await _create(person, _doc({"rate": _panel("timeseries", "Requests", ERRORS)}))
    assert fifth.answer is None and reads(gateway, dashboard_builder.INSTANT_PATH) == [], "left out, the dashboard gets its card"
    other = await _create(_person(), _two('sum(rate(http_requests_total{job="web"}[5m]))'))
    assert other.answer is None, "another answer checks the panel again"


async def test_a_read_not_made_is_no_check_of_its_panel(modules_on, gateway, monkeypatch):
    monkeypatch.setattr(dashboard_builder, "BUSY_WAIT_SECONDS", 0)
    gateway.prom["up"] = (429, {"detail": "too many dashboard queries: 240 a minute for each person on this server; the next in 1 s"})
    person, doc = _person(), _doc({"up": _panel("stat", "Up", "up")})
    for _ in range(dashboard_builder.MAX_CHECKS + 1):
        assert (await _create(person, doc)).plan["panels"][0]["queries"][0]["check"] == "busy"
    del gateway.prom["up"]
    made = await _create(person, doc)
    assert made.answer is None and made.plan["panels"][0]["queries"][0]["check"] == "ok"
    assert person._dashboard_builder_checks == {"up": 1}


# --- a newer card replaces only the waiting card of the same target ----------------------------------------------------

def _named(doc, name=None, title=None, folder=None):
    metadata = {k: v for k, v in doc["metadata"].items() if k not in ("name", "title", "folder")}
    metadata.update({k: v for k, v in (("name", name), ("title", title), ("folder", folder)) if v is not None})
    return {**copy.deepcopy(doc), "metadata": metadata}


def _created(gateway):
    saved = {**copy.deepcopy(DOC), "metadata": {**DOC["metadata"], "id": SAVED_ID, "version": 1, "scope": {"cluster": "c1"}}}
    gateway.answers[("POST", "/api/v1/dashboards/")] = (201, {"dashboard": saved, "visibility": "private"})


@pytest.mark.parametrize("provider", PATHS)
async def test_two_different_creates_in_one_chat_both_stay_approvable(monkeypatch, modules_on, gateway, db, provider):
    web = card_id(await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": DOC}))
    second = await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": _named(DOC, "api-red", "API RED")})
    other = card_id(second)
    assert superseded_on(second) == [], "another dashboard replaces no card"
    assert [(await db.get_tool_approval(a)).status for a in (web, other)] == ["pending", "pending"]
    approver, _rows = _approving(monkeypatch, WRITER)
    _created(gateway)
    for approval in (web, other):
        assert (await approver.approve_tool_approval(approval, request=SimpleNamespace(), authorization=AUTH))["status"] == "executed"
    assert [(r.method, r.url.path) for r in writes(gateway)] == [("POST", "/api/v1/dashboards/")] * 2


@pytest.mark.parametrize("provider", PATHS)
async def test_the_same_create_twice_ends_the_first_card_which_can_no_longer_be_approved(monkeypatch, modules_on, gateway, db, provider):
    first = card_id(await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": DOC}))
    newer_turn = await turn_of(monkeypatch, provider, "dashboards_create", {"dashboard": _named(DOC, "web-red", "Web RED, with p99")})
    newer = card_id(newer_turn)
    assert superseded_on(newer_turn) == [[first]], "the same name in the same folder is the same dashboard"
    older = await db.get_tool_approval(first)
    assert (older.status, older.result) == ("expired", SUPERSEDED_RESULT) and (await db.get_tool_approval(newer)).status == "pending"
    approver, rows = _approving(monkeypatch, WRITER)
    with pytest.raises(HTTPException) as refused:
        await approver.approve_tool_approval(first, request=SimpleNamespace(), authorization=AUTH)
    assert refused.value.status_code == 409 and [(r["action"], r.get("result")) for r in rows] == [("ai.tool.approve", "failure")]
    assert writes(gateway) == []


async def test_a_create_without_a_name_is_the_same_create_by_its_title_in_its_folder(monkeypatch, modules_on, gateway, db):
    first = card_id(await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": _named(DOC, title="Web RED", folder="web")}))
    elsewhere = await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": _named(DOC, title="Web RED", folder="ops")})
    assert superseded_on(elsewhere) == [], "the same title in another folder is another dashboard"
    again = await turn_of(monkeypatch, "anthropic", "dashboards_create", {"dashboard": _named(DOC, title=" web red ", folder="Web")})
    assert superseded_on(again) == [[first]]
    assert (await db.get_tool_approval(card_id(elsewhere))).status == "pending"


def test_a_cards_target_is_a_creates_name_else_title_in_its_folder_or_the_dashboard_a_change_names():
    target = dashboard_builder.card_target
    assert target("dashboards_patch", {"id": SAVED_ID.upper()}) == target("dashboards_patch", {"id": SAVED_ID})
    assert target("dashboards_patch", {"id": SAVED_ID}) != target("dashboards_patch", {"id": "00000000-0000-4000-8000-0000000000bb"})
    assert target("dashboards_patch", {}) is None and target("dashboards_patch", None) is None
    assert target("dashboards_create", {"dashboard": _named(DOC, "web-red", "A")}) == target("dashboards_create", {"dashboard": _named(DOC, "web-red", "B")})
    assert target("dashboards_create", {"dashboard": _named(DOC, "web-red", folder="x")}) != target("dashboards_create", {"dashboard": _named(DOC, "web-red")})
    assert target("dashboards_create", {"dashboard": _named(DOC, title="Web")}) != target("dashboards_create", {"dashboard": _named(DOC, name="web")})
    assert target("dashboards_create", {"dashboard": {"metadata": {}}}) is None and target("dashboards_create", {}) is None


# --- a panel that lists problems with a comparison ---------------------------------------------------------------------

PROBLEMS = 'sum by (namespace,pod)(increase(kube_pod_container_status_restarts_total[5m])) > 0'
BARE = PROBLEMS[:-4]


def _quiet(bare_has_series):
    """The query with its comparison answers nothing; the same without it answers a series when bare_has_series."""
    paths = []

    def prom(request):
        path, params = request.url.path, request.url.params
        paths.append((path, params.get("query")))
        if path == dashboard_builder.RANGE_PATH and params["query"] == BARE and bare_has_series:
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "values": [[1, "0"]]}]})
        return httpx.Response(200, json={"available": True, "results": []})

    return paths, prom


async def _problems_card(monkeypatch, bare_has_series, expr=PROBLEMS):
    paths, prom = _quiet(bare_has_series)
    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, prom))
    try:
        made = await _create(_person(), _doc({"p": _panel("table", "Restarting pods", expr)}), now=NOW)
    finally:
        await client.aclose()
    return made, paths


async def test_a_comparison_that_nothing_passes_now_passes_when_its_series_are_there_without_it(modules_on, monkeypatch):
    made, paths = await _problems_card(monkeypatch, True)
    (query,) = made.plan["panels"][0]["queries"]
    assert made.answer is None and (query["check"], query["series"]) == ("ok", 0)
    assert query["message"].startswith("nothing passes its comparison now or in")
    assert made.plan["problems"] == 0


async def test_a_comparison_that_is_not_the_outermost_stays_empty(modules_on, monkeypatch):
    expr = "(kube_pod_status_ready > 0) * on() group_left() up"
    made, paths = await _problems_card(monkeypatch, True, expr)
    assert json.loads(made.answer)["problems"][0]["check"] == "empty"
    assert [q for p, q in paths if p == dashboard_builder.RANGE_PATH] == [expr]


async def test_a_query_empty_without_its_comparison_too_stays_empty(modules_on, monkeypatch):
    made, paths = await _problems_card(monkeypatch, False)
    assert json.loads(made.answer)["problems"][0]["check"] == "empty"


async def test_the_comparison_is_read_without_once_a_query(modules_on, monkeypatch):
    made, paths = await _problems_card(monkeypatch, False)
    ranged = [q for p, q in paths if p == dashboard_builder.RANGE_PATH]
    assert ranged == [PROBLEMS, BARE], "one more range read, over the same range"


@pytest.mark.parametrize("expr,bare", [
    ("up > 0", "up"), ("up == 1", "up"), ("up != 0.5", "up"), ("up <= -2", "up"), ("up >= 1e3", "up"),
    ('sum(up{job=~"a>b"}) > 0', 'sum(up{job=~"a>b"})'),
    ("(a or b) > 0", "(a or b)"), ("sum(a) > 0 or b", None),
    ("a or b > 0", None), ("a OR b > 0", None), ("a unless b > 0", None), ("a And b > 0", None),
    ("up > bool 0", None), ("up > 0 and on() vector(1)", None), ("(up > 0)", None), ("up > on() other", None),
    ("up", None), ("> 0", None), (None, None),
    # the comparison that ends the last argument of an outer ranking call
    ("topk(5, sum by (pod) (rate(x[5m])) > 0)", "topk(5,sum by (pod) (rate(x[5m])))"),
    ("bottomk(3, up == 0)", "bottomk(3,up)"), ("sort_desc(sum by (pod) (a) > 1)", "sort_desc(sum by (pod) (a))"),
    ("sort(a > 0)", "sort(a)"), ('topk(5, sum(a{l=","}) > 0)', 'topk(5,sum(a{l=","}))'),
    ("topk(5, a)", None), ("topk(5, a > 0) + 1", None), ("topk(5, a > 0) > 1", "topk(5, a > 0)"),
    ("topk(5, a or b > 0)", None), ("topk(a > 0)", None),
    # dash 03's shape: commas inside the `by` list are not the argument comma
    ("topk(20, sum by (namespace, pod) (increase(x[1h])) > 0)", "topk(20,sum by (namespace, pod) (increase(x[1h])))"),
    # something after the call's closing parenthesis, a `)` inside a quoted matcher, an escaped backslash before the closing quote
    ("topk(5, a > 0) or vector(0)", None), ("topk(5, a > 0) + sort(b > 1)", None),
    ('topk(5, a{l=")"} > 0)', 'topk(5,a{l=")"})'), ('topk(5, a{l="x\\\\"} > 0)', 'topk(5,a{l="x\\\\"})'),
])
def test_only_a_number_comparison_that_ends_the_outermost_expression_is_taken_off(expr, bare):
    assert dashboard_builder._without_comparison(expr) == bare


async def test_the_read_without_the_comparison_running_out_of_the_checks_time_leaves_the_query_empty(modules_on, monkeypatch):
    monkeypatch.setattr(dashboard_builder, "CHECK_SECONDS", 0.5)

    async def prom(request):
        if request.url.path == dashboard_builder.RANGE_PATH and request.url.params["query"] == BARE:
            await asyncio.sleep(2)
        return httpx.Response(200, json={"available": True, "results": []})

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, prom) if r.url.path == dashboard_builder.VALIDATE_PATH else prom(r))
    try:
        made = await _create(_person(), _doc({"p": _panel("table", "Restarting pods", PROBLEMS)}), now=NOW)
    finally:
        await client.aclose()
    problem = json.loads(made.answer)["problems"][0]
    assert problem["check"] == "empty", "the answer was in; the read that ran out of time is no card"


async def test_a_429_on_the_read_without_the_comparison_is_busy_not_empty(modules_on, monkeypatch):
    def prom(request):
        if request.url.path == dashboard_builder.RANGE_PATH and request.url.params["query"] == BARE:
            return _refused("30")
        return httpx.Response(200, json={"available": True, "results": []})

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, prom))
    monkeypatch.setattr(dashboard_builder, "CHECK_SECONDS", 0.5)
    try:
        made = await _create(_person(), _doc({"p": _panel("table", "Restarting pods", PROBLEMS)}), now=NOW)
    finally:
        await client.aclose()
    assert made.answer is None and made.plan["panels"][0]["queries"][0]["check"] == "busy"


# --- `or vector(0)` over a left side that has no series ----------------------------------------------------------------

CRASH = 'sum(kube_pod_container_status_waiting{reason="CrashLoopBackOff"})'


def _vector_prom(series_of):
    """The whole query answers a 0 (the `or vector(0)`); a range read answers series_of[query] (a list of label sets)."""
    def prom(request):
        path, params = request.url.path, request.url.params
        if path == dashboard_builder.INSTANT_PATH:
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "value": [1, "0"]}]})
        found = series_of.get(params.get("query"), [])
        return httpx.Response(200, json={"available": True, "results": [{"metric": m, "values": [[1, "2"]]} for m in found]})

    return prom


async def _vector_card(monkeypatch, expr, series_of=None):
    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, _vector_prom(series_of or {})))
    try:
        return await _create(_person(), _doc({"p": _panel("stat", "Crash looping", expr)}), now=NOW)
    finally:
        await client.aclose()


def _check_of(made):
    return made.plan["panels"][0]["queries"][0] if made.answer is None else json.loads(made.answer)["problems"][0]


WAITING = "kube_pod_container_status_waiting"


@pytest.mark.parametrize("fallback", [" or vector(0)", " or on() vector(0)", " OR vector( 1.5 )"])
async def test_a_metric_that_has_series_but_not_the_label_behind_or_vector_is_empty(modules_on, monkeypatch, fallback):
    made = await _vector_card(monkeypatch, CRASH + fallback, {f"count({WAITING})": [{}]})
    problem = _check_of(made)
    assert problem["check"] == "empty" and "none with the label reason" in problem["message"]


async def test_a_metric_whose_label_is_on_series_past_the_pools_cut_is_ok(modules_on, monkeypatch):
    """The metric has 250 series, the first 200 without the label: counted, not listed, so the label is found."""
    made = await _vector_card(monkeypatch, CRASH + " or vector(0)",
                              {f"count({WAITING})": [{}], f'count({WAITING}{{reason!=""}})': [{}]})
    assert made.answer is None and _check_of(made)["check"] == "ok"


async def test_a_left_side_with_series_behind_or_vector_is_ok(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, CRASH + " or vector(0)", {CRASH: [{}]})
    assert made.answer is None and _check_of(made)["check"] == "ok"


@pytest.mark.parametrize("expr", [
    'count(kube_node_status_condition{condition="Ready",status=~"false|unknown"} == 1) or vector(0)',
    'sum(kube_pod_container_status_waiting_reason{reason="CrashLoopBackOff"}) or vector(0)',
    'sum(rate(http_requests_total{code=~"5.."}[5m])) or vector(0)',
])
async def test_a_left_side_a_healthy_cluster_has_no_series_of_stays_ok(modules_on, monkeypatch, expr):
    made = await _vector_card(monkeypatch, expr)
    problem = _check_of(made)
    assert made.answer is None and problem["check"] == "ok" and "until its series appear" in problem["message"]


async def test_a_left_side_whose_series_are_there_without_its_comparison_at_any_depth_is_ok(modules_on, monkeypatch):
    expr = 'count(kube_node_status_condition{condition="Ready"} == 1) or vector(0)'
    made = await _vector_card(monkeypatch, expr, {'count(kube_node_status_condition{condition="Ready"})': [{}]})
    assert made.answer is None and _check_of(made)["check"] == "ok" and "until its series" not in _check_of(made)["message"]


async def test_a_left_side_read_the_pool_refused_stays_ok(modules_on, monkeypatch):
    def prom(request):
        if request.url.path == dashboard_builder.INSTANT_PATH:
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "value": [1, "0"]}]})
        return httpx.Response(429, json={})

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, prom))
    try:
        made = await _create(_person(), _doc({"p": _panel("stat", "Crash looping", CRASH + " or vector(0)")}), now=NOW)
    finally:
        await client.aclose()
    assert _check_of(made)["check"] == "ok"


def test_comparisons_are_taken_off_at_any_depth_but_not_out_of_a_string():
    assert dashboard_builder._without_comparisons('count(a{l=">1"} == 1) > 0') == 'count(a{l=">1"})'
    assert dashboard_builder._without_comparisons("count(a == 1)") == "count(a)"
    assert dashboard_builder._without_comparisons('a{l=">1"}') == 'a{l=">1"}'


@pytest.mark.parametrize("expr", ["sum(" + CRASH + " or vector(0))", "(" + CRASH + " or vector(0))",
                                  CRASH + " or vector(0) + 1", CRASH + " or up", CRASH])
def test_an_or_vector_that_is_not_the_outermost_end_has_no_left_side(expr):
    assert dashboard_builder._before_vector_fallback(expr) is None


async def test_an_or_vector_inside_an_aggregation_is_read_as_before(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, "sum(" + CRASH + " or vector(0))")
    assert made.answer is None and made.plan["panels"][0]["queries"][0]["check"] == "ok"


def test_the_left_side_of_the_outermost_or_vector():
    assert dashboard_builder._before_vector_fallback(CRASH + " or vector(0)") == CRASH
    assert dashboard_builder._before_vector_fallback("a > 0 or on() vector(0)") == "a > 0"
    assert dashboard_builder._before_vector_fallback(None) is None


# --- a counter drawn raw -----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("expr", [
    "topk(10, sum by (namespace, pod) (kube_pod_container_status_restarts_total))",
    "http_requests_total", "sum(http_requests_total) by (job)", "sum(rate(a_total[5m])) / sum(b_total)",
    "increase(a_total[5m]) + b_total", "sum(a_total{job=\"x\"})",
    'sum(x{group="a"}) / (y_total)', 'sum(x{count="a"}) / (y_total)',
])
def test_a_total_metric_read_outside_a_rate_is_a_raw_counter(expr):
    assert plans.raw_counter(expr).endswith("_total")


@pytest.mark.parametrize("expr", [
    "sum(rate(a_total[5m]))", "increase(a_total[1h])", "sum by (pod) (increase(a_total[1h])) > 0", "irate(a_total[2m])",
    "delta(a_total[1h])", "changes(a_total[1h])", "resets(a_total[1h])", "sum_over_time(a_total[1h])",
    "max_over_time(rate(a_total[5m])[1h:1m])", "increase(sum(a_total)[1h:])", "sum(rate(a_total[5m])) by (x_total)",
    'up{kind="a_total"}', 'sum(up{a_total="x"})', 'up{__name__=~"a_total"}', 'label_replace(up, "a_total", "$1", "x", "(.*)")',
    "job:requests_total:rate5m", "sum(requests_total_rate)", "sum by (a_total) (rate(x_bucket[5m]))",
    "sum without (a_total) (up)", "up", "",
    "count(a_total)", "count by (job) (a_total)", 'count_values("v", a_total)', "group(a_total)", "absent(a_total)",
    "timestamp(a_total)", "COUNT(a_total)", "sum BY (b_total) (rate(a_total[5m]))", "rate(a_total[5m]) # a_total", "sum(up{a_total!~\"x\"})",
])
def test_a_total_that_is_not_read_raw_is_not_a_raw_counter(expr):
    assert plans.raw_counter(expr) == ""


async def test_a_raw_counter_panel_is_an_error_naming_the_metric(modules_on, monkeypatch):
    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, lambda q: httpx.Response(200, json={"available": True, "results": [{"metric": {}, "value": [1, "1"]}]})))
    try:
        made = await _create(_person(), _doc({"p": _panel("table", "Restarts", "topk(10, kube_pod_container_status_restarts_total)")}), now=NOW)
    finally:
        await client.aclose()
    (problem,) = json.loads(made.answer)["problems"]
    assert problem["check"] == "error" and "kube_pod_container_status_restarts_total" in problem["message"] and "rate() or increase()" in problem["message"]


async def test_an_edit_keeps_a_raw_counter_query_it_was_not_asked_to_change(modules_on, monkeypatch):
    raw = "topk(10, kube_pod_container_status_restarts_total)"
    before = _doc({"p": _panel("table", "Restarts", raw)}, id=SAVED_ID, version=3)
    renamed = _doc({"p": _panel("table", "Pods that restart", raw)}, id=SAVED_ID, version=3)
    rows = plans.panels(renamed, plans.values_of(renamed), 3600, counters=True, before=before)
    assert [q.check for q in rows[0].queries] == ["pending"]
    changed = _doc({"p": _panel("table", "Restarts", raw + " > 1")}, id=SAVED_ID, version=3)
    assert [q.check for q in plans.panels(changed, plans.values_of(changed), 3600, counters=True, before=before)[0].queries] == ["error"]
    assert [q.check for q in plans.panels(renamed, plans.values_of(renamed), 3600, counters=True)[0].queries] == ["error"]
    assert [q.check for q in plans.panels(renamed, plans.values_of(renamed), 3600)[0].queries] == ["pending"]


async def test_an_edit_that_only_renames_a_raw_counter_panel_is_not_stopped_at_the_card(modules_on, gateway):
    raw = "topk(10, kube_pod_container_status_restarts_total)"
    gateway.prom[raw] = (200, {"available": True, "results": [{"metric": {}, "value": [1, "1"]}]})
    _saved(gateway, _doc({"p": _panel("table", "Restarts", raw)}, id=SAVED_ID, version=3))
    made = await _patch([{"op": "replace", "path": "/spec/panels/p/title", "value": "Pods that restart"}])
    assert made.answer is None and made.plan["panels"][0]["queries"][0]["check"] != "error"


X, Y = 'sum(x{a="1"})', 'sum(y{c="1"})'
HAS_Y_WITHOUT_C = {"count(y)": [{}], "count(x)": []}


async def test_an_or_chain_with_one_branch_that_has_no_series_yet_stays_ok_and_names_the_dead_one(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, f"{X} or {Y} or vector(0)", HAS_Y_WITHOUT_C)
    problem = _check_of(made)
    assert made.answer is None and problem["check"] == "ok" and "y has series but none with the label c" in problem["message"]


async def test_an_or_chain_whose_branches_are_all_dead_is_empty(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, f"{X} or {Y} or vector(0)", {"count(y)": [{}], "count(x)": [{}]})
    problem = _check_of(made)
    assert problem["check"] == "empty" and "x has series but none with the label a" in problem["message"] \
        and "y has series but none with the label c" in problem["message"]


async def test_a_dead_right_side_of_unless_does_not_empty_the_query(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, f"{X} unless {Y} or vector(0)", HAS_Y_WITHOUT_C)
    assert made.answer is None and _check_of(made)["check"] == "ok"


def test_the_or_branches_of_a_left_side():
    assert dashboard_builder._or_branches("a or b") == ["a", "b"]
    assert dashboard_builder._or_branches("a unless b or c") == ["a", "c"]
    assert dashboard_builder._or_branches('sum(a or b) or c{l=" or "}') == ["sum(a or b)", 'c{l=" or "}']
    assert dashboard_builder._or_branches("a") == ["a"]


async def test_an_or_vector_query_whose_first_branch_has_series_costs_one_range_read(modules_on, monkeypatch):
    ranged = []

    def prom(request):
        if request.url.path == dashboard_builder.INSTANT_PATH:
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "value": [1, "0"]}]})
        ranged.append(request.url.params.get("query"))
        return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "values": [[1, "2"]]}]})

    seen, client = _pool(monkeypatch, lambda r: _valid_or(r, prom))
    try:
        made = await _create(_person(), _doc({"p": _panel("stat", "Two", f"{X} or {Y} or vector(0)")}), now=NOW)
    finally:
        await client.aclose()
    assert _check_of(made)["check"] == "ok" and ranged == [X]


async def test_more_or_branches_than_the_cap_are_not_judged(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, " or ".join(f'sum(m{i}{{l="1"}})' for i in range(5)) + " or vector(0)",
                              {f"count(m{i})": [{}] for i in range(5)})
    assert made.answer is None and _check_of(made)["check"] == "ok"


async def test_an_or_inside_a_branch_is_not_judged_by_its_labels(modules_on, monkeypatch):
    made = await _vector_card(monkeypatch, 'sum(x{a="1"} or y{c="1"}) or vector(0)', {"count(y)": [{}], "count(x)": []})
    assert made.answer is None and _check_of(made)["check"] == "ok"
