"""A graph under the answer is drawn by the chat only: the MCP server's tools and an alert investigation's say nothing of
one and take no argument for it."""
import pytest

from app import mcp_server
from app.services.ai import charts
from app.services.ai import tools as catalog

SAID = ("graph under your answer", "chart=true", "set chart")


def silent(description, properties):
    return not any(word in description for word in SAID) and not {"chart"} & set(properties)


def test_the_mcp_read_tools_offer_no_graph():
    listed = mcp_server._read_tools()
    for name in charts.CHART_TOOLS & set(listed):
        schema = listed[name].input_schema["properties"]
        assert silent(listed[name].description, schema), name
        assert not {"title", "unit"} & set(schema), name
    assert "prometheus_query" in listed and "range" in listed["prometheus_query"].input_schema["properties"]
    for name, tool in listed.items():
        assert "graph under your answer" not in tool.description, name


def test_the_chats_tools_keep_their_graph():
    entries = {t["function"]["name"]: t["function"] for t in catalog.module_tools()}
    assert "chart=true" in entries["prometheus_query"]["description"]
    assert "chart" in entries["prometheus_query"]["parameters"]["properties"]


@pytest.mark.parametrize("name", sorted(charts.CHART_TOOLS))
def test_without_graphs_keeps_the_rest_of_the_words(name):
    tool = next(t for t in catalog.module_tools() if t["function"]["name"] == name)
    before = tool["function"]["description"]
    after = charts.without_graphs([tool])[0]["function"]
    assert silent(after["description"], after["parameters"]["properties"])
    assert tool["function"]["description"] == before  # not changed in place
    kept = [s for s in before.split(". ") if "chart=true" not in s]
    assert all(s.rstrip(".") in after["description"] for s in kept)


@pytest.mark.asyncio
async def test_an_investigations_tools_offer_no_graph(monkeypatch):
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row

    class AllTools(FakeService):
        def _get_tools_definition(self):
            return catalog.module_tools()

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = AllTools([completion(content="## Summary\nok")])
    install_loop(monkeypatch, service, [])
    await runner.investigate(cfg(max_steps=2), row())
    offered = {t["function"]["name"]: t["function"] for t in service.completions.calls[0]["tools"]}
    assert charts.CHART_TOOLS <= set(offered)
    for name in charts.CHART_TOOLS:
        assert silent(offered[name]["description"], offered[name]["parameters"]["properties"]), name
