"""One httpx.AsyncClient per upstream, request-scoped headers on top.

Every chat request used to build its own AsyncClient for k8s-service and
tool-server (carrying that user's JWT) and never closed it. httpx keeps one
connection pool per client, so that both leaked sockets and defeated pooling.
Here the pool is shared per base URL and each request gets a thin scope that
only adds its own headers and query params to every call.
"""
import asyncio
import contextlib
import weakref
from typing import Any, AsyncIterator, Callable, Dict, Optional, Tuple

import httpx

_pools: Dict[Tuple[str, float], httpx.AsyncClient] = {}
# Fewer than a pool's 100 connections. A read past it waits here, not in httpx's own queue: cancelling many reads
# queued there at once can leave connections that never leave the pool (httpcore 1.0.9), and then no read gets one.
AT_ONCE_PER_POOL = 80
_gates: "weakref.WeakKeyDictionary[httpx.AsyncClient, asyncio.Semaphore]" = weakref.WeakKeyDictionary()


@contextlib.asynccontextmanager
async def _gate(pool: httpx.AsyncClient, timeout: Any) -> AsyncIterator[None]:
    """One of the pool's AT_ONCE_PER_POOL places, waited for as long as the request would wait for a connection."""
    gate = _gates.get(pool)
    if gate is None:
        gate = _gates[pool] = asyncio.Semaphore(AT_ONCE_PER_POOL)
    seconds = httpx.Timeout(timeout).pool
    try:
        async with asyncio.timeout(seconds):
            await gate.acquire()
    except TimeoutError:
        raise httpx.PoolTimeout(f"no free connection within {seconds:g} s") from None
    try:
        yield
    finally:
        gate.release()


def shared_client(base_url: str, timeout: float) -> httpx.AsyncClient:
    key = (base_url.rstrip("/"), timeout)
    client = _pools.get(key)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(base_url=key[0], timeout=timeout)
        _pools[key] = client
    return client


async def close_shared_clients() -> None:
    for client in list(_pools.values()):
        await client.aclose()
    _pools.clear()


class ScopedClient:
    """The subset of httpx.AsyncClient the service clients call, bound to one
    request's headers and params. `params`/`headers` stay readable as dicts."""

    def __init__(self, base_url: str, timeout: float, headers: Optional[Dict[str, str]] = None,
                 params: Optional[Dict[str, str]] = None,
                 on_response: Optional[Callable[[httpx.Response], None]] = None):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.headers: Dict[str, str] = dict(headers or {})
        self.params: Dict[str, str] = dict(params or {})
        self.on_response = on_response

    @property
    def pool(self) -> httpx.AsyncClient:
        return shared_client(self.base_url, self.timeout)

    def _merge(self, kwargs: Dict[str, Any]) -> Dict[str, Any]:
        headers = dict(self.headers)
        headers.update(kwargs.pop("headers", None) or {})
        params = dict(self.params)
        params.update(kwargs.pop("params", None) or {})
        if headers:
            kwargs["headers"] = headers
        if params:
            kwargs["params"] = params
        return kwargs

    async def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        pool = self.pool
        async with _gate(pool, kwargs.get("timeout", self.timeout)):
            response = await pool.request(method, url, **self._merge(kwargs))
        if self.on_response is not None:
            self.on_response(response)
        return response

    @contextlib.asynccontextmanager
    async def stream(self, method: str, url: str, **kwargs: Any) -> AsyncIterator[httpx.Response]:
        """A response read as it comes; it keeps its place in the pool until it is closed."""
        pool = self.pool
        async with _gate(pool, kwargs.get("timeout", self.timeout)):
            async with pool.stream(method, url, **self._merge(kwargs)) as response:
                yield response

    async def get(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self.request("GET", url, **kwargs)

    async def post(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self.request("POST", url, **kwargs)

    async def put(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self.request("PUT", url, **kwargs)

    async def patch(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self.request("PATCH", url, **kwargs)

    async def delete(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self.request("DELETE", url, **kwargs)
