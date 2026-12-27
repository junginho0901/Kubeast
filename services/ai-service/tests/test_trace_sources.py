"""A cluster with two trace stores: the trace tools take which one to read; with one store their definitions are as before."""
import json

from app.services.ai import features, tools

TRACE = [t for t in tools.K8S_READONLY_TOOLS if t["function"]["name"].startswith("traces_")]


def _with(*names):
    return {"traceStore": {"enabled": True, "clusters": ["c1"], "stores": [{"name": n, "default": i == 0} for i, n in enumerate(names)]}}


def test_two_stores_add_the_source_argument():
    assert TRACE
    for tool in features.offer_trace_sources(TRACE, _with("tempo", "jaeger")):
        source = tool["function"]["parameters"]["properties"]["source"]
        assert source["enum"] == ["tempo", "jaeger"] and "tempo" in source["description"]


def test_one_store_adds_nothing():
    for known in (_with("tempo"), {"traceStore": {"enabled": True}}, None):
        assert json.dumps(features.offer_trace_sources(TRACE, known)) == json.dumps(TRACE)


def test_the_source_a_call_names_reaches_tool_server():
    from app.services.ai import tool_dispatch

    for tool in TRACE:
        kept = tool_dispatch.FEATURE_TOOL_ARGS[tool["function"]["name"]][0]
        assert "source" in kept, tool["function"]["name"]
