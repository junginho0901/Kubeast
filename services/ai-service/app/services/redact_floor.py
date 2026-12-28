"""0.9.1's rules of names, and the check that keeps what they hide hidden. Go twin: services/pkg/redact/floor.go.

A text is read twice from what came in, by today's rules and by 0.9.1's, and a word of it that 0.9.1's answer does not
show is not shown. The patterns here stay as they are."""

from __future__ import annotations

import re
from bisect import bisect_left
from typing import Any, List, Optional, Tuple

from app.services.redact import (
    _ENV_LIST_YAML, _INLINE_BEFORE, _INLINE_KEY, _KEY_VALUE_LINE, _URL_MASK, _URL_STOP, Stats, _file_after_a_key,
    _inline_value_stays, _key_is_sensitive, _left_to_the_word_rule, _sub_count, _sub_on_credential_lines, _value_stays,
)

_PAIR = re.compile(r'(\\?")([A-Za-z0-9_.\-]+)(\\?"[ \t]*:[ \t]*\\?")((?:[^"\\]|\\[^"]|\\\\")*?)(\\?")')
_ENV = re.compile(r'("name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)"[ \t]*,[ \t\r\n]*"value"[ \t]*:[ \t]*")([^"]*)(")')
_ENV_CUT = re.compile(r'("name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)"[ \t]*,[ \t\r\n]*"value"[ \t]*:[ \t]*")([^"\r\n]+)()$', re.M)
_WORD = re.compile(_INLINE_BEFORE + _INLINE_KEY + r"(=)([^\s\"'\\&;,)\]}|={*%<>\[(][^\s\"'\\&;,)\]}|]*)", re.I | re.A)
_QUOTED = re.compile(_INLINE_BEFORE + _INLINE_KEY + r"([\"'\\]*[ \t]*[=:][ \t]*)(\"[^\"\r\n]*\"|'[^'\r\n]*'|\\\"[^\"\\\r\n]*\\\")", re.I | re.A)
_URL_HEAD = re.compile(r"""(?<![A-Za-z0-9+.\-])([0-9+.\-]*+)([A-Za-z][A-Za-z0-9+.\-]*+://[^:/\s@"']++:)""", re.A)


def mask_urls(text: str, stats: Stats) -> str:
    out, at, n, pos, dead = [], 0, 0, 0, -1
    while h := _URL_HEAD.search(text, pos):
        p = h.end()
        pos = h.start(2) + 1
        if p < dead:
            continue
        s = _URL_STOP.search(text, p)
        stop = s.start() if s else len(text)
        if stop == p or stop == len(text) or text[stop] != "@":
            dead = stop
            continue
        pos = stop + 1
        if text[p:stop] != _URL_MASK:
            out += (text[at:p], _URL_MASK + "@")
            at, n = pos, n + 1
    stats.add("url_credentials", n)
    return "".join(out) + text[at:]


def _pair(m: re.Match) -> str:
    key, value = m.group(2), m.group(4)
    if not _key_is_sensitive(key) or _value_stays(key, value):
        return m.group(0)
    return m.group(1) + key + m.group(3) + "<REDACTED:" + key + ">" + m.group(5)


def _env(m: re.Match) -> str:
    if not _key_is_sensitive(m.group(2)) or _value_stays(m.group(2), m.group(3)):
        return m.group(0)
    return m.group(1) + "<REDACTED:" + m.group(2) + ">" + m.group(4)


def _line(m: re.Match) -> str:
    key, value = m.group(2), m.group(4)
    if not _key_is_sensitive(key) or _value_stays(key, value) or _left_to_the_word_rule(key, m.group(0), _WORD):
        return m.group(0)
    return m.group(1) + m.group(3) + "<REDACTED:" + key + ">" + m.group(5) + m.group(6)


def _env_yaml(m: re.Match) -> str:
    if not _key_is_sensitive(m.group(2)) or _value_stays(m.group(2), m.group(4)):
        return m.group(0)
    return m.group(1) + m.group(3) + "<REDACTED:" + m.group(2) + ">" + m.group(5) + m.group(6)


def _word(m: re.Match) -> str:
    key, value = m.group(2), m.group(4)
    if _inline_value_stays(key, value) or _file_after_a_key(m.group(1), value):
        return m.group(0)
    quote = '\\"' if value[0] == "\\" else value[0] if value[0] in "\"'" else ""
    return m.group(1) + key + m.group(3) + quote + "<REDACTED:" + key.lstrip("-") + ">" + quote


def mask_names(text: str, stats: Stats) -> str:
    text = _sub_count(_PAIR, text, _pair, stats, "key_name")
    if '"name"' in text:
        text = _sub_count(_ENV, text, _env, stats, "key_name")
        text = _sub_count(_ENV_CUT, text, _env, stats, "key_name")
    text = _sub_on_credential_lines(_KEY_VALUE_LINE, ":=", text, _line, stats, "key_name")
    if "name:" in text and "value:" in text:
        text = _sub_count(_ENV_LIST_YAML, text, _env_yaml, stats, "key_name")
    text = _sub_on_credential_lines(_QUOTED, "\"'", text, _word, stats, "key_name")
    return _sub_on_credential_lines(_WORD, "=", text, _word, stats, "key_name")


# --- the check ------------------------------------------------------------------

# A mark; an escape, so a text reads the same with its line breaks spelled or not; a word; a letter outside ASCII, one
# each; a run of two or more signs, as a value may hold no word. Quotes, commas and brackets make no run.
_TOKEN = re.compile(
    r"<(?:REDACTED:[^<>\r\n]*|[A-Z]+_[0-9]+)>"
    r"|\\(?:u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|U[0-9A-Fa-f]{8}|[abefnrtv0NLP_])"
    "|([A-Za-z0-9_]+|[\u00c0-\u1fff\u2c00-\ud7ff\uf900-\uffef]|[!#$%&()*+./:;=?@^`{|}~-]{2,})"
)
_LETTER = re.compile("[\u00c0-\u1fff\u2c00-\ud7ff\uf900-\uffef]")
_MARK = "<"  # a mark among the words
_NEAR = 4096
_FAILS = 64

_Token = Tuple[int, int, str]


def _tokens(text: str) -> List[_Token]:
    """The words, marks and letters outside ASCII, which are spelled in ASCII here so that Go counts the same lengths."""
    out = []
    for m in _TOKEN.finditer(text):
        word = m.group(3)
        if word is None:
            code = m.group(1) or m.group(2)
            if code and _LETTER.match(chr(int(code, 16))):
                word = "\\%x" % int(code, 16)
            elif text[m.start()] == "<":
                word = _MARK
            else:
                continue
        elif word > "\x7f":
            word = "\\%x" % ord(word)
        out.append((m.start(), m.end(), word))
    return out


def _run(ts: List[_Token]) -> str:
    return "\n" + "\n".join([w for _, _, w in ts]) + "\n"


def _places(ts: List[_Token], source: str) -> List[Optional[int]]:
    """Where each word of an answer stands in source, the text's words with a line each; None when it is not found. An answer
    is the text with some of its words behind marks, so what stands between two marks is found again as one run."""
    at: List[Optional[int]] = [None] * len(ts)
    pos, i, n, fails, budget = 0, 0, len(ts), 0, 8 * len(source)

    def lay(first: int, last: int, p: int) -> int:
        for k in range(first, last):
            at[k] = p
            p += 1 + len(ts[k][2])
        return p

    while i < n:
        if ts[i][2] == _MARK:
            i += 1
            continue
        j = i
        while j < n and ts[j][2] != _MARK:
            j += 1
        # a word that touches a mark may be a piece of one whose rest is behind it
        first = i + (i > 0 and ts[i - 1][1] == ts[i][0])
        last = max(first, j - (j < n and ts[j][0] == ts[j - 1][1]))
        if first < last:
            run = _run(ts[first:last])
            p = -1
            if j == n and source.endswith(run) and len(source) - len(run) >= pos:
                p = len(source) - len(run)
            elif budget > 0:
                p = source.find(run, pos)
                if p == pos and i > 0:  # the mark before it stands for something: the next place, when it is near
                    p = max(p, source.find(run, pos + 1, pos + len(run) + 200))
            if p < 0:  # a word of it reads otherwise here: its halves are looked for, each near
                budget -= len(source) - pos
                todo = [(first, last)]
                while todo and fails < _FAILS:
                    x, y = todo.pop()
                    run = _run(ts[x:y])
                    p = source.find(run, pos, pos + len(run) + _NEAR)
                    if p >= 0:
                        pos = lay(x, y, p)
                    elif y - x > 1:
                        todo += [((x + y) // 2, y), (x, (x + y) // 2)]
                    else:
                        fails += 1
                i = j
                continue
            if first > i:
                start = source.rfind("\n", 0, p)
                if start >= pos and source.endswith(ts[i][2], start + 1, p):
                    at[i] = start
            pos = lay(first, last, p)
        if first <= last < j and source.startswith(ts[last][2], pos + 1):
            at[last] = pos
        i = j
    return at


def keep_hidden(text: str, now: str, floor: str) -> Tuple[str, int]:
    """now, with every word of text that floor does not show behind a mark, and how many marks that took. Where floor has one
    mark between two words it shows, now has that mark there too, from the same place to the same place."""
    if now == floor or floor == text:
        return now, 0
    a, b = _tokens(now), _tokens(floor)
    source = _run(_tokens(text))
    shown, gaps, loose, words = [], [[]], set(), set()  # the places floor shows, and its marks before, between and after them
    for i, p in enumerate(_places(b, source)):
        word = b[i][2]
        if word == _MARK:
            gaps[-1].append(i)
            continue
        words.add(word)
        if p is None:
            loose.add(word)
        else:
            shown.append(p)
            gaps.append([])
    visible, seen = set(shown), {word for _, _, word in a}
    marks = {floor[b[k][0] : b[k][1]] for gap in gaps for k in gap}
    names: dict = {}

    def says_no_value(mark: str, by: set) -> bool:
        """Whether the words of a mark's name are among by: a key glued to a value is not a name to show."""
        return all(word in by for _, _, word in _tokens(mark[10:-1]))

    out, at, n, i = [], 0, 0, 0
    opened: Optional[int] = None  # the first mark after the last word shown
    last = -1  # the gap of the last word hidden after it
    for i, p in enumerate(_places(a, source)):
        start, end, word = a[i]
        if word == _MARK:
            mark = now[start:end]
            if mark not in names:
                # cheapest first: the search in the whole text is for a name with a word floor does not show
                names[mark] = not mark.startswith("<REDACTED:") or mark in marks or says_no_value(mark, words) or mark[10:-1] not in text
            if not names[mark]:
                out += (now[at:start], "<REDACTED:value>")
                at, n = end, n + 1
            elif opened is None:
                opened = start
            continue
        if p in visible or word in loose or (p is None and word in words):
            opened, last = None, -1
            continue
        gap = bisect_left(shown, p) if p is not None else -2
        one = gap >= 0 and len(gaps[gap]) == 1
        if gap == last and (one or not _BREAK.search(now, at, start)):
            at = end
        else:
            mark = "<REDACTED:value>"
            if one:
                k = gaps[gap][0]
                if says_no_value(floor[b[k][0] : b[k][1]], seen):
                    mark = floor[b[k][0] : b[k][1]]
                if opened is not None and opened >= at:
                    start = opened
                before, head = floor[b[k - 1][1] if k else 0 : b[k][0]], max(at, _end_before(a, i, start))
                if now.startswith(before, head) and head + len(before) < start:
                    start = head + len(before)
            out += (now[at:start], mark)
            at, n, last = end, n + 1, gap
        if one:  # what stands between the value's last word and what floor has after its mark
            k = gaps[gap][0]
            after = floor[b[k][1] : b[k + 1][0] if k + 1 < len(b) else len(floor)]
            stop = (a[i + 1][0] if i + 1 < len(a) else len(now)) - len(after)
            if stop > at and now.startswith(after, stop):
                at = stop
    return "".join(out) + now[at:], n


def _end_before(ts: List[_Token], i: int, start: int) -> int:
    """Where the last of ts before the i-th that ends at or before start does."""
    while i > 0 and ts[i - 1][1] > start:
        i -= 1
    return ts[i - 1][1] if i else 0


_BREAK = re.compile("[\r\n\"'\\\\<>]")


def keep_hidden_in(value: Any, now: Any, floor: Any) -> Tuple[Any, int]:
    """keep_hidden for a decoded value: now changes in place."""
    if isinstance(now, str):
        return keep_hidden(value, now, floor) if isinstance(value, str) and isinstance(floor, str) else (now, 0)
    if isinstance(floor, str):
        return floor, 1
    n = 0
    if isinstance(now, (dict, list)):
        for k in now if isinstance(now, dict) else range(len(now)):
            now[k], more = keep_hidden_in(value[k], now[k], floor[k])
            n += more
    return now, n


def copy_of(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: copy_of(v) for k, v in value.items()}
    return [copy_of(v) for v in value] if isinstance(value, list) else value
