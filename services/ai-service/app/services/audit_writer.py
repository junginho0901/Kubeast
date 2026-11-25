"""AI service audit log writer.

Writes to the same `auth_audit_logs` Postgres table that auth/k8s services
use (see services/pkg/audit). The stdout mirror is best-effort; the database
row is what `write_audit` reports back (True when stored). Chat itself keeps
going when a write fails, but a write tool is not run unless the row can be
stored: `require_audit_ready()` before the action, fail-closed by default
(AUDIT_FAIL_CLOSED).

Records metadata: actor, action, target, result, and for a write tool what it
was asked to do with credentials masked (audit_target.write_tool_input). Chat
message content and LLM responses are stored in the `messages` table, NOT
audit, to avoid duplicating sensitive content.

Action keys:
- ai.chat.send      — chat session received a user message (start of stream)
- ai.chat.complete  — chat turn finished (token usage, tool calls, duration in `after`)
- ai.tool.call      — LLM invoked a tool: a read, or a write parked or refused
- ai.tool.execute   — an approved write tool ran

Schema columns come from services/pkg/dbmigrate/migrations (auth_audit_logs).
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
import weakref
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

from sqlalchemy import text

from app.services.audit_text import cut_text, refused_for_its_text, storable_json, storable_text

logger = logging.getLogger(__name__)


def stdout_enabled() -> bool:
    """AUDIT_STDOUT (default true): mirror every audit record to stdout as JSON."""
    return os.getenv("AUDIT_STDOUT", "true").strip().lower() not in ("false", "0", "off")


def fail_closed_enabled() -> bool:
    """AUDIT_FAIL_CLOSED (default true): a write tool is refused (503) while the
    audit table cannot take a row, instead of running unrecorded."""
    return os.getenv("AUDIT_FAIL_CLOSED", "true").strip().lower() not in ("false", "0", "off")


class AuditUnavailable(Exception):
    """The audit database cannot take a row right now (fail-closed refusal)."""


# One probe per READY_TTL seconds; a failed write drops the cache and a landed one sets it ready (see _landed).
READY_TTL_SEC = 2.0
# A check's deadline, the connection included: a connect the database never answers would wait for the driver's own.
# The callers are answered at it; a cut check's cleanup (the driver's cancel, the rollback, the connection's return)
# goes on in the background.
READY_WAIT_SEC = 2.0
# A cut check still cleaning up this long past its deadline is let go: cancelled once more and kept in _check_tasks,
# and a new check may start. It counts from the deadline, not from the cut: a check no caller waited for is cut by the
# next request, which may come later, and then has less time to clean up. At most READY_LET_GO_MAX are let go at once,
# so there are at most three check tasks (each holds at most one connection while it runs; a connection whose close
# was cut can stay open until the driver drops it); past that a request is refused at once.
READY_LET_GO_SEC = 30.0
READY_LET_GO_MAX = 2
_ready_cache: dict[str, Any] = {"at": 0.0, "ok": True, "error": None}
write_failures = 0
# A write or a probe failed, and no write or probe started after it has landed: readiness then probes a write
# (inserted and rolled back), since the database can answer SELECT 1 while the audit table takes no row (a full disk,
# a lock, a trigger).
_write_broken = False
# Failed writes and failed probes: a write or a check clears _write_broken only if this did not move while it ran.
# One event loop runs them and no await falls between that compare and the set, so the two are one step (no lock).
_fail_seen = 0
# Rows the database refused for their text (refused_for_its_text), and that count as the last probe or write that landed
# began. Such a row is not in _fail_seen: while the first is ahead a check probes a write, and a caller takes the answer
# of a check that began after the last of them.
_rows_refused = 0
_rows_seen = 0
# By the caller's connection, _marks() as the write of the first row in its transaction began: what commit_row compares.
_row_seen: weakref.WeakKeyDictionary[Any, tuple[int, int]] = weakref.WeakKeyDictionary()
_PROBE_SQL = text("INSERT INTO auth_audit_logs (service, action) VALUES ('ai', 'audit.probe')")
_FAILED_DURING_CHECK = "an audit write or probe failed during the readiness check"
_CLEANUP_UNDER_WAY = "the previous readiness check is still cleaning up"
# One check at a time (Go audit.Guarded startCheckLocked): the check under way until its task ends or it is let go,
# a cut one's cleanup too, so a database that does not answer keeps READY_LET_GO_MAX + 1 check tasks at most, not one
# per request.
_check: Optional[dict[str, Any]] = None
# The check tasks still running, those let go too, held here so a cut one is not collected part way; each leaves when
# it ends.
_check_tasks: set[asyncio.Task] = set()


async def _ready_check(db: Any, probe: bool, step: dict[str, bool]) -> None:
    async with db.engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
        if probe:
            # SELECT 1 began the connection's transaction (SQLAlchemy autobegin): the insert joins it
            step["probing"] = True  # until the row lands, a failure (the deadline too) is the probe's
            try:
                await conn.execute(_PROBE_SQL)
                step["probing"] = False
            finally:
                await conn.rollback()


def _check_ended(task: asyncio.Task) -> None:
    global _check
    _check_tasks.discard(task)
    if _check is not None and _check["task"] is task:
        _check = None
    if not task.cancelled():
        exc = task.exception()  # retrieved: what a cut check ends in was answered at its deadline
        if exc is not None and task.cancelling():  # cut, and its cleanup failed: the kind only, not the message
            logger.warning("audit readiness check cut at its deadline ended in %s", type(exc).__name__)


def _start_check(db: Any, probe: bool, seen: int) -> dict[str, Any]:
    global _check
    step = {"probing": False}
    rows = _rows_refused
    task = asyncio.create_task(_ready_check(db, probe or rows > _rows_seen, step))
    _check = {"task": task, "deadline": time.monotonic() + READY_WAIT_SEC, "seen": seen, "rows": rows, "step": step,
              "answer": None}
    _check_tasks.add(task)
    task.add_done_callback(_check_ended)
    return _check


def _check_answer(check: dict[str, Any]) -> tuple[bool, Optional[str]]:
    """The check's answer, kept by the first caller to see its task end or its deadline pass, who also counts it and
    keeps it in the cache: past the deadline the task is cancelled and refused, and what it ends in later changes
    nothing. One that ended ready is refused to a caller after a write or probe failed since it started, and is not
    kept in the cache past a row refused since it started."""
    global _write_broken, _fail_seen, _rows_seen
    if check["answer"] is None:
        task = check["task"]
        if task.done() and not task.cancelled():
            exc = task.exception()
        else:
            task.cancel()  # its cleanup goes on in the background
            exc = TimeoutError()
        if exc is not None:  # unreachable, timeout, pool exhausted, the table refusing rows, ...
            check["answer"] = (False, str(exc) or exc.__class__.__name__)
            if check["step"]["probing"]:  # the probe's row did not land: kept as a failed write is
                _fail_seen += 1
                _write_broken = True
        elif _fail_seen != check["seen"]:
            check["answer"] = (False, _FAILED_DURING_CHECK)
        else:
            _write_broken = False
            _rows_seen = max(_rows_seen, check["rows"])
            check["answer"] = (True, None)
        _ready_cache.update(at=time.monotonic(), ok=check["answer"][0], error=check["answer"][1])
        if check["answer"][0] and _rows_refused > check["rows"]:
            _ready_cache["at"] = 0.0
    if check["answer"][0] and _fail_seen != check["seen"]:
        return False, _FAILED_DURING_CHECK
    return check["answer"]


def _let_go(check: dict[str, Any], past: float) -> None:
    global _check
    _check = None
    check["task"].cancel()  # once more: its cleanup did not end on the first
    logger.warning("audit readiness check let go, still cleaning up %.1f s past its deadline (let_go=%d)",
                   past, len(_check_tasks))


async def _wait_for_check(db: Any) -> tuple[bool, Optional[str]]:
    refused = _rows_refused  # a check that began before the last of these rows is followed by one more
    while True:
        check = _check
        if check is not None and check["answer"] is not None and not check["task"].done():  # cut, still cleaning up
            let_go = len(_check_tasks) - 1  # the tasks let go before it
            past = time.monotonic() - check["deadline"]  # from the deadline, not from the cut
            if past < READY_LET_GO_SEC or let_go >= READY_LET_GO_MAX:
                return False, _CLEANUP_UNDER_WAY
            _let_go(check, past)
            check = None
        if check is None or (check["task"].done() and check["rows"] < refused):
            check = _start_check(db, _write_broken, _fail_seen)
        left = check["deadline"] - time.monotonic()
        if left > 0 and not check["task"].done():
            await asyncio.wait({check["task"]}, timeout=left)  # not wait_for: that waits for a cut check's cleanup
        answer = _check_answer(check)
        if not answer[0] or check["rows"] >= refused:
            return answer


async def audit_ready() -> tuple[bool, Optional[str]]:
    """Whether a row written now would land in auth_audit_logs: SELECT 1 through
    the engine — after a failed write or probe, an insert rolled back — within
    READY_WAIT_SEC from the connect on, cached READY_TTL_SEC. One check runs at
    a time: a caller that finds one under way waits for it until its deadline,
    and the callers are refused at the deadline while a cut check's cleanup
    goes on in the background (refused at once as still cleaning up until it
    ends or, READY_LET_GO_SEC past the deadline, is let go for a new check;
    at most READY_LET_GO_MAX are let go at once). A write or a
    probe that fails while a check runs keeps the answer refused whatever the
    check saw, and a failed probe stands as a failed write does, also over a
    write that landed while it ran: the next check probes again. A row refused
    for its text (refused_for_its_text) refuses no one: a caller that comes after
    it waits for a check that probes a write after it. Always True
    with fail-closed off or on the sqlite dev database (no audit table there)."""
    global _write_broken
    if not fail_closed_enabled():
        return True, None
    now = time.monotonic()
    if now - _ready_cache["at"] < READY_TTL_SEC:
        return _ready_cache["ok"], _ready_cache["error"]
    ok, error = True, None
    try:
        from app.database import get_db_service

        db = await get_db_service()
        if "postgresql" in str(db.database_url):
            # reads the failures after that await: the first database use writes audit rows of its own (interrupted
            # approvals); counted and cached in _check_answer
            return await _wait_for_check(db)
        _write_broken = False
    except Exception as exc:  # the first database use failing, ...
        ok, error = False, str(exc) or exc.__class__.__name__
    _ready_cache.update(at=time.monotonic(), ok=ok, error=error)
    return ok, error


async def require_audit_ready() -> None:
    """Raise AuditUnavailable when a sensitive action must not run now."""
    ok, error = await audit_ready()
    if not ok:
        raise AuditUnavailable(error or "database unreachable")


def _emit_stdout(record: dict[str, Any]) -> None:
    # Same line shape as services/pkg/audit StdoutTee: one JSON object per line,
    # top-level event "audit" for the cluster log pipeline to route on. Written
    # before the DB insert so a record survives a Postgres outage; a row in the
    # caller's transaction only once that commits (commit_row).
    if not stdout_enabled():
        return
    try:
        line = {
            "time": datetime.now(timezone.utc).isoformat(),
            "level": "INFO",
            "msg": "audit",
            "event": "audit",
            "audit": {k: v for k, v in record.items() if v is not None},
        }
        # Compact separators match the Go services' slog JSON output.
        print(storable_json(line, separators=(",", ":")), flush=True)
    except Exception as exc:  # never block the caller
        logger.warning("audit stdout emit failed (action=%s): %s", record.get("action"), exc)


SERVICE_AI = "ai"


def _record(
    *,
    action: str,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    namespace: Optional[str] = None,
    after: Optional[dict[str, Any]] = None,
    request_ip: Optional[str] = None,
    user_agent: Optional[str] = None,
    request_id: Optional[str] = None,
    path: Optional[str] = None,
    cluster: Optional[str] = None,
    result: str = "success",
    error: Optional[str] = None,
) -> dict[str, Any]:
    """A write_audit call's record, its text as the columns take it: what the stdout mirror prints and the row holds."""
    def column(value: Any, indexed: bool = False) -> Optional[str]:
        if not value:
            return None
        stored = storable_text(value)
        return (cut_text(stored) if indexed else stored) or None

    return {
        "service": SERVICE_AI,
        "action": column(action, indexed=True) or "",
        "result": column(result) or "",
        "error": column(error),
        "actor_user_id": column(actor_user_id, indexed=True),
        "actor_email": column(actor_email),
        "target_type": column(target_type),
        "target_id": column(target_id, indexed=True),
        "cluster": column(cluster),
        "namespace": column(namespace),
        "path": column(path),
        "request_ip": column(request_ip),
        "user_agent": column(user_agent),
        "request_id": column(request_id),
        "after": after or None,
    }


def _marks() -> tuple[int, int]:
    """What has failed so far, read as a write begins (_landed)."""
    return _fail_seen, _rows_refused


def _landed(seen: Optional[tuple[int, int]]) -> None:
    """A row landed whose write began when _marks() was seen. When no write or probe failed since, the audit table
    takes rows: writes count as working and a refusal readiness cached a moment ago ends now instead of READY_TTL_SEC
    later. One that failed while the row was on its way stands, and a row refused meanwhile for its text is still
    probed for. None: not known, so any failure stands."""
    global _write_broken, _rows_seen
    if seen is None or _fail_seen != seen[0]:
        return
    _write_broken = False
    _rows_seen = max(_rows_seen, seen[1])
    if _rows_refused == seen[1]:
        _ready_cache.update(at=time.monotonic(), ok=True, error=None)


def _write_failed(action: str, exc: BaseException) -> None:
    global write_failures, _write_broken, _fail_seen, _rows_refused
    write_failures += 1
    _ready_cache["at"] = 0.0  # re-probe (a write this time) on the next readiness check
    if refused_for_its_text(exc):
        _rows_refused += 1
        logger.error("audit row refused for its text (action=%s, failures=%d): %s", action, write_failures, exc)
        return
    _fail_seen += 1
    _write_broken = True
    logger.error("audit write failed (action=%s, failures=%d): %s", action, write_failures, exc)


async def commit_row(conn: Any, **fields: Any) -> None:
    """Commit the caller's transaction holding the row write_audit(**fields, conn=conn) added. Only then is that row
    mirrored to stdout and counted as landed, so an attempt the table refused, rolled back and tried again later prints
    nothing. A commit that fails counts as a failed write (readiness probes a write next) and raises. The commit says
    that the table took the row when it was inserted: a write or probe that failed between the two stands."""
    await commit_rows(conn, [fields])


async def commit_rows(conn: Any, rows: Sequence[dict[str, Any]]) -> None:
    """commit_row for a transaction holding several rows (write_audit's arguments, in the order they were added)."""
    seen = _row_seen.pop(conn, None)
    try:
        await conn.commit()
    except Exception as exc:
        _write_failed(rows[0].get("action", "") if rows else "", exc)
        raise
    for fields in rows:
        _emit_stdout(_record(**fields))
    _landed(seen)


_INSERT_SQL = text(
    """
    INSERT INTO auth_audit_logs
      (service, action,
       actor_user_id, actor_email,
       target_user_id, target_email, target_type, target_id,
       before, after,
       request_ip, user_agent, request_id, path,
       cluster, namespace,
       result, error)
    VALUES
      (:service, :action,
       :actor_user_id, :actor_email,
       NULL, NULL, :target_type, :target_id,
       '{}', :after,
       :request_ip, :user_agent, :request_id, :path,
       :cluster, :namespace,
       :result, :error)
    """
)


async def write_audit(
    *,
    action: str,
    actor_user_id: Optional[str] = None,
    actor_email: Optional[str] = None,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    namespace: Optional[str] = None,
    after: Optional[dict[str, Any]] = None,
    request_ip: Optional[str] = None,
    user_agent: Optional[str] = None,
    request_id: Optional[str] = None,
    path: Optional[str] = None,
    cluster: Optional[str] = None,
    result: str = "success",
    error: Optional[str] = None,
    conn: Any = None,
) -> bool:
    """Insert a single audit record. Returns True when the row was stored (or
    there is no Postgres to store it in); a failure is logged, counted and
    returned as False — the caller decides whether the action may go on.
    conn: the caller's connection in a transaction, which the row joins and
    which the caller commits with commit_row (the row is mirrored to stdout
    and counted as landed only then), or rolls back on False.

    Postgres-only — when DATABASE_URL points to sqlite (local dev) the table
    doesn't exist and we skip silently. `cluster` is the cluster the request
    acted on; callers that do not know it leave it unset (stored empty).
    """
    seen = _marks()
    try:
        record = _record(
            action=action, actor_user_id=actor_user_id, actor_email=actor_email, target_type=target_type, target_id=target_id,
            namespace=namespace, after=after, request_ip=request_ip, user_agent=user_agent, request_id=request_id, path=path,
            cluster=cluster, result=result, error=error,
        )
        if conn is None:
            _emit_stdout(record)
        from app.database import get_db_service

        db = await get_db_service()
        if "postgresql" not in str(db.database_url):
            return True

        params = {**record, "after": storable_json(after) if after else "{}"}
        if conn is not None:
            await conn.execute(_INSERT_SQL, params)  # lands, or not, with the caller's commit_row
            _row_seen.setdefault(conn, seen)
            return True
        async with db.engine.begin() as own:
            await own.execute(_INSERT_SQL, params)
        _landed(seen)
        return True
    except Exception as exc:
        _write_failed(action, exc)
        return False
