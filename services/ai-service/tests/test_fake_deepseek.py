"""DeepSeek's thinking mode against Kubeast's chat, alert investigation, connection test and model list, on a fake
endpoint that enforces the documented rule (tests/provider_fakes.py FakeDeepSeek): with tools in the request, every
earlier assistant message must carry its reasoning_content, or a 400.

Two paths cannot meet that rule with thinking on: the second question of a conversation (the next turn's history holds
no reasoning, by design) and an investigation's step 0 (a message the server made). The tests below hold that each is
refused once, sent again with thinking turned off as DeepSeek documents it, and answered, and that thinking stays on
where every earlier answer carries its reasoning. What only DeepSeek can show: that its API enforces the rule as its
page says (the page mixes "should" and "400"), the refusal's real text (the fake's asks for the field to be "passed
back"; another wording ends as before, with the refusal shown), and how often its models think."""
import pytest

from app.api_public import _list_models, _test_openai_compatible
from tests.provider_fakes import (HISTORY_OF_ONE_TURN, FakeDeepSeek, answered, chat_events, chatter, errors,
                                  investigator, shown_text)
from tests.test_reasoning_text import Kept, investigate, serve

ENDPOINT = ("custom", "https://api.deepseek.com", "deepseek-flash")
THINKING_OFF = {"thinking": {"type": "disabled"}}


@pytest.mark.asyncio
async def test_the_connection_test_and_the_model_list_are_taken(monkeypatch):
    """Proves: the test's one call (a tool, the chat's answer length, no earlier assistant message) meets the rule, and the list
    reads the endpoint's ids. Only DeepSeek: that a key works and which models it lists."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    provider, base_url, model = ENDPOINT
    out = await _test_openai_compatible("k", model, base_url, provider=provider)
    assert out["success"] is True and fake.refused == []
    assert fake.requests[0]["tools"][0]["function"]["name"] == "noop" and fake.requests[0]["max_tokens"] == 4096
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
async def test_the_second_question_is_sent_again_with_thinking_off_and_answered(monkeypatch):
    """The second question: the next turn's history carries the first answer without its reasoning (Kubeast keeps no
    reasoning past its turn) and the chat sends tools, so the first request is refused; it goes again with thinking
    off, and the turn's next request goes with thinking off at once. The answer is shown, the tool ran, nothing of
    the refusal reaches the screen. A first question after that keeps thinking on. Proves: the second question works
    with the documented switch, at one refused request per endpoint and pod."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept(), history=HISTORY_OF_ONE_TURN))
    assert errors(events) == [] and "Two clusters" in shown_text(events)
    assert len(fake.refused) == 1 and len(fake.requests) == 3 and answered(fake, 2) == sorted(fake.made)
    assert [r.get("thinking") for r in fake.requests] == [None, THINKING_OFF["thinking"], THINKING_OFF["thinking"]]
    assert fake.requests[1]["tool_choice"] == "auto"  # the same request again, with thinking off
    events = await chat_events(chatter(monkeypatch, *ENDPOINT, Kept()))
    assert errors(events) == [] and [r.get("thinking") for r in fake.requests[3:]] == [None, None]
    assert len(fake.refused) == 1


@pytest.mark.asyncio
async def test_an_investigations_step_0_is_sent_again_with_thinking_off_and_answered(monkeypatch):
    """An alert investigation's first call carries step 0's reads as an assistant message the server made, with no
    reasoning_content, and tools: it is refused once, sent again with thinking off, and every later call of the
    investigation, which carries that message too, goes with thinking off at once. Proves: an investigation runs on
    DeepSeek's thinking mode at one refused request per endpoint and pod."""
    fake = FakeDeepSeek()
    serve(monkeypatch, handler=fake)
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer == "Two clusters: self and default."
    assert len(fake.refused) == 1 and len(fake.requests) == 3
    [[i]] = fake.lacking
    assert fake.requests[0]["messages"][i]["tool_calls"][0]["id"] == "kstep0001"  # step 0's (openai_compatible.sent)
    assert [r.get("thinking") for r in fake.requests] == [None, THINKING_OFF["thinking"], THINKING_OFF["thinking"]]
    out, _ = await investigate(investigator(*ENDPOINT))
    assert out.answer.startswith("Two clusters") and len(fake.refused) == 1 and len(fake.requests) == 5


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
