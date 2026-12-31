"""The builder's card for a dashboard that links library variables: the definition is read as the person before the
check, what the save would refuse gets no card, and a document without a link is checked as before."""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

import pytest

from app.services.ai import dashboard_builder
from app.services.ai import dashboard_plan as plans
from app.services.ai import module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, NAMESPACE, SAVED_ID, _doc, _panel, _person, gateway, reads, writes  # noqa: F401

NS_ID = "00000000-0000-4000-8000-000000000001"
POD_ID = "00000000-0000-4000-8000-000000000002"
NOW = 1_800_000_000
EXPR = 'sum(rate(http_requests_total{namespace="$namespace"}[5m]))'


def _link(name, link, kind="query", **own):
    return {"name": name, "kind": kind, "libraryVariable": {"id": link}, **own}


def _definition(label="namespace", expr="kube_pod_info"):
    return {"kind": "query", "store": "prometheus", "query": {"fn": "label_values", "label": label, "expr": expr}}


def _library(gateway, link, *, cluster="c1", visibility="shared", owner="u1", version=3, status=200, **definition):
    body = {"id": link, "name": "PLANTED NAME", "cluster": cluster, "visibility": visibility, "owner_user_id": owner,
            "version": version, "variable": {"name": "PLANTED NAME", **(definition or _definition())}}
    gateway.answers[("GET", dashboard_builder.LIBRARY_VARIABLE_PATH + link)] = (status, body if status == 200 else {"detail": "no"})


def _asked(gateway):
    return [r.url.path.rsplit("/", 1)[1] for r in gateway.seen if "/library-variables/" in r.url.path]


async def _card(doc, **args):
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc, **args},
                                        authorization=AUTH, cluster="c1", now=NOW)


def _problems(made):
    assert made.answer is not None
    return [(p.get("path", ""), p.get("message", "")) for p in json.loads(made.answer)["problems"]]


def _one(*variables):
    return _doc({"rate": _panel("timeseries", "Requests", EXPR, unit="reqps")}, list(variables))


async def test_without_a_link_nothing_is_read_and_the_card_is_the_same_bytes(modules_on, gateway, monkeypatch):
    def seen():
        out = [(r.method, str(r.url), r.content) for r in gateway.seen]
        gateway.seen.clear()
        return sorted(out)

    made = await _card(copy.deepcopy(DOC))
    with_links = json.dumps([made.answer, made.plan]).encode(), seen()
    assert plans.fill_links(DOC, {}) == (DOC, []) and _asked(gateway) == []
    monkeypatch.setattr(plans, "links_to_read", lambda doc, before=None: ([], None))
    monkeypatch.setattr(plans, "fill_links", lambda doc, found, **kw: (doc, []))
    made = await _card(copy.deepcopy(DOC))
    assert (json.dumps([made.answer, made.plan]).encode(), seen()) == with_links


async def test_a_linked_variable_is_checked_with_the_librarys_definition_and_saved_as_the_link(modules_on, gateway):
    _library(gateway, NS_ID)
    doc = _one(_link("namespace", NS_ID))
    sent = copy.deepcopy(doc)
    made = await _card(doc)
    assert made.answer is None and doc == sent, "the call's document is what is saved: the link alone"
    assert _asked(gateway) == [NS_ID]
    (row,) = made.plan["variables"]
    assert (row["value"], row["check"]) == ("(any)", "empty"), "the library's query is read as the variable's own"
    (read,) = [r for r in reads(gateway, dashboard_builder.METRIC_NAMES_PATH) if r.url.params.get("label") == "namespace"]
    assert read.url.params["selector"] == "kube_pod_info" and read.headers["authorization"] == AUTH
    (validate,) = reads(gateway, dashboard_builder.VALIDATE_PATH)
    assert json.loads(validate.content)["spec"]["variables"] == sent["spec"]["variables"]
    assert writes(gateway) == [] and "PLANTED" not in json.dumps(made.plan)


@pytest.mark.parametrize("library, message", [
    ({"status": 404}, plans.NO_LIBRARY_VARIABLE),
    ({"status": 403}, plans.NO_LIBRARY_VARIABLE),
    ({"cluster": "c2"}, "another cluster"),
    ({"visibility": "private"}, "is private"),
])
async def test_a_link_the_save_would_refuse_gets_no_card(modules_on, gateway, library, message):
    _library(gateway, NS_ID, **library)
    made = await _card(_one(_link("namespace", NS_ID)), visibility="shared")
    ((path, said),) = [p for p in _problems(made) if p[0].startswith("spec.variables")]
    assert path == "spec.variables[0].libraryVariable.id" and message in said and "PLANTED" not in made.answer


async def test_a_variable_of_every_cluster_and_an_own_private_one_on_a_private_dashboard_pass(modules_on, gateway):
    _library(gateway, NS_ID, cluster="*", visibility="private")
    assert (await _card(_one(_link("namespace", NS_ID)))).answer is None


async def test_an_id_that_is_no_uuid_is_not_put_in_a_path(modules_on, gateway):
    made = await _card(_one(_link("namespace", "../../users")))
    assert _asked(gateway) == [] and not [r for r in gateway.seen if "users" in str(r.url)]
    assert ("spec.variables[0].libraryVariable.id", plans.NO_LIBRARY_VARIABLE) in _problems(made)


async def test_a_definition_beside_the_link_and_a_name_not_above_it_are_refused(modules_on, gateway):
    _library(gateway, NS_ID)
    _library(gateway, POD_ID, **_definition("pod", 'kube_pod_info{namespace="$namespace"}'))
    said = _problems(await _card(_one({**_link("namespace", NS_ID), "query": _definition("node")["query"]})))
    assert any("differs" in m for _p, m in said)
    said = _problems(await _card(_one(_link("pod", POD_ID), _link("namespace", NS_ID))))
    assert ("spec.variables[0].libraryVariable.id", "it reads $namespace: add a variable of that name above it first") in said
    assert (await _card(_one(_link("namespace", NS_ID), _link("pod", POD_ID)))).answer is None


async def test_past_twenty_links_nothing_of_the_library_is_read(modules_on, gateway):
    links = [_link(f"v{i}", f"00000000-0000-4000-8000-{i:012d}") for i in range(21)]
    made = await _card(_doc({"notes": {"kind": "text", "title": "N", "options": {"content": "x"}}}, links))
    assert _asked(gateway) == [] and any("at most 20" in m for _p, m in _problems(made))


async def test_a_library_that_does_not_answer_makes_no_card(modules_on, gateway):
    _library(gateway, NS_ID, status=500)
    made = await _card(_one(_link("namespace", NS_ID)))
    assert made.plan is None and "library variables" in json.loads(made.answer)["error"]


def _saved(gateway, variable, **envelope):
    doc = _one(variable)
    doc["metadata"].update({"id": SAVED_ID, "version": 2, "scope": {"cluster": "c1"}})
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (
        200, {"dashboard": doc, "owner_user_id": "u1", "visibility": "private", **envelope})


async def _patch(*operations):
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_patch"),
                                        {"id": SAVED_ID, "version": 2, "operations": list(operations)},
                                        authorization=AUTH, cluster="c1", now=NOW)


async def test_a_change_fills_a_link_it_keeps_from_the_dashboard_and_does_not_change_the_library(modules_on, gateway):
    filled = {"name": "namespace", **_definition(),
              "libraryVariable": {"id": NS_ID, "name": "namespace", "version": 3, "uses": 2}}
    _saved(gateway, filled)
    made = await _patch({"op": "replace", "path": "/metadata/title", "value": "Renamed"})
    assert made.answer is None and _asked(gateway) == []
    made = await _patch({"op": "replace", "path": "/spec/variables/0/query/label", "value": "node"})
    assert any("differs" in m for _p, m in _problems(made))
    # the link alone in place of the filled variable: the dashboard's own definition of it is checked, not the library's
    made = await _patch({"op": "replace", "path": "/spec/variables/0", "value": _link("namespace", NS_ID)})
    assert made.answer is None and _asked(gateway) == []
    (row,) = made.plan["variables"]
    assert (row["change"], row["library"]) == ("kept", True), "the same link with the same definition"


async def test_a_change_that_adds_a_private_variable_of_another_than_the_owner_gets_no_card(modules_on, gateway):
    _saved(gateway, NAMESPACE, owner_user_id="u-other")
    _library(gateway, POD_ID, visibility="private", **_definition("pod"))
    made = await _patch({"op": "add", "path": "/spec/variables/-", "value": _link("pod", POD_ID)})
    assert any("is private" in m for _p, m in _problems(made))


async def test_a_change_of_a_given_private_dashboard_takes_no_private_variable(modules_on, gateway):
    _saved(gateway, NAMESPACE, others_read=True)
    _library(gateway, POD_ID, visibility="private", **_definition("pod"))
    made = await _patch({"op": "add", "path": "/spec/variables/-", "value": _link("pod", POD_ID)})
    assert any("is private" in m for _p, m in _problems(made))


def _selector_read(gateway, label):
    (read,) = [r for r in reads(gateway, dashboard_builder.METRIC_NAMES_PATH) if r.url.params.get("label") == label]
    return read.url.params["selector"]


async def test_a_definition_of_an_older_version_is_dropped_for_the_librarys_as_the_save_does(modules_on, gateway):
    _library(gateway, NS_ID, version=5, **_definition(expr="kube_pod_labels"))
    old = {**_link("namespace", NS_ID), **_definition(), "kind": "custom"}
    old["libraryVariable"] = {"id": NS_ID, "version": 3}
    made = await _card(_one(old))
    assert made.answer is None and _selector_read(gateway, "namespace") == "kube_pod_labels"
    assert [(r["kind"], r["library"]) for r in made.plan["variables"]] == [("query", True)]


async def test_a_change_of_the_id_alone_is_checked_with_the_other_library_variable(modules_on, gateway):
    _saved(gateway, {"name": "namespace", **_definition(),
                     "libraryVariable": {"id": NS_ID, "name": "namespace", "version": 3, "uses": 2}})
    _library(gateway, POD_ID, version=5, **_definition(expr="kube_pod_labels"))
    made = await _patch({"op": "replace", "path": "/spec/variables/0/libraryVariable/id", "value": POD_ID})
    assert made.answer is None and _asked(gateway) == [POD_ID]
    assert _selector_read(gateway, "namespace") == "kube_pod_labels"


@pytest.mark.parametrize("kind", ["textbox", "constant"])
@pytest.mark.parametrize("own", [{}, {"current": {"text": "web", "value": "web"}}])
async def test_a_linked_text_takes_the_librarys_default(modules_on, gateway, kind, own):
    _library(gateway, NS_ID, kind=kind, ext={"query": "shop"})
    made = await _card(_one(_link("namespace", NS_ID, kind, **own)))
    assert made.answer is None and [r["value"] for r in made.plan["variables"]] == ["shop"]
    assert any('namespace="shop"' in r.url.params["query"] for r in reads(gateway, dashboard_builder.INSTANT_PATH))


async def test_a_variable_without_a_link_has_no_library_mark(modules_on, gateway):
    made = await _card(_one(NAMESPACE))
    assert [sorted(r) for r in made.plan["variables"]] == [["check", "kind", "message", "name", "value"]]


async def test_one_variable_linked_past_twenty_times_and_the_other_refusals(modules_on, gateway):
    made = await _card(_doc({"notes": {"kind": "text", "title": "N", "options": {"content": "x"}}},
                            [_link(f"v{i}", NS_ID) for i in range(21)]))
    assert _asked(gateway) == [] and any("at most 20" in m for _p, m in _problems(made))
    # the version it names, another kind alone
    _library(gateway, NS_ID)
    other = _link("namespace", NS_ID, "custom")
    other["libraryVariable"]["version"] = 3
    assert any("differs" in m for _p, m in _problems(await _card(_one(other))))
    # a name the All value reads, and a field of a variable the query reads
    _library(gateway, NS_ID, allValue="$team")
    _library(gateway, POD_ID, **_definition("pod", 'kube_pod_info{namespace="${namespace.text}"}'))
    said = [m for _p, m in _problems(await _card(_one(_link("pod", POD_ID), _link("ns", NS_ID))))]
    assert "it reads $team: add a variable of that name" in said
    assert "it reads $namespace: add a variable of that name above it first" in said


async def test_a_definition_beside_a_link_the_read_could_not_fill_is_refused(modules_on, gateway):
    _saved(gateway, {"name": "namespace", "kind": "query", "libraryVariable": {"id": NS_ID, "missing": True}})
    made = await _patch({"op": "add", "path": "/spec/variables/0/query", "value": _definition()["query"]})
    assert _asked(gateway) == [] and ("spec.variables[0].libraryVariable.id", plans.NO_LIBRARY_VARIABLE) in _problems(made)


def test_the_cap_and_the_refusal_of_a_link_are_the_routes():
    source = Path(__file__).resolve().parents[2] / "dashboards-service-go" / "internal" / "api" / "variable_links.go"
    text = source.read_text(encoding="utf-8")
    cap = re.search(r"^\tmaxVariableLinks = (\d+)$", text, re.M)
    said = re.search(r'^\tnoVariableForLink +=\s*"(.*)"$', text, re.M)
    assert cap and int(cap.group(1)) == plans.MAX_VARIABLE_LINKS
    assert said and said.group(1) == plans.NO_LIBRARY_VARIABLE


@pytest.mark.parametrize("ref", ["${env.value}_api", '${env["value"]}_api'])
async def test_a_field_reference_with_text_after_it_names_the_variable_alone(modules_on, gateway, ref):
    _library(gateway, NS_ID, **_definition(expr='up{job="' + ref + '"}'))
    env = {"name": "env", "kind": "custom", "options": [{"text": "a", "value": "a"}]}
    doc = _doc({"notes": {"kind": "text", "title": "N", "options": {"content": "x"}}}, [env, _link("namespace", NS_ID)])
    assert (await _card(doc)).answer is None
    said = [m for _p, m in _problems(await _card(_one(_link("namespace", NS_ID))))]
    assert "it reads $env: add a variable of that name above it first" in said


async def test_the_same_definition_under_another_kind_is_refused(modules_on, gateway):
    _library(gateway, NS_ID)
    sent = {**_definition(), **_link("namespace", NS_ID, "custom")}
    assert any("differs" in m for _p, m in _problems(await _card(_one(sent))))
