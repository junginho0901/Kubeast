"""The lifespan's end waits a short time for the chat turns under way and the tasks a cut one handed to the loop
(streaming.settle_saves), and no longer."""
import asyncio
import logging
import time

import pytest

from app.services.ai import streaming


@pytest.mark.asyncio
async def test_a_turn_that_has_not_handed_over_its_save_yet_is_waited_for():
    done = []
    turn = object()
    streaming._turns.add(turn)

    async def save():
        await asyncio.sleep(0.05)
        done.append(True)

    async def cancelled_turn():
        await asyncio.sleep(0.1)
        streaming._spawn(save())
        streaming._turns.discard(turn)

    later = asyncio.ensure_future(cancelled_turn())
    await streaming.settle_saves(5)
    assert done == [True]
    await later


@pytest.mark.asyncio
async def test_a_task_that_never_ends_does_not_hold_the_wait_past_its_timeout(caplog):
    forever = asyncio.Event()

    async def stuck():
        await forever.wait()

    streaming._spawn(stuck())
    started = time.monotonic()
    with caplog.at_level(logging.WARNING):
        await streaming.settle_saves(0.2)
    assert time.monotonic() - started < 2
    assert "1 background task(s) still running" in caplog.text
    for task in list(streaming._background_tasks):
        task.cancel()
    await asyncio.gather(*streaming._background_tasks, return_exceptions=True)


@pytest.mark.asyncio
async def test_nothing_under_way_returns_at_once():
    started = time.monotonic()
    await streaming.settle_saves(5)
    assert time.monotonic() - started < 1
