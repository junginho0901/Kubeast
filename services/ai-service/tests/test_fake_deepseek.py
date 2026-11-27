"""DeepSeek's thinking mode against Kubeast's chat, alert investigation, connection test and model list, on a fake
endpoint that enforces the documented rule (tests/provider_fakes.py FakeDeepSeek): with tools in the request, every
earlier assistant message must carry its reasoning_content, or a 400.

Two tests below pin what Kubeast does today where it does not meet that rule: the second question of a conversation
(the next turn's history holds no reasoning, by design) and an investigation's step 0 (a message the server made). They
pass while the gap is there and fail once it is closed. What only DeepSeek can show: that its API enforces the rule as
its page says (the page mixes "should" and "400"), the refusal's real text, and how often its models think."""
import openai
import pytest

from app.api_public import _list_models, _test_openai_compatible
from tests.provider_fakes import (HISTORY_OF_ONE_TURN, FakeDeepSeek, answered, chat_events, chatter, errors,
                                  investigator, shown_text)
from tests.test_reasoning_text import Kept, investigate, serve

ENDPOINT = ("custom", "https://api.deepseek.com", "deepseek-flash")
THINKING_OFF = {"thinking": {"type": "disabled"}}


@pytest.mark.asyncio
async def test_the_connection_test_and_the_model_list_are_taken(monkeypatch):
    """Proves: the test's one call (a tool, max_tokens 5, no earlier assistant message) meets the rule, and the list
    reads the endpoint's ids. Only DeepSeek: that a key works and which models it lists."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    provider, base_url, model = ENDPOINT
    out = await _test_openai_compatible("k", model, base_url, provider=provider)
    assert out["success"] is True and fake.refused == []
    assert fake.requests[0]["tools"][0]["function"]["name"] == "noop" and fake.requests[0]["max_tokens"] == 5
    assert await _list_models(provider, "k", base_url, True) == [{"name": "deepseek-flash"}, {"name": "deepseek-v4-pro"}]


@pytest.mark.asyncio
async def test_a_first_question_with_a_tool_call_meets_the_rule(monkeypatch):
    """The first question of a conversation: the call's reasoning_content goes back on its assistant message in the
    loop's next request and the tool's result with it, so nothing is refused and the answer is shown. Proves: the tool
    loop's handling meets the documented rule within a turn. Only DeepSeek: the rule itself."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    service = chatter(monkeypatch, *ENDPOINT, Kept())
    events = await chat_events(service)
    assert errors(events) == [] and fake.refused == []
    assert len(fake.requests) == 2 and answered(fake, 1) == sorted(fake.made)
    [step] = [m for m in fake.requests[1]["messages"] if m.get("tool_calls")]
    assert step["reasoning_content"] == "Answer 1: the clusters tool reads them."
    assert "Two clusters" in shown_text(events) and "the clusters tool reads them" not in shown_text(events)


@pytest.mark.asyncio
async def test_today_the_second_question_with_thinking_on_meets_the_documented_400(monkeypatch):
    """The second question: the next turn's history carries the first answer without its reasoning (Kubeast keeps no
    reasoning past its turn), the chat sends tools, so under the rule both of its tries are refused and the screen
    shows the model's refusal. Proves: where the gap is and that it ends as a shown refusal, not a crash."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept(), history=HISTORY_OF_ONE_TURN))
    [shown] = errors(events)
    assert FakeDeepSeek.MISSING in shown
    assert len(fake.refused) == 2 and len(fake.requests) == 2  # with tool_choice and stream_options, then without
    for request, lacking in zip(fake.requests, fake.lacking):
        assert [request["messages"][i]["content"] for i in lacking] == ["Two clusters: self and default."]


@pytest.mark.asyncio
async def test_today_an_investigations_step_0_meets_the_documented_400(monkeypatch):
    """An alert investigation's first call carries step 0's reads as an assistant message the server made, with no
    reasoning_content, and tools: under the rule it is refused and the investigation ends with the 400. Proves: where
    the gap is."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    with pytest.raises(openai.BadRequestError) as refused:
        await investigate(investigator(*ENDPOINT))
    assert refused.value.status_code == 400 and len(fake.requests) == 1
    [[i]] = fake.lacking
    assert fake.requests[0]["messages"][i]["tool_calls"][0]["id"] == "kubeast_step0_1"


@pytest.mark.asyncio
async def test_thinking_turned_off_in_the_options_takes_the_second_question_and_step_0(monkeypatch):
    """The documented switch {"thinking": {"type": "disabled"}} in the model setting's options goes into every request
    body (extra_body), answers carry no reasoning and nothing is refused, in the chat's second question and in an
    investigation. Proves: the way around the gap today. Only DeepSeek: that it switches thinking off."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    service = chatter(monkeypatch, *ENDPOINT, Kept(), history=HISTORY_OF_ONE_TURN, options=THINKING_OFF)
    events = await chat_events(service)
    assert errors(events) == [] and "Two clusters" in shown_text(events) and len(answered(fake, 1)) == 1
    out, _ = await investigate(investigator(*ENDPOINT, options=THINKING_OFF))
    assert out.answer == "Two clusters: self and default."
    assert fake.refused == [] and len(fake.requests) == 4
    assert all(r["thinking"] == {"type": "disabled"} for r in fake.requests)
    assert not any("reasoning_content" in m for r in fake.requests for m in r["messages"])
