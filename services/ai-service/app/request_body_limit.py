"""The request body cap (second review M30): uvicorn imposes none.

A body that says its length above the cap is refused before anything reads it. A body that comes without a length
(Transfer-Encoding: chunked) is counted as the app reads it, and the read that passes the cap raises a 413, which
FastAPI answers as it answers any HTTPException; the app reads no more of it.
"""

from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

TOO_LARGE = "request body too large"


class RequestBodyLimit:
    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        length = dict(scope.get("headers") or []).get(b"content-length")
        if length is not None and length.isdigit() and int(length) > self.max_bytes:
            await JSONResponse(status_code=413, content={"detail": TOO_LARGE})(scope, receive, send)
            return

        received = 0
        started = False

        async def counted_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(status_code=413, detail=TOO_LARGE)
            return message

        async def noted_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted_receive, noted_send)
        except HTTPException as exc:
            # a read past the cap outside a route (no FastAPI handler took it), before any answer went out
            if exc.status_code != 413 or started:
                raise
            await JSONResponse(status_code=413, content={"detail": TOO_LARGE})(scope, receive, send)
