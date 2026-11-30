"""Mistral AI against Kubeast's chat, alert investigation, connection test and model list, on a fake endpoint
(tests/provider_fakes.py FakeMistral) with each reading of what Mistral's documentation leaves open: tool-call ids,
empty assistant content, refusals of fields as 422, and a thinking model's content as a list of chunks.

Kubeast meets each reading: a 422 that names an option is read as a 400 is, the calls the server made get ids of nine
letters and digits on such an endpoint, an assistant message with calls and no text has content null, and a list of
chunks is read for its text. What only Mistral can show: which of these readings its API holds to now, the real
refusals (the 422's form here is the fake's), and which models stream chunks."""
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
async def test_a_422_naming_an_option_is_left_out_as_a_400_is(monkeypatch):
    """An option of the model setting Mistral does not take (logit_bias): refused with 400 and its param, or with 422
    as a schema check answers (detail[].loc), Kubeast leaves it out, sends again and leaves it out of the later calls,
    in the investigation and in the connection test. Proves: either status takes the same path. Only Mistral: which
    status it uses and the 422's real form."""
    options = {"logit_bias": {"1": -100}}
    as_400 = FakeMistral()
    as_400.refuse = lambda body: (openai_400("logit_bias") if "logit_bias" in body else None)
    serve(monkeypatch, handler=as_400)
    out, _ = await investigate(investigator(*ENDPOINT, options=options))
    assert out.answer.startswith("Two clusters") and len(as_400.requests) == 3 and "logit_bias" not in as_400.requests[1]

    as_422 = FakeMistral(fields="422")
    serve(monkeypatch, handler=as_422)
    out, _ = await investigate(investigator(*ENDPOINT, options=options))
    assert out.answer.startswith("Two clusters") and len(as_422.requests) == 3
    assert [status for status, _ in as_422.refused] == [422] and "logit_bias" in as_422.refused[0][1]
    assert "logit_bias" in as_422.requests[0] and not any("logit_bias" in r for r in as_422.requests[1:])

    serve(monkeypatch, handler=as_422)
    test = await _test_openai_compatible("k", ENDPOINT[2], ENDPOINT[1], provider="custom", options=options, compatible=True)
    assert test["success"] is True and [status for status, _ in as_422.refused] == [422, 422]


def openai_400(param):
    import httpx
    return httpx.Response(400, json={"error": {"message": f"Unsupported parameter: '{param}'", "type": "invalid_request_error", "param": param, "code": None}})


@pytest.mark.asyncio
async def test_step_0s_ids_meet_a_rule_of_nine_letters_and_digits(monkeypatch):
    """Where ids must be nine letters and digits (as older Mistral checked): the chat, which sends back Mistral's own
    ids, is taken; an investigation's first call carries step 0's call as `kstep0001` in the call and in its tool
    message, and is taken too, while the loop's own messages keep `kubeast_step0_1`. Proves: such a rule stops no path.
    Only Mistral: whether it checks ids today."""
    fake = FakeMistral(ids="nine")
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    assert errors(events) == []
    out, messages = await investigate(investigator(*ENDPOINT))
    assert out.answer.startswith("Two clusters") and fake.refused == []
    first = fake.requests[2]["messages"]
    assert [c["id"] for m in first for c in m.get("tool_calls") or []] == ["kstep0001"]
    assert [m["tool_call_id"] for m in first if m["role"] == "tool"] == ["kstep0001"]
    assert messages[2]["tool_calls"][0]["id"] == "kubeast_step0_1" and messages[3]["tool_call_id"] == "kubeast_step0_1"


@pytest.mark.asyncio
async def test_empty_assistant_content_under_each_reading(monkeypatch):
    """Kubeast sends null, not "", beside tool calls on such an endpoint: in the chat and in the investigation, step 0's
    message too. So LiteLLM's reading ("" refused only where a message holds no tool call) and the strictest ("" refused
    anywhere) take both. Proves: no assistant message with "" reaches the endpoint. Only Mistral: which reading holds."""
    for reading in ("refused_without_calls", "refused"):
        fake = FakeMistral(empty_content=reading)
        serve(monkeypatch, handler=fake)
        assert errors(await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))) == []
        out, _ = await investigate(investigator(*ENDPOINT))
        assert out.answer.startswith("Two clusters") and fake.refused == []
        steps = [m for r in fake.requests for m in r["messages"] if m.get("tool_calls")]
        # the chat's step; step 0's in both investigation requests and the model's step in the second
        assert len(steps) == 4 and all(m["content"] is None for m in steps)


@pytest.mark.asyncio
async def test_a_thinking_models_chunked_content_is_read_as_its_text(monkeypatch):
    """A thinking model whose content comes as a list of chunks (a thinking chunk, then text): the chat shows the text
    chunks and none of the thinking, and saves the text; the investigation's answer is the text. Proves: such a model
    answers in both. Only Mistral: which models answer so and the chunks' exact form."""
    fake = FakeMistral(chunks=True)
    serve(monkeypatch, handler=fake)
    kept = Kept()
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, kept))
    assert errors(events) == [] and shown_text(events).endswith("Two clusters: self and default.")
    assert "The tool said two" not in shown_text(events) and "The tool said two" not in str(kept.saved)
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer == "Two clusters: self and default."
