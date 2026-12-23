"""
Model config resolution with in-memory caching.

Resolves the active model config from DB and caches the result for
`_CACHE_TTL` seconds so that repeated requests don't hit the database.
"""

import dataclasses
from dataclasses import dataclass
from typing import Optional, Dict, Any, Tuple
from urllib.parse import urlsplit
import logging
import os
import time
import asyncio

from app.config import settings
from app.database import get_db_service, ModelConfig
from app.services import model_config_policy
from app.services.redact import remember_secret

logger = logging.getLogger(__name__)


# ── cache settings ──────────────────────────────────────────────
_CACHE_TTL = 30  # seconds — how long to reuse a resolved config
_cache_lock = asyncio.Lock()

# ── cached state ────────────────────────────────────────────────
_cached_resolved: Optional["ResolvedModelConfig"] = None
_cached_at: float = 0.0  # time.monotonic() of last resolve

# API 키가 필수인 클라우드 프로바이더. 그 외(ollama, 셀프호스트, OpenAI-호환
# 로컬 게이트웨이 등)는 키 없이 동작할 수 있으므로 키 누락을 허용한다.
_PROVIDERS_REQUIRING_KEY = frozenset({"openai", "anthropic", "google", "gemini", "azure", "azureopenai", "claude-code"})
# The one provider whose config may fall back to OPENAI_API_KEY (_build_resolved), at OpenAI's API only (_openai_api).
_OPENAI_PROVIDER = "openai"
_OPENAI_API_HOST = "api.openai.com"


def _openai_api(base_url: Optional[str]) -> bool:
    """Whether an openai config sends to OpenAI's API: no base_url (the client's https://api.openai.com/v1), or https on
    port 443 at api.openai.com or a host under it (OpenAI's data residency hosts, such as eu.api.openai.com)."""
    url = (base_url or "").strip()
    if not url:
        return True
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    return (parts.scheme.lower() == "https" and port in (None, 443)
            and (host == _OPENAI_API_HOST or host.endswith("." + _OPENAI_API_HOST)))


class ModelConfigUnusable(ValueError):
    """The config cannot run as stored (no key in ai-service, provider fields refused): a request on it is refused with this reason."""


class NoModelConfigured(ModelConfigUnusable):
    """No config is stored and the chart's ai.* values name neither a key nor an address: nothing is sent to a provider."""


NO_MODEL_CONFIGURED = "No AI model is set up yet: an administrator adds one in Admin → AI Models"


@dataclass(frozen=True)
class ResolvedModelConfig:
    provider: str
    model: str
    base_url: Optional[str]
    api_key: str
    extra_headers: Dict[str, str]
    tls_verify: bool
    ca_cert: Optional[str] = None
    options: Optional[Dict[str, Any]] = None
    # base_url is the chart's value (no stored config), which the address rule does not read.
    installer_base_url: bool = False
    # The config's name, and the configs of its fallback list that can run (with_fallbacks), in order.
    name: str = ""
    fallbacks: Tuple["ResolvedModelConfig", ...] = ()
    # Size of the model's context window in tokens, None when not set.
    context_tokens: Optional[int] = None


def _key_variables(config: ModelConfig) -> list:
    """The key variables the config names that are allowed (model_config_policy), in the order they are read."""
    out = []
    for name in (config.api_key_env, config.api_key_secret_key):
        if not name:
            continue
        try:
            model_config_policy.check_api_key_env(name)
        except model_config_policy.PolicyError:
            # the config's id only: the name is not one ai-service takes
            logger.warning("model config %s names a disallowed key variable; ignoring it", getattr(config, "id", "?"))
            continue
        out.append(name)
    return out


def _resolve_api_key(config: ModelConfig) -> Optional[str]:
    # Keys live only in ai-service's environment; the config names the
    # variable — one of the key variables (model_config_policy), never an
    # arbitrary one such as the database URL. Checked here as well as at
    # save time so a row written before the rule cannot read other secrets.
    for name in _key_variables(config):
        value = os.getenv(name)
        if value:
            return value
    return None


_ACTIVE = "active model config"  # what a refusal calls the config it is about


def named(config: Optional[ModelConfig]) -> str:
    """A config chosen by name, in a refusal; the active one without it."""
    return f'model config "{config.name}"' if config is not None else _ACTIVE


def _build_resolved(config: Optional[ModelConfig], what: str = _ACTIVE) -> ResolvedModelConfig:
    """Build a ResolvedModelConfig from a DB ModelConfig or env fallback."""
    if not config:
        # 환경변수 fallback (DB에 모델 설정이 없을 때)
        fallback_base_url = (settings.OPENAI_BASE_URL or "").strip() or None
        if not settings.OPENAI_API_KEY and not fallback_base_url:
            # a fresh install: the request would go to OpenAI with a placeholder key (provider_adapter) and the question with it
            raise NoModelConfigured(NO_MODEL_CONFIGURED)
        remember_secret(settings.OPENAI_API_KEY)
        return ResolvedModelConfig(
            provider="openai",
            model=settings.OPENAI_MODEL,
            base_url=fallback_base_url or None,
            api_key=settings.OPENAI_API_KEY,
            extra_headers={},
            tls_verify=True,
            installer_base_url=True,
        )

    provider = (config.provider or "openai").strip().lower()
    try:
        model_config_policy.check_provider_fields(provider, (config.api_key_env, config.api_key_secret_key), config.base_url)
    except model_config_policy.PolicyError as e:
        raise ModelConfigUnusable(f"{what} is not allowed: {e}")
    own_key = _resolve_api_key(config)
    if own_key is not None:
        api_key = own_key
    elif provider == _OPENAI_PROVIDER and _openai_api(config.base_url):
        # OPENAI_API_KEY, the old single key, is OpenAI's: only an openai config sent to OpenAI's API falls back to it.
        api_key = settings.OPENAI_API_KEY
    elif provider == _OPENAI_PROVIDER:
        # An openai config with another base_url (the API or a ModelConfig can give one) gets OPENAI_API_KEY only by
        # naming it: the key variable it names must hold that endpoint's key.
        named_variables = _key_variables(config)
        if named_variables:
            raise ModelConfigUnusable(f"{what} names the key variable {named_variables[0]}, which is not set in ai-service")
        raise ModelConfigUnusable(f"{what} has a base_url that is not OpenAI's API, so it does not get OPENAI_API_KEY "
                                  "in place of its own key: name the key variable that holds that endpoint's key")
    else:
        # Another provider never gets it. One that needs a key is refused below; one that can run without (ollama,
        # custom, a name outside PROVIDERS) is called with no key, unless a key variable it names holds nothing.
        named_variables = _key_variables(config)
        if named_variables and provider not in _PROVIDERS_REQUIRING_KEY:
            raise ModelConfigUnusable(f"{what} names the key variable {named_variables[0]}, which is not set in ai-service")
        api_key = ""
    # A provider error can repeat the key; masked by value from now on (redact.remember_secret).
    remember_secret(api_key)
    # 로컬/셀프호스트(Ollama 등)는 키 없이 동작. 클라우드 프로바이더만 키 필수.
    if not api_key and provider in _PROVIDERS_REQUIRING_KEY:
        raise ModelConfigUnusable(f"API key is missing for {what} (provider={provider})")

    base_url = (config.base_url or "").strip().rstrip("/") or None
    # The key goes wherever base_url points: re-check the destination at use
    # time too (resolve_model_config caches the result, so this is not per
    # request). A row written before the rule is refused here.
    try:
        model_config_policy.check_base_url(base_url)
    except model_config_policy.PolicyError as e:
        raise model_config_policy.AddressRefused(f"{what} base_url is not allowed: {e}") from e
    # Ollama serves the OpenAI-compatible API under /v1; the connection test
    # already appends it, so the runtime client must resolve the same URL.
    if provider == "ollama" and base_url and not base_url.endswith("/v1"):
        base_url += "/v1"

    return ResolvedModelConfig(
        provider=config.provider,
        model=config.model,
        base_url=base_url,
        api_key=api_key or "",
        extra_headers=config.extra_headers or {},
        tls_verify=True if config.tls_verify is None else bool(config.tls_verify),
        ca_cert=(getattr(config, "ca_cert", None) or None),
        options=(getattr(config, "options", None) or None),
        name=getattr(config, "name", "") or "",
        context_tokens=getattr(config, "context_tokens", None),
    )


async def with_fallbacks(db, config: Optional[ModelConfig], resolved: "ResolvedModelConfig") -> "ResolvedModelConfig":
    """`resolved` with the configs of the stored config's fallback list that are enabled and can run, in the list's order;
    `resolved` itself without any (no list, none usable), which is a config with no list (model_fallback.for_resolved)."""
    if config is None:
        return resolved
    usable = []
    for fallback in await db.get_model_fallbacks(config.id):
        if not fallback.enabled:
            continue
        try:
            usable.append(_build_resolved(fallback, named(fallback)))
        except ValueError as e:  # no key in ai-service, a refused address: skipped, never another config in its place
            logger.warning("fallback config %s of %s is not usable: %s", getattr(fallback, "id", "?"), config.id,
                           getattr(e, "detail", e))
    return dataclasses.replace(resolved, fallbacks=tuple(usable)) if usable else resolved


async def resolve_model_config(config_id: Optional[int] = None) -> ResolvedModelConfig:
    """
    Resolve the active model config.

    - If ``config_id`` is provided, always queries DB (no caching).
    - Otherwise, returns the in-memory cached active config if still fresh.
    """
    global _cached_resolved, _cached_at

    # Specific config id — always query DB (admin operations)
    if config_id is not None:
        db = await get_db_service()
        config = await db.get_model_config(config_id)
        if config is None:
            raise ValueError("Model config not found")
        return await with_fallbacks(db, config, _build_resolved(config, named(config)))

    # ── cached path for active config ──
    now = time.monotonic()
    if _cached_resolved is not None and (now - _cached_at) < _CACHE_TTL:
        return _cached_resolved

    # Cache miss — resolve under lock to avoid thundering herd
    async with _cache_lock:
        # Double-check after acquiring lock
        now = time.monotonic()
        if _cached_resolved is not None and (now - _cached_at) < _CACHE_TTL:
            return _cached_resolved

        db = await get_db_service()
        config = await db.get_active_model_config()
        resolved = await with_fallbacks(db, config, _build_resolved(config))

        _cached_resolved = resolved
        _cached_at = time.monotonic()
        return resolved


_cached_economy: Optional[ResolvedModelConfig] = None
_cached_economy_found = False  # a cached "no economy config" is an answer too
_cached_economy_at = 0.0


async def resolve_economy_model_config() -> Optional[ResolvedModelConfig]:
    """The enabled economy-tier config (chat history summaries, the floating
    assistant), cached like the active one; None when there is none or it
    cannot be used (missing key, refused base_url) — callers fall back to the
    active config."""
    global _cached_economy, _cached_economy_found, _cached_economy_at
    now = time.monotonic()
    if _cached_economy_found and (now - _cached_economy_at) < _CACHE_TTL:
        return _cached_economy
    db = await get_db_service()
    config = await db.get_economy_model_config()
    resolved: Optional[ResolvedModelConfig] = None
    if config is not None:
        try:
            resolved = await with_fallbacks(db, config, _build_resolved(config))
        except ValueError as e:
            logger.warning("economy model config %s is not usable, using the active one: %s", getattr(config, "id", "?"), getattr(e, "detail", e))
    _cached_economy, _cached_economy_found, _cached_economy_at = resolved, True, time.monotonic()
    return resolved


# use → (its chosen config, None without a choice; when it was read)
_cached_uses: Dict[str, Tuple[Optional[ResolvedModelConfig], float]] = {}


async def resolve_use_model_config(use: str) -> Optional[ResolvedModelConfig]:
    """The config an administrator chose for this use (app/services/model_uses.py), cached like the active one; None
    without a choice, so the caller goes on with the config it ran on before. A chosen config that cannot run raises as
    resolve_model_config does, naming it: no other config answers in its place."""
    cached = _cached_uses.get(use)
    if cached is not None and (time.monotonic() - cached[1]) < _CACHE_TTL:
        return cached[0]
    from app.services import model_uses

    db = await get_db_service()
    config = (await model_uses.chosen(db)).get(use)
    resolved = None if config is None else await with_fallbacks(db, config, _build_resolved(config, named(config)))
    _cached_uses[use] = (resolved, time.monotonic())
    return resolved


@dataclass(frozen=True)
class UseChoice:
    """The config chosen for a use as stored (resolve_use_choice): its name, and `resolved`, or None with `problem`."""
    name: str
    resolved: Optional[ResolvedModelConfig] = None
    problem: str = ""  # "disabled", or why it cannot run as resolve_use_model_config would raise it


DISABLED = "disabled"
# use → (its stored choice, None without a row; when it was read)
_cached_use_choices: Dict[str, Tuple[Optional[UseChoice], float]] = {}


async def resolve_use_choice(use: str) -> Optional[UseChoice]:
    """The config an administrator chose for this use as stored, a disabled one too, cached like the active one: None
    without a choice. A choice that cannot run keeps its name and says why, for a use that keeps its caller's own answer
    and says so (model_uses.CAUSE_CONCLUSION) — never another config in its place."""
    cached = _cached_use_choices.get(use)
    if cached is not None and (time.monotonic() - cached[1]) < _CACHE_TTL:
        return cached[0]
    config = (await (await get_db_service()).get_model_uses()).get(use)
    if config is None:
        choice = None
    elif not config.enabled:
        choice = UseChoice(config.name, problem=DISABLED)
    else:
        try:
            choice = UseChoice(config.name, _build_resolved(config, named(config)))
        except ValueError as e:  # no key in ai-service, a refused address or provider field
            choice = UseChoice(config.name, problem=str(getattr(e, "detail", e)))
    _cached_use_choices[use] = (choice, time.monotonic())
    return choice


def invalidate_model_config_cache() -> None:
    """
    Call this after any ModelConfig CRUD operation to force the next
    resolve to re-query the database.
    """
    global _cached_resolved, _cached_at, _cached_economy, _cached_economy_found, _cached_economy_at
    _cached_resolved = None
    _cached_at = 0.0
    _cached_economy, _cached_economy_found, _cached_economy_at = None, False, 0.0
    _cached_uses.clear()
    _cached_use_choices.clear()


async def usage(db) -> Dict[int, list]:
    """What the server runs on each config now, by the rules it picks them with: the chat on the active config;
    the floating assistant and chat summaries on the economy config when it can be used, else the active one;
    alert investigations, while they are on, on the config ALERT_INVESTIGATION_MODEL names, else the one chosen for
    them, else the active one. "Investigate now", the Optimization screen and, while ai.causeMode is on, the cause
    conclusion are named only on a config chosen for them (app/services/model_uses.py): without a choice they run with the
    webhook's investigations, with the chat and with the model that read."""
    from app.services import model_uses
    from app.services.ai import cause_mode
    from app.services.investigation import settings as inv_settings
    from app.services.investigation import store as inv_store

    out: Dict[int, list] = {}

    def add(config: Optional[ModelConfig], use: str) -> None:
        if config is not None:
            out.setdefault(config.id, []).append(use)

    active = await db.get_active_model_config()
    economy = await db.get_economy_model_config()
    if economy is not None:
        try:
            _build_resolved(economy)
        except ValueError:
            economy = None
    add(active, "chat")
    add(economy or active, "floating")
    add(economy or active, "summary")
    choices = await model_uses.chosen(db)
    inv = inv_settings.load()
    if inv.enabled:
        investigation = model_uses.for_investigation(choices, inv, manual=False) or active
        if inv.model:
            config_id = await inv_store.model_config_id(db, inv.model)
            investigation = await db.get_model_config(config_id) if config_id is not None else None
        add(investigation, "investigation")
        if inv.manual:
            add(choices.get(model_uses.INVESTIGATE_NOW), "investigate_now")
    add(choices.get(model_uses.OPTIMIZATION), "optimization")
    if cause_mode.on() and not model_uses.refused_for(model_uses.CAUSE_CONCLUSION, choices.get(model_uses.CAUSE_CONCLUSION)):
        add(choices.get(model_uses.CAUSE_CONCLUSION), "cause_conclusion")
    return out
