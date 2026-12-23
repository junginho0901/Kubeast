"""OpenAI's models that take function tools only in the Responses API (openai_responses.only_here) are called there, at
OpenAI's own address, behind the chat.completions interface: what is sent, what comes back whole or streamed, the kept
output of the call a tool result answers, and the errors."""
import json

import httpx
import openai
import pytest

from app import api_public
from app.services import openai_responses
from app.services.openai_responses import REASONING_HEADROOM, only_here
from app.services.provider_adapter import ProviderAdapter

MODEL = "gpt-6.2-sol"
TOOLS = [{"type": "function", "function": {"name": "k8s_get_events", "description": "events",
                                           "parameters": {"type": "object", "properties": {"namespace": {"type": "string"}}}}}]
MSG = [{"role": "system", "content": "be short"}, {"role": "user", "content": "why?"}]
REASONING = {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "gAAA"}
CALL = {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "k8s_get_events",
        "arguments": '{"namespace":"shop"}', "status": "completed"}
TEXT = {"type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
        "content": [{"type": "output_text", "text": "OOMKilled", "annotations": []}]}


def response(output, status="completed", **more):
    return {"id": "resp_1", "object": "response", "created_at": 1, "model": MODEL, "status": status, "output": output,
            "parallel_tool_calls": True, "tool_choice": "auto", "tools": [], "error": None, "incomplete_details": None,
            "usage": {"input_tokens": 9, "output_tokens": 4, "total_tokens": 13,
                      "input_tokens_details": {"cached_tokens": 3}, "output_tokens_details": {"reasoning_tokens": 2}}, **more}


def serve(monkeypatch, *answers):
    """Fake endpoint giving the answers in turn (a dict, a list of stream events or a Response); returns (path, body)s."""
    seen, left = [], list(answers)

    def handler(request):
        seen.append((request.url.path, json.loads(request.content)))
        answer = left.pop(0)
        if isinstance(answer, list):
            text = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in answer)
            return httpx.Response(200, text=text, headers={"content-type": "text/event-stream"})
        return answer if isinstance(answer, httpx.Response) else httpx.Response(200, json=answer)

    class Fake(httpx.AsyncClient):
        def __init__(self, **_kw):
            super().__init__(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(httpx, "AsyncClient", Fake)
    return seen


def adapter(model=MODEL, **kw):
    return ProviderAdapter(provider="openai", model=model, api_key="k", **kw)


@pytest.mark.parametrize("provider,base,model,there", [
    ("openai", "", "gpt-6-astra", True), ("openai", "https://api.openai.com/v1", "gpt-6.1-sol", True),
    ("openai", "https://eu.api.openai.com/v1", "gpt-6.2-astra", True), ("openai", "", "gpt-6.3-astra-2026-12-01", True),
    ("openai", "", "gpt-6-sol", False), ("openai", "", "gpt-6.1-terra", False), ("openai", "", "gpt-6-astral", False),
    ("openai", "", "gpt-6.1-astra", False),
    ("openai", "https://litellm.internal/v1", "gpt-6-astra", False),
    ("openai", "https://api.openai.com.evil.test/v1", "gpt-6-astra", False),
    ("azure", "https://res.openai.azure.com/openai/v1/", "gpt-6-astra", False), ("custom", "", "gpt-6-astra", False),
    ("openai", "", None, False)])
def test_only_those_models_at_openais_own_address_go_there(provider, base, model, there):
    assert only_here(provider, base, model) is there


@pytest.mark.asyncio
async def test_a_call_goes_as_a_responses_request_that_stores_nothing(monkeypatch):
    seen = serve(monkeypatch, response([REASONING, CALL]))
    out = await adapter(options={"tool_result_chars": 9000}).chat.completions.create(
        model=MODEL, messages=MSG, tools=TOOLS, tool_choice="auto", temperature=0.7, max_tokens=800)
    (path, body), = seen
    assert path == "/v1/responses" and body["store"] is False
    assert body["input"] == MSG
    assert body["tools"] == [{"type": "function", "name": "k8s_get_events", "description": "events", "strict": False,
                              "parameters": TOOLS[0]["function"]["parameters"]}]
    assert body["tool_choice"] == "auto" and body["max_output_tokens"] == 800 + REASONING_HEADROOM
    assert not {"temperature", "messages", "max_tokens", "reasoning", "tool_result_chars"} & set(body)
    choice = out.choices[0]
    assert choice.finish_reason == "tool_calls" and choice.message.content == ""
    assert [(c.id, c.function.name, c.function.arguments) for c in choice.message.tool_calls] == [
        ("call_1", "k8s_get_events", '{"namespace":"shop"}')]
    assert (out.usage.prompt_tokens, out.usage.completion_tokens, out.usage.prompt_tokens_details.cached_tokens) == (9, 4, 3)


def history(call_id="call_1"):
    return MSG + [{"role": "assistant", "content": "looking", "tool_calls": [
        {"id": call_id, "type": "function", "function": {"name": "k8s_get_events", "arguments": '{"namespace":"shop"}'}}]},
        {"role": "tool", "tool_call_id": call_id, "content": "OOMKilled"}]


@pytest.mark.asyncio
async def test_the_answer_a_tool_result_belongs_to_goes_back_whole_with_its_reasoning(monkeypatch):
    seen = serve(monkeypatch, response([REASONING, CALL]), response([TEXT]))
    a = adapter()
    await a.chat.completions.create(model=MODEL, messages=MSG, tools=TOOLS)
    out = await a.chat.completions.create(model=MODEL, messages=history(), tools=TOOLS)
    sent = seen[1][1]["input"]
    assert [i.get("type") for i in sent[2:]] == ["reasoning", "function_call", "function_call_output"]
    assert sent[2]["encrypted_content"] == "gAAA" and sent[4] == {
        "type": "function_call_output", "call_id": "call_1", "output": "OOMKilled"}
    assert out.choices[0].message.content == "OOMKilled" and out.choices[0].message.tool_calls is None
    assert out.choices[0].finish_reason == "stop"


@pytest.mark.asyncio
async def test_a_call_another_model_or_pod_made_goes_as_its_text_and_call(monkeypatch):
    seen = serve(monkeypatch, response([TEXT]))
    await adapter().chat.completions.create(model=MODEL, messages=history("kstep0001"), tools=TOOLS)
    assert seen[0][1]["input"][2:] == [
        {"role": "assistant", "content": "looking"},
        {"type": "function_call", "call_id": "kstep0001", "name": "k8s_get_events", "arguments": '{"namespace":"shop"}'},
        {"type": "function_call_output", "call_id": "kstep0001", "output": "OOMKilled"}]


@pytest.mark.asyncio
async def test_no_more_answers_are_kept_than_the_limit(monkeypatch):
    monkeypatch.setattr(openai_responses, "OUTPUTS_KEPT", 1)
    seen = serve(monkeypatch, response([REASONING, CALL]), response([REASONING, dict(CALL, call_id="call_2")]), response([TEXT]))
    a = adapter()
    for messages in (MSG, MSG, history()):
        await a.chat.completions.create(model=MODEL, messages=messages, tools=TOOLS)
    assert "reasoning" not in [i.get("type") for i in seen[2][1]["input"]]


@pytest.mark.asyncio
async def test_an_image_and_a_set_effort_go_in_the_responses_form(monkeypatch):
    seen = serve(monkeypatch, response([TEXT]))
    content = [{"type": "text", "text": "what is this"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA"}}]
    await adapter(options={"reasoning_effort": "low"}).chat.completions.create(
        model=MODEL, messages=[{"role": "user", "content": content}])
    body = seen[0][1]
    assert body["input"][0]["content"] == [{"type": "input_text", "text": "what is this"},
                                           {"type": "input_image", "image_url": "data:image/png;base64,AA", "detail": "auto"}]
    assert body["reasoning"] == {"effort": "low"} and "tools" not in body


def events(*output, end="response.completed", **more):
    out = []
    for n, item in enumerate(output):
        out.append({"type": "response.output_item.added", "output_index": n, "item": dict(item, arguments="") if item is CALL else item})
        if item is CALL:
            for part in ('{"namespace"', ':"shop"}'):
                out.append({"type": "response.function_call_arguments.delta", "output_index": n, "item_id": "fc_1", "delta": part})
        if item is TEXT:
            for part in ("OOM", "Killed"):
                out.append({"type": "response.output_text.delta", "output_index": n, "content_index": 0, "item_id": "msg_1",
                            "delta": part, "logprobs": []})
        out.append({"type": "response.output_item.done", "output_index": n, "item": item})
    out.append({"type": end, "response": response(list(output), end.split(".")[1], **more)})
    return [dict(e, sequence_number=n) for n, e in enumerate(out)]


async def read(a, messages):
    text, args, ids, finish, usage = "", "", [], None, None
    async for c in await a.chat.completions.create(model=MODEL, messages=messages, tools=TOOLS, stream=True,
                                                   stream_options={"include_usage": True}):
        usage = c.usage or usage
        for ch in c.choices:
            text += ch.delta.content or ""
            finish = ch.finish_reason or finish
            for t in ch.delta.tool_calls or []:
                assert t.index == 0
                ids += [t.id] if t.id else []
                args += t.function.arguments
    return text, ids, args, finish, usage and usage.total_tokens


@pytest.mark.asyncio
async def test_a_streamed_call_and_answer_read_as_chat_chunks(monkeypatch):
    seen = serve(monkeypatch, events(REASONING, CALL), events(TEXT))
    a = adapter()
    assert await read(a, MSG) == ("", ["call_1"], '{"namespace":"shop"}', "tool_calls", 13)
    assert await read(a, history()) == ("OOMKilled", [], "", "stop", 13)
    assert seen[1][1]["stream"] is True and seen[1][1]["input"][2]["encrypted_content"] == "gAAA"


@pytest.mark.asyncio
@pytest.mark.parametrize("reason,finish", [("max_output_tokens", "length"), ("content_filter", "content_filter")])
async def test_an_answer_cut_short_says_why(monkeypatch, reason, finish):
    cut = {"incomplete_details": {"reason": reason}}
    serve(monkeypatch, response([TEXT], "incomplete", **cut), events(TEXT, end="response.incomplete", **cut))
    out = await adapter().chat.completions.create(model=MODEL, messages=MSG)
    assert out.choices[0].finish_reason == finish
    assert (await read(adapter(), MSG))[3] == finish


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [
    events(TEXT, end="response.failed", error={"code": "server_error", "message": "it broke"}),
    [{"type": "error", "code": "server_error", "message": "it broke", "param": None, "sequence_number": 0}],
    events(TEXT)[:-1]], ids=["failed", "error-event", "cut-connection"])
async def test_a_stream_that_does_not_end_well_is_an_error(monkeypatch, answer):
    serve(monkeypatch, answer)
    with pytest.raises(openai.APIError, match="it broke|closed before"):
        await read(adapter(), MSG)


@pytest.mark.asyncio
async def test_a_server_error_in_an_answer_counts_as_the_model_not_answering(monkeypatch):
    from app.services.ai import model_errors

    serve(monkeypatch, response([], "failed", error={"code": "server_error", "message": "it broke"}))
    with pytest.raises(openai.APIError) as e:
        await adapter().chat.completions.create(model=MODEL, messages=MSG)
    assert model_errors.classify(e.value).kind == model_errors.UNAVAILABLE


@pytest.mark.asyncio
async def test_a_failed_response_and_a_refused_request_are_errors(monkeypatch):
    serve(monkeypatch, response([], "failed", error={"code": "server_error", "message": "it broke"}),
          httpx.Response(400, json={"error": {"message": "no such model", "type": "invalid_request_error"}}))
    with pytest.raises(openai.APIError, match="it broke"):
        await adapter().chat.completions.create(model=MODEL, messages=MSG)
    with pytest.raises(openai.BadRequestError, match="no such model"):
        await adapter().chat.completions.create(model=MODEL, messages=MSG)


@pytest.mark.asyncio
async def test_the_connection_test_goes_the_same_way(monkeypatch):
    seen = serve(monkeypatch, response([TEXT]))
    out = await api_public._test_model_connection({"provider": "openai", "model": MODEL, "api_key": "sk-test-1"})
    assert out["success"] is True and seen[0][0] == "/v1/responses" and seen[0][1]["tools"][0]["name"] == "noop"
