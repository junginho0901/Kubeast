"""A Claude subscription's Claude Code run that fails counts the tokens its model responses had used
(code.claude.com/docs/en/agent-sdk/cost-tracking, SDK 0.2.187 with Claude Code 2.1.330): the error result's own usage,
which every result subtype carries, unless it is zeroed (a session crash); else each response once by its message ID, its
input and cache tokens from message_start or its AssistantMessage and its output tokens from message_delta (an
AssistantMessage's output_tokens is the placeholder message_start had). The chat's turn row, its failed answer, the
closing call's failure, an investigation's row and the rca block's second ask keep them, as the API-key loop keeps each call
that answered. A run that reports none, or one refused before it started, adds nothing (test_subscription_parity_bytes.py)."""
import json
from types import SimpleNamespace

import pytest

from app.services import claude_code
from app.services.ai import tool_turn
from app.services.ai import usage as usage_acct
from tests import claude_code_fake as fake
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

U1 = {"input_tokens": 50, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 200, "output_tokens": 40}
U2 = {"input_tokens": 70, "cache_read_input_tokens": 1200, "cache_creation_input_tokens": 0, "output_tokens": 90}
TOOLS = [{"type": "function", "function": {"name": "list_clusters", "description": "List clusters",
                                           "parameters": {"type": "object", "properties": {}}}}]
DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"})


def summed(*usages, placeholder_out=()):
    """usage_of of the responses' sum; the responses in `placeholder_out` count the placeholder output (1)."""
    total = {k: sum(u[k] for u in usages) for k in claude_code.USAGE_KEYS}
    total["output_tokens"] -= sum(usages[i]["output_tokens"] - 1 for i in placeholder_out)
    return claude_code.usage_of(total)


async def run_tool(name, args, turn, call_id=None):
    return [], json.dumps({"ok": name})


async def failing_turn(monkeypatch, script):
    fake.install(monkeypatch, script)
    monkeypatch.setattr(claude_code, "turn_timeout", lambda: 0.3)
    chat = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    with pytest.raises(claude_code.ClaudeCodeError) as caught:
        [e async for e in chat.turn(messages=[{"role": "user", "content": "how many?"}], tools=TOOLS, run_tool=run_tool,
                                    out=claude_code.TurnResult())]
    return caught.value


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", [fake.Raise(RuntimeError("the CLI went away")), ("sleep", 5),
                                    fake.Result("error_during_execution", is_error=True, result="boom",
                                                usage={k: 0 for k in claude_code.USAGE_KEYS}),
                                    fake.Result("error_during_execution", is_error=True, result="boom")])
async def test_a_run_that_fails_carries_what_its_responses_reported(monkeypatch, slots_db, ending):
    err = await failing_turn(monkeypatch, [
        fake.Response("Listing.", calls=[("list_clusters", {})], stop="tool_use", usage=U1, id="m1"),
        fake.Response("Half an answ", usage=U2, id="m2", delta=False),  # its stream was cut: no message_delta
        ending,
    ])
    assert err.run_usage == summed(U1, U2, placeholder_out=(1,)) and err.run_calls == 2


@pytest.mark.asyncio
async def test_an_error_result_with_its_own_usage_gives_that(monkeypatch, slots_db):
    own = {"input_tokens": 300, "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 10, "output_tokens": 222}
    err = await failing_turn(monkeypatch, [
        fake.Response("Listing.", calls=[("list_clusters", {})], stop="tool_use", usage=U1, id="m1"),
        fake.Result("error_during_execution", is_error=True, result="boom", usage=own),
    ])
    assert err.run_usage == claude_code.usage_of(own) and err.run_calls == 1


@pytest.mark.asyncio
async def test_each_response_counts_once_whatever_its_blocks(monkeypatch, slots_db):
    err = await failing_turn(monkeypatch, [
        fake.Response("Two at once.", calls=[("list_clusters", {}), ("list_clusters", {})], stop="tool_use", usage=U1, id="m1"),
        fake.Raise(RuntimeError("gone")),
    ])
    assert err.run_usage == summed(U1) and err.run_calls == 1


@pytest.mark.asyncio
async def test_a_plain_completion_without_stream_events_counts_its_input_and_the_placeholder(monkeypatch, slots_db):
    fake.install(monkeypatch, [fake.Response("A partial summ", usage=U1, id="m1"), fake.Raise(RuntimeError("gone"))])
    with pytest.raises(claude_code.ClaudeCodeError) as caught:
        await claude_code.ClaudeCodeChat(model="m", token="t").complete([{"role": "user", "content": "sum up"}])
    assert caught.value.run_usage == summed(U1, placeholder_out=(0,))


@pytest.mark.asyncio
async def test_a_run_with_nothing_reported_or_refused_before_it_started_carries_nothing(monkeypatch, slots_db):
    err = await failing_turn(monkeypatch, [fake.Response("Listing.", calls=[("list_clusters", {})], stop="tool_use"),
                                           fake.Raise(RuntimeError("gone"))])
    assert not hasattr(err, "run_usage")
    busy = claude_code.ClaudeCodeBusy()
    totals = usage_acct.new_turn_usage()
    assert usage_acct.add_failed_run(totals, busy) is False and totals == usage_acct.new_turn_usage()
    assert usage_acct.add_failed_run(totals, RuntimeError("an API-key provider's error")) is False


def test_the_turns_totals_take_a_failed_runs_tokens_and_calls():
    err = claude_code.ClaudeCodeError("boom")
    err.run_usage, err.run_calls = summed(U1, U2), 2
    totals = usage_acct.new_turn_usage()
    assert usage_acct.add_failed_run(totals, err, prompt_chars=100) is True
    want = summed(U1, U2)
    assert (totals["prompt_tokens"], totals["completion_tokens"], totals["total_tokens"], totals["cached_tokens"],
            totals["cache_creation_tokens"], totals["model_calls"], totals["prompt_chars"], totals["seen"]) == (
        want["prompt_tokens"], want["completion_tokens"], want["total_tokens"], 2200, 200, 2, 100, True)


@pytest.mark.asyncio
async def test_a_chat_turn_whose_run_fails_keeps_its_tokens_in_its_row_and_failed_answer(monkeypatch, slots_db):
    turn = await fake.chat(monkeypatch, [
        fake.Response("Checking.", calls=[DESCRIBE], stop="tool_use", usage=U1, id="m1"),
        fake.Response("Half", usage=U2, id="m2", delta=False),
        fake.Result("error_during_execution", is_error=True, num_turns=2, result="boom", errors=["boom"]),
    ])
    row = fake.complete_row(turn)
    want = summed(U1, U2, placeholder_out=(1,))
    assert row["result"] == "failure"
    assert (row["after"]["prompt_tokens"], row["after"]["completion_tokens"], row["after"]["model_calls"]) == (
        want["prompt_tokens"], want["completion_tokens"], 2)
    failed = fake.answer_row(turn)["usage"]
    assert failed["failed"] is True and failed["prompt_tokens"] == want["prompt_tokens"]
    assert any(e.get("error") for e in turn.events if isinstance(e, dict))


@pytest.mark.asyncio
async def test_a_closing_run_that_fails_adds_its_tokens_to_the_first_runs(monkeypatch, slots_db):
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_MAX_TURNS", 1, raising=False)
    first = {"input_tokens": 10, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "output_tokens": 5}
    turn = await fake.chat(monkeypatch, [
        [fake.Response("Checking.", calls=[DESCRIBE], stop="tool_use", usage=U1, id="m1"),
         fake.Result("error_max_turns", is_error=True, num_turns=2, usage=first, stop_reason="tool_use")],
        [fake.Response("From what was re", usage=U2, id="m3", delta=False), fake.Raise(RuntimeError("gone"))],
    ])
    row = fake.complete_row(turn)
    want = claude_code.usage_of(first)["prompt_tokens"] + summed(U2)["prompt_tokens"]
    assert row["result"] == "failure" and row["after"]["prompt_tokens"] == want and row["after"]["model_calls"] == 2


@pytest.mark.asyncio
async def test_an_investigations_failed_run_and_failed_second_ask_keep_their_tokens(monkeypatch):
    fake.install(monkeypatch, [
        [fake.Response("Reading.", calls=[("list_clusters", {})], stop="tool_use", usage=U1, id="m1"),
         fake.Raise(RuntimeError("gone"))],
        [fake.Response("Again half", usage=U2, id="m2"), fake.Raise(RuntimeError("gone"))],
    ])
    real = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    service = SimpleNamespace(provider="claude-code", model="claude-haiku-5-5", options={},
                              client=SimpleNamespace(chat=real.chat, claude_code=real))
    usage = usage_acct.new_turn_usage()

    async def investigate(name, args, step):
        return "[]"

    with pytest.raises(claude_code.ClaudeCodeError):
        await tool_turn.run_tool_turn(service, [{"role": "user", "content": "alert"}], TOOLS, investigate, max_steps=8,
                                      final_message="Answer now.", remaining=lambda: 60.0, lane="investigation", usage=usage)
    assert usage["seen"] is True and usage["prompt_tokens"] == summed(U1)["prompt_tokens"] and usage["model_calls"] == 1
    with pytest.raises(claude_code.ClaudeCodeError):
        await tool_turn.answer_once(service, [{"role": "user", "content": "again"}], remaining=lambda: 60.0,
                                    lane="investigation", usage=usage)
    assert usage["prompt_tokens"] == summed(U1)["prompt_tokens"] + summed(U2)["prompt_tokens"] and usage["model_calls"] == 2
