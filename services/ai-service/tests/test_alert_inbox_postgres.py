"""The alert inbox over several clusters on PostgreSQL: the cluster list, the count by cluster and the investigations of
rows of different clusters.

Runs against the server named by DBMIGRATE_TEST_DATABASE_URL, as the Go services' Postgres tests do, in a throwaway
database made from the ORM models; skipped when it is unset."""

import os
import uuid
from datetime import timedelta
from urllib.parse import urlsplit, urlunsplit

import pytest

from app.services.investigation import inbox, store
from tests.test_alert_inbox import NOW, put_in

URL_ENV = "DBMIGRATE_TEST_DATABASE_URL"

pytestmark = pytest.mark.skipif(not os.getenv(URL_ENV), reason=f"{URL_ENV} not set: needs a PostgreSQL server")


@pytest.fixture
async def db():
    import asyncpg

    from app.database import Base, DatabaseService

    raw = os.environ[URL_ENV]
    name = f"ai_inbox_test_{uuid.uuid4().hex[:12]}"
    admin = await asyncpg.connect(raw)
    await admin.execute(f'CREATE DATABASE "{name}"')
    service = DatabaseService(urlunsplit(urlsplit(raw)._replace(scheme="postgresql+asyncpg", path="/" + name)))
    try:
        async with service.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield service
    finally:
        await service.engine.dispose()
        await admin.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
        await admin.close()


async def test_the_list_and_counts_of_several_clusters(db):
    await put_in(db, "a")
    await put_in(db, "b", severity="warning")
    await put_in(db, "c", fp="c1")
    cutoff = NOW - timedelta(hours=8)
    rows, total, counts = await inbox.list_rows(db, cluster=["a", "b", "e"], stale_before=cutoff)
    assert sorted(r.cluster for r in rows) == ["a", "b"] and total == 2 and counts["firing"] == 2
    assert await inbox.firing_by_cluster(db, ["a", "b", "e"], stale_before=cutoff) == {"a": 1, "b": 1, "e": 0}
    assert await inbox.severities(db, ["a", "b"]) == ["critical", "warning"]
    assert await inbox.list_rows(db, cluster=[], stale_before=cutoff) == ([], 0, {"firing": 0, "stale": 0, "resolved": 0})
    assert await inbox.firing_by_cluster(db, [], stale_before=cutoff) == {}
    of_b = await store.insert(db, cluster="b", fingerprint="fp1", status="done", received_at=NOW)
    found = await inbox.investigations_for(db, rows)
    assert {(r.cluster, found[r.id].id) for r in rows if r.id in found} == {("b", of_b)}
