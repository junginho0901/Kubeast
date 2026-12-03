"""ai.askOnceMore (AI_ASK_ONCE_MORE, off by default) on a Claude subscription (provider claude-code), held to the API-key
loop: Claude Code's answer that called no tool and only says what it will read is asked about once, with the same text and
under the same conditions, and one more run of Claude Code reads with the tools within the turns
ai.providers.claudeCode.maxTurns leaves. Off, and with an API key, every request, event, saved answer and audit row is
what it was: fixtures/subscription_batch_before.json holds their hashes, written at the commit before
(UPDATE_SUBSCRIPTION_BATCH_BEFORE=1)."""
import hashlib
import json
import os
from pathlib import Path

import pytest

from app.services import claude_code
from app.services.ai import chat_steps, once_more
from tests.test_ask_once_more import ONE_SENTENCE
from tests.test_cause_conclusion import Chosen, answer
from tests.test_cause_mode_subscription import (DESCRIBE, DESCRIBE_2, DRAFT, FINAL, QUESTION, WRITTEN, ClaudeCode, _same_turn,
                                                api_replies, chat, kept, notes_of, records, shown, tool_rows,
                                                without_times)

BEFORE = Path(__file__).parent / "fixtures" / "subscription_batch_before.json"
ON = {"AI_ASK_ONCE_MORE": "true"}
ANNOUNCE = ONE_SENTENCE[2]  # "Let me check what is failing in shop-12 first."
ANNOUNCE_2 = ONE_SENTENCE[1]


def held_to_before(name, parts):
    """Each part hashed, against the hashes written at the commit before."""
    got = {k: hashlib.sha256(json.dumps(without_times(v), sort_keys=True, ensure_ascii=False, default=str).encode()
                             ).hexdigest() for k, v in parts.items()}
    if os.getenv("UPDATE_SUBSCRIPTION_BATCH_BEFORE") == "1":
        data = json.loads(BEFORE.read_text()) if BEFORE.exists() else {}
        data[name] = got
        BEFORE.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
        return
    assert got == json.loads(BEFORE.read_text())[name]


def turn_parts(turn):
    return {"events": turn.events, "saved": turn.saved, "sent": turn.sent, "rows": turn.rows, "ran": turn.ran,
            "claude_code": turn.cc.requests if turn.cc is not None else None,
            "conclusion": turn.chosen.calls if turn.chosen is not None else None}


def complete(turn):
    (row,) = [r for r in turn.rows if r["action"] == "ai.chat.complete"]
    return row


def asked_by(messages):
    return [m for m in messages if m["role"] == "user" and m["content"].endswith(once_more.READ_TEXT)]


# ---- what was before stays --------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["off", "on, nothing put off", "off, cause mode notes"])
async def test_a_subscriptions_turn_off_or_with_nothing_to_ask_is_the_bytes_it_was(monkeypatch, case):
    """The limit is the turns the commit before gave by default (10), so ai.providers.claudeCode.maxTurns' new default is
    not what these hold (test_chat_attachments_subscription holds that byte)."""
    if case == "off":
        cc, mode, env = ClaudeCode([(ANNOUNCE, [])]), "false", {}
    elif case == "on, nothing put off":
        cc, mode, env = ClaudeCode([("Checking.", [DESCRIBE]), (FINAL, [])]), "false", ON
    else:
        cc, mode, env = ClaudeCode([("Checking.", [DESCRIBE]), (DRAFT, [])], [(FINAL, [])], [(FINAL, [])]), "true", {}
    turn = await chat(monkeypatch, mode=mode, cc=cc, env=env, limit=10)
    held_to_before(f"once more: subscription {case}", turn_parts(turn))


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["false", "true"])
async def test_with_an_api_key_the_question_is_asked_with_the_bytes_it_was(monkeypatch, mode):
    """The API-key loop with the switch on (and the cause mode's notes before it): every request, event, saved answer and row."""
    replies = api_replies((ANNOUNCE, []), (ANNOUNCE_2, []), (ANNOUNCE, []), ("", [DESCRIBE]), (FINAL, []), (FINAL, []),
                          (FINAL, []))
    turn = await chat(monkeypatch, provider="anthropic", mode=mode, replies=replies, env=ON, limit=8)
    held_to_before(f"once more: api-key mode={mode}", turn_parts(turn))


# ---- a subscription is asked as with an API key -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_subscriptions_answer_that_read_nothing_goes_on_reading_in_one_more_run(monkeypatch):
    cc = ClaudeCode([(ANNOUNCE, [])], [("", [DESCRIBE]), (FINAL, [])])
    turn = await chat(monkeypatch, mode="false", cc=cc, env=ON, limit=20)
    assert len(cc.requests) == 2
    first, again = cc.requests
    # the request it started from, the answer, then the same text the API-key loop sends; the turns the first run left
    assert first["kw"] == {} and again["kw"] == {"turn_limit": 19}
    assert again["messages"] == first["messages"] + [{"role": "assistant", "content": ANNOUNCE},
                                                     {"role": "user", "content": once_more.READ_TEXT}]
    assert again["tools"] == first["tools"]
    # the answer stays where it was shown, a paragraph, then what the run read and wrote, on screen and saved
    assert shown(turn) == ANNOUNCE + once_more.PARAGRAPH + FINAL
    saved = kept(turn)["content"]
    assert saved.startswith(ANNOUNCE + "\n\n") and "k8s_describe_resource" in saved and saved.endswith(FINAL)
    assert tool_rows(turn) == [("k8s_describe_resource", 2, "success")]  # its iteration goes on from the first run's turn
    after = complete(turn)["after"]
    assert (after["tool_calls"], after["iterations"], after["model_calls"], after["finish_reason"]) == (1, 3, 3, "stop")


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [20, 3, 2])
async def test_the_same_answers_are_asked_once_more_as_with_an_api_key(monkeypatch, limit):
    """The same model on both paths: the question comes in the same place, never when fewer than two model calls are
    left, and the turn shows, saves and audits the same."""
    replies, cc = _same_turn([(ANNOUNCE, [])], [("", [DESCRIBE]), (FINAL, [])])
    api = await chat(monkeypatch, provider="anthropic", mode="false", replies=replies, env=ON, limit=limit)
    sub = await chat(monkeypatch, mode="false", cc=cc, env=ON, limit=limit)
    asked_api = [r for r in api.sent if asked_by(r["messages"][-1:])]
    asked_sub = [r for r in cc.requests if asked_by(r["messages"][-1:])]
    assert len(asked_api) == len(asked_sub) == (0 if limit == 2 else 1)
    assert len(cc.requests) == 1 + len(asked_sub)
    assert shown(sub) == shown(api) and kept(sub)["content"] == kept(api)["content"]
    assert tool_rows(sub) == tool_rows(api)
    keys = ("tool_calls", "iterations", "model_calls")
    assert [complete(sub)["after"][k] for k in keys] == [complete(api)["after"][k] for k in keys]


@pytest.mark.asyncio
async def test_a_second_answer_that_reads_nothing_again_is_not_asked_again(monkeypatch):
    cc = ClaudeCode([(ANNOUNCE, [])], [(ANNOUNCE_2, [])], [(FINAL, [])])
    turn = await chat(monkeypatch, mode="false", cc=cc, env=ON, limit=20)
    assert len(cc.requests) == 2
    assert shown(turn) == kept(turn)["content"] == ANNOUNCE + once_more.PARAGRAPH + ANNOUNCE_2


@pytest.mark.asyncio
@pytest.mark.parametrize("run", [[("Checking.", [DESCRIBE]), (ANNOUNCE, [])], [("Hello! How can I help?", [])]])
async def test_nothing_more_is_asked_of_an_answer_that_read_or_put_nothing_off(monkeypatch, run):
    cc = ClaudeCode(run, [(FINAL, [])])
    turn = await chat(monkeypatch, mode="false", cc=cc, env=ON, limit=20)
    assert len(cc.requests) == 1 and once_more.PARAGRAPH not in shown(turn)


@pytest.mark.asyncio
async def test_the_run_after_the_question_stopped_at_its_limit_is_closed_with_the_question_and_the_results(monkeypatch):
    cc = ClaudeCode([(ANNOUNCE, [])], [("", [DESCRIBE]), ("", [DESCRIBE_2]), "max_turns"])
    turn = await chat(monkeypatch, mode="false", cc=cc, replies=api_replies((FINAL, [])), env=ON, limit=3)
    assert cc.requests[1]["kw"] == {"turn_limit": 2}
    (closing,) = turn.sent
    messages = closing["messages"]
    assert messages[-3:-1] == [{"role": "assistant", "content": ANNOUNCE}, {"role": "user", "content": once_more.READ_TEXT}]
    last = messages[-1]["content"]
    assert last.startswith("Tool results so far") and last.endswith(chat_steps.final_message(QUESTION))
    assert "tools" not in closing
    assert kept(turn)["content"].startswith(ANNOUNCE + "\n\n") and kept(turn)["content"].endswith(FINAL)


@pytest.mark.asyncio
@pytest.mark.parametrize("error, mid_run", [(claude_code.ClaudeCodeBusy(), False), (RuntimeError("the run broke"), True)])
async def test_a_run_after_the_question_that_fails_ends_the_turn_as_a_failed_call_does_with_an_api_key(monkeypatch, error,
                                                                                                         mid_run):
    """As the API-key loop's call after the question: the turn fails with its error, the answer shown stays saved with
    what the run did, marked failed."""
    cc = ClaudeCode([(ANNOUNCE, [])], [("", [DESCRIBE]), error] if mid_run else [error])
    turn = await chat(monkeypatch, mode="false", cc=cc, env=ON, limit=20)
    assert len([e for e in turn.events if isinstance(e, dict) and "error" in e]) == 1
    (failed,) = [m for m in turn.saved if m["role"] == "assistant"]
    assert failed["usage"]["failed"] is True and failed["content"].startswith(ANNOUNCE)
    assert ("k8s_describe_resource" in failed["content"]) is mid_run
    row = complete(turn)
    assert row["result"] == "failure"
    assert (row["after"]["tool_calls"], row["after"]["iterations"]) == (int(mid_run), 1 + int(mid_run))
    if not mid_run:  # the same saved answer as the API-key loop's when its call after the question fails
        failing = RuntimeError("the provider broke")
        api = await chat(monkeypatch, provider="anthropic", mode="false", env=ON, limit=20,
                         replies=api_replies((ANNOUNCE, [])) + [failing, failing])
        (api_failed,) = [m for m in api.saved if m["role"] == "assistant"]
        assert api_failed["content"] == failed["content"] == ANNOUNCE


@pytest.mark.asyncio
@pytest.mark.parametrize("with_choice", [False, True])
async def test_with_the_cause_mode_the_notes_come_first_and_the_question_after_them_as_with_an_api_key(monkeypatch,
                                                                                                       with_choice):
    """ai.causeMode and ai.askOnceMore on together, the same model on both paths: the answers that read nothing get the
    notes first, then the question once, and with a model chosen for the cause conclusion that model writes the answer."""
    runs = ([(ANNOUNCE, [])], [(ANNOUNCE_2, [])], [(ANNOUNCE, [])], [("", [DESCRIBE]), (FINAL, [])], [(FINAL, [])],
            [(FINAL, [])])
    api_chosen = Chosen(answer(WRITTEN)) if with_choice else None
    sub_chosen = Chosen(answer(WRITTEN)) if with_choice else None
    replies, cc = _same_turn(*runs)
    api = await chat(monkeypatch, provider="anthropic", replies=replies, env=ON, limit=8, chosen=api_chosen)
    sub = await chat(monkeypatch, cc=cc, env=ON, limit=8, chosen=sub_chosen)
    api_last = api.sent[-1]["messages"]
    assert len(asked_by(api_last)) == 1 and len([r for r in cc.requests if asked_by(r["messages"][-1:])]) == 1
    api_notes = notes_of(api_last)
    sub_notes = [n[n.index("The answer above"):] for n in (r["messages"][-1]["content"] for r in cc.requests[1:])
                 if "Before you answer:" in n]
    assert api_notes and sub_notes == api_notes
    assert len(cc.requests) == 1 + len(sub_notes) + 1
    assert shown(sub) == shown(api) and kept(sub)["content"] == kept(api)["content"]
    assert records(sub) == records(api) and tool_rows(sub) == tool_rows(api)
    if with_choice:
        assert shown(sub).endswith(WRITTEN) and len(sub_chosen.calls) == len(api_chosen.calls) == 1
        assert kept(sub)["usage"]["cause_conclusion"]["wrote"] == "conclusion"
