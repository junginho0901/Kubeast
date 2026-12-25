"""POST /api/v1/alerts/webhook?cluster=<id> — Alertmanager's webhook receiver (payload version 4).

Not behind the signed-in-user dependency: Alertmanager sends Authorization:
Bearer <token> (http_config.authorization), either ALERT_WEBHOOK_TOKEN or the
cluster's own token made from it (cluster_token), which posts for that cluster
only. Every alert of the message, firing or resolved, goes into the alert inbox
(inbox.py). With
automatic investigations on (features.alertInvestigation.automatic), each
firing alert then passes the severity filter, then folds into a recent row of
the same cluster + fingerprint (Alertmanager repeats a firing group every
repeat_interval), or is skipped by the per-message investigation cap, the
hourly cap, the daily token budget or a provider pause, or is queued for the
worker. That decision holds the alert's inbox row lock (store.alert_locked),
so copies of one alert arriving at once, on any replica, queue one row, and
while the hourly cap is on its count and the row it allows hold one more lock
(store.hourly_cap_locked), so different alerts arriving at once on several
replicas queue no more than the cap. On PostgreSQL the decision reads and
writes through the session holding those locks (held=), one connection per
delivery however long it waits. The answer comes at once; the
investigation runs later.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
import logging
import re
from datetime import UTC, datetime, timedelta
from typing import Any, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field, ValidationError

from app.database import get_db_service, utcnow
from app.services.audit_writer import write_audit
from app.services.investigation import settings as inv_settings
from app.services.investigation import inbox, incidents, outcomes, skip_reasons, store

log = logging.getLogger(__name__)

router = APIRouter()

# New investigations one message queues; the alerts past it are stored and skipped (a resend tries them again).
MAX_INVESTIGATIONS_PER_MESSAGE = 100
# alert_inbox.source of what Kubeast's own alert engine sends (api_alert_engine.py).
ENGINE_SOURCE = "engine"
# The annotation the engine puts on what it hands to an Alertmanager (k8s-service alertengine).
ENGINE_ANNOTATION = "kubeast_fingerprint"
# Set by the webhook after queueing, so the worker does not wait for its next poll.
wake = asyncio.Event()


class AmAlert(BaseModel):
    status: str = ""
    labels: dict[str, str] = Field(default_factory=dict)
    annotations: dict[str, str] = Field(default_factory=dict)
    startsAt: Optional[str] = None
    endsAt: Optional[str] = None
    generatorURL: str = ""
    fingerprint: str = ""


class AmWebhook(BaseModel):
    version: str = ""
    groupKey: str = ""
    status: str = ""
    receiver: str = ""
    externalURL: str = ""
    alerts: list[AmAlert] = Field(default_factory=list)


def bearer_matches(authorization: Optional[str], token: str) -> bool:
    if not token or not authorization:
        return False
    scheme, _, value = authorization.partition(" ")
    if scheme.lower() != "bearer":
        return False
    return hmac.compare_digest(value.strip().encode(), token.encode())


def cluster_token(token: str, cluster: str) -> str:
    """One cluster's webhook token: HMAC-SHA256 of its ID under the shared token, in hex. Nothing new to store, and the
    shared token cannot be worked out from it, so a cluster's Alertmanager config is good for that cluster only."""
    return hmac.new(token.encode(), cluster.encode(), hashlib.sha256).hexdigest()


def fingerprint_of(alert: AmAlert) -> str:
    """Alertmanager always sends one; a hand-made message may not."""
    if alert.fingerprint:
        return alert.fingerprint[:64]
    raw = json.dumps(sorted(alert.labels.items()), separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def parse_time(value: Optional[str]) -> Optional[datetime]:
    """An RFC 3339 time as the naive UTC the columns keep (an offset converted, nanoseconds cut to microseconds, no
    offset read as UTC); None when missing, Go's zero time or unreadable."""
    if not value or value.startswith("0001-"):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(UTC).replace(tzinfo=None) if parsed.tzinfo else parsed
    except (ValueError, OverflowError):
        return None


def stored_address(value: str) -> str:
    """An alert's generatorURL or the message's externalURL as the inbox and the investigations keep it: the text, without
    the spaces around it, when it is an absolute http or https URL with a host and no space or control character in it;
    otherwise "". The screens link only such an address too (frontend utils/safeHttpHref), and both are held to
    frontend/src/utils/safeHttpHref.cases.json; rows stored before keep what they hold."""
    text = (value or "").strip()
    if not text or any(ch <= " " or ch == "\x7f" for ch in text):
        return ""
    try:
        parts = urlsplit(text)
        parts.port  # a port that is not a number from 0 to 65535 raises ValueError, as the browser refuses it
    except ValueError:
        return ""
    return text if parts.scheme in ("http", "https") and parts.hostname else ""


_SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.-]{0,31}")


def scheme_of(value: str) -> str:
    """What the log says of an address it did not keep: its scheme, or "none" when it names none."""
    scheme, colon, _ = (value or "").strip().partition(":")
    return scheme.lower() if colon and _SCHEME.fullmatch(scheme) else "none"


async def gate_and_queue(
    db, cfg: inv_settings.InvestigationSettings, cluster: str, msg: AmWebhook, now: datetime, *, source: str = "webhook",
) -> dict[str, int]:
    """Each alert lands in exactly one of resolved, automatic_off, filtered, duplicate, capped, skipped and accepted;
    all are stored but the engine's own coming back from an Alertmanager, which count as duplicate."""
    counts = {"accepted": 0, "duplicate": 0, "filtered": 0, "skipped": 0, "capped": 0, "resolved": 0, "automatic_off": 0, "stored": 0}
    engine = source == ENGINE_SOURCE
    sender = stored_address(msg.externalURL)
    dropped: dict[str, set[str]] = {}
    if msg.externalURL and not sender:
        dropped["externalURL"] = {scheme_of(msg.externalURL)}
    for alert in msg.alerts:
        link = stored_address(alert.generatorURL)
        if alert.generatorURL and not link:
            dropped.setdefault("generatorURL", set()).add(scheme_of(alert.generatorURL))
        # Kubeast's engine handed this one to an Alertmanager that sends it on to here: the engine's row is the alert's.
        # Only a stored row of the engine's counts, so the annotation alone hides nothing.
        own = alert.annotations.get(ENGINE_ANNOTATION)
        # The annotation names the cluster too: one Alertmanager may send several clusters' alerts back under one.
        sent_in, _, sent = (own or "")[:300].rpartition("/")
        if not engine and sent_in and await store.engine_sent(db, sent_in, sent):
            counts["duplicate"] += 1
            continue
        # one message of the engine holds all of a cluster's alerts: they are grouped by their names
        group_key = f"{msg.groupKey}/{alert.labels.get('alertname') or ''}" if engine else msg.groupKey
        status = (alert.status or msg.status or "").lower()
        starts_at = parse_time(alert.startsAt)
        stored = await inbox.record(
            db, cluster=cluster, fingerprint=fingerprint_of(alert), firing=status == "firing",
            starts_at=starts_at, ends_at=parse_time(alert.endsAt), labels=alert.labels,
            annotations=alert.annotations, generator_url=link, alertmanager_url=sender,
            receiver=msg.receiver, group_key=group_key, now=now, source=source,
        )
        counts["stored"] += 1
        if stored == "new" and status == "firing":
            try:  # grouping is a help to the screen: an alert it fails on stays ungrouped and goes on
                await incidents.group_new(db, cluster, fingerprint_of(alert), starts_at, now)
            except Exception:
                log.exception("alert webhook: cluster=%s grouping into an incident failed", cluster)
        if status != "firing":
            counts["resolved"] += 1
            continue
        if not cfg.automatic:  # stored for the inbox, where a person may ask for an investigation
            counts["automatic_off"] += 1
            continue
        severity = (alert.labels.get("severity") or "").strip().lower()
        if cfg.severities and severity not in cfg.severities:
            counts["filtered"] += 1
            continue
        fingerprint = fingerprint_of(alert)
        async with store.alert_locked(db, cluster, fingerprint, starts_at) as lock:
            if cfg.dedupe_hours > 0:
                recent = await store.find_recent(db, cluster, fingerprint, now - timedelta(hours=cfg.dedupe_hours), held=lock)
                if recent is not None:
                    await store.bump_repeat(db, recent.id, now, held=lock)
                    counts["duplicate"] += 1
                    continue
            # the hourly count and the row it allows decide one delivery at a time across replicas
            hourly = store.hourly_cap_locked(db, lock) if cfg.max_per_hour else contextlib.nullcontext()
            async with hourly:
                capped = counts["accepted"] >= MAX_INVESTIGATIONS_PER_MESSAGE
                if capped:
                    skip_reason = skip_reasons.investigation_cap(MAX_INVESTIGATIONS_PER_MESSAGE)
                elif cfg.max_per_hour and await store.count_since(db, store.hour_ago(now), held=lock) >= cfg.max_per_hour:
                    skip_reason = skip_reasons.hourly_cap(cfg.max_per_hour)
                elif cfg.daily_token_budget and await store.tokens_since(db, store.day_start(now), held=lock) >= cfg.daily_token_budget:
                    skip_reason = skip_reasons.daily_token_budget(cfg.daily_token_budget)
                elif engine and cfg.max_per_hour and await store.count_since(db, store.hour_ago(now), held=lock, engine=True) >= cfg.max_per_hour // 2:
                    skip_reason = skip_reasons.engine_hourly_cap(cfg.max_per_hour // 2)
                elif (engine and cfg.daily_token_budget
                        and await store.tokens_since(db, store.day_start(now), held=lock, engine=True) >= cfg.daily_token_budget // 2):
                    skip_reason = skip_reasons.engine_daily_token_budget(cfg.daily_token_budget // 2)
                else:
                    skip_reason = await store.pause_reason(db, cfg.provider_pause_minutes, now, manual=False, chart_model=cfg.model, held=lock)
                if skip_reason and cfg.dedupe_hours > 0:
                    # one skipped row per alert in the dedupe window, however many messages carry it
                    earlier = await store.find_recent_skipped(db, cluster, fingerprint, now - timedelta(hours=cfg.dedupe_hours), held=lock)
                    if earlier is not None:
                        await store.fold_skip(db, earlier.id, skip_reason, now, held=lock)
                        counts["capped" if capped else "skipped"] += 1
                        outcomes.ended(outcomes.SKIPPED)
                        continue
                await store.insert(
                    db,
                    held=lock,
                    cluster=cluster,
                    fingerprint=fingerprint,
                    alertname=(alert.labels.get("alertname") or "")[:200],
                    severity=severity[:50],
                    namespace=(alert.labels.get("namespace") or "")[:63],
                    status="skipped" if skip_reason else "queued",
                    skip_reason=skip_reason,
                    labels=dict(alert.labels),
                    annotations=dict(alert.annotations),
                    starts_at=starts_at,
                    generator_url=link[:2000],
                    alertmanager_url=sender[:2000],
                    group_key=group_key[:2000],
                    received_at=now,
                )
                counts["capped" if capped else "skipped" if skip_reason else "accepted"] += 1
                if skip_reason:
                    outcomes.ended(outcomes.SKIPPED)
    for field, schemes in sorted(dropped.items()):
        log.warning("alert webhook: cluster=%s %s stored empty: not an http or https URL with a host (scheme %s)",
                    cluster, field, ",".join(sorted(schemes)))
    return counts


@router.post("/webhook")
async def alert_webhook(
    request: Request,
    cluster: str = Query("", max_length=128),
    authorization: Optional[str] = Header(None),
) -> dict[str, Any]:
    cfg = inv_settings.load()
    if not cfg.enabled:
        raise HTTPException(status_code=404, detail="alert investigation is off (features.alertInvestigation.enabled)")
    if not cfg.webhook_token:
        raise HTTPException(status_code=503, detail="webhook token not configured (ALERT_WEBHOOK_TOKEN)")
    cluster = cluster.strip()
    shared = bearer_matches(authorization, cfg.webhook_token)
    own = bool(cluster) and bearer_matches(authorization, cluster_token(cfg.webhook_token, cluster))
    if not own and (not shared or cfg.webhook_cluster_tokens_only):
        # A machine caller, so no actor; the refused attempt is the row (an accepted call is recorded by its inbox
        # rows and investigations).
        reason = "missing token" if not authorization else "shared token refused" if shared else "token mismatch"
        await write_audit(
            action="alert.webhook.refuse", target_type="cluster", target_id=cluster or None,
            cluster=cluster or None, result="failure", error="invalid webhook token",
            after={"reason": reason},
            request_ip=request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else None),
            user_agent=request.headers.get("user-agent"), path=str(request.url.path),
        )
        raise HTTPException(status_code=401, detail="invalid webhook token")
    if not cluster:
        raise HTTPException(status_code=400, detail="cluster query parameter is required (?cluster=<Kubeast cluster id>)")
    try:
        msg = AmWebhook.model_validate(await request.json())
    except (ValidationError, ValueError) as e:
        raise HTTPException(status_code=400, detail=f"not an Alertmanager webhook message: {str(e)[:200]}") from e
    db = await get_db_service()
    if not await store.cluster_exists(db, cluster):
        raise HTTPException(status_code=404, detail="unknown cluster")
    counts = await gate_and_queue(db, cfg, cluster, msg, utcnow())
    if counts["accepted"]:
        wake.set()
    log.info("alert webhook: cluster=%s receiver=%s %s", cluster, msg.receiver, counts)
    return counts
