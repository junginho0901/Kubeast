"""What a Claude subscription's runs (provider claude-code) send and give, held to the bytes of the commit before the 0.8.4
subscription parity changes (local/v083-cand6-pre 9ac446b43): a model setting with no answer length, an answer not cut at
its length, a run that fails with no usage reported, and AI_DEBUG_DUMP off change none of them. Each is the sha256 of
what that commit sends or gives, written there with UPDATE_SUBSCRIPTION_PARITY_BEFORE=1
(fixtures/subscription_parity_before.json): the options and prompt of each Claude Code run (a chat turn, a plain
completion, a streamed one), a turn's chat events and result, a failed run's error, an AI Chat answer with a tool call, one
stopped at its turn limit and closed by the call without tools, one whose run fails, and an alert investigation's turn.
The API-key path is held by test_v079_switches_off.py (AG-6) and the cause question mode by test_cause_mode_subscription.py."""
import hashlib
import json
import os
from pathlib import Path

import pytest

from app.services import claude_code
from app.services.ai import tool_turn
from tests import claude_code_fake as fake
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

BEFORE = Path(__file__).parent / "fixtures" / "subscription_parity_before.json"
USAGE = {"input_tokens": 40, "cache_read_input_tokens": 900, "cache_creation_input_tokens": 60, "output_tokens": 30}
TOOLS = [
    {"type": "function", "function": {"name": "list_clusters", "description": "List clusters", "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {"name": "k8s_get_resources", "description": "Get", "parameters": {"type": "object"}}},
]
DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"})


def held_to_before(name, value):
    got = hashlib.sha256(json.dumps(fake.without_times(value), sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()
    if os.getenv("UPDATE_SUBSCRIPTION_PARITY_BEFORE") == "1":
        data = json.loads(BEFORE.read_text()) if BEFORE.exists() else {}
        data[name] = got
        BEFORE.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
        return
    held = json.loads(BEFORE.read_text()) if BEFORE.exists() else {}
    assert got == held.get(name), f"{name}: sha256 {got}"  # the hash in the message, for a run that cannot write the file


def turn_parts(out: claude_code.TurnResult) -> dict:
    return {"text": out.text, "parts": out.parts, "tool_calls": out.tool_calls, "turns": out.turns,
            "finish_reason": out.finish_reason, "usage": out.usage}


async def run_tool(name, args, turn, call_id=None):
    return [f'data: {json.dumps({"tool_result": name, "turn": turn, "call_id": call_id})}\n\n'], json.dumps({"ok": name})


@pytest.mark.asyncio
async def test_a_turn_sends_and_gives_the_bytes_it_did(monkeypatch, slots_db):
    sdk = fake.install(monkeypatch, [
        fake.Response("Let me list them.", calls=[("list_clusters", {})], stop="tool_use", usage=USAGE, id="m1"),
        fake.Response("You can use 2 clusters.", pieces=["You can use ", "2 clusters."], usage=USAGE, id="m2"),
        fake.Result(num_turns=2, result="You can use 2 clusters.", usage=USAGE, stop_reason="end_turn"),
    ])
    chat = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    out = claude_code.TurnResult()
    events = [e async for e in chat.turn(messages=[{"role": "system", "content": "rules"}, {"role": "user", "content": "how many?"}],
                                         tools=TOOLS, run_tool=run_tool, out=out)]
    held_to_before("turn", {"events": events, "out": turn_parts(out), "options": fake.options_of(sdk),
                            "tool_results": sdk.state["tool_results"]})


@pytest.mark.asyncio
@pytest.mark.parametrize("streamed", [False, True])
async def test_a_plain_completion_sends_and_gives_the_bytes_it_did(monkeypatch, slots_db, streamed):
    sdk = fake.install(monkeypatch, [
        fake.Response("A short summary.", usage=USAGE),
        fake.Result(result="A short summary.", usage=USAGE, stop_reason="end_turn"),
    ])
    chat = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    messages = [{"role": "user", "content": "first"}, {"role": "assistant", "content": "a"}, {"role": "user", "content": "sum up"}]
    if streamed:
        stream = await chat.chat.completions.create(messages=messages, stream=True, max_tokens=4096, temperature=0.7)
        got = [json.loads(json.dumps(c, default=lambda o: vars(o))) async for c in stream]
    else:
        resp = await chat.chat.completions.create(messages=messages, max_tokens=4096, temperature=0.7)
        got = json.loads(json.dumps(resp, default=lambda o: vars(o)))
    held_to_before(f"completion streamed={streamed}", {"got": got, "options": fake.options_of(sdk)})


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["error result", "raised", "timed out"])
async def test_a_run_that_fails_without_usage_gives_the_error_it_did(monkeypatch, slots_db, ending):
    failing = {"error result": fake.Result("error_during_execution", is_error=True, result="boom", errors=["boom"]),
               "raised": fake.Raise(RuntimeError("the CLI went away")),
               "timed out": ("sleep", 5)}[ending]
    fake.install(monkeypatch, [fake.Response("Looking.", calls=[("list_clusters", {})], stop="tool_use"), failing])
    monkeypatch.setattr(claude_code, "turn_timeout", lambda: 0.2)
    chat = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    out = claude_code.TurnResult()
    with pytest.raises(claude_code.ClaudeCodeError) as caught:
        [e async for e in chat.turn(messages=[{"role": "user", "content": "how many?"}], tools=TOOLS, run_tool=run_tool, out=out)]
    err = caught.value
    held_to_before(f"failed run {ending}", {"message": str(err), "subscription_error": err.subscription_error,
                                            "resets_at": err.resets_at, "out": turn_parts(out),
                                            "attrs": sorted(k for k in vars(err) if not k.startswith("_"))})


@pytest.mark.asyncio
async def test_an_ai_chat_answer_is_the_bytes_it_was(monkeypatch, slots_db):
    turn = await fake.chat(monkeypatch, [
        fake.Response("Checking.", calls=[DESCRIBE], stop="tool_use", usage=USAGE, id="m1"),
        fake.Response("ordering-api runs 1 pod.", pieces=["ordering-api ", "runs 1 pod."], usage=USAGE, id="m2"),
        fake.Result(num_turns=2, result="ordering-api runs 1 pod.", usage=USAGE, stop_reason="end_turn"),
    ])
    held_to_before("chat answer", {"events": turn.events, "saved": turn.saved, "rows": turn.rows, "ran": turn.ran,
                                   "options": fake.options_of(turn.sdk)})


@pytest.mark.asyncio
async def test_an_answer_closed_after_the_turn_limit_is_the_bytes_it_was(monkeypatch, slots_db):
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_MAX_TURNS", 1, raising=False)
    turn = await fake.chat(monkeypatch, [
        [fake.Response("Checking.", calls=[DESCRIBE], stop="tool_use", usage=USAGE, id="m1"),
         fake.Result("error_max_turns", is_error=True, num_turns=2, usage=USAGE, stop_reason="tool_use")],
        [fake.Response("From what was read: 1 pod.", usage=USAGE, id="m3"),
         fake.Result(result="From what was read: 1 pod.", usage=USAGE, stop_reason="end_turn")],
    ])
    held_to_before("chat closed at the limit", {"events": turn.events, "saved": turn.saved, "rows": turn.rows,
                                                "prompts": fake.prompts_of(turn.sdk), "options": fake.options_of(turn.sdk)})


@pytest.mark.asyncio
async def test_an_answer_whose_run_fails_without_usage_is_the_bytes_it_was(monkeypatch, slots_db):
    turn = await fake.chat(monkeypatch, [
        fake.Response("Checking.", calls=[DESCRIBE], stop="tool_use", id="m1"),
        fake.Result("error_during_execution", is_error=True, num_turns=1, result="boom", errors=["boom"]),
    ])
    held_to_before("chat run failed", {"events": turn.events, "saved": turn.saved, "rows": turn.rows})


@pytest.mark.asyncio
async def test_an_investigation_turn_is_the_bytes_it_was(monkeypatch):
    from types import SimpleNamespace

    sdk = fake.install(monkeypatch, [
        [fake.Response("Reading.", calls=[("k8s_get_resources", {"kind": "pods"})], stop="tool_use", usage=USAGE, id="m1"),
         fake.Response("## Likely cause\nThe pod is OOMKilled.", usage=USAGE, id="m2"),
         fake.Result(num_turns=2, result="## Likely cause\nThe pod is OOMKilled.", usage=USAGE, stop_reason="end_turn")],
    ])
    real = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    service = SimpleNamespace(provider="claude-code", model="claude-haiku-5-5", options={},
                              client=SimpleNamespace(chat=real.chat, claude_code=real))
    ran = []

    async def investigate(name, args, step):
        ran.append((name, args, step))
        return json.dumps({"items": ["web-1"], "reason": "OOMKilled"})

    messages = [{"role": "system", "content": "investigate"}, {"role": "user", "content": "alert: web restarts"}]
    out = await tool_turn.run_tool_turn(service, messages, TOOLS, investigate, max_steps=8, final_message="Answer now.",
                                        remaining=lambda: 60.0, lane="investigation")
    held_to_before("investigation turn", {"answer": out.answer, "steps": out.steps, "usage": out.usage,
                                          "finish_reason": out.finish_reason, "results": out.results, "ran": ran,
                                          "options": fake.options_of(sdk)})
