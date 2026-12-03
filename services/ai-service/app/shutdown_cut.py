"""A request the shutdown cut before its answer: a 503 with the reason and one log line, not a 500 and a traceback.

uvicorn cancels the requests still running --timeout-graceful-shutdown (20 s, Dockerfile) after SIGTERM. The cancel
goes up through the app as asyncio.CancelledError, which no handler takes, and uvicorn answers it 500 "Internal Server
Error" and logs "Exception in ASGI application" with its traceback: an approval pressed while its run was under way
(approval_runs closes the run itself) showed that 500 on its card. This middleware is outside every other (main.py adds
it last, past the metrics' BaseHTTPMiddleware, whose task group cancels each await of the request again), so the
request's own scope has ended when the cancel reaches it. An answer whose start went out is left as it was: its
connection closes as before.
"""
from __future__ import annotations

import asyncio

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.services.ai.debug_dump import log

STOPPED = "ai-service stopped before it answered this request; reload the page to see what it did"


class ShutdownCut:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def noted_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, noted_send)
        except asyncio.CancelledError:
            if started:
                raise
            # the method and the path only: no query, header or body
            log.warning("a request was cut by the shutdown before its answer: %s %s (503)", scope.get("method"), scope.get("path"))
            await JSONResponse(status_code=503, content={"detail": STOPPED})(scope, receive, send)
