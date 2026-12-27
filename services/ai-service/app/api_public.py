"""
Unauthenticated health plus the admin-only model connection test and model list.

`public_router` carries nothing but a liveness probe. Model registration is the
authenticated POST /model-configs (app.api); the connection test and the model
list live on `admin_router` because they make outbound HTTP calls to an
operator-supplied URL.
"""
import os
import re
import ssl
from typing import Any, Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Request
import httpx

from app.security import require_admin, require_auth
from app.services.ai import limits, reasoning_text
from app.services.ai.debug_dump import safe_error
from app.services import claude_code, model_config_policy
from app.services.anthropic_messages import API_VERSION as ANTHROPIC_VERSION, AnthropicMessagesClient, api_root as anthropic_root
from app.services.model_http import model_client
from app.services.tls import build_verify, ca_cert_problem

public_router = APIRouter()
admin_router = APIRouter(dependencies=[Depends(require_admin)])


@public_router.get("/health")
async def health():
    return {"status": "healthy"}


def _validate_base_url(url: str) -> None:
    """The same rule the stored configs follow (model_config_policy): public
    http(s) endpoints only, hosts resolved, metadata/private ranges refused."""
    try:
        model_config_policy.check_base_url(url)
    except model_config_policy.PolicyError as e:
        raise HTTPException(status_code=400, detail=str(e))


_REFUSAL_MESSAGE_CHARS = 300


def _provider_refusal(resp: httpx.Response, *secrets: str) -> str:
    """The status and the provider's own error message. Any other body stays out: base_url may be a service that is no model
    API, and its page would come back through this test to the screen and the audit row."""
    try:
        data = resp.json()
    except Exception:
        data = None
    if isinstance(data, list) and data:
        data = data[0]  # Gemini's OpenAI-compatible API puts its error in a list
    if isinstance(data, dict):
        err = data.get("error")
        for message in (err.get("message") if isinstance(err, dict) else err, data.get("message"), data.get("detail")):
            if isinstance(message, str) and message.strip():
                return f"HTTP {resp.status_code}: {safe_error(message, secrets)[:_REFUSAL_MESSAGE_CHARS]}"
    kind = (resp.headers.get("content-type") or "no content type").split(";")[0].strip()[:60]
    return f"HTTP {resp.status_code}: the server answered {kind}, {len(resp.content)} bytes, which is no model API's error"


_QUOTA_PASSED = "Connection successful (quota warning: free tier limit reached)"

# Every chat call sends tools (tool_choice is left to the provider's default, as the chat's retry without it does):
# a model that refuses them fails the test with the provider's message instead of passing it and failing the chat.
_TEST_TOOLS = [{"type": "function", "function": {
    "name": "noop", "description": "Not used: answer in text.",
    "parameters": {"type": "object", "properties": {"note": {"type": "string"}}}}}]
# The chat's own when the config sets none (streaming.py). A few tokens are no safe length: some OpenAI models behind a
# gateway refuse fewer than 16, and a reasoning model spends them before it answers.
_TEST_ANSWER_TOKENS = 4096
# One ask, not the SDK's three: a local model may load first, and a 429 would be waited on for up to two minutes before the
# screen heard of it. Below the gateway's 60 s.
_TEST_SECONDS = 50.0


def _test_call(options: Optional[dict]) -> dict:
    """What every chat call holds: a system message, a tool and the answer length, the config's own if it sets one."""
    return {
        "messages": [{"role": "system", "content": "This is a connection test. Answer with one word."},
                     {"role": "user", "content": "ping"}],
        "tools": _TEST_TOOLS,
        "max_tokens": limits.own_answer_tokens(options) or _TEST_ANSWER_TOKENS,
    }


_NO_ANSWER = "HTTP 200: the server gave no model's answer; check base_url"


def _passed(resp: Any, model: str, *secrets: str) -> dict:
    """Success only for an answer: a gateway may send its error, and a wrong address a page, with 200."""
    if getattr(resp, "choices", None):
        return {"success": True, "model": getattr(resp, "model", None) or model, "message": "Connection successful"}
    error = getattr(resp, "error", None)
    said = error.get("message") if isinstance(error, dict) else None
    if isinstance(said, str) and said.strip():
        return {"success": False, "message": safe_error(said, secrets)[:_REFUSAL_MESSAGE_CHARS]}
    return {"success": False, "message": _NO_ANSWER + " (an OpenAI-compatible one often ends in /v1)"}


def _failure_text(e: Exception) -> str:
    """The SDK says "Connection error." whatever failed; the name, the certificate or the port is in the error it wraps."""
    cause = e.__cause__
    return str(e) if cause is None else f"{e} {type(cause).__name__}: {cause}".rstrip(": ")


async def _test_openai_compatible(
    api_key: str,
    model: str,
    base_url: str,
    verify: Union[bool, ssl.SSLContext] = True,
    provider: str = "",
    judged: bool = True,
    options: Optional[dict] = None,
    compatible: bool = False,
    headers: Optional[dict] = None,
    answer_tokens: Optional[int] = None,
) -> dict:
    """Test OpenAI-compatible endpoints (OpenAI, Groq, DeepSeek, Mistral, etc.) — with the chat's parameter handling
    (OpenAI's max_completion_tokens, a refused parameter left out), the config's options and headers and a tool, so a model
    passes only as it chats. `compatible`: not a provider's own API (ProviderAdapter.compatible)."""
    from openai import AsyncOpenAI
    from app.services.provider_adapter import _CompletionsProxy

    client = AsyncOpenAI(
        api_key=api_key,
        base_url=base_url,
        default_headers=headers or None,
        http_client=model_client(verify, judged=judged),
        timeout=_TEST_SECONDS,
        max_retries=0,
    )
    call = _test_call(options)
    if answer_tokens:
        call["max_tokens"] = answer_tokens
    resp = await _CompletionsProxy(client.chat.completions, provider, options, base_url, compatible, client.responses).create(
        model=model, **call)
    return _passed(resp, model, api_key, *(headers or {}).values())


async def _test_anthropic(
    api_key: str,
    model: str,
    base_url: str = "https://api.anthropic.com",
    verify: Union[bool, ssl.SSLContext] = True,
    judged: bool = True,
    options: Optional[dict] = None,
    headers: Optional[dict] = None,
) -> dict:
    """Anthropic's Messages API: the request the chat's client builds (address, the config's options and headers, a tool).
    The answer is read here, so that only the provider's own error message comes back."""
    async with model_client(verify, judged=judged, timeout=_TEST_SECONDS) as client:
        chat = AnthropicMessagesClient(model=model, api_key=api_key, base_url=base_url, http_client=client,
                                       default_headers=headers, options=options)
        resp = await client.post(chat.url, headers=chat.headers, json=chat.build_request(_test_call(options)))
        if resp.status_code == 200:
            try:
                data = resp.json()
            except ValueError:
                data = None
            if not isinstance(data, dict) or not isinstance(data.get("content"), list):
                return {"success": False, "message": _NO_ANSWER}
            return {
                "success": True,
                "model": data.get("model", model),
                "message": "Connection successful",
            }
        else:
            return {"success": False, "message": _provider_refusal(resp, api_key, *(headers or {}).values())}


async def _test_azure_openai(
    provider: str,
    api_key: str,
    model: str,
    base_url: str,
    tls_verify: bool = True,
    ca_cert: Optional[str] = None,
    options: Optional[dict] = None,
    headers: Optional[dict] = None,
) -> dict:
    """Azure OpenAI (v1 API): through the same ProviderAdapter the chat uses, with the config's options, so a passing
    test means the chat reaches the deployment the same way."""
    from app.services.provider_adapter import ProviderAdapter

    adapter = ProviderAdapter(provider=provider, model=model, api_key=api_key, base_url=base_url,
                              tls_verify=tls_verify, ca_cert=ca_cert, options=options, default_headers=headers)
    adapter._openai_client.max_retries = 0
    resp = await adapter.chat.completions.create(model=model, **_test_call(options), timeout=_TEST_SECONDS)
    return _passed(resp, model, api_key, *(headers or {}).values())


async def _test_ollama(
    model: str,
    base_url: str = "http://localhost:11434",
    verify: Union[bool, ssl.SSLContext] = True,
    judged: bool = True,
    options: Optional[dict] = None,
    headers: Optional[dict] = None,
) -> dict:
    """Ollama through its OpenAI-compatible endpoint, as the chat calls it: the config's options and a tool. The answer
    stays short: a thinking model on a small machine is slow."""
    clean_base = (base_url or "http://localhost:11434").rstrip("/")
    if not clean_base.endswith("/v1"):
        clean_base += "/v1"

    try:
        # Ollama doesn't need a real key
        return await _test_openai_compatible("ollama", model, clean_base, verify, provider="ollama", judged=judged,
                                             options=options, headers=headers, answer_tokens=5)
    except Exception as e:
        if isinstance(e.__cause__, (httpx.ConnectError, httpx.ConnectTimeout)):
            why = safe_error(str(e.__cause__) or type(e.__cause__).__name__)
            return {"success": False, "message": f"Cannot reach Ollama at {clean_base}. Is Ollama running? ({why})"}
        raise


async def _extra_headers(body: dict, provider: str, base_url: str) -> dict:
    """The config's extra headers, which the chat sends with every call. Answers hide their values, so a saved config's
    (`config_id`) come back masked and are read here, for the address the config is saved with and no other."""
    headers = body.get("extra_headers") or {}
    if not isinstance(headers, dict) or not all(isinstance(v, str) for v in headers.values()):
        raise HTTPException(status_code=400, detail="extra_headers must be an object of texts")
    if model_config_policy.MASK not in headers.values():
        return headers
    from app.database import get_db_service

    config_id = body.get("config_id")
    saved = await (await get_db_service()).get_model_config(config_id) if type(config_id) is int else None
    if saved is None or (model_config_policy.provider_id(saved.provider), (saved.base_url or "").strip()) != (provider, base_url):
        raise HTTPException(status_code=400, detail="the values of extra_headers are hidden and go only to the address this "
                                                    "model is saved with: save the new address first, then test")
    stored = saved.extra_headers or {}
    return {k: stored.get(k, v) if v == model_config_policy.MASK else v for k, v in headers.items()}


@admin_router.get("/model-configs/providers")
async def provider_availability():
    """Providers this install cannot run, with why, for the model forms (admin.ai_models.*): the form greys the
    entry out and says how to turn it on instead of refusing the config only at Test or Save."""
    reason = claude_code.unavailable_reason()
    return {"providers": {claude_code.PROVIDER: {"available": reason is None, "reason": reason}}}


@admin_router.post("/model-configs/test")
async def test_model_connection(raw: Request, payload=Depends(require_auth), request: dict = None):
    """Connection test, recorded as ai.model_config.test (the server's key goes to that address)."""
    from app.services import model_config_audit

    await model_config_audit.ready_or_503("model connection test")
    body = request or {}
    try:
        out = await _test_model_connection(body)
    except HTTPException as e:
        await model_config_audit.record("ai.model_config.test", payload, raw, body.get("name"), after=body,
                                        extra={"ok": False}, result="failure", error=str(e.detail))
        raise
    ok = bool(out.get("success"))
    await model_config_audit.record("ai.model_config.test", payload, raw, body.get("name"), after=body,
                                    extra={"ok": ok}, result="success" if ok else "failure",
                                    error=None if ok else str(out.get("message") or ""))
    return out


async def _test_model_connection(request: dict) -> dict:
    """
    모델 연결 테스트 (admin.ai_models.*).
    body: { provider, model, base_url?, api_key_env?, api_key?, tls_verify?, ca_cert?, options?, extra_headers?, config_id? }
    api_key_env names an environment variable of this service (how saved
    configs reference keys); api_key is a literal for ad-hoc API use.
    """
    body = request or {}
    api_key = (body.get("api_key") or "").strip()
    api_key_env = (body.get("api_key_env") or "").strip()
    provider = (body.get("provider") or "openai").strip().lower()
    try:
        model_config_policy.check_api_key_env(api_key_env)
        model_config_policy.check_extra_headers(body.get("extra_headers"))
        model_config_policy.check_provider_fields(provider, (api_key_env,), body.get("base_url"))
    except model_config_policy.PolicyError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if provider == claude_code.PROVIDER:
        # Before the key lookup: an install without the provider says so whatever the variable holds.
        reason = claude_code.unavailable_reason()
        if reason:
            return {"success": False, "message": reason}
    if not api_key and api_key_env:
        api_key = (os.getenv(api_key_env) or "").strip()
        if not api_key:
            raise HTTPException(status_code=400, detail=f"environment variable {api_key_env} is not set in ai-service")
    model = body.get("model", "")
    # The options the config saves, which the chat sends with every call
    options = body.get("options")
    if options is not None and not isinstance(options, dict):
        raise HTTPException(status_code=400, detail="options must be an object")
    try:
        limits.check(options)  # what a save of these options would refuse, in its words
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    ca_problem = ca_cert_problem(body.get("ca_cert"))
    if ca_problem:
        raise HTTPException(status_code=400, detail=ca_problem)
    verify = build_verify(body.get("tls_verify", True), body.get("ca_cert"))
    user_base_url = (body.get("base_url") or "").strip()

    if not model:
        raise HTTPException(status_code=400, detail="model is required")
    if user_base_url:
        _validate_base_url(user_base_url)

    # Ollama는 API 키 불필요
    if provider != "ollama" and not api_key:
        raise HTTPException(status_code=400, detail="api_key_env (or api_key) is required")
    headers = await _extra_headers(body, provider, user_base_url)

    # A provider's built-in address is not held to the address rule: check_base_url does not read it either.
    judged = bool(user_base_url)
    try:
        if provider == claude_code.PROVIDER:
            return await claude_code.test_connection(model, api_key, answer_tokens=limits.own_answer_tokens(options))

        elif provider == "anthropic":
            base = user_base_url or model_config_policy.default_base_url(provider)
            return await _test_anthropic(api_key, model, base, verify, judged=judged, options=options, headers=headers)

        elif provider in model_config_policy.AZURE_PROVIDERS:
            return await _test_azure_openai(provider, api_key, model, user_base_url,
                                            body.get("tls_verify", True), body.get("ca_cert"), options=options, headers=headers)

        elif provider == "ollama":
            return await _test_ollama(model, user_base_url or model_config_policy.default_base_url(provider), verify,
                                      judged=judged, options=options, headers=headers)

        else:
            # OpenAI-compatible providers, Gemini too, as the chat calls them
            base = user_base_url or model_config_policy.default_base_url(provider)
            try:
                return await _test_openai_compatible(api_key, model, base, verify, provider=provider, judged=judged,
                                                     options=options, headers=headers,
                                                     compatible=reasoning_text.applies(provider, user_base_url))
            except Exception as e:
                # Gemini's own address over its free-tier limit: the key and the model are taken
                if provider in ("google", "gemini") and not user_base_url and getattr(e, "status_code", None) == 429:
                    return {"success": True, "model": model, "message": _QUOTA_PASSED}
                raise

    except HTTPException:
        raise
    except Exception as e:
        refused = model_config_policy.refused_address(e)
        if refused is not None:
            return {"success": False, "message": refused.detail}
        # The client's error text holds the body; a server that answered is read as the other paths read it.
        response = getattr(e, "response", None)
        if isinstance(response, httpx.Response):
            return {"success": False, "message": _provider_refusal(response, api_key, *headers.values())}
        return {"success": False, "message": safe_error(_failure_text(e), [api_key, *headers.values()])}


# What an OpenAI-compatible /models list returns besides chat models.
_NOT_CHAT = re.compile(r"embed|tts|whisper|dall-e|moderation|transcribe|image|audio|realtime|search|davinci|babbage", re.I)


async def _list_models(provider: str, api_key: str, base: str, verify: Union[bool, ssl.SSLContext], judged: bool = True) -> list[dict]:
    async with model_client(verify, judged=judged, timeout=15.0) as client:
        if provider == "anthropic":
            resp = await client.get(
                anthropic_root(base) + "/v1/models",
                params={"limit": 1000},
                headers={"x-api-key": api_key, "anthropic-version": ANTHROPIC_VERSION},
            )
            resp.raise_for_status()
            return [{"name": m["id"], "label": m.get("display_name") or m["id"]} for m in resp.json().get("data") or [] if m.get("id")]
        resp = await client.get(base.rstrip("/") + "/models", headers={"Authorization": f"Bearer {api_key or 'ollama'}"})
        resp.raise_for_status()
        names = {str(m.get("id") or "").removeprefix("models/") for m in resp.json().get("data") or []}
        return [{"name": n} for n in sorted(names) if n and not _NOT_CHAT.search(n)]


@admin_router.post("/model-configs/models")
async def list_provider_models(raw: Request, payload=Depends(require_auth), request: dict = None):
    """The provider's model list, recorded as ai.model_config.models (the server's key goes to that address)."""
    from app.services import model_config_audit

    await model_config_audit.ready_or_503("provider model list")
    body = request or {}
    try:
        out = await _list_provider_models(body)
    except HTTPException as e:
        await model_config_audit.record("ai.model_config.models", payload, raw, body.get("name"), after=body,
                                        extra={"ok": False}, result="failure", error=str(e.detail))
        raise
    ok = not out.get("error")
    await model_config_audit.record("ai.model_config.models", payload, raw, body.get("name"), after=body,
                                    extra={"ok": ok, "models": len(out.get("models") or [])},
                                    result="success" if ok else "failure", error=out.get("error"))
    return out


async def _list_provider_models(request: dict) -> dict:
    """
    The models the provider lists for this key and address, for the model
    dropdown (admin.ai_models.*). Same key and base_url rules as the connection
    test. When the provider has no list API or the call fails, the answer is
    {"models": [], "error": ...} and the form keeps its built-in list.
    body: { provider, base_url?, api_key_env?, tls_verify?, ca_cert? }
    """
    body = request or {}
    provider = (body.get("provider") or "openai").strip().lower()
    api_key_env = (body.get("api_key_env") or "").strip()
    user_base_url = (body.get("base_url") or "").strip()
    ca_problem = ca_cert_problem(body.get("ca_cert"))
    if ca_problem:
        # what the form's list line shows, as for the other reasons the list could not be read
        return {"models": [], "error": ca_problem}
    verify = build_verify(body.get("tls_verify", True), body.get("ca_cert"))
    try:
        model_config_policy.check_api_key_env(api_key_env)
    except model_config_policy.PolicyError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if provider == claude_code.PROVIDER:
        return {"models": [], "error": "Claude Code has no model list; pick one or type its name"}
    if user_base_url:
        _validate_base_url(user_base_url)
    api_key = (os.getenv(api_key_env) or "").strip() if api_key_env else ""
    if provider != "ollama" and not api_key:
        return {"models": [], "error": f"environment variable {api_key_env or '(none)'} is not set in ai-service"}

    if provider in model_config_policy.AZURE_PROVIDERS:
        return {"models": [], "error": "Azure OpenAI lists deployments, not models; type the deployment name"}
    try:
        base = user_base_url or model_config_policy.default_base_url(provider)
    except model_config_policy.PolicyError as e:
        return {"models": [], "error": str(e)}
    if provider == "ollama":
        base = base.rstrip("/")
        base = base if base.endswith("/v1") else base + "/v1"
    # The connection test's provider rule, before the key leaves: the subscription token goes to no other provider.
    try:
        model_config_policy.check_provider_fields(provider, (api_key_env,), user_base_url)
    except model_config_policy.PolicyError as e:
        raise HTTPException(status_code=400, detail=str(e))

    try:
        return {"models": await _list_models(provider, api_key, base, verify, judged=bool(user_base_url))}
    except httpx.HTTPStatusError as e:
        # the status and the provider's own message, the key masked — as the connection test says it
        return {"models": [], "error": _provider_refusal(e.response, api_key)}
    except Exception as e:
        refused = model_config_policy.refused_address(e)
        if refused is not None:
            return {"models": [], "error": refused.detail}
        if "CERTIFICATE_VERIFY_FAILED" in str(e):
            return {"models": [], "error": "the provider's TLS certificate is not trusted: add its CA (chart customCAs, or this model's CA)"}
        # the exception's words beside its name, the key masked ("ConnectError" alone named no cause)
        detail = safe_error(str(e), [api_key])[:_REFUSAL_MESSAGE_CHARS].strip()
        return {"models": [], "error": f"{type(e).__name__}: {detail}" if detail else type(e).__name__}

