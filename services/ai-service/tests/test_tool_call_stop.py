"""Stopping a chat cancels the tool call in flight: the request to tool-server ends with it (5-2)."""
import asyncio

import httpx
import pytest

from app.services.tool_server_client import ToolServerClient


@pytest.mark.asyncio
async def test_cancelling_the_turn_ends_the_request_to_tool_server():
    started = asyncio.Event()
    ended = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            ended.set()
            raise
        return httpx.Response(200, json={"content": "late"})

    c = ToolServerClient(authorization="Bearer t")
    c.client = httpx.AsyncClient(base_url="http://tool-server", transport=httpx.MockTransport(handler))

    task = asyncio.create_task(c.call_tool("prometheus_query", {"promql": "up"}))
    await asyncio.wait_for(started.wait(), 5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.wait_for(ended.wait(), 5)
