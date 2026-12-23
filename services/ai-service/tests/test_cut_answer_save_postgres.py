"""add_answer (database.py) against PostgreSQL: it waits for a save of the same answer under way (session-service's
AddAnswer locks the session's row the same way) and then adds nothing. Runs against the server named by
DBMIGRATE_TEST_DATABASE_URL in a throwaway database made from the ORM models; skipped when unset."""
import asyncio
import os
import uuid
from urllib.parse import urlsplit, urlunsplit

import pytest
from sqlalchemy import text

URL_ENV = "DBMIGRATE_TEST_DATABASE_URL"

pytestmark = pytest.mark.skipif(not os.getenv(URL_ENV), reason=f"{URL_ENV} not set: needs a PostgreSQL server")


@pytest.fixture
async def db():
    import asyncpg

    from app.database import Base, DatabaseService

    raw = os.environ[URL_ENV]
    name = f"ai_cut_answer_test_{uuid.uuid4().hex[:12]}"
    admin = await asyncpg.connect(raw)
    await admin.execute(f'CREATE DATABASE "{name}"')
    service = DatabaseService(urlunsplit(urlsplit(raw)._replace(scheme="postgresql+asyncpg", path="/" + name)))
    try:
        async with service.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await service.create_session("s1", user_id="u1", title="t")
        yield service
    finally:
        await service.engine.dispose()
        await admin.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
        await admin.close()


async def answers(db):
    return [m.content for m in await db.get_messages("s1") if m.role == "assistant"]


@pytest.mark.asyncio
async def test_a_save_under_way_elsewhere_is_waited_for_and_not_doubled(db):
    question = await db.add_message("s1", "user", "well?")
    async with db.engine.connect() as other:
        await other.execute(text("SELECT 1 FROM sessions WHERE id = 's1' FOR NO KEY UPDATE"))
        await other.execute(text("INSERT INTO messages (session_id, role, content, created_at) "
                                 "VALUES ('s1', 'assistant', 'from the page', now() AT TIME ZONE 'utc')"))
        save = asyncio.ensure_future(db.add_answer("s1", (question.id, "well?"), "from the server"))
        done, _ = await asyncio.wait({save}, timeout=0.5)
        assert not done
        await other.commit()
    assert await asyncio.wait_for(save, 10) is None
    assert await answers(db) == ["from the page"]


@pytest.mark.asyncio
async def test_only_the_question_that_was_asked_is_answered(db):
    first = await db.add_message("s1", "user", "well?")
    second = await db.add_message("s1", "user", "well?")  # the same words asked again
    assert await db.add_answer("s1", (first.id, "well?"), "late") is None
    assert (await db.add_answer("s1", (second.id, "well?"), "in time")).id
    assert await answers(db) == ["in time"]
