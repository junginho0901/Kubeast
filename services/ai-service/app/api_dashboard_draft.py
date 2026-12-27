"""/api/v1/ai/sessions/{session_id}/dashboard-draft — the new-dashboard screen's "AI로 만들기", one SSE turn of the chat.

Who: whoever holds `ai.tool.dashboards_create` and `resource.dashboard.write` on the cluster named in X-Cluster-Name; the
dashboards module must be on (MODULES_ON), else 404. With AI_WRITE_APPROVAL off the builder would save a checked document
at once, so the route is a 409 then: a draft is only ever a waiting approval card. Every refusal comes before the model
is built or the session read. See app/services/ai/dashboard_draft.py.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.security import TokenPayload, bearer_or_cookie, require_auth
from app.services.ai import dashboard_draft as draft
from app.services.ai import module_ai_tools
from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit
from app.services.sse_keepalive import with_keepalive
from app.services.tool_whitelists import write_approval_required

router = APIRouter()


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=draft.MAX_MESSAGE)


async def authorize_session(authorization: str, session_id: str) -> None:
    from app.api import _authorize_session_access

    await _authorize_session_access(authorization, session_id)


async def build_service(authorization: str, cluster: str):
    from app.api import _build_ai_service

    return await _build_ai_service(authorization, cluster_name=cluster)


def audit_meta(request: Request, authorization: str):
    from app.api import _extract_audit_meta

    return _extract_audit_meta(request, authorization)


@router.post("/sessions/{session_id}/dashboard-draft")
async def dashboard_draft(
    session_id: str,
    body: DraftRequest,
    request: Request,
    payload: TokenPayload = Depends(require_auth),
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
    x_time_zone: Optional[str] = Header(None, alias="X-Time-Zone"),
):
    if "dashboards" not in module_ai_tools.modules_on():
        raise HTTPException(status_code=404, detail="the dashboards module is off")
    cluster = (x_cluster_name or "").strip()
    if not cluster:
        raise HTTPException(status_code=400, detail="X-Cluster-Name is required: the draft is made on the screen's cluster")
    if not body.message.strip():
        raise HTTPException(status_code=422, detail="message required")
    for permission in (draft.PERMISSION, draft.WRITE_PERMISSION):
        if not payload.has_permission_for_cluster(permission, cluster):
            await write_audit(
                action="ai.chat.send", actor_user_id=payload.user_id, actor_email=payload.email, target_type="session",
                target_id=session_id, cluster=cluster, result="failure", error="permission",
                after={"permission": permission}, path=request.url.path,
                request_ip=request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else None),
                user_agent=request.headers.get("user-agent"), request_id=request.headers.get("x-request-id"),
            )
            raise HTTPException(status_code=403, detail=f"permission required: {permission}")
    if not write_approval_required():
        raise HTTPException(status_code=409, detail="AI_WRITE_APPROVAL is off: a draft would be saved without approval")
    try:
        await require_audit_ready()
    except AuditUnavailable:
        raise HTTPException(status_code=503, detail="audit unavailable") from None

    await authorize_session(authorization, session_id)
    service = await build_service(authorization, cluster)
    audit_actor, audit_http = audit_meta(request, authorization)
    return StreamingResponse(
        with_keepalive(service.session_chat_stream(
            session_id,
            body.message,
            system_prompt_override=draft.SYSTEM,
            tool_filter=draft.tool_filter,
            title_prefix=draft.TITLE_PREFIX,
            audit_actor=audit_actor,
            audit_http=audit_http,
            **({"time_zone": x_time_zone} if isinstance(x_time_zone, str) else {}),
        )),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store, no-transform"},
    )
