"""POST /internal/alerts/engine?cluster=<id> — the alerts of Kubeast's own alert engine (alerting.mode c).

A call between the services: the gateway sends nothing under /internal here, and the caller shows INTERNAL_API_TOKEN.
The body is an Alertmanager webhook message (version 4) and goes the same way as one (webhook.gate_and_queue), stored
with source "engine", which no other route writes. The engine's alerts take at most half of the automatic
investigations' hourly cap and daily token budget, since whoever writes a rule can make them.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import ValidationError

from app.database import get_db_service, utcnow
from app.security import marked_token_hop_allowed
from app.services.investigation import settings as inv_settings
from app.services.investigation import store, webhook

log = logging.getLogger(__name__)

router = APIRouter()


@router.post("/engine")
async def engine_alerts(request: Request, cluster: str = Query("", max_length=128)) -> dict[str, Any]:
    if not marked_token_hop_allowed(request):
        raise HTTPException(status_code=401, detail="invalid internal token")
    cfg = inv_settings.load()
    if not cfg.enabled:
        raise HTTPException(status_code=404, detail="alert investigation is off (features.alertInvestigation.enabled)")
    cluster = cluster.strip()
    if not cluster:
        raise HTTPException(status_code=400, detail="cluster query parameter is required")
    try:
        msg = webhook.AmWebhook.model_validate(await request.json())
    except (ValidationError, ValueError) as e:
        raise HTTPException(status_code=400, detail="not an Alertmanager webhook message") from e
    db = await get_db_service()
    if not await store.cluster_exists(db, cluster):
        raise HTTPException(status_code=404, detail="unknown cluster")
    counts = await webhook.gate_and_queue(db, cfg, cluster, msg, utcnow(), source=webhook.ENGINE_SOURCE)
    if counts["accepted"]:
        webhook.wake.set()
    log.info("alert engine: cluster=%s %s", cluster, counts)
    return counts
