"""An answer keeps what it read while it is being written, in the memory of the ai-service pod that writes it; the next
question reads the cluster again. A write approved from its card runs outside the dispatch, so here the same read after
it must reach the cluster: in the next turn, on another pod and in the turn that was running. The approval endpoint, the
turn, the dispatch and the database are the real ones; a pod is the module state of one ai-service process, the model is
a script and the cluster is one Deployment."""
import asyncio
import contextlib
import gc
import json
import weakref
from types import SimpleNamespace

import anyio
import pytest
from sqlalchemy import event

import app.database
from app.database import DatabaseService
from app.security import TokenPayload
from app.services import audit_writer

READ = ("k8s_get_resources", {"resource_type": "pods", "namespace": "apps"})
SCALE = ("k8s_scale", {"resource_type": "deployment", "resource_name": "web", "namespace": "apps", "replicas": 3})


def _chunks(step):
    """One model call's stream: a sentence, or tool calls."""
    if isinstance(step, str):
        delta, reason = SimpleNamespace(content=step, tool_calls=None), "stop"
    else:
        calls = [SimpleNamespace(index=i, id=f"call_{i}", function=SimpleNamespace(name=name, arguments=json.dumps(args)))
                 for i, (name, args) in enumerate(step)]
        delta, reason = SimpleNamespace(content=None, tool_calls=calls), "tool_calls"

    async def stream():
        yield SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason=reason)], usage=None)
    return stream()


class World:
    """What every pod shares: the cluster and the database."""

    def __init__(self, db):
        self.db = db
        self.replicas = {}  # cluster → how many the Deployment has (1 until scaled)
        self.reads = 0  # the reads that reached the cluster
        self.write_fails = None  # raised after the write landed
        self.called = asyncio.Event()  # a write reached the cluster
        self.hold_write = None  # an event it waits for before it lands
        self.wrote = asyncio.Event()  # a write landed
        self.hang = False  # the write landed and its answer never comes
        self.hold_reads = []  # events: the next read that has read waits for the first of them

    async def call(self, name, args):
        cluster = args["cluster"]
        if name == "k8s_scale":
            self.called.set()
            if self.hold_write is not None:
                await self.hold_write.wait()
            self.replicas[cluster] = args["replicas"]
            self.wrote.set()
            if self.hang:
                await asyncio.Event().wait()
            if self.write_fails:
                raise self.write_fails
            return "deployment.apps/web scaled"
        self.reads += 1
        answer = json.dumps({"replicas": self.replicas.get(cluster, 1)})
        if self.hold_reads:
            await self.hold_reads.pop(0).wait()
        return answer


class Pod:
    """One ai-service process: the module state the real code keeps its services and contexts in. The one installed is
    the one whose code runs; another is put back when it is done, so calls of two pods may be open at once."""

    EMPTY = {"_cached_ai_config_hash": "", "_cached_ai_service": None, "_cached_economy_hash": "", "_cached_economy_service": None}
    installed = None

    def __init__(self, world):
        self.world = world
        self.mine = dict(self.EMPTY)
        self.live = weakref.WeakSet()

    @classmethod
    def _install(cls, pod):
        import app.api as api
        from app.services.ai_service import ToolContext

        if pod is cls.installed:
            return
        if cls.installed is not None:
            cls.installed.mine = {name: getattr(api, name) for name in cls.EMPTY}
        for name, value in (pod.mine if pod is not None else cls.EMPTY).items():
            setattr(api, name, value)
        ToolContext.live = pod.live if pod is not None else weakref.WeakSet()
        cls.installed = pod

    @contextlib.contextmanager
    def running(self):
        import app.api as api

        before = Pod.installed
        Pod._install(self)
        try:
            yield api
        finally:
            Pod._install(before)

    async def turn(self, *steps, session="s1", cluster="c1", bearer="t"):
        """A turn begun: the model writes these steps, one model call each."""
        steps = list(steps)

        async def create(**kw):
            return _chunks(steps.pop(0))

        with self.running() as api:
            service = await api._build_ai_service(f"Bearer {bearer}", cluster_name=cluster)
            service.client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
            return Turn(self, service.session_chat_stream(session, "how many?", audit_actor={"user_id": "u1", "email": "u1@example.com"}))

    async def ask(self, *calls, **where):
        """A whole turn that makes these calls; what its reads answered."""
        return (await (await self.turn(list(calls) or [READ], "Read it.", **where)).rest()).answers

    async def decide(self, approval_id, verdict="approve"):
        with self.running() as api:
            decide = api.approve_tool_approval if verdict == "approve" else api.reject_tool_approval
            return await decide(approval_id, request=SimpleNamespace(), authorization="Bearer t")


class Turn:
    def __init__(self, pod, stream):
        self.pod, self.stream = pod, stream
        self.answers, self.approval, self.refused = [], None, []

    async def step(self):
        """To the next event, or None at the end."""
        with self.pod.running():
            try:
                raw = await self.stream.__anext__()
            except StopAsyncIteration:
                return None
        body = raw.removeprefix("data: ").strip()
        said = {} if body == "[DONE]" else json.loads(body)
        assert "error" not in said, said
        self.approval = said.get("approval_required", self.approval)
        if said.get("function_result") == READ[0]:
            answer = json.loads(said["result"])
            if answer.get("status") == "repeated":
                self.refused.append(answer)
            else:
                self.answers.append(answer["replicas"])
        return said

    async def until(self, key):
        while (said := await self.step()) is not None:
            if key in said:
                return self
        raise AssertionError(f"the turn ended before {key}")

    async def rest(self):
        while await self.step() is not None:
            pass
        return self


@pytest.fixture
async def world(tmp_path, monkeypatch):
    import app.api as api
    import app.services.ai_service as ai_service_module
    import app.services.model_config_service as mcs
    from app.services.ai import permissions

    db = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/kept.db")
    await db.init_db()
    await db.create_session("s1", user_id="u1", title="t")
    await db.create_session("s2", user_id="u1", title="t")
    world = World(db)

    async def get_db():
        return db

    async def ready():
        return None

    async def probe():
        return True, None

    async def write(**kw):
        return True

    async def same_tools(tools, service):
        return tools

    async def resolved():
        return SimpleNamespace(provider="openai", model="m", base_url=None, api_key="k", extra_headers=None, tls_verify=True, ca_cert=None,
                               options=None, installer_base_url=False)

    async def no_economy():
        return None

    class ToolServer:
        numbers = last_redacted = last_access = last_requests = None

        def __init__(self, authorization=None, base_url=None):
            pass

        async def call_tool(self, name, arguments=None, headers=None):
            return await world.call(name, arguments)

    token = TokenPayload(user_id="u1", email="u1@example.com", role="Admin", permissions=("*",))
    monkeypatch.setattr(app.database, "get_db_service", get_db)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(audit_writer, "audit_ready", probe)
    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(mcs, "resolve_model_config", resolved)
    monkeypatch.setattr(mcs, "resolve_economy_model_config", no_economy)
    monkeypatch.setattr(ai_service_module, "ToolServerClient", ToolServer)
    monkeypatch.setattr(permissions, "decode_access_token", lambda t: token)
    monkeypatch.setattr(api, "decode_access_token", lambda t: token)
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, auth: ({"user_id": "u1", "email": "u1@example.com"}, {}))
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")
    monkeypatch.setenv("AI_WRITE_APPROVAL", "true")
    monkeypatch.delenv("AI_REFUSE_REPEATED_READS", raising=False)
    yield world
    Pod._install(None)
    await db.engine.dispose()


async def _card(pod, *before, **where):
    """A whole turn that reads what `before` names and asks for the write: the approval that waits."""
    turn = await (await pod.turn([*before, SCALE], "It waits.", **where)).rest()
    return turn.approval


async def _failed(world):
    world.write_fails = Exception("timed out")


async def _as_it_is(world):
    pass


ENDS = pytest.mark.parametrize("ends,status", [(_as_it_is, "executed"), (_failed, "failed")], ids=["written", "failed part of the way"])


# --- one pod ----------------------------------------------------------------------------------------------------------


@ENDS
async def test_the_next_turn_reads_the_cluster_again(world, ends, status):
    pod = Pod(world)
    card = await _card(pod, READ)
    assert await pod.ask() == [1] and world.reads == 2, "a new question reads again, written or not"
    await ends(world)
    assert (await pod.decide(card))["status"] == status
    assert await pod.ask() == [3] and world.reads == 3
    assert await pod.ask(READ, READ) == [3, 3] and world.reads == 4, "one question reads once"


@ENDS
async def test_the_database_copy_gives_no_answer_from_before_the_write(world, ends, status):
    pod = Pod(world)
    card = await _card(pod, READ)
    assert (await world.db.get_context("s1")).cache == {}
    await world.db.update_context("s1", state={"summary": "of the conversation"})
    await ends(world)
    await pod.decide(card)
    copy = await world.db.get_context("s1")
    assert copy.cache == {} and copy.state == {"summary": "of the conversation"}
    assert await Pod(world).ask() == [3]


async def test_a_rejected_write_runs_nothing(world):
    pod = Pod(world)
    card = await _card(pod, READ)
    assert (await pod.decide(card, "reject"))["status"] == "rejected"
    assert await pod.ask() == [1] and await Pod(world).ask() == [1] and world.reads == 3 and world.replicas == {}


async def test_an_approval_that_was_not_run_changes_nothing(world, monkeypatch):
    """The approve row could not be stored: the call is closed without being made."""
    from fastapi import HTTPException

    pod = Pod(world)
    card = await _card(pod, READ)

    async def not_stored(**kw):
        return False

    with monkeypatch.context() as m:
        m.setattr(audit_writer, "write_audit", not_stored)
        m.setenv("AUDIT_FAIL_CLOSED", "true")
        with pytest.raises(HTTPException):
            await pod.decide(card)
    assert world.replicas == {}
    assert await pod.ask() == [1] and world.reads == 2


async def test_a_role_that_lost_the_permission_runs_nothing(world, monkeypatch):
    pod = Pod(world)
    card = await _card(pod, READ)
    monkeypatch.setattr("app.services.ai.permissions.app_permission_error", lambda *a, **k: "forbidden: not yours")
    assert (await pod.decide(card))["status"] == "failed"
    assert world.replicas == {}


async def test_a_run_cut_with_its_pod_leaves_no_answer_in_the_database_copy(world):
    pod = Pod(world)
    card = await _card(pod, READ)
    world.hang = True
    run = asyncio.create_task(pod.decide(card))
    await world.wrote.wait()
    try:
        assert await Pod(world).ask() == [3], "the pod that starts again: the write landed, its outcome was never written"
    finally:
        run.cancel()
        await asyncio.gather(run, return_exceptions=True)


def _unsaid(world, monkeypatch):
    """The run's message cannot be stored in the conversation."""
    say = world.db.add_message

    async def gone(session_id, role, content, **kw):
        if "was approved and" in content:
            raise RuntimeError("the database went away")
        return await say(session_id, role, content, **kw)

    monkeypatch.setattr(world.db, "add_message", gone)


async def test_an_outcome_that_could_not_be_said_in_the_conversation_still_cleared_both_copies(world, monkeypatch):
    pod = Pod(world)
    card = await _card(pod, READ)
    _unsaid(world, monkeypatch)
    with pytest.raises(RuntimeError):
        await pod.decide(card)
    assert await pod.ask() == [3] and await Pod(world).ask() == [3]


async def test_a_copy_that_could_not_be_cleared_fails_no_write(world, monkeypatch):
    pod = Pod(world)
    card = await _card(pod, READ)
    save = world.db.update_context

    async def refused(session_id, state=None, cache=None):
        raise RuntimeError("the database went away")

    monkeypatch.setattr(world.db, "update_context", refused)
    assert (await pod.decide(card))["status"] == "executed"
    monkeypatch.setattr(world.db, "update_context", save)
    assert await pod.ask() == [3] and await Pod(world).ask() == [3]


# --- the turn that was running ----------------------------------------------------------------------------------------


@pytest.fixture(params=[False, True], ids=["off", "refuseRepeatedReads"])
def refuses(request, monkeypatch):
    if request.param:
        monkeypatch.setenv("AI_REFUSE_REPEATED_READS", "true")
    return request.param


@ENDS
@pytest.mark.parametrize("services_dropped", [False, True], ids=["", "another approval dropped the pod's services meanwhile"])
async def test_the_turn_that_is_running_reads_the_cluster_again(world, refuses, ends, status, services_dropped):
    pod = Pod(world)
    turn = await (await pod.turn([READ, SCALE], [READ], [READ], "Scaled.")).until("approval_required")
    assert turn.answers == [1]
    if services_dropped:
        with pod.running() as api:
            api._invalidate_caches()
    await ends(world)
    assert (await pod.decide(turn.approval))["status"] == status
    await turn.rest()
    # the read after the write reaches the cluster; the one after that is kept (or refused) as any
    assert turn.answers == ([1, 3] if refuses else [1, 3, 3]) and len(turn.refused) == int(refuses) and world.reads == 2
    assert await pod.ask() == [3] and await Pod(world).ask() == [3], "nor did its end bring the old answer back"


async def test_a_write_that_still_waits_leaves_what_the_running_turn_keeps(world, refuses):
    pod = Pod(world)
    turn = await (await pod.turn([READ, SCALE], [READ], "It waits.")).rest()
    assert turn.answers == ([1] if refuses else [1, 1]) and len(turn.refused) == int(refuses) and world.reads == 1


async def test_a_read_the_approved_write_overtook_is_not_kept(world, refuses):
    """The read was made before the write and ends after it; the next same read must reach the cluster."""
    pod = Pod(world)
    card = await _card(pod)
    turn = await pod.turn([READ], [READ], "Read it.")
    world.hold_reads = [asyncio.Event()]
    held = world.hold_reads[0]
    reading = asyncio.create_task(turn.rest())
    while not world.reads:
        await asyncio.sleep(0)
    await pod.decide(card)
    held.set()
    await reading
    assert turn.answers == [1, 3] and not turn.refused and world.reads == 2


@ENDS
async def test_a_read_made_while_the_write_runs_is_not_kept(world, refuses, ends, status):
    pod = Pod(world)
    await ends(world)
    turn = await (await pod.turn([SCALE], [READ], [READ], "Scaled.")).until("approval_required")
    world.hold_write = asyncio.Event()
    run = asyncio.create_task(pod.decide(turn.approval))
    await world.called.wait()
    while not turn.answers:
        await turn.step()
    assert turn.answers == [1], "the write has not landed"
    world.hold_write.set()
    assert (await run)["status"] == status
    await turn.rest()
    assert turn.answers == [1, 3] and not turn.refused


@pytest.mark.parametrize("said", [True, False], ids=["", "and its outcome could not be said"])
async def test_a_turn_that_ends_while_the_write_runs_brings_no_old_answer_back(world, monkeypatch, said):
    pod = Pod(world)
    turn = await (await pod.turn([SCALE], [READ], "It waits.")).until("approval_required")
    world.hold_write = asyncio.Event()
    run = asyncio.create_task(pod.decide(turn.approval))
    await world.called.wait()
    await turn.rest()  # reads what is there before the write
    assert turn.answers == [1]
    if not said:
        _unsaid(world, monkeypatch)
    world.hold_write.set()
    await asyncio.gather(run, return_exceptions=True)
    assert await pod.ask() == [3] and await Pod(world).ask() == [3]


async def test_a_run_the_shutdown_cuts_after_a_turn_ended_meanwhile_still_clears_the_copy(world, caplog):
    """The run leaves no message, so only the copy cleared as it ends keeps a pod that starts again from the old answer.
    The request's cancel scope cancels each of its awaits again (Starlette's task group when uvicorn cancels it): the
    clear finishes in a task of its own, as the run's close does, and the lifespan's end waits for both."""
    from app.services import approval_runs

    pod = Pod(world)
    turn = await (await pod.turn([SCALE], [READ], "It waits.")).until("approval_required")
    world.hold_write, world.hang = asyncio.Event(), True
    async with anyio.create_task_group() as requests:
        requests.start_soon(pod.decide, turn.approval)
        await world.called.wait()
        await turn.rest()  # reads what is there before the write
        assert turn.answers == [1]
        world.hold_write.set()
        await world.wrote.wait()
        requests.cancel_scope.cancel()
    assert await approval_runs.settle(5) == 0
    assert (await world.db.get_tool_approval(turn.approval)).status == "failed"
    assert (await world.db.get_context("s1")).cache == {}
    assert await Pod(world).ask() == [3]
    gc.collect()  # a task left pending is logged when it goes
    assert [r.getMessage() for r in caplog.records if r.name == "asyncio"] == []


async def test_a_turn_that_was_reading_the_copy_while_the_write_ran_does_not_use_it(world, monkeypatch):
    pod = Pod(world)
    card = await _card(pod, READ)
    pod = Pod(world)  # restarted: its next turn reads the copy
    read, have, go = world.db.get_context, asyncio.Event(), asyncio.Event()

    async def slow(session_id):
        row = await read(session_id)
        have.set()
        await go.wait()
        return row

    monkeypatch.setattr(world.db, "get_context", slow)
    turn = await pod.turn([READ], "Read it.")
    reading = asyncio.create_task(turn.rest())
    await have.wait()
    await pod.decide(card)
    go.set()
    await reading
    assert turn.answers == [3]


# --- two pods ---------------------------------------------------------------------------------------------------------


@ENDS
async def test_the_next_turn_on_another_pod_reads_the_cluster_again(world, ends, status):
    a, b = Pod(world), Pod(world)
    card = await _card(a, READ)
    await ends(world)
    assert (await b.decide(card))["status"] == status
    assert await a.ask() == [3] and await b.ask() == [3] and await Pod(world).ask() == [3]
    assert world.reads == 4


async def test_after_an_approved_write_each_question_reads_on_each_pod(world):
    a, b = Pod(world), Pod(world)
    card = await _card(a, READ)
    await b.decide(card)
    assert await a.ask() == [3] and world.reads == 2
    assert (await world.db.get_context("s1")).cache == {}
    assert await a.ask() == [3] and await Pod(world).ask() == [3] and world.reads == 4


async def test_a_turn_that_was_running_on_another_pod_ends_and_brings_no_old_answer_back(world):
    a, b = Pod(world), Pod(world)
    turn = await (await a.turn([READ, SCALE], "It waits.")).until("approval_required")
    await b.decide(turn.approval)
    await turn.rest()
    assert (await world.db.get_context("s1")).cache == {}
    assert await Pod(world).ask() == [3]
    assert await b.ask() == [3] and await a.ask() == [3]


async def test_a_turn_begun_before_the_approval_does_not_take_back_what_a_later_turn_knows(world, monkeypatch):
    a, b = Pod(world), Pod(world)
    card = await _card(a, READ)
    read, have, go = world.db.get_messages, asyncio.Event(), asyncio.Event()

    async def slow(session_id, limit=100):
        rows = await read(session_id, limit)
        have.set()
        await go.wait()
        return rows

    monkeypatch.setattr(world.db, "get_messages", slow)
    early = await a.turn([READ], "Read it.")
    reading = asyncio.create_task(early.rest())
    await have.wait()
    monkeypatch.setattr(world.db, "get_messages", read)
    await b.decide(card)
    assert await a.ask() == [3] and world.reads == 2
    go.set()
    await reading
    assert early.answers == [3] and world.reads == 3, "the later turn has ended: nothing of its reads is kept"


async def test_a_running_question_reads_again_when_one_asked_beside_it_knows_of_the_write(world, refuses):
    """The write ran on another pod; the question asked after it, on this one, reads the conversation and knows."""
    a, b = Pod(world), Pod(world)
    card = await _card(a)
    first = await (await a.turn([READ], [READ], "Read it.")).until("function_result")
    await b.decide(card)
    assert await a.ask() == [3]
    await first.rest()
    assert first.answers == [1, 3] and not first.refused


async def test_of_two_approved_writes_the_newer_message_counts_whatever_the_clocks_say(world, monkeypatch):
    """Two pods' clocks differ: the message stored later may carry the earlier time."""
    from datetime import timedelta

    from app.database import Message
    from sqlalchemy import update

    a, b = Pod(world), Pod(world)
    first, second = await _card(a), await _card(a, ("k8s_scale", SCALE[1] | {"replicas": 1}))
    await b.decide(first)
    assert await a.ask() == [3]
    world.replicas["c1"] = 1  # what the second write does
    await b.decide(second)
    world.replicas["c1"] = 7
    newest = (await world.db.get_messages("s1"))[-1]
    async with world.db.async_session() as db:
        await db.execute(update(Message).where(Message.id == newest.id).values(created_at=newest.created_at - timedelta(hours=1)))
        await db.commit()
    assert await a.ask() == [7]


# --- the next question ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("where", ["same pod", "another pod", "restarted"])
async def test_the_next_question_reads_what_changed_outside_the_conversation(world, where):
    a, b = Pod(world), Pod(world)
    assert await a.ask() == [1] and world.reads == 1
    world.replicas["c1"] = 7  # changed by hand, not through the conversation
    pod = {"same pod": a, "another pod": b, "restarted": Pod(world)}[where]
    assert await pod.ask() == [7] and world.reads == 2


async def test_a_stopped_answer_leaves_nothing_for_the_next_question(world):
    """A stopped answer never reaches its end, so only the next question's start drops what it kept."""
    other = (READ[0], {"resource_type": "pods", "namespace": "other"})
    pod = Pod(world)
    first = await (await pod.turn([READ], [other], "Read it.")).until("function_result")
    with pod.running():
        await first.stream.aclose()
    world.replicas["c1"] = 7
    assert await pod.ask() == [7]


async def test_within_one_question_an_answer_is_read_once(world):
    pod = Pod(world)
    assert await pod.ask(READ, READ) == [1, 1] and world.reads == 1


# --- what is not touched ----------------------------------------------------------------------------------------------


async def test_another_conversation_keeps_its_own(world):
    pod = Pod(world)
    other = await (await pod.turn([READ], [READ], "Read it.", session="s2")).until("function_result")
    assert other.answers == [1] and world.reads == 1
    await pod.decide(await _card(pod, READ))
    reads = world.reads
    await other.rest()
    assert other.answers == [1, 1] and world.reads == reads, "its running turn's, in memory"
    assert await pod.ask(session="s2") == [3] and world.reads == reads + 1, "its next question reads"


async def test_a_question_running_beside_another_takes_nothing_it_read(world):
    """Two questions of one conversation at once: the first one's read ends after the second one began."""
    pod = Pod(world)
    world.hold_reads = [asyncio.Event()]
    held = world.hold_reads[0]
    first = await pod.turn([READ], [READ], "Read it.")
    reading = asyncio.create_task(first.until("function_result"))
    while not world.reads:
        await asyncio.sleep(0)
    world.replicas["c1"] = 3
    second = await (await pod.turn([("get_cluster_overview", {})], [READ], "Read it.")).until("function_result")
    held.set()
    await reading
    await second.rest()
    assert second.answers == [3], "the read made for the first question is not the second one's"
    await first.rest()
    assert first.answers == [1, 1], "nor is the second one's read the first one's"


async def test_two_people_asking_the_same_at_once_each_read(world, monkeypatch):
    from app.services.ai import permissions

    tokens = {uid: TokenPayload(user_id=uid, email=f"{uid}@example.com", role="Admin", permissions=("*",)) for uid in ("u1", "u2")}
    monkeypatch.setattr(permissions, "decode_access_token", lambda t: tokens[t.split()[-1]])
    await world.db.create_session("s3", user_id="u2", title="t")
    pod = Pod(world)
    first = await (await pod.turn([READ], [READ], "Read it.", bearer="u1")).until("function_result")
    world.replicas["c1"] = 3
    second = await (await pod.turn([READ], "Read it.", session="s3", bearer="u2")).rest()
    await first.rest()
    assert second.answers == [3] and first.answers == [1, 1]


async def test_a_write_in_one_cluster_and_a_turn_in_another(world):
    pod = Pod(world)
    card = await _card(pod, READ, cluster="c1")
    assert await pod.ask(cluster="c2") == [1]
    await pod.decide(card)  # it runs in c1, the cluster of its card
    assert world.replicas == {"c1": 3}
    assert await pod.ask(cluster="c2") == [1] and await pod.ask(cluster="c1") == [3]


async def test_a_card_that_waits_in_a_saved_answer_is_no_write(world):
    """An answer the page saved when it was stopped holds its card as it was on the screen."""
    pod = Pod(world)
    assert await pod.ask() == [1]
    await world.db.add_message("s1", "assistant", "stopped", tool_calls=[{"function": "k8s_scale", "approval_id": "a1", "approval_status": "pending"}])
    for odd in ("x", 5, {"approval_status": "executed"}, ["x", None]):
        await world.db.add_message("s1", "assistant", "odd", tool_calls=odd)
    assert await pod.ask() == [1] and world.reads == 2


async def test_a_turn_asks_the_database_nothing_more(world):
    """What a turn asks the database, with nothing written and after an approved write: as before."""
    seen = []
    event.listen(world.db.engine.sync_engine, "before_cursor_execute",
                 lambda conn, cursor, statement, *a: seen.append(" ".join(statement.split()[:1] + [w for w in statement.split() if w in TABLES][:1])))
    TABLES = {"sessions", "messages", "session_contexts", "tool_approvals"}

    async def asked(pod):
        seen.clear()
        await pod.ask()
        return list(seen)

    in_memory = ["SELECT sessions", "UPDATE sessions", "INSERT messages", "SELECT messages", "SELECT messages", "UPDATE sessions",
                 "INSERT messages", "SELECT messages", "UPDATE session_contexts"]
    pod = Pod(world)
    first = await asked(pod)
    assert sorted(first) == sorted([*in_memory, "SELECT session_contexts", "UPDATE sessions"]), first  # the copy, and the first turn's title
    second = await asked(pod)
    assert sorted(second) == sorted(in_memory), second
    await Pod(world).decide(await _card(pod, READ))
    after = await asked(pod)
    assert sorted(after) == sorted(in_memory), after


async def test_a_finished_answer_leaves_no_answer_in_the_database_copy(world):
    pod = Pod(world)
    await pod.ask()
    assert (await world.db.get_context("s1")).cache == {}
