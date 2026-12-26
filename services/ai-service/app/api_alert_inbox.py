"""/api/v1/alerts/inbox — every alert Alertmanager sent for a cluster, and Kubeast's handling marks on them.

Who: whoever reads the cluster as a whole (resource.pod.read there and no namespace limit) — the rule the AI's
alerts_list tool and the alert store read follow. The list and one alert are plain reads. Changing a mark
(acknowledged, assignee, note, done) writes alert.inbox.update; opening the alert's investigation report writes
ai.investigation.view. Both are refused with 503 when the audit row cannot be stored (a mark is put back).
"Investigate now" (resource.alert.investigate there too, features.alertInvestigation.manual) queues an investigation
as the webhook does and writes ai.investigation.request, refusals included; 503 and nothing queued without its row.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.api_investigations import detail_of as investigation_detail
from app.database import get_db_service, utcnow
from app.security import TokenPayload, require_auth
from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit
from app.services.investigation import inbox, incidents, skip_reasons, store
from app.services.investigation import past as inv_past
from app.services.investigation import settings as inv_settings
from app.services.investigation import webhook

router = APIRouter()

READ_PERMISSION = "resource.pod.read"
# "Investigate now", per cluster; the Admin role's "*" holds it, Read and Write do not (a role may add it)
INVESTIGATE_PERMISSION = "resource.alert.investigate"
NOTE_MAX = 2000
# the list of several clusters at once: how many ids, and how long each may be
CLUSTERS_MAX = 50
CLUSTER_ID_MAX = 128


def may_read(payload: TokenPayload, cluster: str) -> bool:
    return bool(cluster) and payload.has_permission_for_cluster(READ_PERMISSION, cluster) and not payload.namespaces.get(cluster)


def _iso(value) -> Optional[str]:
    return value.isoformat() + "Z" if value else None


def _settings() -> inv_settings.InvestigationSettings:
    cfg = inv_settings.load()
    if not cfg.enabled:
        raise HTTPException(status_code=404, detail="the alert inbox is off (features.alertInvestigation.enabled)")
    return cfg


def investigation_of(inv, row=None) -> Optional[dict[str, Any]]:
    """The row's investigation as the list shows it: its status and, when skipped, why (with its catalog key); who
    asked for it in the inbox ("" for the webhook's) and when it was queued. Of an alert's `row`: the start of the firing it
    was queued for, and whether that is an earlier one than the row's."""
    if inv is None:
        return None
    key, args = skip_reasons.key_of(inv.skip_reason)
    return {"id": inv.id, "status": inv.status, "skip_reason": inv.skip_reason, "skip_reason_key": key, "skip_reason_args": args,
            "requested_by": inv.requested_by or "", "received_at": _iso(inv.received_at),
            **({"starts_at": _iso(inv.starts_at), "earlier_firing": store.of_earlier_firing(inv, row)} if row is not None else {})}


async def investigate_now_of(db, cfg: inv_settings.InvestigationSettings, payload: TokenPayload, row, investigation, now: datetime,
                             *, earlier: bool = False) -> dict[str, Any]:
    """The alert window's "Investigate now" for this user: allowed, or why not (reason) and when it works again
    (until), with today's manual token budget and use (UTC day). forbidden: no resource.alert.investigate here;
    investigating / investigated: an investigation is queued or running / this firing's is done (`earlier`: the one shown is
    of an earlier firing, so a done one does not count); manual_off: the chart
    switch; provider_paused: the model provider refused (store.pause_state); manual_budget: the day's budget is spent."""
    budget = cfg.manual_daily_token_budget
    used = await store.tokens_since(db, store.day_start(now), manual=True) if budget else 0
    out: dict[str, Any] = {"permission": INVESTIGATE_PERMISSION, "allowed": False, "reason": "", "until": None,
                           "automatic": cfg.automatic, "budget": budget, "used": used}
    if not payload.has_permission_for_cluster(INVESTIGATE_PERMISSION, row.cluster):
        out["reason"] = "forbidden"
    elif investigation is not None and investigation.status in store.BUSY_STATUSES and not (earlier and investigation.status == "done"):
        out["reason"] = "investigated" if investigation.status == "done" else "investigating"
    elif not cfg.manual:
        out["reason"] = "manual_off"
    elif (pause := await store.pause_state(db, cfg.provider_pause_minutes, now, manual=True, chart_model=cfg.model)) is not None:
        out["reason"], out["until"] = "provider_paused", _iso(pause[2])
    elif budget and used >= budget:
        out["reason"], out["until"] = "manual_budget", _iso(store.next_day(now))
    else:
        out["allowed"] = True
    return out


def item_of(row, status: str, investigation=None) -> dict[str, Any]:
    return {
        "id": row.id,
        "cluster": row.cluster,
        "fingerprint": row.fingerprint,
        "alertname": row.alertname,
        "severity": row.severity,
        "namespace": row.namespace,
        "labels": row.labels or {},
        "summary": (row.annotations or {}).get("summary", ""),
        "status": status,
        "starts_at": _iso(row.starts_at),
        "resolved_at": _iso(row.resolved_at),
        "first_received_at": _iso(row.first_received_at),
        "last_received_at": _iso(row.last_received_at),
        "received_count": row.received_count,
        "acknowledged": bool(row.acked_at),
        "acked_by": row.acked_by,
        "acked_at": _iso(row.acked_at),
        "assignee": row.assignee,
        "done": bool(row.done_at),
        "done_by": row.done_by,
        "done_at": _iso(row.done_at),
        "investigation": investigation_of(investigation, row),
        # only an alert of Kubeast's own engine says where it is from
        **({"source": row.source} if row.source != "webhook" else {}),
        # only an alert that is in an incident, or was suggested to one, says so
        **({"incident_id": row.incident_id, "incident_state": row.incident_state} if row.incident_id or row.incident_state else {}),
    }


def detail_of(row, status: str, investigation=None) -> dict[str, Any]:
    out = item_of(row, status, investigation)
    out.update({
        "annotations": row.annotations or {},
        "generator_url": row.generator_url,
        "alertmanager_url": row.alertmanager_url,
        "receiver": row.receiver,
        "note": row.note,
        "note_by": row.note_by,
        "note_at": _iso(row.note_at),
    })
    return out


def _http(request: Request) -> dict[str, Any]:
    return {
        # the address the gateway attributed the request to (X-Real-IP), as the other ai-service rows
        "request_ip": request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else None),
        "user_agent": request.headers.get("user-agent"),
        "request_id": request.headers.get("x-request-id"),
        "path": request.url.path,
    }


async def _readable_row(item_id: str, payload: TokenPayload):
    db = await get_db_service()
    row = await inbox.get(db, item_id)
    if row is None or not may_read(payload, row.cluster):
        raise HTTPException(status_code=404, detail="alert not found")  # one answer for missing and not yours
    return db, row


async def _window(db, cfg: inv_settings.InvestigationSettings, payload: TokenPayload, row, past: bool = False) -> dict[str, Any]:
    """One alert as its window shows it: the detail and the "Investigate now" state. `past`: the screen asks for the same
    alert's earlier investigations too (features.alertInvestigation.pastReports.window; null when they could not be read,
    absent with the switch off). The AI's alerts_inbox does not ask."""
    now = utcnow()
    stale_before = inbox.stale_cutoff(now, cfg.inbox_stale_hours)
    investigation = (await inbox.investigations_for(db, [row])).get(row.id)
    out = detail_of(row, inbox.status_of(row, stale_before), investigation)
    out["investigate_now"] = await investigate_now_of(
        db, cfg, payload, row, investigation, now,
        earlier=investigation is not None and store.of_earlier_firing(investigation, row))
    if past and cfg.past_window:
        out["past_investigations"] = await inv_past.listed(db, row, investigation, now)
    return out


def _ids(clusters: str) -> list[str]:
    ids = list(dict.fromkeys(c for c in clusters.split(",") if c))
    if len(ids) > CLUSTERS_MAX or any(len(c) > CLUSTER_ID_MAX for c in ids):
        raise HTTPException(status_code=400, detail=f"clusters takes at most {CLUSTERS_MAX} ids of {CLUSTER_ID_MAX} characters")
    return ids


@router.get("/inbox")
async def list_inbox(
    cluster: Optional[str] = Query(None, min_length=1, max_length=CLUSTER_ID_MAX),
    # comma-separated, instead of cluster: the ones the caller may not read are left out without a word
    clusters: Optional[str] = Query(None, max_length=CLUSTERS_MAX * (CLUSTER_ID_MAX + 1)),
    status: str = Query("", max_length=16),
    severity: str = Query("", max_length=50),
    mine: bool = Query(False),
    open_only: bool = Query(False, alias="open"),
    # matched in the alert name, namespace, assignee, labels and annotations (inbox.search_condition)
    q: str = Query("", max_length=200),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    payload: TokenPayload = Depends(require_auth),
) -> dict[str, Any]:
    cfg = _settings()
    if status and status not in inbox.STATUSES:
        raise HTTPException(status_code=400, detail=f"status must be one of {list(inbox.STATUSES)}")
    if cluster is not None and clusters is not None:
        raise HTTPException(status_code=400, detail="give cluster or clusters, not both")
    scope: str | list[str]
    if clusters is not None:
        scope = [c for c in _ids(clusters) if may_read(payload, c)]
    elif cluster is None:
        raise HTTPException(status_code=422, detail="cluster or clusters is required")
    elif not may_read(payload, cluster):
        raise HTTPException(status_code=403, detail=f"the alert inbox needs {READ_PERMISSION} on the whole cluster")
    else:
        scope = cluster
    db = await get_db_service()
    stale_before = inbox.stale_cutoff(utcnow(), cfg.inbox_stale_hours)
    narrow = {"severity": severity.strip().lower(), "assignee": payload.email if mine else "", "open_only": open_only, "search": q.strip()}
    rows, total, counts = await inbox.list_rows(db, cluster=scope, status=status, stale_before=stale_before, limit=limit, offset=offset, **narrow)
    investigations = await inbox.investigations_for(db, rows)
    return {
        "items": [item_of(r, inbox.status_of(r, stale_before), investigations.get(r.id)) for r in rows],
        "total": total, "counts": counts, "limit": limit, "offset": offset, "stale_hours": cfg.inbox_stale_hours,
        "severities": await inbox.severities(db, scope),
        **({"counts_by_cluster": await inbox.firing_by_cluster(db, scope, stale_before=stale_before, **narrow)} if clusters is not None else {}),
    }


@router.get("/inbox/{item_id}")
async def get_inbox_item(item_id: str, past: bool = Query(False), payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    cfg = _settings()
    db, row = await _readable_row(item_id, payload)
    return await _window(db, cfg, payload, row, past)


class MarksIn(BaseModel):
    acknowledged: Optional[bool] = None
    # "me" takes it, "" lets it go: an inbox reader assigns themselves, not others
    assignee: Optional[str] = Field(default=None, pattern=r"^(me)?$")
    note: Optional[str] = Field(default=None, max_length=NOTE_MAX)
    done: Optional[bool] = None


@router.patch("/inbox/{item_id}")
async def set_inbox_marks(item_id: str, body: MarksIn, request: Request, past: bool = Query(False),
                          payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    cfg = _settings()
    changes = body.model_dump(exclude_none=True)
    if "assignee" in changes:
        changes["assignee"] = payload.email if changes["assignee"] == "me" else ""
    if "note" in changes:
        changes["note"] = changes["note"].strip()
    if not changes:
        raise HTTPException(status_code=400, detail="nothing to change (acknowledged, assignee, note, done)")
    db, row = await _readable_row(item_id, payload)
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        raise HTTPException(status_code=503, detail="audit unavailable") from e
    result = await inbox.set_marks(db, row.id, changes, payload.email, utcnow())
    if result is None:
        raise HTTPException(status_code=404, detail="alert not found")
    before, after, columns = result
    if after:
        stored = await write_audit(
            action="alert.inbox.update", actor_user_id=payload.user_id, actor_email=payload.email,
            target_type="alert", target_id=row.id, namespace=row.namespace or None, cluster=row.cluster,
            after={"alertname": row.alertname, "fingerprint": row.fingerprint, "before": before, "after": after},
            **_http(request),
        )
        if not stored:
            await inbox.restore_marks(db, row.id, columns)
            raise HTTPException(status_code=503, detail="audit unavailable")
    return await _window(db, cfg, payload, await inbox.get(db, row.id), past)


# The status and English sentence of each refusal of "Investigate now"; the screen words it from the code and until.
_REFUSALS = {
    "forbidden": (403, f"permission required: {INVESTIGATE_PERMISSION}"),
    "manual_off": (403, "manual investigations are off (features.alertInvestigation.manual)"),
    "provider_paused": (429, "the AI model provider refused an investigation; none runs until the pause ends"),
    "manual_budget": (429, "the daily token budget of manual investigations is spent (UTC day)"),
}


@router.post("/inbox/{item_id}/investigate")
async def investigate_inbox_item(item_id: str, request: Request, past: bool = Query(False),
                                 payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    """Queues an investigation of the alert now, as the webhook queues one (the worker runs it), and answers the alert
    window with `started`. Nothing new when this firing's investigation is queued, running or done (started false)."""
    cfg = _settings()

    async def audit(row, *, result: str = "success", error: Optional[str] = None, **after) -> bool:
        return await write_audit(
            action="ai.investigation.request", actor_user_id=payload.user_id, actor_email=payload.email,
            target_type="alert", target_id=row.id if row is not None else item_id,
            namespace=(row.namespace or None) if row is not None else None, cluster=row.cluster if row is not None else None,
            result=result, error=error,
            after={"alertname": row.alertname, "fingerprint": row.fingerprint, **after} if row is not None else after,
            **_http(request),
        )

    try:
        db, row = await _readable_row(item_id, payload)
    except HTTPException as e:
        await audit(None, result="failure", error=str(e.detail), code="not_found")
        raise
    now = utcnow()
    investigation = (await inbox.investigations_for(db, [row])).get(row.id)
    state = await investigate_now_of(db, cfg, payload, row, investigation, now,
                                     earlier=investigation is not None and store.of_earlier_firing(investigation, row))
    if state["reason"] in _REFUSALS:
        status, message = _REFUSALS[state["reason"]]
        await audit(row, result="failure", error=message, code=state["reason"], until=state["until"])
        headers = None
        if state["until"]:
            wait = datetime.fromisoformat(state["until"].removesuffix("Z")) - now
            headers = {"Retry-After": str(max(1, int(wait.total_seconds())))}
        raise HTTPException(status_code=status, headers=headers, detail={
            "code": state["reason"], "message": message, "until": state["until"], "budget": state["budget"], "used": state["used"]})
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        raise HTTPException(status_code=503, detail="audit unavailable") from e
    started = False
    if state["allowed"]:
        async def record(inv_id: str) -> bool:
            return await audit(row, investigation_id=inv_id, started=True, status="queued")

        inv_id, started = await store.queue_requested(db, row, requested_by=payload.email or payload.user_id, now=now, record=record)
        if inv_id is None:
            raise HTTPException(status_code=503, detail="audit unavailable")
        if started:
            webhook.wake.set()
        investigation = None if started else await store.get(db, inv_id)  # another press queued it a moment before
    if not started:
        stored = await audit(row, investigation_id=investigation.id, started=False, status=investigation.status)
        if not stored:
            raise HTTPException(status_code=503, detail="audit unavailable")
    out = await _window(db, cfg, payload, row, past)
    out["started"] = started
    return out


@router.get("/inbox/{item_id}/investigation")
async def get_inbox_investigation(item_id: str, request: Request, past: str = Query("", max_length=64),
                                  payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    """The report of this firing's investigation; `past`: of one of the earlier investigations the window may list
    (features.alertInvestigation.pastReports.window), by its ID — any other is not found."""
    cfg = _settings()
    try:
        db, row = await _readable_row(item_id, payload)
    except HTTPException as e:
        if e.status_code == 403:  # the refused read of a report is recorded too
            await write_audit(
                action="ai.investigation.view", actor_user_id=payload.user_id, actor_email=payload.email,
                target_type="alert", target_id=item_id, result="failure", error=str(e.detail),
                after={"from": "inbox"}, **_http(request),
            )
        raise
    if past:
        investigation = await inv_past.one(db, row, past, utcnow()) if cfg.past_window else None
    else:
        investigation = (await inbox.investigations_for(db, [row])).get(row.id)
    if investigation is None:
        raise HTTPException(status_code=404, detail="no investigation for this alert")
    stored = await write_audit(
        action="ai.investigation.view", actor_user_id=payload.user_id, actor_email=payload.email,
        target_type="investigation", target_id=investigation.id, namespace=investigation.namespace or None,
        cluster=investigation.cluster, after={"alertname": investigation.alertname, "status": investigation.status, "from": "inbox"},
        **_http(request),
    )
    if not stored:
        raise HTTPException(status_code=503, detail="audit unavailable")
    return investigation_detail(investigation, payload)


# ---------- incidents (alerts grouped as one problem; services/investigation/incidents.py) ----------

INCIDENT_TITLE_SEEN = 200


async def _readable_incident(incident_id: str, payload: TokenPayload):
    db = await get_db_service()
    found = await incidents.get(db, incident_id)
    if found is None or not may_read(payload, found[0].cluster):
        raise HTTPException(status_code=404, detail="incident not found")  # one answer for missing and not yours
    return db, found[0], found[1]


async def _incident_window(db, cfg, payload: TokenPayload, incident, rows) -> dict[str, Any]:
    now = utcnow()
    stale_before = inbox.stale_cutoff(now, cfg.inbox_stale_hours)
    members = [r for r in rows if r.incident_state in incidents.MEMBER_STATES]
    suggested = [r for r in rows if r.incident_state == "suggested"]
    found = await inbox.investigations_for(db, members + suggested)
    out = incidents.summary_of(incident, rows)
    out["alerts"] = [item_of(r, inbox.status_of(r, stale_before), found.get(r.id)) for r in members]
    out["suggested"] = [item_of(r, inbox.status_of(r, stale_before), found.get(r.id)) for r in suggested]
    investigation = await incidents.investigation_of(db, incident.id)
    out["investigation"] = None if investigation is None else {
        **investigation_of(investigation), "started_at": _iso(investigation.started_at),
        "alerts_since": incidents.alerts_since(investigation, members)}
    state = await investigate_now_of(db, cfg, payload, incident, investigation, now)
    if not members and state["reason"] == "":
        state["allowed"], state["reason"] = False, "no_alerts"
    out["investigate_now"] = state
    return out


@router.get("/incidents")
async def list_incidents(
    cluster: str = Query(..., min_length=1, max_length=128),
    state: str = Query("", max_length=16),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    payload: TokenPayload = Depends(require_auth),
) -> dict[str, Any]:
    _settings()
    if state and state not in (incidents.OPEN, incidents.RESOLVED):
        raise HTTPException(status_code=400, detail=f"state must be one of {[incidents.OPEN, incidents.RESOLVED]}")
    if not may_read(payload, cluster):
        raise HTTPException(status_code=403, detail=f"the alert inbox needs {READ_PERMISSION} on the whole cluster")
    db = await get_db_service()
    found, total = await incidents.list_incidents(db, cluster, state, limit, offset)
    return {"items": [incidents.summary_of(i, rows) for i, rows in found], "total": total, "limit": limit, "offset": offset}


@router.get("/incidents/{incident_id}")
async def get_incident(incident_id: str, payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    cfg = _settings()
    db, incident, rows = await _readable_incident(incident_id, payload)
    return await _incident_window(db, cfg, payload, incident, rows)


async def _incident_change(request: Request, payload: TokenPayload, cfg, incident_id: str, apply) -> dict[str, Any]:
    """One change of an incident or of an alert's place in it: refused with 503 before it runs when the audit store is
    down, and put back when its audit row could not be stored. `apply(db, now)` returns (what changed, after, snapshot)."""
    db, incident, rows = await _readable_incident(incident_id, payload)
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        raise HTTPException(status_code=503, detail="audit unavailable") from e
    try:
        result = await apply(db, utcnow())
    except incidents.Refused as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    if result is None:
        raise HTTPException(status_code=404, detail="incident not found")
    _, after, snapshot = result
    stored = await write_audit(
        action="alert.incident.update", actor_user_id=payload.user_id, actor_email=payload.email,
        target_type="incident", target_id=incident.id, cluster=incident.cluster, after=after, **_http(request),
    )
    if not stored:
        await incidents.restore(db, snapshot)
        raise HTTPException(status_code=503, detail="audit unavailable")
    found = await incidents.get(db, incident.id)
    return await _incident_window(db, cfg, payload, found[0], found[1])


class IncidentAlertIn(BaseModel):
    op: str = Field(pattern=r"^(accept|reject|remove)$")


@router.post("/inbox/{item_id}/incident")
async def set_alert_incident(item_id: str, body: IncidentAlertIn, request: Request,
                             payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    """Accepts or refuses an alert suggested to an incident, or takes an alert out of its incident; answers the incident."""
    cfg = _settings()
    db, row = await _readable_row(item_id, payload)
    if not row.incident_id:
        raise HTTPException(status_code=409, detail="the alert is not in an incident")
    return await _incident_change(request, payload, cfg, row.incident_id, lambda d, now: incidents.decide(d, item_id, body.op, now))


@router.post("/incidents/{incident_id}/close")
async def close_incident(incident_id: str, request: Request, payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    cfg = _settings()
    return await _incident_change(request, payload, cfg, incident_id, lambda d, now: incidents.close(d, incident_id, now))


@router.post("/incidents/{incident_id}/reopen")
async def reopen_incident(incident_id: str, request: Request, payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    cfg = _settings()
    return await _incident_change(request, payload, cfg, incident_id, lambda d, now: incidents.close(d, incident_id, now, reopen=True))


class IncidentMergeIn(BaseModel):
    into: str = Field(min_length=1, max_length=128)


@router.post("/incidents/{incident_id}/merge")
async def merge_incident(incident_id: str, body: IncidentMergeIn, request: Request,
                         payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    """Moves this incident's alerts into another open incident of the cluster (which must be readable too); answers that one."""
    cfg = _settings()
    await _readable_incident(body.into, payload)
    await _incident_change(request, payload, cfg, incident_id, lambda d, now: incidents.merge(d, incident_id, body.into, now))
    db, incident, rows = await _readable_incident(body.into, payload)
    return await _incident_window(db, cfg, payload, incident, rows)


@router.post("/incidents/{incident_id}/investigate")
async def investigate_incident(incident_id: str, request: Request, again: bool = Query(False),
                               payload: TokenPayload = Depends(require_auth)) -> dict[str, Any]:
    """One investigation of the incident's alerts together, queued as "Investigate now" queues one (same permission, same
    refusals); nothing new when the incident's investigation is queued, running or done (started false)."""
    cfg = _settings()

    async def audit(incident, *, result: str = "success", error: Optional[str] = None, **after) -> bool:
        return await write_audit(
            action="ai.investigation.request", actor_user_id=payload.user_id, actor_email=payload.email,
            target_type="incident", target_id=incident.id if incident is not None else incident_id,
            cluster=incident.cluster if incident is not None else None, result=result, error=error,
            after={"incident": True, **after}, **_http(request),
        )

    try:
        db, incident, rows = await _readable_incident(incident_id, payload)
    except HTTPException as e:
        await audit(None, result="failure", error=str(e.detail), code="not_found")
        raise
    now = utcnow()
    investigation = await incidents.investigation_of(db, incident.id)
    if again and investigation is not None and investigation.status == "done":
        investigation = None  # asked for again after the last one is done: judged as with no investigation
    state = await investigate_now_of(db, cfg, payload, incident, investigation, now)
    if not any(r.incident_state in incidents.MEMBER_STATES for r in rows):
        state["reason"] = "no_alerts"
        await audit(incident, result="failure", error="the incident has no alerts", code="no_alerts")
        raise HTTPException(status_code=409, detail="the incident has no alerts")
    if state["reason"] in _REFUSALS:
        status, message = _REFUSALS[state["reason"]]
        await audit(incident, result="failure", error=message, code=state["reason"], until=state["until"])
        headers = None
        if state["until"]:
            wait = datetime.fromisoformat(state["until"].removesuffix("Z")) - now
            headers = {"Retry-After": str(max(1, int(wait.total_seconds())))}
        raise HTTPException(status_code=status, headers=headers, detail={
            "code": state["reason"], "message": message, "until": state["until"], "budget": state["budget"], "used": state["used"]})
    try:
        await require_audit_ready()
    except AuditUnavailable as e:
        raise HTTPException(status_code=503, detail="audit unavailable") from e
    started = False
    if state["allowed"]:
        async def record(inv_id: str) -> bool:
            return await audit(incident, investigation_id=inv_id, started=True, status="queued", alerts=len(rows))

        inv_id, started = await incidents.queue_investigation(
            db, incident, rows, requested_by=payload.email or payload.user_id, now=now, record=record, again=again)
        if inv_id is None:
            raise HTTPException(status_code=503, detail="audit unavailable")
        if started:
            webhook.wake.set()
    else:
        found = investigation
        if found is None or not await audit(incident, investigation_id=found.id, started=False, status=found.status):
            raise HTTPException(status_code=503, detail="audit unavailable")
    db, incident, rows = await _readable_incident(incident_id, payload)
    out = await _incident_window(db, cfg, payload, incident, rows)
    out["started"] = started
    return out
