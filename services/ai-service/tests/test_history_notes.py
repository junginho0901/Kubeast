"""What the model is told of the earlier messages: when an answer was written, which cluster it read, whether it is
whole, which writes it asked have not run, and that older messages are missing. The real chat stream, approval routes and
database (tests.test_approval_kept_answers); the model is a script."""
import asyncio
import json
from datetime import timedelta
from types import SimpleNamespace as NS

import pytest
from sqlalchemy import update

from app.database import Message, ToolApproval, utcnow
from app.services.ai import facts, history, history_notes, streaming
from app.services.ai import history_notes
from tests.test_approval_kept_answers import READ, Pod, world  # noqa: F401
from tests.test_unreadable_args import Script, ask, call, chunk

SCALE = {"resource_type": "deployment", "resource_name": "web", "namespace": "apps", "replicas": 3}


def answer(text, finish="stop"):
    return [chunk(text, finish=finish)]


def read_by(script, n=0):
    return json.dumps([m for m in script.seen[n] if m["role"] != "system"], ensure_ascii=False)


async def test_an_earlier_answer_keeps_its_cluster_and_time(world):
    pod = Pod(world)
    await ask(pod, Script(answer("web has 7 replicas.")), "how is web?", cluster="prod-east")
    old = utcnow() - timedelta(days=3)
    async with world.db.async_session() as db:
        await db.execute(update(Message).values(created_at=old))
        await db.commit()
    second = Script(answer("Still 7."))
    await ask(pod, second, "and now?", cluster="staging-west")
    sent = read_by(second)
    assert f"{old:%Y-%m-%dT%H:%M}" in sent and "<<<prod-east>>>" in sent and "<<<staging-west>>>" in sent
    stored = await world.db.get_messages("s1")
    assert stored[1].usage["cluster"] == "prod-east" and "Console note" not in stored[1].content + stored[0].content
    # the notes of an earlier turn are the same text on the next one
    third = Script(answer("Yes."))
    await ask(pod, third, "sure?", cluster="staging-west")
    assert [m for m in third.seen[0] if m["role"] == "user"][0] == [m for m in second.seen[0] if m["role"] == "user"][0]


async def test_a_message_with_no_recorded_cluster_is_said_to_have_none(world):
    await world.db.add_message("s1", "user", "how is web?")
    await world.db.add_message("s1", "assistant", "web has 7 replicas.")
    script = Script(answer("Yes."))
    await ask(Pod(world), script, "still?")
    sent = read_by(script)
    assert "the cluster it read was not recorded" in sent and "read cluster" not in sent


async def test_a_failed_answer_is_marked_for_the_next_question(world):
    pod = Pod(world)
    await ask(pod, Script([chunk("All 40 pods are healthy exc"), RuntimeError("connection reset")]), "healthy?")
    nxt = Script(answer("Not known."))
    await ask(pod, nxt, "so all fine?")
    assert "not a complete answer: an error cut it off" in read_by(nxt)


async def test_an_expired_card_is_said_to_the_next_question(world):
    pod = Pod(world)
    script = Script([chunk(calls=[call("k8s_scale", json.dumps(SCALE))], finish="tool_calls")], answer("It awaits approval."))
    events = await ask(pod, script, "scale web to 3")
    assert any(isinstance(e, dict) and "approval_required" in e for e in events)
    async with world.db.async_session() as db:
        await db.execute(update(ToolApproval).values(expires_at=utcnow() - timedelta(minutes=1)))
        await db.commit()
    nxt = Script(answer("No."))
    await ask(pod, nxt, "is web at 3 now?")
    assert "k8s_scale on <<<c1>>>: expired without approval" in read_by(nxt)


async def test_an_approval_given_while_the_answer_is_written_is_listed_after_it(world):
    pod = Pod(world)
    turn = await (await pod.turn([("k8s_scale", SCALE)], "The scale to 3 awaits your approval.")).until("approval_required")
    await pod.decide(turn.approval)
    await turn.rest()
    rows = [m.content for m in await world.db.get_messages("s1")]
    assert "awaits your approval" in rows[-2] and "was approved and executed" in rows[-1]


async def test_the_model_and_the_page_are_told_when_older_messages_are_missing(world):
    for i in range(6):
        await world.db.add_message("s1", "user", f"question {i}")
        await world.db.add_message("s1", "assistant", f"answer {i}")
    script = Script(RuntimeError("429 rate limit"), answer("I cannot see it."))
    events = await ask(Pod(world), script, "what did I say first?")
    assert "are missing here" in read_by(script, 1)
    assert any(isinstance(e, dict) and e.get("context_note", {}).get("omitted") for e in events)


async def test_a_summary_written_as_a_list_of_chunks_is_read():
    reply = NS(content=[{"type": "thinking", "thinking": []}, {"type": "text", "text": "The user retires node a."}])

    async def create(**kw):
        return NS(choices=[NS(message=reply, finish_reason="stop")], usage=None)

    service = NS(client=NS(chat=NS(completions=NS(create=create))), model="m")
    note, _usage, _chars, err = await history._ask(service, "<<<\nuser: retire node a\n>>>", 300)
    assert (note, err) == ("The user retires node a.", None)


def test_messages_after_a_summarized_one_follow_the_conversations_order():
    moved = [NS(id=1), NS(id=4), NS(id=3), NS(id=5)]
    assert [m.id for m in history.after(moved, 4)] == [3, 5]
    assert [m.id for m in history.after(moved, 2)] == [4, 3, 5]


async def test_no_reply_begins_with_a_note(world):
    """The first message of the window and a run's report have no question right before them."""
    for i in range(7):
        await world.db.add_message("s1", "user", f"question {i}")
        await world.db.add_message("s1", "assistant", f"answer {i}")
    pod = Pod(world)
    turn = await (await pod.turn([("k8s_scale", SCALE)], "It awaits your approval.")).rest()
    await pod.decide(turn.approval)
    script = Script(RuntimeError("429 rate limit"), answer("Yes."))
    await ask(pod, script, "is web at 3?")
    sent = script.seen[-1]
    assert not [m for m in sent if m["role"] == "assistant" and "Console note" in m["content"]]
    asked = next(m["content"] for m in sent if m["role"] == "user" and "how many?" in m["content"])
    report = asked[asked.index("the message after that reply"):]
    assert "the reply to this was written" in asked and "not recorded" not in report
    assert sum(m["content"].count("Console note") for m in sent if m["role"] == "user") >= 6


@pytest.mark.parametrize("verdict", ["approve", "reject"])
async def test_an_answer_stopped_after_its_card_was_decided_is_still_saved(world, monkeypatch, verdict):
    monkeypatch.setattr(streaming, "SCREEN_SAVE_SECONDS", 0.0)
    pod = Pod(world)
    turn = await (await pod.turn([("k8s_scale", SCALE)], "The scale to 3 awaits your approval.")).until("approval_required")
    await pod.decide(turn.approval, verdict)
    await turn.until("content")  # the card's call is in the answer and its words have begun
    with pod.running():
        await turn.stream.aclose()
    while streaming._background_tasks:
        await asyncio.wait(list(streaming._background_tasks))
    rows = await world.db.get_messages("s1")
    assert [m.role for m in rows] == ["user", "assistant", "assistant"]
    assert rows[1].tool_calls[0]["approval_id"] == turn.approval and not rows[1].tool_calls[0].get("approval_status")
    assert ("was approved and executed" if verdict == "approve" else "was rejected") in rows[2].content


async def test_the_question_carries_the_facts_head_once(world, monkeypatch):
    monkeypatch.setattr(facts, "missing_tools", lambda *_: "Not offered in this turn.\n- metrics store: not read")
    pod = Pod(world)
    await ask(pod, Script(answer("web has 7 replicas.")), "how is web?", cluster="prod-east")
    second = Script(answer("Still 7."))
    await ask(pod, second, "and now?", cluster="staging-west")
    question = str([m for m in second.seen[0] if m["role"] == "user"][-1]["content"])
    assert question.count(facts.HEAD) == 1
    assert "Now is " in question and "this question reads <<<staging-west>>>" in question
    assert question.index("this question reads <<<staging-west>>>") < question.index("Not offered in this turn")


@pytest.mark.parametrize("shown", ["pending", "expired"])
async def test_a_stopped_answers_card_as_the_page_saved_it_is_still_listed(world, shown):
    pod = Pod(world)
    script = Script([chunk(calls=[call("k8s_scale", json.dumps(SCALE))], finish="tool_calls")], answer("It awaits approval."))
    await ask(pod, script, "scale web to 3")
    saved = (await world.db.get_messages("s1"))[-1]
    async with world.db.async_session() as db:
        await db.execute(update(Message).where(Message.id == saved.id).values(
            tool_calls=[{**saved.tool_calls[0], "approval_status": shown}]))
        await db.commit()
    nxt = Script(answer("No."))
    await ask(pod, nxt, "is web at 3 now?")
    assert "k8s_scale on <<<c1>>>: still waiting for approval" in read_by(nxt)


@pytest.mark.parametrize("status,card", [(None, False), ("pending", False), ("expired", False), ("executed", True), ("failed", True)])
def test_only_a_report_is_a_cards_own_message(status, card):
    call_ = {"approval_id": "ap", **({"approval_status": status} if status else {})}
    assert history_notes._of_a_card(NS(tool_calls=[call_], usage=None)) is card
