"""/api/v1/ai/model-configs/{config_id}/fallbacks — the configs tried, in order, when a config's provider fails
(app/services/ai/model_fallback.py).

Who: whoever manages the AI models (admin.ai_models.*). A change is an ai.model_config.fallbacks row, refusals too, and is
made only when that row can be stored. Other replicas follow within the 30 s their configs are cached. The list may
name only enabled configs that can run (the address rule and the key rule a config is held to), never the config itself,
each once, at most model_fallback.MAX_LIST."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, StrictInt

from app import api
from app.database import get_db_service
from app.security import TokenPayload, require_admin
from app.services import model_config_audit, model_uses
from app.services.ai import model_fallback

router = APIRouter()


class FallbacksIn(BaseModel):
    # required; an empty list takes the list away, and the config fails as it did before
    fallback_ids: list[Annotated[StrictInt, Field(ge=1, le=2_147_483_647)]] = Field(max_length=model_fallback.MAX_LIST)


async def _checked(db, config_id: int, fallback_ids: list[int]) -> list:
    if len(set(fallback_ids)) != len(fallback_ids):
        raise HTTPException(status_code=400, detail="a config is listed once")
    if config_id in fallback_ids:
        raise HTTPException(status_code=400, detail="a config is not its own fallback")
    chosen = []
    for fallback_id in fallback_ids:
        config = await db.get_model_config(fallback_id)
        if config is None:
            raise HTTPException(status_code=404, detail="Model config not found")
        if not config.enabled:
            raise HTTPException(status_code=400, detail=f'model config "{config.name}" is disabled')
        problem = await model_uses.problem_of(config)
        if problem:
            raise HTTPException(status_code=400, detail=problem)
        chosen.append(config)
    return chosen


@router.put("/{config_id}/fallbacks")
async def set_model_fallbacks(config_id: int, body: FallbacksIn, request: Request,
                              payload: TokenPayload = Depends(require_admin)) -> dict[str, Any]:
    await model_config_audit.ready_or_503("model fallback change")
    db = await get_db_service()
    current = await db.get_model_config(config_id)
    before = [c.name for c in await db.get_model_fallbacks(config_id)] if current is not None else []
    after: list[str] = []

    async def record(**outcome) -> None:
        await model_config_audit.record(
            "ai.model_config.fallbacks", payload, request, current.name if current is not None else str(config_id),
            extra={"config_id": config_id, "from": before, "to": after, "fallback_ids": body.fallback_ids}, **outcome)

    try:
        if current is None:
            raise HTTPException(status_code=404, detail="Model config not found")
        chosen = await _checked(db, config_id, body.fallback_ids)
        after = [c.name for c in chosen]
        if not await db.set_model_fallbacks(config_id, body.fallback_ids):
            raise HTTPException(status_code=404, detail="Model config not found")
    except HTTPException as e:
        await record(result="failure", error=str(e.detail))
        raise
    await record()
    api._invalidate_caches()
    return {"config_id": config_id, "fallback_ids": body.fallback_ids}
