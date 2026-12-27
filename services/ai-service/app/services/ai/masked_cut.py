"""A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by."""
from __future__ import annotations

import functools
from contextvars import ContextVar
from typing import Any

from app.services import redact

MASKED_HEAD_CHARS = 8000  # what of one text is masked before it is cut
_BREAKS = " \t\r\n\""
# the number table of the answer being made, so that one person keeps one number and two keep two
_NUMBERS: ContextVar[Any] = ContextVar("masked_cut_numbers", default=None)


def numbered(run):
    """run, whose `numbers` (a new table where it gets none) also number what masked_cut masks inside it."""
    @functools.wraps(run)
    async def wrapped(*args, **kwargs):
        kwargs["numbers"] = kwargs.get("numbers") or redact.Numbers()
        token = _NUMBERS.set(kwargs["numbers"])
        try:
            return await run(*args, **kwargs)
        finally:
            _NUMBERS.reset(token)
    return wrapped


def masked_cut(text: str, limit: int) -> str:
    """text cut to `limit` characters, "…" after a cut one, with the secrets in it masked first. Where the text was cut
    before, here or by who sent it (it ends in "…"), what follows the last space or quote is left out."""
    if len(text) <= limit:
        return text
    head = text[:MASKED_HEAD_CHARS]
    cut = len(head) < len(text) or head.endswith("…")
    if cut:
        head = head.removesuffix("…")
        head = head[:max(head.rfind(c) for c in _BREAKS) + 1]
    numbers = _NUMBERS.get()
    masked = redact.redact_text(head, redact.from_env(), numbers=numbers)[0]
    if numbers is not None:
        numbers.keep_own()
    return masked[:limit] + ("…" if cut or len(masked) > limit else "")


def clipped(text: str, limit: int) -> str:
    """masked_cut with no mark after it; a text within the limit is as it was."""
    return text if len(text) <= limit else masked_cut(text, limit)[:limit].removesuffix("…")
