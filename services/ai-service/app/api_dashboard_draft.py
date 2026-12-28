"""/api/v1/ai/sessions/{session_id}/dashboard-draft — the new-dashboard screen's "AI로 만들기", one SSE turn of the chat.

Who: whoever holds `ai.tool.dashboards_create` and `resource.dashboard.write` on the cluster named in X-Cluster-Name; the
dashboards module must be on (MODULES_ON), else 404. With AI_WRITE_APPROVAL off the builder would save a checked document
at once, so the route is a 409 then: a draft is only ever a waiting approval card. Every refusal comes before the model
is built or the session read. See app/services/ai/dashboard_draft.py.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.security import TokenPayload, bearer_or_cookie, require_auth
from app.services.ai import dashboard_base, dashboard_material, module_ai_tools, permissions
from app.services.ai import dashboard_draft as draft
from app.services.ai.features import gate_tools
from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit
from app.services.sse_keepalive import with_keepalive
from app.services.redact import redact_text
from app.services.tool_whitelists import write_approval_required

logger = logging.getLogger("kubeast.ai")
router = APIRouter()


class DraftBase(BaseModel):
    """The document a change is asked of: the card's, as it was written, or the editor's."""
    model_config = ConfigDict(extra="forbid")
    document: Dict[str, Any]
    origin: Literal["card", "editor"] = Field(alias="from")


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=draft.MAX_MESSAGE)
    base: Optional[DraftBase] = None


async def authorize_session(authorization: str, session_id: str) -> None:
    from app.api import _authorize_session_access

    await _authorize_session_access(authorization, session_id)


async def build_service(authorization: str, cluster: str):
    from app.api import _build_ai_service

    return await _build_ai_service(authorization, cluster_name=cluster)


def audit_meta(request: Request, authorization: str):
    from app.api import _extract_audit_meta

    return _extract_audit_meta(request, authorization)


async def conversation():
    from app.database import get_db_service

    return await get_db_service()


async def read_material(service, authorization: str, cluster: str, message: str, fix: bool = False):
    """The turn's material, None when it could not be gathered at all (the turn starts without it). Only what a tool
    this turn offers would read: a role without ai.tool.logs_labels gives the model no log label name here either. The
    whole of it, the cluster's features read among it, is held to the time."""
    async def read():
        tools = await gate_tools(draft.tool_filter(service._get_tools_definition()), service)
        offered = {(t.get("function") or {}).get("name") for t in tools}
        traces = None
        if dashboard_material.TAGS_TOOL in offered and not permissions.tool_refusal(service, dashboard_material.TAGS_TOOL, {}):
            async def traces() -> str:
                return await service._call_tool_server(dashboard_material.TAGS_TOOL, {})
        return await dashboard_material.gather(
            service, dashboard_material.reader(authorization), cluster, message, traces, offered=offered, fix=fix)

    try:
        return await asyncio.wait_for(read(), dashboard_material.SECONDS + 1.0)
    except Exception as e:
        logger.warning("dashboard draft: no material: %s", type(e).__name__)
        return None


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
    if body.base is not None and (not isinstance(body.base.document.get("spec"), dict) or dashboard_base.too_big(body.base.document)):
        raise HTTPException(status_code=422, detail=f"base.document is not a dashboard document of at most {dashboard_base.MAX_BASE_CHARS} characters")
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
    stream_args = dict(
        title_prefix=draft.TITLE_PREFIX,
        audit_actor=audit_actor,
        audit_http=audit_http,
        **({"time_zone": x_time_zone} if isinstance(x_time_zone, str) else {}),
    )

    async def turn():
        # the base and the names are read inside the stream, so the keepalive covers them
        document = body.base.document if body.base is not None else None
        visibility = None
        edit_access = None
        note = ""
        held = None
        try:
            db = await conversation()
            if document is None:
                document, visibility = await draft.waiting_card(db, session_id, payload.user_id, cluster)
                if document is not None:
                    edit_access = await draft.waiting_edit_access(db, session_id, payload.user_id, cluster)
            elif body.base.origin == "card":  # who sees it, only when the sent document is the waiting card's own
                held, seen = await draft.waiting_card(db, session_id, payload.user_id, cluster)
                visibility = seen if held == document else None
                if held == document:
                    edit_access = await draft.waiting_edit_access(db, session_id, payload.user_id, cluster)
            # the waiting card is what changes: what its plan said it drops is said again on the next card
            if body.base is None or (body.base.origin == "card" and held == document):
                service.dashboard_told = await draft.told_of_waiting_card(db, session_id, payload.user_id, cluster)
            if draft.made_no_draft(await db.get_messages(session_id)):
                note = draft.NO_DRAFT_BEFORE
        except Exception as e:  # the conversation could not be read: the turn goes on without what it holds
            logger.warning("dashboard draft: the conversation was not read: %s", type(e).__name__)
        material = await read_material(service, authorization, cluster, body.message, fix=bool(((document or {}).get("spec") or {}).get("panels")))
        if material is not None:
            service.dashboard_material = material
            await write_audit(
                action="ai.dashboard.material", actor_user_id=payload.user_id, actor_email=payload.email, target_type="session",
                target_id=session_id, cluster=cluster, after={"read": material.read, "not_read": len(material.unread)},
                path=request.url.path, request_ip=(audit_http or {}).get("ip"), user_agent=(audit_http or {}).get("user_agent"),
                request_id=(audit_http or {}).get("request_id"),
            )
        if document is not None:
            service.dashboard_base, service.dashboard_visibility = document, visibility
            service.dashboard_edit_access = edit_access
            service.dashboard_base_from_screen = body.base is not None
        parts = [part for part in (note, material.text if material is not None else "") if part]
        def tool_filter(tools):
            return draft.with_fields(draft.tool_filter(tools), from_screen=body.base is not None)

        def context(numbers):
            said = [redact_text(part, None, numbers)[0] for part in parts]
            return "\n\n".join(said + ([draft.base_block(document, numbers)] if document is not None else []))

        async for event in service.session_chat_stream(session_id, body.message, tool_filter=tool_filter, system_prompt_override=draft.SYSTEM,
                                                        **({"extra_context_block": context} if parts or document is not None else {}), **stream_args):
            yield event

    return StreamingResponse(
        with_keepalive(turn()),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store, no-transform"},
    )
