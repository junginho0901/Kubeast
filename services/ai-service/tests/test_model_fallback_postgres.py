"""On PostgreSQL: a config's fallback list is replaced in one transaction, refuses a config that is gone, and a config
deleted outside ai-service, as the ModelConfig controller deletes it, takes the lists where it is either side.

Same throwaway database as tests/test_approval_interrupted_postgres.py; skipped when DBMIGRATE_TEST_DATABASE_URL is
unset."""

import os

import pytest
from sqlalchemy import text

from tests.test_approval_interrupted_postgres import URL_ENV, replicas  # noqa: F401

pytestmark = pytest.mark.skipif(not os.getenv(URL_ENV), reason=f"{URL_ENV} not set: needs a PostgreSQL server")


async def _config(db, name):
    return await db.create_model_config({"name": name, "provider": "openai", "model": "m", "api_key_env": "OPENAI_API_KEY"})


async def test_a_list_is_replaced_whole_and_refuses_a_config_that_is_gone(replicas):
    db, other = replicas
    a, b, c = await _config(db, "a"), await _config(db, "b"), await _config(db, "c")
    assert await db.set_model_fallbacks(a.id, [c.id, b.id])
    assert [x.name for x in await other.get_model_fallbacks(a.id)] == ["c", "b"]
    assert await other.set_model_fallbacks(a.id, [b.id])
    assert await db.list_model_fallback_ids() == {a.id: [b.id]}
    assert await db.set_model_fallbacks(a.id, [b.id + 1000]) is False
    assert await db.set_model_fallbacks(a.id, [b.id, b.id]) is False  # listed twice: the table's unique constraint
    assert await db.list_model_fallback_ids() == {a.id: [b.id]}  # a refused change leaves the list as it was
    assert await db.set_model_fallbacks(a.id, [a.id]) is False  # itself: the table's check constraint


async def test_a_config_deleted_outside_ai_service_takes_the_lists_it_is_in(replicas):
    db, other = replicas
    a, b, c = await _config(db, "a"), await _config(db, "b"), await _config(db, "c")
    await db.set_model_fallbacks(a.id, [b.id, c.id])
    await db.set_model_fallbacks(b.id, [c.id])
    async with other.engine.begin() as conn:
        await conn.execute(text("DELETE FROM model_configs WHERE name = 'b'"))
    assert await db.list_model_fallback_ids() == {a.id: [c.id]}
    async with other.engine.begin() as conn:
        await conn.execute(text("DELETE FROM model_configs WHERE name = 'a'"))
    assert await db.list_model_fallback_ids() == {}
