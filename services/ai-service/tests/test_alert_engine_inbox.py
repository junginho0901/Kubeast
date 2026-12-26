"""POST /internal/alerts/engine: the alert engine's alerts, by the internal token alone, stored with source "engine" and
held to half of the automatic investigations' hourly cap."""

from datetime import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import api_alert_engine
from app.services.investigation import store, webhook
from app.services.investigation.settings import InvestigationSettings

NOW = datetime(2026, 10, 20, 3, 0, 0)
TOKEN = {"X-Internal-Token": "internal-secret"}


@pytest.fixture
async def sqlite_db(tmp_path):
    from app.database import DatabaseService

    db = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/engine.db")
    await db.init_db()
    yield db
    await db.engine.dispose()


def message(*names, receiver="kubeast-engine"):
    return {
        "version": "4", "receiver": receiver, "groupKey": "kubeast-engine",
        "alerts": [{"status": "firing", "labels": {"alertname": n, "severity": "critical"}, "annotations": {},
                    "startsAt": "2026-10-20T02:50:00Z", "fingerprint": n} for n in names],
    }


def client(monkeypatch, db, **settings):
    cfg = InvestigationSettings(enabled=True, daily_token_budget=0, **settings)
    monkeypatch.setenv("INTERNAL_API_TOKEN", "internal-secret")
    monkeypatch.setattr(api_alert_engine.inv_settings, "load", lambda: cfg)

    async def database():
        return db

    async def exists(_db, cluster):
        return cluster == "self"

    monkeypatch.setattr(api_alert_engine, "get_db_service", database)
    monkeypatch.setattr(api_alert_engine.store, "cluster_exists", exists)
    monkeypatch.setattr(api_alert_engine, "utcnow", lambda: NOW)
    app = FastAPI()
    app.include_router(api_alert_engine.router, prefix="/internal/alerts")
    return TestClient(app), cfg


async def rows(db):
    from sqlalchemy import select

    from app.database import AlertInboxItem

    async with db.async_session() as s:
        return {r.alertname: r.source for r in (await s.execute(select(AlertInboxItem))).scalars().all()}


@pytest.mark.asyncio
async def test_only_the_internal_token_writes_engine_alerts(monkeypatch, sqlite_db):
    c, cfg = client(monkeypatch, sqlite_db, max_per_hour=0, automatic=False)
    url = "/internal/alerts/engine?cluster=self"
    for headers in ({}, {"X-Internal-Token": "wrong"}, {"Authorization": "Bearer internal-secret"}):
        assert c.post(url, json=message("a"), headers=headers).status_code == 401
    assert await rows(sqlite_db) == {}
    assert c.post(url, json=message("a"), headers=TOKEN).status_code == 200
    assert c.post("/internal/alerts/engine?cluster=other", json=message("b"), headers=TOKEN).status_code == 404
    # a webhook that names the engine as its receiver is a webhook still
    await webhook.gate_and_queue(sqlite_db, cfg, "self", webhook.AmWebhook.model_validate(message("w")), NOW)
    assert await rows(sqlite_db) == {"a": "engine", "w": "webhook"}


@pytest.mark.asyncio
async def test_the_engine_takes_half_of_the_hourly_cap(monkeypatch, sqlite_db):
    c, cfg = client(monkeypatch, sqlite_db, max_per_hour=4, automatic=True)
    r = c.post("/internal/alerts/engine?cluster=self", json=message("a", "b", "c"), headers=TOKEN).json()
    assert (r["accepted"], r["skipped"]) == (2, 1)
    # the other half stays for Alertmanager's
    counts = await webhook.gate_and_queue(sqlite_db, cfg, "self", webhook.AmWebhook.model_validate(message("d", "e", "f")), NOW)
    assert (counts["accepted"], counts["skipped"]) == (2, 1)
    assert await store.count_since(sqlite_db, store.hour_ago(NOW), engine=True) == 2


def one(name, fingerprint, starts="2026-10-20T02:50:00Z", **annotations):
    return webhook.AmWebhook.model_validate({
        "version": "4", "receiver": "r", "groupKey": "kubeast-engine",
        "alerts": [{"status": "firing", "labels": {"alertname": name, "severity": "critical"}, "annotations": annotations,
                    "startsAt": starts, "fingerprint": fingerprint}],
    })


async def inbox_rows(db):
    from sqlalchemy import select

    from app.database import AlertInboxItem

    async with db.async_session() as s:
        return list((await s.execute(select(AlertInboxItem).order_by(AlertInboxItem.starts_at))).scalars().all())


@pytest.mark.asyncio
async def test_the_engines_alerts_are_grouped_by_their_names(sqlite_db):
    cfg = InvestigationSettings(enabled=True, automatic=False)
    for name, fingerprint in (("NodeDown", "a"), ("CertExpiry", "b")):
        await webhook.gate_and_queue(sqlite_db, cfg, "self", one(name, fingerprint), NOW, source="engine")
    assert {r.incident_id or "" for r in await inbox_rows(sqlite_db)} == {""}
    await webhook.gate_and_queue(sqlite_db, cfg, "self", one("NodeDown", "c"), NOW, source="engine")
    grouped = {r.fingerprint: r.incident_id for r in await inbox_rows(sqlite_db)}
    assert grouped["a"] and grouped["a"] == grouped["c"] and not grouped["b"]
    # a webhook keeps the group key its sender gave
    await webhook.gate_and_queue(sqlite_db, cfg, "self", one("Other", "d"), NOW)
    assert {r.fingerprint: r.group_key for r in await inbox_rows(sqlite_db)}["d"] == "kubeast-engine"


@pytest.mark.asyncio
async def test_a_new_start_of_the_engine_ends_the_older_firing_row(sqlite_db):
    cfg = InvestigationSettings(enabled=True, automatic=False)
    later = "2026-10-20T02:55:00Z"
    for fingerprint, source in (("a", "engine"), ("w", "webhook")):
        await webhook.gate_and_queue(sqlite_db, cfg, "self", one("X", fingerprint), NOW, source=source)
        await webhook.gate_and_queue(sqlite_db, cfg, "self", one("X", fingerprint, later), NOW, source=source)
    assert [(r.fingerprint, r.state) for r in sorted(await inbox_rows(sqlite_db), key=lambda r: (r.fingerprint, r.starts_at))] == \
        [("a", "resolved"), ("a", "firing"), ("w", "firing"), ("w", "firing")]


@pytest.mark.asyncio
async def test_the_engines_alert_coming_back_through_alertmanager_is_not_stored_again(sqlite_db):
    cfg = InvestigationSettings(enabled=True, daily_token_budget=0, max_per_hour=0)
    back = one("X", "alertmanagers-own", kubeast_fingerprint="self/a")
    # no row of the engine's: the annotation hides nothing
    assert (await webhook.gate_and_queue(sqlite_db, cfg, "self", one("Y", "y", kubeast_fingerprint="self/nobody"), NOW))["accepted"] == 1
    await webhook.gate_and_queue(sqlite_db, cfg, "self", one("X", "a"), NOW, source="engine")
    counts = await webhook.gate_and_queue(sqlite_db, cfg, "self", back, NOW)
    assert (counts["duplicate"], counts["stored"], counts["accepted"]) == (1, 0, 0)
    # nor when the Alertmanager's webhook names another cluster than the alert's
    counts = await webhook.gate_and_queue(sqlite_db, cfg, "other", back, NOW)
    assert (counts["duplicate"], counts["stored"]) == (1, 0)
    assert sorted(r.fingerprint for r in await inbox_rows(sqlite_db)) == ["a", "y"]


@pytest.mark.asyncio
async def test_the_engines_half_of_the_tokens_is_asked_again_before_a_run(sqlite_db):
    from sqlalchemy import select

    from app.database import AlertInvestigation
    from app.services.investigation import runner, skip_reasons

    cfg = InvestigationSettings(enabled=True, max_per_hour=0, daily_token_budget=200_000)
    for i, source in enumerate(("engine", "engine", "engine", "webhook")):
        await webhook.gate_and_queue(sqlite_db, cfg, "self", one(f"A{i}", f"f{i}"), NOW, source=source)
    async with sqlite_db.async_session() as s:
        queued = {r.fingerprint: r for r in (await s.execute(select(AlertInvestigation))).scalars().all()}
        assert [r.status for r in queued.values()] == ["queued"] * 4
        for fp in ("f0", "f1"):
            queued[fp].status, queued[fp].total_tokens = "done", 60_000
        await s.commit()
    refused = await runner.claim_refusal(cfg, sqlite_db, queued["f2"], NOW)
    assert skip_reasons.key_of(refused) == ("engine_daily_token_budget", {"limit": 100_000})
    assert await runner.claim_refusal(cfg, sqlite_db, queued["f3"], NOW) == ""


@pytest.mark.asyncio
async def test_an_engine_alert_stored_by_another_delivery_at_once_is_counted_not_refused(monkeypatch, sqlite_db):
    from app.services.investigation import inbox

    c, _ = client(monkeypatch, sqlite_db, max_per_hour=0, automatic=False)
    url = "/internal/alerts/engine?cluster=self"
    assert c.post(url, json=message("a"), headers=TOKEN).status_code == 200
    real, asked = inbox._row, []

    async def not_there_yet(*args):
        # the first look is before the other delivery's row is committed
        asked.append(1)
        return None if len(asked) == 1 else await real(*args)

    monkeypatch.setattr(inbox, "_row", not_there_yet)
    assert c.post(url, json=message("a"), headers=TOKEN).status_code == 200
    assert [(r.fingerprint, r.received_count) for r in await inbox_rows(sqlite_db)] == [("a", 2)]
