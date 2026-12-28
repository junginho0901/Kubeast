"""Where an answer ends and what is told of it, at the edges: a call cut before its arguments came, a full context, a
line under an open code block, an empty answer after words, a server that gives no finish reason, and a card whose
decision or cut run the next question must know. The real chat stream, routes and database; the model is a script."""
import json
from types import SimpleNamespace as NS

import pytest
from sqlalchemy import update

from app.services.ai.chat_steps import unread_note
from app.database import AUDIT_UNAVAILABLE_RESULT, INTERRUPTED_RESULT, ToolApproval
from app.services.ai import formatters, tool_turn
from tests.test_answer_endings import last, words
from tests.test_anthropic_messages import FakeAnthropic, client_for, sse
from tests.test_approval_kept_answers import Pod, world  # noqa: F401
from tests.test_history_notes import SCALE, answer, read_by
from tests.test_unreadable_args import Script, ask, call, chunk, noting


@pytest.mark.parametrize("finish", ["length", "content_filter", "no_end"])
async def test_a_call_cut_before_its_first_argument_is_not_run(world, finish):
    ran = noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", "")]), chunk(None, finish=finish)], [chunk("Cut.", finish="stop")])
    await ask(Pod(world), script, "events of payments?")
    assert ran == [] and "could not be read" in [m for m in script.seen[1] if m["role"] == "tool"][0]["content"]


async def test_the_calls_before_the_cut_one_run(world):
    ran = noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", "", 0, "a"), call("k8s_get_resources", "", 1, "b")], finish="length")],
                    [chunk("Cut.", finish="stop")])
    await ask(Pod(world), script, "events?")
    assert [name for name, _ in ran] == ["k8s_get_events"]


@pytest.mark.parametrize("stop,runs", [("max_tokens", 0), ("model_context_window_exceeded", 0), ("tool_use", 1)])
async def test_an_investigation_does_not_run_the_call_anthropic_cut(stop, runs):
    """Not streamed, the API gives the call it cut as a whole block, with the input it had by then."""
    cut = {"id": "m1", "model": "claude-opus-5-5", "stop_reason": stop, "usage": {"input_tokens": 1, "output_tokens": 1},
           "content": [{"type": "text", "text": "Reading."}, {"type": "tool_use", "id": "t1", "name": "k8s_get_events", "input": {}}]}
    whole = {**cut, "stop_reason": "end_turn", "content": [{"type": "text", "text": "Done."}]}
    ran = []

    async def run_tool(name, args, step):
        ran.append(name)
        return "{}"

    service = NS(client=client_for(FakeAnthropic([cut, whole])), model="claude-opus-5-5", provider="anthropic", llm_options=None)
    await tool_turn.run_tool_turn(service, [{"role": "user", "content": "q"}],
                                  [{"type": "function", "function": {"name": "k8s_get_events", "parameters": {"type": "object"}}}],
                                  run_tool, max_steps=3, final_message="answer", remaining=lambda: 30.0)
    assert len(ran) == runs


async def test_the_request_after_an_unreadable_call_holds_json(world):
    """Ollama refuses a whole request for one earlier call whose arguments are not JSON."""
    noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", '{"namespace": "pay')], finish="length")], [chunk("Cut.", finish="stop")])
    await ask(Pod(world), script, "events?")
    (sent,) = [m for m in script.seen[1] if m.get("tool_calls")]
    assert json.loads(sent["tool_calls"][0]["function"]["arguments"]) == {}


async def test_an_answer_cut_by_a_full_context_is_not_gone_on_with(world):
    """The request that would go on is longer than the one that filled the context."""
    full = NS(choices=[NS(delta=NS(content=None, tool_calls=None), finish_reason="length", context_full=True)], usage=None)
    script = Script([chunk("Step 1. cordon"), full])
    events = await ask(Pod(world), script, "how do I retire it?")
    saved = await last(world)
    assert len(script.seen) == 1 and not [e for e in events if isinstance(e, dict) and e.get("error")]
    assert "context was full" in words(events) and saved.usage["cut"] == "context_full" and "failed" not in saved.usage


@pytest.mark.parametrize("stop,full", [("model_context_window_exceeded", True), ("max_tokens", False)])
async def test_anthropic_says_which_length_it_was(stop, full):
    events = sse({"type": "message_start", "message": {"id": "m", "usage": {"input_tokens": 1}}},
                 {"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 1}}, {"type": "message_stop"})
    client = client_for(FakeAnthropic([events]))
    ends = [c.choices[0] async for c in await client.chat.completions.create(
        messages=[{"role": "user", "content": "q"}], stream=True, max_tokens=50, model="claude-opus-5-5") if c.choices]
    assert (ends[-1].finish_reason, ends[-1].context_full) == ("length", full)


async def test_mistrals_full_context_is_one_too(world):
    await ask(Pod(world), Script([chunk("Step 1. cordon", finish="model_length")]), "how?")
    assert (await last(world)).usage["cut"] == "context_full"


@pytest.mark.parametrize("tail", ["\n  na", "\n  name: web\n"])
async def test_the_line_stands_outside_a_code_block_the_answer_left_open(world, tail):
    events = await ask(Pod(world), Script([chunk("Apply this:\n```yaml\nkind: Pod\nmetadata:" + tail, finish="content_filter")]), "a pod?")
    for text in (words(events), (await last(world)).content):
        assert formatters.closing_fence(text[:text.index("Note:")]) is None and text.count("```") == 2


async def test_an_empty_answer_after_words_and_a_call_says_why(world):
    noting(world)
    script = Script([chunk("Let me read the events."), chunk(calls=[call("k8s_get_events", "{}")], finish="tool_calls")],
                    [chunk(None, finish="stop")])
    events = await ask(Pod(world), script, "why?")
    assert "without writing any text" in words(events) and "without writing any text" in (await last(world)).content


async def test_a_server_that_gives_no_finish_reason_but_its_usage_last_ended_its_answer(world):
    usage = NS(choices=[], usage=NS(prompt_tokens=5, completion_tokens=2, total_tokens=7, prompt_tokens_details=None))
    await ask(Pod(world), Script([chunk("All of it."), usage]), "list")
    saved = await last(world)
    assert saved.content == f"All of it.\n\n{unread_note('list')}" and "cut" not in saved.usage


async def test_an_answer_with_no_finish_reason_is_not_called_incomplete(world):
    await ask(Pod(world), Script([chunk("All of it.")]), "list")
    nxt = Script(answer("Yes."))
    await ask(Pod(world), nxt, "and?")
    assert "It may not be complete" in read_by(nxt) and "not a complete answer" not in read_by(nxt)


async def test_a_rejection_given_while_the_answer_is_written_is_listed_after_it(world):
    pod = Pod(world)
    turn = await (await pod.turn([("k8s_scale", SCALE)], "The scale to 3 awaits your approval.")).until("approval_required")
    await pod.decide(turn.approval, "reject")
    await turn.rest()
    rows = [m.content for m in await world.db.get_messages("s1")]
    assert "awaits your approval" in rows[-2] and "was rejected by the user" in rows[-1]


@pytest.mark.parametrize("result,said", [(INTERRUPTED_RESULT, "whether it changed the cluster is not known"),
                                         (AUDIT_UNAVAILABLE_RESULT, "approved but not run")])
async def test_a_card_whose_run_left_no_message_is_said_to_the_next_question(world, result, said):
    pod = Pod(world)
    await (await pod.turn([("k8s_scale", SCALE)], "The scale to 3 awaits your approval.")).rest()
    async with world.db.async_session() as db:
        await db.execute(update(ToolApproval).values(status="failed", result=result))
        await db.commit()
    nxt = Script(answer("No."))
    await ask(pod, nxt, "is web at 3 now?")
    assert said in read_by(nxt) and "that have not run" not in read_by(nxt)
