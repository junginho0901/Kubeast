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
