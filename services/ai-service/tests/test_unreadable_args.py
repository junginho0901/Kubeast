"""A tool call whose argument text is not a JSON object is not run: left out, the arguments would make a read cover more
than was asked for. The real chat stream and database (tests.test_approval_kept_answers); the model is a script."""
import json
from types import SimpleNamespace as NS

import pytest

from app.services.ai import tool_calls
from tests.test_approval_kept_answers import Pod, world  # noqa: F401


def chunk(content=None, calls=None, finish=None, **delta):
    return NS(choices=[NS(delta=NS(content=content, tool_calls=calls, **delta), finish_reason=finish)], usage=None)


def call(name, arguments, index=0, cid="call_0"):
    return NS(index=index, id=cid, function=NS(name=name, arguments=arguments))


class Script:
    """A model that streams these lists of chunks, one per call, and keeps the messages it was sent."""

    def __init__(self, *steps):
        self.steps, self.seen = list(steps), []
        self.chat = NS(completions=NS(create=self.create))

    async def create(self, **kw):
        self.seen.append([dict(m) for m in kw["messages"]])
        step = self.steps.pop(0)
        if isinstance(step, Exception):
            raise step
        if not kw.get("stream"):
            return step

        async def gen():
            for c in step:
                if isinstance(c, Exception):
                    raise c
                yield c
        return gen()


async def ask(pod, script, question, cluster="c1", session="s1"):
    """One turn as the chat route runs it: its events."""
    with pod.running() as api:
        service = await api._build_ai_service("Bearer t", cluster_name=cluster)
        service.client = script
        service.summary_client, service.summary_model = script, "m"
        events = []
        async for raw in service.session_chat_stream(session, question, audit_actor={"user_id": "u1", "email": "u1@example.com"}):
            body = raw.removeprefix("data: ").strip()
            events.append(body if body == "[DONE]" else json.loads(body))
    return events


def noting(world):
    ran = []

    async def noted(name, args):
        ran.append((name, {k: v for k, v in args.items() if k != "cluster"}))
        return json.dumps({"items": []})

    world.call = noted
    return ran


@pytest.mark.parametrize("arguments", ['{"namespace": "payments", "field_sel', '["payments"]', "namespace=payments"],
                         ids=["cut", "not-an-object", "not-json"])
async def test_a_call_that_cannot_be_read_is_not_run(world, arguments):
    ran = noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", arguments)], finish="length")],
                    [chunk("It could not be read.", finish="stop")])
    await ask(Pod(world), script, "events of payments?")
    assert ran == []
    told = [m for m in script.seen[1] if m["role"] == "tool"][0]["content"]
    assert "could not be read" in told


@pytest.mark.parametrize("arguments", ["", "{}", "null"])
async def test_a_call_with_no_input_still_runs(world, arguments):
    ran = noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", arguments)], finish="tool_calls")], [chunk("Read.", finish="stop")])
    await ask(Pod(world), script, "events?")
    assert [name for name, _ in ran] == ["k8s_get_events"]


def test_the_investigations_loop_reads_the_same_way():
    assert tool_calls.read_args('{"namespace": "payments", "field_sel') is None
    assert tool_calls.read_args('{"a": 1}') == {"a": 1}
    assert tool_calls.read_args("") == {} == tool_calls.read_args(None)


async def test_the_investigations_loop_does_not_run_it():
    from app.services.ai import tool_turn

    ran = []

    async def run_tool(name, args, step):
        ran.append(name)
        return "{}"

    steps = [NS(content="", tool_calls=[NS(id="c1", function=NS(name="k8s_get_events", arguments='{"namespace": "pay'))]),
             NS(content="Could not read it.", tool_calls=None)]

    async def create(**kw):
        return NS(choices=[NS(message=steps.pop(0), finish_reason="stop")], usage=None)

    service = NS(client=NS(chat=NS(completions=NS(create=create))), model="m", provider="openai", llm_options=None)
    messages = [{"role": "user", "content": "q"}]
    await tool_turn.run_tool_turn(service, messages, [{"type": "function", "function": {"name": "k8s_get_events"}}], run_tool,
                                  max_steps=3, final_message="answer", remaining=lambda: 30.0)
    assert ran == []
    assert "could not be read" in next(m for m in messages if m["role"] == "tool")["content"]


async def test_two_calls_a_server_gives_the_same_index_stay_two(world):
    ran = noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", '{"namespace": "payments"}', 0, "call_a")]),
                     chunk(calls=[call("k8s_get_resources", '{"resource_type": "pods", "namespace": "shop"}', 0, "call_b")], finish="tool_calls")],
                    [chunk("Both read.", finish="stop")])
    await ask(Pod(world), script, "events of payments and pods of shop?")
    assert [(n, a["namespace"]) for n, a in ran] == [("k8s_get_events", "payments"), ("k8s_get_resources", "shop")]


async def test_one_call_in_pieces_that_repeat_its_id_stays_one(world):
    ran = noting(world)
    script = Script([chunk(calls=[call("k8s_get_events", '{"namespace": ', 0, "call_a")]),
                     chunk(calls=[NS(index=0, id="call_a", function=NS(name="k8s_get_events", arguments='"payments"}'))], finish="tool_calls")],
                    [chunk("Read.", finish="stop")])
    await ask(Pod(world), script, "events of payments?")
    assert [(n, a["namespace"]) for n, a in ran] == [("k8s_get_events", "payments")]
