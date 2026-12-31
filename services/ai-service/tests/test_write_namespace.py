"""A write that names no namespace would run in "default". The chat stops it before an approval card, and with approval
off before the run; tool-server stops the same calls (fixtures/write_namespace_cases.json, read by both)."""
import json
from pathlib import Path

import pytest

from app.services.audit_target import pod_exec_row
from app.services.ai import tool_calls, tools, write_namespace

from tests.test_masked_writes import _chat_call, _service, rows  # noqa: F401  (rows is a fixture)

CASES = json.loads((Path(__file__).parent / "fixtures" / "write_namespace_cases.json").read_text())["cases"]
REFUSED = [c for c in CASES if c["outcome"] == "refused"]
# the rest passes here: tool-server runs a custom kind where it can change only a cluster-wide object
PASSED = [c for c in CASES if c["outcome"] != "refused"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_chat_refuses_what_tool_server_refuses(case):
    ask = write_namespace.refusal(case["tool"], case["args"])
    assert (ask is not None) == (case["outcome"] == "refused")
    if ask:
        assert "no namespace was given" in ask and "Ask the user" in ask


@pytest.mark.parametrize("approval", ["true", "false"])
@pytest.mark.parametrize("case", REFUSED, ids=[c["name"] for c in REFUSED])
async def test_a_write_without_a_namespace_gets_no_card_and_is_not_run(rows, case, approval, monkeypatch):
    monkeypatch.setenv("AI_WRITE_APPROVAL", approval)
    service = _service()
    out = await _chat_call(service, case["tool"], case["args"])
    answer = json.loads(out.llm_text)
    if "server" in case:  # refused before the namespace is looked at, in the words tool-server says too
        assert answer["status"] == "invalid_arguments" and case["server"] in answer["message"], answer
    else:
        assert answer["status"] == "namespace_required", answer
    assert out.db.approvals == [] and service.executed == []
    # a write refused for its arguments is a failed call, as write_args.refused says
    assert tool_calls.outcome_of(out.llm_text) == (tool_calls.ERROR if "server" in case else tool_calls.REFUSED)


@pytest.mark.parametrize("approval", ["true", "false"])
@pytest.mark.parametrize("case", PASSED, ids=[c["name"] for c in PASSED])
async def test_a_write_that_needs_no_namespace_or_names_one_goes_on(rows, case, approval, monkeypatch):
    monkeypatch.setenv("AI_WRITE_APPROVAL", approval)
    service = _service()
    out = await _chat_call(service, case["tool"], case["args"])
    assert "namespace_required" not in out.llm_text
    assert len(out.db.approvals) == (1 if approval == "true" else 0)
    assert len(service.executed) == (0 if approval == "true" else 1)


def test_no_write_tool_calls_the_namespace_optional():
    for tool in tools.K8S_WRITE_TOOLS:
        namespace = tool["function"]["parameters"]["properties"].get("namespace", {}).get("description", "")
        assert "선택" not in namespace and "default" not in namespace, tool["function"]["name"]


def test_an_exec_that_named_no_namespace_is_not_written_down_as_defaults():
    row = pod_exec_row({"pod_name": "web-1"}, {})
    assert row["namespace"] is None
    assert pod_exec_row({"pod_name": "web-1", "namespace": "default"}, {})["namespace"] == "default"


def test_several_types_of_a_custom_kind_get_no_card_without_a_namespace():
    args = {"resource_type": "gadgets.example.com,widgets.example.com", "all": True}
    ask = write_namespace.refusal("k8s_delete_resource", args)
    assert ask and "no namespace was given" in ask and "one type at a time" in ask
    assert write_namespace.refusal("k8s_delete_resource", {**args, "namespace": "shop"}) is None
    # what is not known to be custom goes on, to tool-server
    for kept in ("nodes,namespaces", "nodes,widgets", "clusterroles.v1.rbac.authorization.k8s.io,nodes", "widgets.example.com"):
        assert write_namespace.refusal("k8s_delete_resource", {"resource_type": kept, "all": True}) is None, kept
