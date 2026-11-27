"""Fireworks AI against Kubeast's chat, alert investigation, connection test and model list, on a fake endpoint
(tests/provider_fakes.py FakeFireworks): the usage on a stream's last chunk, `strict` refused in a tool definition, a
model that writes its tool call in `content` (which LiteLLM moves to tool_calls) and a model that refuses tool_choice.

Tests named "today" pin what Kubeast does with a model that answers so; they pass while that holds. What only
Fireworks can show: which of its models answer in these forms, its real refusals, and the usage numbers it sends."""
import json

import openai
import pytest

from app.api_public import _list_models, _test_openai_compatible
from tests.provider_fakes import USAGE, FakeFireworks, answered, chat_events, chatter, errors, investigator, shown_text
from tests.test_reasoning_text import Kept, investigate, serve

ENDPOINT = ("custom", "https://api.fireworks.ai/inference/v1", "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct")


@pytest.mark.asyncio
async def test_the_usage_on_the_last_chunk_is_counted_and_no_tool_carries_strict(monkeypatch):
    """Each chat call's usage, which Fireworks sends on the chunk with finish_reason and not in a chunk of its own,
    reaches the screen's usage events; no tool definition carries `strict`, so none is refused, in the chat, the
    investigation and the connection test. Proves: the stream's usage is read wherever it comes and the tool form.
    Only Fireworks: its usage numbers and whether it refuses `strict`."""
    fake = FakeFireworks()
    serve(monkeypatch, handler=fake)
    service = chatter(monkeypatch, *ENDPOINT, Kept())
    events = await chat_events(service)
    assert errors(events) == [] and "Two clusters" in shown_text(events) and answered(fake, 1) == sorted(fake.made)
    usage = [e["usage"] for e in events if str(e.get("usage_phase", "")).startswith("session_chat_iteration_")]
    assert len(usage) == 2 and all(u["prompt_tokens"] == USAGE["prompt_tokens"] and u["completion_tokens"] == USAGE["completion_tokens"] for u in usage)
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer.startswith("Two clusters")
    assert (await _test_openai_compatible("k", ENDPOINT[2], ENDPOINT[1], provider="custom"))["success"] is True
    assert await _list_models("custom", "k", ENDPOINT[1], True) == [{"name": ENDPOINT[2]}]
    assert fake.refused == []
    assert not any("strict" in t["function"] for r in fake.requests for t in r.get("tools") or [])


@pytest.mark.asyncio
async def test_today_a_call_written_in_content_is_shown_as_the_answer(monkeypatch):
    """A model that writes its call as {"name": ..., "arguments": ...} in `content` with no tool_calls: Kubeast reads
    tool calls from tool_calls only, so no tool runs and the JSON is the answer, in the chat and in the
    investigation. Proves: the stage where such a model fails (no tool, no refusal). Only Fireworks: which models do
    this today."""
    fake = FakeFireworks(calls_in_content=True)
    serve(monkeypatch, handler=fake)
    service = chatter(monkeypatch, *ENDPOINT, Kept())
    events = await chat_events(service)
    written = json.dumps({"name": "list_clusters", "arguments": "{}"})
    assert errors(events) == [] and written in shown_text(events) and len(fake.requests) == 1  # no tool ran: no second call
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer == written and len(fake.requests) == 2 and fake.refused == []
    assert answered(fake, 1) == ["kstep0001"]  # step 0's read only (openai_compatible.sent)


@pytest.mark.asyncio
async def test_today_a_model_that_refuses_tool_choice(monkeypatch):
    """A model that refuses tool_choice with a 400: the chat sends again without it and answers; the investigation's
    loop sends tool_choice "auto" on every call with tools and has no such retry, so it ends with the 400. Proves:
    which path such a model stops. Only Fireworks: which models refuse it and with what words."""
    fake = FakeFireworks(no_tool_choice=True)
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    assert errors(events) == [] and "Two clusters" in shown_text(events)
    assert all("tool_choice" not in r for r in fake.requests[1::2])
    with pytest.raises(openai.BadRequestError):
        await investigate(investigator(*ENDPOINT))
    assert fake.requests[-1]["tool_choice"] == "auto"
