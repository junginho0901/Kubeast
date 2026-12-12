"""Incidents on PostgreSQL: the grouping, the incident's investigation locked on its row (two presses at once queue one) and
an incident deleted while its alerts stay, ungrouped (ON DELETE SET NULL).

Runs against the server named by DBMIGRATE_TEST_DATABASE_URL, in a throwaway database made from the ORM models; skipped
when it is unset."""

import asyncio
import os
import uuid
from datetime import datetime, timedelta
from urllib.parse import urlsplit, urlunsplit

import pytest
from sqlalchemy import delete, func, select

from app.services.investigation import inbox, incidents

URL_ENV = "DBMIGRATE_TEST_DATABASE_URL"
NOW = datetime(2026, 12, 10, 3, 0, 0)

pytestmark = pytest.mark.skipif(not os.getenv(URL_ENV), reason=f"{URL_ENV} not set: needs a PostgreSQL server")


@pytest.fixture
async def dbs():
    import asyncpg

    from app.database import Base, DatabaseService

    raw = os.environ[URL_ENV]
    name = f"ai_incident_test_{uuid.uuid4().hex[:12]}"
    admin = await asyncpg.connect(raw)
    await admin.execute(f'CREATE DATABASE "{name}"')
    url = urlunsplit(urlsplit(raw)._replace(scheme="postgresql+asyncpg", path="/" + name))
    made = [DatabaseService(url), DatabaseService(url)]
    try:
        async with made[0].engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield made
    finally:
        for db in made:
            await db.engine.dispose()
        await admin.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
        await admin.close()


async def put(db, fp, group="g1"):
    starts = NOW - timedelta(minutes=5)
    await inbox.record(
        db, cluster="self", fingerprint=fp, firing=True, starts_at=starts, ends_at=None,
        labels={"alertname": "A", "severity": "critical", "namespace": "apps"}, annotations={}, generator_url="",
        alertmanager_url="", receiver="kubeast", group_key=group, now=NOW,
    )
    return await incidents.group_new(db, "self", fp, starts, NOW)


async def test_alerts_of_one_group_are_one_incident_and_two_presses_queue_one_investigation(dbs):
    db, other = dbs
    assert [await put(db, "a"), await put(db, "b"), await put(other, "c")] == ["", "auto", "auto"]
    found, total = await incidents.list_incidents(db, "self", "", 50, 0)
    assert total == 1 and len(found[0][1]) == 3
    incident, rows = found[0]

    async def record(_inv_id):
        await asyncio.sleep(0.2)
        return True

    results = await asyncio.gather(
        incidents.queue_investigation(db, incident, rows, requested_by="a@x", now=NOW, record=record),
        incidents.queue_investigation(other, incident, rows, requested_by="b@x", now=NOW, record=record),
    )
    assert sorted(started for _, started in results) == [False, True]
    assert results[0][0] == results[1][0]  # the one that did not start was given the id of the one that did


async def test_alerts_of_one_group_arriving_at_once_on_two_replicas_make_one_incident(dbs):
    db, other = dbs
    names = [f"fp{i}" for i in range(6)]
    for i, fp in enumerate(names):  # stored first, grouped together below
        starts = NOW - timedelta(minutes=5)
        await inbox.record(
            (db, other)[i % 2], cluster="self", fingerprint=fp, firing=True, starts_at=starts, ends_at=None,
            labels={"alertname": "A", "severity": "critical", "namespace": "apps"}, annotations={}, generator_url="",
            alertmanager_url="", receiver="kubeast", group_key="same", now=NOW,
        )
    await asyncio.gather(*(incidents.group_new((db, other)[i % 2], "self", fp, NOW - timedelta(minutes=5), NOW) for i, fp in enumerate(names)))
    found, total = await incidents.list_incidents(db, "self", "", 50, 0)
    assert total == 1 and len(found[0][1]) == 6


async def test_deleting_an_incident_leaves_its_alerts_ungrouped(dbs):
    from app.database import AlertIncident, AlertInboxItem

    db, _ = dbs
    await put(db, "a")
    await put(db, "b")
    incident = (await incidents.list_incidents(db, "self", "", 50, 0))[0][0][0]
    async with db.async_session() as s:
        await s.execute(delete(AlertIncident).where(AlertIncident.id == incident.id))
        await s.commit()
        left = (await s.execute(select(func.count()).select_from(AlertInboxItem).where(AlertInboxItem.incident_id.is_(None)))).scalar()
    assert left == 2
