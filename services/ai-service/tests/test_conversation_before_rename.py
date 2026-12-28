"""A conversation saved before the metrics and log tools were renamed goes on: the model is offered the names there are
now, is sent none of the old calls, and a call of an old name is answered without ending the turn."""
import json
from types import SimpleNamespace

import pytest

from app.security import TokenPayload
from app.services.ai import streaming
from app.services.ai_service import AIService
from tests.test_tool_call_args import stream, text_chunk, tool_call_chunk

OLD = ("prometheus_query", "prometheus_metrics", "prometheus_labels", "prometheus_rules", "prometheus_targets",
       "loki_query", "loki_labels", "loki_patterns")
BLOCK = ("<details>\n<summary>🔧 <strong>{0}</strong></summary>\n\n<details>\n<summary><strong>📋 Arguments</strong></summary>\n\n"
         "```json\n{{}}\n```\n</details>\n\n<details>\n<summary><strong>📊 Results</strong></summary>\n\n```\n{0} said 1\n```\n</details>\n</details>\n\n")


@pytest.mark.asyncio
@pytest.mark.parametrize("perms", [("*",), ("ai.tool.*", "resource.*.read"), ("ai.tool.metrics_query", "ai.tool.prometheus_query", "resource.*.read")])
@pytest.mark.parametrize("old", OLD)
async def test_a_conversation_saved_under_the_old_names_goes_on(monkeypatch, old, perms):
    sent, saved, ran = [], [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append((role, content, kw))

        async def get_messages(self, sid):
            said = "".join(BLOCK.format(n) for n in OLD) + "CPU was high at noon."
            return [SimpleNamespace(id=1, role="user", content="cpu?", tool_calls=None),
                    SimpleNamespace(id=2, role="assistant", content=said, tool_calls=[
                        {"function": n, "args": json.dumps({"promql": "up", "query": "up"}), "result": "{}"} for n in OLD]),
                    SimpleNamespace(id=3, role="user", content="and now?", tool_calls=None)]

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            pass

        async def update_session_title(self, sid, title):
            pass

    async def get_db_service():
        return DB()

    async def ok(*a, **kw):
        return True

    async def none(*a, **kw):
        return None

    async def same(tools, service):
        return tools

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", ok)
    monkeypatch.setattr(streaming.budget_mod, "check", none)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same)
    replies = [stream([tool_call_chunk(old, '{"promql": "up"}')]), stream([text_chunk("Low now.")])]

    async def create(**kw):
        sent.append(json.loads(json.dumps(kw, default=str)))
        return replies.pop(0)

    service = AIService.__new__(AIService)
    service.__dict__.update(
        model="m", provider="openai", tier="default", user_role="read", cluster_name="self", tool_contexts={},
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_server=SimpleNamespace(last_redacted=None, last_access=None, last_requests=None), _authorization="Bearer t",
        token=TokenPayload(user_id="u1", role="member", email="a@b", matrix={"self": perms}), k8s_service=None)

    async def call(name, args):
        ran.append(name)
        return "{}"

    monkeypatch.setattr(service, "_call_tool_server", call, raising=False)
    events = [e async for e in streaming.session_chat_stream(service, "s1", "and now?")]
    first, second = sent
    offered = {t["function"]["name"] for t in first["tools"]}
    assert not offered & set(OLD) and "metrics_query" in offered
    assert not any(n in json.dumps(first, ensure_ascii=False) for n in OLD)
    answer = [m for m in second["messages"] if m["role"] == "tool"][-1]["content"]
    assert ran == [] and ("error" in answer or "not_permitted" in answer)
    assert saved[-1][0] == "assistant" and "Low now." in saved[-1][1] and any("Low now." in e for e in events)
