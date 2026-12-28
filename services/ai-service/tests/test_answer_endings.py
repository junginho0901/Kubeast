"""An answer that did not end on its own says so: cut at its length, stopped by the provider's filter, closed with no
finish reason, or empty; and a long result of an approved run says it is cut and keeps its end. The model is a script or
an in-process provider; no model is called."""
import contextlib
import json
from types import SimpleNamespace as NS

import pytest

from app.services.ai.chat_steps import unread_note
from app.services import claude_code
from tests import claude_code_fake as cc
from tests import test_reasoning_text as rt
from tests.test_anthropic_messages import FakeAnthropic, client_for, sse
from tests.test_approval_kept_answers import Pod, world  # noqa: F401
from tests.test_reasoning_text import Kept, chat_service
from tests.test_unreadable_args import Script, ask, call, chunk

HALF = "Do these three steps: 1. cordon the node. 2. drain it. 3. before you delete it, chec"


async def last(world):
    return (await world.db.get_messages("s1"))[-1]


def words(events):
    return "".join(e["content"] for e in events if isinstance(e, dict) and "content" in e)


@pytest.mark.parametrize("finish,said", [("content_filter", "content filter"), ("length", "answer length"),
                                         ("stop", "without writing any text")])
async def test_an_answer_with_no_text_says_why(world, finish, said):
    steps = [[chunk(None, finish=finish)]] * (4 if finish == "length" else 1)
    events = await ask(Pod(world), Script(*steps), "how is web?")
    assert said in words(events) and said in (await last(world)).content


async def test_a_refusal_in_its_own_field_is_shown(world):
    events = await ask(Pod(world), Script([chunk(None, refusal="I can't help with that."), chunk(None, finish="stop")]), "how?")
    assert "can't help" in words(events) and "can't help" in (await last(world)).content


async def test_an_answer_the_filter_stopped_part_way_says_so(world):
    events = await ask(Pod(world), Script([chunk(HALF), chunk(None, finish="content_filter")]), "how do I retire it?")
    saved = await last(world)
    assert "content filter stopped the answer part way" in words(events) and "content filter" in saved.content
    assert saved.usage["cut"] == "content_filter"


async def test_an_answer_closed_with_no_finish_reason_says_it_may_be_cut(world):
    events = await ask(Pod(world), Script([chunk(HALF)]), "how do I retire it?")
    assert "without saying the answer had ended" in words(events)
    nxt = Script([chunk("Not known.", finish="stop")])
    await ask(Pod(world), nxt, "and then?")
    assert "the server did not say that the answer had ended" in json.dumps(nxt.seen[0])


async def test_an_answer_still_cut_after_the_continuations_says_so(world):
    script = Script(*[[chunk(f"part {i}, ", finish="length")] for i in range(4)])
    await ask(Pod(world), script, "list everything")
    saved = await last(world)
    assert "part 3" in saved.content and "cut at its length limit" in saved.content and saved.usage["cut"] == "length"


async def test_a_finished_answer_gets_no_line(world):
    events = await ask(Pod(world), Script([chunk("All of it.", finish="stop")]), "list everything")
    saved = await last(world)
    assert words(events) == f"All of it.\n\n{unread_note('list everything')}" == saved.content and "cut" not in saved.usage


async def test_an_answer_a_subscription_cut_at_its_length_says_so(monkeypatch):
    kept = Kept()
    service = chat_service(monkeypatch, "openai", None, "m", kept)
    cc.install(monkeypatch, [cc.Response(text=HALF, stop="max_tokens"), cc.GoOn(),
                             cc.Response(text="k the PDBs", stop="max_tokens", id="msg_2"), cc.GiveUp(),
                             cc.Result(is_error=True, result=cc.GAVE_UP, stop_reason="stop_sequence")])
    service.provider = "claude-code"
    service.client = NS(claude_code=claude_code.ClaudeCodeChat("claude-opus-5-5", "t"))

    @contextlib.asynccontextmanager
    async def slot(*a, **k):
        yield

    monkeypatch.setattr(claude_code.claude_code_slots, "held", slot)
    from app.services.ai import streaming
    events = [e async for e in streaming.session_chat_stream(service, "s1", "how do I retire the node?",
                                                             audit_actor={"user_id": "u1", "email": "u1@example.com"})]
    saved = [s for s in kept.saved if s["role"] == "assistant"]
    assert "cut at its length limit" in saved[0]["content"] and saved[0]["usage"]["cut"] == "length"
    assert any("cut at its length limit" in e for e in events)


def anthropic_events(stop, end=True):
    events = [{"type": "message_start", "message": {"id": "msg_1", "usage": {"input_tokens": 1}}},
              {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
              {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": HALF}}]
    if stop:
        events += [{"type": "content_block_stop", "index": 0},
                   {"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 1}}]
    if end:
        events += [{"type": "message_stop"}]
    return sse(*events)


@pytest.mark.parametrize("stop,end,finish", [("model_context_window_exceeded", True, "length"), (None, False, "no_end"),
                                             ("end_turn", False, "stop"), (None, True, "stop")])
async def test_anthropic_gives_the_reason_it_was_given(stop, end, finish):
    client = client_for(FakeAnthropic([anthropic_events(stop, end)]))
    seen = None
    async for c in await client.chat.completions.create(messages=[{"role": "user", "content": "q"}], stream=True,
                                                        max_tokens=50, model="claude-opus-5-5"):
        if c.choices and c.choices[0].finish_reason:
            seen = c.choices[0].finish_reason
    assert seen == finish


async def test_a_cut_result_of_an_approved_run_says_it_is_cut_and_keeps_its_end(world):
    pod = Pod(world)

    async def long_output(name, args):
        return "\n".join(f"line {i:04d} ok" for i in range(900)) + "\nFATAL: migration failed"

    world.call = long_output
    run = {"pod_name": "db-0", "namespace": "apps", "command": ["migrate"]}
    script = Script([chunk(calls=[call("k8s_execute_command", json.dumps(run))], finish="tool_calls")],
                    [chunk("It waits.", finish="stop")])
    events = await ask(pod, script, "run the migration")
    card = next(e["approval_required"] for e in events if isinstance(e, dict) and "approval_required" in e)
    out = await pod.decide(card)
    assert len(out["result"]) <= 4000 and "line 0000" in out["result"]
    assert "characters are not shown here" in out["result"] and "FATAL: migration failed" in out["result"]
    assert "FATAL: migration failed" in (await last(world)).content
