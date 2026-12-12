# The words of the log tools where the log store is VictoriaLogs (features.logSearch.backend): the four descriptions and
# some argument descriptions change, nothing else in the tool list does.

import copy
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.ai import features, log_store_words as words
from app.services.ai.tools import K8S_READONLY_TOOLS, LOG_SHAPES

LOG_TOOLS = words.LOG_TOOL_NAMES
LOG = {"enabled": True, "clusters": ["c1"]}
VL = {"logSearch": {**LOG, "backend": "victorialogs"}}


@pytest.fixture(autouse=True)
def _clear_cache(monkeypatch):
    monkeypatch.delenv("AI_CAUSE_DISCOVERY", raising=False)
    features.clear_cache()
    yield
    features.clear_cache()


async def _gated(feats):
    features.clear_cache()
    k8s = SimpleNamespace(get_features=AsyncMock(return_value=feats))
    out = await features.gate_tools(list(K8S_READONLY_TOOLS), SimpleNamespace(cluster_name="c1", k8s_service=k8s))
    return {t["function"]["name"]: t["function"] for t in out}


def _shape(fn):
    params = fn.get("parameters") or {}
    return {
        "keys": sorted(fn),
        "param_keys": sorted(params),
        "required": params.get("required"),
        "props": {k: sorted(v) for k, v in (params.get("properties") or {}).items()},
        "types": {k: v.get("type") for k, v in (params.get("properties") or {}).items()},
    }


def _swapped(text):
    old, new = words.VL_LOGSEARCH_SWAP
    assert text.count(old) == 1
    return text.replace(old, new)


@pytest.mark.asyncio
async def test_victorialogs_changes_the_four_descriptions_and_the_argument_words_only():
    before = await _gated({"logSearch": LOG})
    after = await _gated(VL)
    assert list(after) == list(before)
    assert after["logsearch"]["description"] == _swapped(before["logsearch"]["description"])
    assert after["loki_query"]["description"] == words.VL_LOKI_QUERY
    assert after["loki_labels"]["description"] == words.VL_LOKI_LABELS
    assert after["loki_patterns"]["description"] == words.VL_LOKI_PATTERNS
    assert after["loki_query"]["description"].startswith("LogsQL on the cluster's log store (VictoriaLogs). logql takes LogsQL, not LogQL")
    for tool, params in words.VL_PARAMS.items():
        props = after[tool]["parameters"]["properties"]
        for key, text in params.items():
            assert props[key]["description"] == text
    for name in before:
        assert _shape(after[name]) == _shape(before[name]), name
        if name not in LOG_TOOLS:
            assert json.dumps(after[name], sort_keys=True) == json.dumps(before[name], sort_keys=True), name
    # the arguments not named in VL_PARAMS keep their words
    b, a = before["loki_query"]["parameters"]["properties"], after["loki_query"]["parameters"]["properties"]
    assert {k: v for k, v in a.items() if k != "logql"} == {k: v for k, v in b.items() if k != "logql"}


@pytest.mark.asyncio
async def test_cause_discovery_words_stay_after_the_victorialogs_words(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_DISCOVERY", "true")
    before = await _gated({"logSearch": LOG})
    after = await _gated(VL)
    assert before["loki_query"]["description"].endswith(LOG_SHAPES)
    assert after["loki_query"]["description"] == words.VL_LOKI_QUERY + LOG_SHAPES
    assert after["logsearch"]["description"] == _swapped(before["logsearch"]["description"])
    assert after["logsearch"]["description"].endswith(LOG_SHAPES)
    assert after["loki_labels"]["description"] == words.VL_LOKI_LABELS
    assert after["loki_patterns"]["description"] == words.VL_LOKI_PATTERNS


@pytest.mark.asyncio
async def test_a_jaeger_trace_store_and_a_victorialogs_log_store_both_apply():
    both = {"traceStore": {**LOG, "backend": "jaeger"}, "logSearch": {**LOG, "backend": "victorialogs"}}
    only_jaeger = await _gated({"traceStore": {**LOG, "backend": "jaeger"}, "logSearch": LOG})
    got = await _gated(both)
    assert "traces_metrics" not in got
    assert got["traces_search"]["description"] == features.JAEGER_SEARCH
    assert got["loki_query"]["description"] == words.VL_LOKI_QUERY
    assert got["loki_patterns"]["description"] == words.VL_LOKI_PATTERNS
    assert list(got) == list(only_jaeger)


def test_the_tools_stay_as_they_are_without_victorialogs():
    tools = [{"type": "function", "function": {"name": "loki_query", "description": "x", "parameters": {}}}]
    for feats in (None, {}, {"logSearch": LOG}, {"logSearch": {**LOG, "backend": "loki"}}, {"logSearch": {"backend": "other"}}):
        assert features.offer_victorialogs_store(tools, feats) is tools


def test_the_original_tool_dicts_are_not_changed():
    tools = copy.deepcopy(list(K8S_READONLY_TOOLS))
    was = json.dumps(tools, sort_keys=True)
    out = features.offer_victorialogs_store(tools, VL)
    assert json.dumps(tools, sort_keys=True) == was
    assert json.dumps(out, sort_keys=True) != was


def test_a_description_that_does_not_start_with_the_base_text_is_left_alone():
    for name in LOG_TOOLS:
        assert words.vl_description(name, "something else") == "something else"
        assert words.vl_description(name, "x" + words.BASE_DESCRIPTIONS[name]) == "x" + words.BASE_DESCRIPTIONS[name]


def test_every_log_tool_has_its_base_text_in_tools_py():
    # tools.py is not edited by this change: if a base text moves, the words stop applying and this fails.
    assert sorted(words.BASE_DESCRIPTIONS) == sorted(LOG_TOOLS)
    for name, base in words.BASE_DESCRIPTIONS.items():
        assert base, name
        assert words.vl_description(name, base) != base, name
    assert words.VL_LOGSEARCH_SWAP[0] in words.BASE_DESCRIPTIONS["logsearch"]
