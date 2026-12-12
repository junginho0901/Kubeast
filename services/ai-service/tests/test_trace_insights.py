"""ai.traceInsights (AI_TRACE_INSIGHTS): traces_search takes `group` and traces_compare takes two trace IDs, only with the
switch and only where the trace tools are offered (app/services/ai/trace_insights.py). No model call, no cluster."""
from app.services.ai import trace_insights
from tests.test_cause_mode import ALL_TOOLS

TRACE_TOOLS = {"traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare"}


def names(tools):
    return [t["function"]["name"] for t in tools]


def test_insights_are_offered_only_with_the_switch_and_only_on_the_trace_tools(monkeypatch):
    tools = ALL_TOOLS
    monkeypatch.delenv("AI_TRACE_INSIGHTS", raising=False)
    assert trace_insights.offer_insights(tools) is tools
    monkeypatch.setenv("AI_TRACE_INSIGHTS", "true")
    on = {t["function"]["name"]: t["function"] for t in trace_insights.offer_insights(tools)}
    assert "group" in on["traces_search"]["parameters"]["properties"]
    assert {"slow_trace_id", "base_trace_id"} <= set(on["traces_compare"]["parameters"]["properties"])
    assert on["traces_compare"]["parameters"]["required"] == []
    assert on["traces_search"]["parameters"]["required"] == ["traceql"]
    assert "group" not in {t["function"]["name"]: t["function"] for t in tools}["traces_search"]["parameters"]["properties"]
    without_store = [t for t in tools if t["function"]["name"] not in TRACE_TOOLS]
    assert names(trace_insights.offer_insights(without_store)) == names(without_store)
