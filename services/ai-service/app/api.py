"""
AI Service API 라우터
"""
import asyncio
import copy
import hashlib
import json
import logging
from typing import Optional

import httpx

from fastapi import APIRouter, Header, HTTPException, Depends, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from app.models.ai import AnswerFeedbackRequest, RejectToolRequest, SessionChatRequest
from app.services.prompt_fence import inside_arrows
from app.models.floating_ai import FloatingChatRequest
from pydantic import ValidationError
from app.security import require_auth, decode_access_token, bearer_or_cookie
from app.services.ai.debug_dump import logged_error, public_error, safe_error
from app.services.sse_keepalive import with_keepalive

logger = logging.getLogger(__name__)


def _validation_message(err: ValidationError) -> str:
    errors = err.errors()
    if not errors:
        return "invalid request"
    msg = str(errors[0].get("msg", "invalid request"))
    return msg[len("Value error, "):] if msg.startswith("Value error, ") else msg


def _stream_start_failed(stream: str, err: Exception) -> JSONResponse:
    """The error goes to the log; the caller reads a fixed message, as response.Public keeps internal text out in Go.
    error_key names the screen's words for it (aiChat.error.*), as the budget refusal's event does."""
    logger.error("%s stream could not start: %s", stream, logged_error(err))
    return JSONResponse(status_code=500, content={"detail": "the answer stream could not start", "error_key": "streamStartFailed"})


def _extract_audit_meta(request: Request, authorization: str) -> tuple[dict, dict]:
    """authorization 토큰 + 요청 헤더에서 audit actor/http 메타 추출.

    실패해도 빈 dict 반환 — audit 는 best-effort.
    """
    actor: dict = {}
    try:
        token = authorization.split(" ", 1)[1] if " " in authorization else authorization
        payload = decode_access_token(token)
        actor = {"user_id": payload.user_id, "email": payload.email}
    except Exception:
        pass

    headers = request.headers
    # The client address the gateway attributed the request to (X-Real-IP).
    # X-Forwarded-For is not read: a client can put anything there.
    ip = headers.get("x-real-ip", "").strip() or (request.client.host if request.client else "")
    http = {
        "ip": ip,
        "user_agent": headers.get("user-agent", ""),
        "request_id": headers.get("x-request-id", ""),
        "path": str(request.url.path),
    }
    return actor, http


async def _authorize_session_access(authorization: str, session_id: str) -> None:
    """Verify the caller's JWT and that they own ``session_id`` (IDOR guard).

    The chat endpoints read/append messages and load conversation context for the
    session id taken straight from the URL. Without this check any authenticated
    (or even malformed-token) caller could read or inject into another user's
    session by guessing its id — ``_extract_audit_meta`` swallows bad tokens, so
    the per-request audit actor cannot be trusted as the gate. Here a bad token is
    a hard 401, and a session that is missing or owned by someone else is a 404
    (same response for both, so existence isn't leaked).
    """
    from app.database import get_db_service

    try:
        token = authorization.split(" ", 1)[1] if " " in authorization else authorization
        payload = decode_access_token(token)
    except HTTPException:
        raise  # its own status: a session that could not be checked is a 503, not a 401
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid token")

    db = await get_db_service()
    session = await db.get_session(session_id)
    if session is None or session.user_id != payload.user_id:
        raise HTTPException(status_code=404, detail="Session not found")


router = APIRouter()


def _require_admin(payload):
    if not payload.has_permission("admin.ai_models.*"):
        raise HTTPException(status_code=403, detail="Permission denied")

# K8s Service URL
K8S_SERVICE_URL = "http://k8s-service:8002/api/v1"
SESSION_SERVICE_URL = "http://session-service:8003/api/v1"

# ── Singleton AIService — reuse client/connection pool across requests ──
_cached_ai_config_hash: str = ""
_cached_ai_service = None  # Optional[AIService]
# The economy-tier model (history summaries, the floating assistant), when one is enabled.
_cached_economy_hash: str = ""
_cached_economy_service = None  # Optional[AIService]
# use → (config hash, AIService) of the uses a config was chosen for (app/services/model_uses.py).
_cached_use_services: dict = {}


def _invalidate_caches():
    """Invalidate model config cache + singleton AIService after CRUD."""
    global _cached_ai_config_hash, _cached_ai_service, _cached_economy_hash, _cached_economy_service
    from app.services.model_config_service import invalidate_model_config_cache
    invalidate_model_config_cache()
    _cached_ai_config_hash = ""
    _cached_ai_service = None
    _cached_economy_hash = ""
    _cached_economy_service = None
    _cached_use_services.clear()


def _config_hash(resolved) -> str:
    """A cheap identity for a resolved config: the LLM client is rebuilt only when it changes."""
    own = (
        f"{resolved.provider}|{resolved.model}|{resolved.base_url}|"
        f"{resolved.api_key[:8] if resolved.api_key else ''}|"
        f"{resolved.tls_verify}|{bool(resolved.ca_cert)}|{resolved.options}|{resolved.installer_base_url}"
    )
    # a changed CA or header rebuilds the client too; a config with neither hashes as before
    held = [resolved.ca_cert or "", sorted((getattr(resolved, "extra_headers", None) or {}).items())]
    if any(held):
        own += f"|held:{hashlib.sha256(json.dumps(held).encode()).hexdigest()[:16]}"
    context_tokens = getattr(resolved, "context_tokens", None)
    if context_tokens:
        # a value saved on the model setting rebuilds the service; a config without one hashes as before
        own += f"|context:{context_tokens}"
    fallbacks = getattr(resolved, "fallbacks", ())
    # a config with no list hashes as it did before lists existed
    return own + "".join(f"|fallback:{getattr(f, 'name', '')}:{_config_hash(f)}" for f in fallbacks)


def _new_ai_service(resolved):
    from app.services.ai import model_fallback
    service =_new_ai_service_plain(resolved)
    service.client = model_fallback.for_resolved(service.client, resolved)
    return service


def _new_ai_service_plain(resolved):
    from app.services.ai_service import AIService
    service = AIService(
        provider=resolved.provider,
        model=resolved.model,
        base_url=resolved.base_url,
        api_key=resolved.api_key,
        extra_headers=resolved.extra_headers,
        tls_verify=resolved.tls_verify,
        ca_cert=resolved.ca_cert,
        options=resolved.options,
        installer_base_url=resolved.installer_base_url,
    )
    # the context size saved on the model setting: the screen's context meter reads it (context_note.limit_of)
    service.context_tokens = getattr(resolved, "context_tokens", None)
    return service


async def _usable(resolving, what: str):
    """What `resolving` answers, or a 503 saying why that config cannot run (a refused address, no key in ai-service, provider fields refused), never a bare 500."""
    from app.services.model_config_policy import AddressRefused
    from app.services.model_config_service import ModelConfigUnusable, NoModelConfigured

    try:
        return await resolving
    except NoModelConfigured as e:
        raise HTTPException(status_code=503, detail=f"{e}.") from e
    except (AddressRefused, ModelConfigUnusable) as e:
        logger.warning("%s model config refused: %s", what, getattr(e, "detail", e))
        raise HTTPException(status_code=503, detail=f"{e}. An administrator runs Test on this model in Admin → AI Models to see why.") from e


async def _active_model_config():
    """The active config, or a 503 (_usable)."""
    from app.services.model_config_service import resolve_model_config

    return await _usable(resolve_model_config(), "active")


async def _use_service(use: str):
    """The shared service of the config chosen for this use, or None without a choice; a chosen config that cannot run is a 503 (_usable)."""
    from app.services.model_config_service import resolve_use_model_config

    resolved = await _usable(resolve_use_model_config(use), use)
    if resolved is None:
        _cached_use_services.pop(use, None)
        return None
    config_hash = _config_hash(resolved)
    cached = _cached_use_services.get(use)
    if cached is None or cached[0] != config_hash:
        cached = _cached_use_services[use] = (config_hash, _new_ai_service(resolved))
    return cached[1]


async def _cause_conclusion():
    """The config chosen for the cause conclusion (app/services/ai/cause_conclusion.py), on a client shared as the uses'
    are; None without a choice. Read only when an answer is in the cause question mode."""
    from app.services import model_uses
    from app.services.ai import cause_conclusion

    def shared(resolved):
        config_hash = _config_hash(resolved)
        cached = _cached_use_services.get(model_uses.CAUSE_CONCLUSION)
        if cached is None or cached[0] != config_hash:
            cached = _cached_use_services[model_uses.CAUSE_CONCLUSION] = (config_hash, _new_ai_service(resolved))
        return cached[1]

    return await cause_conclusion.choice(shared)


async def _build_ai_service(authorization: str, cluster_name: Optional[str] = None, tier: str = "default", use: Optional[str] = None):
    """
    Return an AIService that reuses the LLM client if the active model
    config hasn't changed.  Only *role / authorization / cluster* differ per
    user, so the heavy LLM client is shared while role-dependent parts
    (tool_server URL) and the active cluster are resolved per call.

    tier="economy" (the floating assistant) runs on the enabled economy-tier
    config when there is one; history summaries always use it when there is
    one (``summary_client`` / ``summary_model``). Without one, both are the
    active config.

    use: a use an administrator may choose a config for (model_uses.USES).
    The service then runs on that config, else as without a use.
    """
    global _cached_ai_config_hash, _cached_ai_service, _cached_economy_hash, _cached_economy_service

    from app.services.model_config_service import resolve_economy_model_config

    chosen = await _use_service(use) if use else None
    if chosen is None:
        resolved = await _active_model_config()
        config_hash = _config_hash(resolved)
        if _cached_ai_service is None or config_hash != _cached_ai_config_hash:
            # Config changed or first call — build the LLM client once. The cached
            # instance carries no user: every request gets its own view below.
            _cached_ai_service = _new_ai_service(resolved)
            _cached_ai_config_hash = config_hash

    economy = await resolve_economy_model_config()
    if economy is None:
        _cached_economy_hash, _cached_economy_service = "", None
    else:
        economy_hash = _config_hash(economy)
        if _cached_economy_service is None or economy_hash != _cached_economy_hash:
            _cached_economy_service = _new_ai_service(economy)
            _cached_economy_hash = economy_hash

    # A request-scoped view: the LLM client, model and per-session tool
    # contexts are shared by reference; the user's token, role, cluster and
    # service clients live only on this copy. Mutating the shared instance
    # here would let a request that is still streaming pick up the next
    # request's user and cluster.
    if not cluster_name:
        # No X-Cluster-Name: take the cluster k8s-service resolves (its registry
        # default), so permissions, tool calls and audit rows name that one.
        from app.services.k8s_client import K8sServiceClient
        try:
            cluster_name = await K8sServiceClient(authorization=authorization).get_current_cluster()
        except httpx.HTTPStatusError as e:
            raise HTTPException(status_code=e.response.status_code, detail=_upstream_detail(e.response)) from e
        except httpx.HTTPError as e:
            raise HTTPException(status_code=502, detail="k8s-service unavailable") from e

    use_economy = tier == "economy" and _cached_economy_service is not None
    service = copy.copy(_cached_economy_service if use_economy else chosen or _cached_ai_service)
    service.tier = "economy" if use_economy else "default"
    summary = _cached_economy_service or service
    service.summary_client, service.summary_model = summary.client, summary.model
    service.cause_conclusion = _cause_conclusion  # read by a chat answer of the cause question mode only
    service.update_authorization(authorization, cluster_name=cluster_name)
    return service


def _attachments_of(body):
    """The question's files as session_chat_stream's keyword (none without files, so a request without them is the call
    it was), or the 400/413 that refuses them (app/services/ai/attachments.py)."""
    from app.services.ai import attachments

    try:
        turn = attachments.check_request(body.attachments, body.earlier_attachments)
    except attachments.Refused as refused:
        return JSONResponse(status_code=refused.status, content=refused.body())
    return {"attachments": turn} if turn.any else {}


def _zone_of(header) -> dict:
    """The screen's time zone as session_chat_stream's keyword, checked where it is used (app/services/ai/facts.py);
    none without the header."""
    return {"time_zone": header} if isinstance(header, str) else {}


def _upstream_detail(response) -> str:
    try:
        return str(response.json().get("detail") or response.text)
    except ValueError:
        return response.text


@router.post("/sessions/{session_id}/chat")
async def session_chat(
    session_id: str,
    request: Request,
    body: SessionChatRequest,
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
    x_time_zone: Optional[str] = Header(None, alias="X-Time-Zone"),
):
    """
    세션 기반 AI 챗봇 (스트리밍)

    message 는 JSON body(`{"message": …}`)로만 받는다. 쿼리 파라미터로 받으면
    사용자가 쓴 문장(붙여 넣은 비밀 포함)이 게이트웨이·uvicorn 접근 로그에 그대로
    남으므로 `?message=` 는 더 받지 않는다(422).
    """
    message = body.message
    if not message.strip():
        raise HTTPException(status_code=422, detail="message required")

    await _authorize_session_access(authorization, session_id)
    ai_service = await _build_ai_service(authorization, cluster_name=x_cluster_name)
    files = _attachments_of(body)
    if isinstance(files, JSONResponse):
        return files
    audit_actor, audit_http = _extract_audit_meta(request, authorization)

    try:
        return StreamingResponse(
            with_keepalive(ai_service.session_chat_stream(
                session_id,
                message,
                audit_actor=audit_actor,
                audit_http=audit_http,
                **_zone_of(x_time_zone),
                **files,
            )),
            media_type="text/event-stream",
            headers={
                "X-Accel-Buffering": "no",
                "Cache-Control": "no-store, no-transform",
            },
        )
    except Exception as e:
        return _stream_start_failed("session chat", e)


# ---- AI write-tool approvals (H2) ----
#
# The stream never executes a write tool. It records a pending approval and
# the user decides here. Only the requesting user can decide, within the TTL,
# and the tool runs with the arguments that were shown — never edited ones.

APPROVAL_RESULT_MAX_CHARS = 4000


def _kept_result(text: str) -> str:
    """A run's result as the card and the conversation keep it. A longer one says it is cut and keeps both ends: an
    error line at the end of a log is what the person and the next question's model need."""
    if len(text) <= APPROVAL_RESULT_MAX_CHARS:
        return text
    keep = APPROVAL_RESULT_MAX_CHARS - 100  # room for the line that says it
    head, tail = keep // 2, keep - keep // 2
    return f"{text[:head]}\n\n[... cut: {len(text) - keep} of {len(text)} characters are not shown here ...]\n\n{text[-tail:]}"


def _approval_dict(a) -> dict:
    from app.database import approval_result_key

    return {
        "id": a.id,
        "session_id": a.session_id,
        "cluster": a.cluster,
        "tool": a.tool,
        "args": a.args or {},
        "status": a.status,
        "result": a.result,
        # the screen words a result ai-service itself wrote from its catalog key; a tool's output has none
        "result_key": approval_result_key(a.result),
        "created_at": a.created_at.isoformat() + "Z" if a.created_at else None,
        "expires_at": a.expires_at.isoformat() + "Z" if a.expires_at else None,
        "decided_at": a.decided_at.isoformat() + "Z" if a.decided_at else None,
    }


def _caller(authorization: str):
    try:
        token = authorization.split(" ", 1)[1] if " " in authorization else authorization
        return decode_access_token(token)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid token")


async def _expire_if_due(db, approval):
    """A waiting call past its time can no longer run, so only a masked copy of its arguments stays. An approved one whose
    run outlived its time was cut with its ai-service and ends failed (close_interrupted_tool_approvals). The row's age,
    already read, decides first: a run within its time is opened without a readiness probe or a sweep."""
    from datetime import timedelta

    from app.database import APPROVED_RUN_LIMIT_SECONDS, utcnow
    from app.services.audit_target import kept_tool_args

    if approval.status == "pending" and approval.expires_at and approval.expires_at < utcnow():
        return await db.transition_tool_approval(
            approval.id, "pending", status="expired", decided_at=utcnow(), args=kept_tool_args(approval.args),
        ) or await db.get_tool_approval(approval.id)
    if (approval.status == "approved" and approval.decided_at is not None
            and approval.decided_at < utcnow() - timedelta(seconds=APPROVED_RUN_LIMIT_SECONDS)
            and await db.close_interrupted_tool_approvals(approval_id=approval.id)):
        return await db.get_tool_approval(approval.id) or approval
    return approval


class _DecisionRefused(HTTPException):
    """A refused press on the caller's own approval: the refusal row names it."""

    def __init__(self, status_code: int, detail: str, approval):
        super().__init__(status_code=status_code, detail=detail)
        self.approval = approval


async def _load_own_pending_approval(approval_id: str, payload):
    from app.database import get_db_service

    db = await get_db_service()
    approval = await db.get_tool_approval(approval_id)
    if approval is None or approval.user_id != payload.user_id:
        raise HTTPException(status_code=404, detail="Approval not found")
    approval = await _expire_if_due(db, approval)
    if approval.status != "pending":
        raise _DecisionRefused(409, f"Approval is {approval.status}", approval)
    return db, approval


async def _refused_decision_row(action: str, refusal: HTTPException, approval_id: str, approval, request: Request, authorization: str) -> None:
    """A press refused before anything ran is a failure row of its action, with the answer's reason (audit-log-plan §5-2).
    The refusal stands whether or not the row is stored. approval: the caller's own, else only the id they sent."""
    from app.services.audit_writer import write_audit

    approval = approval if approval is not None else getattr(refusal, "approval", None)
    actor, http = _extract_audit_meta(request, authorization)
    await write_audit(
        action=action, actor_user_id=actor.get("user_id"), actor_email=actor.get("email"),
        cluster=approval.cluster if approval is not None else None, target_type="tool",
        target_id=approval.tool if approval is not None else None,
        after=({"approval_id": approval.id, "session_id": approval.session_id, "cluster": approval.cluster}
               if approval is not None else {"approval_id": approval_id[:100]}),
        request_ip=http.get("ip"), user_agent=http.get("user_agent"), request_id=http.get("request_id"), path=http.get("path"),
        result="failure", error=str(refusal.detail)[:500],
    )


async def _mark_answer(session_id: str, message_id: int, body: Optional[AnswerFeedbackRequest], request: Request, authorization: str):
    """PUT (body) or DELETE (no body) of a person's mark on an answer. The row of `ai.chat.feedback` comes first, as the
    mark is kept only when its row can be stored; a refusal is a failure row with the reason."""
    from app.database import get_db_service
    from app.services import answer_feedback
    from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit

    payload = _caller(authorization)
    await _authorize_session_access(authorization, session_id)
    db = await get_db_service()
    actor, http = _extract_audit_meta(request, authorization)

    async def row(value: str, model: str = "", note_chars: int = 0, error: Optional[str] = None) -> None:
        await write_audit(
            action="ai.chat.feedback", actor_user_id=actor.get("user_id"), actor_email=actor.get("email"),
            target_type="message", target_id=str(message_id),
            after={"session_id": session_id, "message_id": message_id, "value": value, "model": model, "note_chars": note_chars},
            request_ip=http.get("ip"), user_agent=http.get("user_agent"), request_id=http.get("request_id"), path=http.get("path"),
            **({"result": "failure", "error": error[:500]} if error else {}),
        )

    value = body.value if body is not None else "none"
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        logger.warning("audit: refusing unrecorded feedback (session=%s): %s", session_id, e)
        raise HTTPException(status_code=503, detail="audit unavailable")
    note = answer_feedback.masked_note(body.note) if body is not None else ""
    try:
        if body is not None:
            kept = await answer_feedback.put(db, session_id=session_id, message_id=message_id, user_id=payload.user_id,
                                             value=body.value, note=note)
        else:
            kept = await answer_feedback.remove(db, session_id=session_id, message_id=message_id, user_id=payload.user_id)
    except answer_feedback.FeedbackRefused as refused:
        await row(value, error=refused.detail)
        raise HTTPException(status_code=refused.status, detail=refused.detail)
    await row(value, model=kept["model"], note_chars=len(kept["note"]))
    return {"message_id": kept["message_id"], "value": kept["value"], "note": kept["note"]}


@router.put("/sessions/{session_id}/messages/{message_id}/feedback")
async def put_answer_feedback(session_id: str, message_id: int, body: AnswerFeedbackRequest, request: Request,
                              authorization: str = Depends(bearer_or_cookie)):
    return await _mark_answer(session_id, message_id, body, request, authorization)


@router.delete("/sessions/{session_id}/messages/{message_id}/feedback")
async def delete_answer_feedback(session_id: str, message_id: int, request: Request,
                                 authorization: str = Depends(bearer_or_cookie)):
    return await _mark_answer(session_id, message_id, None, request, authorization)


@router.get("/sessions/{session_id}/answer-notes")
async def get_session_answer_notes(session_id: str, authorization: str = Depends(bearer_or_cookie)):
    """What a reopened conversation shows besides its text: the caller's own marks on its answers (by message id) and
    where the summary of older messages ends (`summary.upto_message_id`, None when there is no summary)."""
    from app.database import get_db_service
    from app.services import answer_feedback
    from app.services.ai import history as history_mod

    payload = _caller(authorization)
    await _authorize_session_access(authorization, session_id)
    db = await get_db_service()
    context = await db.get_context(session_id)
    summary = history_mod.load(context.state if context is not None else None)
    return {
        "marks": await answer_feedback.of_session(db, session_id=session_id, user_id=payload.user_id),
        "summary": ({"upto_message_id": summary.upto_id, "messages": summary.messages, "notes": len(summary.entries)}
                    if summary is not None else None),
    }


@router.get("/tool-approvals")
async def list_tool_approvals(session_id: str, authorization: str = Depends(bearer_or_cookie)):
    from app.database import get_db_service

    payload = _caller(authorization)
    await _authorize_session_access(authorization, session_id)
    db = await get_db_service()
    rows = await db.list_tool_approvals(session_id, payload.user_id, pending_only=True)
    return [_approval_dict(a) for a in rows]


@router.get("/tool-approvals/{approval_id}")
async def get_tool_approval(approval_id: str, authorization: str = Depends(bearer_or_cookie)):
    from app.database import get_db_service

    payload = _caller(authorization)
    db = await get_db_service()
    approval = await db.get_tool_approval(approval_id)
    if approval is None or approval.user_id != payload.user_id:
        raise HTTPException(status_code=404, detail="Approval not found")
    return _approval_dict(await _expire_if_due(db, approval))


async def _masked_reason(raw: Optional[str]) -> str:
    """A rejection's reason as it is kept: credentials masked as for a chat message, off the event loop, cut at 500."""
    if raw is None or not raw.strip():
        return ""
    from app.services.redact import redact_text

    text, _ = await asyncio.to_thread(redact_text, raw.strip())
    return text[:500]


@router.post("/tool-approvals/{approval_id}/reject")
async def reject_tool_approval(
    approval_id: str,
    request: Request,
    authorization: str = Depends(bearer_or_cookie),
    body: Optional[RejectToolRequest] = None,
):
    from app.database import utcnow
    from app.services.audit_target import kept_tool_args
    from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit

    payload = _caller(authorization)
    reason = await _masked_reason(body.reason if body is not None else None)
    try:
        db, approval = await _load_own_pending_approval(approval_id, payload)
    except HTTPException as refusal:
        await _refused_decision_row("ai.tool.reject", refusal, approval_id, None, request, authorization)
        raise
    # Like approve: the decision is made only when its row can be stored.
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        logger.warning("audit: refusing unrecorded rejection (approval=%s tool=%s): %s", approval.id, approval.tool, e)
        raise HTTPException(status_code=503, detail="audit unavailable")
    pending = approval
    approval = await db.transition_tool_approval(approval.id, "pending", status="rejected", decided_at=utcnow(), args=kept_tool_args(approval.args))
    if approval is None:
        refusal = HTTPException(status_code=409, detail="Approval is no longer pending")
        await _refused_decision_row("ai.tool.reject", refusal, approval_id, pending, request, authorization)
        raise refusal
    # The row before the chat message: the conversation may have been deleted meanwhile, and the message with it.
    actor, http = _extract_audit_meta(request, authorization)
    await write_audit(
        action="ai.tool.reject", actor_user_id=actor.get("user_id"), actor_email=actor.get("email"), cluster=approval.cluster,
        target_type="tool", target_id=approval.tool,
        after={"approval_id": approval.id, "session_id": approval.session_id, "cluster": approval.cluster,
               **({"reason": reason} if reason else {})},
        request_ip=http.get("ip"), user_agent=http.get("user_agent"), request_id=http.get("request_id"), path=http.get("path"),
    )
    text = f"❌ `{approval.tool}` on `{approval.cluster}` was rejected by the user; nothing was changed."
    if reason:
        # The person's words are data for the next turn, not an instruction: fenced as other user text is.
        text += f"\nReason the user gave (their words):\n<<<\n{inside_arrows(reason)}\n>>>"
    # usage.rejected names the card, so the message goes after an answer still being written (database._reports_after)
    await db.add_message(approval.session_id, "assistant", text, usage={"rejected": approval.id})
    _invalidate_caches()
    return _approval_dict(approval)


async def _drop_kept_answers(db, session_id: str) -> None:
    """The answers the conversation keeps of its reads, in this pod and in the database copy, may be old after this write.
    A failure here must not stop the write or fail it, and a request cancelled meanwhile does not cut it (approval_runs)."""
    from app.services import approval_runs
    from app.services.ai import tool_dispatch

    async def clear() -> None:  # any error of the update, its call too, is finish's to log
        await db.update_context(session_id, cache={})

    tool_dispatch.wrote_in(session_id)
    await approval_runs.finish(clear(), "tool approvals: could not clear the kept answers")


@router.post("/tool-approvals/{approval_id}/approve")
async def approve_tool_approval(
    approval_id: str,
    request: Request,
    authorization: str = Depends(bearer_or_cookie),
):
    from app.database import utcnow
    from app.services import approval_runs
    from app.services.audit_writer import AuditUnavailable, require_audit_ready

    from app.services.approval_token import ApprovalTokenUnavailable, sign as sign_approval
    from app.services.ai import write_args
    payload = _caller(authorization)
    try:
        db, approval = await _load_own_pending_approval(approval_id, payload)
    except HTTPException as refusal:
        await _refused_decision_row("ai.tool.approve", refusal, approval_id, None, request, authorization)
        raise
    # The token binds the run to this approval's user, cluster, tool and
    # stored arguments; without the shared secret nothing can be approved.
    try:
        approval_token = sign_approval(approval.id, approval.user_id, approval.cluster, approval.tool, write_args.run_args(approval.args or {}))
    except ApprovalTokenUnavailable as e:
        refusal = HTTPException(status_code=503, detail=str(e))
        await _refused_decision_row("ai.tool.approve", refusal, approval_id, approval, request, authorization)
        raise refusal
    # A write tool runs only when its audit rows can be stored (fail-closed):
    # checked before the approval leaves `pending`, so a refusal changes nothing.
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        # The reason names the database host; it stays in the log.
        logger.warning("audit: refusing unrecorded tool run (approval=%s tool=%s): %s", approval.id, approval.tool, e)
        raise HTTPException(status_code=503, detail="audit unavailable")
    # Run with the stored arguments as the approving user: tool-server re-checks
    # ai.tool.<name> in the cluster (C1) and sends the call as the user (C2). Built while
    # the approval is pending: a model setting that cannot be used (503) leaves the card to approve later.
    try:
        ai_service = await _build_ai_service(authorization, cluster_name=approval.cluster)
    except HTTPException as refusal:
        await _refused_decision_row("ai.tool.approve", refusal, approval_id, approval, request, authorization)
        raise
    # One statement moves pending → approved; a second click, or two clicks
    # racing, finds the row no longer pending and stops here.
    pending = approval
    # A shutdown that cuts this move lets it finish and closes the run it made (approval_runs.approving).
    approval = await approval_runs.approving(
        db, approval.id, db.transition_tool_approval(approval.id, "pending", status="approved", decided_at=utcnow()),
    )
    if approval is None:
        refusal = HTTPException(status_code=409, detail="Approval is no longer pending")
        await _refused_decision_row("ai.tool.approve", refusal, approval_id, pending, request, authorization)
        raise refusal
    # From here the run is this request's: a shutdown that cuts it before its end closes it at once (approval_runs).
    async with approval_runs.running(db, approval.id) as run:
        return await _run_approved(db, run, approval, approval_token, ai_service, payload, request, authorization)


async def _run_approved(db, run, approval, approval_token: str, ai_service, payload, request: Request, authorization: str) -> dict:
    """An approval this request moved to `approved`: its row, the call, its end and the chat message."""
    from app.database import APPROVED_RUN_LIMIT_SECONDS, AUDIT_UNAVAILABLE_RESULT, utcnow
    from app.services.audit_target import EXEC_TOOL, kept_tool_args, pod_exec_row, tool_target, write_tool_input
    from app.services.audit_writer import fail_closed_enabled, write_audit
    from app.services.ai import access as tool_access, formatters, module_ai_tools, write_args
    from app.services.ai.permissions import app_permission_error, approved_module_run_error
    from app.services.ai.streaming import tool_outcome

    actor, http = _extract_audit_meta(request, authorization)
    stored = await write_audit(
        action="ai.tool.approve", actor_user_id=actor.get("user_id"), actor_email=actor.get("email"), cluster=approval.cluster,
        target_type="tool", target_id=approval.tool,
        after={"approval_id": approval.id, "session_id": approval.session_id, "cluster": approval.cluster},
        request_ip=http.get("ip"), user_agent=http.get("user_agent"), request_id=http.get("request_id"), path=http.get("path"),
    )
    if not stored and fail_closed_enabled():
        # The database went away between the readiness probe and the row: the
        # tool has not run, so close the approval instead of executing unrecorded.
        await db.transition_tool_approval(
            approval.id, "approved", status="failed", result=AUDIT_UNAVAILABLE_RESULT, decided_at=utcnow(), args=kept_tool_args(approval.args),
        )
        _invalidate_caches()
        raise HTTPException(status_code=503, detail="audit unavailable")

    args = dict(approval.args or {})
    status, error = "executed", None
    # A card from before the role lost the permission: tool-server would refuse too, this says why without calling it.
    # A module's write reaches no tool-server, so its ai.tool.<name> is asked here again (C1).
    refusal = (app_permission_error(payload, approval.cluster, approval.tool, args)
               or approved_module_run_error(payload, approval.cluster, approval.tool))
    # A card made before these were refused, or an undo card that names no revision: not run.
    bad = write_args.refusal(approval.tool, args, approval.cluster, stored=True)
    moved = None
    # The cluster whose document a module's write changed, as its outcome names it; else the approval's.
    changed_on = None
    try:
        if refusal:
            response = json.dumps({"status": "forbidden", "message": refusal})
        elif bad:
            response = write_args.refused(bad)
        else:
            # As it starts, for a run cut with this ai-service, and as it ends, for what was read meanwhile.
            await _drop_kept_answers(db, approval.session_id)
            try:
                moved = await write_args.moved_since(ai_service, args) if approval.tool == "k8s_rollout" else None
                response = await ai_service._call_tool_server(approval.tool, write_args.run_args(args), approval_id=approval.id, approval_token=approval_token)
            finally:
                await _drop_kept_answers(db, approval.session_id)
            if module_ai_tools.get(approval.tool) is not None:
                changed_on = module_ai_tools.changed_cluster(response)
        formatted, _, _ = formatters._format_tool_result(approval.tool, args, response)
        if moved:
            formatted = f"{moved}\n{formatted}"
        # refused before tool-server (a namespace-scoped grant): not executed
        _outcome, problem, _status = tool_outcome(response)
        if problem:
            status, error = "failed", problem
    except Exception as e:  # tool-server error (403 from the cluster, kubectl failure, ...)
        status, error = "failed", safe_error(e)  # the audit row keeps the text as it was
        formatted = f"error: {public_error(e)}"
    if moved:
        formatted = f"{moved}\n{formatted}"
    call_access = tool_access.with_mode(ai_service.tool_server.last_access, approval.tool)
    call_requests = ai_service.tool_server.last_requests
    # The run is over, so nothing needs the arguments as they were: the row and the saved message keep a masked copy.
    kept_args = kept_tool_args(args)
    target = tool_target(approval.tool, args)
    tool_input = write_tool_input(approval.tool, args)
    cluster = changed_on or approval.cluster
    outcome_row = dict(
        action="ai.tool.execute", actor_user_id=actor.get("user_id"), actor_email=actor.get("email"), cluster=cluster,
        target_type=target.type, target_id=target.id, namespace=target.namespace,
        after={"approval_id": approval.id, "session_id": approval.session_id, "cluster": cluster,
               **({"approval_cluster": approval.cluster} if cluster != approval.cluster else {}), "tool": approval.tool, "approved": True,
               "access": call_access, "requests": call_requests, **({"objects": target.objects} if target.objects else {}), **tool_input},
        request_ip=http.get("ip"), user_agent=http.get("user_agent"), request_id=http.get("request_id"), path=http.get("path"),
        result="success" if status == "executed" else "failure", error=error[:500] if error else error,
    )
    # An exec is a k8s.pod.exec row too, written with the end and the outcome row.
    exec_rows = [dict(
        **pod_exec_row(args, tool_input, approval_id=approval.id), actor_user_id=actor.get("user_id"), actor_email=actor.get("email"), cluster=approval.cluster,
        request_ip=http.get("ip"), user_agent=http.get("user_agent"), request_id=http.get("request_id"), path=http.get("path"),
        result="success" if status == "executed" else "failure", error=error[:500] if error else error,
    )] if approval.tool == EXEC_TOOL and not refusal and not bad else []
    # The rows before the chat message: the conversation may have been deleted during the call, and the message with it.
    ended, late = await run.ending(_end_run(db, approval.id, status, formatted, kept_args, outcome_row, exec_rows))
    approval = ended or approval
    icon = "✅" if status == "executed" and not late else "⚠️"
    said = f"was approved and {status}"
    if late:
        said = (f"{'was executed' if status == 'executed' else 'failed'} after its approval was ended as interrupted: "
                f"the run took longer than {APPROVED_RUN_LIMIT_SECONDS // 60} minutes")
    access_line = tool_access.section(call_access, call_requests)
    fence = formatters.code_fence(approval.result or "")
    await db.add_message(
        approval.session_id, "assistant",
        f"{icon} `{approval.tool}` on `{cluster}` {said}.\n\n"
        + (f"{access_line}\n\n" if access_line else "") + f"{fence}\n{approval.result}\n{fence}",
        tool_calls=[{"function": approval.tool, "args": kept_args, "result": approval.result, "approval_id": approval.id,
                     "approval_status": approval.status if late else status,
                     **({"access": call_access} if call_access else {}), **({"requests": call_requests} if call_requests else {})}],
        usage={"ran": approval.id},  # names the card, as a rejection's usage does (database.add_answer)
    )
    _invalidate_caches()
    return _approval_dict(approval)


async def _end_run(db, approval_id: str, status: str, formatted: str, kept_args: dict, outcome_row: dict, exec_rows: list):
    """The approval leaves `approved` with its ai.tool.execute row, and an exec's k8s.pod.exec row (exec_rows), in one
    transaction (end_tool_run). A run that outlived
    APPROVED_RUN_LIMIT_SECONDS finds its approval ended as interrupted by a sweep meanwhile (or gone with its
    conversation): the outcome is known after all, so the row stays ended and says it, and the outcome row is written
    anyway. Returns the approval as it ended (None when not this run's end) and whether the run came back late."""
    from app.database import INTERRUPTED_RESULT, late_result_note, utcnow
    from app.services.audit_writer import write_audit

    ended = await db.end_tool_run(
        approval_id, "approved", outcome_row, exec_rows,
        status=status, result=_kept_result(formatted), decided_at=utcnow(), args=kept_args,
    )
    if ended is not None:
        return ended, False
    current = await db.get_tool_approval(approval_id)
    if current is None or current.status != "failed" or current.result != INTERRUPTED_RESULT:
        for row in (outcome_row, *exec_rows):
            await write_audit(**row)
        return None, False
    late_row = {**outcome_row, "after": {**outcome_row["after"], "late_after_interrupt": True}}
    ended = await db.end_tool_run(
        approval_id, "failed", late_row, exec_rows, result=_kept_result(f"{late_result_note(status)}\n\n{formatted}"),
    )
    if ended is None:
        for row in (late_row, *exec_rows):
            await write_audit(**row)
    return ended or current, True


@router.post("/sessions/{session_id}/floating-chat")
async def floating_session_chat(
    session_id: str,
    body: FloatingChatRequest,
    request: Request,
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
    x_time_zone: Optional[str] = Header(None, alias="X-Time-Zone"),
):
    """플로팅 AI 위젯 전용 세션 채팅.

    기존 ``/sessions/{id}/chat`` 과 분리된 JSON body 방식 엔드포인트:

    - 세션 자체(생성/목록/히스토리) 는 session-service `/api/v1/sessions` 공유
    - message + 화면 스냅샷(page_context) 을 JSON body 로 전달
    - AIService 확장점으로 플로팅 전용 시스템 프롬프트 / READONLY tool / page_context
      / 세션 제목 prefix 를 주입, 나머지 동작은 AIService 가 그대로 수행
    """
    from app.services.floating_ai_service import FloatingAIService

    await _authorize_session_access(authorization, session_id)
    # step 14: the underlying AIService is cluster-scoped too (tool calls), not
    # just the floating prompt text.
    ai_service = await _build_ai_service(authorization, cluster_name=x_cluster_name, tier="economy")
    files = _attachments_of(body)
    if isinstance(files, JSONResponse):
        return files
    floating_service = FloatingAIService(ai_service=ai_service)
    audit_actor, audit_http = _extract_audit_meta(request, authorization)

    try:
        return StreamingResponse(
            with_keepalive(floating_service.session_chat_stream(
                session_id=session_id,
                message=body.message,
                page_context=body.page_context,
                cluster_name=x_cluster_name,
                audit_actor=audit_actor,
                audit_http=audit_http,
                **_zone_of(x_time_zone),
                **files,
            )),
            media_type="text/event-stream",
            headers={
                "X-Accel-Buffering": "no",
                "Cache-Control": "no-store, no-transform",
            },
        )
    except Exception as e:
        return _stream_start_failed("floating chat", e)


@router.get("/suggest-optimization/stream")
async def suggest_optimization_stream(
    request: Request,
    namespace: str,
    lang: Optional[str] = None,
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
):
    """리소스 최적화 제안 (SSE 스트리밍). lang = 화면 언어(ko/en, 없으면 en)."""
    ai_service = await _build_ai_service(authorization, cluster_name=x_cluster_name, use="optimization")
    actor, http = _extract_audit_meta(request, authorization)

    try:
        return StreamingResponse(
            with_keepalive(ai_service.suggest_optimization_stream(namespace, audit_actor=actor, audit_http=http, lang=lang or "en")),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store",
                "X-Accel-Buffering": "no",
            },
        )
    except Exception as e:
        return _stream_start_failed("optimization", e)


@router.get("/config")
async def get_config():
    """AI 서비스 설정 정보 조회"""
    from app.config import settings

    resolved = await _active_model_config()
    return {
        "model": resolved.model,
        "app_name": settings.APP_NAME,
        "version": settings.APP_VERSION
    }


# ===== Model Configs (DB 기반) =====
@router.get("/model-configs", response_model=list)
async def list_model_configs(
    enabled_only: bool = Query(False),
    payload=Depends(require_auth),
):
    from app.database import get_db_service
    from app.models.model_config import ModelConfigResponse

    _require_admin(payload)

    from app.services.model_config_service import usage

    db = await get_db_service()
    configs = await db.list_model_configs(enabled_only=enabled_only)
    used = await usage(db)
    lists = await db.list_model_fallback_ids()
    return [ModelConfigResponse.model_validate(c).model_copy(update={"used_for": used.get(c.id, []), "fallbacks": lists.get(c.id, [])})
            for c in configs]


@router.get("/model-configs/active")
async def get_active_model_config(payload=Depends(require_auth)):
    from app.database import get_db_service
    from app.models.model_config import ModelConfigResponse

    _require_admin(payload)

    db = await get_db_service()
    config = await db.get_active_model_config()
    return ModelConfigResponse.model_validate(config) if config else None


@router.post("/model-configs")
async def create_model_config(raw: Request, payload=Depends(require_auth), request: dict = None):
    from app.database import get_db_service
    from app.models.model_config import ModelConfigCreate, ModelConfigResponse
    from app.services import model_config_audit

    _require_admin(payload)
    await model_config_audit.ready_or_503("model config create")
    body = request or {}
    try:
        try:
            data = ModelConfigCreate(**body).model_dump(exclude_unset=True)
        except ValidationError as e:
            raise HTTPException(status_code=400, detail=_validation_message(e))
        _check_model_config_policy(data)
        db = await get_db_service()
        try:
            config = await db.create_model_config(data)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    except HTTPException as e:
        await model_config_audit.record("ai.model_config.create", payload, raw, body.get("name"),
                                        after=body, result="failure", error=str(e.detail))
        raise
    await model_config_audit.record("ai.model_config.create", payload, raw, config.name, after=config)
    _invalidate_caches()
    return ModelConfigResponse.model_validate(config)


def _check_model_config_policy(data: dict, current=None) -> None:
    """Where the key may come from, where it may go, what rides along
    (app.services.model_config_policy) — before anything is stored. `current`
    is the stored config an update applies to."""
    from app.services import claude_code, model_config_policy

    def field(name: str):
        return data[name] if name in data else getattr(current, name, None)

    # a stored config with nowhere to send its calls may still be turned off, so it can be cleared up
    turning_off = (current is not None and data.get("enabled") is False
                   and model_config_policy.provider_id(field("provider")) == model_config_policy.provider_id(current.provider)
                   and (field("base_url") or "").strip() == (current.base_url or "").strip())
    try:
        model_config_policy.check_api_key_env(data.get("api_key_env"))
        model_config_policy.check_api_key_env(data.get("api_key_secret_key"))
        model_config_policy.check_base_url(data.get("base_url"))
        model_config_policy.check_extra_headers(data.get("extra_headers"))
        model_config_policy.check_provider_fields(
            field("provider"), (field("api_key_env"), field("api_key_secret_key")), field("base_url"),
            need_address=not turning_off,
        )
    except model_config_policy.PolicyError as e:
        raise HTTPException(status_code=400, detail=str(e))
    # A new Claude subscription config only where this install can run it.
    becomes_subscription = (data.get("provider") or "").strip().lower() == claude_code.PROVIDER and (
        current is None or (current.provider or "").strip().lower() != claude_code.PROVIDER
    )
    reason = claude_code.unavailable_reason() if becomes_subscription else None
    if reason:
        raise HTTPException(status_code=400, detail=f"cannot use provider {claude_code.PROVIDER}: {reason}")


# test_model_connection is in app/api_public.py, on admin_router (require_admin); main.py registers it.


def _without_stored_values(request: dict, current) -> dict:
    """The update less a name or CA equal to what the config holds: the form sends both on every save, and one stored
    before its check came keeps working until it is changed."""
    if current is None:
        return request
    kept = dict(request)
    for field in ("name", "ca_cert"):
        sent, stored = kept.get(field), getattr(current, field, None)
        if isinstance(sent, str) and stored is not None and sent.strip() == str(stored).strip():
            kept.pop(field)
    return kept


def _settle_headers(stored, data: dict) -> dict:
    """What an update stores for its extra headers, decided on the row the database holds locked."""
    from app.services import model_config_policy

    model_config_policy.check_headers_stay(stored.provider, stored.base_url, stored.extra_headers, data)
    if not data.get("extra_headers"):
        return data
    # Responses mask header values; a client echoing them back keeps the
    # stored value instead of overwriting it with the mask.
    held = stored.extra_headers or {}
    unknown = [k for k, v in data["extra_headers"].items() if v == model_config_policy.MASK and k not in held]
    if unknown:
        raise model_config_policy.PolicyError(
            f"extra_headers: no stored value for {', '.join(unknown)}; send the value itself"
        )
    return {**data, "extra_headers": {
        k: (held.get(k, v) if v == model_config_policy.MASK else v) for k, v in data["extra_headers"].items()
    }}


@router.patch("/model-configs/{config_id}")
async def update_model_config(config_id: int, raw: Request, payload=Depends(require_auth), request: dict = None):
    from app.database import get_db_service
    from app.models.model_config import ModelConfigUpdate, ModelConfigResponse
    from app.services import model_config_audit

    _require_admin(payload)
    await model_config_audit.ready_or_503("model config update")
    db = await get_db_service()
    current = await db.get_model_config(config_id)
    name = current.name if current else str(config_id)
    try:
        try:
            data = ModelConfigUpdate(**_without_stored_values(request or {}, current)).model_dump(exclude_unset=True)
        except ValidationError as e:
            raise HTTPException(status_code=400, detail=_validation_message(e))
        _check_model_config_policy(data, current)
        before = model_config_audit.view(current)
        try:
            config = await db.update_model_config(config_id, data, _settle_headers)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        if not config:
            raise HTTPException(status_code=404, detail="Model config not found")
    except HTTPException as e:
        await model_config_audit.record("ai.model_config.update", payload, raw, name, before=current,
                                        result="failure", error=str(e.detail))
        raise
    await model_config_audit.record("ai.model_config.update", payload, raw, config.name, before=before, after=config)
    _invalidate_caches()
    return ModelConfigResponse.model_validate(config)


@router.delete("/model-configs/{config_id}", status_code=204)
async def delete_model_config(config_id: int, raw: Request, payload=Depends(require_auth)):
    from app.database import get_db_service
    from app.services import model_config_audit

    _require_admin(payload)
    await model_config_audit.ready_or_503("model config delete")
    db = await get_db_service()
    current = await db.get_model_config(config_id)
    before = model_config_audit.view(current)
    ok = await db.delete_model_config(config_id)
    if not ok:
        await model_config_audit.record("ai.model_config.delete", payload, raw, str(config_id),
                                        result="failure", error="Model config not found")
        raise HTTPException(status_code=404, detail="Model config not found")
    await model_config_audit.record("ai.model_config.delete", payload, raw, current.name if current else str(config_id), before=before)
    _invalidate_caches()

@router.get("/mcp/config")
async def mcp_config(payload=Depends(require_auth)):
    """Whether the MCP server is on and where (the Settings page shows how to connect)."""
    from app import mcp_flags

    answer = {"enabled": mcp_flags.mcp_enabled(), "path": mcp_flags.MCP_PATH, "write_tools": mcp_flags.mcp_write_tools_enabled()}
    if mcp_flags.mcp_oauth_issuer():
        # Only with sign-in on: an installation without it answers as it did, and the console shows nothing of it.
        answer["oauth"] = True
    return answer
