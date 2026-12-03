"""A request the shutdown cut before its answer (uvicorn cancels it --timeout-graceful-shutdown after SIGTERM) is a 503
with the reason and one log line, not uvicorn's 500 and traceback (app/shutdown_cut.py). An answer already started is
cut as before."""
import asyncio
import io
import logging

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from prometheus_client import REGISTRY

from app import metrics as console_metrics
from app.services.ai import debug_dump
from app.shutdown_cut import STOPPED, ShutdownCut


def _app(entered: asyncio.Event) -> FastAPI:
    """An app with the console's metrics middleware (a BaseHTTPMiddleware) and ShutdownCut outside it, as main.py has."""
    app = FastAPI()

    @app.post("/api/v1/ai/tool-approvals/{approval_id}/approve")
    async def approve(approval_id: str):
        entered.set()
        await asyncio.sleep(60)  # the run is still under way when the shutdown's 20 s are up
        return {"status": "executed"}

    @app.get("/stream")
    async def stream():
        async def body():
            yield b"data: one\n\n"
            entered.set()
            await asyncio.sleep(60)
        return StreamingResponse(body(), media_type="text/event-stream")

    console_metrics.install(app, True)
    app.add_middleware(ShutdownCut)
    return app


async def _cut(app: FastAPI, method: str, path: str, entered: asyncio.Event) -> tuple[list[dict], str, BaseException | None]:
    """Sends one request, cancels its task once the route is under way, as uvicorn does, and returns what was sent, what
    kubeast.ai wrote and what the task ended with."""
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
             "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
             "headers": [(b"host", b"ai-service")], "client": ("10.0.0.1", 40000), "server": ("ai-service", 8001)}
    asked = False

    async def receive():
        nonlocal asked
        if not asked:
            asked = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await asyncio.sleep(3600)  # the client stays

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    out = next(h for h in debug_dump.log.handlers if isinstance(h, logging.StreamHandler))
    buf = io.StringIO()
    before = out.setStream(buf)
    try:
        task = asyncio.ensure_future(app(scope, receive, send))
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel(msg="Task cancelled, timeout graceful shutdown exceeded")
        ended = None
        try:
            await task
        except BaseException as error:  # noqa: BLE001 — what uvicorn would get
            ended = error
    finally:
        out.setStream(before)
    return sent, buf.getvalue(), ended


def _requests(route: str, code: str) -> float:
    return REGISTRY.get_sample_value(
        "kubeast_http_requests_total", {"service": "ai", "method": "post", "route": route, "code": code}) or 0.0


async def test_a_request_the_shutdown_cuts_before_its_answer_is_a_503_with_the_reason_and_one_line():
    entered = asyncio.Event()
    route = "/api/v1/ai/tool-approvals/{approval_id}/approve"
    counted = _requests(route, "503"), _requests(route, "500")
    sent, logged, ended = await _cut(_app(entered), "POST", "/api/v1/ai/tool-approvals/a1/approve", entered)
    assert ended is None, "the cancel goes no further than ShutdownCut, so uvicorn has nothing to answer 500"
    assert sent[0]["type"] == "http.response.start" and sent[0]["status"] == 503
    assert b'"detail":"' + STOPPED.encode() + b'"' in b"".join(m.get("body", b"") for m in sent[1:])
    lines = [line for line in logged.splitlines() if line.strip()]
    assert [line.split(" kubeast.ai ", 1)[1] for line in lines] == [
        "a request was cut by the shutdown before its answer: POST /api/v1/ai/tool-approvals/a1/approve (503)"]
    assert " WARNING " in lines[0] and "Traceback" not in logged
    # the request metrics count what the caller got
    assert (_requests(route, "503") - counted[0], _requests(route, "500") - counted[1]) == (1, 0)


async def test_an_answer_already_started_is_cut_as_before():
    entered = asyncio.Event()
    sent, logged, ended = await _cut(_app(entered), "GET", "/stream", entered)
    assert isinstance(ended, asyncio.CancelledError), "uvicorn closes the connection of an answer under way"
    assert sent[0]["status"] == 200 and all(m.get("status") != 503 for m in sent)
    assert "cut by the shutdown" not in logged


def test_main_puts_it_outside_every_other_middleware():
    from main import app

    assert app.user_middleware[0].cls is ShutdownCut
