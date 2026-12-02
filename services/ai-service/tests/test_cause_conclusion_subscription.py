"""A Claude subscription chosen for the cause conclusion (model_uses.CAUSE_CONCLUSION; the AI quality plan's candidate D):
Claude Code reads no tool result it did not call itself, so the chosen subscription writes in one plain completion of
Claude Code, from the reading model's messages with each call taken out and its result between tool_turn.tool_results_text's
markers in front of the loop's last instruction (cause_conclusion.for_subscription), as a subscription's closing call has
them; in the lane of its caller. A run that fails, is busy or answers nothing keeps the reading model's answer, and the
record and the tokens are as for any chosen model. No choice, or a chosen API-key model, is as it was
(test_cause_conclusion.py, test_cause_mode_subscription.py)."""
import json
from types import SimpleNamespace

import pytest

from app.services import claude_code
from app.services.ai import cause_conclusion, chat_steps, tool_turn
from tests import claude_code_fake as fake
from tests.test_cause_conclusion import QUESTION, READ, _investigation, chat, complete, kept, shown
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

WRITTEN = "The upstream DNS server is not reachable from the cluster."


def done(text, prompt=900):
    return claude_code.Completion(text=text, usage=claude_code.usage_of(
        {"input_tokens": prompt, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "output_tokens": 50}))


class Sub:
    """The service of a Claude subscription chosen for the conclusion: its plain completions stood in, each request and lane
    kept as {"messages", "lane"}."""
    provider, model, options = "claude-code", "claude-sonnet-5-5", None

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []
        self.client = SimpleNamespace(claude_code=self, chat=SimpleNamespace(completions=self))

    async def complete(self, messages, *, lane="chat"):
        self.calls.append({"messages": json.loads(json.dumps(messages, default=str)), "lane": lane})
        reply = self.replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        return reply

    async def create(self, **kw):
        raise AssertionError("a subscription's conclusion is one plain completion of Claude Code, not a chat call")

    def resolver(self, name="sub"):
        async def resolve():
            return cause_conclusion.Choice(name, self)
        return resolve


LOGS_CALL = {"id": "c1", "type": "function", "function": {"name": "k8s_get_pod_logs", "arguments": '{"pod_name": "coredns-1"}'}}


def test_the_calls_leave_the_messages_and_their_results_go_between_markers_before_the_last_instruction(monkeypatch):
    monkeypatch.delenv("AI_TOOL_RESULTS_JSON", raising=False)
    closing = chat_steps.final_message(QUESTION)
    note = {"role": "user", "content": "Before you answer: read the logs."}
    sent = [{"role": "system", "content": "rules"}, {"role": "user", "content": QUESTION},
            {"role": "assistant", "content": "Let me look.", "tool_calls": [LOGS_CALL]},
            {"role": "tool", "tool_call_id": "c1", "name": "k8s_get_pod_logs", "content": "[call 1]\nno upstream"},
            {"role": "assistant", "content": None, "tool_calls": [dict(LOGS_CALL, id="c2")]},
            {"role": "tool", "tool_call_id": "c2", "content": "[call 2]\nstill no upstream"},
            note, {"role": "user", "content": closing}]
    results = [tool_turn.result_text("k8s_get_pod_logs", {"pod_name": "coredns-1"}, "[call 1]\nno upstream"),
               tool_turn.result_text("k8s_get_pod_logs", {"pod_name": "coredns-1"}, "[call 2]\nstill no upstream")]
    assert cause_conclusion.for_subscription(sent) == [
        sent[0], sent[1], {"role": "assistant", "content": "Let me look."}, note,
        {"role": "user", "content": tool_turn.tool_results_text(results) + "\n\n" + closing}]
    # with ai.toolResultsJSON each result is the object the model read, as it was
    monkeypatch.setenv("AI_TOOL_RESULTS_JSON", "true")
    assert cause_conclusion.for_subscription(sent)[-1]["content"] == (
        tool_turn.tool_results_text(["[call 1]\nno upstream", "[call 2]\nstill no upstream"]) + "\n\n" + closing)
    # the server's own reads (the brief, step 0), whose tool messages name no tool, by their call's id
    monkeypatch.setenv("AI_TOOL_RESULTS_JSON", "false")
    brief = tool_turn.server_calls(SimpleNamespace(options=None), [("issues", {"namespace": "ns-1"}, "[call 0]\n{}")])
    out = cause_conclusion.for_subscription([sent[1], *brief, {"role": "user", "content": closing}])
    assert out == [sent[1], {"role": "user", "content": tool_turn.tool_results_text(
        [tool_turn.result_text("issues", {"namespace": "ns-1"}, "[call 0]\n{}")]) + "\n\n" + closing}]
    # a request with no call (a subscription's own turn: its results are in it already) is as it was
    plain = [sent[1], {"role": "user", "content": "results\n\n" + closing}]
    assert cause_conclusion.for_subscription(plain) == plain


@pytest.mark.asyncio
async def test_a_chosen_subscription_writes_the_chats_answer_from_the_results_between_markers(monkeypatch):
    sub = Sub(done(WRITTEN))
    events, saved, sent, rows = await chat(monkeypatch, READ, resolver=sub.resolver())
    (call,) = sub.calls
    assert call["lane"] == "chat"
    expected = cause_conclusion.for_subscription(sent[-1]["messages"] + [{"role": "user", "content": chat_steps.final_message(QUESTION)}])
    assert call["messages"] == json.loads(json.dumps(expected, default=str))
    assert not any(m["role"] == "tool" or m.get("tool_calls") for m in call["messages"])
    last = call["messages"][-1]["content"]
    assert last.startswith("Tool results so far") and "no upstream" in last and last.endswith(chat_steps.final_message(QUESTION))
    assert "The reading model's answer." not in json.dumps(call)
    assert shown(events) == WRITTEN and kept(saved)["content"].endswith(WRITTEN)
    record = kept(saved)["usage"]["cause_conclusion"]
    assert {k: record[k] for k in ("config", "wrote", "provider", "model", "finish_reason")} == {
        "config": "sub", "wrote": "conclusion", "provider": "claude-code", "model": "claude-sonnet-5-5", "finish_reason": "stop"}
    assert record["tokens"]["conclusion"]["provider"] == "claude-code" and record["tokens"]["conclusion"]["model_calls"] == 1
    assert record["tokens"]["conclusion"]["prompt_tokens"] == 900 and complete(rows)["cause_conclusion"] == record


@pytest.mark.asyncio
@pytest.mark.parametrize("reply, fallback", [(claude_code.ClaudeCodeBusy(), "failed"),
                                             (claude_code.ClaudeCodeError("Claude Code (HTTP 429): usage limit"), "failed"),
                                             (done("   "), "empty")])
async def test_a_subscription_that_cannot_write_keeps_the_reading_models_answer(monkeypatch, reply, fallback):
    sub = Sub(reply)
    events, saved, _, _ = await chat(monkeypatch, READ, resolver=sub.resolver())
    assert len(sub.calls) == 1 and shown(events) == "The reading model's answer."
    record = kept(saved)["usage"]["cause_conclusion"]
    assert (record["wrote"], record["fallback"], record["model"]) == ("gathering", fallback, "claude-haiku-5-5")


@pytest.mark.asyncio
async def test_a_failed_run_counts_its_tokens_as_the_chosen_models(monkeypatch):
    failed = claude_code.ClaudeCodeError("Claude Code (HTTP 400): refused")
    failed.run_usage, failed.run_calls = done("").usage, 2  # what claude_code._with_spent puts on a failed run's error
    sub = Sub(failed)
    events, saved, _, rows = await chat(monkeypatch, READ, resolver=sub.resolver())
    assert shown(events) == "The reading model's answer."
    record = kept(saved)["usage"]["cause_conclusion"]
    assert (record["wrote"], record["fallback"]) == ("gathering", "failed")
    assert (record["tokens"]["conclusion"]["prompt_tokens"], record["tokens"]["conclusion"]["model_calls"]) == (900, 2)
    assert complete(rows)["cause_conclusion"] == record


@pytest.mark.asyncio
async def test_claude_code_gets_it_as_one_run_without_tools(monkeypatch, slots_db):
    sdk = fake.install(monkeypatch, [fake.Response(WRITTEN), fake.Result(result=WRITTEN, stop_reason="end_turn")])
    real = claude_code.ClaudeCodeChat(model="claude-sonnet-5-5", token="t")
    chosen = SimpleNamespace(provider="claude-code", model="claude-sonnet-5-5", options=None,
                             client=SimpleNamespace(claude_code=real, chat=real.chat))

    async def resolve():
        return cause_conclusion.Choice("sub", chosen)

    events, _, _, _ = await chat(monkeypatch, READ, resolver=resolve)
    (run,) = fake.options_of(sdk)
    assert run["servers"] == {} and run["options"]["allowed_tools"] == [] and run["options"]["model"] == "claude-sonnet-5-5"
    request = run["prompt"].split("\nCurrent request:\n", 1)[1]
    assert request.startswith("Tool results so far") and "<<<RESULTS\n| k8s_get_pod_logs " in request
    assert request.endswith(chat_steps.final_message(QUESTION)) and f"User: {QUESTION}" in run["prompt"]
    assert shown(events) == WRITTEN


@pytest.mark.asyncio
async def test_a_chosen_subscription_writes_an_investigations_report_in_its_lane_and_is_asked_about_its_block(monkeypatch):
    sub = Sub(done("## Summary\nthe subscription's report"), done("## Summary\nagain"))
    calls, out, progress = await _investigation(monkeypatch, lambda: _choice(sub), sub)
    assert len(calls) == 2 and [c["lane"] for c in sub.calls] == ["investigation", "investigation"]
    conclusion_call, second_ask = sub.calls
    assert not any(m["role"] == "tool" or m.get("tool_calls") for m in conclusion_call["messages"])
    assert conclusion_call["messages"][-1]["content"].startswith("Tool results so far")
    assert "the reading model's report" not in json.dumps(conclusion_call)
    assert second_ask["messages"][:len(conclusion_call["messages"]) + 1] == conclusion_call["messages"] + [
        {"role": "assistant", "content": "## Summary\nthe subscription's report"}]
    assert "the subscription's report" in out["report"]
    record = progress["cause_conclusion"]
    assert (record["wrote"], record["provider"], record["model"]) == ("conclusion", "claude-code", "claude-sonnet-5-5")


async def _choice(sub):
    return cause_conclusion.Choice("sub", sub)
