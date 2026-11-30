"""Mistral AI against Kubeast's chat, alert investigation, connection test and model list, on a fake endpoint
(tests/provider_fakes.py FakeMistral) with each reading of what Mistral's documentation leaves open: tool-call ids,
empty assistant content, refusals of fields as 422, and a thinking model's content as a list of chunks.

Tests named "today" pin what Kubeast does under a reading it does not meet; they pass while that holds. What only
Mistral can show: which of these readings its API holds to now, the real refusals, and which models stream chunks."""
import openai
import pytest

from app.api_public import _list_models, _test_openai_compatible
from tests.provider_fakes import FakeMistral, answered, chat_events, chatter, errors, investigator, shown_text
from tests.test_reasoning_text import Kept, investigate, serve

ENDPOINT = ("custom", "https://api.mistral.ai/v1", "mistral-small-latest")


@pytest.mark.asyncio
async def test_as_the_reference_reads_the_chat_and_the_investigation_are_taken(monkeypatch):
    """With the reference's rules (no id rule, "" content taken, unknown fields ignored): the chat sends the call's id
    back as Mistral gave it, in the assistant message and the tool message (which names the tool, as Mistral's example
    does), and the investigation with step 0 (tool messages without `name`) runs. Proves: the request and message
    forms. Only Mistral: that its API takes them, the investigation's tool messages without `name` too."""
    fake = FakeMistral()
    serve(monkeypatch, handler=fake)
    service = chatter(monkeypatch, *ENDPOINT, Kept())
    events = await chat_events(service)
    assert errors(events) == [] and "Two clusters" in shown_text(events)
    [cid] = fake.made
    assert answered(fake, 1) == [cid]
    messages = fake.requests[1]["messages"]
    assert [c["id"] for m in messages for c in m.get("tool_calls") or []] == [cid]
    # the chat's tool message names its tool, as Mistral's function-calling example does; the investigation's does not
    assert [(m["tool_call_id"], m.get("name")) for m in messages if m["role"] == "tool"] == [(cid, "list_clusters")]
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer == "Two clusters: self and default." and fake.refused == []


@pytest.mark.asyncio
async def test_a_422_for_stream_options_is_sent_again_without_it_by_the_chat(monkeypatch):
    """With fields the reference does not name refused as 422: each of the chat's model calls first sends
    stream_options and is refused, and its retry without stream_options and tool_choice is taken (the chat does not
    remember the refusal: one refused request per call); the investigation sends neither and the connection test only
    named fields. Proves: Kubeast reaches such an endpoint either way, at one extra request per chat call. Only
    Mistral: whether it refuses stream_options at all."""
    fake = FakeMistral(fields="422")
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    assert errors(events) == [] and "Two clusters" in shown_text(events)
    assert [status for status, _ in fake.refused] == [422, 422] and all("stream_options" in text for _, text in fake.refused)
    assert len(fake.requests) == 4
    for retry in (fake.requests[1], fake.requests[3]):
        assert "stream_options" not in retry and "tool_choice" not in retry
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer.startswith("Two clusters")
    assert (await _test_openai_compatible("k", ENDPOINT[2], ENDPOINT[1], provider="custom"))["success"] is True
    assert await _list_models("custom", "k", ENDPOINT[1], True) == [{"name": "magistral-small-latest"}, {"name": "mistral-small-latest"}]
    assert len(fake.refused) == 2


@pytest.mark.asyncio
async def test_today_a_422_naming_an_option_is_not_left_out(monkeypatch):
    """An option of the model setting Mistral does not take (logit_bias): refused with 400 and its param, Kubeast
    leaves it out and sends again; refused with 422, as a schema check answers, the investigation ends with the 422.
    Proves: the 400/422 difference where it matters. Only Mistral: which status it uses."""
    options = {"logit_bias": {"1": -100}}
    as_400 = FakeMistral()
    as_400.refuse = lambda body: (openai_400("logit_bias") if "logit_bias" in body else None)
    serve(monkeypatch, handler=as_400)
    out, _ = await investigate(investigator(*ENDPOINT, options=options))
    assert out.answer.startswith("Two clusters") and len(as_400.requests) == 3 and "logit_bias" not in as_400.requests[1]

    as_422 = FakeMistral(fields="422")
    serve(monkeypatch, handler=as_422)
    with pytest.raises(openai.UnprocessableEntityError):
        await investigate(investigator(*ENDPOINT, options=options))
    assert len(as_422.requests) == 1 and "logit_bias" in as_422.refused[0][1]


def openai_400(param):
    import httpx
    return httpx.Response(400, json={"error": {"message": f"Unsupported parameter: '{param}'", "type": "invalid_request_error", "param": param, "code": None}})


@pytest.mark.asyncio
async def test_today_step_0s_ids_are_refused_where_ids_must_be_nine_letters_and_digits(monkeypatch):
    """Where ids must be nine letters and digits (as older Mistral checked): the chat, which sends back Mistral's own
    ids, is taken; an investigation's first call carries step 0's `kubeast_step0_1` and ends with the 400. Proves:
    which path such a rule would stop. Only Mistral: whether it checks ids today."""
    fake = FakeMistral(ids="nine")
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    assert errors(events) == []
    with pytest.raises(openai.BadRequestError):
        await investigate(investigator(*ENDPOINT))
    [(status, text)] = fake.refused
    assert status == 400 and "Tool call id was kubeast_step0_1 but must be a-z, A-Z, 0-9, with a length of 9." in text


@pytest.mark.asyncio
async def test_empty_assistant_content_under_each_reading(monkeypatch):
    """LiteLLM's reading ("" refused only where a message holds no tool call): Kubeast sends "" only beside tool calls
    (the investigation) and null in the chat, so both are taken. The strictest reading ("" refused anywhere): the chat
    is taken, the investigation's first call, step 0's message with "", ends with the 400. Proves: where Kubeast sends
    "" and null. Only Mistral: which reading holds."""
    lenient = FakeMistral(empty_content="refused_without_calls")
    serve(monkeypatch, handler=lenient)
    assert errors(await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))) == []
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer.startswith("Two clusters") and lenient.refused == []
    [chat_step] = [m for m in lenient.requests[1]["messages"] if m.get("tool_calls")]
    assert chat_step["content"] is None

    strict = FakeMistral(empty_content="refused")
    serve(monkeypatch, handler=strict)
    assert errors(await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))) == []
    with pytest.raises(openai.BadRequestError):
        await investigate(investigator(*ENDPOINT))
    assert len(strict.refused) == 1


@pytest.mark.asyncio
async def test_today_a_thinking_models_chunked_content_ends_the_turn_with_an_error(monkeypatch):
    """A thinking model whose content comes as a list of chunks (a thinking chunk, then text): the chat adds the
    stream's content as text and ends the turn with a shown error, with none of the thinking on screen; the
    investigation's last answer is read as text and fails too. Proves: the gap and that the chat ends it as an error.
    Only Mistral: which models answer so and the chunks' exact form."""
    fake = FakeMistral(chunks=True)
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    [shown] = errors(events)
    assert "list" in shown and "The tool said two" not in shown_text(events)
    with pytest.raises(AttributeError):
        await investigate(investigator(*ENDPOINT))
