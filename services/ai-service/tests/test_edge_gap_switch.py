"""Where a call's time went (AI_EDGE_GAP, chart ai.edgeGap, off by default; app/services/edge_gap.py). Off, the chat's prompt,
the tools' words, the rca block's instruction and its evidence check are what they were. On, the chat's prompt says when to
read the edge gaps and how to name the way between two services as one cause, resource_graph and traces_get say what they
then give, the rca instruction names that cause's shape, and the evidence check reads both of its ends."""
import copy
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app import mcp_server
from app.services import edge_gap
from app.services.ai import features, prompts, tools
from app.services.investigation import evidence, rca
from app.services.investigation.settings import load

SWITCH = "AI_EDGE_GAP"
CALLS_ON = {"callGraph": {"enabled": True}, "traceStore": {"enabled": True, "clusters": ["c1"]}}
NOW = datetime(2026, 10, 13, 12, 0, 0)
EDGE = "Deployment/otel-demo/frontend -> Deployment/otel-demo/product-catalog"


def _set(monkeypatch, value, *others):
    for name in (SWITCH, "CALL_GRAPH_ENABLED", "CALL_GRAPH_CLIENT_LATENCY", "AI_CAUSE_NAMING"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("CALL_GRAPH_ENABLED", "true")
    for name in others:
        monkeypatch.setenv(name, "true")
    if value is not None:
        monkeypatch.setenv(SWITCH, value)


async def _offered(served):
    features.clear_cache()
    service = SimpleNamespace(cluster_name="c1", token=None, k8s_service=SimpleNamespace(get_features=AsyncMock(return_value=served)))
    out = await features.gate_tools(copy.deepcopy(tools.K8S_READONLY_TOOLS), service)
    features.clear_cache()
    return {t["function"]["name"]: t["function"] for t in out}


# --- off ---------------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [None, "", "false", "0", "enabled"])
async def test_off_everything_is_what_it_was(monkeypatch, value):
    _set(monkeypatch, None)
    before_prompt, before_tools = prompts.system_message(), await _offered(CALLS_ON)
    before_mcp = {n: t.description for n, t in mcp_server._read_tools().items()}
    _set(monkeypatch, value)
    assert edge_gap.on() is False
    assert prompts.system_message() == before_prompt
    assert tools.offer_edge_gap(tools.K8S_READONLY_TOOLS) is tools.K8S_READONLY_TOOLS
    assert await _offered(CALLS_ON) == before_tools
    assert {n: t.description for n, t in mcp_server._read_tools().items()} == before_mcp
    for naming in (False, True):
        assert rca.instruction(evidence=True, hypotheses=True, naming=naming) == rca.instruction(evidence=True, hypotheses=True, naming=naming, edges=False)
    assert load().edge_gap is False


# --- the tools' words --------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_on_the_calls_and_the_trace_say_what_they_give(monkeypatch):
    _set(monkeypatch, None)
    before = await _offered(CALLS_ON)
    _set(monkeypatch, "true")
    after = await _offered(CALLS_ON)
    assert {name for name in after if after[name] != before[name]} == {"resource_graph", "traces_get"}
    graph = before["resource_graph"]["description"]
    assert after["resource_graph"]["description"] == graph.replace(tools.CALLS_DESCRIPTION, tools.CALLS_DESCRIPTION + edge_gap.EDGE_CALLS_DESCRIPTION)
    trace = before["traces_get"]["description"]
    assert trace.count(tools.TRACES_EDGES_ANCHOR) == 1
    assert after["traces_get"]["description"] == trace.replace(tools.TRACES_EDGES_ANCHOR, tools.TRACES_EDGES_ANCHOR + edge_gap.EDGE_TRACES_DESCRIPTION)
    assert after["resource_graph"]["parameters"] == before["resource_graph"]["parameters"]


@pytest.mark.asyncio
async def test_with_the_callers_p90_the_gaps_answer_which_end(monkeypatch):
    assert tools.CALLS_CLIENT_DESCRIPTION.count(edge_gap.CLIENT_CANDIDATES) == 1
    _set(monkeypatch, None, "CALL_GRAPH_CLIENT_LATENCY")
    before = (await _offered(CALLS_ON))["resource_graph"]["description"]
    _set(monkeypatch, "true", "CALL_GRAPH_CLIENT_LATENCY")
    after = (await _offered(CALLS_ON))["resource_graph"]["description"]
    assert "name both ends as candidates" in before and "name both ends as candidates" not in after
    assert after == before.replace(tools.CALLS_DESCRIPTION, tools.CALLS_DESCRIPTION + edge_gap.EDGE_CALLS_DESCRIPTION).replace(
        edge_gap.CLIENT_CANDIDATES, edge_gap.CLIENT_WITH_GAPS)


@pytest.mark.asyncio
@pytest.mark.parametrize("served", [None, {}, {"callGraph": {"enabled": False}}])
async def test_where_the_calls_are_not_offered_their_words_are_not(monkeypatch, served):
    _set(monkeypatch, "true")
    monkeypatch.setenv("CALL_GRAPH_ENABLED", "")
    graph = (await _offered(served)).get("resource_graph")
    assert graph is None or "edge_gaps" not in graph["description"]


def test_the_mcp_server_lists_the_words(monkeypatch):
    _set(monkeypatch, None)
    off = mcp_server._read_tools()
    _set(monkeypatch, "true")
    on = mcp_server._read_tools()
    assert {name for name in on if on[name] != off[name]} == {"resource_graph", "traces_get"}
    assert on["resource_graph"].input_schema == off["resource_graph"].input_schema


# --- the chat's prompt -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("naming", [False, True])
def test_on_the_chat_says_when_to_read_and_how_to_name(monkeypatch, naming):
    _set(monkeypatch, None, *(["AI_CAUSE_NAMING"] if naming else []))
    before = prompts.system_message()
    _set(monkeypatch, "true", *(["AI_CAUSE_NAMING"] if naming else []))
    after = prompts.system_message()
    assert after == before.replace(prompts._LANGUAGE_HEADING, prompts.EDGE_GAP_SECTION + "\n\n" + prompts._LANGUAGE_HEADING, 1)
    section = after.split("### 호출 사이 구간\n")[1].split("\n\n## ")[0]
    for words in ("edge_gaps", "traces_get", "between", "this_call", "dependency_slow", " -> ", "caller_side", "callee_side", "callee_calls_grew", "path"):
        assert words in section, words
    if naming:  # after how to name causes, whose two-ends rule it comes before
        assert after.index("### 원인을 적는 법") < after.index("### 호출 사이 구간")


# --- the investigation's block -----------------------------------------------------------------------------------------


@pytest.mark.parametrize("naming", [False, True])
def test_the_rca_instruction_names_the_way_between_as_one_cause(naming):
    off = rca.instruction(evidence=True, hypotheses=True, naming=naming)
    on = rca.instruction(evidence=True, hypotheses=True, naming=naming, edges=True)
    assert edge_gap.INVESTIGATION in on and edge_gap.INVESTIGATION not in off
    assert on.replace(edge_gap.INVESTIGATION, "") == off
    for words in ('"<caller Kind/namespace/name> -> <callee Kind/namespace/name>"', "dependency_slow", "edge_gaps", "this_call"):
        assert words in edge_gap.INVESTIGATION


def test_the_settings_read_the_switch(monkeypatch):
    _set(monkeypatch, "true")
    assert load().edge_gap is True


@pytest.mark.parametrize("resource, ends", [
    (EDGE, ["Deployment/otel-demo/frontend", "Deployment/otel-demo/product-catalog"]),
    ("frontend→product-catalog", ["frontend", "product-catalog"]),
    ("frontend->product-catalog", ["frontend", "product-catalog"]),
    ("Deployment/otel-demo/frontend", ["Deployment/otel-demo/frontend"]),
    ("a -> b -> c", ["a -> b -> c"]),
    ("a -> ", ["a -> "]),
])
def test_the_ends_of_a_cause(resource, ends):
    assert edge_gap.ends(resource) == ends


def test_the_evidence_check_reads_both_ends_only_with_the_switch():
    both = evidence.Read("traces_get", {"trace_id": "4bf9"}, text='{"edges": [{"caller": "frontend", "callee": "product-catalog", "gap_ms": 702.1}]}')
    one = evidence.Read("traces_get", {"trace_id": "4bf9"}, text='{"edges": [{"caller": "frontend", "callee": "cart", "gap_ms": 1}]}')
    block = {"causes": [{"resource": EDGE, "kind": "dependency_slow", "started_at": None, "evidence": [1]}]}
    assert evidence.check(block, [both], NOW, edges=True) == (1, [])
    checked, problems = evidence.check(block, [one], NOW, edges=True)
    assert checked == 1 and [(p.reason, p.values["name"]) for p in problems] == [("name_missing", "product-catalog")]
    # off: the cause is one name, as before, which no answer holds
    _, problems = evidence.check(block, [both], NOW)
    assert [(p.reason, p.values["name"]) for p in problems] == [("name_missing", "frontend -> Deployment/otel-demo/product-catalog")]
    # a cause of one object reads as it did either way
    plain = {"causes": [{"resource": "Deployment/otel-demo/frontend", "kind": "dependency_slow", "started_at": None, "evidence": [1]}]}
    assert evidence.check(plain, [both], NOW, edges=True) == evidence.check(plain, [both], NOW) == (1, [])
