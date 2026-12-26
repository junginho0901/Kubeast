"""A write's card shows the model's arguments: each one reaches the run, or the call is refused before a card."""
import json
from pathlib import Path

import pytest

from app.services.ai import module_ai_tools, write_args
from app.services.ai.tools import K8S_WRITE_TOOLS
from app.services.tool_whitelists import WRITE_TOOL_NAMES

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "write_args_cases.json").read_text())
_KINDS = {"string": "string", "boolean": "bool", "integer": "int", "array": "list", "object": "any"}
_MAPS = {"annotations", "labels"}


def test_every_write_tool_takes_what_its_definition_says_and_the_aliases_tool_server_reads():
    defined = {}
    for entry in K8S_WRITE_TOOLS:
        fn = entry["function"]
        args = {name: "map" if name in _MAPS else _KINDS[p["type"]] for name, p in fn["parameters"]["properties"].items()}
        for first, *others in write_args.ALIASES.get(fn["name"], ()):
            args.update({other: args[first] for other in others if other not in args})
        defined[fn["name"]] = args
    assert set(defined) == set(WRITE_TOOL_NAMES)
    assert defined == FIXTURE["tools"]


@pytest.mark.parametrize("tool", sorted(WRITE_TOOL_NAMES))
def test_an_argument_a_write_does_not_have_is_refused(tool):
    said = write_args.refusal(tool, {"not_an_argument": "x"}, "prod")
    assert said and "not_an_argument" in said


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["name"])
def test_the_cases_tool_server_holds_too(case):
    said = write_args.refusal(case["tool"], case["args"], "prod")
    if case.get("refused"):
        assert said and case["refused"] in said
    else:
        assert said is None


def test_the_cluster_wide_kinds_are_the_fixtures():
    assert write_args.CLUSTER_WIDE_WORDS == FIXTURE["cluster_wide"]


def test_another_cluster_than_the_cards_is_refused():
    args = {"resource_type": "pods", "namespace": "a", "all": True}
    assert write_args.refusal("k8s_delete_resource", {**args, "cluster": "prod"}, "prod") is None
    assert "cluster" in write_args.refusal("k8s_delete_resource", {**args, "cluster": "staging"}, "prod")


def test_a_modules_write_takes_only_what_its_input_declares(monkeypatch):
    tool = {"name": "dashboards_patch", "description": "d", "writes": True, "permission": "resource.dashboard.edit",
            "input": {"type": "object", "properties": {"id": {"type": "string"}, "operations": {"type": "array"}},
                      "required": ["id"]},
            "route": {"method": "PATCH", "path": "/api/v1/dashboards/{id}"}}
    monkeypatch.setenv("MODULE_AI_TOOLS", json.dumps({"dashboards": [tool]}))
    monkeypatch.setenv("MODULES_ON", "dashboards")
    module_ai_tools.clear()
    try:
        assert write_args.refusal("dashboards_patch", {"id": "1", "operations": []}, "prod") is None
        assert "dry_run" in write_args.refusal("dashboards_patch", {"id": "1", "dry_run": True}, "prod")
    finally:
        module_ai_tools.clear()


@pytest.fixture
def dashboards(monkeypatch):
    import yaml

    contract = Path(__file__).parents[3] / "helm" / "kubeast" / "files" / "modules" / "dashboards.yaml"
    monkeypatch.setenv("MODULE_AI_TOOLS", json.dumps({"dashboards": yaml.safe_load(contract.read_text())["aiTools"]}))
    monkeypatch.setenv("MODULES_ON", "dashboards")
    module_ai_tools.clear()
    yield
    module_ai_tools.clear()


@pytest.mark.parametrize("stored", [False, True])
@pytest.mark.parametrize("scope,refused", [({"cluster": "staging"}, True), ({"cluster": "*"}, True), ({"cluster": "prod"}, False),
                                           ({"cluster": ""}, False), ({}, False), (None, False)])
def test_a_new_dashboard_of_another_cluster_is_not_saved_on_the_chats(dashboards, scope, refused, stored):
    # request_of writes the chat's cluster over the document's: the card's document would not be what is sent
    metadata = {"name": "a", **({"scope": scope} if scope is not None else {})}
    said = write_args.refusal("dashboards_create", {"dashboard": {"metadata": metadata}}, "prod", stored=stored)
    assert (said is not None and "metadata.scope.cluster" in said) if refused else said is None


def test_a_cluster_beside_a_change_of_a_saved_dashboard_is_refused_before_the_card(dashboards):
    # it runs on the dashboard's cluster, which may not be the chat's: an approval would find them different
    change = {"id": "1", "version": 1, "operations": [], "cluster": "prod"}
    assert "takes no argument cluster" in write_args.refusal("dashboards_patch", change, "prod")
    assert "takes no argument cluster" in write_args.refusal("dashboards_restore", {"id": "1", "version": 1, "cluster": "prod"}, "prod")
    assert write_args.refusal("dashboards_import_grafana", {"grafana": {}, "cluster": "prod"}, "prod") is None
    assert "'staging'" in write_args.refusal("dashboards_import_grafana", {"grafana": {}, "cluster": "staging"}, "prod")
