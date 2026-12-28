"""An AI Chat answer on a Claude subscription driven end to end, as CI runs it: the repository's CI has no e2e job (e2e with
kind and a model stays local, .github/workflows/ci.yaml), so this runs in the ai-service pytest job. A person's request to
POST /api/v1/ai/sessions/{id}/chat, signed in with a token, goes through the real route, the model setting stored in the
database (provider claude-code, its token in ai-service's environment), the service built for it, the chat stream and
ClaudeCodeChat, to a stand-in Claude Agent SDK (tests/claude_code_fake.py) that plays a model response calling a tool
through the in-process tool server, then answers. Only the tool's answer from tool-server, the audit store and the
cluster's features are stood in. It holds what the person gets (the events, the answer saved with its tool block), what is
recorded (the tool call's row and the turn's ai.chat.complete with the run's tokens), what Claude Code is given (the
model, the token as CLAUDE_CODE_OAUTH_TOKEN and nothing of ai-service's own environment, no built-in tool, only the
chat's tools), the next question's history without the tool block, and a run that fails."""
import json
import time
from types import SimpleNamespace

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from app.services.ai.chat_steps import unread_note
from app import api, security
from app.database import DatabaseService
from app.services import audit_writer, claude_code, model_config_service as mcs
from app.services.ai_service import AIService
from tests import claude_code_fake as fake
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

TOKEN = "sk-ant-oat01-" + "e" * 40
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
QUESTION = "How many pods does ordering-api run?"
GET = ("k8s_get_resources", {"resource_type": "pods", "namespace": "ordering"})
USAGE = {"input_tokens": 120, "cache_read_input_tokens": 3000, "cache_creation_input_tokens": 400, "output_tokens": 80}


def person_token():
    now = int(time.time())
    return jwt.encode({"sub": "u1", "email": "ann@example.com", "role": "Admin", "permissions": {"*": ["*"]}, "tv": 0,
                       "iss": security.JWT_ISSUER, "aud": security.JWT_AUDIENCE, "iat": now, "exp": now + 300},
                      KEY, algorithm="RS256")


@pytest.fixture
async def install(tmp_path, monkeypatch, slots_db):
    """The database with the subscription as the active model and a session of u1's; the audit rows and tool-server's
    answers kept."""
    from tests.test_v079_switches_off import V079_SWITCHES

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", TOKEN)
    monkeypatch.setenv("DATABASE_PASSWORD_OF_AI_SERVICE", "never-for-claude-code")
    monkeypatch.setattr(mcs.settings, "OPENAI_API_KEY", "", raising=False)
    db = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/e2e.db")
    await db.init_db()

    async def get():
        return db

    for module in ("app.services.model_config_service", "app.database"):
        monkeypatch.setattr(f"{module}.get_db_service", get)
    await db.create_model_config({"name": "subscription", "provider": "claude-code", "model": "claude-haiku-5-5",
                                  "api_key_env": "CLAUDE_CODE_OAUTH_TOKEN", "is_default": True})
    await db.create_session("s1", user_id="u1")
    key = SimpleNamespace(key=KEY.public_key())
    monkeypatch.setattr(security, "_jwk_client", SimpleNamespace(get_signing_key_from_jwt=lambda _t: key))
    monkeypatch.setattr(security, "AUTH_TOKEN_VERSION_URL", "")
    rows, ran = [], []

    async def write(**kw):
        rows.append(json.loads(json.dumps(kw, default=str)))
        return True

    async def ready():
        return True, None

    async def required():
        return None

    async def same_tools(tools, service):
        return tools

    async def no_budget(*a, **kw):
        return None

    async def tool_server(self, function_name, function_args, tool_context):
        ran.append((function_name, dict(function_args)))
        return json.dumps({"kind": "PodList", "items": [{"name": "ordering-api-1", "status": "Running"}]})

    from app.services.ai import streaming

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "audit_ready", ready)
    monkeypatch.setattr(audit_writer, "require_audit_ready", required)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr(AIService, "_execute_function_with_context", tool_server)
    api._invalidate_caches()
    mcs.invalidate_model_config_cache()
    yield SimpleNamespace(db=db, rows=rows, ran=ran)
    api._invalidate_caches()
    mcs.invalidate_model_config_cache()
    await db.engine.dispose()


async def ask(question=QUESTION):
    from main import app

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://kubeast") as client:
        res = await client.post("/api/v1/ai/sessions/s1/chat", json={"message": question},
                                headers={"Authorization": f"Bearer {person_token()}", "X-Cluster-Name": "self"})
    assert res.status_code == 200, res.text
    events = []
    for line in res.text.split("\n"):
        if line.startswith("data: "):
            body = line[len("data: "):]
            events.append(body if body == "[DONE]" else json.loads(body))
    return events


def text_of(events):
    return "".join(e.get("content", "") for e in events if isinstance(e, dict))


ANSWER = [fake.Response("Reading the pods.", calls=[GET], stop="tool_use", usage=USAGE, id="m1"),
          fake.Response("ordering-api runs 1 pod, and it is Running.", pieces=["ordering-api runs 1 pod, ", "and it is Running."],
                        usage=USAGE, id="m2"),
          fake.Result(num_turns=2, result="ordering-api runs 1 pod, and it is Running.", usage=USAGE, stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_a_subscriptions_answer_goes_from_the_route_to_the_saved_answer_and_its_rows(install, monkeypatch):
    sdk = fake.install(monkeypatch, [ANSWER, [fake.Response("Still 1 pod.", usage=USAGE, id="m3"),
                                              fake.Result(result="Still 1 pod.", usage=USAGE, stop_reason="end_turn")]])
    events = await ask()
    assert events[-1] == "[DONE]" and not [e for e in events if isinstance(e, dict) and e.get("error")]
    info = next(e["model_info"] for e in events if isinstance(e, dict) and "model_info" in e)
    assert (info["provider"], info["model"]) == ("claude-code", "claude-haiku-5-5")
    (call,) = [e for e in events if isinstance(e, dict) and "function" in e]
    assert (call["function"], call["args"], call["call_id"]) == (GET[0], GET[1], 0)
    assert text_of(events) == "Reading the pods.\n\nordering-api runs 1 pod, and it is Running."
    assert install.ran == [GET]
    # what the person reads again: the answer saved with its tool block, after their question
    saved = await install.db.get_messages("s1")
    assert [m.role for m in saved] == ["user", "assistant"] and saved[0].content == QUESTION
    assert saved[1].content.startswith("Reading the pods.") and "<details" in saved[1].content and GET[0] in saved[1].content
    assert saved[1].content.endswith("ordering-api runs 1 pod, and it is Running.")
    # what is recorded: the tool call as the person, the turn with the run's tokens
    (tool_row,) = [r for r in install.rows if r["action"] == "ai.tool.call"]
    assert (tool_row["actor_user_id"], tool_row["result"], tool_row["after"]["tool"]) == ("u1", "success", GET[0])
    (done_row,) = [r for r in install.rows if r["action"] == "ai.chat.complete"]
    after = done_row["after"]
    want = claude_code.usage_of(USAGE)
    assert (done_row["result"], after["provider"], after["model"], after["tool_calls"]) == ("success", "claude-code", "claude-haiku-5-5", 1)
    assert (after["prompt_tokens"], after["completion_tokens"], after["model_calls"]) == (want["prompt_tokens"], want["completion_tokens"], 2)
    # what Claude Code was given
    (prompt, options), = sdk.state["options"][:1]
    env = vars(options)["env"]
    assert (options.model, options.tools, options.setting_sources) == ("claude-haiku-5-5", [], [])
    assert env["CLAUDE_CODE_OAUTH_TOKEN"] == TOKEN and env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] == "1"
    assert env["DATABASE_PASSWORD_OF_AI_SERVICE"] == "" and env.get("OPENAI_API_KEY", "") == ""
    assert f"mcp__kubeast__{GET[0]}" in options.allowed_tools and all(t.startswith("mcp__kubeast__") for t in options.allowed_tools)
    assert prompt == QUESTION and options.system_prompt
    # the next question: the earlier answer is history without its tool block
    events = await ask("And now?")
    assert events[-1] == "[DONE]" and text_of(events) == f"Still 1 pod.\n\n{unread_note('and now')}"
    later, _ = sdk.state["options"][1]
    assert later.startswith("Conversation so far:\n<<<\nUser: " + QUESTION) and later.endswith("Current request:\nAnd now?")
    assert "ordering-api runs 1 pod, and it is Running." in later and "<details" not in later


@pytest.mark.asyncio
async def test_a_run_that_fails_ends_the_answer_with_the_reason_and_keeps_what_it_did(install, monkeypatch):
    fake.install(monkeypatch, [fake.Response("Reading the pods.", calls=[GET], stop="tool_use", id="m1"),
                               fake.Result("error_during_execution", is_error=True, num_turns=1, result="API Error: 529 overloaded",
                                           errors=["overloaded"])])
    events = await ask()
    (failed,) = [e for e in events if isinstance(e, dict) and e.get("error")]
    assert "overloaded" in failed["error"] and events[-1] == "[DONE]"
    saved = await install.db.get_messages("s1")
    assert [m.role for m in saved] == ["user", "assistant"] and GET[0] in saved[1].content
    (done_row,) = [r for r in install.rows if r["action"] == "ai.chat.complete"]
    assert done_row["result"] == "failure" and done_row["after"]["provider"] == "claude-code"
