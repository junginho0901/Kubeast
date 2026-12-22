"""main.app under uvicorn for test_shutdown_saves_cut_answer.py: the model and the sign-in stand-ins, the rest real
(lifespan, middleware, the chat route, with_keepalive, DatabaseService on sqlite). argv: database file, port."""
import asyncio
import sys
from types import SimpleNamespace

from tests import conftest  # noqa: F401  (the settings stub)

import uvicorn

import app.database
import main
from app import api
from app.security import require_auth
from app.services.ai import streaming
from app.services.ai_service import AIService


async def answer():
    delta = SimpleNamespace(content="Two pods are", tool_calls=None)
    yield SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason=None)], usage=None)
    await asyncio.Event().wait()


async def create(**kwargs):
    return answer()


service = SimpleNamespace(
    model="claude-haiku-5-5", provider="openai", user_role="admin", tier="default", cluster_name="self",
    client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
    tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
    _sanitize_history_content=lambda role, content: content,
    _build_language_directive=lambda message: "Answer in English.",
    _get_tools_definition=lambda: [],
    _filter_tools_for_output_preference=lambda tools, message: tools,
    _detect_write_intent=lambda message: False,
)
service.session_chat_stream = lambda *a, **kw: AIService.session_chat_stream(service, *a, **kw)


async def nothing(*a, **kw):
    return None


async def same_tools(tools, service_):
    return tools


async def build(*a, **kw):
    return service


async def prepare(url):
    db = app.database.DatabaseService(url)
    await db.init_db()
    await db.create_session("s1", user_id="u1", title="t")
    await db.engine.dispose()


if __name__ == "__main__":
    url = "sqlite+aiosqlite:///" + sys.argv[1]
    asyncio.run(prepare(url))
    app.database.db_service = app.database.DatabaseService(url)
    app.database.db_initialized = app.database.interrupted_checked = True
    api._authorize_session_access, api._build_ai_service = nothing, build
    streaming.budget_mod.check = nothing
    from app.services import audit_writer
    from app.services.ai import features

    features.gate_tools = same_tools
    audit_writer.write_audit = nothing
    main.app.dependency_overrides[require_auth] = lambda: None
    uvicorn.run(main.app, host="127.0.0.1", port=int(sys.argv[2]), timeout_graceful_shutdown=1)
