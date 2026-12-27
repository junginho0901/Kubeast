"""/api/v1/ai/screen-analysis — the chosen range of a dashboard panel against the range before it, by code, no model.

Who: whoever holds `ai.tool.dashboards_analysis` and reads the dashboards (`resource.dashboard.read`) on the cluster of
X-Cluster-Name, with the dashboards module on (else 404). The values are read through the query pool as the person, at
most six reads of at most 256 KiB, and one `ai.tool.call` row is written per press (C1, C7). See
app/services/ai/screen_analysis.py.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.api_screen_assist import QueryState, Window, _http, fetch_range, named_queries
from app.security import TokenPayload, bearer_or_cookie, require_auth
from app.services.ai import module_ai_tools, screen_analysis as an, screen_assist as sa
from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit

router = APIRouter()


class AnalysisBody(BaseModel):
    # no `cluster` field: X-Cluster-Name decides it
    model_config = ConfigDict(extra="forbid")
    queries: list[QueryState] = Field(default_factory=list, max_length=12)
    _named = field_validator("queries", mode="before")(named_queries)
    window: Window
    dashboard_id: str = Field("", max_length=64)


@router.post("/screen-analysis")
async def screen_analysis(
    body: AnalysisBody,
    request: Request,
    payload: TokenPayload = Depends(require_auth),
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
):
    if "dashboards" not in module_ai_tools.modules_on():
        raise HTTPException(status_code=404, detail="the dashboards module is off")
    cluster = (x_cluster_name or "").strip()
    if not cluster:
        raise HTTPException(status_code=400, detail="X-Cluster-Name is required: the analysis works on the screen's cluster")
    http = _http(request)
    for permission in (an.PERMISSION, an.READ_PERMISSION):
        if not payload.has_permission_for_cluster(permission, cluster):
            await write_audit(action="ai.tool.call", actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                              target_id=body.dashboard_id or None, cluster=cluster, result="failure", error="permission",
                              after={"tool": an.TOOL_NAME, "permission": permission}, **http)
            raise HTTPException(status_code=403, detail=f"permission required: {permission}")
    try:
        window = sa.read_range(body.window.model_dump())
    except sa.Refused as e:
        raise HTTPException(status_code=e.status, detail=e.reason) from None
    try:
        await require_audit_ready()
    except AuditUnavailable:
        raise HTTPException(status_code=503, detail="audit unavailable") from None
    result = await an.read_comparison([q.model_dump() for q in body.queries], window, cluster, await fetch_range(authorization))
    result["queries"] = sa.masked(result["queries"])
    await write_audit(action="ai.tool.call", actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                      target_id=body.dashboard_id or None, cluster=cluster,
                      after={"tool": an.TOOL_NAME, "reads": result["reads"], "notes": len(result["notes"])}, **http)
    return result
