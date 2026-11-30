"""N1: the audit database is a precondition for write tools. audit_ready probes
the engine (cached), require_audit_ready refuses when the probe fails, and the
approve endpoint answers 503 before the approval leaves `pending`."""
from types import SimpleNamespace

import pytest

from app.services import audit_writer


class _Conn:
    def __init__(self, fail):
        self.fail = fail

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, *_args, **_kwargs):
        if self.fail:
            raise ConnectionRefusedError("connection refused")
        return None


class _Engine:
    def __init__(self, fail):
        self.fail = fail

    def connect(self):
        return _Conn(self.fail)


def _pg_db(fail):
    async def get():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine(fail))

    return get


@pytest.fixture(autouse=True)
def _fresh_cache(monkeypatch):
    monkeypatch.delenv("AUDIT_FAIL_CLOSED", raising=False)
    audit_writer._ready_cache.update(at=0.0, ok=True, error=None)
    audit_writer._write_broken = False
    audit_writer._rows_seen = audit_writer._rows_refused
    audit_writer._check = None
    audit_writer._check_tasks.clear()
    yield
    audit_writer._ready_cache.update(at=0.0, ok=True, error=None)
    audit_writer._write_broken = False
    audit_writer._check = None  # a task of this test's event loop, which ends with it
    audit_writer._check_tasks.clear()


async def _checks_ended():
    """Waits for the checks still running in the background (a cut check's cleanup) to end."""
    import asyncio

    if audit_writer._check_tasks:
        await asyncio.wait(set(audit_writer._check_tasks), timeout=2.0)
    assert not audit_writer._check_tasks and audit_writer._check is None


@pytest.mark.asyncio
async def test_ready_when_select_succeeds(monkeypatch):
    import app.database

    monkeypatch.setattr(app.database, "get_db_service", _pg_db(fail=False))
    assert await audit_writer.audit_ready() == (True, None)
    await audit_writer.require_audit_ready()  # no raise


@pytest.mark.asyncio
async def test_refuses_when_select_fails_and_caches(monkeypatch):
    import app.database

    calls = {"n": 0}
    original = _pg_db(fail=True)

    async def counting():
        calls["n"] += 1
        return await original()

    monkeypatch.setattr(app.database, "get_db_service", counting)
    ok, err = await audit_writer.audit_ready()
    assert ok is False and "connection refused" in err
    with pytest.raises(audit_writer.AuditUnavailable):
        await audit_writer.require_audit_ready()
    # Second check inside READY_TTL_SEC reuses the probe result.
    assert calls["n"] == 1


@pytest.mark.asyncio
async def test_fail_closed_off_never_probes(monkeypatch):
    import app.database

    monkeypatch.setenv("AUDIT_FAIL_CLOSED", "false")

    async def boom():
        raise AssertionError("must not probe")

    monkeypatch.setattr(app.database, "get_db_service", boom)
    assert await audit_writer.audit_ready() == (True, None)


@pytest.mark.asyncio
async def test_sqlite_dev_database_is_always_ready(monkeypatch):
    import app.database

    async def sqlite():
        return SimpleNamespace(database_url="sqlite+aiosqlite:///:memory:")

    monkeypatch.setattr(app.database, "get_db_service", sqlite)
    assert await audit_writer.audit_ready() == (True, None)


@pytest.mark.asyncio
async def test_write_audit_reports_the_row_and_drops_the_cache(monkeypatch, capsys):
    import app.database

    class _Begin(_Conn):
        pass

    class _EngineBegin:
        def __init__(self, fail):
            self.fail = fail

        def begin(self):
            return _Begin(self.fail)

    async def ok_db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_EngineBegin(False))

    async def bad_db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_EngineBegin(True))

    monkeypatch.setattr(app.database, "get_db_service", ok_db)
    assert await audit_writer.write_audit(action="ai.tool.approve") is True

    audit_writer._ready_cache.update(at=10**9, ok=True, error=None)  # pretend a fresh "ready"
    before = audit_writer.write_failures
    monkeypatch.setattr(app.database, "get_db_service", bad_db)
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    assert audit_writer.write_failures == before + 1
    assert audit_writer._ready_cache["at"] == 0.0  # next readiness check probes again
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_approve_refuses_before_leaving_pending(monkeypatch):
    """With the audit database down, POST /tool-approvals/{id}/approve is 503
    and the approval is still pending (no transition, no tool run)."""
    from fastapi import HTTPException

    import app.api as api
    import app.database

    monkeypatch.setattr(app.database, "get_db_service", _pg_db(fail=True))

    transitions = []

    class _DB:
        async def transition_tool_approval(self, *a, **k):
            transitions.append((a, k))
            return None

    approval = SimpleNamespace(id="ap1", user_id="u1", cluster="self", tool="k8s_scale", args={"replicas": 2}, session_id="s1")

    async def load(approval_id, payload):
        return _DB(), approval

    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1"))
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")

    with pytest.raises(HTTPException) as exc:
        await api.approve_tool_approval("ap1", request=SimpleNamespace(), authorization="Bearer x")
    assert exc.value.status_code == 503 and "audit unavailable" in exc.value.detail
    assert transitions == []  # still pending


# --- chat read tools, investigations and rejections (2026-10-21 audit gaps B2·B5·B6·B7) ---


class _ChatService:
    def __init__(self, response):
        self.response = response
        self.tool_server = None
        self.executed = []

    async def _execute_function_with_context(self, name, args, ctx):
        self.executed.append(name)
        return self.response


def _patch_chat_audit(monkeypatch, ready):
    rows = []

    async def audit_ready():
        return (True, None) if ready else (False, "database unreachable")

    async def write_audit(**kw):
        rows.append(kw)
        return ready

    monkeypatch.setattr(audit_writer, "audit_ready", audit_ready)
    monkeypatch.setattr(audit_writer, "write_audit", write_audit)
    return rows


ACTOR = {"user_id": "u1", "email": "dev@example.com"}


@pytest.mark.asyncio
async def test_a_chat_read_tool_does_not_run_when_its_row_cannot_be_stored(monkeypatch):
    import json

    from app.services.ai import streaming

    rows = _patch_chat_audit(monkeypatch, ready=False)
    service = _ChatService('{"items": []}')
    _events, _entry, llm_text = await streaming._call_tool(
        service, None, None, "s1", [], None, "k8s_get_pod_logs", {"namespace": "apps", "pod_name": "web-0"},
        iteration=1, audit_actor=ACTOR, audit_http=None)
    assert service.executed == []  # the cluster was not read
    assert json.loads(llm_text)["status"] == "audit_unavailable"
    assert rows[-1]["action"] == "ai.tool.call" and rows[-1]["result"] == "failure" and rows[-1]["error"] == "audit_unavailable"


@pytest.mark.asyncio
async def test_a_chat_tool_row_says_how_the_call_ended(monkeypatch):
    from app.services.ai import streaming

    rows = _patch_chat_audit(monkeypatch, ready=True)
    for response, result, status in [
        ('{"count": 3, "resource_type": "pods"}', "success", None),
        ('{"status": "not_found", "similar": ["web-1"]}', "success", "not_found"),  # the tool answered
        ('{"error": "권한 없음"}', "failure", None),
        ('{"status": "forbidden", "message": "no"}', "failure", "forbidden"),
    ]:
        await streaming._call_tool(
            _ChatService(response), None, None, "s1", [], None, "k8s_count", {"resource_type": "pods"},
            iteration=1, audit_actor=ACTOR, audit_http=None)
        assert (rows[-1]["result"], rows[-1]["after"]["status"]) == (result, status), response


def test_tool_outcome_reads_errors_refusals_and_answers():
    from app.services.ai.streaming import tool_outcome

    assert tool_outcome('{"error": "boom"}') == ("failure", "boom", None)
    assert tool_outcome('{"status": "not_permitted"}') == ("failure", "not_permitted", "not_permitted")
    assert tool_outcome('{"status": "rate_limited"}')[0] == "failure"
    assert tool_outcome('{"status": "busy", "reason": "this cluster\'s log store is busy"}') == ("failure", "busy", "busy")
    assert tool_outcome('{"status": "unavailable"}') == ("success", None, "unavailable")
    assert tool_outcome("NAME READY\npod-1 1/1") == ("success", None, None)  # kubectl text
    assert tool_outcome('[1, 2]') == ("success", None, None)


@pytest.mark.asyncio
async def test_an_investigation_does_not_start_while_the_audit_store_is_down(monkeypatch):
    from app.services.investigation import runner

    async def down():
        return False, "database unreachable"

    monkeypatch.setattr(runner, "audit_ready", down)
    with pytest.raises(runner.InvestigationError, match="audit log unavailable"):
        await runner.investigate(SimpleNamespace(timeout_seconds=60), SimpleNamespace(id="inv-1"))


@pytest.mark.asyncio
async def test_reject_refuses_before_leaving_pending(monkeypatch):
    from fastapi import HTTPException

    import app.api as api
    import app.database

    monkeypatch.setattr(app.database, "get_db_service", _pg_db(fail=True))
    transitions = []

    class _DB:
        async def transition_tool_approval(self, *a, **k):
            transitions.append((a, k))
            return None

    approval = SimpleNamespace(id="ap1", user_id="u1", cluster="self", tool="k8s_scale", args={}, session_id="s1")

    async def load(approval_id, payload):
        return _DB(), approval

    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1"))
    with pytest.raises(HTTPException) as exc:
        await api.reject_tool_approval("ap1", request=SimpleNamespace(), authorization="Bearer x")
    assert exc.value.status_code == 503 and transitions == []


@pytest.mark.asyncio
async def test_after_a_failed_write_readiness_probes_a_write(monkeypatch):
    """The database answers SELECT 1 but the audit table takes no row: after a failed write, readiness probes an
    insert (rolled back) and refuses until one lands; no probe before any failure."""
    import app.database

    state = {"insert_fails": True, "statements": [], "rollbacks": 0}

    class _ProbeConn:
        began = False  # as SQLAlchemy 2's AsyncConnection: the first execute begins the transaction

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def begin(self):
            if self.began:
                raise RuntimeError("a transaction is already begun on this connection")
            self.began = True

        async def rollback(self):
            state["rollbacks"] += 1
            self.began = False

        async def execute(self, stmt, *_a, **_k):
            self.began = True
            sql = str(stmt).strip()
            state["statements"].append(sql.split()[0])
            if sql.startswith("INSERT") and state["insert_fails"]:
                raise RuntimeError("audit table refuses rows")

    class _ProbeEngine:
        def connect(self):
            return _ProbeConn()

        def begin(self):  # write_audit's transaction
            return _ProbeConn()

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_ProbeEngine())

    monkeypatch.setattr(app.database, "get_db_service", db)
    monkeypatch.setattr(audit_writer, "_write_broken", False)
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"] == ["SELECT"]  # healthy: no probe

    assert await audit_writer.write_audit(action="ai.tool.call") is False  # the row is refused
    ok, err = await audit_writer.audit_ready()
    assert ok is False and "refuses rows" in err and state["rollbacks"] == 1

    state["insert_fails"] = False
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert audit_writer._write_broken is False
    before = len(state["statements"])
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"][before:] == ["SELECT"]  # no probe once healthy again
    # a row that lands clears it without a probe
    state["insert_fails"] = True
    assert await audit_writer.write_audit(action="ai.tool.call") is False and audit_writer._write_broken is True
    state["insert_fails"] = False
    assert await audit_writer.write_audit(action="ai.tool.call") is True and audit_writer._write_broken is False


@pytest.mark.asyncio
async def test_readiness_comes_back_on_a_real_connection_once_the_table_takes_rows(monkeypatch, tmp_path, capsys):
    """The same on a SQLAlchemy connection (sqlite here, standing in under a postgresql URL; on PostgreSQL in
    test_audit_ready_postgres.py): the probe's insert goes in the transaction SELECT 1 began, so readiness comes back
    once a trigger stops refusing rows, and the probe leaves no row."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    import app.database

    columns = ("service, action, actor_user_id, actor_email, target_user_id, target_email, target_type, target_id, "
               "before, after, request_ip, user_agent, request_id, path, cluster, namespace, result, error")
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'audit.db'}")
    try:
        async with engine.begin() as conn:
            await conn.execute(text(f"CREATE TABLE auth_audit_logs (id INTEGER PRIMARY KEY, {columns})"))
            await conn.execute(text("CREATE TRIGGER refuse BEFORE INSERT ON auth_audit_logs "
                                    "BEGIN SELECT RAISE(ABORT, 'audit table refuses rows'); END"))

        async def db():
            return SimpleNamespace(database_url="postgresql+asyncpg://stand-in", engine=engine)

        async def actions():
            async with engine.connect() as conn:
                return [r[0] for r in await conn.execute(text("SELECT action FROM auth_audit_logs ORDER BY id"))]

        monkeypatch.setattr(app.database, "get_db_service", db)
        assert await audit_writer.write_audit(action="ai.tool.call") is False
        ok, err = await audit_writer.audit_ready()
        assert ok is False and "refuses rows" in err

        async with engine.begin() as conn:
            await conn.execute(text("DROP TRIGGER refuse"))
        audit_writer._ready_cache["at"] = 0.0
        assert await audit_writer.audit_ready() == (True, None)
        assert audit_writer._write_broken is False and await actions() == []
        assert await audit_writer.write_audit(action="ai.tool.call") is True
        assert await actions() == ["ai.tool.call"]
    finally:
        await engine.dispose()
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
@pytest.mark.parametrize("probing", [False, True], ids=["select-only", "probe"])
async def test_a_write_that_fails_while_readiness_is_checked_keeps_it_refused(monkeypatch, capsys, probing):
    """A row refused while a check waits on SELECT 1 (the check's own statements pass, as with a lock or a statement
    timeout on that row): the check does not clear the failure or answer ready, with or without its own probe, and the
    check READY_TTL_SEC later probes a write before readiness comes back."""
    import asyncio

    import app.database

    state = {"statements": [], "gate": asyncio.Event(), "started": asyncio.Event()}

    class _Conn:
        def __init__(self, own_write):
            self.own_write = own_write

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def rollback(self):
            state["statements"].append("ROLLBACK")

        async def execute(self, stmt, *_a, **_k):
            if self.own_write:  # write_audit's row
                raise RuntimeError("audit table refuses rows")
            sql = str(stmt).split()[0]
            state["statements"].append(sql)
            if sql == "SELECT" and not state["gate"].is_set():
                state["started"].set()
                await state["gate"].wait()

    class _Engine:
        def connect(self):
            return _Conn(own_write=False)

        def begin(self):
            return _Conn(own_write=True)

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine())

    monkeypatch.setattr(app.database, "get_db_service", db)
    monkeypatch.setattr(audit_writer, "_write_broken", probing)
    probe = ["SELECT", "INSERT", "ROLLBACK"]

    check = asyncio.create_task(audit_writer.audit_ready())
    await state["started"].wait()  # the check is waiting on SELECT 1
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    state["gate"].set()
    ok, err = await check
    assert ok is False and "failed during the readiness check" in err
    assert audit_writer._write_broken is True
    assert state["statements"] == (probe if probing else ["SELECT"])
    assert (await audit_writer.audit_ready())[0] is False  # the refusal is what READY_TTL_SEC keeps
    assert state["statements"] == (probe if probing else ["SELECT"])

    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"][-3:] == probe and audit_writer._write_broken is False
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_connect_that_never_comes_is_refused_within_the_checks_wait(monkeypatch):
    """The connection is inside the check's deadline, not only SELECT 1: a database that drops the connect (or a pool
    with no connection to give) refuses within READY_WAIT_SEC (2 s) instead of the driver's connect timeout."""
    import asyncio
    import time

    import app.database

    class _NeverConnects:
        async def __aenter__(self):
            await asyncio.Event().wait()

        async def __aexit__(self, *exc):
            return False

    class _Engine:
        def connect(self):
            return _NeverConnects()

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine())

    monkeypatch.setattr(app.database, "get_db_service", db)
    assert audit_writer.READY_WAIT_SEC == 2.0
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    started = time.monotonic()
    ok, err = await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0)
    assert (ok, err) == (False, "TimeoutError")
    assert time.monotonic() - started < 1.0
    with pytest.raises(audit_writer.AuditUnavailable):
        await audit_writer.require_audit_ready()  # the refusal is kept, not a second wait
    await _checks_ended()


def _refused_row(sqlstate):
    """The database's refusal of a row for its text, as SQLAlchemy raises it."""
    from sqlalchemy.exc import DBAPIError

    orig = Exception("refused")
    orig.sqlstate = sqlstate
    return DBAPIError("INSERT", {}, orig)


def _scripted_state(hold=(), fail=(), refuse=()):
    import asyncio

    return {"statements": [], "fail": set(fail), "refuse": dict(refuse), "hold": {k: asyncio.Event() for k in hold},
            "reached": {k: asyncio.Event() for k in hold}}


def _scripted_db(state):
    """A database whose statements do what `state` says, keyed "SELECT" and "INSERT" for a check's own statements and
    by the action for a write_audit row: a key in `hold` waits for its event (`reached` set on arrival), "ROLLBACK" and
    "CLOSE" (the check's connection given back) too, a key in `fail` raises, "ROLLBACK" too, one in `refuse` raises the
    refusal of its SQLSTATE. `statements` lists the check's statements, its rollback too."""

    async def at(key):
        if key in state["hold"]:
            state["reached"][key].set()
            await state["hold"][key].wait()

    class _Conn:
        def __init__(self, write):
            self.write = write

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            if not self.write:
                await at("CLOSE")
            return False

        async def rollback(self):
            state["statements"].append("ROLLBACK")
            await at("ROLLBACK")
            if "ROLLBACK" in state["fail"]:
                raise RuntimeError("rollback failed")

        async def execute(self, stmt, params=None):
            key = params["action"] if self.write else str(stmt).split()[0]
            if not self.write:
                state["statements"].append(key)
            await at(key)
            if key in state["fail"]:
                raise RuntimeError("audit table refuses rows")
            if key in state["refuse"]:
                raise _refused_row(state["refuse"][key])

    class _Engine:
        def connect(self):
            return _Conn(write=False)

        def begin(self):
            return _Conn(write=True)

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine())

    return db


@pytest.mark.asyncio
async def test_a_failed_probe_stands_over_a_write_that_landed_while_it_ran(monkeypatch, capsys):
    """A write fails, the next check probes, a write that started after the failure lands while the probe's row is on
    its way, then the table refuses that row: the failed probe stands as a failed write does, so the check after it
    probes again instead of answering ready on SELECT 1 alone (Go:
    TestGuardedAFailedProbeStandsOverAWriteThatLandedWhileItRan)."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["INSERT"], fail=["INSERT", "ai.tool.call"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    assert audit_writer._write_broken is True

    check = asyncio.create_task(audit_writer.audit_ready())
    await asyncio.wait_for(state["reached"]["INSERT"].wait(), timeout=2.0)  # the probe's row is on its way
    state["fail"].discard("ai.tool.call")
    assert await audit_writer.write_audit(action="ai.tool.call") is True
    assert audit_writer._write_broken is False  # it started after the failure and landed
    state["hold"]["INSERT"].set()
    ok, err = await asyncio.wait_for(check, timeout=2.0)
    assert ok is False and "refuses rows" in err
    assert audit_writer._write_broken is True

    audit_writer._ready_cache["at"] = 0.0
    ok, err = await audit_writer.audit_ready()
    assert ok is False and "refuses rows" in err
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"] * 2  # probed again, not SELECT 1 alone
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_write_that_lands_late_does_not_clear_a_failure_that_came_first(monkeypatch, capsys):
    """Write A starts, write B fails, then A lands: A started before B's failure, so it does not clear it, and the next
    check probes a write (refused here) instead of answering ready on SELECT 1 alone (Go:
    TestGuardedAWriteThatLandsLateDoesNotClearAFailureThatCameFirst)."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["ai.chat.send"], fail=["ai.tool.call", "INSERT"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))

    first = asyncio.create_task(audit_writer.write_audit(action="ai.chat.send"))
    await asyncio.wait_for(state["reached"]["ai.chat.send"].wait(), timeout=2.0)  # A's row is on its way
    assert await audit_writer.write_audit(action="ai.tool.call") is False  # B
    state["hold"]["ai.chat.send"].set()
    assert await asyncio.wait_for(first, timeout=2.0) is True  # A lands after B failed
    assert audit_writer._write_broken is True

    ok, err = await audit_writer.audit_ready()
    assert ok is False and "refuses rows" in err
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_write_that_starts_after_a_failure_and_lands_brings_readiness_back(monkeypatch, capsys):
    """By design a row that landed and started after the last failure is the evidence that the table takes rows: it
    clears the failure and is the answer for READY_TTL_SEC, and the check after that is SELECT 1 alone (Go: a write that
    started after the last failed write or probe and landed)."""
    import app.database

    state = _scripted_state(fail=["ai.tool.call"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    assert audit_writer._write_broken is True
    state["fail"].clear()
    assert await audit_writer.write_audit(action="ai.tool.call") is True
    assert audit_writer._write_broken is False
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"] == []  # the landed row is the answer
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"] == ["SELECT"]
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_probe_cut_by_the_checks_deadline_is_a_failed_probe(monkeypatch, capsys):
    """The check's deadline comes while the probe's row is on its way: the row did not land, so it stands as a refused
    probe does (_fail_seen moves, _write_broken stays set) and the next check probes again."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["INSERT"], fail=["ai.tool.call"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    seen = audit_writer._fail_seen

    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    ok, err = await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0)
    assert (ok, err) == (False, "TimeoutError")
    assert state["reached"]["INSERT"].is_set()  # the deadline came during the probe's insert
    assert audit_writer._fail_seen == seen + 1 and audit_writer._write_broken is True
    await _checks_ended()  # the cut check's rollback runs in the background
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]

    state["hold"]["INSERT"].set()
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"][3:] == ["SELECT", "INSERT", "ROLLBACK"]  # probed again, not SELECT 1 alone
    assert audit_writer._write_broken is False
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_probe_whose_row_landed_and_only_the_rollback_failed_is_not_a_failed_probe(monkeypatch, capsys):
    """The probe's row landed and only the rollback after it failed: the check ended in an error, so it is refused, but
    by design that is not a failed probe: _fail_seen does not move, _write_broken stays as the failed write left it and
    the next check probes again."""
    import app.database

    state = _scripted_state(fail=["ai.tool.call", "ROLLBACK"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    seen = audit_writer._fail_seen

    ok, err = await audit_writer.audit_ready()
    assert ok is False and "rollback failed" in err
    assert audit_writer._fail_seen == seen and audit_writer._write_broken is True
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]

    state["fail"].discard("ROLLBACK")
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"][3:] == ["SELECT", "INSERT", "ROLLBACK"]
    assert audit_writer._write_broken is False
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
@pytest.mark.parametrize("cleanup", ["CLOSE", "ROLLBACK"], ids=["close", "rollback"])
async def test_a_cut_check_whose_cleanup_hangs_is_refused_at_its_deadline(monkeypatch, capsys, cleanup):
    """The database stops answering: the check is cut at READY_WAIT_SEC and its cleanup (the connection given back, or
    the probe's rollback) does not end. The caller is refused at the deadline, not when the cleanup ends; the cleanup
    goes on in the background, and a request that comes while it does is refused at once as still cleaning up (not
    "TimeoutError"), with no second check."""
    import asyncio
    import time

    import app.database

    state = _scripted_state(hold=["SELECT" if cleanup == "CLOSE" else "INSERT", cleanup], fail=["ai.tool.call"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    if cleanup == "ROLLBACK":
        assert await audit_writer.write_audit(action="ai.tool.call") is False  # the next check probes
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)

    started = time.monotonic()
    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    assert time.monotonic() - started < 1.0
    await asyncio.wait_for(state["reached"][cleanup].wait(), timeout=2.0)
    task = audit_writer._check["task"]
    assert not task.done()  # the cleanup waits on the database

    audit_writer._ready_cache["at"] = 0.0
    started = time.monotonic()
    assert await audit_writer.audit_ready() == (False, audit_writer._CLEANUP_UNDER_WAY)
    assert audit_writer._CLEANUP_UNDER_WAY != "TimeoutError"
    assert time.monotonic() - started < 1.0
    assert state["statements"] == (["SELECT", "INSERT", "ROLLBACK"] if cleanup == "ROLLBACK" else ["SELECT"])
    assert audit_writer._check_tasks == {task}  # no second check while the cut one cleans up

    for event in state["hold"].values():
        event.set()
    await _checks_ended()
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_requests_that_come_together_share_one_check(monkeypatch):
    """Five requests while SELECT 1 waits on the database: one check runs and each takes its answer (Go: one check at a
    time, startCheckLocked), so a database that does not answer holds one connection of the pool, not one a request."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["SELECT"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    callers = [asyncio.create_task(audit_writer.audit_ready()) for _ in range(5)]
    await asyncio.wait_for(state["reached"]["SELECT"].wait(), timeout=2.0)
    assert len(audit_writer._check_tasks) == 1
    state["hold"]["SELECT"].set()
    assert await asyncio.wait_for(asyncio.gather(*callers), timeout=2.0) == [(True, None)] * 5
    assert state["statements"] == ["SELECT"]
    await _checks_ended()


@pytest.mark.asyncio
async def test_a_cut_check_that_ends_without_an_error_later_changes_no_answer(monkeypatch):
    """The probe is cut at the deadline and its row lands after all, the check ending without an error in the
    background (a driver that lets a cancelled statement finish): the refusal and the failed probe it was counted as
    stand, and the next check probes again."""
    import asyncio

    import app.database

    state = {"statements": [], "late": asyncio.Event()}

    class _Conn:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def rollback(self):
            state["statements"].append("ROLLBACK")

        async def execute(self, stmt, *_a, **_k):
            sql = str(stmt).split()[0]
            state["statements"].append(sql)
            if sql == "INSERT" and not state["late"].is_set():
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:  # not passed on: the row lands once `late` is set
                    await state["late"].wait()

    class _Engine:
        def connect(self):
            return _Conn()

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine())

    monkeypatch.setattr(app.database, "get_db_service", db)
    monkeypatch.setattr(audit_writer, "_write_broken", True)
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    seen = audit_writer._fail_seen
    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    task = audit_writer._check["task"]
    state["late"].set()
    await _checks_ended()
    assert not task.cancelled() and task.exception() is None  # it ended as a check that passed
    assert audit_writer._fail_seen == seen + 1 and audit_writer._write_broken is True
    assert (audit_writer._ready_cache["ok"], audit_writer._ready_cache["error"]) == (False, "TimeoutError")

    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"] * 2  # probed again, not SELECT 1 alone


@pytest.mark.asyncio
async def test_what_a_cut_check_ends_in_is_retrieved(monkeypatch, caplog, capsys):
    """The probe is cut at the deadline and the rollback of its cleanup fails: the task's error is retrieved when it
    ends, so asyncio logs no "Task exception was never retrieved" once it is collected, and the answer stays the
    deadline's."""
    import asyncio
    import gc
    import logging

    import app.database

    caplog.set_level(logging.ERROR, logger="asyncio")
    state = _scripted_state(hold=["INSERT"], fail=["ai.tool.call", "ROLLBACK"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    await _checks_ended()  # the rollback after the cut failed
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]
    assert audit_writer._ready_cache["error"] == "TimeoutError"
    gc.collect()
    messages = [r.getMessage() for r in caplog.records]
    # the check's task only: a task an earlier test left unretrieved can be collected here too
    assert [m for m in messages if "never retrieved" in m and "_ready_check" in m] == []
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_cut_check_that_ends_in_an_error_logs_its_kind_once(monkeypatch, caplog, capsys):
    """The probe is cut at the deadline and the rollback of its cleanup fails: one WARNING line names the kind of the
    error, not its message, and the answer stays the deadline's. A check not cut that ends in an error is answered with
    it and logs no such line."""
    import asyncio
    import logging

    import app.database

    def warnings():
        return [r.getMessage() for r in caplog.records
                if r.name == audit_writer.logger.name and r.levelno == logging.WARNING]

    caplog.set_level(logging.WARNING, logger=audit_writer.logger.name)
    state = _scripted_state(hold=["INSERT"], fail=["ai.tool.call", "ROLLBACK"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False  # logged at ERROR, not counted below
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    await _checks_ended()  # the rollback after the cut failed
    assert warnings() == ["audit readiness check cut at its deadline ended in RuntimeError"]
    assert audit_writer._ready_cache["error"] == "TimeoutError"

    state["hold"]["INSERT"].set()
    audit_writer._ready_cache["at"] = 0.0
    ok, err = await audit_writer.audit_ready()  # not cut: its rollback fails and that is the answer
    assert ok is False and "rollback failed" in err
    await _checks_ended()
    assert len(warnings()) == 1
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_write_that_fails_during_the_first_database_use_makes_the_check_probe(monkeypatch, capsys):
    """The first database use writes audit rows of its own (the interrupted approvals) before audit_ready gets the
    database, and one fails: the check reads that failure after the await, so it probes a write instead of SELECT 1
    alone, and passes once the probe's row lands."""
    import app.database

    state = _scripted_state(fail=["ai.tool.interrupt"])
    scripted = _scripted_db(state)
    calls = []

    async def db():
        calls.append("db")
        if len(calls) == 1:  # audit_ready's own call: a row of the first use fails meanwhile
            assert await audit_writer.write_audit(action="ai.tool.interrupt") is False
        return await scripted()

    monkeypatch.setattr(app.database, "get_db_service", db)
    assert audit_writer._write_broken is False
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]
    assert audit_writer._write_broken is False
    await _checks_ended()
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_failed_probe_ends_the_pass_a_landed_row_left(monkeypatch, capsys):
    """A row that lands while a probe's row is on its way is a pass for the requests that come meanwhile; the probe the
    table then refuses is the later answer, so it ends that pass at once instead of READY_TTL_SEC later."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["INSERT"], fail=["INSERT", "ai.tool.call"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False

    check = asyncio.create_task(audit_writer.audit_ready())
    await asyncio.wait_for(state["reached"]["INSERT"].wait(), timeout=2.0)  # the probe's row is on its way
    state["fail"].discard("ai.tool.call")
    assert await audit_writer.write_audit(action="ai.tool.call") is True
    assert await audit_writer.audit_ready() == (True, None)  # the row that landed
    state["hold"]["INSERT"].set()
    assert (await asyncio.wait_for(check, timeout=2.0))[0] is False
    ok, err = await audit_writer.audit_ready()  # the kept answer, no new check
    assert ok is False and "refuses rows" in err
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_commit_that_fails_while_readiness_is_checked_keeps_it_refused(monkeypatch, capsys):
    """The commit of a row in its caller's transaction fails while a check waits on SELECT 1: a failed write to the
    check, as a row refused on its own is."""
    import asyncio

    import app.database

    class _RefusesTheCommit:
        async def commit(self):
            raise RuntimeError("audit table refuses rows at commit")

    state = _scripted_state(hold=["SELECT"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    check = asyncio.create_task(audit_writer.audit_ready())
    await asyncio.wait_for(state["reached"]["SELECT"].wait(), timeout=2.0)
    with pytest.raises(RuntimeError):
        await audit_writer.commit_row(_RefusesTheCommit(), action="ai.tool.interrupt")
    state["hold"]["SELECT"].set()
    assert await asyncio.wait_for(check, timeout=2.0) == (False, audit_writer._FAILED_DURING_CHECK)
    assert audit_writer._write_broken is True
    await _checks_ended()
    capsys.readouterr()  # stdout mirror lines are not under test here


def test_a_row_is_refused_for_its_text_by_a_data_exception_or_a_value_past_a_limit():
    from sqlalchemy.exc import DBAPIError

    for sqlstate, refused in {"22021": True, "22P05": True, "22001": True, "22000": True, "54000": True, "54001": True,
                              "2200H": False, "22003": False, "23514": False, "42501": False, "53100": False,
                              "55P03": False, "57014": False, "08006": False}.items():
        assert audit_writer.refused_for_its_text(_refused_row(sqlstate)) is refused, sqlstate
    assert not audit_writer.refused_for_its_text(_refused_row(None))  # the driver's own, no answer of the database's
    assert not audit_writer.refused_for_its_text(DBAPIError("INSERT", {}, Exception("no state")))
    assert not audit_writer.refused_for_its_text(RuntimeError("22021"))


@pytest.mark.asyncio
async def test_a_row_refused_for_its_text_refuses_no_one(monkeypatch, capsys):
    """The row is counted and the next check probes a write after it; the probe lands, so the next action is not
    refused (Go: TestGuardedARowRefusedForItsTextDoesNotRefuseTheNextAction)."""
    import app.database

    state = _scripted_state(refuse={"ai.tool.call": "22P05"})
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    failures, seen = audit_writer.write_failures, audit_writer._fail_seen
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    assert audit_writer.write_failures == failures + 1
    assert audit_writer._fail_seen == seen and audit_writer._write_broken is False
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"]
    assert await audit_writer.audit_ready() == (True, None)  # kept
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"][3:] == ["SELECT"]  # the probe answered for the row
    capsys.readouterr()  # stdout mirror lines are not under test here


def _stepped_db(probes):
    """A database that answers SELECT 1 and refuses each written row for its text; the n-th probe's insert waits
    for what the test sets on probes[n]."""
    import asyncio

    class _Conn:
        def __init__(self, write):
            self.write = write

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def rollback(self):
            pass

        async def execute(self, stmt, params=None):
            if self.write:
                raise _refused_row("22021")
            if str(stmt).startswith("INSERT"):
                probes.append(asyncio.get_running_loop().create_future())
                await probes[-1]

    class _Engine:
        def connect(self):
            return _Conn(write=False)

        def begin(self):
            return _Conn(write=True)

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine())

    return db


async def _until(condition):
    import asyncio

    for _ in range(200):
        if condition():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("not within 2 s")


async def _two_refused_rows(monkeypatch):
    """Two rows refused for their text, the second while the first's check is in its probe: the probes, the caller
    that came before the second row and the one that came after it, the first probe's row landed."""
    import asyncio

    import app.database

    probes = []
    monkeypatch.setattr(app.database, "get_db_service", _stepped_db(probes))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    first = asyncio.create_task(audit_writer.audit_ready())
    await _until(lambda: len(probes) == 1)
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    second = asyncio.create_task(audit_writer.audit_ready())
    await asyncio.sleep(0)  # it joins the check under way
    probes[0].set_result(None)
    assert await asyncio.wait_for(first, timeout=2.0) == (True, None)
    assert audit_writer._ready_cache["at"] == 0.0  # not kept past the second row
    await _until(lambda: len(probes) == 2)
    assert not second.done()
    return probes, second


@pytest.mark.asyncio
async def test_a_row_refused_while_a_check_runs_refuses_no_one(monkeypatch, capsys):
    """The caller that came before the second row takes the first check's pass, the one that came after it waits for a
    check that began after it, and neither is refused (Go: TestGuardedARowRefusedWhileACheckRunsDoesNotRefuse)."""
    import asyncio

    probes, second = await _two_refused_rows(monkeypatch)
    probes[1].set_result(None)
    assert await asyncio.wait_for(second, timeout=2.0) == (True, None)
    assert await audit_writer.audit_ready() == (True, None) and len(probes) == 2  # kept
    await _checks_ended()
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_check_that_began_before_a_refused_row_does_not_answer_for_it(monkeypatch, capsys):
    """The table stops taking rows after the first probe landed: the caller that came after the second row gets what
    the later probe says (Go: TestGuardedACheckThatBeganBeforeARefusedRowDoesNotAnswerForIt)."""
    import asyncio

    probes, second = await _two_refused_rows(monkeypatch)
    probes[1].set_exception(RuntimeError("disk full"))
    assert await asyncio.wait_for(second, timeout=2.0) == (False, "disk full")
    assert audit_writer._write_broken is True
    assert (await audit_writer.audit_ready())[0] is False  # kept as a failed probe is
    await _checks_ended()
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_table_that_refuses_every_row_for_its_text_is_down(monkeypatch, capsys):
    """A column made too short refuses the probe's row as it did the first one: a failed probe, so writes are refused
    (Go: TestGuardedATableThatRefusesEveryRowForItsTextIsDown)."""
    import app.database

    state = _scripted_state(refuse={"ai.tool.call": "22001", "INSERT": "22001"})
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    assert (await audit_writer.audit_ready())[0] is False
    assert audit_writer._write_broken is True
    audit_writer._ready_cache["at"] = 0.0
    assert (await audit_writer.audit_ready())[0] is False
    assert state["statements"] == ["SELECT", "INSERT", "ROLLBACK"] * 2
    capsys.readouterr()  # stdout mirror lines are not under test here


@pytest.mark.asyncio
async def test_a_row_that_lands_answers_for_the_rows_refused_before_its_write_began(monkeypatch, capsys):
    """A row refused, then one that lands: the landed row is the answer. A row that lands late, its write begun before
    the refused one, is not: the next check probes (Go: TestGuardedAWriteThatLandsAfterARefusedRowAnswersForIt)."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["ai.chat.send"], refuse={"ai.tool.call": "22021"})
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    assert await audit_writer.write_audit(action="ai.chat.complete") is True
    assert await audit_writer.audit_ready() == (True, None) and state["statements"] == []
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None) and state["statements"] == ["SELECT"]  # nor a probe later

    late = asyncio.create_task(audit_writer.write_audit(action="ai.chat.send"))
    await asyncio.wait_for(state["reached"]["ai.chat.send"].wait(), timeout=2.0)
    assert await audit_writer.write_audit(action="ai.tool.call") is False
    state["hold"]["ai.chat.send"].set()
    assert await asyncio.wait_for(late, timeout=2.0) is True
    assert audit_writer._ready_cache["at"] == 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["statements"][1:] == ["SELECT", "INSERT", "ROLLBACK"]
    capsys.readouterr()  # stdout mirror lines are not under test here


def _cleanups_that_hang(count):
    """A database whose first `count` checks get no answer to SELECT 1 and, once cut, hang in giving their
    connection back until `release` is set or 500 waits of 10 ms (about 5 s) have passed, each cancel that comes
    meanwhile counted in `cancels` and not passed on; the checks after them pass. `opened` counts the connections."""
    import asyncio

    state = {"opened": 0, "cancels": 0, "release": asyncio.Event()}

    class _Conn:
        def __init__(self, hangs):
            self.hangs = hangs

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            for _ in range(500):  # a test that fails before `release` does not leave its event loop's close waiting
                if not self.hangs or state["release"].is_set():
                    break
                try:
                    await asyncio.sleep(0.01)
                except asyncio.CancelledError:
                    state["cancels"] += 1
            return False

        async def execute(self, *_a, **_k):
            if self.hangs:
                await asyncio.Event().wait()

    class _Engine:
        def connect(self):
            state["opened"] += 1
            return _Conn(hangs=state["opened"] <= count)

    async def db():
        return SimpleNamespace(database_url="postgresql+asyncpg://x", engine=_Engine())

    state["db"] = db
    return state


def _let_go_warnings(caplog):
    import logging

    name = audit_writer.logger.name
    return [r.getMessage() for r in caplog.records if r.name == name and r.levelno == logging.WARNING]


@pytest.mark.asyncio
async def test_a_check_still_cleaning_up_past_the_let_go_time_is_let_go_and_a_new_check_runs(monkeypatch, caplog):
    """A cut check whose cleanup does not end: until READY_LET_GO_SEC past its deadline a request is refused at once
    as still cleaning up; past that the next request lets it go (one more cancel, one WARNING line with the time since
    the deadline) and a new check runs and passes. The task let go stays held until it ends, and what it ends in
    changes no answer."""
    import asyncio
    import logging
    import re

    import app.database

    state = _cleanups_that_hang(1)
    monkeypatch.setattr(app.database, "get_db_service", state["db"])
    assert audit_writer.READY_LET_GO_SEC == 30.0 and audit_writer.READY_LET_GO_MAX == 2
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    caplog.set_level(logging.WARNING, logger=audit_writer.logger.name)

    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    first = audit_writer._check["task"]
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (False, audit_writer._CLEANUP_UNDER_WAY)  # within the let-go time
    assert state["opened"] == 1 and _let_go_warnings(caplog) == []

    monkeypatch.setattr(audit_writer, "READY_LET_GO_SEC", 0.05)
    await asyncio.sleep(0.25)  # past the deadline and the let-go time
    assert not first.done()
    audit_writer._ready_cache["at"] = 0.0
    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (True, None)
    assert state["opened"] == 2  # a new check ran
    assert state["cancels"] == 1  # the second cancel reached the cleanup
    lines = _let_go_warnings(caplog)
    assert len(lines) == 1 and "let_go=1" in lines[0]
    past = re.search(r"still cleaning up (\d+\.\d) s past its deadline", lines[0])
    assert past and float(past.group(1)) >= 0.2  # the time since the deadline, not READY_LET_GO_SEC (0.05)
    assert audit_writer._check is None and audit_writer._check_tasks == {first}  # held until it ends

    state["release"].set()
    await _checks_ended()
    assert (audit_writer._ready_cache["ok"], audit_writer._ready_cache["error"]) == (True, None)
    assert audit_writer._write_broken is False


@pytest.mark.asyncio
async def test_no_more_than_two_checks_are_let_go_at_once(monkeypatch, caplog):
    """Two checks let go still clean up and a third is past the let-go time: the request is refused at once as still
    cleaning up instead of a fourth check, so there are three check tasks at most."""
    import asyncio
    import logging

    import app.database

    state = _cleanups_that_hang(3)
    monkeypatch.setattr(app.database, "get_db_service", state["db"])
    monkeypatch.setattr(audit_writer, "READY_WAIT_SEC", 0.05)
    monkeypatch.setattr(audit_writer, "READY_LET_GO_SEC", 0.05)
    caplog.set_level(logging.WARNING, logger=audit_writer.logger.name)

    assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    for _ in range(2):  # let go, and the new check is cut too
        await asyncio.sleep(0.15)
        audit_writer._ready_cache["at"] = 0.0
        assert await asyncio.wait_for(audit_writer.audit_ready(), timeout=2.0) == (False, "TimeoutError")
    third = audit_writer._check["task"]
    assert state["opened"] == 3 and len(audit_writer._check_tasks) == 3

    await asyncio.sleep(0.15)
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (False, audit_writer._CLEANUP_UNDER_WAY)
    assert state["opened"] == 3 and len(audit_writer._check_tasks) == 3  # no fourth check
    assert audit_writer._check["task"] is third and not third.done()  # not let go
    assert [m.rsplit("let_go=", 1)[1].rstrip(")") for m in _let_go_warnings(caplog)] == ["1", "2"]

    state["release"].set()
    await _checks_ended()
    audit_writer._ready_cache["at"] = 0.0
    assert await audit_writer.audit_ready() == (True, None)
    assert state["opened"] == 4


@pytest.mark.asyncio
async def test_a_check_goes_on_when_the_request_that_started_it_is_cancelled(monkeypatch):
    """The request that started a check is cancelled while SELECT 1 waits: the check is not cancelled with it and stays
    in _check_tasks, and the next request joins it and takes its answer, with no second check."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["SELECT"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    first = asyncio.create_task(audit_writer.audit_ready())
    await asyncio.wait_for(state["reached"]["SELECT"].wait(), timeout=2.0)
    task = audit_writer._check["task"]
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert not task.done()  # the check goes on
    assert audit_writer._check["task"] is task and audit_writer._check_tasks == {task}

    state["hold"]["SELECT"].set()
    assert await audit_writer.audit_ready() == (True, None)  # awaited here, so it joins before the check ends
    assert state["statements"] == ["SELECT"]
    await _checks_ended()


@pytest.mark.asyncio
async def test_a_ready_answer_is_refused_to_a_caller_answered_after_a_failure_since_it_started(monkeypatch, capsys):
    """By design the answer a check keeps is the first caller's, and a caller of the same check answered after a write
    failed since the check started is refused, though the kept answer is ready (the callers that waited on it wake one
    by one, and a write can fail between them)."""
    import asyncio

    import app.database

    state = _scripted_state(hold=["SELECT"], fail=["ai.tool.call"])
    monkeypatch.setattr(app.database, "get_db_service", _scripted_db(state))
    first = asyncio.create_task(audit_writer.audit_ready())
    await asyncio.wait_for(state["reached"]["SELECT"].wait(), timeout=2.0)
    check = audit_writer._check
    state["hold"]["SELECT"].set()
    assert await asyncio.wait_for(first, timeout=2.0) == (True, None)
    assert await audit_writer.write_audit(action="ai.tool.call") is False

    assert audit_writer._check_answer(check) == (False, audit_writer._FAILED_DURING_CHECK)  # a caller answered now
    assert check["answer"] == (True, None)  # the kept answer itself stays
    await _checks_ended()
    capsys.readouterr()  # stdout mirror lines are not under test here
