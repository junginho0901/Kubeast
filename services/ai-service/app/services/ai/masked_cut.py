"""A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by."""
from __future__ import annotations

import functools
import re
from contextvars import ContextVar
from typing import Any

from app.services import redact

MASKED_HEAD_CHARS = 8000  # what of one text is masked before it is cut
_BREAKS = " \t\r\n\""
_OPEN_CHARS = 16 << 10  # how far back from a cut what it left unfinished is looked for
_PEM_END = re.compile(r"-----END [A-Z0-9 ]*-----")
_LONGEST_LIST = 4000  # the longest [...] the masking rules read as a command
_LIST_KEY = r"""(args|command)(\\{0,7})["']?[ \t]*:(?:[ \t\r\n]|\\+[rnt])*(?:\[|-[ \t])"""
# the key of a command written as a list, with its `[` or first `- ` item, also as JSON inside a string; the groups are
# the key and the backslashes before its closing quote (tool-server's commandList)
_COMMAND_LIST = re.compile(r"\b" + _LIST_KEY, re.ASCII)
_COMMAND_LIST_HERE = re.compile(_LIST_KEY)
_BETWEEN_LISTS = re.compile(r"""(?:[ \t\r\n,]|-[ \t])*["']?""")
_PART_COMMAND_KEY = re.compile(r"""command["']?[ \t]*:?[ \t\r\n]*-?\Z""")
_EMAIL_NUMBER = re.compile(r"<EMAIL_[0-9]+>")
_SEPARATORS = re.compile(r"(?:[ \t\r\n,]|\\[rnt])*")
_FLAG_SUBSTITUTION = re.compile(r"""(?:^|[ \t\n\["',])--?[A-Za-z][A-Za-z0-9-]*[ =]+\\*["'][^"'\n]*?\$\(""")
_PARENS = re.compile(r"[()]")
_PLAIN_ITEM = re.compile(r"(?:-?[0-9.]+|true|false|null|None|True|False)(?=[ \t\r\n,]|\Z)")
_FLAG_ITEM = re.compile(r"--?[A-Za-z]")
_VALUE_ENDS = " \t\r\n,;)}]\"'\\"  # what stands behind a closing quote
_QUOTES = re.compile("""["']""")
_STRING_END = re.compile(r'[\n"]')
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


def _at_break(head: str) -> str:
    """head, a text cut at its end, up to its last space or quote, with an unended private key left out; nothing where
    there is neither (tool-server's atBreak)."""
    start, ended = max(0, len(head) - _OPEN_CHARS), False
    begin = head.rfind("-----BEGIN ", start)
    if begin >= 0:
        end = _PEM_END.search(head, begin)
        if not end:
            return head[:begin]
        start, ended = end.end(), True  # the block is whole: its last line stays
    last = max(head.rfind(c, start) for c in _BREAKS)
    if last < 0:
        return head[:start] if ended else ""
    return head[:last + 1]


def _open_quotes(head: str) -> str:
    """What closes the quotes head, a text cut at its end, leaves open on its last line, the innermost first. A value
    with spaces is found by its closing quote, so a cut text is masked with these behind it (tool-server's openQuotes)."""
    start = max(0, len(head) - _OPEN_CHARS)
    start = max(start, head.rfind("\n", start) + 1)
    opened: list = []  # (backslashes, quote)
    for mark in _QUOTES.finditer(head, start):
        i, c = mark.start(), mark[0]
        if c == "'" and i > start and head[i - 1].isalnum() and i + 1 < len(head) and head[i + 1].isalnum():
            continue
        b = 0
        while i - b > start and head[i - b - 1] == "\\":
            b += 1
        j = i - b - 1
        while j >= start and head[j] in " \t":
            j -= 1
        # a quote behind `=` or `:` with a value behind it opens, also where one of its kind is open: that one was none
        opens = j >= start and head[j] in "=:" and i + 1 < len(head) and head[i + 1] not in _VALUE_ENDS
        if (b, c) in opened and not opens:
            del opened[opened.index((b, c)):]
            continue
        # a double quote of fewer backslashes ends the strings written with more; an opening quote stands behind a separator
        while c == '"' and opened and opened[-1][0] > b:
            opened.pop()
        if i - b == start or head[i - b - 1] in "=:([{, \t":
            if (b, c) in opened:
                del opened[opened.index((b, c)):]
            opened.append((b, c))
    return "".join("\\" * b + c for b, c in reversed(opened))


def _without_end(masked: str, closing: str) -> str:
    """masked, a text that was masked with closing behind it, without what is left of closing at its end."""
    for n in range(len(closing), 0, -1):
        if masked.endswith(closing[-n:]):
            return masked[:-n]
    return masked


def _backslashes(s: str, i: int) -> int:
    n = 0
    while n < i and s[i - 1 - n] == "\\":
        n += 1
    return n


def _list_end(s: str, start: int, at: int, slashes: int) -> int:
    """Where the list of the key at start, whose `[` or first `- ` ends at at, is closed; -1 where the cut left it open
    (tool-server's listEnd)."""
    if slashes:
        for mark in _STRING_END.finditer(s, at):
            if mark[0] == "\n" or _backslashes(s, mark.start()) % (slashes + 1) != slashes:
                return mark.start()
    elif s[at - 1] == "[":
        quote = ""
        for i in range(at, min(len(s), at + _LONGEST_LIST - 1)):
            c = s[i]
            if quote:
                if c in "[]":  # the rules read no list with a bracket in it
                    return -1
                if c == quote and (c == "'" or _backslashes(s, i) % 2 == 0):
                    quote = ""
            elif c in "\"'":
                quote = c
            elif c == "[":
                return -1
            elif c == "]":
                return i + 1
    else:
        line = s.rfind("\n", 0, start) + 1
        column = len(s[line:start].rstrip("\"'\\"))  # that of the key's opening quote, where it has one
        i = s.find("\n", at) + 1
        while i:
            j = i
            while j < len(s) and s[j] in " \t":
                j += 1
            if j < len(s) and s[j] not in "\r\n" and (j - i < column or (j - i == column and s[j] != "-")):
                return i
            i = s.find("\n", i) + 1
    return -1


def _command_to_come(s: str, end: int) -> bool:
    """Whether the text ends where the command of the args list closed at end would stand, or in it."""
    at = _BETWEEN_LISTS.match(s, end).end()
    if "command".startswith(s[at:at + 8]):
        return True
    key = _COMMAND_LIST_HERE.match(s, at)
    if key:
        return _list_end(s, at, key.end(), len(key[2])) < 0
    return bool(_PART_COMMAND_KEY.match(s, at))


def _open_flag_list(s: str) -> int:
    """Where the first `[` stands whose quoted items, one of them a flag, reach the end of s without a `]`; len(s) where
    there is none. Items may be quoted as JSON written inside a string (tool-server's openFlagList)."""
    known: dict = {}  # where an item may start -> what the items from there come to
    quotes: dict = {}  # (quote, backslashes) -> where the last one found stands

    def closing(at: int, b: int, c: str) -> int:
        i = quotes.get((c, b), -1)
        if i >= at:
            return i
        i = s.find(c, at)
        while i >= 0:
            n = 0
            while i - n > at and s[i - n - 1] == "\\":
                n += 1
            if n % (2 * b + 2) == b:
                break
            i = s.find(c, i + 1)
        quotes[c, b] = len(s) if i < 0 else i
        return quotes[c, b]

    start = s.find("[", max(0, len(s) - _OPEN_CHARS))
    while start >= 0:
        seen: list = []  # (where an item starts, whether it is a flag)
        end = (False, False)  # open, with a flag
        p = start + 1
        while True:
            if p in known:
                end = known[p]
                break
            at = p
            p = _SEPARATORS.match(s, p).end()
            b = 0
            while p + b < len(s) and s[p + b] == "\\":
                b += 1
            if p + b == len(s):
                end = (True, False)
                break
            c = s[p + b]
            if c in "bu" and s[p + b + 1:p + b + 2] in ("'", '"'):
                p += 1
                c = s[p + b]
            plain = _PLAIN_ITEM.match(s, p)
            if plain:
                seen.append((at, False))
                p = plain.end()
                continue
            if c not in "\"'":
                break
            item = p + b + 1
            seen.append((at, bool(_FLAG_ITEM.match(s, item))))
            i = closing(item, b, c)
            if i == len(s):
                end = (True, False)
                break
            p = i + 1
        for at, flag in reversed(seen):
            end = (end[0], end[1] or flag)
            known[at] = end
        if end == (True, True):
            return start
        start = s.find("[", start + 1)
    return len(s)


def _open_substitution(s: str) -> int:
    """Where the first flag's `$(` with no `)` behind it stands; len(s) where there is none (tool-server's
    openSubstitution)."""
    start = max(0, len(s) - _OPEN_CHARS)
    matches = list(_FLAG_SUBSTITUTION.finditer(s, start))
    if not matches:
        return len(s)
    opened: list = []  # every `(` with no `)`
    for mark in _PARENS.finditer(s, start):
        if mark[0] == "(":
            opened.append(mark.start())
        elif opened:
            opened.pop()
    unclosed = set(opened)
    return next((m.end() - len("$(") for m in matches if m.end() - 1 in unclosed), len(s))


def _before_open_list(head: str) -> str:
    """head, a text cut at its end, up to the first thing the cut left unfinished: a command list that is not closed, an
    args list with its command still to come behind it, a list of quoted items with a flag among them that is not closed
    (_open_flag_list), or a `$(` in the quoted value of a flag (_open_substitution). A value there is found only by what
    closes it (tool-server's beforeOpenList)."""
    return head[:min(_open_command_list(head), _open_flag_list(head), _open_substitution(head))]


def _open_command_list(head: str) -> int:
    """Where the key of the first command list the cut left unfinished stands; len(head) where there is none."""
    ends: dict = {}  # backslashes -> where the string of the last key of that depth ends
    for key in _COMMAND_LIST.finditer(head, max(0, len(head) - _OPEN_CHARS)):
        slashes = len(key[2])
        if slashes and key.end() <= ends.get(slashes, 0):
            continue
        end = _list_end(head, key.start(), key.end(), slashes)
        ends[slashes] = end
        if end < 0 or (not slashes and key[1] == "args" and _command_to_come(head, end)):
            return key.start()
    return len(head)


def masked_cut(text: str, limit: int) -> str:
    """text cut to `limit` characters, "…" after a cut one, with the secrets in it masked first. Where the text was cut
    before, here or by who sent it (it ends in "…"), what follows the last space or quote is left out, and so is an
    unfinished command list."""
    if len(text) <= limit:
        return text
    head = text[:MASKED_HEAD_CHARS]
    closing = ""
    cut = len(head) < len(text) or head.endswith("…")
    if cut:
        first = redact.from_env()
        first.pii = False
        head = head.removesuffix("…")
        broken = _at_break(head)
        kept = _before_open_list(broken)
        head = redact.redact_text(head if kept == broken else kept, first)[0]
        head = _before_open_list(_at_break(head))
        closing = _open_quotes(head)
    opts = redact.from_env()
    numbers = _NUMBERS.get() if opts.numbered else None
    masked = _without_end(redact.redact_text(head + closing, opts, numbers=numbers)[0], closing)
    if numbers is not None:
        numbers.keep_own()
    if opts.pii and not opts.numbered:  # an address masked here gets no number, so that one person does not get two
        masked = _EMAIL_NUMBER.sub(lambda m: m[0] if m[0] in head else "<REDACTED:email>", masked)
    return masked[:limit] + ("…" if cut or len(masked) > limit else "")


def clipped(text: str, limit: int) -> str:
    """masked_cut with no mark after it; a text within the limit is as it was."""
    return text if len(text) <= limit else masked_cut(text, limit)[:limit].removesuffix("…")
