"""Credentials as prose, markdown, tables and command lines write them: a decorated or Korean name (**password**: x,
| password | x |, 비밀번호: x), a value on the line below its name, a flag followed by a space, a program's own
password flag, an Authorization header and cookies. Go twin: services/pkg/redact/written.go; both run
tests/fixtures/redact_written_cases.json.

Prose reads the same way, so a value here is one word of printable ASCII that ends where its line or cell does, and a
word that states something (required, string, Bearer) is not one.

Every pattern starts at a fixed mark and looks a bounded way around it, or reads a line once: the time grows with the
text's length.
"""
from __future__ import annotations

import re

from app.services.redact import (
    Stats, _file_after_a_key, _holds_credential_word, _inline_value_stays, _INLINE_NOT_A_VALUE, _INLINE_REFERENCE, _key_is_sensitive, _may_read_fold,
    _reads_as_a_name,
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
    (re.compile(r"(?:비밀번호|패스워드)$"), "password"),
    (re.compile(r"(?:토큰)$"), "token"),
    (re.compile(r"(?:API ?키|api ?키)$"), "api_key"),
    (re.compile(r"(?:액세스 ?키|접근 ?키)$"), "access_key"),
    (re.compile(r"(?:시크릿 ?키|비밀 ?키)$"), "secret_key"),
    (re.compile(r"(?:시크릿)$"), "secret"),
)
# Words a description or a table of fields writes where a value would stand.
_STATES = _INLINE_NOT_A_VALUE | {
    "string", "str", "int", "integer", "bool", "boolean", "object", "number", "file", "optional", "secret", "password",
    "token", "see", "n/a", "tbd", "ok",
}
_ENGLISH_ENDS = ("password", "passwords", "passwd", "pwd", "secret", "token", "key", "keys", "credential", "credentials")
_KOREAN_ENDS = ("비밀번호", "패스워드", "토큰", "키", "시크릿")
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
_LABEL_END = re.compile(r"""[*_`~"')\]}.,;:!]{0,4}[ \t]{0,8}+(?:$|[\r\n|(<]|\\[nrt"]|[^\x00-\x7f]|["'}\]])""")
_PLAIN_WORD = re.compile(r"[A-Z]?[a-z]+|[A-Z]+")


def _ends_there(text: str, at: int, value: str) -> bool:
    """A value ends its line, cell or sentence. Korean written right against a short one, or against letters, makes it a
    word: 8자, ConfigMap에."""
    following = text[at:at + 1]
    if following > "\x7f" and following.isalpha() and (len(value) < 6 or value.isalpha()):
        return False
    return bool(_LABEL_END.match(text, at))


# A reference that is closed stands for a value kept elsewhere: ${NAME}, $(a command), {{ template }}.
_REFERENCE = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_.\-]{0,64}+\}|\$\((?:[^()\n]++|\([^()\n]*+\))++\)|\{\{[^{}\n]{0,128}+\}\}")
# The references a name alone fills: a label's value that holds one is composed, as `e2e-${tag}-1` is.
_NAMED_REFERENCE = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_.\-]{0,64}+\}|\$\([A-Za-z_][A-Za-z0-9_.\-]{0,64}+\)|\{\{[^{}\n]{0,128}+\}\}")
_ALNUM = re.compile(r"[A-Za-z0-9]")
# Behind a flag ending in "-pass": a number, a time, an address with its port or a file's name.
_NOT_A_PASS = re.compile(r"[0-9]{1,4}+(?:ms|[smhd])?|[a-z][a-z0-9.\-]*+:[0-9]{1,5}|[\w\-]++\.(?:mp4|log|txt|json|ya?ml)")


# What an example writes where a value goes: ... or %NAME%.
_PLACEHOLDER = re.compile(r"\.{3,}+|%[A-Za-z_][A-Za-z0-9_]{0,64}+%")
# A substitution that spells its value out: echo or printf with no variable in it holds the value, not a place for it.
_SPELLED = re.compile(r"\$\([ \t]*+(?:echo|printf)(?:[ \t]|\\++[nrt])[^$`]*+")


def _only_references(value: str) -> bool:
    """A value is kept elsewhere when nothing but marks stands beside its references."""
    rest = _REFERENCE.sub(lambda m: m.group() if _SPELLED.fullmatch(m.group()) else "", value)
    return rest != value and not _ALNUM.search(rest)


def _quotes_a_reference(text: str, at: int, quote: str) -> bool:
    """A reference fills the quotes that open before text[at]; it may hold quotes of the other kind."""
    reference = _REFERENCE.match(text, at)
    return bool(reference) and not _SPELLED.fullmatch(reference.group()) and text.startswith(quote, reference.end())


# A note or a placeholder that opens with a bracket: (the, [optional], [REDACTED
_BRACKETED = re.compile(r"[(\[][A-Za-z]*+[)\]]?")
# Flags whose names end in "pass" and hold a password; the rules for such a key would read a result.
_PASS_FLAGS = ("pass", "passphrase", "requirepass", "masterauth")


def _is_value(key: str, value: str, quoted: bool = False, composed: bool = True) -> bool:
    """Whether what stands where a value would is one. In quotes a first character says nothing about it. A value composed
    around a named reference stays under a label; behind a flag only one that is all references does."""
    v = value.strip("*_`~\"'.,;:!()")
    if not v or not v.isascii() or _PLACEHOLDER.fullmatch(value) or _only_references(value) or (composed and _NAMED_REFERENCE.search(value)) or (not quoted and value in ("{{", "{{-")) or (value.startswith("<") and ">" in value):
        return False
    if not quoted and (_BRACKETED.fullmatch(value) or v.startswith(("http://", "https://", "/", "./", "~/"))):
        return False
    if v.startswith(("http://", "https://")) or (v.startswith("/") and "/" in v[1:]):
        return False
    if v.lower() in _STATES:
        return False
    return key.lower().endswith(_PASS_FLAGS) or not _inline_value_stays(key, v)


# One way to split a run of letters into words, so a run that ends otherwise is read once.
_WORDS = re.compile(r"[A-Z]?[a-z]+(?:[A-Z][a-z]+)*|[A-Z]+")
_VARIABLE_NAME = re.compile(r"[A-Z][A-Z0-9]*+(?:_[A-Z0-9]++)++")
_COUNT = re.compile(r"[0-9][0-9,.]*[KMkm]?")
_FILE_NAME = re.compile(r"[a-z0-9_.\-]+\.(?:crt|cert|key|pem|json|yaml|yml|conf|txt|env)")
# A Kubernetes object's name: lower-case parts joined by hyphens.
_OBJECT_NAME = re.compile(r"[a-z][a-z0-9]*+(?:-[a-z0-9]++)++")


def _object_name(v: str) -> bool:
    """One part of the name is a word no hexadecimal id spells."""
    return bool(_OBJECT_NAME.fullmatch(v)) and any(part.isalpha() and part.strip("abcdef") for part in v.split("-"))


def _names_or_states(key: str, value: str) -> bool:
    """What stands where a value would and is none: a dash, a variable's name, and under any name but a password's a word
    of letters (unauthorized, JWT, username), a count, or a file's or an object's name."""
    v = value.strip("*_`~\"'.,;:!()")
    if v == "-" or _VARIABLE_NAME.fullmatch(v):
        return True
    k = key.lower()
    if k.endswith("-pass") and _NOT_A_PASS.fullmatch(v):
        return True
    if k.endswith(("password", "passwords", "passwd", "pwd") + _PASS_FLAGS):
        return False
    if "token" in k and _COUNT.fullmatch(v):
        return True
    return bool(_WORDS.fullmatch(v) or _FILE_NAME.fullmatch(v.rsplit("/", 1)[-1])) or _object_name(v)


def _trimmed(value: str) -> str:
    """A bare value without the sentence punctuation and decoration behind it. A reference keeps what closes it."""
    end = len(value.rstrip("*_`~.,;:)]}"))
    for reference in _REFERENCE.finditer(value):
        end = max(end, reference.end())
    return value[:end]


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
        if not _is_value(key, value, group != 5) or (group != 5 and any(c in value for c in " \t")) or not _ends_there(text, m.end(), value) \
                or _names_or_states(key, value):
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


# A markdown table's line under its head, or a border as a database's client draws it.
_DIVIDER = re.compile(r"[ \t]*+[|+]?+[ \t:]*+-{3}[ \t:|+\-]*+\r?$")


def _mask_cell(cells: list, i: int, key: str, stats: Stats) -> bool:
    cell = cells[i]
    value = cell.strip(" \t\r*`~\"'")
    if " " in value or "\t" in value or not value or _cell_name(value) or not _is_value(key, value) or _names_or_states(key, value):
        return False
    at = cell.index(value)
    cells[i] = cell[:at] + "<REDACTED:" + key + ">" + cell[at + len(value):]
    stats.add("key_name", 1)
    return True


def _mask_tables(text: str, stats: Stats) -> str:
    """A cell next to a credential's name, and the cells under a column it heads."""
    lines = text.split("\n")
    columns: dict = {}
    headed = False
    for i, line in enumerate(lines):
        if _DIVIDER.match(line):
            continue
        if not line.lstrip(" \t").startswith("|"):
            columns, headed = {}, False
            continue
        cells = line.split("|")
        if not headed and i + 1 < len(lines) and _DIVIDER.match(lines[i + 1]):
            columns = {j: key for j, key in ((j, _cell_name(c)) for j, c in enumerate(cells)) if key}
            headed = True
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
        if not m or len(m.group(1)) <= len(head.group(1)) or m.group(2).endswith(":") or not _is_value(head.group(2), m.group(2)) \
                or _names_or_states(head.group(2), m.group(2)):
            continue
        lines[i] = m.group(1) + "<REDACTED:" + head.group(2) + ">" + m.group(3)
        stats.add("key_name", 1)
    return "\n".join(lines)


# --- command lines ---------------------------------------------------------------

# What stands between quotes: a substitution that spells its value out, its own quotes included, or up to the next quote.
_IN_QUOTES = r"""(?:\$\([ \t]{0,8}+(?:echo|printf)[ \t](?:[^$()\\\n]|\\++["'nrt]){1,256}+\)[^"'\\\n]{0,256}+|[^"'\\\n]{1,256}+)"""

_FLAG = re.compile(
    r"(?<![A-Za-z0-9_.\-])(--(?!-*+(?:no|skip|disable|allow-empty)-)(?:[A-Za-z0-9_.\-]{0,48}?(?:password|passwd|pwd|token|secret|api[_\-]?key|access[_\-]?key|secret[_\-]?key|private[_\-]?key|requirepass|masterauth)"
    r"|(?:[A-Za-z0-9_.\-]{0,48}?[_.\-])?(?:pass|passphrase)))(?![A-Za-z0-9_.\-])"
    r"""((?:[ \t]|\\\r?\n){1,16}+)(?:(\\?["'])(""" + _IN_QUOTES + r""")|([^ \t\r\n"'<>|;&\\$\-][^ \t\r\n"'<>|;&\\]*+))""",
    re.I | re.A,
)


def _mask_flags(text: str, stats: Stats) -> str:
    """--password x. In a help text or a sentence a word follows too, so a word of letters alone stays."""

    def _sub(m: re.Match) -> str:
        key = m.group(1).lstrip("-")
        group = 4 if m.group(3) else 5
        value = m.group(group) if group == 4 else _trimmed(m.group(group))
        if not value or _PLAIN_WORD.fullmatch(value) or _INLINE_REFERENCE.match(value) or not _is_value(key, value, group == 4, composed=False) \
                or _names_or_states(key, value) or _file_after_a_key("", value) or value.startswith("id=") \
                or (group == 4 and _quotes_a_reference(m.string, m.start(group), m.group(3))):
            return m.group(0)
        stats.add("key_name", 1)
        head = m.group(0)[:m.start(group) - m.start()]
        return head + "<REDACTED:" + key + ">" + m.group(group)[len(value):]

    return _FLAG.sub(_sub, text)


_PROGRAM = re.compile(r"(?<![A-Za-z0-9_.\-])(curl|mysql|mysqldump|mysqladmin|mariadb|mariadb-dump|sshpass|redis-cli|docker login|podman login|helm registry login)(?![A-Za-z0-9_.\-])")
_BLANK = r"(?:[ \t=]|\\\r?\n)"
# group 1 = through the colon after the user, 2 = an opening quote, 3 = the password
_USER_FLAG = re.compile(
    r"""((?<=[ \t\n])(?:-[A-Za-z]{0,6}[uU]|--user|--proxy-user)""" + _BLANK + r"""{0,16}+(\\?["'])?[^ \t\r\n:"'=\\$\-`][^ \t\r\n:"'\\`]{0,127}+:)"""
    r"""((?(2)""" + _IN_QUOTES + r"""|[^ \t\r\n"'\\`]++))"""
)
_QUOTED_OR_BARE = r"""((?(2)""" + _IN_QUOTES + r"""|[^ \t\r\n"';|&\\$\-`][^ \t\r\n"';|&\\`]*+))"""
_PLACED = {
    "mysql": re.compile(r"""((?<=[ \t])-p(\\?["'])?)""" + _QUOTED_OR_BARE),
    # sshpass reads its own flags only before the command it runs
    "sshpass": re.compile(r"""(\A(?:[ \t]+-(?:[evVh]|[fdP][ \t]*+[^ \t\r\n]++))*+[ \t]+-p[ \t]{0,8}+(\\?["'])?)""" + _QUOTED_OR_BARE),
    "redis-cli": re.compile(r"""((?<=[ \t])-a[ \t]{1,8}+(\\?["'])?)""" + _QUOTED_OR_BARE),
    "login": re.compile(r"""((?<=[ \t])-p[ \t=]{1,8}+(\\?["'])?)""" + _QUOTED_OR_BARE),
}
# mysql's glued -p is a container's port in `docker run --name mysql -p3306:3306`.
_PORTS = re.compile(r"[0-9.]*:?[0-9]{1,5}:[0-9]{1,5}(?:/(?:tcp|udp))?")
# Where one command of a line ends and the next begins, outside quotes: group 1.
_SEPARATORS = re.compile(r""""[^"]*"|'[^']*'|((?<=[ \t])(?:&&|\|\|?)|;)""")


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


def _password(value: str, quoted: bool = False) -> bool:
    """Whether what a program's flag holds is a password, not the text that closes around the flag or a reference. In
    quotes it may begin with any character a closing quote is not read as."""
    if not value or value[0] in " \t,;:)]}" or value.startswith("//") or _INLINE_REFERENCE.match(value) or _PLACEHOLDER.fullmatch(value) \
            or _only_references(value):
        return False
    if value.startswith("<") and ">" in value:
        return False
    if not quoted and value.startswith(("<", "$", "{", "*", "%", "`", ".")):
        return False
    # an example writes the word itself: curl -u user:password
    return value.lower() not in ("password", "passwd", "pass", "pwd", "secret", "token")


def _mask_command(command: str, stats: Stats) -> str:
    """One command: each program's flags, from where the program is named on."""
    first: dict = {}
    for m in _PROGRAM.finditer(command):
        first.setdefault(_family(m.group(1)), m.end())
    for family, at in sorted(first.items(), key=lambda item: -item[1]):

        def _sub(m: re.Match, family: str = family) -> str:
            value = m.group(3)
            quoted = bool(m.group(2))
            if not quoted:
                value = value.rstrip(",;)")
            elif value[:1] in (".", "<", "`") and (" " in value or not m.string.startswith(m.group(2)[-1], m.end(3))):
                return m.group(0)  # the quote closed a sentence or a string
            if quoted and _quotes_a_reference(m.string, m.start(3), m.group(2)):
                return m.group(0)
            if not _password(value, quoted) or (family == "mysql" and _PORTS.fullmatch(value)):
                return m.group(0)
            stats.add("key_name", 1)
            return m.group(1) + "<REDACTED:password>" + m.group(3)[len(value):]

        command = command[:at] + (_USER_FLAG if family == "curl" else _PLACED[family]).sub(_sub, command[at:])
    return command


def _mask_programs(text: str, stats: Stats) -> str:
    """The password where a program's own flag puts it, on the command that names the program."""
    out: list = []
    written, end = 0, -1
    for m in _PROGRAM.finditer(text):
        if m.start() < end:
            continue
        start = text.rfind("\n", 0, m.start()) + 1
        start = max(start, end, 0)
        end = _line_end(text, m.end())
        line = text[start:end]
        parts, at = [], 0
        for sep in _SEPARATORS.finditer(line):
            if sep.group(1):
                parts.append(_mask_command(line[at:sep.start()], stats) + sep.group(1))
                at = sep.end()
        parts.append(_mask_command(line[at:], stats))
        new = "".join(parts)
        if new != line:
            out.append(text[written:start])
            out.append(new)
            written = end
    if not written:
        return text
    out.append(text[written:])
    return "".join(out)


# --- headers and cookies --------------------------------------------------------

_HEADER = re.compile(
    r"""((?<![A-Za-z])(?:proxy-)?authorization(?:\\?["'])?[ \t]{0,8}+[:=][ \t]{0,8}+(?:\\?["'])?)"""
    r"""((?:bearer|basic|token|apikey|api-key|splunk|sso-key|geniekey|key|bot|oauth)[ \t]{1,8}+)?([A-Za-z0-9._~+/=\-]{6,}+)""",
    re.I | re.A,
)


def mask_headers(text: str, stats: Stats) -> str:
    """The credential of an Authorization header behind a scheme, of any length. Without a scheme it is one with a digit
    and 8 characters in a header a command sends (-H), and else with 16 and no object's name: `authorization: x` alone
    is a key that names a setting."""

    def _sub(m: re.Match) -> str:
        value = m.group(3).rstrip(".")
        sent = text[max(0, m.start() - 16):m.start()].rstrip(" =\"'\\").endswith(("-H", "--header"))
        long_enough = len(value) >= 8 if sent else len(value) >= 16 and not _reads_as_a_name(value)
        if _PLAIN_WORD.fullmatch(value) or (not m.group(2) and (
                not long_enough or not any(c.isdigit() for c in value) or value.startswith("AWS4-"))):
            return m.group(0)
        stats.add("authorization", 1)
        return m.group(1) + (m.group(2) or "") + "<REDACTED:token>" + m.group(3)[len(value):]

    return _HEADER.sub(_sub, text) if _may_read_fold(text, "authorization") else text


_SECRET_HEADER = r"[A-Za-z0-9_\-]{0,48}?(?:token|secret|password|api-?key|auth-key|access-key|app-key|application-key|subscription-key)"
_SENT_HEADER = re.compile(
    r"""((?<![A-Za-z0-9_\-])(?:-H|--header)(?:=|[ \t]{1,8}+|[ \t]*+\\\r?\n[ \t]*+)(\\?["'])?""" + _SECRET_HEADER + r"""[ \t]*+:[ \t]*+)"""
    r"""((?(2)[^"'\\\r\n]++|[^ \t"'\\\r\n]++))""",
    re.I | re.A,
)
_HEADER_LINE = re.compile(r"(" + _SECRET_HEADER + r"[ \t]*+:[ \t]*+)([^\r\n]++)", re.I | re.A)


def _header_value(value: str) -> bool:
    return not value.startswith(("<", "$", "{", "*", "%", "...")) and value.lower() not in _STATES | {"fetch"} \
        and not _VARIABLE_NAME.fullmatch(value)


def _header_line(item: str, stats: Stats) -> str:
    """One argument behind -H."""
    m = _HEADER_LINE.fullmatch(item)
    if m and _header_value(m.group(2)):
        return m.group(1) + "<REDACTED:token>"
    return mask_headers(item, stats)


def _mask_sent_headers(text: str, stats: Stats) -> str:
    """A header a command sends whose name says it holds a credential."""

    def _sub(m: re.Match) -> str:
        if not _header_value(m.group(3)):
            return m.group(0)
        stats.add("key_name", 1)
        return m.group(1) + "<REDACTED:token>"

    return _SENT_HEADER.sub(_sub, text)


_COOKIE = re.compile(
    r"""((?<![A-Za-z\-])(?:set-)?cookie(?:\\?["'])?[ \t]{0,8}+:[ \t]{0,8}+(?:\\?["'])?)([^"'\\\r\n<>]++)""", re.I | re.A
)
_COOKIE_PAIR = re.compile(r"(?<![^; \t])([^=;, \t]++=)([^;, \t]++)")
_COOKIE_ATTRIBUTES = ("path=", "domain=", "expires=", "max-age=", "samesite=", "version=", "priority=")


def mask_cookies(value: str, stats: Stats) -> str:
    """The value of each cookie of six characters or more; names and attributes stay."""

    def _sub(m: re.Match) -> str:
        held = m.group(2)
        # letters or digits alone say a state, a name or a number: session=expired, name=INGRESSCOOKIE
        if m.group(1).lower() in _COOKIE_ATTRIBUTES or len(held) < 6 or held.startswith(("$", "{", "*", "%", "...")) \
                or held.isalpha() or held.isdigit():
            return m.group(0)
        stats.add("key_name", 1)
        return m.group(1) + "<REDACTED:cookie>"

    return _COOKIE_PAIR.sub(_sub, value)


def _mask_member(name: str, held: str, stats: Stats, authorization: bool, key_name: bool) -> str:
    lower = name.lower()
    if key_name and lower in ("cookie", "set-cookie"):
        return mask_cookies(held, stats)
    if authorization and lower in ("authorization", "proxy-authorization"):
        prefix = "Authorization: "
        return mask_headers(prefix + held, stats)[len(prefix):]
    return held


def mask_members(value: dict, stats: Stats, authorization: bool, key_name: bool) -> None:
    """What a decoded mapping says by where it stands: a Cookie or Authorization member, and a header written as a name
    and a value. A header given as a list of strings is read item by item."""
    header = value.get("name")
    members = [(k, k) for k in value]
    if isinstance(header, str):
        members.append((header, "value"))
    for name, k in members:
        if not isinstance(name, str):
            continue
        held = value.get(k)
        if isinstance(held, str):
            value[k] = _mask_member(name, held, stats, authorization, key_name)
        elif isinstance(held, list) and k == name:
            held[:] = [_mask_member(name, v, stats, authorization, key_name) if isinstance(v, str) else v for v in held]


def mask_written(text: str, stats: Stats) -> str:
    """Every rule here but the Authorization header's, which is its own switch."""
    # Each rule first looks for what it cannot match without: most text goes through none of them.
    named = _holds_credential_word(text) or any(word in text for word in _KOREAN_ENDS)
    if named and (":" in text or "=" in text or "：" in text):
        text = _mask_labels(text, stats)
    if named and "|" in text:
        text = _mask_tables(text, stats)
    if named and (":\n" in text or ":\r\n" in text):
        text = _mask_next_line(text, stats)
    if "--" in text:
        text = _mask_flags(text, stats)
    if any(p in text for p in ("curl", "mysql", "mariadb", "sshpass", "redis-cli", " login")):
        text = _mask_programs(text, stats)
    if "-H" in text or "--header" in text:
        text = _mask_sent_headers(text, stats)
    if "ookie" in text or "OOKIE" in text:
        text = _COOKIE.sub(lambda m: m.group(1) + mask_cookies(m.group(2), stats), text)
    return text
