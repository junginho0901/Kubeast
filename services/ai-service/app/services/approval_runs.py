"""Approved write-tool runs of this process, so that a shutdown cutting one ends it at once.

uvicorn cancels a request still running --timeout-graceful-shutdown (20 s, Dockerfile) after SIGTERM. A run cut there
before its end began is ended right away (DatabaseService.close_cut_tool_approval: failed, masked, an ai.tool.interrupt
row with end_reason shutdown) instead of at the first look past APPROVED_RUN_LIMIT_SECONDS; a run whose end began keeps
that end, and one cut while its approval was moving to `approved` is closed once that move has finished, if it made
it (approving). These go in a task of their own behind asyncio.shield, since the request's cancel scope cancels each of its
awaits again. A step of the run that must not fail it goes in one too (finish: the drop of the answers its conversation
keeps). The lifespan's end waits for them (settle, main.py): once it returns the event loop cancels what is left, and a run
not closed by then is ended by that later look, as one a killed process left.
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Awaitable, Optional

from app.services.ai.debug_dump import log


class Run:
    """One approved run, from its approval leaving `pending` on this request until its end or close is written."""

    __slots__ = ("approval_id", "task")

    def __init__(self, approval_id: str):
        self.approval_id = approval_id
        self.task: Optional[asyncio.Task] = None  # its end or its close, once one has begun

    async def ending(self, end: Awaitable[Any]) -> Any:
        """The run's end (the approval leaves `approved` with its outcome row), finished even when the request is
        cancelled meanwhile; from here a cancel closes nothing."""
        self.task = _hold(self, end, "end")
        return _value(await asyncio.shield(self.task))


# Per process, as the runs are: another server's runs are its own.
_open: set[Run] = set()
_steps: set[asyncio.Task] = set()  # finish's, until they end


async def _outcome(step: Awaitable[Any]) -> tuple[Any, Optional[Exception]]:
    """step's value, or the error it ended in, as a value: asyncio.shield gives the error of a task whose waiter was
    cancelled to the event loop, whose asyncio logger writes its text (a database error's has the statement and its
    parameters) and traceback."""
    try:
        return await step, None
    except Exception as error:
        return None, error


def _value(outcome: tuple[Any, Optional[Exception]]) -> Any:
    value, error = outcome
    if error is not None:
        raise error
    return value


def _hold(run: Run, step: Awaitable[Any], what: str) -> asyncio.Task:
    task = asyncio.ensure_future(_outcome(step))

    def done(finished: asyncio.Task) -> None:
        if run.task is finished:
            _open.discard(run)
        if finished.cancelled():
            return
        error = finished.exception() or finished.result()[1]
        if error is not None:
            log.warning("approval %s: the run's %s was not written: %s", run.approval_id, what, error.__class__.__name__)

    task.add_done_callback(done)
    return task


async def finish(step: Awaitable[Any], failed: str) -> None:
    """A step of a run that must not fail it, finished even when the request is cancelled meanwhile, in a task of its
    own that settle waits for. Its error is one warning line, failed and the error's name, the request there or not."""
    task = asyncio.ensure_future(_outcome(step))
    _steps.add(task)

    def done(ended: asyncio.Task) -> None:
        _steps.discard(ended)
        if ended.cancelled():
            return
        error = ended.exception() or ended.result()[1]
        if error is not None:
            log.warning("%s: %s", failed, error.__class__.__name__)

    task.add_done_callback(done)
    await asyncio.shield(task)


async def approving(db: Any, approval_id: str, move: Awaitable[Any]) -> Any:
    """The request's move of approval_id from `pending` to `approved` (move: the transition, which gives the row it
    moved, or None when another press or end came first). A cancel while it is under way lets the move finish in a
    task of its own: a row it moved is this request's run, cut before it began, and is closed as running closes one;
    a row it did not move is left as it is."""
    moving = asyncio.ensure_future(_outcome(move))
    try:
        return _value(await asyncio.shield(moving))
    except asyncio.CancelledError:
        run = Run(approval_id)
        _open.add(run)
        run.task = _hold(run, _close_if_moved(db, approval_id, moving), "close")
        await asyncio.shield(run.task)  # its error is logged when it ends
        raise


async def _close_if_moved(db: Any, approval_id: str, moving: "asyncio.Future[Any]") -> bool:
    if _value(await moving) is None:
        return False
    return await db.close_cut_tool_approval(approval_id)


@asynccontextmanager
async def running(db: Any, approval_id: str) -> AsyncIterator[Run]:
    """The block is the run of approval_id, which this request has just moved to `approved`. A cancel before the
    run's end began closes the run, then goes on."""
    run = Run(approval_id)
    _open.add(run)
    try:
        yield run
    except asyncio.CancelledError:
        if run.task is None:
            run.task = _hold(run, db.close_cut_tool_approval(approval_id), "close")
            await asyncio.shield(run.task)  # its error is logged when it ends
        raise
    finally:
        if run.task is None:
            _open.discard(run)


async def settle(timeout: float) -> int:
    """Waits up to timeout seconds for this process's runs to end or close, and for their steps (finish): the lifespan's
    end, after uvicorn has cancelled the requests still running. Returns how many runs are left."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while (_open or _steps) and loop.time() < deadline:
        await asyncio.sleep(0.05)
    if _open:
        log.warning("%d approved run(s) not ended at shutdown: the first look past the run limit ends them", len(_open))
    return len(_open)
