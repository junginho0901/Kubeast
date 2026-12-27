"""Credentials as prose, markdown, tables and command lines write them: a decorated or Korean name (**password**: x,
| password | x |, 비밀번호: x), a value on the line below its name, a flag followed by a space, a program's own
password flag and an Authorization header. Go twin: services/pkg/redact/written.go; both run
tests/fixtures/redact_written_cases.json.

Prose reads the same way, so a value here is one word of printable ASCII that ends where its line or cell does, and a
word that states something (required, string, Bearer) is not one.

Every pattern starts at a fixed mark and looks a bounded way around it, or reads a line once: the time grows with the
text's length.
"""
from __future__ import annotations

import re

from app.services.redact import (
    Stats, _file_after_a_key, _inline_value_stays, _INLINE_NOT_A_VALUE, _key_is_sensitive,
)

_CREDENTIAL_NAME = (
    r"(?:passwords?|passwd|pwd|secret|token|api[ _\-]?keys?|access[ _\-]?keys?|private[ _\-]?keys?|secret[ _\-]?keys?"
    r"|client[ _\-]?secret|credentials?)"
)
# The name a label ends with, with at most one word before it; group 1 is the whole name.
_ENGLISH_NAME = re.compile(
    r"(?<![A-Za-z0-9_.\-])((?:[A-Za-z0-9][A-Za-z0-9_.\-]{0,40} )?(?:[A-Za-z0-9][A-Za-z0-9_.\-]{0,40}?)?" + _CREDENTIAL_NAME + r")$",
    re.I | re.A,
)
_SPACED_NAME = re.compile(r"(?:api|access|private|secret|client) (?:keys?|secret)$", re.I | re.A)
_KOREAN_NAMES = (
    (re.compile(r"(?:비밀번호|패스워드|암호)$"), "password"),
    (re.compile(r"(?:토큰)$"), "token"),
    (re.compile(r"(?:API ?키|api ?키)$"), "api_key"),
    (re.compile(r"(?:액세스 ?키|접근 ?키)$"), "access_key"),
    (re.compile(r"(?:시크릿 ?키|비밀 ?키)$"), "secret_key"),
    (re.compile(r"(?:시크릿)$"), "secret"),
)
# Words a description or a table of fields writes where a value would stand.
_STATES = _INLINE_NOT_A_VALUE | {
    "string", "str", "int", "integer", "bool", "boolean", "object", "number", "file", "optional", "secret", "password",
    "token", "see", "n/a", "tbd",
}
_ENGLISH_ENDS = ("password", "passwords", "passwd", "pwd", "secret", "token", "key", "keys", "credential", "credentials")
_KOREAN_ENDS = ("비밀번호", "패스워드", "암호", "토큰", "키", "시크릿")
_WINDOW = 96
_MARKS = "*`~"
_SEPARATOR = re.compile(r"[:：=]")
# After the separator: what closes the name's decoration, then the value, wrapped or bare. A backslash that writes a new
# line or a quote in a JSON string ends a bare one.
_LABEL_PREFIX = re.compile(r"[*_`~]{0,3}+[ \t]{0,8}+")
_LABEL_VALUE = re.compile(
    r"""(?:(`)([^`\n]{1,256}+)`|("|')([^"'\n]{1,256}+)["']|[*_]{0,3}+((?:[!#-&(-;=?-\[\]-_a-{}~]|\\(?![nrt"\\])){1,256}+))"""
)
# What may follow the value: the end of the line, cell, sentence or string, or a note in brackets or in Korean.
_LABEL_END = re.compile(r"""[*_`~"')\]}.,;:!]{0,4}+[ \t]{0,8}+(?:$|[\r\n|(<]|\\[nrt"]|[^\x00-\x7f]|["'}\]])""")
_PLAIN_WORD = re.compile(r"[A-Z]?[a-z]+|[A-Z]+")


def _ends_there(text: str, at: int, value: str) -> bool:
    """A bare value ends its line, cell or sentence. Korean written right against a short one makes it a word: 8자."""
    if len(value) < 6 and text[at:at + 1] > "\x7f" and text[at:at + 1].isalpha():
        return False
    return bool(_LABEL_END.match(text, at))


def _is_value(key: str, value: str) -> bool:
    v = value.strip("*_`~\"'.,;:!()")
    if not v or v.startswith(("<", "http://", "https://", "/", "./", "~/")) or not v.isascii():
        return False
    return v.lower() not in _STATES and not _inline_value_stays(key, v)


def _trimmed(value: str) -> str:
    """A bare value without the sentence punctuation and decoration behind it."""
    return value.rstrip("*_`~.,;:)]}")


def _label_name(before: str, decorated_after: bool):
    """(key, Korean) for the credential name a text ends with, when it is written as these rules read it."""
    stripped = before.rstrip(" \t")
    bare = stripped.rstrip(_MARKS).rstrip("_")
    if bare.endswith(_KOREAN_ENDS):
        return next(((key, True) for pattern, key in _KOREAN_NAMES if pattern.search(bare)), None)
    if not bare[-16:].lower().endswith(_ENGLISH_ENDS):
        return None
    m = _ENGLISH_NAME.search(bare)
    if not m:
        return None
    name = m.group(1)
    start = m.start(1)
    decorated = decorated_after or bare != stripped or (start > 0 and bare[start - 1] in _MARKS) or bare[:start].endswith("__")
    spaced = _SPACED_NAME.search(name)
    if not decorated and not spaced:
        return None
    key = name.replace(" ", "_")
    return (key, False) if _key_is_sensitive(key) or key.lower().endswith(("password", "passwd", "secret", "token")) else None


def _mask_labels(text: str, stats: Stats) -> str:
    out: list = []
    written = 0
    for sep in _SEPARATOR.finditer(text):
        if sep.start() < written:
            continue
        prefix = _LABEL_PREFIX.match(text, sep.end())
        at = prefix.end()
        decorated = prefix.group().rstrip(" \t") != "" or text[at:at + 1] in ("`", "*", "_")
        before = text[max(0, sep.start() - _WINDOW):sep.start()]
        label = _label_name(before, decorated)
        if not label or (sep.group() == "=" and not label[1]):  # = after an English name is the inline rule's
            continue
        m = _LABEL_VALUE.match(text, at)
        if not m:
            continue
        key = label[0]
        group = 2 if m.group(1) else 4 if m.group(3) else 5
        value = m.group(group)
        if group == 5:
            value = _trimmed(value)
        start = m.start(group)
        end = start + len(value)
        if not _is_value(key, value) or not (group != 5 or _ends_there(text, m.end(), value)):
            continue
        out.append(text[written:start])
        out.append("<REDACTED:" + key + ">")
        written = end
        stats.add("key_name", 1)
    if not written:
        return text
    out.append(text[written:])
    return "".join(out)


def _cell_name(cell: str):
    """The key of a table cell that is a credential's name."""
    bare = cell.strip(" \t\r*`~_:")
    if len(bare) > 48:
        return None
    for pattern, key in _KOREAN_NAMES:
        if pattern.search(bare):
            return key
    m = _ENGLISH_NAME.search(bare)
    if not m or m.start(1) != 0:
        return None
    key = bare.replace(" ", "_")
    return key if _key_is_sensitive(key) else None


_DIVIDER = re.compile(r"[ \t]*\|?[ \t:]*-{3}[ \t:|\-]*\r?$")


def _mask_cell(cells: list, i: int, key: str, stats: Stats) -> bool:
    cell = cells[i]
    value = cell.strip(" \t\r*`~\"'")
    if " " in value or "\t" in value or not value or _cell_name(value) or not _is_value(key, value):
        return False
    at = cell.index(value)
    cells[i] = cell[:at] + "<REDACTED:" + key + ">" + cell[at + len(value):]
    stats.add("key_name", 1)
    return True


def _mask_tables(text: str, stats: Stats) -> str:
    """A cell next to a credential's name, and the cells under a column it heads."""
    lines = text.split("\n")
    columns: dict = {}
    for i, line in enumerate(lines):
        if not line.lstrip(" \t").startswith("|"):
            columns = {}
            continue
        if _DIVIDER.match(line):
            continue
        cells = line.split("|")
        if i + 1 < len(lines) and _DIVIDER.match(lines[i + 1]):
            columns = {j: key for j, key in ((j, _cell_name(c)) for j, c in enumerate(cells)) if key}
            continue
        changed = False
        for j in range(1, len(cells)):
            key = columns.get(j) or _cell_name(cells[j - 1])
            if key and _mask_cell(cells, j, key, stats):
                changed = True
        if changed:
            lines[i] = "|".join(cells)
    return "\n".join(lines)


_NAME_ALONE = re.compile(r"""^([ \t]*+)(?:-[ \t]++)?["']?([A-Za-z0-9_.\-]{1,64}+)["']?[ \t]*+:[ \t]*+\r?$""")
_VALUE_ALONE = re.compile(r"^([ \t]++)((?![-#*&!|>\[{<])[!-~]++)([ \t]*+\r?)$")


def _mask_next_line(text: str, stats: Stats) -> str:
    """`password:` with its one word on the line below, further in."""
    lines = text.split("\n")
    for i in range(1, len(lines)):
        if not lines[i - 1].rstrip("\r \t").endswith(":"):
            continue
        head = _NAME_ALONE.match(lines[i - 1])
        if not head or not _key_is_sensitive(head.group(2)):
            continue
        m = _VALUE_ALONE.match(lines[i])
        if not m or len(m.group(1)) <= len(head.group(1)) or m.group(2).endswith(":") or not _is_value(head.group(2), m.group(2)):
            continue
        lines[i] = m.group(1) + "<REDACTED:" + head.group(2) + ">" + m.group(3)
        stats.add("key_name", 1)
    return "\n".join(lines)


# --- command lines ---------------------------------------------------------------

_FLAG = re.compile(
    r"(?<![A-Za-z0-9_.\-])(--[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key))"
    r"""((?:[ \t]|\\\r?\n){1,16}+)(?:(\\?["'])([^"'\\\n]{1,256}+)|([^ \t\r\n"'<>|;&\\$\-][^ \t\r\n"'<>|;&\\]*+))""",
    re.I | re.A,
)


def _mask_flags(text: str, stats: Stats) -> str:
    """--password x. In a help text or a sentence a word follows too, so a word of letters alone stays."""

    def _sub(m: re.Match) -> str:
        key = m.group(1).lstrip("-")
        group = 4 if m.group(3) else 5
        value = m.group(group) if group == 4 else _trimmed(m.group(group))
        if not value or _PLAIN_WORD.fullmatch(value) or value.startswith("$") or not _is_value(key, value) \
                or _file_after_a_key("", value) or value.startswith("id="):
            return m.group(0)
        stats.add("key_name", 1)
        head = m.group(0)[:m.start(group) - m.start()]
        return head + "<REDACTED:" + key + ">" + m.group(group)[len(value):]

    return _FLAG.sub(_sub, text)


_PROGRAM = re.compile(r"(?<![A-Za-z0-9_.\-])(curl|mysql|mysqldump|mysqladmin|mariadb|mariadb-dump|sshpass|redis-cli|docker login|podman login|helm registry login)(?![A-Za-z0-9_.\-])")
_BLANK = r"(?:[ \t=]|\\\r?\n)"
# group 1 = through the colon after the user, 2 = an opening quote, 3 = the password in quotes, 4 = bare
_USER_FLAG = re.compile(
    r"""((?<=[ \t\n])(?:-[A-Za-z]{0,6}[uU]|--user|--proxy-user)""" + _BLANK + r"""{0,16}+(\\?["'])?[^ \t\r\n:"'=\\$\-][^ \t\r\n:"'\\]{0,127}+:)"""
    r"""((?(2)[^"'\\\n]{1,256}+|[^ \t\r\n"'\\]++))"""
)
_PLACED = {
    "mysql": re.compile(r"""((?<=[ \t])-p(\\?["'])?)((?(2)[^"'\\\n]{1,256}+|[^ \t\r\n"';|&\\$\-][^ \t\r\n"';|&\\]*+))"""),
    "sshpass": re.compile(r"""((?<=[ \t])-p[ \t]{0,8}+(\\?["'])?)((?(2)[^"'\\\n]{1,256}+|[^ \t\r\n"';|&\\$\-][^ \t\r\n"';|&\\]*+))"""),
    "redis-cli": re.compile(r"""((?<=[ \t])-a[ \t]{1,8}+(\\?["'])?)((?(2)[^"'\\\n]{1,256}+|[^ \t\r\n"';|&\\$\-][^ \t\r\n"';|&\\]*+))"""),
    "login": re.compile(r"""((?<=[ \t])-p[ \t=]{1,8}+(\\?["'])?)((?(2)[^"'\\\n]{1,256}+|[^ \t\r\n"';|&\\$\-][^ \t\r\n"';|&\\]*+))"""),
}


def _family(program: str) -> str:
    if program.startswith(("mysql", "mariadb")):
        return "mysql"
    return "login" if program.endswith("login") else program


def _line_end(text: str, at: int) -> int:
    """Where the command line that holds text[at] ends, its continued lines included."""
    while True:
        end = text.find("\n", at)
        if end < 0:
            return len(text)
        if not text[max(0, end - 2):end].rstrip("\r").endswith("\\"):
            return end
        at = end + 1


def _mask_programs(text: str, stats: Stats) -> str:
    """The password where a program's own flag puts it, on the line that names the program."""
    out: list = []
    written, end = 0, -1
    found = _PROGRAM.finditer(text)
    lines: list = []  # (start, end, families) of each command line
    for m in found:
        if m.start() < end:
            lines[-1][2].add(_family(m.group(1)))
            continue
        end = _line_end(text, m.end())
        lines.append((m.end(), end, {_family(m.group(1))}))
    for start, stop, families in lines:
        line = text[start:stop]

        def _sub(m: re.Match) -> str:
            value = m.group(3)
            if value.startswith(("<REDACTED", "$", "{", "*", "%")):
                return m.group(0)
            stats.add("key_name", 1)
            return m.group(1) + "<REDACTED:password>"

        new = line
        for family in sorted(families):
            new = (_USER_FLAG if family == "curl" else _PLACED[family]).sub(_sub, new)
        if new != line:
            out.append(text[written:start])
            out.append(new)
            written = stop
    if not written:
        return text
    out.append(text[written:])
    return "".join(out)


# --- Authorization headers -------------------------------------------------------

_HEADER = re.compile(
    r"""((?<![A-Za-z])(?:proxy-)?authorization(?:\\?["'])?[ \t]{0,8}+[:=][ \t]{0,8}+(?:\\?["'])?)"""
    r"""((?:bearer|basic|token|apikey|api-key|splunk|sso-key)[ \t]{1,8}+)?([A-Za-z0-9._~+/=\-]{6,}+)""",
    re.I | re.A,
)


def mask_headers(text: str, stats: Stats) -> str:
    """The credential of an Authorization header behind a scheme, of any length. Without one only a header a command
    sends (-H) holds it: `authorization: x` alone is a key that names a setting."""

    def _sub(m: re.Match) -> str:
        value = m.group(3).rstrip(".")
        sent = text[max(0, m.start() - 16):m.start()].rstrip(" =\"'\\").endswith(("-H", "--header"))
        if _PLAIN_WORD.fullmatch(value) or (not m.group(2) and (not sent or len(value) < 8 or not any(c.isdigit() for c in value))):
            return m.group(0)
        stats.add("authorization", 1)
        return m.group(1) + (m.group(2) or "") + "<REDACTED:token>" + m.group(3)[len(value):]

    return _HEADER.sub(_sub, text)


def mask_written(text: str, stats: Stats) -> str:
    """Every rule here but the header's, which is its own switch (authorization)."""
    if ":" in text or "=" in text or "：" in text:
        text = _mask_labels(text, stats)
    if "|" in text:
        text = _mask_tables(text, stats)
    if ":\n" in text or ":\r\n" in text:
        text = _mask_next_line(text, stats)
    if "--" in text:
        text = _mask_flags(text, stats)
    if any(p in text for p in ("curl", "mysql", "mariadb", "sshpass", "redis-cli", " login")):
        text = _mask_programs(text, stats)
    return text
