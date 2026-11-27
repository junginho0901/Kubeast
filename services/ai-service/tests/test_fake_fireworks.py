"""Fireworks AI against Kubeast's chat, alert investigation, connection test and model list, on a fake endpoint
(tests/provider_fakes.py FakeFireworks): the usage on a stream's last chunk, `strict` refused in a tool definition, a
model that writes its tool call in `content` (which LiteLLM moves to tool_calls) and a model that refuses tool_choice.

Fireworks' function-calling guide puts calls in tool_calls only, so a call written in content runs no tool: the chat and
the investigation end the turn saying so instead of showing the JSON as the answer. A model that refuses tool_choice
is sent the call again without it, in the investigation as in the chat. What only Fireworks can show: which of its
models answer in these forms, its real refusals (the tool_choice refusal's text is the fake's), and the usage numbers
it sends."""
import json

import openai
import pytest

from app.api_public import _list_models, _test_openai_compatible
from tests.provider_fakes import (USAGE, FakeFireworks, answered, chat_events, chatter, error, errors, investigator,
                                  shown_text)
from tests.test_reasoning_text import OWN_API, Kept, investigate, serve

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


WRITTEN = json.dumps({"name": "list_clusters", "arguments": "{}"})


@pytest.mark.asyncio
async def test_a_call_written_in_content_runs_no_tool_and_ends_the_turn_saying_so(monkeypatch):
    """A model that writes its call as {"name": ..., "arguments": ...} in `content` with no tool_calls: no tool runs from
    text. The chat holds the answer back while it opens a JSON object, then ends the turn with an error that says the
    model wrote a call as text, with none of the JSON on screen or saved; the investigation ends with ToolCallAsText,
    which its run records as the reason it failed. Proves: such a model fails at once and says why. Only Fireworks:
    which models do this today."""
    fake = FakeFireworks(calls_in_content=True)
    serve(monkeypatch, handler=fake)
    kept = Kept()
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, kept))
    [shown] = errors(events)
    assert "wrote a tool call as text" in shown and len(fake.requests) == 1  # no tool ran: no second call
    assert '"list_clusters"' not in shown_text(events) and '"list_clusters"' not in json.dumps(kept.saved, default=str)
    with pytest.raises(Exception, match="wrote a tool call as text") as ended:
        await investigate(investigator(*ENDPOINT))
    assert type(ended.value).__name__ == "ToolCallAsText" and len(fake.requests) == 2 and fake.refused == []
    assert answered(fake, 1) == ["kstep0001"]  # step 0's read only (openai_compatible.sent)


@pytest.mark.asyncio
async def test_an_answer_that_opens_a_json_object_and_is_no_call_is_shown_whole(monkeypatch):
    """An answer in JSON that is not a call (the person asked for JSON), streamed in two pieces: the chat holds it back
    and shows it whole at the end, with no error; on OpenAI's own API it is shown piece by piece as before. Proves:
    holding back costs such an answer its streaming only, and only at an OpenAI-compatible endpoint."""
    answer = '{"clusters": ["self", "default"]}'
    for endpoint, pieces in ((ENDPOINT, [answer]), (("openai", None, "gpt-4o-mini"), [answer[:9], answer[9:]])):
        fake = FakeFireworks()
        fake.text = lambda n: answer
        serve(monkeypatch, handler=fake)
        events = await chat_events(chatter(monkeypatch, *endpoint, Kept()))
        assert errors(events) == [] and shown_text(events) == answer
        assert [e["content"] for e in events if isinstance(e.get("content"), str)] == pieces, endpoint


@pytest.mark.asyncio
async def test_a_providers_own_api_shows_a_call_written_in_content_as_before(monkeypatch):
    """On OpenAI's own API the answer is what the model wrote, as before, in the chat and in the investigation."""
    fake = FakeFireworks(calls_in_content=True)
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, "openai", None, "gpt-4o-mini", Kept()))
    assert errors(events) == [] and shown_text(events) == WRITTEN
    out, _ = await investigate(investigator("openai", None, "gpt-4o-mini"))
    assert out.answer == WRITTEN


@pytest.mark.asyncio
async def test_a_model_that_refuses_tool_choice_is_sent_again_without_it_in_the_investigation_too(monkeypatch, caplog):
    """A model that refuses tool_choice with a 400: the chat sends again without it, as before, and so does each call
    of the investigation's loop, which then answers. Proves: such a model runs alert investigations, at one refused
    request per call. Only Fireworks: which models refuse it and with what words."""
    import logging

    fake = FakeFireworks(no_tool_choice=True)
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    assert errors(events) == [] and "Two clusters" in shown_text(events)
    assert all("tool_choice" not in r for r in fake.requests[1::2])
    logger = logging.getLogger("kubeast.ai")
    logger.addHandler(caplog.handler)
    try:
        out, _ = await investigate(investigator(*ENDPOINT))
    finally:
        logger.removeHandler(caplog.handler)
    assert out.answer.startswith("Two clusters")
    assert [r.get("tool_choice") for r in fake.requests[4:]] == ["auto", None, "auto", None]
    assert {r.getMessage() for r in caplog.records if "refused the call with tool_choice" in r.getMessage()} == {
        f"model {ENDPOINT[2]} refused the call with tool_choice; sending it again without it"}


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,base_url,model", OWN_API)
async def test_a_providers_own_api_drops_tool_choice_only_for_a_refusal_that_names_it(monkeypatch, provider, base_url, model):
    """On a provider's own API the investigation sends the call again without tool_choice only when the 400 names
    tool_choice; any other 400 ends it as before, after one request."""
    other = FakeFireworks()
    other.refuse = lambda body: error(400, "Invalid value for 'stop'.") if "tool_choice" in body else None
    serve(monkeypatch, handler=other)
    with pytest.raises(openai.BadRequestError):
        await investigate(investigator(provider, base_url, model))
    assert len(other.requests) == 1
    named = FakeFireworks(no_tool_choice=True)
    serve(monkeypatch, handler=named)
    out, _ = await investigate(investigator(provider, base_url, model))
    assert out.answer.startswith("Two clusters") and [r.get("tool_choice") for r in named.requests] == ["auto", None, "auto", None]
