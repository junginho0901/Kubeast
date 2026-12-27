"""Incidents: alerts of one cluster grouped as one problem (alert_incidents; alert_inbox.incident_id and incident_state).

The grouping is code, never a model. When a firing alert is stored for the first time (the webhook, after inbox.record):
  1. the same cluster and the same Alertmanager group_key as an alert of an open incident: it joins it ("auto"); with
     no incident yet, an earlier firing alert of that group_key that is in none starts one with it ("auto");
  2. else the same cluster, namespace and workload label as an alert of an open incident, both first received within
     WINDOW of each other: it is only suggested to that incident ("suggested") and is not one of its alerts until a
     person accepts it. One a person refused or took out is "rejected" and is never grouped again.
A member is an alert whose incident_state is "auto" or "accepted". Nothing here runs on a timer.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Any, Optional

from sqlalchemy import and_, func, select, text

from app.database import AlertIncident, AlertInboxItem, AlertInvestigation
from app.services.investigation import inbox
from app.services.investigation.store import _postgres

WINDOW = timedelta(minutes=10)
MEMBER_STATES = ("auto", "accepted")
OPEN, RESOLVED = "open", "resolved"
# a workload an alert's labels name, in the order they are looked for
WORKLOAD_LABELS = ("deployment", "statefulset", "daemonset", "job_name", "cronjob", "workload")
SEVERITY_ORDER = {"critical": 4, "error": 3, "warning": 2, "info": 1}
# the fingerprint of the investigation of an incident: no alert has one
INVESTIGATION_PREFIX = "incident:"
TITLE_MAX = 200


def workload_key(labels: Optional[dict]) -> Optional[tuple[str, str]]:
    for name in WORKLOAD_LABELS:
        value = ((labels or {}).get(name) or "").strip()
        if value:
            return name, value
    return None


def severity_rank(value: str) -> int:
    return SEVERITY_ORDER.get((value or "").strip().lower(), 0)


def title_of(row: AlertInboxItem) -> str:
    name = row.alertname or "alert"
    return (f"{name} in {row.namespace}" if row.namespace else name)[:TITLE_MAX]


async def _open_incident_of_group(s, row: AlertInboxItem) -> Optional[AlertIncident]:
    q = (
        select(AlertIncident)
        .join(AlertInboxItem, AlertInboxItem.incident_id == AlertIncident.id)
        .where(
            AlertIncident.cluster == row.cluster, AlertIncident.state == OPEN,
            AlertInboxItem.cluster == row.cluster, AlertInboxItem.group_key == row.group_key,
            AlertInboxItem.incident_state.in_(MEMBER_STATES), AlertInboxItem.id != row.id,
        )
        .order_by(AlertIncident.updated_at.desc()).limit(1)
    )
    return (await s.execute(q)).scalars().first()


async def _open_incident_near(s, row: AlertInboxItem) -> Optional[AlertIncident]:
    key = workload_key(row.labels)
    if key is None or not row.namespace:
        return None
    q = (
        select(AlertInboxItem, AlertIncident)
        .join(AlertIncident, AlertInboxItem.incident_id == AlertIncident.id)
        .where(
            AlertIncident.cluster == row.cluster, AlertIncident.state == OPEN,
            AlertInboxItem.cluster == row.cluster, AlertInboxItem.namespace == row.namespace,
            AlertInboxItem.incident_state.in_(MEMBER_STATES), AlertInboxItem.id != row.id,
            AlertInboxItem.first_received_at >= row.first_received_at - WINDOW,
            AlertInboxItem.first_received_at <= row.first_received_at + WINDOW,
        )
        .order_by(AlertInboxItem.first_received_at.desc()).limit(200)
    )
    for other, incident in (await s.execute(q)).all():
        if workload_key(other.labels) == key:
            return incident
    return None


async def group_new(db, cluster: str, fingerprint: str, starts_at: Optional[datetime], now: datetime) -> str:
    """Groups the alert the webhook has just stored. Returns "auto", "suggested" or "" (grouped with none)."""
    async with db.async_session() as s:
        row = await inbox._row(s, cluster, fingerprint, starts_at)
        if row is None or row.incident_id or row.incident_state or row.state != inbox.FIRING:
            return ""
        if row.group_key:
            if _postgres(db):  # alerts of one group at once, on any replica, take turns: one incident for them
                await s.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"incident:{cluster}:{row.group_key}"})
            incident = await _open_incident_of_group(s, row)
            if incident is None:
                mates = list((await s.execute(
                    select(AlertInboxItem).where(
                        AlertInboxItem.cluster == cluster, AlertInboxItem.group_key == row.group_key,
                        AlertInboxItem.id != row.id, AlertInboxItem.incident_id.is_(None),
                        AlertInboxItem.incident_state == "", AlertInboxItem.state == inbox.FIRING,
                    ).limit(100)
                )).scalars().all())
                if mates:
                    lead = max([row, *mates], key=lambda r: (severity_rank(r.severity), -r.first_received_at.timestamp()))
                    incident = AlertIncident(id=f"inc-{uuid.uuid4().hex[:16]}", cluster=cluster, title=title_of(lead),
                                             state=OPEN, created_by="", created_at=now, updated_at=now)
                    s.add(incident)
                    await s.flush()
                    for mate in mates:
                        mate.incident_id, mate.incident_state = incident.id, "auto"
            if incident is not None:
                row.incident_id, row.incident_state = incident.id, "auto"
                incident.updated_at = now
                await s.commit()
                return "auto"
        near = await _open_incident_near(s, row)
        if near is not None:
            row.incident_id, row.incident_state = near.id, "suggested"
            await s.commit()
            return "suggested"
    return ""


# ---------- reads ----------

def _iso(value) -> Optional[str]:
    return value.isoformat() + "Z" if value else None


async def _rows_of(s, incident_ids: list[str]) -> dict[str, list[AlertInboxItem]]:
    out: dict[str, list[AlertInboxItem]] = {i: [] for i in incident_ids}
    if not incident_ids:
        return out
    q = select(AlertInboxItem).where(AlertInboxItem.incident_id.in_(incident_ids)).order_by(AlertInboxItem.first_received_at, AlertInboxItem.id)
    for r in (await s.execute(q)).scalars().all():
        out[r.incident_id].append(r)
    return out


def summary_of(incident: AlertIncident, rows: list[AlertInboxItem]) -> dict[str, Any]:
    members = [r for r in rows if r.incident_state in MEMBER_STATES]
    suggested = [r for r in rows if r.incident_state == "suggested"]
    top = max((r.severity for r in members), key=severity_rank, default="")
    return {
        "id": incident.id, "cluster": incident.cluster, "title": incident.title, "state": incident.state,
        "created_by": incident.created_by, "created_at": _iso(incident.created_at), "updated_at": _iso(incident.updated_at),
        "resolved_at": _iso(incident.resolved_at),
        "alert_count": len(members), "suggested_count": len(suggested), "top_severity": top,
        "first_at": _iso(min((r.first_received_at for r in members), default=None)),
        "last_at": _iso(max((r.last_received_at for r in members), default=None)),
    }


async def list_incidents(db, cluster: str, state: str, limit: int, offset: int) -> tuple[list[tuple[AlertIncident, list[AlertInboxItem]]], int]:
    async with db.async_session() as s:
        conds = [AlertIncident.cluster == cluster]
        if state:
            conds.append(AlertIncident.state == state)
        total = int((await s.execute(select(func.count()).select_from(AlertIncident).where(*conds))).scalar() or 0)
        q = select(AlertIncident).where(*conds).order_by(AlertIncident.updated_at.desc(), AlertIncident.id.desc()).limit(limit).offset(offset)
        found = list((await s.execute(q)).scalars().all())
        rows = await _rows_of(s, [i.id for i in found])
        return [(i, rows[i.id]) for i in found], total


async def get(db, incident_id: str) -> Optional[tuple[AlertIncident, list[AlertInboxItem]]]:
    async with db.async_session() as s:
        incident = (await s.execute(select(AlertIncident).where(AlertIncident.id == incident_id))).scalars().first()
        if incident is None:
            return None
        return incident, (await _rows_of(s, [incident_id]))[incident_id]


# ---------- people's changes ----------

async def _snapshot(s, alert_ids: list[str], incident_ids: list[str]) -> dict[str, Any]:
    alerts = {}
    if alert_ids:
        for r in (await s.execute(select(AlertInboxItem).where(AlertInboxItem.id.in_(alert_ids)))).scalars().all():
            alerts[r.id] = (r.incident_id, r.incident_state)
    incidents = {}
    if incident_ids:
        for i in (await s.execute(select(AlertIncident).where(AlertIncident.id.in_(incident_ids)))).scalars().all():
            incidents[i.id] = (i.state, i.resolved_at, i.updated_at)
    return {"alerts": alerts, "incidents": incidents}


async def restore(db, snapshot: dict[str, Any]) -> None:
    """Puts back what a change found (the audit row for it could not be stored)."""
    async with db.async_session() as s:
        for alert_id, (incident_id, state) in snapshot["alerts"].items():
            row = (await s.execute(select(AlertInboxItem).where(AlertInboxItem.id == alert_id))).scalars().first()
            if row is not None:
                row.incident_id, row.incident_state = incident_id, state
        for incident_id, (state, resolved_at, updated_at) in snapshot["incidents"].items():
            incident = (await s.execute(select(AlertIncident).where(AlertIncident.id == incident_id))).scalars().first()
            if incident is not None:
                incident.state, incident.resolved_at, incident.updated_at = state, resolved_at, updated_at
        await s.commit()


class Refused(Exception):
    """A change that does not apply to what the alert or incident is now (a 409)."""


async def _alert(s, alert_id: str) -> Optional[AlertInboxItem]:
    return (await s.execute(select(AlertInboxItem).where(AlertInboxItem.id == alert_id))).scalars().first()


async def decide(db, alert_id: str, op: str, now: datetime) -> Optional[tuple[AlertInboxItem, dict, dict[str, Any]]]:
    """op: "accept" or "reject" a suggested alert, "remove" a member from its incident. Returns (the alert as it was,
    the after for the audit row, the snapshot for restore), or None when the alert is gone."""
    async with db.async_session() as s:
        row = await _alert(s, alert_id)
        if row is None:
            return None
        before_incident = row.incident_id
        if op in ("accept", "reject") and row.incident_state != "suggested":
            raise Refused("the alert is not suggested to an incident")
        if op == "remove" and row.incident_state not in MEMBER_STATES:
            raise Refused("the alert is not in an incident")
        snap = await _snapshot(s, [alert_id], [before_incident] if before_incident else [])
        if op == "accept":
            row.incident_state = "accepted"
        else:
            row.incident_id, row.incident_state = None, "rejected"
        incident = (await s.execute(select(AlertIncident).where(AlertIncident.id == before_incident))).scalars().first() if before_incident else None
        if incident is not None:
            incident.updated_at = now
        await s.commit()
        return row, {"op": op, "incident_id": before_incident, "alert_id": alert_id, "alertname": row.alertname}, snap


async def close(db, incident_id: str, now: datetime, reopen: bool = False) -> Optional[tuple[AlertIncident, dict, dict[str, Any]]]:
    async with db.async_session() as s:
        incident = (await s.execute(select(AlertIncident).where(AlertIncident.id == incident_id))).scalars().first()
        if incident is None:
            return None
        want = OPEN if reopen else RESOLVED
        if incident.state == want:
            raise Refused(f"the incident is already {want}")
        snap = await _snapshot(s, [], [incident_id])
        incident.state, incident.resolved_at, incident.updated_at = want, (None if reopen else now), now
        await s.commit()
        return incident, {"op": "reopen" if reopen else "close", "incident_id": incident_id}, snap


async def merge(db, incident_id: str, into_id: str, now: datetime) -> Optional[tuple[AlertIncident, dict, dict[str, Any]]]:
    """Moves every alert of an incident (suggested ones too) to another of the same cluster and closes the first."""
    if incident_id == into_id:
        raise Refused("an incident cannot be merged into itself")
    async with db.async_session() as s:
        src = (await s.execute(select(AlertIncident).where(AlertIncident.id == incident_id))).scalars().first()
        dst = (await s.execute(select(AlertIncident).where(AlertIncident.id == into_id))).scalars().first()
        if src is None or dst is None:
            return None
        if src.cluster != dst.cluster:
            raise Refused("the incidents are of different clusters")
        if dst.state != OPEN:
            raise Refused("the incident to merge into is closed")
        moved = list((await s.execute(select(AlertInboxItem).where(AlertInboxItem.incident_id == incident_id))).scalars().all())
        snap = await _snapshot(s, [r.id for r in moved], [incident_id, into_id])
        for r in moved:
            r.incident_id = into_id
        src.state, src.resolved_at, src.updated_at = RESOLVED, now, now
        dst.updated_at = now
        await s.commit()
        return dst, {"op": "merge", "incident_id": incident_id, "into": into_id, "alerts": len(moved)}, snap


# ---------- the incident's investigation ----------

def fingerprint_of(incident_id: str) -> str:
    return INVESTIGATION_PREFIX + incident_id


def is_incident_investigation(inv) -> bool:
    return (getattr(inv, "fingerprint", "") or "").startswith(INVESTIGATION_PREFIX)


async def investigation_of(db, incident_id: str) -> Optional[AlertInvestigation]:
    async with db.async_session() as s:
        q = (select(AlertInvestigation).where(AlertInvestigation.fingerprint == fingerprint_of(incident_id))
             .order_by(AlertInvestigation.received_at.desc()).limit(1))
        return (await s.execute(q)).scalars().first()


def alerts_since(inv, members: list[AlertInboxItem]) -> int:
    """How many of the incident's alerts came after its investigation started: a run reads the alerts as it starts, so its
    report says nothing of these (an alert that fired again after it is one). Both times are ai-service's."""
    return sum(1 for r in members if r.first_received_at > inv.started_at) if inv.started_at else 0


async def members_of_investigation(db, inv, limit: int = 100) -> tuple[Optional[AlertIncident], list[AlertInboxItem]]:
    """The incident an investigation is of and its alerts now (highest severity first, then first received)."""
    incident_id = inv.fingerprint[len(INVESTIGATION_PREFIX):]
    got = await get(db, incident_id)
    if got is None:
        return None, []
    incident, rows = got
    members = [r for r in rows if r.incident_state in MEMBER_STATES]
    members.sort(key=lambda r: (-severity_rank(r.severity), r.first_received_at, r.id))
    return incident, members[:limit]


async def queue_investigation(db, incident: AlertIncident, rows: list[AlertInboxItem], *, requested_by: str, now: datetime,
                              record, again: bool = False) -> tuple[Optional[str], bool]:
    """A person's "Investigate incident": (the id of the incident's investigation, False) when one is queued, running or
    done, else (a new queued row's id, True) kept only when record(id) stored its audit row ((None, False) when not).
    The incident row stays locked meanwhile, so two presses at once queue one."""
    from app.services.investigation.store import BUSY_STATUSES

    members = [r for r in rows if r.incident_state in MEMBER_STATES]
    members.sort(key=lambda r: (-severity_rank(r.severity), r.first_received_at, r.id))
    lead = members[0]
    namespaces = {r.namespace for r in members}
    async with db.async_session() as s:
        await s.execute(select(AlertIncident.id).where(AlertIncident.id == incident.id).with_for_update())
        current = (await s.execute(
            select(AlertInvestigation).where(and_(AlertInvestigation.fingerprint == fingerprint_of(incident.id)))
            .order_by(AlertInvestigation.received_at.desc()).limit(1)
        )).scalars().first()
        # `again`: a person asks for a new one after the last is done; a queued or running one still stands
        if current is not None and current.status in (("queued", "running") if again else BUSY_STATUSES):
            return current.id, False
        inv_id = f"inv-{uuid.uuid4().hex[:16]}"
        s.add(AlertInvestigation(
            id=inv_id, cluster=incident.cluster, fingerprint=fingerprint_of(incident.id), alertname=(incident.title or lead.alertname)[:200],
            severity=(lead.severity or "")[:50], namespace=(next(iter(namespaces)) if len(namespaces) == 1 else "")[:63],
            status="queued", skip_reason="", labels=dict(lead.labels or {}), annotations=dict(lead.annotations or {}),
            starts_at=min(r.starts_at for r in members), generator_url=(lead.generator_url or "")[:2000],
            alertmanager_url=(lead.alertmanager_url or "")[:2000], group_key="", received_at=now, last_seen_at=now,
            requested_by=requested_by[:320],
        ))
        await s.flush()
        if not await record(inv_id):
            await s.rollback()
            return None, False
        await s.commit()
        return inv_id, True
