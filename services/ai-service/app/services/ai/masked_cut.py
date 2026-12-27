"""A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by."""
from __future__ import annotations

import functools
import re
from contextvars import ContextVar
from typing import Any

from app.services import redact

MASKED_HEAD_CHARS = 8000  # what of one text is masked before it is cut
_BREAKS = " \t\r\n\""
# the key of a command written as a list, with its `[` or first `- ` item, also as JSON inside a string; the group is
# the backslashes before the key's closing quote (tool-server's beforeOpenList)
_COMMAND_LIST = re.compile(r"""\b(?:args|command)(\\{0,7})["']?[ \t]*:(?:[ \t\r\n]|\\+[rnt])*(?:\[|-[ \t])""", re.ASCII)
_MARKS = re.compile(r"""\n|["'{}]""")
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


def _before_open_list(head: str) -> str:
    """head, a text cut at its end, up to the first command list of an object the cut left open: a value in such a list
    is found by the list's `]` and the command beside it. An object is closed by a line indented less than the key or,
    after a `[`, by its `}`; one written inside a string is closed where that string ends."""
    keys = list(_COMMAND_LIST.finditer(head))
    open_key, line, column, depth, quote, at = None, 0, 0, 0, "", 0
    for mark in _MARKS.finditer(head) if keys else ():
        i, c = mark.start(), mark[0]
        while at < len(keys) and keys[at].start() <= i:
            if open_key is None:
                open_key, depth, quote = keys[at], 0, ""
                # the key's column is that of its opening quote, where it has one
                column = len(head[line:open_key.start()].rstrip("\"'\\"))
            at += 1
        if c == "\n":
            line, quote = i + 1, ""
            j = line
            while j < len(head) and head[j] in " \t":
                j += 1
            if open_key and j < len(head) and head[j] not in "\r\n" and j - line < column:
                open_key = None
        elif open_key is None or i < open_key.end() or (head[open_key.end() - 1] != "[" and not open_key[1]):
            continue
        elif c == '"':
            slashes, b = len(open_key[1]), 0
            while b < i and head[i - 1 - b] == "\\":
                b += 1
            # a quote of JSON written in a string has `slashes` backslashes or more; one of fewer ends that string
            if b % (slashes + 1) != slashes:
                open_key = None
            elif b % (2 * slashes + 2) == slashes and quote != "'":
                quote = "" if quote else c
        elif open_key[1]:  # its `}` leaves the string cut, and the list in it is not read as text
            continue
        elif c == "'":
            if quote != '"':
                quote = "" if quote else c
        elif not quote:
            depth += 1 if c == "{" else -1
            if depth < 0:
                open_key = None
    if open_key is None and at < len(keys):
        open_key = keys[at]
    return head[:open_key.start()] if open_key else head


def masked_cut(text: str, limit: int) -> str:
    """text cut to `limit` characters, "…" after a cut one, with the secrets in it masked first. Where the text was cut
    before, here or by who sent it (it ends in "…"), what follows the last space or quote is left out, and so is an
    unfinished command list."""
    if len(text) <= limit:
        return text
    head = text[:MASKED_HEAD_CHARS]
    cut = len(head) < len(text) or head.endswith("…")
    if cut:
        head = head.removesuffix("…")
        head = _before_open_list(head[:max(head.rfind(c) for c in _BREAKS) + 1])
    numbers = _NUMBERS.get()
    masked = redact.redact_text(head, redact.from_env(), numbers=numbers)[0]
    if numbers is not None:
        numbers.keep_own()
    return masked[:limit] + ("…" if cut or len(masked) > limit else "")


def clipped(text: str, limit: int) -> str:
    """masked_cut with no mark after it; a text within the limit is as it was."""
    return text if len(text) <= limit else masked_cut(text, limit)[:limit].removesuffix("…")
