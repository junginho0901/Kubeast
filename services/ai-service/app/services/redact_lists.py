"""A command written as a list: command: ["mysql"] with args: ["-pX"], `- --password` with `- x` on the next line. The
value of a flag is the item behind it. Go twin: services/pkg/redact/lists.go; both run tests/fixtures/redact_list_cases.json.
"""
from __future__ import annotations

import re

from app.services.redact import Stats, _inline_value_stays
from app.services.redact_written import _PORTS, _PROGRAM, _STATES, _family, _header_line, _password

_LIST_FLAG = re.compile(
    r"--[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key|requirepass|masterauth)",
    re.I | re.A,
)


def programs_of(items: list) -> set:
    """The programs a command's arguments name."""
    found = set()
    for i, item in enumerate(items):
        name = item.rsplit("/", 1)[-1]
        if name == "login" and i and items[i - 1].rsplit("/", 1)[-1] in ("docker", "podman", "registry"):
            found.add("login")
        elif _PROGRAM.fullmatch(name):
            found.add(_family(name))
    return found


def _list_value(key: str, value: str) -> bool:
    if not value or "\n" in value or value.startswith(("-", "$", "<", "[", "{", "/", "./", "~/", "@")):
        return False
    if value.lower() in _STATES:
        return False
    # redis names them for what they are; the rules for a name ending in "pass" would read a result
    return key.lower().endswith(("requirepass", "masterauth")) or not _inline_value_stays(key, value)


def mask_arguments(items: list, programs: set, stats: Stats) -> list:
    """A command's arguments one for one: the value of a password flag is the argument behind it."""
    out = list(items)
    for i, item in enumerate(items):
        before = items[i - 1] if i else ""
        new = item
        if _LIST_FLAG.fullmatch(before):
            if _list_value(before.lstrip("-"), item):
                new = "<REDACTED:" + before.lstrip("-") + ">"
        elif before in ("-H", "--header"):
            new = _header_line(item, stats)
        elif "curl" in programs and (before in ("-u", "--user", "--proxy-user") or item.startswith(("-u", "--user=", "--proxy-user="))):
            head, colon, password = item.partition(":")
            if colon and password and _password(password):
                new = head + ":<REDACTED:password>"
        elif "mysql" in programs and item.startswith("-p") and len(item) > 2:
            if _password(item[2:]) and not _PORTS.fullmatch(item[2:]):
                new = "-p<REDACTED:password>"
        elif (before == "-p" and programs & {"sshpass", "login"}) or (before == "-a" and "redis-cli" in programs):
            if item and _password(item):
                new = "<REDACTED:password>"
        if new != item:
            out[i] = new
            stats.add("key_name", 1)
    return out


_FLOW_LIST = re.compile(r"\[[^\[\]]{0,4000}+\]")
_FLOW_ITEM = re.compile(r""""((?:[^"\\\n]|\\.)*+)"|'([^'\n]*+)'""")
_ARGS_KEY = re.compile(r"""\bargs\\?["']?[ \t]*:[ \t\r\n]*$""")


def _mask_flow_lists(text: str, stats: Stats) -> str:
    """["--password", "x"]. An args list takes the programs its command list named."""
    named: set = set()

    def _sub(m: re.Match) -> str:
        nonlocal named
        body = m.group(0)
        found = list(_FLOW_ITEM.finditer(body))
        if not found:
            return body
        items = [f.group(1) if f.group(1) is not None else f.group(2) for f in found]
        programs = programs_of(items)
        if _ARGS_KEY.search(text, max(0, m.start() - 24), m.start()):
            programs |= named
        named = programs
        new = mask_arguments(items, programs, stats)
        for f, old, value in zip(reversed(found), reversed(items), reversed(new)):
            if value != old:
                group = 1 if f.group(1) is not None else 2
                body = body[:f.start(group)] + value + body[f.end(group):]
        return body

    return _FLOW_LIST.sub(_sub, text)


# One item of a block list: a word, or anything in quotes. Prose in a markdown list has spaces.
_BLOCK_ITEM = re.compile(r"""^([ \t]*+-[ \t]++)(?:"((?:[^"\\]|\\.)*+)"|'([^']*+)'|([^ \t\r\n"'#{\[][^ \t\r\n]*+))([ \t]*+\r?)$""")


def _mask_block_lists(text: str, stats: Stats) -> str:
    """The same list with one item a line."""
    lines = text.split("\n")
    named: set = set()
    i = 0
    while i < len(lines):
        m = _BLOCK_ITEM.match(lines[i])
        if not m:
            if lines[i].strip() not in ("args:", "- args:", "command:", "- command:"):
                named = set()
            i += 1
            continue
        found = []
        while m and (not found or len(m.group(1)) == len(found[0].group(1))):
            found.append(m)
            m = _BLOCK_ITEM.match(lines[i + len(found)]) if i + len(found) < len(lines) else None
        groups = [next(g for g in (2, 3, 4) if f.group(g) is not None) for f in found]
        items = [f.group(g) for f, g in zip(found, groups)]
        named = named | programs_of(items)
        for j, (f, g, old, value) in enumerate(zip(found, groups, items, mask_arguments(items, named, stats))):
            if value != old:
                lines[i + j] = f.string[:f.start(g)] + value + f.string[f.end(g):]
        i += len(found)
    return "\n".join(lines)


def mask_command_members(value: dict, stats: Stats) -> None:
    """The command and args of a decoded container, read together."""
    lists = {k: value[k] for k in ("command", "args")
             if isinstance(value.get(k), list) and all(isinstance(a, str) for a in value[k])}
    if lists:
        programs = set().union(*(programs_of(items) for items in lists.values()))
        for k, items in lists.items():
            value[k] = mask_arguments(items, programs, stats)


def mask_lists(text: str, stats: Stats) -> str:
    if "[" in text and ("\"-" in text or "'-" in text):
        text = _mask_flow_lists(text, stats)
    if "- -" in text or "- \"-" in text or "- '-" in text:
        text = _mask_block_lists(text, stats)
    return text
