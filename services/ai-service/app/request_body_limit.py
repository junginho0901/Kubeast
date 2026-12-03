"""The request body cap (second review M30): uvicorn imposes none.

A body that says its length above the cap is refused before anything reads it. A body that comes without a length
(Transfer-Encoding: chunked) is counted as the app reads it, and the read that passes the cap raises a 413, which
FastAPI answers as it answers any HTTPException; the app reads no more of it.
"""

from typing import Optional, Pattern, Tuple

from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

TOO_LARGE = "request body too large"


class RequestBodyLimit:
    def __init__(self, app: ASGIApp, max_bytes: int, wider: Optional[Tuple[Pattern, int]] = None) -> None:
        self.app = app
        self.max_bytes = max_bytes
        # (paths, cap): the paths that take a larger body — the two chat routes with ai.attachments on
        self.wider = wider

    def _cap(self, scope: Scope) -> int:
        if self.wider is not None and self.wider[0].match(scope.get("path") or ""):
            return max(self.max_bytes, self.wider[1])
        return self.max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        cap = self._cap(scope)
        length = dict(scope.get("headers") or []).get(b"content-length")
        if length is not None and length.isdigit() and int(length) > cap:
            await JSONResponse(status_code=413, content={"detail": TOO_LARGE})(scope, receive, send)
            return

        received = 0
        started = False

        async def counted_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > cap:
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
