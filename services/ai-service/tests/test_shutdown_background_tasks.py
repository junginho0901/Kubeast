"""The lifespan's end waits a short time for the tasks a cut turn handed to the loop (streaming._spawn), and no longer."""
import asyncio
import logging
import time

import pytest

from app.services.ai import streaming


@pytest.mark.asyncio
async def test_a_pending_task_finishes_before_the_wait_returns():
    done = []

    async def save():
        await asyncio.sleep(0.05)
        done.append(True)

    streaming._spawn(save())
    pending = streaming.background_tasks_now()
    assert len(pending) == 1
    await streaming.settle_background(pending, 5)
    assert done == [True]


@pytest.mark.asyncio
async def test_a_task_that_never_ends_does_not_hold_the_wait_past_its_timeout(caplog):
    forever = asyncio.Event()

    async def stuck():
        await forever.wait()

    streaming._spawn(stuck())
    pending = streaming.background_tasks_now()
    started = time.monotonic()
    with caplog.at_level(logging.WARNING):
        await streaming.settle_background(pending, 0.2)
    assert time.monotonic() - started < 2
    assert "1 background task(s) still running" in caplog.text
    assert not pending[0].done()
    pending[0].cancel()
    await asyncio.gather(*pending, return_exceptions=True)


@pytest.mark.asyncio
async def test_no_pending_task_returns_at_once():
    assert streaming.background_tasks_now() == []
    started = time.monotonic()
    await streaming.settle_background([], 5)
    assert time.monotonic() - started < 1
