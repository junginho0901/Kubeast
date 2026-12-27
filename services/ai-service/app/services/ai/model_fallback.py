"""The next config of an administrator's list when a model's provider fails (table model_fallbacks).

A config with a list gets a client whose chat.completions.create tries the config, then each config of its list in order,
and goes on to the next one only after a refusal that passes with another provider: model_errors.FALLBACK_KINDS (rate,
unavailable, credit, auth, busy). An address refusal (nothing was sent) and any other refusal (a bad request, which the
next model refuses for the same reason) are raised as they are. A config with no list gets no client of this kind
(for_resolved returns the client it was given), so its requests are the ones it sent before the list existed.

- A stream is moved to the next config only while no chunk of it has come: a failure before the first chunk, or at
  opening, moves it; one after it is raised, so one answer is never written half by one model and half by another.
- Each model call of a turn (every call of the tool loop) is judged by itself.
- A listed Claude subscription takes no call with tools (claude_code._Completions refuses it): such a call goes to the
  next config instead.
- A config that failed rests: 30 s, doubling on each failure to 5 min, and until it rests it is left out of the order
  (every config resting: the whole order is tried). An answer ends its rest. The rest is kept in this process, so each
  replica learns it for itself.
- What moved is noted for the turn (usage.note_fallback, shown under the answer as messages.usage.fallback) and written
  as one ai.model.fallback audit row per failure, naming the two configs and the kind, never the provider's text.
- The lists are one level: a config of a list is tried with the list of no other config.
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional, Sequence

from app.services import claude_code
from app.services.ai import model_errors
from app.services.ai import usage as usage_acct

logger = logging.getLogger("kubeast.ai")

REST_FIRST = 30.0
REST_MAX = 300.0
# The most configs one list holds, as the route that sets it checks.
MAX_LIST = 5

# The clock the rests read; a test replaces it.
_clock: Callable[[], float] = time.monotonic
# label → (rests until, length of that rest, the refusal kind that began it)
_rests: dict[str, tuple[float, float, str]] = {}


def reset_rests() -> None:
    _rests.clear()


@dataclass(frozen=True)
class Target:
    label: str  # the config's name, as the screen and the audit row name it
    client: Any
    model: str
    primary: bool = False
    takes_tools: bool = True  # False: passed over for a call with tools (the config's own client is never passed over)


def _rest_for(label: str, kind: str) -> None:
    previous = _rests.get(label)
    length = REST_FIRST if previous is None else min(previous[1] * 2, REST_MAX)
    _rests[label] = (_clock() + length, length, kind)


def _resting(label: str) -> Optional[str]:
    """The kind of refusal that put the config to rest, or None while it does not."""
    entry = _rests.get(label)
    if entry is None:
        return None
    if _clock() >= entry[0]:
        # the rest is over; the length stays until an answer, so a config that fails again rests twice as long
        return None
    return entry[2] or model_errors.UNAVAILABLE


def _answered(label: str) -> None:
    _rests.pop(label, None)


async def _audit(frm: Target, to: Target, kind: str) -> None:
    try:
        from app.services.audit_writer import write_audit
        from app.services.model_config_audit import safe_text

        await write_audit(
            action="ai.model.fallback",
            target_type="model_config",
            target_id=safe_text(frm.label),
            after={"from": safe_text(frm.label), "to": safe_text(to.label), "kind": kind},
        )
    except Exception as err:  # a row that cannot be written does not take the answer with it
        logger.warning("could not write the ai.model.fallback row: %s", type(err).__name__)


class _Stream:
    """A model's stream that is moved to the next config while its first chunk has not come."""

    def __init__(self, owner: "_Completions", order: Sequence[Target], at: int, kwargs: dict, inner: Any):
        self._owner, self._order, self._at, self._kwargs, self._inner = owner, order, at, kwargs, inner
        self._started = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        while True:
            try:
                item = await self._inner.__anext__()
            except StopAsyncIteration:
                if not self._started:
                    _answered(self._order[self._at].label)
                raise
            except Exception as err:
                if self._started or not self._owner._moves(self._order, self._at, err):
                    raise
                await self._owner._moved(self._order[self._at], self._order[self._at + 1], err)
                self._at, self._inner = await self._owner._open(self._order, self._at + 1, self._kwargs)
                continue
            if not self._started:
                self._started = True
                _answered(self._order[self._at].label)
            return item

    def __getattr__(self, name):
        return getattr(self._inner, name)


class _Completions:
    def __init__(self, targets: Sequence[Target]):
        self._targets = list(targets)

    def _order(self, tools: bool = False) -> list[Target]:
        """The targets in turn: those not resting, in the list's order; all of them when every one rests. A resting
        config left out is noted for the turn as moved from. With `tools`, only the targets that take them."""
        targets = [t for t in self._targets if t.primary or t.takes_tools or not tools]
        kinds = [_resting(t.label) for t in targets]
        awake = [t for t, kind in zip(targets, kinds) if kind is None]
        if not awake:
            return targets
        for i, (t, kind) in enumerate(zip(targets, kinds)):
            if kind is not None:
                nxt = next((a for a in targets[i + 1:] if _resting(a.label) is None), awake[0])
                usage_acct.note_fallback(t.label, nxt.label, kind)
        return awake

    def _moves(self, order: Sequence[Target], at: int, err: BaseException) -> bool:
        kind = model_errors.classify(err).kind
        if kind not in model_errors.FALLBACK_KINDS:
            return False
        _rest_for(order[at].label, kind)
        return at + 1 < len(order)

    async def _moved(self, frm: Target, to: Target, err: BaseException) -> None:
        kind = model_errors.classify(err).kind
        usage_acct.note_fallback(frm.label, to.label, kind)
        await _audit(frm, to, kind)

    async def _open(self, order: Sequence[Target], start: int, kwargs: dict) -> tuple[int, Any]:
        for at in range(start, len(order)):
            target = order[at]
            call = kwargs if target.primary else {**kwargs, "model": target.model}
            try:
                out = await target.client.chat.completions.create(**call)
            except Exception as err:
                if not self._moves(order, at, err):
                    raise
                await self._moved(target, order[at + 1], err)
                continue
            return at, out
        raise RuntimeError("model fallback: no config to try")  # unreachable: the last config raises its own error

    async def create(self, **kwargs: Any):
        order = self._order(tools=bool(kwargs.get("tools")))
        at, out = await self._open(order, 0, kwargs)
        if kwargs.get("stream"):
            return _Stream(self, order, at, kwargs, out)
        _answered(order[at].label)
        return out


class _Chat:
    def __init__(self, targets: Sequence[Target]):
        self.completions = _Completions(targets)


class FallbackClient:
    """A model client that runs its config's list; everything but chat is the first config's client."""

    def __init__(self, primary: Any, targets: Sequence[Target]):
        self._primary = primary
        self.chat = _Chat(targets)

    def __getattr__(self, name):
        return getattr(self._primary, name)


def _label(resolved: Any) -> str:
    return getattr(resolved, "name", "") or f"{getattr(resolved, 'provider', '')}/{getattr(resolved, 'model', '')}"


def _adapter(resolved: Any) -> Any:
    from app.services.provider_adapter import ProviderAdapter

    return ProviderAdapter(
        provider=(resolved.provider or "openai").strip().lower(),
        model=resolved.model,
        api_key=resolved.api_key,
        base_url=(resolved.base_url or "").strip() or None,
        tls_verify=True if resolved.tls_verify is None else resolved.tls_verify,
        default_headers=resolved.extra_headers,
        ca_cert=resolved.ca_cert,
        options=resolved.options,
        installer_base_url=resolved.installer_base_url,
    )


def for_resolved(client: Any, resolved: Any) -> Any:
    """`client` itself when the config has no list, else a client that runs the config's list."""
    fallbacks = tuple(getattr(resolved, "fallbacks", ()) or ())
    if not fallbacks:
        return client
    targets = [Target(_label(resolved), client, resolved.model, primary=True)]
    targets += [Target(_label(f), _adapter(f), f.model,
                       takes_tools=(f.provider or "").strip().lower() != claude_code.PROVIDER) for f in fallbacks]
    return FallbackClient(client, targets)
