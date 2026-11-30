"""A row that lands shows the audit table takes rows, so a refusal readiness cached (up to READY_TTL_SEC) ends with it:
an approval pressed right after a chat row was stored is not answered 503 from a probe that failed a moment before.
For a row written on its own and for one written in the caller's transaction (it lands with commit_row). On a
SQLAlchemy connection to sqlite standing in under a postgresql URL, as test_audit_fail_closed.py does."""
import time
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

import app.database
from app.services import audit_writer

COLUMNS = ("service, action, actor_user_id, actor_email, target_user_id, target_email, target_type, target_id, "
           "before, after, request_ip, user_agent, request_id, path, cluster, namespace, result, error")


@pytest.fixture
async def engine(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'audit.db'}")
    async with engine.begin() as conn:
        await conn.execute(text(f"CREATE TABLE auth_audit_logs (id INTEGER PRIMARY KEY, {COLUMNS})"))

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://stand-in", engine=engine)

    monkeypatch.setenv("AUDIT_FAIL_CLOSED", "true")
    monkeypatch.setattr(app.database, "get_db_service", db)
    yield engine
    await engine.dispose()


def _refused_a_moment_ago():
    audit_writer._ready_cache.update(at=time.monotonic(), ok=False, error="timeout")


async def test_a_row_written_on_its_own_ends_a_cached_refusal(engine, capsys):
    _refused_a_moment_ago()
    with pytest.raises(audit_writer.AuditUnavailable):
        await audit_writer.require_audit_ready()

    assert await audit_writer.write_audit(action="ai.chat.send") is True
    assert await audit_writer.audit_ready() == (True, None)
    await audit_writer.require_audit_ready()  # no raise
    capsys.readouterr()


async def test_a_row_in_the_callers_transaction_ends_it_once_committed(engine, capsys):
    _refused_a_moment_ago()
    async with engine.connect() as conn:
        await conn.begin()
        assert await audit_writer.write_audit(action="ai.tool.interrupt", conn=conn) is True
        assert (await audit_writer.audit_ready())[0] is False, "not landed before the commit"
        await audit_writer.commit_row(conn, action="ai.tool.interrupt")
    assert await audit_writer.audit_ready() == (True, None)
    capsys.readouterr()


async def test_a_row_inserted_before_a_failure_does_not_end_it_when_it_commits(engine, capsys):
    """Another write fails between a row's insert into its caller's transaction and the commit: the commit says the
    table took the row when it was inserted, before that failure, so the failure stands and the next check probes a
    write."""
    async with engine.connect() as conn:
        await conn.begin()
        assert await audit_writer.write_audit(action="ai.tool.interrupt", conn=conn) is True
        audit_writer._write_failed("ai.chat.send", RuntimeError("audit table refuses rows"))
        await audit_writer.commit_row(conn, action="ai.tool.interrupt")
    assert audit_writer._write_broken is True and audit_writer._ready_cache["at"] == 0.0
    assert not audit_writer._row_seen, "taken by the commit"
    capsys.readouterr()


async def test_a_row_inserted_after_a_failure_ends_it_when_it_commits(engine, capsys):
    audit_writer._write_failed("ai.chat.send", RuntimeError("audit table refuses rows"))
    async with engine.connect() as conn:
        await conn.begin()
        assert await audit_writer.write_audit(action="ai.tool.interrupt", conn=conn) is True
        assert audit_writer._write_broken is True, "not landed before the commit"
        await audit_writer.commit_row(conn, action="ai.tool.interrupt")
    assert audit_writer._write_broken is False and await audit_writer.audit_ready() == (True, None)
    capsys.readouterr()


async def test_two_rows_count_from_the_first_rows_write(engine, capsys):
    """A failure between two rows of one transaction: the commit lands both and counts from the first, so it stands."""
    async with engine.connect() as conn:
        await conn.begin()
        assert await audit_writer.write_audit(action="ai.tool.interrupt", conn=conn) is True
        audit_writer._write_failed("ai.chat.send", RuntimeError("audit table refuses rows"))
        assert await audit_writer.write_audit(action="ai.tool.interrupt", conn=conn) is True
        await audit_writer.commit_row(conn, action="ai.tool.interrupt")
    assert audit_writer._write_broken is True and audit_writer._ready_cache["at"] == 0.0
    capsys.readouterr()


async def test_a_commit_of_no_row_of_ours_ends_no_refusal(engine, capsys):
    """A transaction write_audit put no row in: its commit says nothing of the audit table."""
    _refused_a_moment_ago()
    async with engine.connect() as conn:
        await conn.begin()
        await audit_writer.commit_row(conn, action="ai.tool.interrupt")
    assert (await audit_writer.audit_ready())[0] is False
    capsys.readouterr()


async def test_a_row_that_fails_still_drops_the_cache_to_probe_a_write(engine, capsys):
    audit_writer._ready_cache.update(at=time.monotonic(), ok=True, error=None)
    async with engine.begin() as conn:
        await conn.execute(text("DROP TABLE auth_audit_logs"))
    assert await audit_writer.write_audit(action="ai.chat.send") is False
    assert audit_writer._ready_cache["at"] == 0.0 and audit_writer._write_broken is True
    capsys.readouterr()
