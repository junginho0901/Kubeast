"""GET /api/v1/ai/investigations[/{id}] — alert investigation reports (admin.investigations.read).

The list is a plain read. Opening one report is a sensitive read — it can quote
pod logs — so it writes ai.investigation.view first and refuses with 503 when
the audit row cannot be stored (docs/audit-log-plan.md D1, D4).
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.database import get_db_service
from app.security import TokenPayload, require_auth
from app.services.ai import console_links, module_ai_tools
from app.services.audit_writer import write_audit
from app.services.investigation import skip_reasons, store

router = APIRouter()

PERMISSION = "admin.investigations.read"
STATUSES = {"queued", "running", "done", "failed", "skipped"}


def require_reader(payload: TokenPayload = Depends(require_auth)) -> TokenPayload:
    if not payload.has_permission(PERMISSION):
        raise HTTPException(status_code=403, detail=f"permission required: {PERMISSION}")
    return payload


def _iso(value) -> Optional[str]:
    return value.isoformat() + "Z" if value else None


def summary_of(row) -> dict[str, Any]:
    duration_ms = None
    if row.started_at and row.finished_at:
        duration_ms = int((row.finished_at - row.started_at).total_seconds() * 1000)
    # the screen words a skip reason from its catalog key and values; the English text stays for the rest
    skip_key, skip_args = skip_reasons.key_of(row.skip_reason)
    return {
        "id": row.id,
        "cluster": row.cluster,
        "alertname": row.alertname,
        "severity": row.severity,
        "namespace": row.namespace,
        "status": row.status,
        "skip_reason": row.skip_reason,
        "skip_reason_key": skip_key,
        "skip_reason_args": skip_args,
        "received_at": _iso(row.received_at),
        "started_at": _iso(row.started_at),
        "finished_at": _iso(row.finished_at),
        "repeat_count": row.repeat_count,
        "last_seen_at": _iso(row.last_seen_at),
        # who asked for it in the Alerts inbox ("Investigate now"); "" when the webhook queued it
        "requested_by": row.requested_by or "",
        "model": row.model,
        "total_tokens": row.total_tokens,
        "iterations": row.iterations,
        "tool_call_count": len(row.tool_calls or []),
        "duration_ms": duration_ms,
    }


def _calls_for(row, payload: Optional[TokenPayload]) -> list:
    """The report's calls with each call's "Open in Explore" links kept only for a person who may have them now: the
    dashboards module is on in this install and they may open Explore on the report's cluster. The investigator made
    the links with no person in mind, so they are checked here, when a person reads the report."""
    calls = row.tool_calls or []
    if not any(isinstance(c, dict) and "explore_links" in c for c in calls):
        return calls
    modules = module_ai_tools.modules_on()
    out = []
    for call in calls:
        if isinstance(call, dict) and "explore_links" in call:
            kept = console_links.links_of_viewer(call["explore_links"], payload, row.cluster or "", modules)
            call = {k: v for k, v in call.items() if k != "explore_links"} | ({"explore_links": kept} if kept else {})
        out.append(call)
    return out


def detail_of(row, payload: Optional[TokenPayload] = None) -> dict[str, Any]:
    out = summary_of(row)
    out.update({
        "fingerprint": row.fingerprint,
        "labels": row.labels or {},
        "annotations": row.annotations or {},
        "starts_at": _iso(row.starts_at),
        "generator_url": row.generator_url,
        "alertmanager_url": row.alertmanager_url,
        "provider": row.provider,
        "prompt_tokens": row.prompt_tokens,
        "completion_tokens": row.completion_tokens,
        "tool_calls": _calls_for(row, payload),
        "report": row.report,
        "error": row.error,
    })
    # features.alertInvestigation.evidenceCheck or ledger: the rca block as the server read it; absent with both off
    result = getattr(row, "result", None)
    if result is not None:
        out["result"] = result
    # serviceKnowledge.enabled: what the alerted object's author declared when the run started; absent with nothing read
    context = getattr(row, "service_context", None)
    if context is not None:
        out["service_context"] = context
    return out


@router.get("")
async def list_investigations(
    status: str = Query("", max_length=16),
    cluster: str = Query("", max_length=128),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    _payload: TokenPayload = Depends(require_reader),
) -> dict[str, Any]:
    if status and status not in STATUSES:
        raise HTTPException(status_code=400, detail=f"status must be one of {sorted(STATUSES)}")
    db = await get_db_service()
    rows, total = await store.list_rows(db, status=status, cluster=cluster, limit=limit, offset=offset)
    return {"items": [summary_of(r) for r in rows], "total": total, "limit": limit, "offset": offset}


@router.get("/{inv_id}")
async def get_investigation(inv_id: str, request: Request, payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    if not payload.has_permission(PERMISSION):  # a report can quote pod logs: the refused read is recorded too
        await write_audit(
            action="ai.investigation.view", actor_user_id=payload.user_id, actor_email=payload.email,
            target_type="investigation", target_id=inv_id, result="failure", error=f"permission required: {PERMISSION}",
            request_ip=request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else None),
            user_agent=request.headers.get("user-agent"), request_id=request.headers.get("x-request-id"), path=request.url.path,
        )
        raise HTTPException(status_code=403, detail=f"permission required: {PERMISSION}")
    db = await get_db_service()
    row = await store.get(db, inv_id)
    if row is None:
        raise HTTPException(status_code=404, detail="investigation not found")
    stored = await write_audit(
        action="ai.investigation.view",
        actor_user_id=payload.user_id,
        actor_email=payload.email,
        target_type="investigation",
        target_id=row.id,
        namespace=row.namespace or None,
        cluster=row.cluster,
        after={"alertname": row.alertname, "status": row.status},
        # the address the gateway attributed the request to (X-Real-IP), as the other ai-service rows
        request_ip=request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else None),
        user_agent=request.headers.get("user-agent"),
        request_id=request.headers.get("x-request-id"),
        path=request.url.path,
    )
    if not stored:
        raise HTTPException(status_code=503, detail="audit unavailable")
    return detail_of(row, payload)
