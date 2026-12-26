"""The check before a card completes the dashboard with code (dashboard_fill, dashboard_grounds) and says what it did and
what it left out: the step and its window, a threshold nothing grounds, the signals not looked at."""

import json

from app.services.ai import dashboard_builder, module_ai_tools
from tests.module_tools_on import forget, modules_on  # noqa: F401
from tests.test_dashboard_builder import (AUTH, DOC, SAVED_ID, _doc, _panel, _person, call, cards_of, chat,  # noqa: F401
                                          gateway, reads, say)
from tests.test_module_ai_tools import ADMIN, _token, db  # noqa: F401

NOW = 1_800_000_000
CPU = "sum(rate(container_cpu_usage_seconds_total[$__rate_interval]))"
SOME = {"available": True, "results": [{"metric": {"pod": "web-1"}, "value": 4.5}]}
NONE = {"available": True, "results": []}
NO_LOGS = _token({"c1": ["resource.dashboard.read", "resource.dashboard.write", "ai.tool.*"]})


async def _made(doc, person=None, **more):
    return await dashboard_builder.card(person or _person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc, **more},
                                        authorization=AUTH, cluster="c1", now=NOW)


def _stepped(expr=CPU, unit="reqps"):
    return _doc({"cpu": _panel("stat", "CPU", expr, unit=unit)})


def _queries(made, panel="cpu"):
    return next(p for p in made.plan["panels"] if p["id"] == panel)["queries"]


def _with_thresholds(*values):
    panel = _panel("stat", "Depth", "sum(queue_depth)", unit="short")
    panel["fieldDefaults"]["thresholds"] = {"mode": "absolute", "steps": [{"color": "state-ok"}]
                                           + [{"value": v, "color": "state-warn"} for v in values]}
    return _doc({"depth": panel})


def _steps(made):
    return made.args["dashboard"]["spec"]["panels"]["depth"]["fieldDefaults"].get("thresholds", {}).get("steps", [])


async def test_a_rate_without_a_step_gets_one_and_is_read_in_the_screens_window(modules_on, gateway):
    made = await _made(_stepped())
    assert made.answer is None
    assert made.args["dashboard"]["spec"]["panels"]["cpu"]["queries"][0]["minStep"] == "1m"
    assert [r.url.params["query"] for r in reads(gateway, dashboard_builder.INSTANT_PATH)] == [CPU.replace("$__rate_interval", "4m0s")]
    assert [(n["code"], n["why"], n["after"]) for n in made.plan["filled"] if n["code"] == "min_step"] == [("min_step", "rate_window", "1m")]
    assert _queries(made)[0]["now"] == [{"labels": {"pod": "web-1"}, "value": 4.5}]


async def test_a_series_that_answers_only_every_five_minutes_gets_that_step(modules_on, gateway):
    gateway.prom[CPU.replace("$__rate_interval", "4m0s")] = (200, NONE)
    gateway.prom[CPU.replace("$__rate_interval", "20m0s")] = (200, SOME)
    made = await _made(_stepped())
    assert made.args["dashboard"]["spec"]["panels"]["cpu"]["queries"][0]["minStep"] == "5m"
    assert _queries(made)[0]["check"] == "ok" and _queries(made)[0]["series"] == 1
    assert [n["why"] for n in made.plan["filled"] if n["code"] == "min_step"] == ["slow_series"]
    assert len(reads(gateway, dashboard_builder.INSTANT_PATH)) == 2


async def test_a_series_empty_in_both_windows_stays_empty_at_the_one_minute_step(modules_on, gateway):
    gateway.prom[CPU.replace("$__rate_interval", "4m0s")] = (200, NONE)
    gateway.prom[CPU.replace("$__rate_interval", "20m0s")] = (200, NONE)
    made = await _made(_stepped())
    assert [(n["why"], n["after"]) for n in made.plan["filled"] if n["code"] == "min_step"] == [("rate_window", "1m")]
    assert _queries(made)[0]["check"] == "empty"
    assert len(reads(gateway, dashboard_builder.INSTANT_PATH)) == 2


async def test_a_threshold_nobody_gave_is_left_out_and_the_alert_rules_are_read_once(modules_on, gateway):
    made = await _made(_with_thresholds(80, 90))
    assert [s.get("value") for s in _steps(made)] in ([None], [])
    assert [n["code"] for n in made.plan["filled"]].count("threshold_removed") == 1
    assert len(reads(gateway, dashboard_builder.RULES_PATH)) == 1


async def test_a_threshold_an_alert_rule_has_or_the_person_said_stays(modules_on, gateway):
    gateway.answers[("GET", dashboard_builder.RULES_PATH)] = (200, {"available": True, "rules": [{"query": "sum(queue_depth) > 80"}]})
    ruled = await _made(_with_thresholds(80))
    assert ruled.args is None or [s.get("value") for s in _steps(ruled)] == [None, 80]
    assert [s.get("value") for s in ruled.plan["panels"][0].get("thresholds", [])] in ([], [None, 80])
    assert not [n for n in ruled.plan.get("filled", []) if n["code"] == "threshold_removed"]

    gateway.seen.clear()

    async def said():
        return ["warn me when the depth passes 70"]

    person = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": _with_thresholds(70)},
                                          authorization=AUTH, cluster="c1", now=NOW, said=said)
    assert not [n for n in person.plan.get("filled", []) if n["code"] == "threshold_removed"]
    assert not reads(gateway, dashboard_builder.RULES_PATH)


async def test_a_change_completes_only_the_panels_it_adds(modules_on, gateway):
    saved = _doc({"old": _panel("stat", "Old", CPU, unit="made-up-unit")})
    saved["metadata"]["version"] = 3
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"dashboard": saved, "visibility": "shared"})
    ops = [{"op": "add", "path": "/spec/panels/new", "value": _panel("stat", "New", CPU, unit="reqps")},
           {"op": "add", "path": "/spec/layout/items/-", "value": {"panel": "new", "x": 0, "y": 8, "w": 24, "h": 8}}]
    made = await dashboard_builder.card(_person(ADMIN), module_ai_tools.get("dashboards_patch"), {"id": SAVED_ID, "version": 3, "operations": ops},
                                        authorization=AUTH, cluster="c1", now=NOW)
    assert made.args["operations"][:2] == ops
    assert made.args["operations"][2:] and all(o["path"].startswith("/spec/panels/new") for o in made.args["operations"][2:])


async def test_a_dashboard_asked_as_a_whole_lists_what_it_does_not_look_at(modules_on, gateway):
    made = await _made(_stepped(), person=_person(NO_LOGS), about={"kind": "service", "whole": True})
    rows = {r["signal"]: r for r in made.plan["checklist"]["rows"]}
    assert rows["logs"]["state"] == "unavailable" and rows["logs"]["why"] == "forbidden"
    assert len(reads(gateway, dashboard_builder.METRIC_NAMES_PATH)) == 1
    assert "checklist" not in (await _made(_stepped())).plan


async def test_a_variable_the_check_cannot_read_is_said_as_not_checked(modules_on, gateway):
    names = {"name": "names", "kind": "query", "query": {"fn": "metrics", "expr": "http_.*"}}
    made = await _made(_doc({"up": _panel("stat", "Up", "up", unit="short")}, [names]))
    assert [(v["name"], v["check"]) for v in made.plan["variables"]] == [("names", "not_checked")]


async def test_the_stored_write_is_the_completed_one_and_the_values_stay_off_the_model(db, modules_on, gateway, monkeypatch):
    turn = await chat(monkeypatch, replies=[call("dashboards_create", {"dashboard": DOC}), say("It waits.")])
    card = cards_of(turn)[0]
    stored = (await db.get_tool_approval(card["approval_required"])).args
    assert stored["dashboard"]["spec"]["panels"]["rate"]["queries"][0]["minStep"] == "1m"
    assert '"now"' not in json.dumps(turn.sent[1:])


async def test_a_number_the_person_said_in_the_chat_grounds_a_threshold(db, modules_on, gateway, monkeypatch):
    turn = await chat(monkeypatch, ask="Make a dashboard of the queue depth and warn me past 70.",
                      replies=[call("dashboards_create", {"dashboard": _with_thresholds(70)}), say("It waits.")])
    card = cards_of(turn)[0]
    stored = (await db.get_tool_approval(card["approval_required"])).args
    steps = stored["dashboard"]["spec"]["panels"]["depth"]["fieldDefaults"]["thresholds"]["steps"]
    assert [s.get("value") for s in steps] == [None, 70]
    assert not reads(gateway, dashboard_builder.RULES_PATH)


async def test_a_five_minute_read_the_pool_refuses_leaves_the_query_not_read(modules_on, gateway):
    gateway.prom[CPU.replace("$__rate_interval", "4m0s")] = (200, NONE)
    gateway.prom[CPU.replace("$__rate_interval", "20m0s")] = (429, {"detail": "too many queries"})
    made = await _made(_stepped())
    assert _queries(made)[0]["check"] == "busy"
    assert made.answer is None and made.args["dashboard"]["spec"]["panels"]["cpu"]["queries"][0]["minStep"] == "1m"


async def test_the_five_minute_reads_stay_within_the_reads_of_a_check(modules_on, gateway, monkeypatch):
    monkeypatch.setattr(dashboard_builder, "MAX_CHECKED_QUERIES", 3)
    exprs = [f"sum(rate(x{i}_total[$__rate_interval]))" for i in range(2)]
    for expr in exprs:
        gateway.prom[expr.replace("$__rate_interval", "4m0s")] = (200, NONE)
        gateway.prom[expr.replace("$__rate_interval", "20m0s")] = (200, SOME)
    made = await _made(_doc({f"p{i}": _panel("stat", f"P{i}", e, unit="reqps") for i, e in enumerate(exprs)}))
    assert len(reads(gateway, dashboard_builder.INSTANT_PATH)) == 3
    assert sorted(_queries(made, p)[0]["check"] for p in ("p0", "p1")) == ["ok", "unchecked"]
