"""ai.debugDump (AI_DEBUG_DUMP) on a Claude subscription: each tool call Claude Code makes is logged with its arguments, the
line the API-key loop writes for the same call, masked as it is; off, nothing is logged and the turn is the bytes it was
(test_subscription_parity_bytes.py)."""
import logging

import pytest

from app.services.ai import debug_dump
from tests import claude_code_fake as fake
from tests.test_cause_mode_subscription import api_replies, chat as cause_chat
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

SECRET = "Bearer abcdefghijklmnopqrstuvwxyz0123456789"
DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"})
WITH_SECRET = ("k8s_describe_resource", {"resource_type": "configmap", "resource_name": "ordering-settings",
                                         "namespace": "ordering", "note": f"Authorization: {SECRET}"})


def dump_lines(caplog) -> list:
    return [r.getMessage() for r in caplog.records if r.name == "kubeast.ai" and r.getMessage().startswith("[DUMP] Calling function")]


async def subscription(monkeypatch):
    return await fake.chat(monkeypatch, [
        fake.Response("Checking.", calls=[DESCRIBE, WITH_SECRET], stop="tool_use", id="m1"),
        fake.Response("ordering-api reads ordering-settings.", id="m2"),
        fake.Result(num_turns=2, result="ordering-api reads ordering-settings.", stop_reason="end_turn"),
    ], offered=("k8s_describe_resource",))


@pytest.mark.asyncio
async def test_each_call_of_a_subscription_is_logged_as_the_api_key_loop_logs_it(monkeypatch, slots_db, caplog):
    monkeypatch.setattr(debug_dump.settings, "AI_DEBUG_DUMP", True, raising=False)
    caplog.set_level(logging.INFO, logger="kubeast.ai")
    await subscription(monkeypatch)
    sub = dump_lines(caplog)
    caplog.clear()
    # the stand-in API stream gives each response's calls one index, so the API-key model makes its two calls in two responses
    await cause_chat(monkeypatch, provider="anthropic", mode="false", question=fake.QUESTION,
                     replies=api_replies(("Checking.", [DESCRIBE]), ("", [WITH_SECRET]),
                                         ("ordering-api reads ordering-settings.", [])))
    api = dump_lines(caplog)
    assert len(sub) == 2 and sub == api
    assert sub[0].startswith('[DUMP] Calling function k8s_describe_resource with args {"resource_type": "deployment"')
    assert SECRET not in sub[1] and "abcdefghijklmnopqrstuvwxyz" not in sub[1]


@pytest.mark.asyncio
async def test_off_a_subscription_logs_no_call(monkeypatch, slots_db, caplog):
    monkeypatch.setattr(debug_dump.settings, "AI_DEBUG_DUMP", False, raising=False)
    caplog.set_level(logging.DEBUG, logger="kubeast.ai")
    turn = await subscription(monkeypatch)
    assert dump_lines(caplog) == [] and not [r for r in caplog.records if r.getMessage().startswith("[DUMP]")]
    assert [t for t, _a in turn.ran] == ["k8s_describe_resource", "k8s_describe_resource"]
