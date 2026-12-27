"""ai.causeMode in chat: the brief's resource_graph read runs with the candidate objects named to it (tools.brief_reads)."""
import pytest

from app.services.ai import cause_brief, tools as catalog

from tests.test_cause_brief import answered, answers, chat


@pytest.mark.asyncio
async def test_the_chat_briefs_graph_read_is_told_its_candidate_objects(monkeypatch):
    around = {}
    # this state has no candidate that is mounted: what the plan names is given, and followed to the read
    monkeypatch.setattr(cause_brief.Plan, "around_of",
                        lambda self, tool, args: ["ConfigMap/ordering-settings"] if tool == "resource_graph" else [])

    def seen(tool, args):
        around[tool] = list(catalog._BRIEF_AROUND.get())
        return answers(tool, args)

    await chat(monkeypatch, "Why is ordering-api failing?", answered("Its ConfigMap."), seen)
    assert around["resource_graph"] == ["ConfigMap/ordering-settings"]
    assert around["timeline"] == []
