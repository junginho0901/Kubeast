"""/api/v1/ai/guided-step — one step of a guided check (0.9.0), made when a person presses it and never by itself.

Who: whoever holds `ai.tool.dashboards_guided` and reads the dashboards (`resource.dashboard.read`) on the cluster of
X-Cluster-Name, with the dashboards module on (else 404, so a cluster without it sees no new route or call). The body
names a symptom, one of its steps, the namespace and the workload, and the range the screen shows; it cannot name a
cluster. The server's code reads at most four fixed queries as the person, then asks the model once to put the numbers
into words; a step whose reads found no series asks no model. One press writes one `ai.tool.call` row
(`tool` = `dashboards_guided_step`) and, when the model was asked, one `ai.chat.complete` row (`phase` = `guided_step`).
Nothing is saved or changed. See app/services/ai/guided.py.
"""

from __future__ import annotations

import time
from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.api_screen_assist import Window, _http, _db, build_service, fetch_range
from app.security import TokenPayload, bearer_or_cookie, require_auth
from app.services.ai import budget as budget_mod
from app.services.ai import guided as g
from app.services.ai.dashboard_panel_query import scrape_of
from app.services.ai import module_ai_tools, screen_assist as sa
from app.services.ai import usage as usage_acct
from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit

router = APIRouter()


class StepBody(BaseModel):
    # no `cluster` field: X-Cluster-Name decides it
    model_config = ConfigDict(extra="forbid")
    playbook: str = Field(max_length=16)
    step: str = Field(max_length=16)
    namespace: str = Field(max_length=63)
    workload: str = Field(max_length=63)
    window: Window
    lang: str = Field("en", max_length=8)


@router.post("/guided-step")
async def guided_step(
    body: StepBody,
    request: Request,
    payload: TokenPayload = Depends(require_auth),
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
):
    if "dashboards" not in module_ai_tools.modules_on():
        raise HTTPException(status_code=404, detail="the dashboards module is off")
    cluster = (x_cluster_name or "").strip()
    if not cluster:
        raise HTTPException(status_code=400, detail="X-Cluster-Name is required: a guided check works on the screen's cluster")
    http = _http(request)
    target = f"{body.namespace}/{body.workload}"
    for permission in (g.PERMISSION, g.READ_PERMISSION):
        if not payload.has_permission_for_cluster(permission, cluster):
            await write_audit(action="ai.tool.call", actor_user_id=payload.user_id, actor_email=payload.email, target_type="workload",
                              target_id=target, cluster=cluster, result="failure", error="permission",
                              after={"tool": g.CALL_TOOL, "permission": permission}, **http)
            raise HTTPException(status_code=403, detail=f"permission required: {permission}")
    try:
        g.queries_of(body.playbook, body.step, body.namespace, body.workload)  # a wrong step or name reads nothing
        window = sa.read_range(body.window.model_dump())
    except (g.Refused, sa.Refused) as e:
        raise HTTPException(status_code=e.status, detail=e.reason) from None
    try:
        await require_audit_ready()
    except AuditUnavailable:
        raise HTTPException(status_code=503, detail="audit unavailable") from None
    if budget_mod.limits()[1]:
        over = await budget_mod.check(await _db(), "", payload.user_id)
        if over is not None:
            await write_audit(action="ai.chat.budget_exceeded", actor_user_id=payload.user_id, actor_email=payload.email, target_type="workload",
                              target_id=target, cluster=cluster, after={"phase": g.PHASE, "budget": over.budget, "used": over.used, "limit": over.limit}, **http)
            raise HTTPException(status_code=429, detail=over.message())

    every = await scrape_of(authorization, cluster, "$__rate_interval")  # the steps' rates take the store's interval too
    queries = g.queries_of(body.playbook, body.step, body.namespace, body.workload, every.get("", ""))
    started = time.monotonic()
    summary = await sa.read_panel(queries, window, cluster, await fetch_range(authorization))
    what = g.what_of(body.playbook, body.step, every.get("", ""))
    summary["queries"] = [{**q, "what": what.get(q["ref_id"], "")} for q in summary["queries"]]
    found = g.has_series(summary)
    await write_audit(action="ai.tool.call", actor_user_id=payload.user_id, actor_email=payload.email, target_type="workload",
                      target_id=target, cluster=cluster,
                      after={"tool": g.CALL_TOOL, "playbook": body.playbook, "step": body.step, "reads": summary["reads"],
                             "notes": len(summary["notes"]), "model": found}, **http)
    answer: dict[str, Any] = {"playbook": body.playbook, "step": body.step, "summary": summary, "say": "", "no_data": not found, "model_calls": 0}
    if not found:
        return answer

    messages = g.build_messages(body.playbook, body.step, body.namespace, body.workload, summary, body.lang, every.get("", ""))
    service = await build_service(authorization, cluster)
    chars = usage_acct.prompt_chars(messages)

    async def complete(usage: Any, *, text: str = "", failed: bool = False) -> None:
        spent = usage_acct.add_usage(usage_acct.new_turn_usage(), usage, prompt_chars=chars)
        await write_audit(
            action="ai.chat.complete", actor_user_id=payload.user_id, actor_email=payload.email, target_type="workload",
            target_id=target, cluster=cluster,
            after=usage_acct.chat_complete_payload(
                session_id=None, provider=getattr(service, "provider", None), model=getattr(service, "model", None), cluster=cluster,
                usage=spent, tool_calls=summary["reads"], iterations=1, duration_ms=int((time.monotonic() - started) * 1000),
                finish_reason="error" if failed else "stop", message_length=len(text), phase=g.PHASE),
            **({"result": "failure", "error": "model_failed"} if failed else {}), **http)

    try:
        text, usage = await sa.ask_model(service, messages)
    except Exception as e:  # the model's own failure: nothing was changed, the numbers stay
        await complete(None, failed=True)
        raise HTTPException(status_code=502, detail="the model did not answer") from e
    await complete(usage, text=text)
    say, ok = g.say_of(text)
    return {**answer, "say": say, "invalid": not ok, "model_calls": 1,
            "usage": usage_acct.usage_event(usage, prompt_chars=chars)}
