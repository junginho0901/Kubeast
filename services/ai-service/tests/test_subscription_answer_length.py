"""A model setting's answer length (options.max_tokens, app/services/ai/limits.py) on a Claude subscription: each Claude Code
run of that setting, a chat turn, a plain completion, a streamed one, the closing call of a turn stopped at its limit and the
setting's Test, gets it as CLAUDE_CODE_MAX_OUTPUT_TOKENS (code.claude.com/docs/en/env-vars, Claude Code 2.1.330 in SDK
0.2.187), and a call's own max_tokens, the chat's default when the setting names none, is not what reaches Claude Code.
A setting with no answer length, or one a save would refuse, sends the runs it sent (test_subscription_parity_bytes.py)."""
import json

import pytest

from app.services import claude_code
from app.services.provider_adapter import ProviderAdapter
from tests import claude_code_fake as fake
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

ENV = claude_code.MAX_OUTPUT_ENV
TOOLS = [{"type": "function", "function": {"name": "list_clusters", "description": "List clusters",
                                           "parameters": {"type": "object", "properties": {}}}}]
DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"})


async def run_tool(name, args, turn, call_id=None):
    return [], json.dumps({"ok": name})


async def every_run(adapter: ProviderAdapter) -> None:
    """A turn, a completion, a streamed completion and the adapter's non-streamed one, each with the chat's own 4,096."""
    cc = adapter.claude_code
    [e async for e in cc.turn(messages=[{"role": "user", "content": "how many?"}], tools=TOOLS, run_tool=run_tool,
                              out=claude_code.TurnResult())]
    await cc.complete([{"role": "user", "content": "sum up"}])
    stream = await adapter.chat.completions.create(messages=[{"role": "user", "content": "sum up"}], stream=True, max_tokens=4096)
    [c async for c in stream]
    await adapter.chat.completions.create(messages=[{"role": "user", "content": "sum up"}], max_tokens=4096)


SCRIPT = [fake.Response("ok"), fake.Result(result="ok", stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_the_settings_answer_length_is_every_runs_output_limit(monkeypatch, slots_db):
    sdk = fake.install(monkeypatch, SCRIPT)
    adapter = ProviderAdapter(provider="claude-code", model="claude-haiku-5-5", api_key="t", options={"max_tokens": 1234})
    await every_run(adapter)
    assert len(sdk.state["options"]) == 4
    assert [fake.env_of(sdk, i)[ENV] for i in range(4)] == ["1234"] * 4
    # nothing else of a run changes: the same options as a setting without it, but for the one variable
    with_it = fake.options_of(sdk)
    sdk.state["options"].clear()
    await every_run(ProviderAdapter(provider="claude-code", model="claude-haiku-5-5", api_key="t"))
    without = fake.options_of(sdk)
    for a, b in zip(with_it, without):
        assert {k: v for k, v in a["env"].items() if k != ENV} == b["env"] and ENV not in b["env"]
        assert (a["options"], a["prompt"], a["servers"]) == (b["options"], b["prompt"], b["servers"])


@pytest.mark.asyncio
@pytest.mark.parametrize("options", [None, {}, {"temperature": 0.2}, {"max_tokens": 0}, {"max_tokens": "8000"},
                                     {"max_tokens": True}, {"max_tokens": 5_000_000}, {"tool_result_chars": 20000}])
async def test_a_setting_without_a_valid_answer_length_leaves_claude_codes_own(monkeypatch, slots_db, options):
    sdk = fake.install(monkeypatch, SCRIPT)
    await every_run(ProviderAdapter(provider="claude-code", model="claude-haiku-5-5", api_key="t", options=options))
    assert all(ENV not in fake.env_of(sdk, i) for i in range(4))


def test_an_inherited_variable_of_that_name_is_blanked_like_any_other(monkeypatch, tmp_path):
    monkeypatch.setenv(ENV, "999")
    assert claude_code.child_env("t", str(tmp_path))[ENV] == ""
    assert claude_code.child_env("t", str(tmp_path), 2048)[ENV] == "2048"


@pytest.mark.asyncio
async def test_a_chat_turn_and_its_closing_call_carry_it(monkeypatch, slots_db):
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_MAX_TURNS", 1, raising=False)
    turn = await fake.chat(monkeypatch, [
        [fake.Response("Checking.", calls=[DESCRIBE], stop="tool_use", id="m1"),
         fake.Result("error_max_turns", is_error=True, num_turns=2, stop_reason="tool_use")],
        [fake.Response("From what was read: 1 pod.", id="m3"), fake.Result(result="From what was read: 1 pod.")],
    ], answer_tokens=777, model_options={"max_tokens": 777})
    assert [fake.env_of(turn.sdk, i)[ENV] for i in range(2)] == ["777", "777"]
    assert fake.shown(turn).endswith("From what was read: 1 pod.")


@pytest.mark.asyncio
async def test_the_settings_test_runs_with_it(monkeypatch, slots_db):
    from app import api_public

    sdk = fake.install(monkeypatch, [fake.Response("ok"), fake.Result(result="ok")])
    body = {"provider": "claude-code", "model": "claude-haiku-5-5", "api_key": "sk-ant-oat01-test", "options": {"max_tokens": 64}}
    out = await api_public._test_model_connection(dict(body))
    assert out["success"] is True and fake.env_of(sdk)[ENV] == "64"
    await api_public._test_model_connection({k: v for k, v in body.items() if k != "options"})
    assert ENV not in fake.env_of(sdk)
