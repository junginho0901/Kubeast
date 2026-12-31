"""Alert inbox: every alert Alertmanager sent, one row per alert, the status the screen shows, Kubeast's handling
marks with their audit rows, and who may read it (the whole cluster, as the alert store read)."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.services.investigation import inbox, skip_reasons, store, webhook
from app.services.investigation.settings import InvestigationSettings

NOW = datetime(2026, 10, 20, 3, 0, 0)
STARTS = datetime(2026, 10, 20, 2, 50, 0)


@pytest.fixture
async def sqlite_db(tmp_path):
    from app.database import DatabaseService

    db = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/inbox.db")
    await db.init_db()
    yield db
    await db.engine.dispose()


def labels(name="KubePodCrashLooping", severity="critical", **extra):
    return {"alertname": name, "severity": severity, "namespace": "apps", "pod": "api-1", **extra}


async def put(db, fp="fp1", firing=True, starts_at=STARTS, now=NOW, ends_at=None, **lab):
    return await inbox.record(
        db, cluster="self", fingerprint=fp, firing=firing, starts_at=starts_at, ends_at=ends_at, labels=labels(**lab),
        annotations={"summary": "api-1 restarts"}, generator_url="http://prometheus/graph", alertmanager_url="http://am:9093",
        receiver="kubeast", group_key="{}:{alertname=\"X\"}", now=now,
    )


async def rows_of(db, **kw):
    rows, total, counts = await inbox.list_rows(db, cluster="self", stale_before=NOW - timedelta(hours=8), **kw)
    return rows, total, counts


@pytest.mark.asyncio
async def test_one_alert_is_one_row_until_it_resolves_and_a_new_firing_is_a_new_row(sqlite_db):
    db = sqlite_db
    assert await put(db) == "new"
    assert await put(db, now=NOW + timedelta(hours=4)) == "repeat"  # repeat_interval resend
    rows, total, _ = await rows_of(db)
    assert total == 1 and rows[0].received_count == 2 and rows[0].state == "firing"
    assert rows[0].first_received_at == NOW and rows[0].last_received_at == NOW + timedelta(hours=4)
    assert await put(db, firing=False, now=NOW + timedelta(hours=5), ends_at=NOW + timedelta(hours=4, minutes=58)) == "resolved"
    row = (await rows_of(db))[0][0]
    assert row.state == "resolved" and row.resolved_at == NOW + timedelta(hours=4, minutes=58) and row.received_count == 3
    # a second resolved copy counts and keeps the first resolved time
    assert await put(db, firing=False, now=NOW + timedelta(hours=5, minutes=2), ends_at=NOW + timedelta(hours=5)) == "repeat"
    assert (await inbox.get(db, row.id)).resolved_at == NOW + timedelta(hours=4, minutes=58)
    # a late firing copy (an HA pair) of the same alert does not open it again
    assert await put(db, now=NOW + timedelta(hours=5, minutes=1)) == "repeat"
    assert (await inbox.get(db, row.id)).state == "resolved"
    # it fires again later: Alertmanager sends a new startsAt
    assert await put(db, starts_at=STARTS + timedelta(hours=6), now=NOW + timedelta(hours=6)) == "new"
    rows, total, counts = await rows_of(db)
    assert total == 2 and [r.state for r in rows] == ["firing", "resolved"]  # firing first


@pytest.mark.asyncio
async def test_an_investigation_finds_its_alerts_row_by_cluster_alert_and_start(sqlite_db):
    db = sqlite_db
    await put(db)
    await put(db, starts_at=STARTS + timedelta(hours=9), now=NOW + timedelta(hours=9))  # the alert fired again
    await inbox.record(
        db, cluster="default", fingerprint="fp1", firing=True, starts_at=STARTS, ends_at=None, labels=labels(), annotations={},
        generator_url="", alertmanager_url="", receiver="kubeast", group_key="g", now=NOW,
    )
    rows, _, _ = await rows_of(db)
    by_start = {r.starts_at: r.id for r in rows}
    inv = SimpleNamespace(cluster="self", fingerprint="fp1", starts_at=STARTS)
    assert (await inbox.row_of(db, inv)).id == by_start[STARTS]
    # a hand-made message without startsAt: the alert's newest row, as the webhook stored it
    newest = SimpleNamespace(cluster="self", fingerprint="fp1", starts_at=None)
    assert (await inbox.row_of(db, newest)).id == by_start[STARTS + timedelta(hours=9)]
    # retention removed the row, or the alert was never stored
    assert await inbox.row_of(db, SimpleNamespace(cluster="self", fingerprint="fp1", starts_at=STARTS - timedelta(days=90))) is None
    assert await inbox.row_of(db, SimpleNamespace(cluster="self", fingerprint="other", starts_at=STARTS)) is None


@pytest.mark.asyncio
async def test_every_severity_is_kept_and_a_resolved_alert_never_seen_firing_is_kept_too(sqlite_db):
    db = sqlite_db
    await put(db, fp="info", severity="info")
    assert await put(db, fp="late", firing=False, ends_at=NOW - timedelta(minutes=1)) == "resolved"
    rows, total, counts = await rows_of(db)
    assert total == 2 and counts == {"firing": 1, "stale": 0, "resolved": 1}
    assert {r.fingerprint: (r.severity, r.state) for r in rows} == {"info": ("info", "firing"), "late": ("critical", "resolved")}


@pytest.mark.asyncio
async def test_a_message_without_startsat_folds_into_the_alerts_newest_row(sqlite_db):
    db = sqlite_db
    assert await put(db, fp="hand", starts_at=None) == "new"
    assert await put(db, fp="hand", starts_at=None, now=NOW + timedelta(minutes=5)) == "repeat"
    assert await put(db, fp="hand", starts_at=None, firing=False, now=NOW + timedelta(minutes=9)) == "resolved"
    row = (await rows_of(db))[0][0]
    assert row.starts_at == NOW and row.received_count == 3 and row.resolved_at == NOW + timedelta(minutes=9)
    # firing again after that is a new alert
    assert await put(db, fp="hand", starts_at=None, now=NOW + timedelta(minutes=20)) == "new"


@pytest.mark.asyncio
async def test_status_unknown_after_the_stale_window_and_the_filters(sqlite_db):
    db = sqlite_db
    await put(db, fp="old", now=NOW - timedelta(hours=9))
    await put(db, fp="fresh", now=NOW - timedelta(hours=1))
    await put(db, fp="gone", firing=False)
    cutoff = NOW - timedelta(hours=8)
    rows, total, counts = await rows_of(db)
    assert counts == {"firing": 1, "stale": 1, "resolved": 1}
    assert {r.fingerprint: inbox.status_of(r, cutoff) for r in rows} == {"old": "stale", "fresh": "firing", "gone": "resolved"}
    assert [r.fingerprint for r in (await rows_of(db, status="stale"))[0]] == ["old"]
    assert [r.fingerprint for r in (await rows_of(db, status="firing"))[0]] == ["fresh"]
    assert (await rows_of(db, severity="warning"))[1] == 0
    other = await inbox.list_rows(db, cluster="default", stale_before=cutoff)
    assert other[1] == 0  # another cluster's inbox is its own


@pytest.mark.asyncio
async def test_marks_change_only_what_was_asked_and_restore_puts_them_back(sqlite_db):
    db = sqlite_db
    await put(db)
    row = (await rows_of(db))[0][0]
    before, after, columns = await inbox.set_marks(db, row.id, {"acknowledged": True, "assignee": "a@x"}, "a@x", NOW)
    assert before == {"acknowledged": False, "assignee": ""} and after == {"acknowledged": True, "assignee": "a@x"}
    got = await inbox.get(db, row.id)
    assert got.acked_by == "a@x" and got.acked_at == NOW and got.assignee == "a@x"
    # the same value again changes nothing, not even who wrote it
    assert (await inbox.set_marks(db, row.id, {"acknowledged": True}, "b@x", NOW))[:2] == ({}, {})
    await inbox.set_marks(db, row.id, {"note": "first"}, "a@x", NOW)
    assert (await inbox.set_marks(db, row.id, {"note": "first"}, "b@x", NOW + timedelta(minutes=1)))[:2] == ({}, {})
    got = await inbox.get(db, row.id)
    assert got.note_by == "a@x" and got.note_at == NOW
    await inbox.set_marks(db, row.id, {"note": ""}, "a@x", NOW)
    before, after, columns = await inbox.set_marks(db, row.id, {"note": "restarted the pod", "done": True}, "b@x", NOW)
    assert after == {"note": "restarted the pod", "done": True}
    await inbox.restore_marks(db, row.id, columns)
    got = await inbox.get(db, row.id)
    assert got.note == "" and got.done_at is None and got.acked_by == "a@x"  # back to before that change only
    assert (await rows_of(db, open_only=True))[1] == 1 and (await rows_of(db, assignee="a@x"))[1] == 1
    await put(db, fp="other")
    other = [r for r in (await rows_of(db))[0] if r.fingerprint == "other"][0]
    await inbox.set_marks(db, other.id, {"done": True}, "a@x", NOW)
    rows, total, _ = await rows_of(db, open_only=True)
    assert total == 1 and rows[0].id == row.id  # the done one is left out
    assert await inbox.set_marks(db, "nope", {"done": True}, "a@x", NOW) is None


@pytest.mark.asyncio
async def test_an_alert_links_the_investigation_of_this_firing(sqlite_db):
    db = sqlite_db
    await put(db)
    row = (await rows_of(db))[0][0]
    assert await inbox.investigations_for(db, [row]) == {}
    old = await store.insert(db, cluster="self", fingerprint="fp1", status="done", received_at=STARTS - timedelta(days=2))
    await store.bump_repeat(db, old, STARTS - timedelta(days=1, hours=23))  # a repeat of an older firing
    assert await inbox.investigations_for(db, [row]) == {}
    await store.bump_repeat(db, old, NOW - timedelta(minutes=1))  # seen again after this firing started, before it came
    assert await inbox.investigations_for(db, [row]) == {}
    await store.bump_repeat(db, old, NOW)  # this firing folded into it within the dedupe window
    assert (await inbox.investigations_for(db, [row]))[row.id].id == old
    new = await store.insert(db, cluster="self", fingerprint="fp1", status="queued", received_at=NOW)
    assert (await inbox.investigations_for(db, [row]))[row.id].id == new  # the newest one
    await store.insert(db, cluster="default", fingerprint="fp1", status="done", received_at=NOW + timedelta(minutes=1))
    assert (await inbox.investigations_for(db, [row]))[row.id].id == new  # another cluster's is not this alert's


# --- the API ----------------------------------------------------------------------------------------------------


def client(monkeypatch, db, *, matrix=None, namespaces=None, audit_ok=True, ready=True, enabled=True, permissions=(), at=None, **settings):
    from app import api_alert_inbox as api
    from app.security import TokenPayload, require_auth
    from app.services.audit_writer import AuditUnavailable
    from app.services.investigation.settings import InvestigationSettings

    audits = []

    async def get_db():
        return db

    async def audit(**kw):
        audits.append(kw)
        return audit_ok

    async def audit_ready():
        if not ready:
            raise AuditUnavailable("down")

    monkeypatch.setattr(api, "get_db_service", get_db)
    monkeypatch.setattr(api, "write_audit", audit)
    monkeypatch.setattr(api, "require_audit_ready", audit_ready)
    monkeypatch.setattr(api, "utcnow", lambda: at or NOW + timedelta(minutes=1))
    monkeypatch.setattr(api.inv_settings, "load", lambda: InvestigationSettings(enabled=enabled, **settings))
    app = FastAPI()
    app.include_router(api.router, prefix="/api/v1/alerts")
    payload = TokenPayload(user_id="u1", role="member", email="me@x", permissions=tuple(permissions),
                           matrix=matrix if matrix is not None else {"self": ("resource.pod.read",)}, namespaces=namespaces or {})
    app.dependency_overrides[require_auth] = lambda: payload
    return TestClient(app), audits


@pytest.mark.asyncio
async def test_the_inbox_is_for_whoever_reads_the_whole_cluster(monkeypatch, sqlite_db):
    await put(sqlite_db)
    c, _ = client(monkeypatch, sqlite_db)
    r = c.get("/api/v1/alerts/inbox?cluster=self")
    assert r.status_code == 200 and r.json()["total"] == 1 and r.json()["counts"]["firing"] == 1
    item = r.json()["items"][0]
    assert item["status"] == "firing" and item["summary"] == "api-1 restarts" and item["investigation"] is None
    assert c.get(f"/api/v1/alerts/inbox/{item['id']}").json()["annotations"] == {"summary": "api-1 restarts"}
    assert c.get("/api/v1/alerts/inbox?cluster=self&status=bogus").status_code == 400
    # the search term: matched, unmatched, too long
    assert c.get("/api/v1/alerts/inbox?cluster=self&q=crashloop").json()["total"] == 1
    assert c.get("/api/v1/alerts/inbox?cluster=self&q=nothing-like-this").json()["total"] == 0
    assert c.get("/api/v1/alerts/inbox?cluster=self&q=" + "x" * 201).status_code == 422

    for kw in (dict(matrix={"default": ("resource.pod.read",)}), dict(matrix={"self": ("resource.configmap.read",)}),
               dict(namespaces={"self": ("apps",)})):
        c, _ = client(monkeypatch, sqlite_db, **kw)
        assert c.get("/api/v1/alerts/inbox?cluster=self").status_code == 403, kw
        assert c.get(f"/api/v1/alerts/inbox/{item['id']}").status_code == 404, kw  # one answer for missing and not yours
        assert c.patch(f"/api/v1/alerts/inbox/{item['id']}", json={"done": True}).status_code == 404, kw
    c, _ = client(monkeypatch, sqlite_db, matrix={"*": ("resource.*.read",)})
    assert c.get("/api/v1/alerts/inbox?cluster=self").status_code == 403  # the "*" entry holds only admin keys
    c, _ = client(monkeypatch, sqlite_db, enabled=False)
    assert c.get("/api/v1/alerts/inbox?cluster=self").status_code == 404


@pytest.mark.asyncio
async def test_a_mark_writes_its_audit_row_and_is_put_back_when_the_row_fails(monkeypatch, sqlite_db):
    await put(sqlite_db)
    row = (await rows_of(sqlite_db))[0][0]
    c, audits = client(monkeypatch, sqlite_db)
    r = c.patch(f"/api/v1/alerts/inbox/{row.id}", json={"acknowledged": True, "assignee": "me", "note": "  looking  "})
    assert r.status_code == 200 and r.json()["acknowledged"] and r.json()["assignee"] == "me@x" and r.json()["note"] == "looking"
    assert audits[0]["action"] == "alert.inbox.update" and audits[0]["target_id"] == row.id and audits[0]["cluster"] == "self"
    assert audits[0]["after"]["after"] == {"acknowledged": True, "assignee": "me@x", "note": "looking"}
    assert audits[0]["after"]["before"] == {"acknowledged": False, "assignee": "", "note": ""}
    assert c.get("/api/v1/alerts/inbox?cluster=self&mine=true").json()["total"] == 1
    # nothing changed: no row; nothing asked: 400; someone else is not assignable
    assert c.patch(f"/api/v1/alerts/inbox/{row.id}", json={"acknowledged": True}).status_code == 200 and len(audits) == 1
    assert c.patch(f"/api/v1/alerts/inbox/{row.id}", json={}).status_code == 400
    assert c.patch(f"/api/v1/alerts/inbox/{row.id}", json={"assignee": "other@x"}).status_code == 422

    c, audits = client(monkeypatch, sqlite_db, audit_ok=False)
    assert c.patch(f"/api/v1/alerts/inbox/{row.id}", json={"done": True}).status_code == 503
    assert (await inbox.get(sqlite_db, row.id)).done_at is None  # no audit row, no mark
    c, audits = client(monkeypatch, sqlite_db, ready=False)
    assert c.patch(f"/api/v1/alerts/inbox/{row.id}", json={"done": True}).status_code == 503 and audits == []


@pytest.mark.asyncio
async def test_the_report_opens_from_the_inbox_with_its_audit_row(monkeypatch, sqlite_db):
    await put(sqlite_db)
    row = (await rows_of(sqlite_db))[0][0]
    c, audits = client(monkeypatch, sqlite_db)
    assert c.get(f"/api/v1/alerts/inbox/{row.id}/investigation").status_code == 404
    inv = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", received_at=NOW)
    await store.finish(sqlite_db, inv, status="done", report="## Summary\nOOM")
    assert c.get("/api/v1/alerts/inbox?cluster=self").json()["items"][0]["investigation"] == {
        "id": inv, "status": "done", "skip_reason": "", "skip_reason_key": "", "skip_reason_args": {},
        "requested_by": "", "received_at": NOW.isoformat() + "Z", "starts_at": None, "earlier_firing": False}
    r = c.get(f"/api/v1/alerts/inbox/{row.id}/investigation")
    assert r.status_code == 200 and r.json()["report"] == "## Summary\nOOM"
    assert audits[-1]["action"] == "ai.investigation.view" and audits[-1]["target_id"] == inv and audits[-1]["after"]["from"] == "inbox"
    c, _ = client(monkeypatch, sqlite_db, audit_ok=False)
    assert c.get(f"/api/v1/alerts/inbox/{row.id}/investigation").status_code == 503
    c, _ = client(monkeypatch, sqlite_db, namespaces={"self": ("apps",)})
    assert c.get(f"/api/v1/alerts/inbox/{row.id}/investigation").status_code == 404


@pytest.mark.asyncio
async def test_the_report_from_the_inbox_shows_explore_links_only_to_who_may_open_explore(monkeypatch, sqlite_db):
    monkeypatch.setenv("MODULES_ON", "dashboards")
    await put(sqlite_db)
    row = (await rows_of(sqlite_db))[0][0]
    link = [{"store": "prometheus", "query": "up", "path": "/explore?store=prometheus&expr=up&kind=timeseries&from=1&to=2&cluster=self"}]
    inv = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", received_at=NOW)
    await store.finish(sqlite_db, inv, status="done", report="r", tool_calls=[{"tool": "metrics_query", "args": {}, "explore_links": link}])
    url = f"/api/v1/alerts/inbox/{row.id}/investigation"
    c, _ = client(monkeypatch, sqlite_db, matrix={"self": ("resource.pod.read", "resource.dashboard.read")})
    assert c.get(url).json()["tool_calls"][0]["explore_links"] == link
    c, _ = client(monkeypatch, sqlite_db)
    assert "explore_links" not in c.get(url).json()["tool_calls"][0]


@pytest.mark.asyncio
async def test_search_matches_name_labels_summary_and_assignee_any_case_with_literal_wildcards(sqlite_db):
    db = sqlite_db
    await put(db, fp="a", name="KubePodCrashLooping")
    await put(db, fp="b", name="NodeDiskPressure", node="worker-7")
    await put(db, fp="c", name="Watchdog_50%", severity="info", firing=False, ends_at=NOW - timedelta(minutes=1))
    fingerprints = lambda rows: sorted(r.fingerprint for r in rows)  # noqa: E731

    rows, total, _ = await rows_of(db, search="nodedisk")  # the alert name, any case
    assert (fingerprints(rows), total) == (["b"], 1)
    assert fingerprints((await rows_of(db, search="worker-7"))[0]) == ["b"]  # a label value
    assert (await rows_of(db, search="API-1 RESTARTS"))[1] == 3  # the summary annotation
    # % and _ are the characters, not LIKE wildcards: only c's name has them
    assert fingerprints((await rows_of(db, search="%"))[0]) == ["c"]
    assert fingerprints((await rows_of(db, search="_5"))[0]) == ["c"]
    # the per-status counts follow the search
    assert (await rows_of(db, search="watchdog"))[2] == {"firing": 0, "stale": 0, "resolved": 1}
    # the assignee
    row = next(r for r in (await rows_of(db))[0] if r.fingerprint == "a")
    await inbox.set_marks(db, row.id, {"assignee": "oncall@example.com"}, "oncall@example.com", NOW)
    assert fingerprints((await rows_of(db, search="oncall@"))[0]) == ["a"]
    assert (await rows_of(db, search="nothing-like-this"))[1] == 0


async def add_row(db, item_id, *, firing=True, received=NOW, severity="critical"):
    from app.database import AlertInboxItem

    async with db.async_session() as s:
        s.add(AlertInboxItem(
            id=item_id, cluster="self", fingerprint=f"fp-{item_id}", starts_at=STARTS, alertname="Batch", severity=severity,
            namespace="apps", labels={}, annotations={}, state="firing" if firing else "resolved",
            resolved_at=None if firing else received, first_received_at=received, last_received_at=received,
            generator_url="", alertmanager_url="", receiver="kubeast", group_key="",
        ))
        await s.commit()


@pytest.mark.asyncio
async def test_pages_of_one_message_alerts_neither_repeat_nor_skip_a_row(sqlite_db):
    db = sqlite_db
    # one webhook message: every row has the same received time; written out of id order
    for item_id in ["c", "g", "a", "e", "b", "f", "d"]:
        await add_row(db, item_id)
    await add_row(db, "z-older", received=NOW - timedelta(minutes=1))
    await add_row(db, "y-closed", firing=False, received=NOW + timedelta(minutes=1))
    pages = [[r.id for r in (await rows_of(db, limit=3, offset=o))[0]] for o in (0, 3, 6)]
    # firing first, newest first, then the id
    assert pages == [["g", "f", "e"], ["d", "c", "b"], ["a", "z-older", "y-closed"]]


@pytest.mark.asyncio
async def test_the_list_names_every_severity_its_alerts_carry(monkeypatch, sqlite_db):
    db = sqlite_db
    for item_id, severity in [("w", "warning"), ("n", "none"), ("e", "error"), ("e2", "error"), ("x", "")]:
        await add_row(db, item_id, severity=severity)
    assert await inbox.severities(db, "self") == ["error", "none", "warning"]
    assert await inbox.severities(db, "default") == []
    c, _ = client(monkeypatch, db)
    assert c.get("/api/v1/alerts/inbox?cluster=self").json()["severities"] == ["error", "none", "warning"]
    assert c.get("/api/v1/alerts/inbox?cluster=self&severity=none").json()["total"] == 1


@pytest.mark.asyncio
async def test_a_skipped_investigation_says_why_with_its_catalog_key(monkeypatch, sqlite_db):
    from app.api_investigations import summary_of

    db = sqlite_db
    await put(db)
    reason = "investigation cap (100 new per webhook message)"
    inv = await store.insert(db, cluster="self", fingerprint="fp1", status="skipped", skip_reason=reason, received_at=NOW)
    c, _ = client(monkeypatch, db)
    want = {"id": inv, "status": "skipped", "skip_reason": reason, "skip_reason_key": "investigation_cap", "skip_reason_args": {"limit": 100},
            "requested_by": "", "received_at": NOW.isoformat() + "Z", "starts_at": None, "earlier_firing": False}
    item = c.get("/api/v1/alerts/inbox?cluster=self").json()["items"][0]
    assert item["investigation"] == want
    assert c.get(f"/api/v1/alerts/inbox/{item['id']}").json()["investigation"] == want
    summary = summary_of(await store.get(db, inv))
    assert (summary.get("skip_reason"), summary.get("skip_reason_key"), summary.get("skip_reason_args")) == (reason, "investigation_cap", {"limit": 100})
    # text written some other way has no key: the screen shows it as it is
    other = await store.insert(db, cluster="self", fingerprint="fp2", status="skipped", skip_reason="something else", received_at=NOW)
    assert summary_of(await store.get(db, other)).get("skip_reason_key") == ""


# --- "Investigate now" ----------------------------------------------------------------------------------------------

INVESTIGATOR = {"self": ("resource.pod.read", "resource.alert.investigate")}
# the Write role's keys (auth-service SeedSystemRoles): none of them reaches resource.alert.investigate
WRITE = ("menu.*", "resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete", "resource.cronjob.trigger",
         "resource.secret.reveal", "resource.alert.silence", "resource.pod.logfile", "resource.helm.read", "ai.tool.*")
PRESSED_AT = NOW + timedelta(minutes=1)  # the API's clock in client()


async def an_alert(db):
    await put(db)
    return (await rows_of(db))[0][0]


def refusal_of(r) -> dict:
    """A refused press's {code, message, until, budget, used}, or {} for any other answer."""
    detail = r.json().get("detail")
    return detail if isinstance(detail, dict) else {}


@pytest.mark.asyncio
async def test_investigate_now_queues_one_investigation_with_its_audit_row(monkeypatch, sqlite_db):
    from app.services.investigation import webhook

    row = await an_alert(sqlite_db)
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR)
    assert c.get(f"/api/v1/alerts/inbox/{row.id}").json().get("investigate_now") == {
        "permission": "resource.alert.investigate", "allowed": True, "reason": "", "until": None, "automatic": True, "budget": 0, "used": 0}
    webhook.wake.clear()
    r = c.post(f"/api/v1/alerts/inbox/{row.id}/investigate")
    assert r.status_code == 200 and r.json()["started"] is True and webhook.wake.is_set()
    inv = r.json()["investigation"]
    assert (inv["status"], inv["requested_by"], inv["received_at"]) == ("queued", "me@x", PRESSED_AT.isoformat() + "Z")
    assert (r.json().get("investigate_now", {}).get("allowed"), r.json().get("investigate_now", {}).get("reason")) == (False, "investigating")
    stored = await store.get(sqlite_db, inv["id"])
    assert (stored.status, stored.requested_by, stored.cluster, stored.fingerprint, stored.alertname, stored.namespace, stored.labels["pod"]) == (
        "queued", "me@x", "self", "fp1", "KubePodCrashLooping", "apps", "api-1")
    assert (audits[-1]["action"], audits[-1]["result"], audits[-1]["target_id"], audits[-1]["cluster"]) == ("ai.investigation.request", "success", row.id, "self")
    assert audits[-1]["after"] == {"alertname": "KubePodCrashLooping", "fingerprint": "fp1", "investigation_id": inv["id"], "started": True, "status": "queued"}
    # pressed again (a second tab, someone else): nothing new, the state shown, a row for the press
    r = c.post(f"/api/v1/alerts/inbox/{row.id}/investigate")
    assert r.status_code == 200 and r.json()["started"] is False and r.json()["investigation"]["id"] == inv["id"]
    assert (audits[-1]["after"].get("started"), audits[-1]["after"].get("status")) == (False, "queued")
    assert (await store.list_rows(sqlite_db))[1] == 1
    # a mark change answers the same window, the button state too
    assert c.patch(f"/api/v1/alerts/inbox/{row.id}", json={"acknowledged": True}).json().get("investigate_now", {}).get("reason") == "investigating"
    await store.finish(sqlite_db, inv["id"], status="done", report="## Summary")
    r = c.post(f"/api/v1/alerts/inbox/{row.id}/investigate")
    assert (r.json()["started"], r.json().get("investigate_now", {}).get("reason")) == (False, "investigated")
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, automatic=False)
    assert c.get(f"/api/v1/alerts/inbox/{row.id}").json().get("investigate_now", {}).get("automatic") is False


@pytest.mark.asyncio
async def test_two_presses_that_both_passed_the_check_queue_one_investigation(sqlite_db):
    """store.queue_requested decides again under the inbox row's lock: the second of two presses at once finds the
    first one's row, and a press whose audit row was not stored leaves no row."""
    row = await an_alert(sqlite_db)
    recorded = []

    async def record(inv_id):
        recorded.append(inv_id)
        return True

    first = await store.queue_requested(sqlite_db, row, requested_by="a@x", now=PRESSED_AT, record=record)
    second = await store.queue_requested(sqlite_db, row, requested_by="b@x", now=PRESSED_AT, record=record)
    assert (first[1], second, recorded) == (True, (first[0], False), [first[0]])
    rows, total = await store.list_rows(sqlite_db)
    assert (total, rows[0].requested_by, rows[0].status) == (1, "a@x", "queued")

    async def refused(inv_id):
        return False

    other = await an_alert_of(sqlite_db, "fp-other")
    assert await store.queue_requested(sqlite_db, other, requested_by="a@x", now=PRESSED_AT, record=refused) == (None, False)
    assert (await store.list_rows(sqlite_db))[1] == 1


@pytest.mark.asyncio
async def test_a_running_investigation_without_a_start_comes_before_a_failed_one_of_this_firing(sqlite_db):
    row = await an_alert(sqlite_db)
    failed = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", starts_at=row.starts_at, received_at=PRESSED_AT)
    await store.finish(sqlite_db, failed, status="failed", error="timed out")
    running = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="running", received_at=PRESSED_AT)

    async def record(inv_id):
        return True

    assert (await inbox.investigations_for(sqlite_db, [row]))[row.id].id == running
    assert await store.queue_requested(sqlite_db, row, requested_by="a@x", now=PRESSED_AT, record=record) == (running, False)


@pytest.mark.asyncio
async def test_a_failed_second_investigation_of_a_firing_is_shown_over_the_done_first_one(sqlite_db):
    row = await an_alert(sqlite_db)
    done = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", starts_at=row.starts_at, received_at=NOW)
    await store.finish(sqlite_db, done, status="done")
    failed = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", starts_at=row.starts_at, received_at=PRESSED_AT)
    await store.finish(sqlite_db, failed, status="failed", error="timed out")

    async def record(inv_id):
        return True

    assert (await inbox.investigations_for(sqlite_db, [row]))[row.id].id == failed
    queued, started = await store.queue_requested(sqlite_db, row, requested_by="a@x", now=PRESSED_AT, record=record)
    assert started and queued not in (done, failed)


@pytest.mark.asyncio
async def test_a_resolved_row_keeps_its_failed_investigation_over_a_later_one_without_a_start(sqlite_db):
    row = await an_alert(sqlite_db)
    failed = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", starts_at=row.starts_at, received_at=NOW)
    await store.finish(sqlite_db, failed, status="failed", error="timed out")
    await put(sqlite_db, firing=False, now=PRESSED_AT)
    await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="queued", received_at=PRESSED_AT)
    row = (await rows_of(sqlite_db))[0][0]
    assert row.state == inbox.RESOLVED
    assert (await inbox.investigations_for(sqlite_db, [row]))[row.id].id == failed


async def an_alert_of(db, fp):
    await put(db, fp=fp)
    return next(r for r in (await rows_of(db))[0] if r.fingerprint == fp)


@pytest.mark.asyncio
async def test_investigate_now_after_a_skipped_or_failed_investigation(monkeypatch, sqlite_db):
    row = await an_alert(sqlite_db)
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR)
    skipped = await store.insert(sqlite_db, cluster="self", fingerprint="fp1", status="skipped", skip_reason="hourly cap (6 per hour)", received_at=NOW)
    assert c.get(f"/api/v1/alerts/inbox/{row.id}").json().get("investigate_now", {}).get("allowed") is True
    r = c.post(f"/api/v1/alerts/inbox/{row.id}/investigate")
    assert r.status_code == 200 and r.json()["started"] is True
    first = r.json()["investigation"]["id"]
    assert first != skipped
    assert (await store.get(sqlite_db, skipped)).status == "skipped"  # the skipped row stays as it was
    await store.finish(sqlite_db, first, status="failed", error="timed out after 300s")
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=NOW + timedelta(minutes=10))  # pressed again later
    assert c.get(f"/api/v1/alerts/inbox/{row.id}").json().get("investigate_now", {}).get("allowed") is True
    r = c.post(f"/api/v1/alerts/inbox/{row.id}/investigate")
    assert r.status_code == 200 and r.json()["started"] is True and r.json()["investigation"]["id"] not in (first, skipped)
    assert r.json()["investigation"]["status"] == "queued"


@pytest.mark.asyncio
async def test_investigate_now_refusals_say_why_and_until_when_with_their_audit_rows(monkeypatch, sqlite_db):
    row = await an_alert(sqlite_db)
    window = f"/api/v1/alerts/inbox/{row.id}"
    # without the permission on that cluster (reading the inbox, the Write role's keys, another cluster's grant)
    for matrix in ({"self": ("resource.pod.read",)}, {"self": WRITE}, {"default": INVESTIGATOR["self"], "self": ("resource.pod.read",)}):
        c, audits = client(monkeypatch, sqlite_db, matrix=matrix)
        assert c.get(window).json().get("investigate_now", {}).get("reason") == "forbidden", matrix
        r = c.post(f"{window}/investigate")
        assert (r.status_code, refusal_of(r).get("code")) == (403, "forbidden"), matrix
        assert (audits[-1]["action"], audits[-1]["result"], audits[-1]["after"].get("code")) == ("ai.investigation.request", "failure", "forbidden")
    c, _ = client(monkeypatch, sqlite_db, matrix={"self": ("resource.pod.read",)}, permissions=("*",))  # the Admin role
    assert c.get(window).json().get("investigate_now", {}).get("allowed") is True
    # switched off on this installation
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, manual=False)
    assert c.get(window).json().get("investigate_now", {}).get("reason") == "manual_off"
    r = c.post(f"{window}/investigate")
    assert (r.status_code, refusal_of(r).get("code"), audits[-1]["after"].get("code")) == (403, "manual_off", "manual_off")
    # today's budget of asked-for runs spent; the webhook's tokens and yesterday's do not count
    await store.insert(sqlite_db, cluster="self", fingerprint="o1", status="done", total_tokens=150000, received_at=NOW - timedelta(hours=1), requested_by="ops@x")
    await store.insert(sqlite_db, cluster="self", fingerprint="o2", status="done", total_tokens=900000, received_at=NOW - timedelta(hours=1))
    await store.insert(sqlite_db, cluster="self", fingerprint="o3", status="done", total_tokens=900000, received_at=NOW - timedelta(days=1), requested_by="ops@x")
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, manual_daily_token_budget=150000)
    until = "2026-10-21T00:00:00Z"  # the next UTC midnight
    assert c.get(window).json().get("investigate_now") == {
        "permission": "resource.alert.investigate", "allowed": False, "reason": "manual_budget", "until": until, "automatic": True, "budget": 150000, "used": 150000}
    r = c.post(f"{window}/investigate")
    assert r.status_code == 429 and r.json()["detail"] == {
        "code": "manual_budget", "message": "the daily token budget of manual investigations is spent (UTC day)", "until": until, "budget": 150000, "used": 150000}
    assert r.headers["retry-after"] == str(int((datetime(2026, 10, 21) - PRESSED_AT).total_seconds()))
    assert audits[-1]["after"] == {"alertname": "KubePodCrashLooping", "fingerprint": "fp1", "code": "manual_budget", "until": until}
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, manual_daily_token_budget=150001)
    assert c.get(window).json().get("investigate_now", {}).get("allowed") is True
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, manual_daily_token_budget=0)  # 0 = no budget
    assert c.get(window).json().get("investigate_now", {}).get("allowed") is True
    # the model provider refused a run just now: paused for providerPauseMinutes (30)
    refused = await store.insert(sqlite_db, cluster="self", fingerprint="o4", status="queued", received_at=NOW)
    await store.finish(sqlite_db, refused, status="failed", error="provider refused (credit): RateLimitError", finished_at=NOW)
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR)
    state = c.get(window).json().get("investigate_now", {})
    assert (state.get("reason"), state.get("until")) == ("provider_paused", "2026-10-20T03:30:00Z")
    r = c.post(f"{window}/investigate")
    assert (r.status_code, refusal_of(r).get("code"), refusal_of(r).get("until")) == (429, "provider_paused", "2026-10-20T03:30:00Z")
    # no refusal queued anything
    assert [i.fingerprint for i in (await store.list_rows(sqlite_db, limit=200))[0] if i.status == "queued"] == []


@pytest.mark.asyncio
async def test_investigate_now_queues_nothing_without_its_audit_row(monkeypatch, sqlite_db):
    row = await an_alert(sqlite_db)
    press = f"/api/v1/alerts/inbox/{row.id}/investigate"
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, ready=False)
    assert c.post(press).status_code == 503 and audits == []
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, audit_ok=False)
    assert c.post(press).status_code == 503 and len(audits) == 1  # tried, not stored: the row is rolled back
    assert (await store.list_rows(sqlite_db))[1] == 0
    c, audits = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR)
    r = c.post("/api/v1/alerts/inbox/nope/investigate")
    assert r.status_code == 404 and (audits[-1]["target_id"], audits[-1]["result"], audits[-1]["after"]) == ("nope", "failure", {"code": "not_found"})
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, namespaces={"self": ("apps",)})
    assert c.post(press).status_code == 404  # one answer for missing and not yours
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, enabled=False)
    assert c.post(press).status_code == 404
    assert (await store.list_rows(sqlite_db))[1] == 0


# --- Alertmanager's clock and ai-service's --------------------------------------------------------------------------

AM_STARTS = datetime(2026, 10, 20, 2, 50, 0, 123456)  # startsAt by Alertmanager's clock (it sends nanoseconds)
BEHIND = AM_STARTS - timedelta(seconds=30)  # ai-service's clock as the notification comes: a minute behind, after group_wait


async def a_firing_while_behind(monkeypatch, db, fp="fp1", starts="2026-10-20T02:50:00.123456789Z", clock=BEHIND, **settings):
    """One firing alert through the webhook while ai-service's clock reads `clock`: its row, by the moment `starts` names."""
    monkeypatch.setattr(store, "utcnow", lambda: clock)
    msg = webhook.AmWebhook(
        version="4", groupKey="{}:{alertname=\"X\"}", status="firing", receiver="kubeast", externalURL="http://am:9093",
        alerts=[webhook.AmAlert(status="firing", labels=labels(), annotations={"summary": "api-1 restarts"},
                                startsAt=starts, fingerprint=fp, generatorURL="http://prometheus/graph")],
    )
    await webhook.gate_and_queue(db, InvestigationSettings(enabled=True, max_per_hour=0, daily_token_budget=0, **settings), "self", msg, clock)
    moment = datetime.fromisoformat(starts.replace("Z", "+00:00")).astimezone(UTC).replace(tzinfo=None)
    return next((r for r in (await rows_of(db))[0] if r.fingerprint == fp and r.starts_at == moment), None)


@pytest.mark.asyncio
async def test_an_alert_shows_its_investigation_while_the_alertmanager_clock_is_ahead(monkeypatch, sqlite_db):
    """The investigation's times come from ai-service's clock, the alert's start from Alertmanager's: the alert finds
    the investigation by the starts_at it carries, and a press queues no second one."""
    row = await a_firing_while_behind(monkeypatch, sqlite_db)
    inv = (await store.list_rows(sqlite_db))[0][0]
    assert (row.starts_at, inv.starts_at, inv.received_at, inv.last_seen_at) == (AM_STARTS, AM_STARTS, BEHIND, BEHIND)
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=BEHIND + timedelta(minutes=1))
    assert (c.get(f"/api/v1/alerts/inbox/{row.id}").json().get("investigation") or {}).get("id") == inv.id
    assert (c.get("/api/v1/alerts/inbox?cluster=self").json()["items"][0].get("investigation") or {}).get("id") == inv.id
    r = c.post(f"/api/v1/alerts/inbox/{row.id}/investigate")
    assert (r.status_code, r.json().get("started"), (r.json().get("investigation") or {}).get("id")) == (200, False, inv.id)
    assert (await store.list_rows(sqlite_db))[1] == 1


@pytest.mark.asyncio
async def test_investigate_now_finds_this_firings_investigation_while_the_alertmanager_clock_is_ahead(monkeypatch, sqlite_db):
    """store.queue_requested, under the inbox row's lock, matches this firing by its starts_at: the webhook's
    investigation, and one a press queued before ai-service's clock reached the alert's start."""
    async def record(inv_id):
        return True

    row = await a_firing_while_behind(monkeypatch, sqlite_db)
    inv = (await store.list_rows(sqlite_db))[0][0]
    assert await store.queue_requested(sqlite_db, row, requested_by="a@x", now=BEHIND + timedelta(seconds=10), record=record) == (inv.id, False)
    assert (await store.list_rows(sqlite_db))[1] == 1
    # the inbox only (automatic off): the first press queues, the second finds it
    other = await a_firing_while_behind(monkeypatch, sqlite_db, fp="fp2", automatic=False)
    first, started = await store.queue_requested(sqlite_db, other, requested_by="a@x", now=BEHIND + timedelta(seconds=10), record=record)
    assert started
    assert await store.queue_requested(sqlite_db, other, requested_by="b@x", now=BEHIND + timedelta(seconds=20), record=record) == (first, False)
    assert (await store.list_rows(sqlite_db))[1] == 2
    assert (await inbox.investigations_for(sqlite_db, [other]))[other.id].id == first


@pytest.mark.asyncio
async def test_a_firing_folded_into_an_older_investigation_shows_it_while_the_alertmanager_clock_is_ahead(monkeypatch, sqlite_db):
    """An alert that fires again within the dedupe window folds into its older investigation: the new row's
    first_received_at and the investigation's last_seen_at are one reading of ai-service's clock, so the row finds it
    and a press queues no second one, whatever Alertmanager's clock says."""
    async def record(inv_id):
        return True

    await a_firing_while_behind(monkeypatch, sqlite_db)
    inv = (await store.list_rows(sqlite_db))[0][0]
    later = BEHIND + timedelta(hours=1)
    again = await a_firing_while_behind(monkeypatch, sqlite_db, starts="2026-10-20T03:50:00.123456789Z", clock=later)
    assert (again.starts_at, again.first_received_at) == (AM_STARTS + timedelta(hours=1), later)
    folded = await store.get(sqlite_db, inv.id)
    assert (folded.starts_at, folded.last_seen_at, folded.repeat_count) == (AM_STARTS, later, 2)
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=later + timedelta(minutes=1))
    assert (c.get(f"/api/v1/alerts/inbox/{again.id}").json().get("investigation") or {}).get("id") == inv.id
    assert await store.queue_requested(sqlite_db, again, requested_by="a@x", now=later + timedelta(minutes=1), record=record) == (inv.id, False)
    assert (await store.list_rows(sqlite_db))[1] == 1


@pytest.mark.asyncio
async def test_a_start_written_in_another_zone_is_the_same_alert(monkeypatch, sqlite_db):
    """startsAt names a moment: written with +09:00, -05:00 or Z it is one row, kept and given to its investigation
    in UTC."""
    for starts in ("2026-10-20T11:50:00.123456789+09:00", "2026-10-19T21:50:00.123456789-05:00", "2026-10-20T02:50:00.123456789Z"):
        await a_firing_while_behind(monkeypatch, sqlite_db, starts=starts)
    rows, total, _ = await rows_of(sqlite_db)
    assert (total, rows[0].starts_at, rows[0].received_count) == (1, AM_STARTS, 3)
    invs, inv_total = await store.list_rows(sqlite_db)
    assert (inv_total, invs[0].starts_at, invs[0].repeat_count) == (1, AM_STARTS, 3)


@pytest.mark.asyncio
async def test_an_older_firing_keeps_its_investigation_after_the_alert_fires_again(monkeypatch, sqlite_db):
    """Firing A resolves and the alert fires again (B) past the dedupe window, with an investigation of its own: row A
    keeps A's (the one holding its starts_at) and "Investigate now" on A answers A's; B's row links B's."""
    async def record(inv_id):
        return True

    row_a = await a_firing_while_behind(monkeypatch, sqlite_db)
    inv_a = (await store.list_rows(sqlite_db))[0][0]
    await put(sqlite_db, firing=False, starts_at=AM_STARTS, now=BEHIND + timedelta(hours=1))
    later = BEHIND + timedelta(days=2)
    row_b = await a_firing_while_behind(monkeypatch, sqlite_db, starts="2026-10-22T02:50:00.123456789Z", clock=later)
    invs, total = await store.list_rows(sqlite_db)
    inv_b = next(i for i in invs if i.id != inv_a.id)
    assert (total, inv_a.starts_at, inv_b.starts_at, inv_b.received_at) == (2, row_a.starts_at, row_b.starts_at, later)
    linked = await inbox.investigations_for(sqlite_db, [row_a, row_b])
    assert (linked[row_a.id].id, linked[row_b.id].id) == (inv_a.id, inv_b.id)
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=later + timedelta(minutes=1))
    assert (c.get(f"/api/v1/alerts/inbox/{row_a.id}").json().get("investigation") or {}).get("id") == inv_a.id
    assert await store.queue_requested(sqlite_db, row_a, requested_by="a@x", now=later + timedelta(minutes=1), record=record) == (inv_a.id, False)
    assert await store.queue_requested(sqlite_db, row_b, requested_by="a@x", now=later + timedelta(minutes=1), record=record) == (inv_b.id, False)
    assert (await store.list_rows(sqlite_db))[1] == 2


# --- several clusters at once -----------------------------------------------------------------------------------


async def put_in(db, cluster, fp="fp1", firing=True, now=NOW, severity="critical"):
    return await inbox.record(
        db, cluster=cluster, fingerprint=fp, firing=firing, starts_at=STARTS, ends_at=None, labels=labels(severity=severity),
        annotations={}, generator_url="", alertmanager_url="", receiver="kubeast", group_key="g", now=now,
    )


READS = ("resource.pod.read",)


@pytest.mark.asyncio
async def test_several_clusters_leave_out_what_the_caller_may_not_read(monkeypatch, sqlite_db):
    db = sqlite_db
    await put_in(db, "a")
    await put_in(db, "b", severity="warning")
    await put_in(db, "c", fp="c1", severity="info")
    await put_in(db, "d", fp="d1", severity="error")
    c, _ = client(monkeypatch, db, matrix={"a": READS, "c": READS, "d": READS, "e": READS}, namespaces={"d": ("apps",)})
    body = c.get("/api/v1/alerts/inbox?clusters=a,b,c,d,e,a").json()
    assert sorted(i["cluster"] for i in body["items"]) == ["a", "c"]
    assert body["total"] == 2 and body["counts"] == {"firing": 2, "stale": 0, "resolved": 0}
    assert body["severities"] == ["critical", "info"]
    # a readable cluster with nothing is 0; one not readable (b) or limited to namespaces (d) has no key
    assert body["counts_by_cluster"] == {"a": 1, "c": 1, "e": 0}
    none = c.get("/api/v1/alerts/inbox?clusters=b,d").json()
    assert (none["items"], none["total"], none["severities"], none["counts_by_cluster"]) == ([], 0, [], {})
    assert none["counts"] == {"firing": 0, "stale": 0, "resolved": 0}
    # one cluster answers as before
    assert "counts_by_cluster" not in c.get("/api/v1/alerts/inbox?cluster=a").json()


@pytest.mark.asyncio
async def test_the_count_by_cluster_is_of_firing_alerts_whatever_the_status_shown(monkeypatch, sqlite_db):
    db = sqlite_db
    await put_in(db, "a")
    await put_in(db, "a", fp="old", now=NOW - timedelta(hours=9))
    await put_in(db, "b", firing=False)
    c, _ = client(monkeypatch, db, matrix={"a": READS, "b": READS})
    body = c.get("/api/v1/alerts/inbox?clusters=a,b&status=resolved&limit=1").json()
    assert body["counts_by_cluster"] == {"a": 1, "b": 0} and body["total"] == 1


@pytest.mark.asyncio
async def test_what_the_clusters_parameter_takes(monkeypatch, sqlite_db):
    c, _ = client(monkeypatch, sqlite_db)
    url = "/api/v1/alerts/inbox"
    assert c.get(url).status_code == 422
    assert c.get(f"{url}?cluster=self&clusters=self").status_code == 400
    assert c.get(f"{url}?clusters=" + ",".join(f"c{i}" for i in range(50))).status_code == 200
    assert c.get(f"{url}?clusters=" + ",".join(f"c{i}" for i in range(51))).status_code == 400
    assert c.get(f"{url}?clusters=" + "x" * 129).status_code == 400


@pytest.mark.asyncio
async def test_the_same_alert_in_two_clusters_keeps_its_own_investigation(sqlite_db):
    db = sqlite_db
    await put_in(db, "a")
    await put_in(db, "b")
    of_a = await store.insert(db, cluster="a", fingerprint="fp1", status="done", received_at=NOW)
    rows, _, _ = await inbox.list_rows(db, cluster=["a", "b"], stale_before=NOW - timedelta(hours=8))
    by_cluster = {r.cluster: r.id for r in rows}
    found = await inbox.investigations_for(db, rows)
    assert {k: v.id for k, v in found.items()} == {by_cluster["a"]: of_a}
    of_b = await store.insert(db, cluster="b", fingerprint="fp1", status="done", received_at=NOW + timedelta(minutes=1))
    found = await inbox.investigations_for(db, rows)
    assert {k: v.id for k, v in found.items()} == {by_cluster["a"]: of_a, by_cluster["b"]: of_b}


def resolved_then_fired_again(monkeypatch, db, clock):
    return a_firing_while_behind(monkeypatch, db, starts="2026-10-21T01:50:00.000000000Z", clock=clock)


@pytest.mark.asyncio
async def test_a_done_report_of_an_earlier_firing_is_named_as_such_and_may_be_asked_for_again(monkeypatch, sqlite_db):
    """An alert that resolved and fires again within the dedupe window folds into yesterday's investigation: the webhook
    queues no model run for it, the window says whose report it shows, and "Investigate now" starts this firing's own."""
    await a_firing_while_behind(monkeypatch, sqlite_db)
    old = (await store.list_rows(sqlite_db))[0][0]
    await store.finish(sqlite_db, old.id, status="done", report="The node ran out of memory.")
    later = BEHIND + timedelta(hours=23)
    again = await resolved_then_fired_again(monkeypatch, sqlite_db, later)
    assert (await store.list_rows(sqlite_db))[1] == 1  # a flapping alert adds no model run
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=later + timedelta(minutes=1))
    body = c.get(f"/api/v1/alerts/inbox/{again.id}").json()
    shown = body["investigation"]
    assert (shown["id"], shown.get("earlier_firing"), shown.get("starts_at")) == (old.id, True, AM_STARTS.isoformat() + "Z")
    assert (body["investigate_now"]["allowed"], body["investigate_now"]["reason"]) == (True, "")
    items = c.get("/api/v1/alerts/inbox?cluster=self").json()["items"]
    assert {i["starts_at"]: i["investigation"]["earlier_firing"] for i in items} == {
        AM_STARTS.isoformat() + "Z": False, again.starts_at.isoformat() + "Z": True}
    r = c.post(f"/api/v1/alerts/inbox/{again.id}/investigate").json()
    new = r["investigation"]
    assert (r["started"], new["status"], new["earlier_firing"]) == (True, "queued", False) and new["id"] != old.id
    r = c.post(f"/api/v1/alerts/inbox/{again.id}/investigate").json()  # a second press, or another replica's after the lock
    assert (r["started"], r["investigation"]["id"]) == (False, new["id"])
    await resolved_then_fired_again(monkeypatch, sqlite_db, later + timedelta(hours=4))  # Alertmanager's resend
    assert (await store.list_rows(sqlite_db))[1] == 2


@pytest.mark.asyncio
async def test_an_earlier_firings_investigation_still_under_way_is_not_doubled(monkeypatch, sqlite_db):
    await a_firing_while_behind(monkeypatch, sqlite_db)
    old = (await store.list_rows(sqlite_db))[0][0]
    later = BEHIND + timedelta(hours=1)
    again = await resolved_then_fired_again(monkeypatch, sqlite_db, later)
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=later + timedelta(minutes=1))
    body = c.post(f"/api/v1/alerts/inbox/{again.id}/investigate").json()
    assert (body["started"], body["investigation"]["id"], body["investigation"]["earlier_firing"]) == (False, old.id, True)
    assert body["investigate_now"]["reason"] == "investigating"


@pytest.mark.asyncio
async def test_an_investigation_without_a_start_belongs_to_the_firing_it_was_received_for(sqlite_db):
    db = sqlite_db
    await put(db)
    row = (await rows_of(db))[0][0]
    same = SimpleNamespace(status="done", starts_at=None, received_at=row.first_received_at)
    before = SimpleNamespace(status="done", starts_at=None, received_at=row.first_received_at - timedelta(hours=1))
    assert (store.of_earlier_firing(same, row), store.of_earlier_firing(before, row)) == (False, True)


@pytest.mark.asyncio
async def test_a_skip_that_folded_into_an_earlier_firings_row_is_this_firings(monkeypatch, sqlite_db):
    """The webhook keeps one skipped row per alert in the dedupe window and writes the newest reason into it: the reason a
    later firing's window shows is why that firing was not investigated."""
    paused = [skip_reasons.hourly_cap(1), skip_reasons.daily_token_budget(5)]

    async def reason(*args, **kwargs):
        return paused.pop(0)

    monkeypatch.setattr(store, "pause_reason", reason)
    await a_firing_while_behind(monkeypatch, sqlite_db)
    later = BEHIND + timedelta(hours=23)
    again = await resolved_then_fired_again(monkeypatch, sqlite_db, later)
    assert (await store.list_rows(sqlite_db))[1] == 1 and paused == []
    c, _ = client(monkeypatch, sqlite_db, matrix=INVESTIGATOR, at=later + timedelta(minutes=1))
    shown = c.get(f"/api/v1/alerts/inbox/{again.id}").json()["investigation"]
    assert (shown["status"], shown["skip_reason_key"], shown["earlier_firing"]) == ("skipped", "daily_token_budget", False)
