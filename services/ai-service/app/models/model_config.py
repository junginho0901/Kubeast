from datetime import datetime
from typing import Optional, Dict, Any, Literal
from pydantic import BaseModel, Field, ConfigDict, field_serializer, field_validator, model_validator


# API keys are never stored in the database. ai-service reads the key from
# its own environment (Helm values ai.*ApiKey / an ExternalSecret mounted as
# env) and the config only names the variable.
API_KEY_NOT_STORED = (
    "api_key is not stored; provide the key to ai-service as an environment "
    "variable and set api_key_env to its name"
)


def _reject_plaintext_key(values):
    if isinstance(values, dict) and values.get("api_key"):
        raise ValueError(API_KEY_NOT_STORED)
    return values


def _check_limits(options):
    from app.services.ai import limits

    limits.check(options)
    return options


# A name a person reads: up to 100 characters, as auth-service holds a role's, a team's and a cluster's (nameMax), in its
# words.
NAME_MAX = 100
# The largest context window a config may name (tokens); the column is a 32-bit integer.
CONTEXT_TOKENS_MAX = 100_000_000


def _check_name(name):
    if name is not None and len(name) > NAME_MAX:
        raise ValueError(f"name: up to {NAME_MAX} characters")
    return name


def _check_ca_cert(ca_cert):
    from app.services.tls import ca_cert_problem

    problem = ca_cert_problem(ca_cert)
    if problem:
        raise ValueError(problem)
    return ca_cert


class ModelConfigCreate(BaseModel):
    name: str = Field(..., min_length=1)
    provider: str = "openai"
    model: str = Field(..., min_length=1)
    base_url: Optional[str] = None

    api_key_env: Optional[str] = None      # env var name holding the key

    # Legacy — kept for backward compat (env var name as well)
    api_key_secret_name: Optional[str] = None
    api_key_secret_key: Optional[str] = None

    extra_headers: Dict[str, str] = Field(default_factory=dict)
    tls_verify: bool = True
    # 자체 서명 CA 인증서(PEM). 셀프호스트 HTTPS 엔드포인트용.
    ca_cert: Optional[str] = None
    # 생성 옵션(temperature, top_p, seed, num_ctx ...) — 로컬 모델 튜닝용.
    options: Optional[Dict[str, Any]] = None
    enabled: bool = True
    is_default: bool = False
    # "economy": the model chat history summaries and the floating assistant use when one is enabled
    tier: Literal["default", "economy"] = "default"
    # the model's context window in tokens; the answer's context percentage is drawn only when it is set
    context_tokens: Optional[int] = Field(default=None, ge=1, le=CONTEXT_TOKENS_MAX)

    @model_validator(mode="before")
    @classmethod
    def _no_plaintext_key(cls, values):
        return _reject_plaintext_key(values)

    @field_validator("options")
    @classmethod
    def _limits_in_range(cls, options):
        return _check_limits(options)

    @field_validator("ca_cert")
    @classmethod
    def _ca_cert_is_pem(cls, ca_cert):
        return _check_ca_cert(ca_cert)

    @field_validator("name")
    @classmethod
    def _name_fits(cls, name):
        return _check_name(name)


class ModelConfigUpdate(BaseModel):
    name: Optional[str] = None
    provider: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None

    api_key_env: Optional[str] = None

    api_key_secret_name: Optional[str] = None
    api_key_secret_key: Optional[str] = None

    extra_headers: Optional[Dict[str, str]] = None
    tls_verify: Optional[bool] = None
    ca_cert: Optional[str] = None
    options: Optional[Dict[str, Any]] = None
    enabled: Optional[bool] = None
    is_default: Optional[bool] = None
    tier: Optional[Literal["default", "economy"]] = None
    context_tokens: Optional[int] = Field(default=None, ge=1, le=CONTEXT_TOKENS_MAX)

    @model_validator(mode="before")
    @classmethod
    def _no_plaintext_key(cls, values):
        return _reject_plaintext_key(values)

    @field_validator("options")
    @classmethod
    def _limits_in_range(cls, options):
        return _check_limits(options)

    @field_validator("ca_cert")
    @classmethod
    def _ca_cert_is_pem(cls, ca_cert):
        return _check_ca_cert(ca_cert)

    @field_validator("name")
    @classmethod
    def _name_fits(cls, name):
        return _check_name(name)


class ModelConfigResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    provider: str
    model: str
    base_url: Optional[str]

    api_key_env: Optional[str]

    api_key_secret_name: Optional[str]
    api_key_secret_key: Optional[str]

    extra_headers: Dict[str, str]
    tls_verify: bool
    ca_cert: Optional[str] = None
    options: Optional[Dict[str, Any]] = None
    enabled: bool
    is_default: bool
    tier: str = "default"
    context_tokens: Optional[int] = None
    # the ids of the configs tried, in order, when this one's provider fails (api_model_fallbacks.py)
    fallbacks: list[int] = Field(default_factory=list)
    # what the server runs on this config now (model_config_service.usage): chat, floating, summary, investigation, and
    # investigate_now and optimization on a config chosen for them
    used_for: list[str] = Field(default_factory=list)

    created_at: datetime
    updated_at: datetime

    @field_serializer("extra_headers")
    def _mask_extra_headers(self, headers: Dict[str, str]) -> Dict[str, str]:
        # Header values are operator secrets as often as not: names only.
        from app.services.model_config_policy import mask_headers

        return mask_headers(headers)
