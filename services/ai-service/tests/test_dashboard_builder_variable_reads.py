"""The check of a draft reads each query variable of Prometheus (label_values, label_names) once, as the person, over the
dashboard's time up to a day: at most MAX_VARIABLE_CHECKS variables a draft, the rest shown as not checked. What the store
answered is a note on the plan's variable row, never a problem that keeps the card. A change reads only the variables it
adds or changes. No model call: the check is code."""
import copy
import inspect
import json
import re
from pathlib import Path

from app.services.ai import dashboard_builder, dashboard_plan, module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, SAVED_ID, _doc, _panel, _person, ERRORS, gateway, reads  # noqa: F401
from tests.test_module_ai_tools import WRITER  # noqa: F401

PATH = dashboard_builder.METRIC_NAMES_PATH
SCREEN_PLANS = Path(__file__).parents[3] / "frontend/src/pages/ai-chat/dashboardPlanVariables.fixture.json"


def draft(*variables):
    d = copy.deepcopy(DOC)
    d["spec"]["variables"] = list(variables)
    return d


def labelled(name, label="namespace", expr="kube_pod_info", fn="label_values", **more):
    return {"name": name, "kind": "query", "query": {"fn": fn, "label": label, "expr": expr}, **more}


async def card(doc, gateway, answer=(200, {"available": True, "values": ["web", "db"]})):
    gateway.answers[("GET", PATH)] = answer
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


def variable_reads(gateway):
    return [r for r in reads(gateway, PATH) if r.url.params.get("label") != "__name__"]


async def test_a_variable_read_covers_at_most_a_day_of_a_longer_dashboard_time(modules_on, gateway):
    d = draft(labelled("namespace"))
    d["spec"]["time"] = {"from": "now-30d", "to": "now"}
    await card(d, gateway)
    (one,) = variable_reads(gateway)
    assert one.url.params["since"] == "86400s"


async def test_each_label_values_variable_is_read_once_as_the_person_and_the_plan_says_what_came(modules_on, gateway):
    made = await card(draft(labelled("namespace")), gateway)
    assert made.answer is None
    (one,) = variable_reads(gateway)
    p = one.url.params
    assert (p["label"], p["selector"], p["cluster"], p["since"]) == ("namespace", "kube_pod_info", "c1", "21600s")
    assert one.headers["authorization"] == AUTH
    assert made.plan["variables"] == [{"name": "namespace", "kind": "query", "value": "(any)", "check": "ok", "values": 2}]


async def test_an_empty_list_from_part_of_the_store_is_not_said_to_be_empty(modules_on, gateway):
    partial = {"available": True, "values": [], "warnings": ["a part of the store did not answer"]}
    made = await card(draft(labelled("namespace")), gateway, (200, partial))
    (row,) = made.plan["variables"]
    assert row["check"] == "unchecked" and "answered only in part" in row["message"]
    assert made.answer is None


async def test_a_variable_is_read_from_the_source_it_names(modules_on, gateway):
    await card(draft(labelled("namespace", source="s-1"), labelled("plain")), gateway)
    asked = [r.url.params.get("source") for r in variable_reads(gateway)]
    assert sorted(asked, key=str) == [None, "s-1"]


async def test_a_label_names_variable_asks_for_the_names_and_reads_no_label(modules_on, gateway):
    made = await card(draft(labelled("keys", label="", fn="label_names")), gateway, (200, {"available": True, "names": ["a", "b", "c"]}))
    (one,) = variable_reads(gateway)
    assert "label" not in one.url.params
    assert made.plan["variables"][0]["check"] == "ok" and made.plan["variables"][0]["values"] == 3


async def test_a_selector_names_the_variables_before_it_with_the_values_the_check_gives(modules_on, gateway):
    first = {"name": "env", "kind": "custom", "options": [{"text": "prod", "value": "prod"}], "current": {"text": "prod", "value": "prod"}}
    await card(draft(first, labelled("pod", label="pod", expr='kube_pod_info{env="$env"}')), gateway)
    (one,) = variable_reads(gateway)
    assert one.url.params["selector"] == 'kube_pod_info{env="prod"}'


async def test_at_most_eight_variables_are_read_and_the_rest_are_shown_as_not_checked(modules_on, gateway):
    assert dashboard_plan.MAX_VARIABLE_CHECKS == 8
    made = await card(draft(*[labelled("namespace" if i == 0 else f"v{i}") for i in range(11)]), gateway)
    assert len(variable_reads(gateway)) == 8
    checks = [r["check"] for r in made.plan["variables"]]
    assert checks == ["ok"] * 8 + ["not_checked"] * 3
    assert made.answer is None, "a variable left unread keeps no card from the person"


async def test_a_variable_the_store_has_no_value_for_or_that_fails_is_a_note_and_no_problem(modules_on, gateway):
    made = await card(draft(labelled("namespace")), gateway, (200, {"available": True, "values": []}))
    assert made.answer is None and made.plan["variables"][0]["check"] == "empty"
    assert made.plan["problems"] == 0
    made = await card(draft(labelled("namespace")), gateway, (500, {"detail": "boom"}))
    assert made.answer is None and made.plan["variables"][0]["check"] == "error"
    made = await card(draft(labelled("namespace")), gateway, (200, {"available": False}))
    assert made.answer is None and made.plan["variables"][0]["check"] == "no_store"


async def test_a_change_reads_only_the_variables_it_adds_or_changes(modules_on, gateway):
    saved = _doc({"rate": _panel("timeseries", "Requests", ERRORS)}, [labelled("kept"), labelled("changed", label="pod")], id=SAVED_ID, version=3)
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"dashboard": saved, "visibility": "shared"})
    gateway.answers[("GET", PATH)] = (200, {"available": True, "values": ["x"]})
    ops = [
        {"op": "replace", "path": "/spec/variables/1/query/label", "value": "node"},
        {"op": "add", "path": "/spec/variables/-", "value": labelled("added")},
    ]
    made = await dashboard_builder.card(_person(WRITER), module_ai_tools.get("dashboards_patch"), {"id": SAVED_ID, "version": 3, "operations": ops},
                                        authorization=AUTH, cluster="c1")
    assert sorted(r.url.params["label"] for r in variable_reads(gateway)) == ["namespace", "node"]
    rows = {r["name"]: r for r in made.plan["variables"]}
    assert "check" not in rows["kept"] and rows["changed"]["check"] == "ok" and rows["added"]["check"] == "ok"


async def test_a_dashboard_with_no_query_variable_makes_no_variable_read(modules_on, gateway):
    await card(draft(), gateway)
    assert variable_reads(gateway) == []


async def test_the_screen_tests_read_the_plans_the_check_makes(modules_on, gateway):
    """The approval card's screen test draws these plans from the file, so the two agree on a variable row's members."""
    two = draft(labelled("namespace"), labelled("nolabel", label=""))
    plans = {
        "answered": (await card(two, gateway)).plan,
        "no_value": (await card(two, gateway, (200, {"available": True, "values": []}))).plan,
        "read_failed": (await card(two, gateway, (500, {"detail": "boom"}))).plan,
    }
    assert json.loads(json.dumps(plans)) == json.loads(SCREEN_PLANS.read_text())


async def test_a_list_the_store_cut_says_there_are_more(modules_on, gateway):
    cut = {"available": True, "values": [f"p{i}" for i in range(200)], "truncated": True}
    made = await card(draft(labelled("namespace")), gateway, (200, cut))
    (row,) = made.plan["variables"]
    assert (row["check"], row["values"], row["truncated"]) == ("ok", 200, True)


async def test_a_refused_variable_read_is_forbidden(modules_on, gateway):
    made = await card(draft(labelled("namespace")), gateway, (403, {"detail": "no"}))
    assert made.plan["variables"][0]["check"] == "forbidden"


async def test_the_model_is_told_the_variables_that_did_not_answer_in_full(modules_on, gateway):
    made = await card(draft(labelled("namespace")), gateway, (200, {"available": True, "values": []}))
    assert dashboard_builder.pending_fields(made.plan)["variables"] == [
        {"name": "namespace", "check": "empty", "message": "the store knows no value for it in the last 6h"}]
    made = await card(draft(labelled("namespace")), gateway)
    assert "variables" not in dashboard_builder.pending_fields(made.plan)


def test_the_screen_knows_every_word_the_check_can_say_of_a_variable():
    screen = (SCREEN_PLANS.parents[2] / "components/dashboardPlan.ts").read_text()
    listed = re.search(r"VARIABLE_CHECKS: readonly string\[\] = \[(.*?)\]", screen).group(1)
    assert tuple(re.findall(r"'(\w+)'", listed)) == dashboard_plan.VARIABLE_CHECKS
    source = inspect.getsource(dashboard_plan.variable_checks) + inspect.getsource(dashboard_builder._read_variables)
    said = set(re.findall(r'(?:found|read)\.check, (?:found|read)\.message = \(?"(\w+)"', source))
    assert said | {"ok", "empty"} == set(dashboard_plan.VARIABLE_CHECKS)


async def test_a_query_variable_the_check_cannot_read_is_said_as_not_checked(modules_on, gateway):
    others = [
        {"name": "t", "kind": "textbox"},
        {"name": "m", "kind": "query", "query": {"fn": "metrics", "expr": "up"}},
        {"name": "r", "kind": "query", "query": {"fn": "query_result", "expr": "up"}},
        labelled("l", store="loki"),
    ]
    made = await card(draft(*others), gateway)
    assert variable_reads(gateway) == []
    rows = {row["name"]: row for row in made.plan["variables"]}
    assert "check" not in rows["t"]
    assert [rows[n]["check"] for n in "mrl"] == ["unchecked"] * 3
    assert all("only label_values and label_names variables of Prometheus" in rows[n]["message"] for n in "mrl")
