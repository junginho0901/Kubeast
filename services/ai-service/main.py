"""
AI Service - OpenAI 통합 및 AI 기능 전담
Port: 8001
"""
import asyncio
import signal
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi import Depends
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.routing import Route
from app.api import router
from app.api_public import admin_router, public_router
from app.api_alert_engine import router as alert_engine_router
from app.api_alert_inbox import router as alert_inbox_router
from app.api_screen_assist import router as screen_assist_router
from app.api_dashboard_draft import router as dashboard_draft_router
from app.api_guided_steps import router as guided_steps_router
from app.api_screen_analysis import router as screen_analysis_router
from app.api_investigations import router as investigations_router
from app.api_model_uses import router as model_uses_router
from app.api_model_fallbacks import router as model_fallbacks_router
from app.services import approval_runs
from app.services.investigation import settings as investigation_settings
from app.services.investigation.webhook import router as alerts_router
from app.config import settings
from app.security import require_auth
from app import metrics as console_metrics
from app import mcp_flags
from app import shared_secrets
from app.request_body_limit import RequestBodyLimit
from app.shutdown_cut import ShutdownCut
from app.services.ai import attachments as attachments_mod
from app.services.ai import streaming
from app.services.ai import tool_replay
import uvicorn

# Recorded tool answers for AI evaluation (AI_TOOL_REPLAY_MODE, off by default): read once here, and a setting that
# cannot be used stops the start — record and replay need AI_TOOL_REPLAY_TEST_INSTALL=true.
tool_replay.start()

# A shared secret set shorter than 32 bytes stops the start (app/shared_secrets.py): one line of the log, as in the Go
# services, where an exception left to uvicorn is a traceback with the reason in its last line.
try:
    shared_secrets.check()
except shared_secrets.SharedSecretTooShort as short:
    raise SystemExit(f"SharedSecretTooShort: {short}") from None

# The MCP server (MCP_ENABLED): external AI agents reach the clusters through
# Kubeast as the signed-in user. Its session manager runs for the app's lifetime.
# app.mcp_server (and the mcp SDK behind it) is imported only when it is on.
_mcp = None
if mcp_flags.mcp_enabled():
    from app import mcp_server

    _mcp = mcp_server.KubeastMCPServer()


# How long the lifespan's end waits for the investigation worker and, at the same time, for the approved AI writes the
# shutdown cut (approval_runs), after uvicorn's --timeout-graceful-shutdown (Dockerfile), inside the 30 s the chart's
# grace period leaves after its preStop wait.
WORKER_STOP_SECONDS = 4


def stop_on_shutdown_signal(stop: asyncio.Event):
    """Sets stop the moment SIGTERM or SIGINT comes and hands the signal on to the handler already there, uvicorn's
    Server.handle_exit (uvicorn installs it before it imports the app). uvicorn ends the lifespan only after it has waited
    for the answers in flight (--timeout-graceful-shutdown, Dockerfile), and the worker would take new investigations
    all that time. Returns what puts the handlers back. Signals go to the main thread only: off it (a test client) and
    for a signal with no Python handler it changes nothing."""
    if threading.current_thread() is not threading.main_thread():
        return lambda: None
    loop = asyncio.get_running_loop()
    previous = {}

    def handle(sig, frame):
        loop.call_soon_threadsafe(stop.set)
        previous[sig](sig, frame)

    for sig in (signal.SIGTERM, signal.SIGINT):
        handler = signal.getsignal(sig)
        if callable(handler):
            previous[sig] = handler
            signal.signal(sig, handle)

    def restore():
        for sig, handler in previous.items():
            if signal.getsignal(sig) is handle:
                signal.signal(sig, handler)

    return restore


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Alert investigation (features.alertInvestigation): one worker, only while on. From the stop signal on it takes no
    # new run; one still running when the lifespan ends is cut and put back in the queue.
    stop, worker_task = asyncio.Event(), None
    restore_signals = stop_on_shutdown_signal(stop)
    streaming.stopping = stop  # a cut turn's save then waits for no save of the page's
    if investigation_settings.load().enabled:
        from app.services.investigation.runner import worker

        worker_task = asyncio.create_task(worker(stop))
    try:
        if _mcp is None:
            yield
        else:
            async with _mcp.session_manager.run():
                yield
    finally:
        # A cut approved run ends itself in a task of its own; the event loop would cancel it once the lifespan returns.
        runs_settled = asyncio.ensure_future(approval_runs.settle(WORKER_STOP_SECONDS))
        # The turns uvicorn has just cancelled, and the saves they hand to the loop, in the same WORKER_STOP_SECONDS.
        restore_signals()
        stop.set()
        saves_settled = asyncio.ensure_future(streaming.settle_saves(WORKER_STOP_SECONDS))
        if worker_task is not None:
            worker_task.cancel()
            # The worker puts a run it held back in the queue (runner.requeue_on_stop) before the process goes.
            try:
                await asyncio.wait_for(worker_task, timeout=WORKER_STOP_SECONDS)
            except (asyncio.CancelledError, Exception):
                pass
        await runs_settled
        await saves_settled
        streaming.stopping = None


app = FastAPI(
    title="AI Service",
    version="1.0.0",
    description="OpenAI 통합 및 AI 분석 서비스",
    lifespan=lifespan,
    openapi_url=None,
    docs_url=None,
    redoc_url=None,
)


@app.exception_handler(RequestValidationError)
async def _invalid_request(_request: Request, exc: RequestValidationError):
    # FastAPI's own 422, without the "input" that repeats what was sent
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(
        [{k: v for k, v in e.items() if k != "input"} for e in exc.errors()])})


# CORS 설정
allowed_origins = settings.allowed_origins_list
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    # NOTE: allow_origins=["*"] 와 allow_credentials=True 조합은 브라우저에서 동작하지 않습니다.
    # env(ALLOWED_ORIGINS)에 "*"를 넣을 경우 credentials는 자동으로 끕니다.
    allow_credentials="*" not in allowed_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Request body cap (second review M30): uvicorn imposes none. A chat message or
# a model config is a few KB; anything near the limit is not ours.
MAX_REQUEST_BODY_BYTES = int(getattr(settings, "MAX_REQUEST_BODY_BYTES", 0) or 0) or (1 << 20)
# a body with no length (chunked) is counted as it is read (app/request_body_limit.py). With ai.attachments on, the two
# chat routes take ai.attachments.maxRequestMB (app/services/ai/attachments.py); every other route keeps the cap above.
_attachments = attachments_mod.limits()
app.add_middleware(
    RequestBodyLimit, max_bytes=MAX_REQUEST_BODY_BYTES,
    **({"wider": (attachments_mod.CHAT_PATH, _attachments.max_request_bytes)} if _attachments.enabled else {}),
)


# API 라우터 등록 (인증 필요)
app.include_router(router, prefix="/api/v1/ai", dependencies=[Depends(require_auth)])

# 관리자 전용(모델 연결 테스트) / 공개(health)
app.include_router(admin_router, prefix="/api/v1/ai")
app.include_router(model_uses_router, prefix="/api/v1/ai/model-configs")
app.include_router(model_fallbacks_router, prefix="/api/v1/ai/model-configs")
app.include_router(public_router, prefix="/api/v1/ai")
# The dashboards editor's AI help: one model call per press, 404 while the dashboards module is off.
app.include_router(screen_assist_router, prefix="/api/v1/ai")
# The new-dashboard screen's AI draft: one SSE turn of the chat with one write (dashboards_create), 404 while the module is off.
app.include_router(dashboard_draft_router, prefix="/api/v1/ai")
# The same screen's range comparison, by code with no model call, 404 while the dashboards module is off.
app.include_router(screen_analysis_router, prefix="/api/v1/ai")
# The guided checks' steps: one press = at most one model call, 404 while the dashboards module is off.
app.include_router(guided_steps_router, prefix="/api/v1/ai")

# Alert investigation: Alertmanager's webhook (its own Bearer token, not a user),
# the alert inbox for whoever reads the cluster, and the reports for admin.investigations.read.
app.include_router(alerts_router, prefix="/api/v1/alerts")
app.include_router(alert_inbox_router, prefix="/api/v1/alerts")
# the alert engine of alerting.mode c (the internal token; the gateway routes nothing under /internal here)
app.include_router(alert_engine_router, prefix="/internal/alerts")
app.include_router(investigations_router, prefix="/api/v1/ai/investigations")

if _mcp is not None:
    from app import mcp_server

    # One exact path, so a client never meets a trailing-slash redirect.
    app.router.routes.append(Route(mcp_flags.MCP_PATH, mcp_server.build_mcp_app(_mcp)))

    # OAuth sign-in for MCP clients (MCP_OAUTH_ENABLED): the resource's metadata, at the address its 401 names and at
    # the root. Without it no such route exists.
    _oauth_issuer = mcp_flags.mcp_oauth_issuer()
    if _oauth_issuer:

        async def _protected_resource(request):
            return JSONResponse(
                mcp_flags.protected_resource_metadata(_oauth_issuer),
                headers={"Cache-Control": "no-store"},
            )

        for _path in (
            mcp_flags.PROTECTED_RESOURCE_WELL_KNOWN + mcp_flags.MCP_PATH,
            mcp_flags.PROTECTED_RESOURCE_WELL_KNOWN,
        ):
            app.router.routes.append(Route(_path, _protected_resource, methods=["GET"]))

# Console metrics (app/metrics.py): the shared kubeast_http_* instruments at
# /metrics on this port. METRICS_ENABLED=false leaves it unmounted.
_metrics_enabled = getattr(settings, "METRICS_ENABLED", None)
console_metrics.install(app, True if _metrics_enabled is None else bool(_metrics_enabled))

# Last, so it is outside every other: a request the shutdown cut before its answer is a 503 (app/shutdown_cut.py).
app.add_middleware(ShutdownCut)


@app.get("/")
async def root():
    """헬스 체크"""
    return {
        "service": "ai-service",
        "version": "1.0.0",
        "status": "healthy"
    }


@app.get("/health")
async def health_check():
    """상세 헬스 체크"""
    return {"status": "healthy"}


if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8001,
        reload=settings.DEBUG
    )
