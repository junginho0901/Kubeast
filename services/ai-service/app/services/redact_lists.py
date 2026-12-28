"""A command written as a list: command: ["mysql"] with args: ["-pX"], `- --password` with `- x` on the next line. The
value of a flag is the item behind it. Go twin: services/pkg/redact/lists.go; both run tests/fixtures/redact_list_cases.json.
"""
from __future__ import annotations

import re

from app.services.redact import Stats
from app.services.redact_written import _PORTS, _PROGRAM, _family, _header_line, _is_value, _names_or_states, _password

_LIST_FLAG = re.compile(
    r"--(?!-*+(?:no|skip|disable|allow-empty)-)(?:[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key|requirepass|masterauth)"
    r"|(?:[A-Za-z0-9_.\-]{0,48}?[_.\-])?(?:pass|passphrase))",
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
    if not value or "\n" in value or value.startswith(("-", "@")):
        return False
    return _is_value(key, value, composed=False) and not _names_or_states(key, value)


# sshpass's flags that take no value, and those whose value is the next argument.
_SSHPASS_ALONE, _SSHPASS_VALUED = ("-e", "-v", "-V", "-h"), ("-f", "-d", "-P")


def _sshpass_flag(items: list, programs: set) -> int:
    """Where sshpass's own -p stands: before the command it runs. -1 when it has none."""
    if "sshpass" not in programs:
        return -1
    i = next((i + 1 for i, a in enumerate(items) if a.rsplit("/", 1)[-1] == "sshpass"), 0)
    while i < len(items):
        if items[i] in _SSHPASS_ALONE:
            i += 1
        elif items[i] in _SSHPASS_VALUED:
            i += 2
        else:
            return i if items[i].startswith("-p") else -1
    return -1


def mask_arguments(items: list, programs: set, stats: Stats) -> list:
    """A command's arguments one for one: the value of a password flag is the argument behind it."""
    out = list(items)
    sshpass = _sshpass_flag(items, programs)
    for i, item in enumerate(items):
        before = items[i - 1] if i else ""
        new = item
        flag, equals, value = item.partition("=")
        if equals and " " in value and _LIST_FLAG.fullmatch(flag):
            # an earlier rule may have marked the first word only
            if _list_value(flag.lstrip("-"), value) or (value.startswith("<REDACTED:") and "> " in value):
                new = flag + "=<REDACTED:" + flag.lstrip("-") + ">"
        elif _LIST_FLAG.fullmatch(before):
            if _list_value(before.lstrip("-"), item):
                new = "<REDACTED:" + before.lstrip("-") + ">"
        elif before in ("-H", "--header"):
            new = _header_line(item, stats)
        elif "curl" in programs and (_USER_ARGUMENT.fullmatch(before) or item.startswith(("-u", "--user=", "--proxy-user="))):
            head, colon, password = item.partition(":")
            if colon and password and _password(password, True):
                new = head + ":<REDACTED:password>"
        elif "mysql" in programs and item.startswith("-p") and len(item) > 2:
            if _password(item[2:], True) and not _PORTS.fullmatch(item[2:]):
                new = "-p<REDACTED:password>"
        elif i == sshpass and len(item) > 2:
            if _password(item[2:], True):
                new = "-p<REDACTED:password>"
        elif (before == "-p" and (i - 1 == sshpass or "login" in programs)) or (before == "-a" and "redis-cli" in programs):
            if item and _password(item, True):
                new = "<REDACTED:password>"
        if new != item:
            out[i] = new
            stats.add("key_name", 1)
    return out


_USER_ARGUMENT = re.compile(r"-[A-Za-z]{0,6}[uU]|--user|--proxy-user")
_FLOW_LIST = re.compile(r"\[[^\[\]]{0,4000}+\]")
# An item in quotes, escaped or not, or one bare word between the list's marks. A quote its line never closes is read past
# once: it gives no item, and no quote inside it could close either.
_FLOW_ITEM = re.compile(r"""\\"((?:[^"\\\n]|\\\\\\"|\\[^"\n])*+)\\"|\\"(?:[^"\\\n]|\\\\\\"|\\[^"\n])*+|"((?:[^"\\\n]|\\.)*+)"|'([^'\n]*+)'|(?<=[\[,])[ \t]*+([^\[\],"' \t\r\n]++)(?=[ \t]*+[,\]])|"(?:[^"'\\\n]|\\[^'\n])*+(?![^\n])""")
_ARGS_KEY = re.compile(r"""\bargs\\?["']?[ \t]*:[ \t\r\n]*$""")
# What stands between an args list and the command list of the same container, written behind it.
_THEN_COMMAND = re.compile(r"""[ \t]*+,?+[ \t\r\n]*+(?:-[ \t]++)?+\\?+["']?+command\\?+["']?+[ \t]*+:[ \t\r\n]*+""")


def _flow_items(body: str) -> list:
    """(start, end, text) of each item of a [...]."""
    return [(m.start(m.lastindex), m.end(m.lastindex), m.group(m.lastindex)) for m in _FLOW_ITEM.finditer(body) if m.lastindex]


def _command_behind(text: str, at: int) -> set:
    """The programs of the command list written right behind the args list that ends at text[at]."""
    between = _THEN_COMMAND.match(text, at)
    command = between and _FLOW_LIST.match(text, between.end())
    return programs_of([item for _, _, item in _flow_items(command.group(0))]) if command else set()


def _mask_flow_lists(text: str, stats: Stats) -> str:
    """["--password", "x"]. An args list takes the programs of its command list, before or behind it."""
    named: set = set()
    last = 0

    def _sub(m: re.Match) -> str:
        nonlocal named, last
        body = m.group(0)
        found = _flow_items(body)
        if not found:
            return body
        items = [item for _, _, item in found]
        programs = programs_of(items)
        if _ARGS_KEY.search(text, max(0, m.start() - 24), m.start()):
            if "\n---" not in text[last:m.start()]:
                programs |= named
            programs |= _command_behind(text, m.end())
        named, last = programs, m.end()
        for (start, end, old), value in zip(reversed(found), reversed(mask_arguments(items, programs, stats))):
            if value != old:
                body = body[:start] + value + body[end:]
        return body

    return _FLOW_LIST.sub(_sub, text)


# One item of a block list: a word, or anything in quotes. Prose in a markdown list has spaces.
_BLOCK_ITEM = re.compile(r"""^([ \t]*+-[ \t]++)(?:"((?:[^"\\]|\\.)*+)"|'([^']*+)'|([^ \t\r\n"'#{\[][^ \t\r\n]*+))([ \t]*+\r?)$""")


def _block_at(lines: list, i: int) -> list:
    """The items of the block list that starts on line i: their matches, all at one indent."""
    found: list = []
    m = _BLOCK_ITEM.match(lines[i]) if i < len(lines) else None
    # a bare word ending in a colon is a key of the next object, not an item
    while m and not (m.group(4) or "").endswith(":") and (not found or len(m.group(1)) == len(found[0].group(1))):
        found.append(m)
        m = _BLOCK_ITEM.match(lines[i + len(found)]) if i + len(found) < len(lines) else None
    return found


def _items_of(found: list) -> list:
    """(group, text) of each block item."""
    groups = [next(g for g in (2, 3, 4) if f.group(g) is not None) for f in found]
    return [(g, f.group(g)) for f, g in zip(found, groups)]


def _command_below(lines: list, i: int) -> set:
    """The programs of the `command:` that follows the args block which ends before line i."""
    if i >= len(lines):
        return set()
    head = lines[i].strip().removeprefix("- ").strip()
    if head == "command:":
        return programs_of([item for _, item in _items_of(_block_at(lines, i + 1))])
    if head.startswith("command:"):
        flow = _FLOW_LIST.search(head)
        return programs_of([item for _, _, item in _flow_items(flow.group(0))]) if flow else set()
    return set()


def _mask_block_lists(text: str, stats: Stats) -> str:
    """The same list with one item a line."""
    lines = text.split("\n")
    named: set = set()
    i = 0
    args = False
    while i < len(lines):
        found = _block_at(lines, i)
        if not found:
            head = lines[i].strip().removeprefix("- ").strip()
            if head not in ("args:", "command:"):
                named = set()
            args = head == "args:"
            i += 1
            continue
        pairs = _items_of(found)
        items = [item for _, item in pairs]
        named = named | programs_of(items)
        if args:
            named |= _command_below(lines, i + len(found))
        for j, (f, (g, old), value) in enumerate(zip(found, pairs, mask_arguments(items, named, stats))):
            if value != old:
                lines[i + j] = f.string[:f.start(g)] + value + f.string[f.end(g):]
        i += len(found)
        args = False
    return "\n".join(lines)


def mask_command_members(value: dict, stats: Stats) -> None:
    """The command and args of a decoded container, read together."""
    lists = {k: value[k] for k in ("command", "args")
             if isinstance(value.get(k), list) and all(isinstance(a, str) for a in value[k])}
    if lists:
        programs = set().union(*(programs_of(items) for items in lists.values()))
        for k, items in lists.items():
            value[k] = mask_arguments(items, programs, stats)


def mask_list_items(items: list, stats: Stats) -> None:
    """A decoded list of strings, read as arguments."""
    if all(isinstance(a, str) for a in items) and any(a.startswith("-") for a in items):
        items[:] = mask_arguments(items, programs_of(items), stats)


def mask_lists(text: str, stats: Stats) -> str:
    if "[" in text and any(mark in text for mark in ("\"-", "'-", "[-", ", -", ",-")):
        text = _mask_flow_lists(text, stats)
    if "- -" in text or "- \"-" in text or "- '-" in text:
        text = _mask_block_lists(text, stats)
    return text
