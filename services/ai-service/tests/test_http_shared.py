"""The shared pools (app/services/http_shared.py): reads wait in front of a pool, not inside it, whose queue can keep
connections for good when many waiting reads are cancelled at once."""
import asyncio

import httpx
import pytest

from app.services import http_shared


async def _server(slow):
    async def serve(reader, writer):
        try:
            while True:
                await reader.readuntil(b"\r\n\r\n")
                if slow[0]:
                    await reader.read(1)
                    return
                writer.write(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    server = await asyncio.start_server(serve, "127.0.0.1", 0, backlog=512)
    return server, f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"


async def test_the_pool_reads_on_after_far_more_reads_than_it_holds_were_cancelled():
    slow = [True]
    server, url = await _server(slow)
    client = http_shared.ScopedClient(url, timeout=30.0)

    async def one():
        try:
            await asyncio.wait_for(client.get("/"), 0.4)
        except TimeoutError:
            pass

    try:
        for _ in range(4):
            await asyncio.gather(*[one() for _ in range(150)])
        slow[0] = False
        response = await client.get("/", timeout=3)
        assert response.status_code == 200
    finally:
        await client.pool.aclose()
        server.close()


async def test_a_read_past_the_gate_waits_its_pool_timeout_and_is_let_in_when_one_ends(monkeypatch):
    monkeypatch.setattr(http_shared, "AT_ONCE_PER_POOL", 2)
    go, inside = asyncio.Event(), []

    async def handle(request):
        inside.append(request.url.path)
        await go.wait()
        return httpx.Response(200)

    pool = httpx.AsyncClient(base_url="http://up", transport=httpx.MockTransport(handle))
    monkeypatch.setitem(http_shared._pools, ("http://up", 30.0), pool)
    client = http_shared.ScopedClient("http://up", timeout=30.0)
    held = [asyncio.create_task(client.get(f"/{i}")) for i in range(2)]
    await asyncio.sleep(0.05)
    with pytest.raises(httpx.PoolTimeout):
        # bounded here too: with no limit at the gate the test would hang, not fail
        await asyncio.wait_for(client.get("/late", timeout=0.05), 5)

    async def streamed():
        async with client.stream("GET", "/stream") as response:
            return response.status_code

    waiting = asyncio.create_task(streamed())
    await asyncio.sleep(0.05)
    assert inside == ["/0", "/1"]
    go.set()
    assert await waiting == 200 and [r.status_code for r in await asyncio.gather(*held)] == [200, 200]
    await pool.aclose()
