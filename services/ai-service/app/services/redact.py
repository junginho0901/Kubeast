"""Mask credentials (and optionally personal data) in text bound for the model.

Mirror of services/pkg/redact (Go): same rule families, same placeholders.
tool-server already redacts tool results; this module covers the inputs the
UI sends straight to ai-service (log analysis, resource explanation, the
floating widget's page snapshot). Keep the two rule lists in sync.

Secret objects are handled unconditionally: a document with ``kind: Secret``
loses every value under data/stringData and its last-applied annotation,
whether redaction is enabled or not.

Beyond the Go list, the provider_key rule also masks the model API keys this
process uses (``remember_secret``), whatever their shape, and while a call
holds a credential (``hold_secret``) that one and every run of 12 characters
or more of it.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from typing import Any, Callable, Dict, Iterator, Optional, Tuple

import yaml

from app.services import switch


@dataclass
class Options:
    enabled: bool = True
    pii: bool = False
    disabled: set = field(default_factory=set)
    # With pii, every personal-data kind is numbered (<PHONE_1>) and a run's table numbers a value alike across its texts
    # (REDACTION_NUMBERED, chart ai.redaction.numbered, default false). Off: one address keeps one <EMAIL_n> within a
    # text, the other kinds are <REDACTED:kind>, and no table is used.
    numbered: bool = False
    # Which rules read a text: today's ("now"), 0.9.1's ("floor"), or both, where what either hides is hidden.
    reading: str = ""
    done: dict = field(default_factory=dict, repr=False, compare=False)  # what the first reading of a text leaves for the second

    def once(self, step: Callable, *text: Any) -> Any:
        """step(*text), kept for the other reading, which asks for most of the same."""
        key = (step, *text)
        if key not in self.done:
            self.done[key] = step(*text)
        return self.done[key]

    def step(self, rule: Callable, text: str, stats: "Stats") -> str:
        text, found = self.once(_counted, rule, text)
        stats.merge(found)
        return text

    def on(self, rule: str) -> bool:
        return self.enabled and rule not in self.disabled


@dataclass
class Stats:
    count: int = 0
    kinds: Dict[str, int] = field(default_factory=dict)

    def add(self, kind: str, n: int) -> None:
        if n:
            self.kinds[kind] = self.kinds.get(kind, 0) + n
            self.count += n

    def merge(self, other: "Stats") -> None:
        for k, n in other.kinds.items():
            self.add(k, n)

    def as_dict(self) -> Optional[Dict[str, Any]]:
        return {"count": self.count, "kinds": dict(self.kinds)} if self.count else None


def _counted(rule: Callable, text: str) -> Tuple[str, Stats]:
    stats = Stats()
    return rule(text, stats), stats


# The personal-data rules whose placeholder carries a number (<EMAIL_1>, <PHONE_2>, <RRN_1>, <CARD_1>): the same value gets
# the same number, so the model can tell that two lines name one person without reading who. Go: numberedKinds.
NUMBERED_KINDS = {"email": "EMAIL", "phone": "PHONE", "rrn": "RRN", "card": "CARD"}
_MASK_KEY_CHARS = 16  # 64 bits of the HMAC, enough to tell apart the values of one answer


def mask_key(key: str, kind: str, value: str) -> str:
    """What a number table holds for a value: the HMAC-SHA256 of its normal form under ``key``, in hex, cut to 16
    characters. An address in another case and a number with other separators are the same value. Go: MaskKey."""
    if kind == "email":
        normal = value.lower()
    else:
        normal = "".join(c for c in value if "0" <= c <= "9")
    return hmac.new(key.encode(), normal.encode(), hashlib.sha256).hexdigest()[:_MASK_KEY_CHARS]


_MAX_HELD_NUMBER = 999999  # a number past this in a text is not counted, so ``after`` stays a small number for Go too
_HELD_PLACEHOLDER = re.compile(r"(?:<|\\u003[cC])(EMAIL|PHONE|RRN|CARD)_([0-9]{1,6})(?:>|\\u003[eE])")


def highest_numbers(texts: Any) -> Dict[str, int]:
    """Per kind, the highest numbered placeholder the texts already hold (also as JSON writes < and > for HTML); what is
    not a string is passed over. Go: startAfterHeld."""
    kinds = {name: kind for kind, name in NUMBERED_KINDS.items()}
    found: Dict[str, int] = {}
    for text in texts:
        if not isinstance(text, str) or ("<" not in text and "u003" not in text):
            continue
        for name, digits in _HELD_PLACEHOLDER.findall(text):
            num = int(digits)
            if num <= _MAX_HELD_NUMBER and num > found.get(kinds[name], 0):
                found[kinds[name]] = num
    return found


class Numbers:
    """The personal-data numbers of one chat answer or one alert investigation, in memory for that run only.

    The table is kind → mask_key of a value → number, and holds no value. ai-service sends it with each tool-server call
    (``wire``) and keeps the table that comes back (``take_answer``), so tool-server numbers a value it masks as this run
    numbered it before; ``redact_text(..., numbers=)`` numbers with it here. The key is made for this table only.

    A new number is past every number of its kind in the table, in ``after`` and in the texts given so far: ``after``
    starts past what the conversation already shows the model (``start_after``), so a value is never given a number an
    earlier answer gave another one. The same value in a later answer gets a new number.

    The chat stream turns on ``keep_values`` for the person who asked: tool-server then gives back each placeholder's
    value with the answer (``reveal``), the page masked here adds its own, and ``revealed`` is what the screen shows in
    their place. ``held`` are the placeholders a text already held (an earlier report a tool read), which stand for no
    value of this run and are never given one. Investigations and MCP leave it off. Go: Numbers.Reveal."""

    def __init__(self, key: Optional[str] = None) -> None:
        self.key = secrets.token_hex(16) if key is None else key
        self.table: Dict[str, Dict[str, int]] = {}
        self.after: Dict[str, int] = {}
        self._next: Dict[str, int] = {}  # per kind, one past the highest number, worked out when first needed
        self.values: Optional[Dict[str, str]] = None  # placeholder → value, only once keep_values is on
        self.held: set = set()
        self.own: set = set()  # the placeholders of values that keep_own was called after

    def keep_values(self) -> None:
        """Keep each placeholder's value for this run's answer to the person who asked (the chat stream only)."""
        if self.values is None:
            self.values = {}

    def keep_own(self) -> None:
        """The placeholders given so far stand for values of this answer, so a later text that holds one (a text masked
        before it was cut) does not count it as held. Go: Numbers.KeepOwn."""
        self.own.update(self.values or ())

    def hold(self, text: str) -> None:
        """Count the numbered placeholders ``text`` already holds: the next new number goes past them and, while values
        are kept, none of them is given a value."""
        self.start_after(highest_numbers([text]))
        if self.values is not None and isinstance(text, str):
            for p in held_placeholders(text) - self.own:
                self.held.add(p)
                self.values.pop(p, None)

    def keep(self, values: Any, held: Any = None) -> None:
        """Add what tool-server gave back for one answer: placeholder → value, the first one kept, and the placeholders
        its text held. Anything not shaped so is ignored; nothing is kept while values are off."""
        if self.values is None:
            return
        if isinstance(held, list):
            self.held.update(p for p in held if isinstance(p, str) and _NUMBERED_PLACEHOLDER.fullmatch(p))
        if isinstance(values, dict):
            for p, v in values.items():
                if isinstance(p, str) and isinstance(v, str) and _NUMBERED_PLACEHOLDER.fullmatch(p):
                    self.values.setdefault(p, v)
        for p in self.held:
            self.values.pop(p, None)

    def revealed(self, text: str) -> Dict[str, str]:
        """The values of the placeholders ``text`` shows, for the person who asked; none for a held one."""
        if not self.values or not isinstance(text, str):
            return {}
        return {p: v for p, v in self.values.items() if p not in self.held and p in text}

    def start_after(self, found: Dict[str, int]) -> None:
        """Make each kind's next new number past the number ``found`` gives it (highest_numbers)."""
        for kind, num in found.items():
            if num > self.after.get(kind, 0):
                self.after[kind] = num
                if self._next.get(kind, num + 1) <= num:
                    self._next[kind] = num + 1

    def number(self, kind: str, value: str) -> int:
        by_key = self.table.setdefault(kind, {})
        k = mask_key(self.key, kind, value)
        got = by_key.get(k)
        if isinstance(got, int) and got > 0:
            return got
        if kind not in self._next:
            self._next[kind] = max([v for v in by_key.values() if isinstance(v, int)] + [self.after.get(kind, 0)]) + 1
        by_key[k] = self._next[kind]
        self._next[kind] += 1
        return by_key[k]

    def placeholder(self, kind: str, value: str) -> str:
        p = "<%s_%d>" % (NUMBERED_KINDS[kind], self.number(kind, value))
        if self.values is not None and p not in self.held:
            self.values.setdefault(p, value)
        return p

    def wire(self) -> Dict[str, Any]:
        """What a tool-server call sends as ``masks``: the key and a copy of the table as it is when the call leaves, and
        ``reveal`` while values are kept."""
        out = {"key": self.key, "table": {kind: dict(by_key) for kind, by_key in self.table.items()}, "after": dict(self.after)}
        if self.values is not None:
            out["reveal"] = True
        return out

    def take_answer(self, sent: Dict[str, Dict[str, int]], table: Any, text: str, values: Any = None, held: Any = None) -> str:
        """Keep the table a tool-server answer gave back for a call that left with ``sent``, and return ``text`` as the
        run reads it. Two calls of a run at once (Claude Code makes them) both number from the table they left with, so
        each may give the next number to a different value: the later answer's value then takes the run's number for
        it, or the next free one, in its text too. Anything not shaped as a table is ignored. The numbers the text already
        held, an earlier report it read for one, are not given to a new value later in the run. ``values`` and ``held``
        (with ``reveal``) are kept under the numbers the text ends with (``keep``)."""
        self.start_after(highest_numbers([text]))
        if not isinstance(table, dict):
            self.keep(values, held)
            return text
        self._next = {}
        moves: Dict[Tuple[str, int], int] = {}
        for kind, by_key in table.items():
            if kind not in NUMBERED_KINDS or not isinstance(by_key, dict):
                continue
            mine = self.table.setdefault(kind, {})
            left_with = sent.get(kind) or {}
            given = [(n, k) for k, n in by_key.items() if isinstance(k, str) and isinstance(n, int) and not isinstance(n, bool) and n > 0]
            for n, k in sorted(given):
                if k in left_with:
                    continue
                if k in mine:
                    if mine[k] != n:
                        moves[(kind, n)] = mine[k]
                    continue
                if n in mine.values():
                    mine[k] = max(max(mine.values()), self.after.get(kind, 0)) + 1
                    moves[(kind, n)] = mine[k]
                else:
                    mine[k] = n
        if not moves:
            self.keep(values, held)
            return text
        kinds = {name: kind for kind, name in NUMBERED_KINDS.items()}

        def move(m: re.Match) -> str:
            to = moves.get((kinds[m.group(1)], int(m.group(2))))
            return m.group(0) if to is None else "<%s_%d>" % (m.group(1), to)

        if isinstance(values, dict):
            values = {(_NUMBERED_PLACEHOLDER.sub(move, p) if isinstance(p, str) else p): v for p, v in values.items()}
        if isinstance(held, list):
            held = [_NUMBERED_PLACEHOLDER.sub(move, p) if isinstance(p, str) else p for p in held]
        self.keep(values, held)
        return _NUMBERED_PLACEHOLDER.sub(move, text)


_NUMBERED_PLACEHOLDER = re.compile(r"<(EMAIL|PHONE|RRN|CARD)_([0-9]+)>")


def held_placeholders(text: str) -> set:
    """The numbered placeholders a text holds, as ``<KIND_n>`` also where JSON wrote < and > for HTML. Go: the held of
    startAfterHeld."""
    return {"<%s_%s>" % (name, digits) for name, digits in _HELD_PLACEHOLDER.findall(text)}


def from_env() -> Options:
    """REDACTION_ENABLED (default true) / REDACTION_PII (default false) /
    REDACTION_DISABLE (comma list of rule names) / REDACTION_NUMBERED (default false)."""
    enabled = os.getenv("REDACTION_ENABLED", "true").strip().lower() not in ("false", "0", "off")
    pii = os.getenv("REDACTION_PII", "false").strip().lower() in ("true", "1", "on")
    disabled = {x.strip().lower() for x in os.getenv("REDACTION_DISABLE", "").split(",") if x.strip()}
    return Options(enabled=enabled, pii=pii, disabled=disabled, numbered=numbered_on())


def numbered_on() -> bool:
    """REDACTION_NUMBERED (chart ai.redaction.numbered, default false): personal data numbered per run (Options.numbered).
    Read with the one switch rule (app/services/switch.py)."""
    return switch.env_on("REDACTION_NUMBERED")


# --- key-name rule ------------------------------------------------------------

# A credential word at the end of a word of the normalized (snake_case) key: db_password,
# clientSecret → client_secret, apiKey → api_key, names glued together, PGPASSWORD, APIKEY, and the plural, api_keys;
# "tokenizer" or "max_tokens" do not match. "secrets" and "tokens" stay out: they name a kind and what a model used far
# more often than they hold a value.
_SENSITIVE_KEY = re.compile(
    r"(^|_)[a-z0-9]*(passwords?|passwds?|pwds?|secret|token|api_?keys?|access_?keys?|private_?keys?|secretkeys?|credentials?|dsns?|connection_?strings?)(_|$)"
)
# The same words standing apart. A name that matches only the rule above is glued: see _left_to_the_word_rule.
_SEPARATED_KEY = re.compile(
    r"(^|_)(passwords?|passwds?|pwds?|secret|token|api_keys?|access_keys?|private_keys?|credentials?|dsns?|connection_strings?)(_|$)|[a-z0-9]_pass$"
)
# "pass" as a password's short name: the last word after another one (DB_PASS, mysqlPass), or PGPASS. Alone it is a result
# (pass: true), glued it is another word (bypass, compass), and after these words it is a run or a check that passed,
# unless the name is in capitals: an environment variable holds the value itself (E2E_PASS).
_SHORT_PASSWORD_KEY = re.compile(r"[a-z0-9]_pass$|(^|_)pgpass$")
_PASS_OF_A_RUN = re.compile(
    r"(^|_)(first|second|third|fourth|last|final|next|prev|previous|by|single|multi|test|tests|unit|e2e|lint|check|checks|build|gate|scan|summary|result|results|total|all)_pass$"
)
_NOT_SECRET_KEY = re.compile(
    r"(name|ref|url|uri|path|file|dir|ttl|length|count|min|max|timeout|mode|type|enabled|id|version|algorithm|alg|header|claim|issuer|audience|scope|policy)s?$"
)
_CAMEL_BOUNDARY = re.compile(r"([a-z0-9])([A-Z])")


def _normalize_key(key: str) -> str:
    return _CAMEL_BOUNDARY.sub(r"\1_\2", key).replace("-", "_").replace(".", "_").lower()
# The three line patterns below read a long line in linear time: each run of spaces can be split one way only (possessive
# quantifiers, lookahead on what follows a space), so a line of 200,000 tabs is read once. tests/test_redact_long_input.py
# holds the earlier patterns and checks these answer the same.
_KV_VALUE = r'''(?:[^"\r\n \t,]++|[ \t]*+,(?=[ \t]*+,)|[ \t,]++(?=[^"\r\n \t,])|[ \t,]++(?="))*+'''
_KEY_VALUE_LINE = re.compile(
    r'^([ \t]*+(?:-[ \t]*+)?(?:export[ \t]+)?"?([A-Za-z0-9_.\-]++)"?[ \t]*+[:=][ \t]*+)("?)(' + _KV_VALUE + r')("?[ \t]*+,?)[ \t]*+(\r?)$',
    re.M,
)
# _JSON_PAIR_PLAIN is _JSON_PAIR for quotes as they are, where the value's own quotes are escaped once.
_JSON_PAIR = re.compile(r'(\\?")([A-Za-z0-9_.\-]+)(\\?"[ \t]*:[ \t]*\\?")((?:[^"\\]|\\\\\\"|\\\\\\\\|\\[^"\\])*?)(\\?")')
_JSON_PAIR_PLAIN = re.compile(r'(")([A-Za-z0-9_.\-]+)("[ \t]*:[ \t]*")((?:[^"\\\r\n]|\\.)*+)(")')
# The pair inside a JSON string: its quotes escaped once, the value's own escapes with two or three backslashes. A value cut
# short ends with its line, or with the string that holds it.
_JSON_PAIR_ESCAPED = re.compile(r'(\\")([A-Za-z0-9_.\-]+)(\\"[ \t]*:[ \t]*\\")((?:[^"\\\r\n]|\\\\\\"|\\\\\\\\|\\{1,3}[^"\\\r\n])*+)(\\{0,2}"|\\{0,3}\r?$)', re.M)
# _JSON_PAIR_ESCAPED over lines: YAML folds a long string, and a shell script may break one.
_JSON_PAIR_LINES = re.compile(r'(\\")([A-Za-z0-9_.\-]+)(\\"[ \t]*:[ \t]*\\")((?:[^"\\]|\\\\\\"|\\\\\\\\|\\{1,3}[^"\\])*+)(\\")')
_ENV_VALUE = r'''(?:[^"\r\n \t]++|[ \t]++(?=[^\r\n \t]))*+'''
_ENV_LIST_YAML = re.compile(
    r'^([ \t]*+(?:-[ \t]*+)?name:[ \t]*+"?([A-Za-z0-9_.\-]++)"?[ \t]*+\r?\n[ \t]*+value:[ \t]*+)("?)(' + _ENV_VALUE + r')("?)[ \t]*+(\r?)$',
    re.M,
)
_ENV_LIST_JSON = re.compile(r'("name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)"[ \t]*,[ \t\r\n]*"value"[ \t]*:[ \t]*")((?:[^"\\]|\\.)*+)(")')
# The same entry whose value has no closing quote on its line, as a cut answer ends.
_ENV_CUT_JSON = re.compile(r'("name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)"[ \t]*,[ \t\r\n]*"value"[ \t]*:[ \t]*")((?:[^"\\\r\n]|\\.)++)(\\?)$', re.M)
# _ENV_LIST_JSON with the value written before the name.
_ENV_VALUE_FIRST_JSON = re.compile(r'("value"[ \t]*:[ \t]*")((?:[^"\\\r\n]|\\.)*+)("[ \t]*,[ \t\r\n]*"name"[ \t]*:[ \t]*"([A-Za-z0-9_.\-]+)")')
# The entry inside a JSON string, its quotes escaped once and its line breaks spelled; its value reads and
# ends as _JSON_PAIR_ESCAPED's.
_ENV_LIST_ESCAPED = re.compile(r'(\\"name\\"(?:[ \t]|\\[nrt])*+:(?:[ \t]|\\[nrt])*+\\"([A-Za-z0-9_.\-]+)\\"(?:[ \t]|\\[nrt])*+,(?:[ \t]|\\[nrt])*+\\"value\\"(?:[ \t]|\\[nrt])*+:(?:[ \t]|\\[nrt])*+\\")((?:[^"\\\r\n]|\\\\\\"|\\\\\\\\|\\{1,3}[^"\\\r\n])*+)(\\{0,2}"|\\{0,3}\r?$)', re.M)
_ENV_VALUE_FIRST_ESCAPED = re.compile(r'(\\"value\\"(?:[ \t]|\\[nrt])*+:(?:[ \t]|\\[nrt])*+\\")((?:[^"\\\r\n]|\\\\\\"|\\\\\\\\|\\{1,3}[^"\\\r\n])*+)(\\"(?:[ \t]|\\[nrt])*+,(?:[ \t]|\\[nrt])*+\\"name\\"(?:[ \t]|\\[nrt])*+:(?:[ \t]|\\[nrt])*+\\"([A-Za-z0-9_.\-]+)\\")')
# The `name:` line of an env entry, whose `value:` on the next line may go over several lines.
_ENV_NAME_LINE = re.compile(r'^[ \t]*(?:-[ \t]+)?name:[ \t]*"?([A-Za-z0-9_.\-]+)"?[ \t]*\r?$')


def _env_name(key: str, above: str) -> str:
    """The name an env entry's `value` key stands under, when the line above says a credential's; else the key."""
    if key != "value":
        return key
    m = _ENV_NAME_LINE.match(above)
    return m.group(1) if m and _key_is_sensitive(m.group(1)) else key

_HARMLESS = {"true", "false", "yes", "no", "on", "off", "none", "auto", "default"}


def _only_number_characters(v: str) -> bool:
    """A count or a duration, in ASCII digits as in Go: digits of another width are no number a program prints."""
    return not v.strip("0123456789.-msh")


def _value_looks_harmless(v: str) -> bool:
    v = v.strip()
    if v in ("", "null", "~", "[]", "{}", "[", "{", "|", ">", "|-", ">-"):
        return True
    if v.startswith("<REDACTED") or v.startswith("<set to the key") or v.startswith("<EMAIL"):
        return True
    if v.lower() in _HARMLESS:
        return True
    return _only_number_characters(v)


def _is_short_password(key: str) -> bool:
    k = _normalize_key(key.lstrip("-"))
    return bool(_SHORT_PASSWORD_KEY.search(k)) and (key == key.upper() or not _PASS_OF_A_RUN.search(k))


# A word every sensitive key holds. They look ahead of the key-name rules: nearly all text holds none.
_CREDENTIAL_WORDS = ("pass", "pwd", "secret", "token", "key", "credential", "dsn", "connection")
_ANY_CREDENTIAL_WORD = re.compile("|".join(_CREDENTIAL_WORDS), re.I | re.A)
_LOWER_CREDENTIAL_WORD = re.compile("|".join(_CREDENTIAL_WORDS))  # on a text in lower case: several times as fast
_PROVIDER_PREFIXES = ("sk-", "AIza", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "xox", "hf_")


def _holds_credential_word(text: str) -> bool:
    lower = text.lower()
    for word in _CREDENTIAL_WORDS:
        if word in lower:
            return True
    return False


def _may_read_fold(text: str, *words: str) -> bool:
    """Whether text may hold one of the words to a case-insensitive rule, which folds ASCII letters only (re.A)."""
    lower = text.lower()
    return any(word in lower for word in words)


def _key_is_sensitive(key: str) -> bool:
    if not _holds_credential_word(key):
        return False
    k = _normalize_key(key)
    return (bool(_SENSITIVE_KEY.search(k)) and not _NOT_SECRET_KEY.search(k)) or _is_short_password(key)


# The key's last word says the value itself is the credential, so a number there is one. Under password_expiry_days,
# token or secret a number may be a setting or a count, and hiding it would change what the reader is told.
_CREDENTIAL_LAST_WORD = re.compile(r"(^|_)[a-z0-9]*(password|passwd|pwd|api_?key|access_?key|secret_?key|private_?key|client_?secret)$|[a-z0-9]_pass$|(^|_)pgpass$")
# The shell's own variables, as the shell spells them: PWD=/app says where a process runs. DB_PWD=/x, and an ODBC
# connection string's Pwd=/x, are a password whatever they look like.
_WORKING_DIRECTORY_KEY = re.compile(r"^(PWD|OLDPWD|pwd|oldpwd)$")
_PATH_SHAPED = re.compile(r"^(~|\.{1,2})?(/[A-Za-z0-9._~\-]*)*$")
# A directory with a space, past its first part: /fake pass cannot be told from a value, /home/me/My Docs can.
_PATH_WITH_SPACES = re.compile(r"^/[A-Za-z0-9._~\-]+(/[A-Za-z0-9._~\- ]*)+$")
# Two humps in one part of a path read as encoded text.
_ENCODED_PATH_PART = re.compile(r"[a-z0-9][A-Z][^/]*[a-z0-9][A-Z]")


def is_working_directory(key: str, value: str) -> bool:
    """In the shell's own capitals the name says where a process runs. In lower case it may as well be a password's
    abbreviation, so a value that reads as encoded text goes."""
    if not _WORKING_DIRECTORY_KEY.match(key):
        return False
    v = value.strip()
    if key == key.upper():
        return bool(_PATH_SHAPED.match(v) or _PATH_WITH_SPACES.match(v))
    return bool(_PATH_SHAPED.match(v)) and not _ENCODED_PATH_PART.search(v)


# Keys charts use for the name of a Secret that holds the value (existingSecret, tlsSecret), and for the name of its
# namespace (secretNamespace).
_NAMES_A_SECRET_OBJECT = re.compile(r"(^|_)(existing|tls|ssl|ca|cert|certificate|pull|image_pull)_?secret$|(^|_)namespaces?$")


def _reads_as_a_name(v: str) -> bool:
    return bool(_NAME_SHAPED.match(v)) and (any(c in v for c in "-./") or not any(c.isdigit() for c in v))


def _names_an_object(key: str, value: str) -> bool:
    """The name is what a reader needs and holds nothing. In capitals the key is an environment variable, which holds the
    value itself."""
    return key != key.upper() and bool(_NAMES_A_SECRET_OBJECT.search(_normalize_key(key))) and _reads_as_a_name(value.strip())


def _counts_what_passed(normalized_key: str, value: str) -> bool:
    """A small number under a short name (foo_pass: 3) is a count; no password is that short."""
    return len(value) < 4 and len(normalized_key) > 5 and normalized_key.endswith("_pass")


# What follows KEY=word reads as more of a command line: another assignment, a path, or a word and its flag. Anything else
# cannot be told from a value with spaces.
_COMMAND_AFTER = re.compile(r"^[ \t]+(?:[A-Za-z_][A-Za-z0-9_]*=|[./~][^ \t]*(?:[ \t]|$)|[A-Za-z0-9_.\-]+[ \t]+-{1,2}[A-Za-z])")


def _left_to_the_word_rule(key: str, line: str, word: Optional[re.Pattern] = None) -> bool:
    """KEY=word stays with the rule for a line's words when the command after the word is not the value: always under a
    glued name, as PGPASSWORD=x psql has to, and under a name standing apart when the rest reads as a command. Whatever that
    rule cannot read as one word is masked to the end of the line."""
    m = (word or _INLINE_PAIR).search(line)
    if not m or m.group(2) != key:
        return False
    separated = bool(_SEPARATED_KEY.search(_normalize_key(key)))
    after = line[m.end():m.end() + 1]
    if after in ("", " ", "\t"):
        return not separated or bool(_COMMAND_AFTER.match(line[m.end():]))
    return not separated and after == "}" and m.group(4).startswith("${")


def _value_stays(key: str, value: str) -> bool:
    """Whether a sensitive key's text value is left as it is."""
    if is_working_directory(key, value) or _names_an_object(key, value):
        return True
    if not _value_looks_harmless(value):
        return False
    v = value.strip()
    k = _normalize_key(key)
    return not v or not _only_number_characters(v) or not _CREDENTIAL_LAST_WORD.search(k) or _counts_what_passed(k, v)


def _holds_credential(key: str, value: Any) -> bool:
    """Whether a decoded member's value is a credential by its key. true, false and null say nothing."""
    if not _key_is_sensitive(key):
        return False
    if isinstance(value, str):
        return not _value_stays(key, value)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    k = _normalize_key(key)
    return bool(_CREDENTIAL_LAST_WORD.search(k)) and not _counts_what_passed(k, str(value))


# A value given as a YAML block (token: |, password: >-) is on the lines below the key, which the line rules do not read.
# A value that holds a double quote and a long plain scalar that goes on over lines are read here, not by the line rules.
# Go twin: services/pkg/redact/quoted_lines.go.

# _KEY_VALUE_LINE's prefix with all of the rest of the line as the value.
_VALUE_LINE = re.compile(r'^([ \t]*+(?:-[ \t]*+)?(?:export[ \t]+)?"?([A-Za-z0-9_.\-]++)"?[ \t]*+[:=][ \t]*+)((?:[^ \t\r\n]++|[ \t]++(?=[^ \t\r\n]))*+)([ \t]*+\r?)$')


def _closing_quote(s: str) -> int:
    """The index after the quote that closes the one s starts with, -1 if none does."""
    i = 1
    while i < len(s):
        if s[i] == "\\" and s[0] == '"':
            i += 1
        elif s[i] == "'" and s[0] == "'" and s[i + 1:i + 2] == "'":
            i += 1
        elif s[i] == s[0]:
            return i + 1
        i += 1
    return -1


def _quote_mask(key: str, value: str) -> Optional[str]:
    """value, which holds a double quote, with the credential out; None when it is left to the other rules."""
    placeholder = "<REDACTED:" + key + ">"
    first = value[0]
    if first in "|>":
        return None
    if first in "{[":
        t = value.rstrip(", ")
        if len(t) == 1 or t.endswith(("}", "]")):
            return None  # a mapping or a list, whose members have their own keys
    elif first in "\"'":
        end = _closing_quote(value)
        if end > 0:
            inner, rest = value[1:end - 1], value[end:]
            after = rest.strip()
            if not rest.strip("}], \t") or after.startswith(",") or (after and rest[0] in " \t"):
                if '"' not in inner or _value_stays(key, inner):
                    return None
                return first + placeholder + first + rest
    body, comma = value, ""
    t = value.rstrip(" \t")
    if t.endswith(","):
        body, comma = t[:-1].rstrip(" \t"), ","
    if _value_stays(key, body):
        return None
    if len(body) > 1 and body[0] in "\"'" and body[-1] == body[0]:
        return body[0] + placeholder + body[0] + comma
    return placeholder + comma


def _mask_quoted_lines(text: str, stats: Stats) -> str:
    """Mask a credential's value that holds a double quote, to the end of its line."""
    if '"' not in text:
        return text
    lines = text.split("\n")
    for i, line in enumerate(lines):
        # the key is a credential's, or an env entry's `value`: the rest need no regex
        if '"' not in line or not ("value" in line or _holds_credential_word(line)):
            continue
        m = _VALUE_LINE.match(line)
        if not m or '"' not in m.group(3):
            continue
        name = _env_name(m.group(2), lines[i - 1]) if i > 0 else m.group(2)
        if not _key_is_sensitive(name) or _left_to_the_word_rule(m.group(2), line):
            continue
        value = _quote_mask(name, m.group(3))
        if value is not None:
            lines[i] = m.group(1) + value + m.group(4)
            stats.add("key_name", 1)
    return "\n".join(lines)


# A `key: value` line whose plain value has spaces. Group 1 = what stands before the key, 2 = the key, 3 = the value.
_FOLDED_KEY = re.compile(r"""^([ \t]*+(?:-[ \t]++)?)"?([A-Za-z0-9_.\-]++)"?[ \t]*+:[ \t]++([^ \t\r\n"'|>\[{#<][^\r\n]*+)(\r?)$""")
# A YAML writer folds a plain scalar at a space once its line is about 80 columns long.
_FOLD_AT = 60


def _mask_folded_values(text: str, stats: Stats) -> str:
    """Replace a credential's plain value that goes on over deeper lines with one placeholder."""
    if "\n" not in text:
        return text
    lines = text.split("\n")
    out, i = [], 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        if len(line.encode("utf-8", "replace")) < _FOLD_AT:
            continue
        m = _FOLDED_KEY.match(line)
        if not m or " " not in m.group(3):
            continue
        name = _env_name(m.group(2), lines[i - 2]) if i > 1 else m.group(2)
        if not _key_is_sensitive(name) or _value_stays(name, m.group(3)):
            continue
        end = i
        while end < len(lines):
            nxt = lines[end].strip()
            if (not nxt or _indent_of(lines[end]) <= len(m.group(1)) or ": " in nxt or nxt.endswith(":")
                    or nxt.startswith(("- ", "#"))):
                break
            end += 1
        if end == i:
            continue
        out[-1] = line[:m.start(3)] + "<REDACTED:" + name + ">" + m.group(4)
        stats.add("key_name", 1)
        i = end
    return "\n".join(out)


_BLOCK_KEY = re.compile(r"""^([ \t]*(?:-[ \t]+)?)"?([A-Za-z0-9_.\-]+)"?[ \t]*:[ \t]*[|>][0-9+\-]*[ \t]*(?:#.*)?\r?$""")


def _indent_of(line: str) -> int:
    return len(line) - len(line.lstrip(" \t"))


def _mask_block_values(text: str, stats: Stats) -> str:
    """Replace a sensitive key's block with one placeholder. The block is what sits deeper than the key, as in YAML; the
    key's next sibling and blank lines after the block stay."""
    if "|" not in text and ">" not in text:
        return text
    lines = text.split("\n")
    out: list = []
    i = 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        if ":" not in line or ("|" not in line and ">" not in line):
            continue
        m = _BLOCK_KEY.match(line)
        if not m:
            continue
        name = _env_name(m.group(2), lines[i - 2]) if i >= 2 else m.group(2)
        if not _key_is_sensitive(name):
            continue
        first, end = None, i
        for j in range(i, len(lines)):
            if not lines[j].strip():
                continue
            if _indent_of(lines[j]) <= len(m.group(1)):
                break
            first = first if first is not None else lines[j]
            end = j + 1
        if first is None:
            continue
        cr = "\r" if first.endswith("\r") else ""
        out.append(first[:_indent_of(first)] + "<REDACTED:" + name + ">" + cr)
        stats.add("key_name", 1)
        i = end
    return "\n".join(out)


# A key with nothing after it, whose value may be the list on the lines below, and one item of that list.
_LIST_KEY = re.compile(r"""^([ \t]*(?:-[ \t]+)?)"?([A-Za-z0-9_.\-]+)"?[ \t]*:[ \t]*(?:#.*)?\r?$""")
_LIST_ITEM_HEAD = re.compile(r"^([ \t]*-)([ \t].*)$", re.S)


def _list_item(line: str):
    """The three parts of a list item line: the indent, the dash and the space after it, the value, and the space and the
    carriage return after the value. None for a line that is not an item."""
    m = _LIST_ITEM_HEAD.match(line)
    if m is None:
        return None
    rest = m.group(2)
    body = rest.lstrip(" \t")
    cr = "\r" if body.endswith("\r") else ""
    core = body[:len(body) - len(cr)]
    value = core.rstrip(" \t")
    return m.group(1) + rest[:len(rest) - len(body)], value, core[len(value):] + cr

# A key and the bracket of its list, in any quote and any level of escaping, or at the line's start: in a sentence a word
# before a colon is not one.
_JSON_LIST_OPENS = re.compile(r"""["']([A-Za-z0-9_.\-]+)\\*["'][ \t]*:[ \t\r\n]*\[|^[ \t]*(?:-[ \t]+)?([A-Za-z0-9_.\-]+)[ \t]*:[ \t]*\[""", re.M)
# A line that goes on with a list: a string, a bracket, or one word.
_JSON_LIST_LINE_STARTS = re.compile(r"""^[ \t]*(?:\\*["'\[\]{}]|[^ \t\r\n,"'\\\[\]{}:]+[ \t]*(?:[,\]}]|\r?$))""")
_JSON_LIST_WORD = re.compile(r"""[^ \t\r\n,"'\\\[\]{}]+""")
# What a mapping inside a list can change: its depth, or a string that may hold a brace.
_JSON_LIST_MAPPING_STOP = re.compile(r"""[{}"'\\]""")
# What a list can go on with besides a word.
_JSON_LIST_SKIP = re.compile(r"[ \t\r,]+")


def _json_list_openings(text: str) -> list:
    """The sensitive keys' lists in text, in order: (start, end, key, quote). A key at the line's start whose list closes on
    that line is the line rule's."""
    out = []
    for m in _JSON_LIST_OPENS.finditer(text):
        if m.group(1) is None:
            key = m.group(2)
            line_end = len(text)
            for stop in ("\r", "\n"):
                at = text.find(stop, m.end())
                if at != -1:
                    line_end = min(line_end, at)
            if _key_is_sensitive(key) and "]" not in text[m.end():line_end]:
                out.append((m.start(), m.end(), key, '"'))
            continue
        if _key_is_sensitive(m.group(1)):
            start = m.start()
            while start > 0 and text[start - 1] == "\\":
                start -= 1
            out.append((start, m.end(), m.group(1), text[start:m.start() + 1]))
    return out


def _quote_at(text: str, i: int) -> Optional[int]:
    """How many backslashes come before the quote that opens a string at text[i], None if none opens there."""
    j = i
    while j < len(text) and text[j] == "\\":
        j += 1
    return j - i if j < len(text) and text[j] in "\"'" else None


def _line_string_end(text: str, i: int, level: int) -> Tuple[int, bool]:
    """The index after the string that opens at text[i] with level backslashes, which ends with its line at the latest: a
    text cut short has no closing quote. The second value says whether it had one."""
    opening = i + level
    quote = text[opening]
    step = 2 * (level + 1)
    j = opening + 1
    while j < len(text):
        c = text[j]
        if c in "\r\n":
            return j, False
        if c == quote:
            run = 0
            k = j - 1
            while k > opening and text[k] == "\\":
                run += 1
                k -= 1
            if run % step == level:
                return j + 1, True
        j += 1
    return len(text), False


def _next_line_goes_on_with_a_list(text: str, i: int) -> bool:
    """The first line after text[i] with anything on it reads as more of a list."""
    while i < len(text):
        end = text.find("\n", i)
        end = len(text) if end == -1 else end
        line = text[i:end]
        if line.strip(" \t\r\n\f\v"):
            return bool(_JSON_LIST_LINE_STARTS.match(line))
        i = end + 1
    return True


def _mask_json_lists(text: str, stats: Stats) -> str:
    """Mask each item of a sensitive key's list in text, which a parser cannot read when it is a log line or was cut short: at
    any depth of lists, past mappings, in any quote. A mapping has its own keys, a count or a state stays as it does on the
    key's own line, and the list ends at its bracket or the first line that does not read as one. One pass over the text,
    however lists nest."""
    if "[" not in text:
        return text
    openings = _json_list_openings(text)
    if not openings:
        return text
    out: list = []
    written = [0]

    def _mask(start: int, end: int, key: str, quote: str, value: str) -> None:
        if _value_stays(key, value):
            return
        out.append(text[written[0]:start])
        out.append(quote + "<REDACTED:" + key + ">" + quote)
        written[0] = end
        stats.add("key_name", 1)

    stack: list = []  # [key, quote, depth, mappings]
    following = 0
    i = 0
    while i < len(text):
        while following < len(openings) and openings[following][0] < i:
            following += 1
        if not stack and following == len(openings):
            break
        if following < len(openings) and (not stack or (stack[-1][3] > 0 and openings[following][0] == i)):
            stack.append([openings[following][2], openings[following][3], 1, 0])
            i = openings[following][1]
            following += 1
            continue
        top = stack[-1]
        if top[3] > 0:
            stop = _JSON_LIST_MAPPING_STOP.search(text, i)
            at = stop.start() if stop else len(text)
            if following < len(openings) and openings[following][0] <= at:
                i = openings[following][0]
                continue
            i = at
            if not stop:
                break
            level = _quote_at(text, i)
            if level is not None:
                i = _line_string_end(text, i, level)[0]
            else:
                c = text[i]
                top[3] += 1 if c == "{" else -1 if c == "}" else 0
                i += 1
            continue
        level = _quote_at(text, i)
        if level is not None:
            end, closed = _line_string_end(text, i, level)
            first = i + level + 1
            _mask(i, end, top[0], text[i:first], text[first:end - level - 1] if closed else text[first:end])
            i = end
            continue
        c = text[i]
        if c == "\n":
            if not _next_line_goes_on_with_a_list(text, i + 1):
                stack.clear()
            i += 1
        elif c == "\\":
            i += 1
        elif c == "[":
            top[2] += 1
            i += 1
        elif c == "]":
            top[2] -= 1
            if top[2] == 0:
                stack.pop()
            i += 1
        elif c == "{":
            top[3] = 1
            i += 1
        elif c == "}":
            stack.pop()
            i += 1
        else:
            skipped = _JSON_LIST_SKIP.match(text, i)
            if skipped:
                i = skipped.end()
                continue
            word = _JSON_LIST_WORD.match(text, i)
            _mask(i, word.end(), top[0], top[1], word.group(0))
            i = word.end()
    if not written[0]:
        return text
    out.append(text[written[0]:])
    return "".join(out)


def _mask_list_values(text: str, stats: Stats) -> str:
    """Replace each item of a sensitive key's list on the lines below it, which the line rules read as words with no key.
    An item that is a mapping has its own keys, and a count or a state stays as it does on the key's own line."""
    if "\n" not in text:
        return text
    lines = text.split("\n")
    for i, line in enumerate(lines):
        # the first colon has nothing after it but space or a comment, without a regex for each line
        colon = line.find(":")
        rest = line[colon + 1:].lstrip(" \t") if colon != -1 else None
        if rest is None or (rest and rest != "\r" and rest[0] != "#"):
            continue
        m = _LIST_KEY.match(line)
        if not m or not _key_is_sensitive(m.group(2)):
            continue
        for j in range(i + 1, len(lines)):
            item = _list_item(lines[j])
            if not item or _indent_of(lines[j]) < len(m.group(1)):
                break
            head, value, tail = item
            quote = ""
            if len(value) >= 2 and value[0] in "\"'" and value[-1] == value[0]:
                value, quote = value[1:-1], value[0]
            if (not quote and (": " in value or value.endswith(":"))) or _value_stays(m.group(2), value):
                continue
            lines[j] = head + quote + "<REDACTED:" + m.group(2) + ">" + quote + tail
            stats.add("key_name", 1)
    return "\n".join(lines)


# A credential among the words of a line (a log line, a command, a connection string, a URL's query). Prose reads the same
# way ("invalid password: too short"), so only key=value counts there, or a quoted value after = or :, and only a key whose
# last word is the credential: password_policy=strict and token_count=5 are settings.
_INLINE_WORD = r"(?:passwords?|passwds?|pwds?|secret|token|api[_.\-]?keys?|access[_.\-]?keys?|private[_.\-]?keys?|secret[_.\-]?keys?|credentials?|dsns?|connection[_.\-]?strings?|pgpass|[_.\-]pass)"
_INLINE_KEY = r"([A-Za-z0-9_.\-]*?" + _INLINE_WORD + r")"
_INLINE_BEFORE = r"""(--from-file=["']?|^|[^A-Za-z0-9_.\-])"""
# ASCII as in Go, whose \s has no other spaces, so both stop a value at the same place.
_INLINE_PAIR = re.compile(_INLINE_BEFORE + _INLINE_KEY + r"(=)((?:%[0-9A-Fa-f]{2}|[^\s\"'\\&;,)\]}|={*%<>\[(])[^\s\"'\\&;,)\]}|]*+(?:[\"'\\]++[^\s\"'\\&;,)\]}|]++)*+)", re.I | re.A)
# ''value'' is 'value' inside a single-quoted YAML scalar, whose own quote is never taken: the scalar would end early.
_INLINE_QUOTED = re.compile(
    _INLINE_BEFORE + _INLINE_KEY + r"""(["'\\]*[ \t]*[=:][ \t]*)("(?:[^"\\\r\n]|\\.)*+"(?:[^\s,;&)\]}"'<>]++"?+)*+"""
    r"""|''[^\s'][^'\r\n]*+(?:''[^\s,;&)\]}"'\\<>]++)*+(?:'')?+|'[^'\r\n]*+'(?:[^\s,;&)\]}"'<>]++'?+)*+|\\"[^"\\\r\n]*\\")""",
    re.I | re.A,
)
# What says a state or a place for a value, not the value (token=expired, password=$DB_PASSWORD, password=%s), and the key
# every Ollama client sends for none.
_INLINE_NOT_A_VALUE = _HARMLESS | {"null", "nil", "empty", "set", "unset", "missing", "required", "invalid", "expired", "redacted", "hidden", "masked", "undefined", "unknown", "ollama"}
_INLINE_REFERENCE = re.compile(r"^(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%[a-z#+]{1,2}|\*+)$")
# These words also name an object: in a Kubernetes log secret=kube-system/my-tls is a Secret, not its value.
_INLINE_NAMES_AN_OBJECT = re.compile(r"(secret|credentials?)$")
_NAME_SHAPED = re.compile(r"^[a-z0-9._/\-]+$")


def _inline_value_stays(key: str, value: str) -> bool:
    v = value.strip("\\\"'").strip()
    if not v or v.startswith("<REDACTED") or v.lower() in _INLINE_NOT_A_VALUE or _INLINE_REFERENCE.match(v):
        return True
    if is_working_directory(key, v):
        return True
    k = _normalize_key(key.lstrip("-"))
    if k.endswith("pass") and not _is_short_password(key):
        return True  # pass=ok, first_pass=done
    credential = bool(_CREDENTIAL_LAST_WORD.search(k))
    if _only_number_characters(v) and (not credential or _counts_what_passed(k, v)):
        return True  # token=5, secret=3, foo_pass=3: a count or a duration
    # In capitals the key is an environment variable, which holds the value itself.
    if credential or key == key.upper() or not _INLINE_NAMES_AN_OBJECT.search(k):
        return False
    return _reads_as_a_name(v)


def _file_after_a_key(before: str, value: str) -> bool:
    """kubectl's --from-file=[key=]source names a file under the key, whatever the key says."""
    return before.lower().startswith("--from-file=") and ("/" in value or "." in value)


# What closes the text a value stands in, at the end of the value: the quote and the ":" or "." of exec: "… x=y": …
# A quote with anything else after it is part of the value.
def _split_pair_closing(value: str) -> Tuple[str, str]:
    """An unquoted value without what closes the text around it, and that: pairClosing in Go."""
    if not value.endswith((":", ".")):
        return value, ""
    closing = value[len(value.rstrip("\"'\\:.")) :].lstrip(":.")
    return value[: len(value) - len(closing)], closing


def _split_quoted_closing(value: str) -> Tuple[str, str]:
    """The same for a quoted value, whose own quote stays with it: quotedClosing in Go."""
    bare = value.rstrip(":.")
    if bare == value or not bare.endswith(('"', "'")):
        return value, ""
    return bare, value[len(bare) :]


def _mask_inline_pair(m: re.Match) -> str:
    key = m.group(2)
    value, closing = _split_pair_closing(m.group(4))
    if _inline_value_stays(key, value) or _file_after_a_key(m.group(1), value):
        return m.group(0)
    return m.group(1) + key + m.group(3) + "<REDACTED:" + key.lstrip("-") + ">" + closing


def _mask_inline_quoted(m: re.Match) -> str:
    key = m.group(2)
    value, closing = _split_quoted_closing(m.group(4))
    if _inline_value_stays(key, value) or _file_after_a_key(m.group(1), value):
        return m.group(0)
    quote = '\\"' if value.startswith("\\") else "''" if value.startswith("''") else value[0]
    return m.group(1) + key + m.group(3) + quote + "<REDACTED:" + key.lstrip("-") + ">" + quote + closing


# --- value-pattern rules --------------------------------------------------------

# re.A, as in Go: a word boundary is one of ASCII word characters, so a value written right after a Korean word, as in 키는ghp_,
# starts where it starts. It leaves \s only the ASCII spaces, so the rules name the others too.
_SPACE_CHARS = r"\s\x1c-\x1f\x85\xa0  -     　"
_SPACE = "[" + _SPACE_CHARS + "]"
# A private key block and a URL's password are found by short loops: one regex over "BEGIN ... lazily ... END" or over
# "scheme://user:password@" re-reads the rest of the text from every start, and a text of 200,000 characters made of
# starts with no end took minutes.
_PK_BEGIN = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_PK_END = re.compile(r"-----END [A-Z0-9 ]*PRIVATE KEY-----")


def _sub_private_key(text: str, stats: Stats) -> str:
    """Every block from a BEGIN line to the next END line; once a BEGIN has no END after it, no later one has either."""
    out, at, n = [], 0, 0
    while True:
        b = _PK_BEGIN.search(text, at)
        if not b:
            break
        e = _PK_END.search(text, b.end())
        if not e:
            break
        out.append(text[at:b.start()])
        out.append("<REDACTED:private_key>")
        at, n = e.end(), n + 1
    if not n:
        return text
    out.append(text[at:])
    stats.add("private_key", n)
    return "".join(out)


# The scheme is looked for at the start of a run of scheme characters only (digits and signs before the letter are kept
# as they were), and a password field that ended without an "@" is remembered so it is not read again from the next start.
# The user's name may be empty (redis://:password@host). Go twin: services/pkg/redact/url.go.
_URL_HEAD = re.compile(r"""(?<![A-Za-z0-9+.\-])([0-9+.\-]*+)([A-Za-z][A-Za-z0-9+.\-]*+://[^:/\s@"']*+:)""", re.A)
_URL_STOP = re.compile(r"""[@\s"']""", re.A)
_URL_AUTHORITY_END = re.compile(r"""[/?#,\s"']""", re.A)
_URL_MASK = "<REDACTED:password>"
# A web address whose userinfo is one long word, as an access token is put there.
_URL_TOKEN = re.compile(r"(https?://)([A-Za-z0-9_\-.~%+=]{16,})@", re.I | re.A)


def _url_token(m: re.Match) -> str:
    word = m.group(2)
    if not any(c in "0123456789" for c in word) or not any(c.isascii() and c.isalpha() for c in word):
        return m.group(0)
    return m.group(1) + _URL_MASK + "@"


def _sub_url_credentials(text: str, stats: Stats) -> str:
    """What stands between a URL's userinfo colon and its "@". A password may hold "@": it goes from the colon to the
    first "@", and on to the last one before the path that follows."""
    out, at, n, dead = [], 0, 0, -1
    for h in _URL_HEAD.finditer(text):
        p = h.end()
        if h.start(2) < at or p < dead:
            continue
        s = _URL_STOP.search(text, p)
        cut = s.start() if s else len(text)
        if cut == len(text) or text[cut] != "@":
            dead = cut
            continue
        end = _URL_AUTHORITY_END.search(text, cut)
        cut = text.rfind("@", cut, end.start() if end else len(text))
        # or the whole userinfo is that mark
        marked = text[p:cut] == _URL_MASK or (text[p:cut] == "password>" and text[h.start(2) : p].endswith("://<REDACTED:"))
        if cut == p or marked:
            continue  # nothing there, or masked before: it stays as it is and is not counted again
        out.append(text[at:p])
        out.append(_URL_MASK)
        at, n = cut, n + 1
    if n:
        out.append(text[at:])
        text = "".join(out)
        stats.add("url_credentials", n)
    return _sub_count(_URL_TOKEN, text, _url_token, stats, "url_credentials")


_AUTHORIZATION = re.compile(r"\b(Bearer|Basic)" + _SPACE + r"+([A-Za-z0-9._~+/=\-]{16,})(:[ \t\r\n]|:\Z)?",
                            re.I | re.A)


def _authorization_sub(m: re.Match) -> str:
    after = m.group(3) or ""
    if after and "\n" in m.group(0)[:len(m.group(0)) - len(after)]:
        return m.group(0)  # `type: Bearer` with a key on the next line
    return m.group(1) + " <REDACTED:token>" + after


# The addresses whose path is the credential, as their vendors document them: Slack's incoming webhooks (docs.slack.dev, its
# GovSlack domain too) and workflow triggers (slack.com/help), Discord's webhook id and token (docs.discord.com;
# discordapp.com and the PTB and Canary clients' hosts serve the same API). Group 1 = the character before the host,
# 2 = through the fixed part of the path, 3 = the rest, 4 = what a template writes next.
_WEBHOOK_URL = re.compile(
    r"(^|[^a-z0-9.\-])((?:hooks\.slack(?:-gov)?\.com(?::[0-9]{1,5})?/(?:services|triggers)/"
    r"|(?:(?:canary|ptb)\.)?discord(?:app)?\.com(?::[0-9]{1,5})?/api/(?:v[0-9]+/)?webhooks/))([a-z0-9_\-/]{8,})([<${]?)",
    re.I | re.A,
)
# An Azure Logic Apps callback address, which Teams workflows post to; its `sig` is the credential (learn.microsoft.com,
# logic-apps-http-endpoint). The whole address is one match, so a line of them is read once.
_LOGIC_APP_URL = re.compile(r"""\.logic\.azure\.com(?::[0-9]{1,5})?/[^ \t\r\n"'<>]*""", re.I | re.A)
_LOGIC_APP_SIG = re.compile(r"((?:[?&]|&amp;|\\u0026)sig=)[a-z0-9_\-%]{16,}", re.I | re.A)


def _webhook_sub(m: re.Match) -> str:
    if m.group(4) and m.group(3).endswith("/"):
        return m.group(0)  # `…/T000/<token>`: a template, not an address
    return m.group(1) + m.group(2) + "<REDACTED:webhook>" + m.group(4)


# Only the first "eyJ" of a run is tried: the run ends in the same place for a later one, so the time grows with the
# text's length. Group 1 = the run through that eyJ.
_JWT = re.compile(
    r"(?<![A-Za-z0-9_\-])((?>[A-Za-z0-9_\-]*?\beyJ))[A-Za-z0-9_\-]{8,}+\.[A-Za-z0-9_\-]{8,}+\.[A-Za-z0-9_\-]{8,}\b", re.A
)
_AWS_ACCESS_KEY = re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b", re.A)
_AWS_SECRET_VALUE = re.compile(r"(aws_secret_access_key" + _SPACE + "*[:=]" + _SPACE + r'*"?)([A-Za-z0-9/+=]{40})', re.I | re.A)
# API keys by their published prefixes (the gitleaks rule set), with looser lengths since an error message may cut a
# key short. A bare sk- run counts only with an upper-case letter and a digit, which a Kubernetes name never has.
_PROVIDER_KEY = re.compile(
    r"\b(?:sk-[A-Za-z0-9_\-]{20,}|AIza[A-Za-z0-9_\-]{35}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}"
    r"|xox[abposr]-[A-Za-z0-9\-]{10,}|hf_[A-Za-z0-9]{30,})",
    re.A,
)
_UPPER_AND_DIGIT = re.compile(r"(?=.*[A-Z])(?=.*[0-9])")

# Model API keys this process uses, masked by value (a key with no published shape: Azure, a gateway's own).
_REMEMBERED: set = set()


def remember_secret(value: Optional[str]) -> None:
    """Mask this credential wherever text repeats it. Values under 12 characters are placeholders ("ollama")."""
    if value and len(value) >= 12:
        _REMEMBERED.add(value)


# Credentials a call holds in memory alone while it runs (hold_secret), each with the number of calls holding it. A run of
# _PIECE characters or more of one is masked, as a line break or a cut can leave a piece too short for the shape rules.
_HELD_SECRETS: Dict[str, int] = {}
_PIECE = 12


@contextmanager
def hold_secret(value: Optional[str]) -> Iterator[None]:
    """Mask this credential, and every run of _PIECE characters or more of it, wherever text repeats it until the block
    ends: a token a call is given and keeps nowhere else (claude_code._run). Values under _PIECE characters are not held."""
    if not value or len(value) < _PIECE:
        yield
        return
    _HELD_SECRETS[value] = _HELD_SECRETS.get(value, 0) + 1
    try:
        yield
    finally:
        if _HELD_SECRETS[value] > 1:
            _HELD_SECRETS[value] -= 1
        else:
            del _HELD_SECRETS[value]


def _mask_held_secrets(text: str, stats: Stats) -> str:
    """Each run of _PIECE characters or more of a held credential as <REDACTED:api_key>. Such a run holds one of the
    credential's parts of _PIECE // 2 characters that start at a multiple of _PIECE // 2: each place text holds one is
    grown both ways for as long as text goes on as the credential does."""
    step = _PIECE // 2
    spans = []
    for value in tuple(_HELD_SECRETS):
        for at in range(0, len(value) - step + 1, step):
            part = value[at:at + step]
            i = text.find(part)
            while i != -1:
                start, v = i, at
                while start > 0 and v > 0 and text[start - 1] == value[v - 1]:
                    start, v = start - 1, v - 1
                end, v = i + step, at + step
                while end < len(text) and v < len(value) and text[end] == value[v]:
                    end, v = end + 1, v + 1
                if end - start >= _PIECE:
                    spans.append((start, end))
                i = text.find(part, i + 1)
    if not spans:
        return text
    merged: list = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    out, written = [], 0
    for start, end in merged:
        out.append(text[written:start] + "<REDACTED:api_key>")
        written = end
    stats.add("provider_key", len(merged))
    return "".join(out) + text[written:]


def _provider_key(m: re.Match) -> str:
    k = m.group(0)
    if k.startswith("sk-") and not _UPPER_AND_DIGIT.match(k):
        return k
    return "<REDACTED:api_key>"

# An address is found from its "@": the name is what stands before it, from the first letter, digit or _ on, so the time
# grows with the text's length.
_EMAIL_HOST = re.compile(r"@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b", re.A)
_EMAIL_NAME = re.compile(r"[A-Za-z0-9._%+\-]*+", re.A)  # read on the text reversed
_KR_PHONE = re.compile(r"\b01[016789][-." + _SPACE_CHARS + r"]?\d{3,4}[-." + _SPACE_CHARS + r"]?\d{4}\b", re.A)
_KR_RRN = re.compile(r"\b\d{6}[-" + _SPACE_CHARS + r"]?[1-4]\d{6}\b", re.A)
_CARD = re.compile(r"\b\d{4}[-" + _SPACE_CHARS + r"]?\d{4}[-" + _SPACE_CHARS + r"]?\d{4}[-" + _SPACE_CHARS + r"]?\d{4}\b", re.A)


def _sub_count(pattern: re.Pattern, text: str, repl, stats: Stats, kind: str) -> str:
    n = 0

    def _r(m: re.Match) -> str:
        nonlocal n
        out = repl(m)
        if out != m.group(0):
            n += 1
        return out

    text = pattern.sub(_r, text)
    stats.add(kind, n)
    return text


def _sub_emails(text: str, repl: Callable[[str], str], stats: Stats) -> str:
    if "@" not in text:
        return text
    out, at, n, back = [], 0, 0, text[::-1]
    for host in _EMAIL_HOST.finditer(text):
        end = len(text) - host.start()
        start = max(at, host.start() - (_EMAIL_NAME.match(back, end).end() - end))
        if start > at or not at:  # right after an address the pattern this replaced took such a character too, as Go's does
            while start < host.start() and text[start] in ".%+-":
                start += 1
        if start == host.start():
            continue
        out += [text[at:start], repl(text[start : host.end()])]
        at, n = host.end(), n + 1
    stats.add("email", n)
    return "".join(out) + text[at:]


def _sub_on_credential_lines(pattern: re.Pattern, needs: str, text: str, repl, stats: Stats, kind: str) -> str:
    """_sub_count for a rule that reads one line at a time, on the lines holding a credential word and one of the characters
    of needs, which the rule cannot match without."""
    out: list = []
    written = 0
    at = 0
    lower, words = text.lower(), _LOWER_CREDENTIAL_WORD
    if len(lower) != len(text):  # a letter whose small one is longer: the places would not be the text's
        lower, words = text, _ANY_CREDENTIAL_WORD
    while True:
        m = words.search(lower, at)
        if not m:
            break
        start = text.rfind("\n", 0, m.start()) + 1
        end = text.find("\n", m.end())
        end = len(text) if end == -1 else end
        line = text[start:end]
        at = end
        for c in needs:
            if c in line:
                break
        else:
            continue
        replaced = _sub_count(pattern, line, repl, stats, kind)
        if replaced != line:
            out.append(text[written:start])
            out.append(replaced)
            written = end
    if not written:
        return text
    out.append(text[written:])
    return "".join(out)


# --- Secret documents -----------------------------------------------------------

_SECRET_PLACEHOLDER = "<REDACTED:secret>"
_LAST_APPLIED_NAME = "kubectl.kubernetes.io/last-applied-configuration"
_LAST_APPLIED = _LAST_APPLIED_NAME + ":"
# A Secret's values: its own two fields and the describe answer's data_values.
_SECRET_VALUE_FIELDS = ("data", "stringData", "data_values")

# A chart may quote the kind or put spaces after the colon; kubectl prints `kind: Secret`.
_SECRET_YAML_KIND = re.compile(r"""^[ \t]*(?:-[ \t]+)?["']?kind["']?[ \t]*:[ \t]*["']?Secret["']?[ \t]*\r?$""", re.M)
# `"kind": "Secret"`, or kubectl's own words in a refused patch, whose JSON does not say what it patches.
_SECRET_JSON_KIND = re.compile('"kind"' + _SPACE + "*:" + _SPACE + r'*"Secret"|\bKind=Secret\b', re.A)
# A field of a JSON Secret that holds its values, up to where the value starts.
_JSON_SECRET_FIELD = re.compile(r'"(data|stringData|data_values|kubectl\.kubernetes\.io/last-applied-configuration)"\s*:\s*')
# The same two as JSON in a string, its quotes escaped: a log line holding an object.
_ESCAPED_SECRET_KIND = re.compile(r'"kind(\\+)"\s*:\s*\\+"Secret\\+"')
_ESCAPED_SECRET_FIELD = re.compile(r'"(data|stringData|data_values|kubectl\.kubernetes\.io/last-applied-configuration)(\\+)"\s*:\s*')
# The same two in YAML's flow style, on one line or several: {kind: Secret, data: {key: value}}.
_SECRET_FLOW_KIND = re.compile(r"""[{,][ \t\r\n]*["']?kind["']?[ \t]*:[ \t]*["']?Secret["']?[ \t\r\n]*[,}]""")
_FLOW_SECRET_FIELD = re.compile(r"""[{,][ \t\r\n]*["']?(data|stringData|data_values|kubectl\.kubernetes\.io/last-applied-configuration)["']?[ \t]*:[ \t]*""")
# Past this many backslashes a quote is not read as JSON in a string.
_MAX_ESCAPE_LEVEL = 15


def _names_secret_yaml(text: str) -> bool:
    return "kind: Secret" in text or bool(_SECRET_YAML_KIND.search(text))


def _names_secret(text: str) -> bool:
    """The word comes first, so text that never says it, most of what goes through here, costs one search."""
    return "Secret" in text and bool(
        _names_secret_yaml(text) or _SECRET_JSON_KIND.search(text) or _SECRET_FLOW_KIND.search(text)
        or ('"Secret\\' in text and _ESCAPED_SECRET_KIND.search(text))
    )


def _escaped_secret_levels(text: str) -> list:
    """The levels of escaping at which text says it is a Secret, lowest first."""
    if '"Secret\\' not in text:
        return []
    return sorted({len(m.group(1)) for m in _ESCAPED_SECRET_KIND.finditer(text) if len(m.group(1)) <= _MAX_ESCAPE_LEVEL})


def _strip_secret_yaml(doc: str) -> Tuple[str, int]:
    """Blank every value under data:/stringData: and the last-applied annotation.

    Blocks are found by indentation at any depth — a Secret may sit inside a
    List's items: (``- data:`` or ``  data:``) rather than at the top level —
    and end at the first line that is not deeper than the key. Lines deeper
    than a value's key continue that value (``key: |`` blocks) and are dropped.
    A block that starts with no key (a template's include) gets one mark there,
    which a save puts the lines back from.
    """
    lines = doc.split("\n")
    n = 0
    block = -1  # indent of the data:/stringData: key while inside its block
    value = -1  # indent of the block's key lines; deeper lines continue a value
    anno = -1  # indent of the annotations: key while inside it
    last = -1  # indent of the last-applied key while inside its (block) value
    marked = False
    for i, line in enumerate(lines):
        trim = line.strip()
        if not trim or trim.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        key, key_indent = trim, indent
        if key.startswith("- "):  # "- data:" — the item's keys sit two columns in
            key, key_indent = key[2:].lstrip(), indent + 2
        if block >= 0:
            if indent > block:
                if value < 0:
                    value = indent
                if indent == value and ":" in trim:
                    lines[i] = " " * indent + trim.split(":", 1)[0] + ": " + _SECRET_PLACEHOLDER
                    n += 1
                elif marked:
                    lines[i] = ""
                else:
                    lines[i] = " " * indent + _SECRET_PLACEHOLDER
                    n += 1
                marked = True
                continue
            block = value = -1
        if anno >= 0:
            if indent > anno:
                if trim.lstrip("\"'").startswith(_LAST_APPLIED_NAME):
                    lines[i] = " " * indent + _LAST_APPLIED + " " + _SECRET_PLACEHOLDER
                    n += 1
                    last = indent
                elif last >= 0 and indent > last:
                    lines[i] = ""
                else:
                    last = -1
                continue
            anno = last = -1
        if ":" not in key:
            continue
        field, rest = key.split(":", 1)
        rest = rest.strip()
        name = field.strip("\"' ")
        on_its_own = rest == "" or rest.startswith("#")
        if name in ("data", "stringData"):
            if on_its_own:
                block, value, marked = key_indent, -1, False
            elif rest in ("{}", "null", "~"):
                pass
            elif not field.startswith('"'):  # JSON's `"data": {` is _strip_secret_json's
                # a flow mapping or a scalar on the key's line, which may go on below it
                lines[i] = line[:line.index(key)] + field + ": " + _SECRET_PLACEHOLDER
                n += 1
                block, value, marked = key_indent, -1, True
        elif name == "annotations" and on_its_own:
            anno, last = key_indent, -1
        elif name == "annotations" and _LAST_APPLIED_NAME in rest and not field.startswith('"'):
            lines[i] = line[:line.index(key)] + field + ": " + _SECRET_PLACEHOLDER
            n += 1
    return "\n".join(lines), n


def _json_value_end(s: str, i: int) -> int:
    """The index after the JSON value that starts at s[i], or -1 if s ends before the value does."""
    if i >= len(s):
        return -1
    c = s[i]
    if c == '"':
        j = i + 1
        while j < len(s):
            if s[j] == "\\":
                j += 2
                continue
            if s[j] == '"':
                return j + 1
            j += 1
        return -1
    if c in "{[":
        depth = 0
        j = i
        while j < len(s):
            ch = s[j]
            if ch == '"':
                end = _json_value_end(s, j)
                if end < 0:
                    return -1
                j = end
                continue
            if ch in "{[":
                depth += 1
            elif ch in "}]":
                depth -= 1
                if depth == 0:
                    return j + 1
            j += 1
        return -1
    j = i
    while j < len(s) and s[j] not in ",}]\r\n":
        j += 1
    return j


_JSON_SPACE = " \t\n\r"


def _mask_json_value(out: list, s: str, i: int, counter: list) -> int:
    """Write the placeholder for the value at s[i]; the index after it, -1 if s ends first. An empty value stays."""
    end = _json_value_end(s, i)
    value = s[i:] if end < 0 else s[i:end]
    if end >= 0 and (value in ("{}", "null", '""', "[]") or value.startswith('"<REDACTED')):
        out.append(value)
    else:
        out.append('"' + _SECRET_PLACEHOLDER + '"')
        counter[0] += 1
    return end


def _mask_json_object(out: list, s: str, i: int, counter: list) -> int:
    """Write the object at s[i] with each value masked; the index after it, -1 if s ends first. Anything in it but
    keys, values, punctuation and space (a diff's +/- at a line's start) is left out."""
    out.append("{")
    j = i + 1
    while j < len(s):
        c = s[j]
        if c == "}":
            out.append("}")
            return j + 1
        if c == '"':
            end = _json_value_end(s, j)
            if end < 0:
                return -1
            colon = end
            while colon < len(s) and s[colon] in _JSON_SPACE:
                colon += 1
            if colon >= len(s) or s[colon] != ":":  # no key: a value out of place is still a value
                j = _mask_json_value(out, s, j, counter)
                if j < 0:
                    return -1
                continue
            out.append(s[j:colon + 1])
            j = colon + 1
            while j < len(s) and s[j] in _JSON_SPACE:
                out.append(s[j])
                j += 1
            j = _mask_json_value(out, s, j, counter)
            if j < 0:
                return -1
            continue
        if c in ",+-" or c in _JSON_SPACE:
            out.append(c)
        j += 1
    return -1


def _strip_secret_json(doc: str) -> Tuple[str, int]:
    """Mask a JSON Secret's values where a parser cannot be used: the text may be cut, or hold other text around the
    object. The scan keeps to JSON's strings, so braces and quotes inside a value do not end it, and a value that never
    ends takes the rest of the text with it. Key names stay; what is already a placeholder stays too."""
    out: list = []
    counter = [0]
    pos = 0
    while True:
        m = _JSON_SECRET_FIELD.search(doc, pos)
        if not m:
            out.append(doc[pos:])
            return "".join(out), counter[0]
        out.append(doc[pos:m.end()])
        at = m.end()
        if m.group(1) != _LAST_APPLIED_NAME and at < len(doc) and doc[at] == "{":
            end = _mask_json_object(out, doc, at, counter)
        else:
            end = _mask_json_value(out, doc, at, counter)
        if end < 0:
            return "".join(out), counter[0]
        pos = end


def _escaped_string_end(s: str, i: int, level: int) -> int:
    """The index after the string that opens at s[i] with level backslashes, -1 if s ends first. A quote inside it has more
    backslashes in front of it than the one that closes it, and the count says which."""
    first = i + level + 1
    step = 2 * (level + 1)
    j = s.find('"', first)
    while j != -1:
        run = 0
        k = j - 1
        while k >= first and s[k] == "\\":
            run += 1
            k -= 1
        if run % step == level:
            return j + 1
        j = s.find('"', j + 1)
    return -1


def _escaped_value_end(s: str, i: int, level: int, quote: str) -> int:
    """_json_value_end at a level of escaping."""
    if i >= len(s):
        return -1
    if s.startswith(quote, i):
        return _escaped_string_end(s, i, level)
    if s[i] in "{[":
        depth = 0
        j = i
        while j < len(s):
            if s[j] == "\\" and s.startswith(quote, j):
                end = _escaped_string_end(s, j, level)
                if end < 0:
                    return -1
                j = end
                continue
            if s[j] in "{[":
                depth += 1
            elif s[j] in "}]":
                depth -= 1
                if depth == 0:
                    return j + 1
            j += 1
        return -1
    j = i
    while j < len(s) and s[j] not in ",}]\r\n":
        j += 1
    return j


def _mask_escaped_value(out: list, s: str, i: int, level: int, counter: list) -> int:
    """_mask_json_value at a level of escaping."""
    quote = "\\" * level + '"'
    end = _escaped_value_end(s, i, level, quote)
    value = s[i:] if end < 0 else s[i:end]
    if end >= 0 and (value in ("{}", "null", quote + quote, "[]") or value.startswith(quote + "<REDACTED")):
        out.append(value)
    else:
        out.append(quote + _SECRET_PLACEHOLDER + quote)
        counter[0] += 1
    return end


def _mask_escaped_object(out: list, s: str, i: int, level: int, counter: list) -> int:
    """_mask_json_object at a level of escaping."""
    quote = "\\" * level + '"'
    out.append("{")
    j = i + 1
    while j < len(s):
        c = s[j]
        if c == "}":
            out.append("}")
            return j + 1
        if c == "\\" and s.startswith(quote, j):
            end = _escaped_string_end(s, j, level)
            if end < 0:
                out.append(quote + _SECRET_PLACEHOLDER + quote)
                counter[0] += 1
                return -1
            colon = end
            while colon < len(s) and s[colon] in _JSON_SPACE:
                colon += 1
            if colon >= len(s) or s[colon] != ":":  # no key: a value out of place is still a value
                j = _mask_escaped_value(out, s, j, level, counter)
                if j < 0:
                    return -1
                continue
            out.append(s[j:colon + 1])
            j = colon + 1
            while j < len(s) and s[j] in _JSON_SPACE:
                out.append(s[j])
                j += 1
            j = _mask_escaped_value(out, s, j, level, counter)
            if j < 0:
                return -1
            continue
        if c == "," or c in _JSON_SPACE:
            out.append(c)
        j += 1
    return -1


def _strip_escaped_secret_json(doc: str, level: int) -> Tuple[str, int]:
    """_strip_secret_json for JSON whose quotes each come after level backslashes."""
    out: list = []
    counter = [0]
    pos = 0
    while True:
        m = _ESCAPED_SECRET_FIELD.search(doc, pos)
        if not m:
            out.append(doc[pos:])
            return "".join(out), counter[0]
        out.append(doc[pos:m.end()])
        before = 0
        while m.start() - before - 1 >= pos and doc[m.start() - before - 1] == "\\":
            before += 1
        pos = m.end()
        if before != level or len(m.group(2)) != level:
            continue
        if m.group(1) != _LAST_APPLIED_NAME and pos < len(doc) and doc[pos] == "{":
            end = _mask_escaped_object(out, doc, pos, level, counter)
        else:
            end = _mask_escaped_value(out, doc, pos, level, counter)
        if end < 0:
            return "".join(out), counter[0]
        pos = end


def _flow_string_end(s: str, i: int) -> int:
    """The index after the quoted string at s[i], -1 if s ends first: a backslash escapes in double quotes, a doubled quote in
    single ones."""
    q = s[i]
    j = i + 1
    while j < len(s):
        if q == '"' and s[j] == "\\":
            j += 2
            continue
        if s[j] == q:
            if q == "'" and j + 1 < len(s) and s[j + 1] == q:
                j += 2
                continue
            return j + 1
        j += 1
    return -1


def _flow_value_end(s: str, i: int) -> int:
    """The index after the value at s[i], -1 if s ends inside quotes or brackets."""
    if i >= len(s):
        return -1
    if s[i] in "\"'":
        return _flow_string_end(s, i)
    if s[i] in "{[":
        depth = 0
        j = i
        while j < len(s):
            c = s[j]
            if c in "\"'":
                end = _flow_string_end(s, j)
                if end < 0:
                    return -1
                j = end
                continue
            if c in "{[":
                depth += 1
            elif c in "}]":
                depth -= 1
                if depth == 0:
                    return j + 1
            j += 1
        return -1
    j = i
    while j < len(s) and s[j] not in ",}]\r\n":
        j += 1
    return j


def _flow_key_end(s: str, i: int) -> Optional[int]:
    """Where the value of the key at s[i] starts, None if what is there is a value out of place and not a key."""
    j = i
    if s[i] in "\"'":
        j = _flow_string_end(s, i)
        if j < 0:
            return None
    else:
        while j < len(s) and s[j] not in ",}\r\n":
            if s[j] == ":" and (j + 1 == len(s) or s[j + 1] in " \t\r\n,}"):
                break
            j += 1
    while j < len(s) and s[j] in " \t":
        j += 1
    if j >= len(s) or s[j] != ":":
        return None
    j += 1
    while j < len(s) and s[j] in " \t":
        j += 1
    return j


def _mask_flow_value(out: list, s: str, i: int, counter: list) -> int:
    """Write the placeholder for the value at s[i]; the index after it, -1 if s ends first. An empty value stays."""
    if i >= len(s):
        return -1
    end = _flow_value_end(s, i)
    value = s[i:] if end < 0 else s[i:end]
    quote = value[:1] if value[:1] in ('"', "'") else ""
    bare = value.strip(" \t\r\n")
    if end >= 0 and (bare in ("", "{}", "[]", "null", "~", '""', "''") or bare.lstrip("\"'").startswith("<REDACTED")):
        out.append(value)
        return end
    out.append(quote + _SECRET_PLACEHOLDER + quote)
    counter[0] += 1
    return end


def _mask_flow_object(out: list, s: str, i: int, counter: list) -> int:
    """Write the mapping at s[i] with each value masked; the index after it, -1 if s ends first."""
    out.append("{")
    j = i + 1
    while j < len(s):
        c = s[j]
        if c == "}":
            out.append("}")
            return j + 1
        if c == "," or c in _JSON_SPACE:
            out.append(c)
            j += 1
            continue
        start = j
        value = _flow_key_end(s, j)
        if value is not None:
            out.append(s[j:value])
            j = value
        j = _mask_flow_value(out, s, j, counter)
        if j < 0:
            return -1
        if j == start:  # a `]` that closes nothing: no key and no value starts there
            out.append(s[j])
            j += 1
    return -1


def _strip_secret_flow(doc: str) -> Tuple[str, int]:
    """Mask the values of a Secret written in YAML's flow style. Like _strip_secret_json it scans, since the text may be cut
    or hold other text around the object. Key names stay; a value keeps its quote; what is already a placeholder stays too."""
    out: list = []
    counter = [0]
    pos = 0
    while True:
        m = _FLOW_SECRET_FIELD.search(doc, pos)
        if not m:
            out.append(doc[pos:])
            return "".join(out), counter[0]
        out.append(doc[pos:m.end()])
        at = m.end()
        if m.group(1) != _LAST_APPLIED_NAME and at < len(doc) and doc[at] == "{":
            end = _mask_flow_object(out, doc, at, counter)
        else:
            end = _mask_flow_value(out, doc, at, counter)
        if end < 0:
            return "".join(out), counter[0]
        pos = end


def strip_secret_text(text: str) -> Tuple[str, int]:
    """Strip text known to hold a Secret, also when nothing in it says so: a text cut short may end before its kind."""
    docs = text.split("\n---")
    total = 0
    for i, doc in enumerate(docs):
        out, n = _strip_secret_yaml(doc)
        out, m = _strip_secret_json(out)
        docs[i], total = out, total + n + m
    return "\n---".join(docs), total


def _strip_secret_documents(text: str) -> Tuple[str, int]:
    docs = text.split("\n---")
    total = 0
    for i, doc in enumerate(docs):
        if "Secret" not in doc:
            continue
        if _names_secret_yaml(doc):
            docs[i], n = _strip_secret_yaml(doc)
            total += n
        if _SECRET_JSON_KIND.search(docs[i]):
            docs[i], n = _strip_secret_json(docs[i])
            total += n
        if _SECRET_FLOW_KIND.search(docs[i]):
            docs[i], n = _strip_secret_flow(docs[i])
            total += n
        for level in _escaped_secret_levels(docs[i]):
            docs[i], n = _strip_escaped_secret_json(docs[i], level)
            total += n
    return "\n---".join(docs), total


# --- public API -------------------------------------------------------------------

# A YAML value written in quotes can hold a whole file, its line breaks written as `\n`, folded over several lines or both,
# which the line rules cannot read. Such a value is read as YAML, goes through the same rules and is written back as a
# double-quoted scalar of the same meaning; with nothing to mask it stays as it came. Under a credential's key a value
# that goes over several lines goes whole, since the line rules read only its first. Go twin: services/pkg/redact/quoted.go.

# A line that opens a quoted value. Group 1 = the key, when the line has one, 2 = the quote.
_QUOTED_OPEN = re.compile(r'''^[ \t]*(?:-[ \t]+)*(?:("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?:[^ \t\r"'\[\]{}#\-]|-[^ \t"'\[\]{}#])(?:[ \t]*[^ \t"'\[\]{}#])*?)[ \t]*:[ \t]+)?(["'])''')
# A key named as a file is one, whose text may be a single line.
_FILE_KEY = re.compile(r"\.(?:ya?ml|properties|env|conf|cfg|ini|toml)\Z")
_SURROGATE = re.compile("[\ud800-\udfff]")
# What is left of an escape at the end of a cut double-quoted text.
_CUT_ESCAPE = re.compile(r"\\(?:x[0-9A-Fa-f]?|u[0-9A-Fa-f]{0,3}|U[0-9A-Fa-f]{0,7})?\Z")
_QUOTE_STOPS = {'"': re.compile(r'["\\\n]'), "'": re.compile(r"['\n]")}


def _trimmed_length(s: str, end: int) -> int:
    """len(s[:end].rstrip(" \t\r\n")) without copying s[:end]."""
    while end and s[end - 1] in " \t\r\n":
        end -= 1
    return end


def _quoted_end(s: str, q: int, indent: int) -> Tuple[int, bool]:
    """Where the value opened at s[q] ends: past its closing quote, or, when it has none, at the end of the last line
    indented deeper than the line that opened it, which is all a YAML value can take."""
    quote, i = s[q], q + 1
    while True:
        m = _QUOTE_STOPS[quote].search(s, i)
        if m is None:
            return _trimmed_length(s, len(s)), False
        i = m.start()
        c, nxt = s[i], s[i + 1:i + 2]
        if c == "\\":
            i += 2 if nxt not in ("", "\n") else 1
        elif c == quote:
            if quote == "'" and nxt == "'":
                i += 2
                continue
            return i + 1, True
        else:
            j = i + 1
            while j < len(s) and s[j] in " \t":
                j += 1
            if j < len(s) and s[j] not in "\r\n" and j - i - 1 <= indent:
                return _trimmed_length(s, i), False
            i += 1


# What yaml.safe_load reads another way than _unfold_single, or refuses: other line breaks, a document mark, control characters.
_NOT_PLAIN_TEXT = re.compile("[^\t\n\x20-\x7e\xa0-\u2027\u202a-\ud7ff\ue000-\ufefe\uff00-\ufffd\U00010000-\U0010ffff]|\n(?:---|\\.\\.\\.)")
_FOLDED_BREAK = re.compile(r"[ \t]+(?:\n[ \t\n]*)?|\n[ \t\n]*")


_ESCAPED = yaml.scanner.Scanner.ESCAPE_REPLACEMENTS


def _unfold_single(lit: str) -> Optional[str]:
    """yaml.safe_load for a single-quoted scalar, without its walk over every character; None when it has to be asked."""
    body = lit[1:-1].replace("\r\n", "\n").replace("\r", "\n")
    if "'" in body.replace("''", "") or _NOT_PLAIN_TEXT.search(body):
        return None
    return _FOLDED_BREAK.sub(lambda m: "\n" * (m.group(0).count("\n") - 1) or " " if "\n" in m.group(0) else m.group(0), body.replace("''", "'"))


_DOUBLE_HEX = re.compile(r"x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}")
# In a double-quoted scalar: an escape, one that joins two lines, a folded break, or a quote that ends it early.
_DOUBLE_PARTS = re.compile(r'\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|\n[ \t\n]*|.|)|[ \t]+(?:\n[ \t\n]*)?|\n[ \t\n]*|"', re.S)


class _Ask(Exception):
    pass


def _double_part(m: re.Match) -> str:
    part, escape = m.group(0), m.group(1)
    if escape is None:
        if part == '"':
            raise _Ask
        return "\n" * (part.count("\n") - 1) or " " if "\n" in part else part
    if escape.startswith("\n"):
        return "\n" * (escape.count("\n") - 1)
    if escape in _ESCAPED:
        return _ESCAPED[escape]
    if _DOUBLE_HEX.fullmatch(escape) and int(escape[1:], 16) <= 0x10FFFF:
        return chr(int(escape[1:], 16))
    raise _Ask


def _unfold_double(lit: str) -> Optional[str]:
    """yaml.safe_load for a double-quoted scalar, as _unfold_single is for a single-quoted one."""
    if len(lit) < 2 or lit[-1] != '"':
        return None
    body = lit[1:-1].replace("\r\n", "\n").replace("\r", "\n")
    if _NOT_PLAIN_TEXT.search(body):
        return None
    try:
        value = _DOUBLE_PARTS.sub(_double_part, body)
    except _Ask:
        return None
    return None if _SURROGATE.search(value) else value


def _decode_quoted(lit: str, closed: bool) -> Optional[str]:
    if not closed:
        if lit[0] == '"':
            m = _CUT_ESCAPE.search(lit)
            if m:
                before = lit[:m.start()]
                odd = (len(before) - len(before.rstrip("\\"))) % 2 == 1  # the backslash is the second of a pair
                lit = before + (m.group(0)[1:] if odd else "")
        lit += lit[:1]
    if (plain := (_unfold_single if lit[0] == "'" else _unfold_double)(lit)) is not None:
        return plain
    try:
        value = yaml.safe_load(lit)
    except (yaml.YAMLError, ValueError):
        return None
    return value if isinstance(value, str) and not _SURROGATE.search(value) else None


def _mask_as_written(lit: str, closed: bool, o: Options, numbers: Optional[Numbers]) -> Tuple[str, Stats]:
    """Runs the rules on a single-quoted value's lines as they are written, the first one indented as the others are:
    reading it as YAML drops the indentation, and with it which key holds which. The result is single-quoted again."""
    body = (lit[1:-1] if closed else lit[1:]).replace("''", "'")
    indents = [_am_indent(line) for line in body.split("\n")[1:] if line.strip()]
    pad = " " * min(indents, default=0)
    red, stats = redact_text(pad + body, o, numbers)
    red = red.removeprefix(pad)
    if red == body:
        return lit, Stats()
    return "'" + red.replace("'", "''") + "'", stats


def _mask_quoted_scalars(text: str, o: Options, numbers: Optional[Numbers], stats: Stats) -> str:
    if '"' not in text and "'" not in text:
        return text
    out: list = []
    at, start, budget = 0, 0, 4 * len(text) + (1 << 16)
    while start < len(text) and budget > 0:
        eol = text.find("\n", start)
        if eol < 0:
            eol = len(text)
        line = text[start:eol]
        m = _QUOTED_OPEN.match(line)
        line_start, start = start, eol + 1
        if not m:
            continue
        q = line_start + m.start(2)
        end, closed = _quoted_end(text, q, _am_indent(line))
        if end <= q + 1:
            continue
        budget -= end - q
        after = text.find("\n", end)
        if after < 0:
            after = len(text)
        rest = text[end:after]
        # a comma ends a line of a JSON answer that was cut and so is read as text
        if closed and rest.strip() not in ("", ",") and (rest.strip()[0] != "#" or rest[0] not in " \t"):
            continue
        lit = text[q:end]
        long = "\n" in lit
        key = (m.group(1) or "").strip("\"'")
        file = bool(_FILE_KEY.search(key))
        if not long and not file and "\\" not in lit:
            continue
        value = o.once(_decode_quoted, lit, closed)
        if value is None:
            continue
        if long and key == "value" and line_start:
            key = _env_name(key, text[text.rfind("\n", 0, line_start - 1) + 1:line_start - 1])
        repl = ""
        if long and o.on("key_name") and key and _key_is_sensitive(key):
            if not _value_stays(key, value):
                repl = f"{lit[0]}<REDACTED:{key}>{lit[0]}"
                stats.add("key_name", 1)
        else:
            if long and lit[0] == "'":
                kept, found = _mask_as_written(lit, closed, o, numbers)
                if kept != lit:
                    repl, value = kept, o.once(_decode_quoted, kept, True) or ""
                    stats.merge(found)
            if file or "\n" in value:
                red, found = redact_text(value, o, numbers)
                if red != value:
                    repl = json.dumps(red, ensure_ascii=False).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
                    stats.merge(found)
        if repl:
            if not closed:
                repl = repl[:-1]
            out.extend([text[at:q], repl])
            at = end
        start = after + 1
    if not at:
        return text
    out.append(text[at:])
    return "".join(out)


def redact_text(text: Optional[str], opts: Optional[Options] = None, numbers: Optional[Numbers] = None) -> Tuple[str, Stats]:
    """Redact free text (logs, YAML, JSON, describe output). With Options.numbered, personal data is numbered with
    ``numbers`` (one run's table), without it from 1 for this text; with numbered off ``numbers`` is not read."""
    if not text:
        return text or "", Stats()
    o = opts or from_env()
    if o.reading or not o.enabled:
        return _read_text(text, o, numbers)
    from app.services import redact_floor  # it reads this module

    o = replace(o, done={})
    now, stats = _read_text(text, replace(o, reading="now"), numbers)
    floor, _ = _read_text(text, replace(o, reading="floor", numbered=False), None)
    now, n = redact_floor.keep_hidden(text, now, floor)
    stats.add("key_name", n)
    return now, stats


def _read_text(text: str, o: Options, numbers: Optional[Numbers]) -> Tuple[str, Stats]:
    from app.services import redact_floor  # it reads this module

    stats, floor = Stats(), o.reading == "floor"
    if _names_secret(text):
        text, n = o.once(_strip_secret_documents, text)
        stats.add("secret", n)
    if not o.enabled:
        return text, stats
    text = _mask_last_applied_text(text, o, stats)
    text = _mask_quoted_scalars(text, o, numbers, stats)
    # Each rule first looks for what it cannot match without: most text goes through none of them.
    if o.on("private_key") and "PRIVATE KEY" in text:
        text = _sub_private_key(text, stats)
    if o.on("url_credentials") and "://" in text and "@" in text:
        text = redact_floor.mask_urls(text, stats) if floor else _sub_url_credentials(text, stats)
    if o.on("url_credentials") and _may_read_fold(text, "hooks.slack", "discord"):
        text = _sub_count(_WEBHOOK_URL, text, _webhook_sub, stats, "url_credentials")
    if o.on("url_credentials") and _may_read_fold(text, ".logic.azure.com") and _may_read_fold(text, "sig="):
        text = _LOGIC_APP_URL.sub(lambda url: _sub_count(_LOGIC_APP_SIG, url.group(0), lambda m: m.group(1) + "<REDACTED:webhook>", stats, "url_credentials"), text)
    if o.on("authorization") and _may_read_fold(text, "bearer", "basic"):
        text = _sub_count(_AUTHORIZATION, text, _authorization_sub, stats, "authorization")
    if o.on("jwt") and "eyJ" in text:
        text = _sub_count(_JWT, text, lambda m: m.group(1)[:-3] + "<REDACTED:jwt>", stats, "jwt")
    if o.on("aws_key"):
        if "AKIA" in text or "ASIA" in text:
            text = _sub_count(_AWS_ACCESS_KEY, text, lambda m: "<REDACTED:aws_access_key>", stats, "aws_key")
        if _may_read_fold(text, "aws_secret_access_key"):
            text = _sub_count(_AWS_SECRET_VALUE, text, lambda m: m.group(1) + "<REDACTED:aws_secret_key>", stats, "aws_key")
    if o.on("provider_key"):
        if any(prefix in text for prefix in _PROVIDER_PREFIXES):
            text = _sub_count(_PROVIDER_KEY, text, _provider_key, stats, "provider_key")
        for value in sorted(_REMEMBERED, key=len, reverse=True):
            if value in text:
                stats.add("provider_key", text.count(value))
                text = text.replace(value, "<REDACTED:api_key>")
        if _HELD_SECRETS:
            text = _mask_held_secrets(text, stats)
    if o.on("key_name") and _holds_credential_word(text):
        def _pair(m: re.Match) -> str:
            key, value = m.group(2), m.group(4)
            if not _key_is_sensitive(key) or _value_stays(key, value):
                return m.group(0)
            return m.group(1) + key + m.group(3) + "<REDACTED:" + key + ">" + m.group(5)

        def _env_json(m: re.Match) -> str:
            if not _key_is_sensitive(m.group(2)) or _value_stays(m.group(2), m.group(3)):
                return m.group(0)
            return m.group(1) + "<REDACTED:" + m.group(2) + ">" + m.group(4)

        def _line(m: re.Match) -> str:
            key, value = m.group(2), m.group(4)
            if not _key_is_sensitive(key) or _value_stays(key, value) or _left_to_the_word_rule(key, m.group(0)):
                return m.group(0)
            return m.group(1) + m.group(3) + "<REDACTED:" + key + ">" + m.group(5) + m.group(6)

        def _env_yaml(m: re.Match) -> str:
            if not _key_is_sensitive(m.group(2)) or _value_stays(m.group(2), m.group(4)):
                return m.group(0)
            return m.group(1) + m.group(3) + "<REDACTED:" + m.group(2) + ">" + m.group(5) + m.group(6)

        def _env_value_first(m: re.Match) -> str:
            if not _key_is_sensitive(m.group(4)) or _value_stays(m.group(4), m.group(2)):
                return m.group(0)
            return m.group(1) + "<REDACTED:" + m.group(4) + ">" + m.group(3)

        text = o.step(_mask_block_values, text, stats)
        if not floor:
            text = _mask_folded_values(text, stats)
        text = o.step(_mask_list_values, text, stats)
        text = o.step(_mask_json_lists, text, stats)
        if floor:
            text = redact_floor.mask_names(text, stats)
    if not floor and o.on("key_name") and _holds_credential_word(text):
        if '\\"' in text:
            text = _sub_count(_JSON_PAIR_PLAIN, text, _pair, stats, "key_name")
            text = _sub_count(_JSON_PAIR_LINES, text, _pair, stats, "key_name")
        text = _sub_count(_JSON_PAIR, text, _pair, stats, "key_name")
        if '\\"' in text:
            text = _sub_count(_JSON_PAIR_ESCAPED, text, _pair, stats, "key_name")
        if '"name' in text:
            text = _sub_count(_ENV_VALUE_FIRST_JSON, text, _env_value_first, stats, "key_name")
            text = _sub_count(_ENV_VALUE_FIRST_ESCAPED, text, _env_value_first, stats, "key_name")
            text = _sub_count(_ENV_LIST_JSON, text, _env_json, stats, "key_name")
            text = _sub_count(_ENV_CUT_JSON, text, _env_json, stats, "key_name")
            text = _sub_count(_ENV_LIST_ESCAPED, text, _env_json, stats, "key_name")
        text = _mask_quoted_lines(text, stats)
        text = _sub_on_credential_lines(_KEY_VALUE_LINE, ":=", text, _line, stats, "key_name")
        if "name:" in text and "value:" in text:
            text = _sub_count(_ENV_LIST_YAML, text, _env_yaml, stats, "key_name")
        text = _sub_on_credential_lines(_INLINE_QUOTED, "\"'", text, _mask_inline_quoted, stats, "key_name")
        text = _sub_on_credential_lines(_INLINE_PAIR, "=", text, _mask_inline_pair, stats, "key_name")
    if o.on("key_name"):
        text = o.step(_mask_alertmanager_config, text, stats)
    from app.services import redact_written  # it reads this module

    if not floor and o.on("authorization"):
        text = redact_written.mask_headers(text, stats)
    if not floor and o.on("key_name"):
        text = redact_written.mask_written(text, stats)
        from app.services import redact_lists

        text = redact_lists.mask_lists(text, stats)
    if o.pii and not o.numbered:
        if o.on("email"):
            seen: Dict[str, int] = {}
            after = highest_numbers([text]).get("email", 0)  # an address the text already masked keeps its number to itself

            def _email(address: str) -> str:
                seen.setdefault(address, after + len(seen) + 1)
                return "<EMAIL_%d>" % seen[address]

            text = _sub_emails(text, _email, stats)
        if o.on("rrn"):
            text = _sub_count(_KR_RRN, text, lambda m: "<REDACTED:rrn>", stats, "rrn")
        if o.on("card"):
            text = _sub_count(_CARD, text, lambda m: "<REDACTED:card>", stats, "card")
        if o.on("phone"):
            text = _sub_count(_KR_PHONE, text, lambda m: "<REDACTED:phone>", stats, "phone")
    elif o.pii:
        n = numbers if numbers is not None else Numbers(key="")
        n.hold(text)
        if o.on("email"):
            text = _sub_emails(text, lambda address: n.placeholder("email", address), stats)
        for kind, pattern in (("rrn", _KR_RRN), ("card", _CARD), ("phone", _KR_PHONE)):
            if o.on(kind):
                text = _sub_count(pattern, text, lambda m, kind=kind: n.placeholder(kind, m.group(0)), stats, kind)
    return text, stats


# Alertmanager configuration (https://prometheus.io/docs/alerting/latest/configuration/). Go twin:
# services/pkg/redact/alertmanager.go — the rules, the keys and the shapes are the same, and the text cases of
# tests/fixtures/redact_shape_cases.json hold the two to each other. Under `receivers:` (every `*_configs:` item) and
# `global:` the values of `url`, `*_url`, `routing_key`, `service_key`, `user_key`, `bot_token`, `api_key`, `api_secret`,
# `token`, `password`, `credentials`, `authorization`, `bearer_token`, `secret` and `auth_*` become `<REDACTED:alertmanager_secret>` in block
# form, flow form (`- {url: x}`, `webhook_configs: [{url: x}]`) and as a block scalar (`url: >-` and the lines under it);
# keys and receiver names stay; the prometheus-operator camelCase spelling is read the same.
_AM_PLACEHOLDER = "<REDACTED:alertmanager_secret>"
# what Alertmanager's own status API writes for a secret: rewritten to the placeholder and not counted as a value masked
_AM_OWN_PLACEHOLDER = "<secret>"
_AM_KEY_LINE = re.compile(r'^([ \t]*(?:-[ \t]+)*)"?([A-Za-z0-9_]+)"?([ \t]*:[ \t]+)(.*)')
_AM_SECTION = re.compile(r'^[ \t]*(?:-[ \t]+)*"?([A-Za-z0-9_]+)"?:[ \t]*(?:#.*)?$')
_AM_FLOW_HEAD = re.compile(r'^[ \t]*(?:-[ \t]+)*"?([A-Za-z0-9_]+)"?[ \t]*:[ \t]*[\[{]')
_AM_FLOW_PAIR = re.compile(
    r"""([{,][ \t]*["']?)([A-Za-z0-9_]+)(["']?[ \t]*:[ \t]*)('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^,}\]\s{\[](?:[^,}\]]*[^,}\]\s])?)""",
    re.A,  # ASCII \s as in Go's RE2: a no-break space is part of a value there
)
# `http_config.http_headers.<name>.secrets`: the list of a header's secret values. Its `values` and `files` stay, and so
# does a `secrets` key anywhere else, so it is read only under an `http_headers` key.
_AM_HEADERS_KEY = re.compile(r'^([ \t]*(?:-[ \t]+)*)"?(?:http_headers|httpHeaders)"?[ \t]*:', re.A)
# group 1 = the indent and dashes (block) or through the `{`/`,` (flow) before the key
_AM_SECRETS_KEY = re.compile(r"""(^[ \t]*(?:-[ \t]+)*|[{,][ \t]*)["']?secrets["']?[ \t]*:""", re.A)
# every value under `proxy_connect_header` is a secret, whatever the header's name
_AM_PROXY_KEY = re.compile(r"""(^[ \t]*(?:-[ \t]+)*|[{,][ \t]*)["']?proxy_connect_header["']?[ \t]*:""", re.A)
# a header's name may hold any character but the flow ones; a plain one is a key only with a blank after its colon
_AM_ANY_KEY = re.compile(
    r"""(^[ \t]*(?:-[ \t]+)*|[{,][ \t]*)"""
    r"""(?:"(?:[^"\\]|\\.)*"[ \t]*:|'(?:[^']|'')*'[ \t]*:|(?:[^ \t"'{}\[\],#:\-]|-[^ \t{}\[\],:])[^{}\[\],:]*:(?:[ \t]+|$))""",
    re.A)
# a line commented out, `# url: x`: group 1 through the spaces after the colon, 2 the key, 3 a value of one word or a
# scheme and its token (a longer text is prose), 4 a comment after it
_AM_COMMENT = re.compile(
    r"""^([ \t]*#[ \t#]*(?:-[ \t]+)*["']?([A-Za-z0-9_]+)["']?[ \t]*:[ \t]+)((?:[Bb]earer|[Bb]asic)[ \t]+[^ \t]+|[^ \t]+)([ \t]*|[ \t]+#.*)$""",
    re.A)
# commented out inside a header's block: a list behind any key, and a list item of one word
_AM_COMMENT_SECRETS = re.compile(r"""^([ \t]*#.*?["']?secrets["']?[ \t]*:[ \t]*)(\[[^\]]*\]?)""", re.A)
_AM_COMMENT_LIST = re.compile(
    r"""^([ \t]*#[ \t#]*(?:-[ \t]+)*[^ \t:{}\[\]#][^ \t:{}\[\]]*:[ \t]*)(\[[^\]]*\]?)""", re.A)
_AM_COMMENT_ITEM = re.compile(r"""^([ \t]*#[ \t#]*-[ \t]+)([^ \t{\[]*[^ \t{\[:])([ \t]*)$""", re.A)
# what an earlier rule leaves of a flow collection it wrote over, `name: <REDACTED:…>,`; the rest of the collection is
# on the deeper lines. The name's first character is no blank, so one line is read once
_AM_LEFTOVER = re.compile(
    r"^([ \t]*(?:-[ \t]+)*)(?:(?:[^{}\[\]: \t\-#]|-[^{}\[\]: \t])[^{}\[\]:]*)?:[ \t]*<REDACTED:[^>]*>[ \t]*(?:,[ \t]*)?$",
    re.A)


def _am_commented(line: str, header: bool, changed: list) -> str:
    """Masks a secret key's value on a commented line of an Alertmanager section. header: the line is in a header's
    block too."""
    for pattern in (_AM_COMMENT_SECRETS, _AM_COMMENT_LIST) if header else (_AM_COMMENT_SECRETS,):
        m = pattern.match(line)
        if m and m.group(2) not in ("[]", "[" + _AM_PLACEHOLDER + "]"):
            _am_count_value(m.group(2), changed)
            line = line[:m.start(2)] + "[" + _AM_PLACEHOLDER + "]" + line[m.end(2):]
    if header:
        m = _AM_COMMENT_ITEM.match(line)
        if m and not m.group(2).startswith("<REDACTED:"):
            _am_note(changed, m.group(2))
            line = m.group(1) + _AM_PLACEHOLDER + m.group(3)
    if "{" in line:
        line = _am_flow(line, changed)
    m = _AM_COMMENT.match(line)
    if not m or not _am_key_is_secret(m.group(2)) or "<REDACTED:" in m.group(3):
        return line
    _am_note(changed, m.group(3))
    return m.group(1) + _AM_PLACEHOLDER + m.group(4)


def _am_opens(s: str, i: int, prev: str, before: str) -> bool:
    """Whether the quote at s[i] starts a quoted scalar in a flow collection; prev and before are the last two
    characters that are not blanks. A colon inside a plain scalar, `a:'b`, starts none."""
    if prev in "[{,?":
        return True
    return prev == ":" and (i == 0 or s[i - 1] in " \t" or (before != "" and before in "\"'}]"))


def _am_scan(first: str, lines: list, li: int, col: int, budget: list) -> Optional[Tuple[int, int]]:
    """Where the flow value that starts at first[col] ends, as (line, column): past its closing bracket or quote, or,
    for a plain scalar, at the `,`, `}` or `]` after it. first is the text of line li; the lines after it are read from
    lines. It stops, with no end, at a document marker and when budget[0] is used up."""
    quote, before, prev, depth, j = "", "", "{", 0, li
    while j == li or j < len(lines):
        s, i = first, col
        if j != li:
            s, i = _am_no_cr(lines[j]), 0
            if not quote and (s.startswith("---") or s.startswith("...")):
                break
        budget[0] -= len(s) - i + 1
        if budget[0] < 0:
            break
        while i < len(s):
            ch = s[i]
            if quote:
                if quote == '"' and ch == "\\":
                    i += 1
                elif ch == quote:
                    if quote == "'" and s[i + 1:i + 2] == "'":
                        i += 2
                        continue
                    quote, before, prev = "", prev, ch
                    if depth == 0:
                        return j, i + 1
                i += 1
                continue
            if ch == "#" and (i == 0 or s[i - 1] in " \t"):
                break
            if ch in "\"'" and _am_opens(s, i, prev, before):
                quote = ch
                i += 1
                continue
            if ch in "[{":
                depth += 1
            elif ch in "]}":
                if depth == 0:
                    return j, i
                depth -= 1
                if depth == 0:
                    return j, i + 1
            elif ch == "," and depth == 0:
                return j, i
            if ch not in " \t":
                before, prev = prev, ch
            i += 1
        j += 1
    return None


def _am_flow_close(s: str, i: int) -> Optional[int]:
    """The index of the bracket that closes the flow collection opening at s[i], when it closes on this line."""
    end = _am_scan(s, [], 0, i, [len(s) + 1])
    if end is None or end[1] == 0 or s[end[1] - 1] not in "]}":
        return None
    return end[1] - 1


class _AmStarts:
    """Where a flow collection can open outside any other: at the start of a line, or behind a key's `:` or a list's
    `-`, anchors and tags aside. Anywhere else the bracket is part of a plain scalar. It reads the line once, forward,
    so it is asked about places in order."""

    def __init__(self, s: str) -> None:
        self.s = s
        self.closes = s.lstrip(" \t")[:1] in (",", "]", "}")  # the line starts with one
        self.at = 0  # the line is read up to here
        self.run = self.end = 0  # the last run of letters before at
        self.opens = False  # whether a collection can open where that run starts

    def open(self, i: int) -> bool:
        s = self.s
        for at in range(self.at, i):
            if s[at] in " \t":
                continue
            if at == 0 or s[at - 1] in " \t":
                self.opens, self.run = self._behind(at), at
            self.end = at + 1
        self.at = i
        return self._behind(i)

    def _behind(self, i: int) -> bool:
        s, j = self.s, self.end
        if j == 0:
            return True
        if s[self.run] in "&!":
            return self.opens
        last = s[j - 1]
        if last == ":":
            return j < i or (j > 1 and s[j - 2] in "\"'")
        if last in "-?":
            return j < i
        return last == "," and self.closes


def _am_brackets(s: str) -> Tuple[list, int]:
    """The brackets of one line that are left open, as the closers they need, and where the outermost of them stands."""
    closers, at, before, prev, i = [], -1, "", "{", 0
    starts = _AmStarts(s)
    while i < len(s):
        ch = s[i]
        if ch == "#" and (i == 0 or s[i - 1] in " \t"):
            break
        if ch in "\"'" and (_am_opens(s, i, prev, before) or prev == "-"):
            end = _am_quoted(s, i)
            if end is None:
                end = len(s)  # the quoted scalar goes on; what stands before it is open
            i = end - 1
        elif ch in "{[" and (closers or starts.open(i)):
            if not closers:
                at = i
            closers.append("}" if ch == "{" else "]")
        elif ch in "}]" and closers:
            closers.pop()
        if s[i] not in " \t":
            before, prev = prev, s[i]
        i += 1
    return (closers, at) if closers else ([], -1)


def _am_cr(line: str) -> str:
    return "\r" if line.endswith("\r") else ""


def _am_no_cr(line: str) -> str:
    return line[:-1] if line.endswith("\r") else line


# A header's secret values. Only two shapes are read value by value: a block list whose items each end on their line,
# and a list or a scalar written whole on one line. Anything else is masked with every line of its value, never beyond
# it. Each line is read a bounded number of times. Go: services/pkg/redact/alertmanager_headers.go.


def _am_quoted(s: str, i: int) -> Optional[int]:
    """The end of the quoted scalar that opens at s[i]; '' in single quotes and \\" in double ones are inside it."""
    q = s[i]
    i += 1
    while i < len(s):
        if q == '"' and s[i] == "\\":
            i += 1
        elif s[i] == q:
            if q == "'" and s[i + 1:i + 2] == "'":
                i += 2
                continue
            return i + 1
        i += 1
    return None


def _am_item(s: str, i: int, stops: str) -> Optional[int]:
    """The end of the quoted or plain scalar at s[i]. A plain one ends at a comment or at one of stops."""
    if i >= len(s):
        return None
    if s[i] in "\"'":
        return _am_quoted(s, i)
    if s[i] in "[]{},#&*!|>%@`":
        return None
    while i < len(s):
        if s[i] in stops or (s[i] == "#" and s[i - 1] in " \t"):
            break
        i += 1
    return i


def _am_skip(s: str, i: int) -> int:
    while i < len(s) and s[i] in " \t":
        i += 1
    return i


def _am_clean_value(s: str, at: int, flow: bool) -> Optional[int]:
    """The end of the value at s[at], when it is a one-line list of such scalars or one such scalar and only a comment
    follows it (in a flow collection also `,`, `}` or `]`)."""
    n = None
    if s[at:at + 1] == "[":
        i = at + 1
        while True:
            i = _am_skip(s, i)
            if s[i:i + 1] == "]":
                n = i + 1
                break
            j = _am_item(s, i, ",[]{}")
            if j is None:
                break
            i = _am_skip(s, j)
            if s[i:i + 1] == "]":
                n = i + 1
            if s[i:i + 1] != ",":
                break
            i += 1
    else:
        n = _am_item(s, at, ",[]{}" if flow else "")
    if n is None:
        return None
    j = _am_skip(s, n)
    if j == len(s) or (s[j] == "#" and s[j - 1] in " \t") or (flow and s[j] in ",}]"):
        return n
    return None


def _am_mark_for(value: str) -> str:
    """What takes the place of a value that starts as this one does."""
    return "[" + _AM_PLACEHOLDER + "]" if value.startswith("[") else _AM_PLACEHOLDER


def _am_count_value(value: str, changed: list) -> None:
    """Counts a value written over. Only Alertmanager's own marks are not counted as hidden; a value that holds another
    rule's mark may hold more than that."""
    rest = re.sub(r"""["',\[\] \t]""", "", value) if value.startswith("[") else value
    changed[0 if rest.replace(_AM_OWN_PLACEHOLDER, "") else 1] += 1


# what stands before a line's value: the indent, the dashes, a key and the opening brackets
_AM_VALUE_START = re.compile(
    r"""^[ \t]*(?:-[ \t]+)*(?:(?:[^"'{}\[\]: \t\-]|-[^"'{}\[\]: \t])[^"'{}\[\]:]*:[ \t]+)?[\[{ \t]*""", re.A)
# what may follow, on its line, a bracketed or quoted value of a block key: the closers and the next key of the flow
# collection the line stands in
_AM_AFTER_VALUE = re.compile(
    r"""[ \t]*(?:[}\]][ \t]*)*(?:,[ \t]*(?:["']?[^ \t"'{}\[\],:]+["']?[ \t]*:.*)?)?(?:#.*)?""", re.A | re.S)


def _am_bracketed(s: str, i: int) -> bool:
    """Whether s[i] starts a collection or a quoted scalar."""
    return i < len(s) and s[i] in "[{\"'"


def _am_props(s: str, i: int) -> Tuple[int, str]:
    """Where the value at s[i] starts behind its `&anchor`s and `!tag`s, and the anchors, which stay."""
    anchors = []
    while i < len(s) and s[i] in "&!":
        j = i
        while j < len(s) and s[j] not in " \t,[]{}":
            j += 1
        after = _am_skip(s, j)
        if s[i] == "&":
            anchors.append(s[i:j] + " ")
        i = after
    return i, "".join(anchors)


def _am_open_quote(s: str) -> str:
    """The quote of a quoted scalar that starts s's value and does not close on it, or ""."""
    v = s[_AM_VALUE_START.match(s).end():]
    if not v or v[0] not in "\"'" or _am_quoted(v, 0) is not None:
        return ""
    return v[0]


def _am_value_may_follow(line: str) -> bool:
    """Whether the line ends where a value is still to come."""
    f = line.split(" #", 1)[0].split()
    if not f:
        return True
    last = f[-1]
    return last in ("-", "?") or last[0] in "&!" or last[-1] in ":,[{"


def _am_block_header(line: str) -> bool:
    """Whether the line ends in a block scalar's header, `key: |-` or `- >2`."""
    f = line.split(" #", 1)[0].split()
    if len(f) < 2 or f[-1][0] not in "|>" or f[-1][1:].strip("-+0123456789"):
        return False
    return f[-2] == "-" or f[-2].endswith(":") or f[-2][0] in "&!"


def _am_value_tail(lines: list, i: int, base: int, dashes: bool, quote: str = "") -> Tuple[int, bool]:
    """The last line of the value of a key at column base that goes on under line i, and whether any of those lines is
    more than a comment. dashes: list items at the key's own column belong to it. quote: the quote the value left open
    on line i; a quoted scalar is read to its closing quote whatever the columns of its lines."""
    end, content = i, False
    # the indent of a block scalar's header, while its lines are read: a quote there opens nothing
    literal = _am_indent(lines[i]) if _am_block_header(lines[i]) else -1
    opens = _am_value_may_follow(lines[i])  # whether a value may start on the next line with nothing before it
    for j in range(i + 1, len(lines)):
        line = _am_no_cr(lines[j])
        if literal >= 0 and not quote:
            if not line.strip():
                continue
            if _am_indent(line) > literal and _am_indent(line) > base:
                end, content = j, True
                continue
            literal = -1
        if quote:
            end, content = j, True
            if _am_quoted(quote + line, 0) is not None:
                quote = ""
            continue
        t = line.strip()
        if not t:
            continue
        ind = _am_indent(line)
        if t[0] == "#" and ind <= base:
            continue  # a comment there ends nothing
        closer = ind == base and t[0] in "]}"
        if ind <= base and not closer and not (dashes and ind == base and _am_dash(t)):
            break
        end = j
        if t[0] != "#":
            content = True
            # a line that only goes on a plain scalar may start with a quote
            start = t.lstrip("[{ \t")
            if opens or not start or start[0] not in "\"'":
                quote = _am_open_quote(line)
            opens = _am_value_may_follow(line)
            if _am_block_header(line):
                literal = ind
        if closer:
            break
    return end, content


def _am_flow_base(line: str) -> int:
    """The column the further lines of a flow collection on this line stand deeper than."""
    line = _am_no_cr(line)
    pos = _am_indent(line)
    while line.startswith("- ", pos):
        pos = _am_skip(line, pos + 1)
    return _am_indent(line) if line[pos:pos + 1] in ("{", "[") else pos


def _am_header_block(lines: list, i: int, key_col: int, changed: list, budget: list) -> Tuple[list, int, bool]:
    """Masks a value written under its key's line, at column key_col: the lines that take its place, the last line of
    the input they stand for and whether a value is written there."""
    first = i + 1
    while first < len(lines) and _am_blank(_am_no_cr(lines[first])):
        first += 1
    if first == len(lines) or not _am_inside(_am_no_cr(lines[first]), key_col):
        return [], i, False
    head = _am_no_cr(lines[first])
    trimmed = head.lstrip(" \t")
    pad = head[:len(head) - len(trimmed)]
    end, _ = _am_value_tail(lines, i, key_col, True)
    plain = True
    for j in range(first, end + 1):
        line = _am_no_cr(lines[j])
        if _am_blank(line):
            continue
        t = line.strip()
        plain = _am_indent(line) == len(pad) and len(t) > 2 and t[0] == "-" and t[1] in " \t"
        if plain:
            v = t[1:].strip()
            plain = not v.startswith("[") and _am_clean_value(v, 0, False) is not None
        if not plain:
            break
    if plain:
        under = []
        for j in range(i + 1, end + 1):
            line = _am_no_cr(lines[j])
            if _am_blank(line):
                under.append(_am_commented(line, True, changed) + _am_cr(lines[j]))
                continue
            v = line.strip()[1:].strip()
            if v != _AM_PLACEHOLDER:
                _am_count_value(v, changed)
            under.append(pad + "- " + _AM_PLACEHOLDER + _am_cr(lines[j]))
        return under, end, True
    under = [_am_commented(_am_no_cr(lines[j]), True, changed) + _am_cr(lines[j]) for j in range(i + 1, first)]
    if _am_dash(trimmed):
        return under + _am_header_items(lines, first, end, pad, changed, budget), end, True
    # a collection or a quoted scalar is read to its own end, whatever the columns of its lines
    vs, anchors = _am_props(trimmed, 0)
    if _am_bracketed(trimmed, vs):
        e = _am_scan(head, lines, first, len(pad) + vs, budget)
        if e is not None and e[0] >= end:
            tail = _am_no_cr(lines[e[0]])[e[1]:]
            if _AM_AFTER_VALUE.fullmatch(tail):
                mark = _am_mark_for(trimmed[vs:])
                if e[0] == first:
                    value = head[len(pad) + vs:e[1]]
                    if value == mark or value == "[]":
                        return [], i, True
                    _am_count_value(value, changed)
                else:
                    changed[0] += 1
                under.append(pad + anchors + mark + tail + _am_cr(lines[e[0]]))
                return under, e[0], True
    value, tail = trimmed, ""
    n = _am_clean_value(trimmed, 0, False)
    if n is not None and end == first:
        value = trimmed[:n].rstrip(" \t")
        tail = trimmed[len(value):]
    mark = _am_mark_for(value)
    if end == first and (value == mark or value == "[]"):
        return [], i, True
    _am_count_value(value, changed)
    under.append(pad + mark + tail + _am_cr(lines[end]))
    return under, end, True


def _am_header_items(lines: list, first: int, end: int, pad: str, changed: list, budget: list) -> list:
    """Masks a block list whose items start at column len(pad) on lines[first..end], one mark an item: a save puts each
    value back where its mark stands, so the list keeps its length. The lines that go on an item go with it."""
    under, j = [], first
    while j <= end:
        line = _am_no_cr(lines[j])
        t = line.strip()
        if _am_blank(line):
            under.append(_am_commented(line, True, changed) + _am_cr(lines[j]))
        elif _am_indent(line) == len(pad) and _am_dash(t):
            e = min(_am_value_tail(lines, j, len(pad), False, _am_open_quote(line))[0], end)
            value = t[1:].strip()
            vs, _ = _am_props(value, 0)
            if _am_bracketed(value, vs):
                close = _am_scan(line, lines, j, len(line) - len(value) + vs, budget)
                if close is not None and close[0] <= end:
                    e = max(e, close[0])
            n = _am_clean_value(value, 0, False)
            if n is not None and e == j:
                value = value[:n].rstrip(" \t")
            mark = _am_mark_for(value)
            if e == j and value != mark:
                _am_count_value(value, changed)
            elif e > j:
                changed[0] += 1
            under.append(pad + "- " + mark + _am_cr(lines[e]))
            j = e
        j += 1
    return under


def _am_header_secrets(lines: list, i: int, line: str, key_re: re.Pattern, spans: list, in_flow: bool, cr: str,
                       changed: list, budget: list) -> Tuple[str, str, list, int, int]:
    """Masks the values of the keys key_re finds on lines[i]: what takes the line's place and its line end, the lines
    that follow it and the last line of the input they stand for. spans are the parts of the line whose keys are read,
    in order: (pos, -1) is from that column to the end, (pos, until) a flow collection that closes at until. in_flow:
    the line is inside a collection opened above.

    When a value ends on a later line, what takes the line's place stops at its mark and the last two answers are that
    line and the column behind the value there (else -1): the caller reads the rest of that line as a line of its own and
    writes it behind."""
    end, under = i, []
    # slices, so that `^` reads as Go's does
    keys = [(pos + m.start(), pos + m.end(), pos + m.start(1), pos + m.end(1), until)
            for pos, until in spans for m in key_re.finditer(line[pos:until if until >= 0 else len(line)])]
    if not keys:
        return line, cr, under, end, -1
    flow_at = re.search(r"[{,]", line)
    out, done = [], 0  # line[:done] is in out
    for at, after, group, key_col, until in keys:
        if at < done:
            continue  # inside a value already masked
        while line[after - 1] in " \t":
            after -= 1
        block = not in_flow and group == 0 and (flow_at is None or flow_at.start() >= key_col)
        start = _am_skip(line, after)
        empty = start == len(line) or line[start] == "#"
        vs, anchors = start, ""
        if not empty:
            vs, anchors = _am_props(line, start)
        bare = vs == len(line) or line[vs] == "#"
        if block and bare:
            u, e, found = _am_header_block(lines, end, key_col, changed, budget)
            if found:
                under, end = u, e
                break
        if bare:
            vs, anchors = start, ""  # `!word` or `&word` alone may be the value itself

        def goes_on() -> bool:
            """A block key's value has more lines under this one."""
            return block and _am_value_tail(lines, end, key_col, False)[1]

        if not empty:
            stopped = _am_clean_value(line, vs, not block)
            if stopped is not None:
                # in a flow collection a plain scalar with nothing behind it may go on
                behind = _am_skip(line, stopped)
                whole = block or _am_bracketed(line, vs) or (behind < len(line) and line[behind] in ",}]")
                if whole and not goes_on():
                    value = line[vs:stopped].rstrip(" \t")
                    if value != _am_mark_for(value) and value != "[]":
                        _am_count_value(value, changed)
                        out += [line[done:start], anchors + _am_mark_for(value)]
                        done = vs + len(value)
                    continue
        # a collection, a quoted scalar or a flow value is read to its own end
        if (not empty and (not block or _am_bracketed(line, vs))) or (empty and not block):
            at_line, col, text = end, vs, line
            if empty:
                at_line = end + 1
                while at_line < len(lines) and _am_blank(_am_no_cr(lines[at_line])):
                    at_line += 1
                if at_line < len(lines):
                    text = _am_no_cr(lines[at_line])
                    col = _am_skip(text, 0)
            if at_line < len(lines) and col < len(text) and text[col] not in ",}]":
                e = _am_scan(text, lines, at_line, col, budget)
                if e is not None:
                    closing = line if e[0] == end else _am_no_cr(lines[e[0]])
                    tail = closing[e[1]:]
                    tagged = vs > start and e[0] == end and closing[e[1] - 1] in "]}"
                    fits = not block or tagged or _AM_AFTER_VALUE.fullmatch(tail) is not None
                    if fits and e[0] == end and block and not tagged:
                        t = tail.strip()
                        if (not t or t[0] == "#") and goes_on():
                            fits = False
                    if fits and e[0] == end:
                        value = line[vs:e[1]].rstrip(" \t")
                        if value != _am_mark_for(value) and value != "[]":
                            _am_count_value(value, changed)
                            out += [line[done:start], anchors + _am_mark_for(value)]
                            done = vs + len(value)
                        continue
                    if fits:
                        changed[0] += 1
                        mark = anchors + _am_mark_for(text[col:col + 1])
                        if empty:
                            out.append(line[done:after])
                            done = start = after
                            mark = " " + mark
                        out += [line[done:start], mark]
                        return "".join(out), cr, under, e[0], e[1]
        # no value that ends: the rest of the line and the lines of the value go
        if empty:
            start = vs = after
        changed[0] += 1
        out += [line[done:start], " " if start == after else "", anchors + _am_mark_for(line[vs:vs + 1])]
        if until >= 0:
            done = until  # the collection closes on this line: nothing past it is the value
            continue
        base = key_col if block else _am_flow_base(lines[end])
        if not block and 0 <= budget[1] < base:
            base = budget[1]  # in a collection that never closes, a value may go on left of its own line
        opened = line[:start]
        end, _ = _am_value_tail(lines, end, base, False, _am_open_quote(line[vs:]))
        out.append(_am_closers(opened))  # the collections the value stood in went with its lines
        done = len(line)
        cr = _am_cr(lines[end])
        break
    out.append(line[done:])
    return "".join(out), cr, under, end, -1


def _am_closers(s: str) -> str:
    """The brackets that would close the flow collections s leaves open."""
    return "".join(reversed(_am_brackets(s)[0]))


def _mask_header_secret_values(value: Any, stats: Stats) -> Any:
    """A decoded `secrets` value under `http_headers` (Go: maskHeaderSecretValues)."""
    if isinstance(value, list):
        return [None if item is None else _mask_header_secret_values(item, stats) for item in value]
    if value in ("", _AM_PLACEHOLDER):
        return value
    if value != _AM_OWN_PLACEHOLDER:
        stats.add("alertmanager", 1)
    return _AM_PLACEHOLDER


_AM_SECRET_KEYS = {
    "url", "routing_key", "service_key", "user_key", "bot_token", "api_key", "api_secret", "token", "password",
    "credentials", "authorization", "bearer_token", "secret", "auth_password", "auth_secret", "auth_token",
    "app_token", "slack_app_token", "token_id", "rocketchat_token_id", "rocketchat_token", "alert_source_token",
    "secret_key", "client_secret", "smtp_auth_password", "smtp_auth_secret", "victorops_api_key", "opsgenie_api_key",
    "wechat_api_secret", "telegram_bot_token",
}


def _am_key_is_secret(key: str) -> bool:
    k = _normalize_key(key)
    return k in _AM_SECRET_KEYS or k.endswith("_url")


def _am_is_configs(key: str) -> bool:
    return _normalize_key(key).endswith("_configs")


def _am_indent(line: str) -> int:
    return len(line) - len(line.lstrip(" \t"))


def _am_inside(line: str, n: int) -> bool:
    i = _am_indent(line)
    return i > n or (i == n and _am_dash(line.strip()))


def _am_dash(t: str) -> bool:
    """Whether the stripped line is a list item. `-X:` is a key."""
    return t == "-" or t.startswith(("- ", "-\t"))


def _am_blank(line: str) -> bool:
    t = line.strip()
    return t == "" or t.startswith("#")


def _am_note(changed: list, value: str) -> None:
    """changed = [values hidden by this rule, Alertmanager's own placeholders rewritten (not counted)]."""
    if value == _AM_OWN_PLACEHOLDER:
        changed[1] += 1
    elif not value.startswith("<REDACTED:"):
        changed[0] += 1


def _am_flow(line: str, changed: list) -> str:
    if "{" not in line and "," not in line:
        return line

    def _pair(m: re.Match) -> str:
        if not _am_key_is_secret(m.group(2)) or m.group(4) == _AM_PLACEHOLDER:
            return m.group(0)
        _am_note(changed, m.group(4))
        return m.group(1) + m.group(2) + m.group(3) + _AM_PLACEHOLDER

    return _AM_FLOW_PAIR.sub(_pair, line)


def _mask_alertmanager_config(text: str, stats: Stats) -> str:
    if "receivers:" not in text or ("_configs:" not in text and "Configs:" not in text):
        return text
    lines = text.split("\n")
    out: list = []
    changed = [0, 0]
    # budget: what may still be read past a line to find where a value ends. flow_from, flow_end: the lines of a
    # header's collection that goes on; proxy_start, proxy_end: the same for a `proxy_connect_header: {…}`
    # budget[1]: the indent of the line that opened the collection the line stands in, -1 outside one
    budget = [4 * len(text) + (1 << 16), -1]
    flow_from, flow_end, proxy_start, proxy_end = -1, -1, -1, (-1, 0)
    top_indent, top_name, cfg_indent = -1, "", -1
    # headers_indent: column of the open `http_headers:` key; under: a `secrets` list's items, waiting for their key line
    # proxy_indent: the same for `proxy_connect_header:`
    headers_indent, proxy_indent, under = -1, -1, []
    # tracing_indent: of the open `tracing:` key, of which only the headers' secrets are read. A `receivers:` or
    # `global:` under it opens as anywhere else. commented: a section written after `#`, until the next line of its own
    tracing_indent, commented, commented_proxy = -1, False, False
    # join_at: where in out the line stands that goes behind carry, without the join_pad blanks it was given
    join_at, join_pad, carry = -1, 0, ""

    def join() -> None:
        nonlocal join_at, join_pad, carry
        if 0 <= join_at < len(out):
            out[join_at] = carry + out[join_at][join_pad:]
            join_at, join_pad, carry = -1, 0, ""

    i = 0
    while i < len(lines):
        join()
        out.extend(under)
        under = []
        raw = lines[i]
        line = raw[:-1] if raw.endswith("\r") else raw
        cr = raw[len(line):]
        i += 1
        if _am_blank(line):
            body = line.lstrip("# \t")
            if body:
                commented = commented or body in ("global:", "receivers:")
                commented_proxy = commented_proxy or body.startswith("proxy_connect_header:")
                if top_indent >= 0 or tracing_indent >= 0 or commented:
                    header = headers_indent >= 0 or proxy_indent >= 0 or commented_proxy
                    raw = _am_commented(line, header, changed) + cr
            out.append(raw)
            continue
        commented, commented_proxy = False, False
        # joined: this is the rest of a line a value ended on; its indent says nothing
        joined = join_at >= 0 and join_at == len(out)
        # held: a header's collection opened above goes on here, so the line's indent says nothing
        held = flow_from < i - 1 <= flow_end or joined
        if tracing_indent >= 0 and not held and not _am_inside(line, tracing_indent):
            tracing_indent = -1
        if top_indent >= 0 and not held and not _am_inside(line, top_indent):
            top_indent, top_name, cfg_indent = -1, "", -1
        if cfg_indent >= 0 and not held and not _am_inside(line, cfg_indent):
            cfg_indent = -1
        # the line's own key opens its section before its values are read: `receivers: [{…}]` is written on one line
        key, flow_head = "", False
        m = _AM_FLOW_HEAD.match(line)
        if m:
            key, flow_head = m.group(1), True
        else:
            m = _AM_SECTION.match(line)
            if m:
                key = m.group(1)
        if key:
            if top_indent < 0 and key in ("receivers", "global"):
                top_indent, top_name = _am_indent(line), key
            elif top_indent < 0 and key == "tracing":
                tracing_indent = _am_indent(line)
            elif top_indent < 0 and key == "event_recorder":
                # its webhook_outputs' URLs and http_config are read as global's
                top_indent, top_name = _am_indent(line), "global"
            elif top_name == "receivers" and cfg_indent < 0 and _am_is_configs(key):
                cfg_indent = _am_indent(line)
        in_scope = top_indent >= 0 and (top_name == "global" or cfg_indent >= 0)
        opened = top_indent >= 0 or tracing_indent >= 0
        # in a collection that never closes (a cut text) indentation closes nothing, and a block value is still read
        in_flow = held and (flow_end < len(lines) or joined)
        if headers_indent >= 0 and not held and not _am_inside(line, headers_indent):
            headers_indent = -1
        if opened and ("http_headers" in line or "httpHeaders" in line):
            m = _AM_HEADERS_KEY.match(line)
            headers_indent = len(m.group(1)) if m else _am_indent(line)
        if proxy_indent >= 0 and not held and not _am_inside(line, proxy_indent):
            proxy_indent = -1
        if (headers_indent >= 0 or proxy_indent >= 0) and "<REDACTED:" in line:
            m = _AM_LEFTOVER.match(line)
            if m:
                end, content = _am_value_tail(lines, i - 1, len(m.group(1)), False)
                if content and (end != i or lines[end].strip() != _AM_PLACEHOLDER):
                    first = i
                    while _am_blank(_am_no_cr(lines[first])):
                        first += 1
                    changed[0] += 1
                    under = [lines[first][:_am_indent(lines[first])] + _AM_PLACEHOLDER + _am_cr(lines[end])]
                    out.append(line + cr)
                    i = end + 1
                    continue
        # pos: where the keys of a block's `proxy_connect_header:` start; flows: the ones written as `{…}` on this line,
        # whose keys are read up to their own closing bracket
        pos, flows, at = 0, [], i - 1
        done = 0
        if at == proxy_end[0]:
            # the braces opened above close here: their keys are read up to that bracket, the rest is a line as any other
            done = proxy_end[1]
            flows.append((0, done))
            proxy_start, proxy_end = -1, (-1, 0)
        if opened and at > proxy_end[0] and "proxy_connect_header" in line:
            for m in _AM_PROXY_KEY.finditer(line):
                if m.start() < done:
                    continue
                start, _ = _am_props(line, _am_skip(line, m.end()))
                braces = start < len(line) and line[start] == "{"
                if not braces and m.start(1) == 0 and "{" not in line[:m.end(1)] and "," not in line[:m.end(1)]:
                    proxy_indent, pos = m.end(1), m.end()
                    break
                if braces:
                    close = _am_flow_close(line, start)
                    if close is not None:
                        flows.append((m.end(), close))
                        done = close
                        continue
                    shut = _am_scan(line, lines, at, start, budget)
                    if shut is None:
                        shut = (len(lines), 0)  # a cut text: every key below is one of the braces'
                    proxy_start, proxy_end, pos = at, shut, m.end()
                    break
                elif start < len(line) and line[start] != "#":
                    continue
                proxy_indent, pos = _am_indent(line), m.end()
                break
        # a collection of a header that goes on: indentation says nothing until it closes
        if at > flow_end and (headers_indent >= 0 or proxy_indent >= 0 or at == proxy_start) and (
                "{" in line or "[" in line):
            closers, opener = _am_brackets(line)
            if closers:
                shut = _am_scan(line, lines, at, opener, budget)
                if shut is None:
                    flow_from, flow_end = at, len(lines)  # a cut text: it never closes
                elif shut[0] > at:
                    flow_from, flow_end = at, shut[0]
        budget[1] = _am_indent(lines[flow_from]) if flow_from >= 0 and at <= flow_end else -1
        end, tail = at, -1
        if proxy_indent >= 0:
            line, cr, under, end, tail = _am_header_secrets(lines, at, line, _AM_ANY_KEY, flows + [(pos, -1)], in_flow,
                                                            cr, changed, budget)
        else:
            # what is written over before pos and before the closing column leaves the text after them as long as it was
            size = len(line)
            if flows:
                line, cr, _, _, _ = _am_header_secrets(lines, at, line, _AM_ANY_KEY, flows, in_flow, cr, changed,
                                                       budget)
            if at < proxy_end[0]:
                begin = 0
                if at == proxy_start:
                    begin = len(line) - (size - pos)
                    if headers_indent >= 0:
                        line, cr, _, _, _ = _am_header_secrets(lines, at, line, _AM_SECRETS_KEY, [(0, begin)], in_flow,
                                                               cr, changed, budget)
                        begin = len(line) - (size - pos)
                line, cr, under, end, tail = _am_header_secrets(lines, at, line, _AM_ANY_KEY, [(begin, -1)],
                                                                in_flow or at != proxy_start, cr, changed, budget)
            elif headers_indent >= 0:
                line, cr, under, end, tail = _am_header_secrets(lines, at, line, _AM_SECRETS_KEY, [(0, -1)], in_flow,
                                                                cr, changed, budget)
        if tail >= 0:
            # the rest of the line the value ends on is read next, at this line's indent, and written behind this one
            pad = _am_indent(line)
            # the line's first key is one of the collection's too
            carry += _am_flow("{" + line[join_pad:], changed)[1:] if opened else line[join_pad:]
            if end == proxy_end[0]:
                proxy_end = (end, proxy_end[1] + pad - tail)
            lines[end] = line[:pad] + lines[end][tail:]
            join_at, join_pad, i = len(out), pad, end
            continue
        i = end + 1
        if key:
            if flow_head and opened:
                line = _am_flow(line, changed)
            out.append(line + cr)
            continue
        if not in_scope:
            # a receiver written whole in flow form, `- {name: a, webhook_configs: [{url: x}]}`, has no `*_configs:` line
            if top_name == "receivers" and "{" in line:
                line = _am_flow(line, changed)
            out.append(line + cr)
            continue
        if joined or "{" in line:
            line = _am_flow(line, changed)
        m = _AM_KEY_LINE.match(line)
        if not m or not _am_key_is_secret(m.group(2)):
            out.append(line + cr)
            continue
        value = m.group(4).strip()
        if value == "" or value == _AM_PLACEHOLDER or value.startswith("#"):
            out.append(line + cr)
            continue
        _am_note(changed, value)
        out.append(m.group(1) + m.group(2) + m.group(3) + _AM_PLACEHOLDER + cr)
        if value[0] in "|>":
            key_col = len(m.group(1))
            end = i - 1
            for j in range(i, len(lines)):
                l = lines[j][:-1] if lines[j].endswith("\r") else lines[j]
                if l.strip() == "":
                    continue
                if _am_indent(l) <= key_col:
                    break
                end = j
            i = end + 1
    join()
    out.extend(under)
    if changed[0] + changed[1] == 0:
        return text
    stats.add("alertmanager", changed[0])
    return "\n".join(out)


# The annotation kubectl.kubernetes.io/last-applied-configuration of an object made by `kubectl apply` holds the whole
# object again as one line of JSON (a ConfigMap's data as strings inside it). The line rules cannot read such a line, so
# its value is read as JSON, goes through the object rules and is put back. Go twin: services/pkg/redact/lastapplied.go.
# The JSON is written compact; Go keeps the source's spacing, which kubectl writes compact too.
_LAST_APPLIED_LINE = re.compile(r"^([ \t]*)\"?" + re.escape(_LAST_APPLIED_NAME) + r"\"?:[ \t]*(.*)")


def _no_constant(name: str):
    raise ValueError(name)


def _redact_json_value(s: str, o: Options) -> Optional[Tuple[str, Stats]]:
    """The value as redacted JSON text and what that did, or None when it is not one JSON object or nothing changed."""
    body = s.strip()
    if not o.enabled or not body.startswith("{"):
        return None
    try:
        obj = json.loads(body, parse_constant=_no_constant)  # Go's json.Valid takes no NaN or Infinity
    except ValueError:
        # opens an object but is not whole JSON (cut by an output limit, or broken): the annotation only repeats the
        # object, so it goes whole as the mark a Secret's copy has (Go twin: redactJSONValue)
        st = Stats()
        st.add("secret", 1)
        return _SECRET_PLACEHOLDER, st
    red, st = redact_object(obj, o)
    if red == json.loads(body):
        return None
    return json.dumps(red, ensure_ascii=False, separators=(",", ":")), st


def _mask_last_applied_text(text: str, o: Options, stats: Stats) -> str:
    if _LAST_APPLIED_NAME not in text:
        return text
    o = replace(o, pii=False)  # personal data is read once, after this
    lines = text.split("\n")
    out: list = []
    i = 0
    while i < len(lines):
        m = _LAST_APPLIED_LINE.match(lines[i])
        rest = m.group(2).strip() if m else ""
        if not m or not rest:
            out.append(lines[i])
            i += 1
            continue
        head = lines[i][:len(lines[i]) - len(m.group(2))]
        indent = len(m.group(1))
        if rest[0] in "|>":
            body, end = [], i
            for j in range(i + 1, len(lines)):
                if lines[j].strip() == "":
                    body.append("")
                    continue
                if _indent_of(lines[j]) <= indent:
                    break
                body.append(lines[j].strip())
                end = j
            if end == i:
                out.append(lines[i])
                i += 1
                continue
            joined = "\n".join(body).strip()
            res = _redact_json_value(joined, o)
            if res is None:
                out.extend(lines[i:end + 1])
            else:
                pad = lines[i + 1][:_indent_of(lines[i + 1])]
                out.extend([lines[i], pad + res[0]])
                stats.merge(res[1])
            i = end + 1
            continue
        res = None
        wrap = None
        if rest[0] == "'" and len(rest) >= 2 and rest[-1] == "'":
            res = _redact_json_value(rest[1:-1].replace("''", "'"), o)
            wrap = lambda s: "'" + s.replace("'", "''") + "'"
        elif rest[0] == '"':
            try:
                decoded = json.loads(rest)
            except ValueError:
                decoded = None
            if isinstance(decoded, str):
                res = _redact_json_value(decoded, o)
                wrap = lambda s: json.dumps(s, ensure_ascii=False)
        elif rest[0] == "{":
            res = _redact_json_value(rest, o)
            wrap = lambda s: s
        if res is None:
            out.append(lines[i])
        else:
            out.append(head + wrap(res[0]))
            stats.merge(res[1])
        i += 1
    return "\n".join(out)


def _mask_secret_fields(value: dict, stats: Stats) -> None:
    """Mask what one mapping under a Secret holds of its values."""
    for f in _SECRET_VALUE_FIELDS:
        inner = value.get(f)
        if isinstance(inner, dict):
            for k in list(inner.keys()):
                inner[k] = _SECRET_PLACEHOLDER
                stats.add("secret", 1)
        elif inner is not None:
            value[f] = _SECRET_PLACEHOLDER
            stats.add("secret", 1)
    # metadata.annotations of an object, or annotations at the top of a describe answer
    anno = value.get("annotations")
    if isinstance(anno, dict) and _LAST_APPLIED_NAME in anno:
        anno[_LAST_APPLIED_NAME] = _SECRET_PLACEHOLDER
        stats.add("secret", 1)


def redact_object(value: Any, opts: Optional[Options] = None, _secret: bool = False,
                  numbers: Optional[Numbers] = None) -> Tuple[Any, Stats]:
    """Redact a decoded JSON/YAML value in place: credential-looking keys lose
    their values, a container env entry's value follows its name, every string
    goes through redact_text, and a mapping with kind: Secret (or an item
    without a kind in a SecretList) loses data/stringData wherever they sit
    under it, with the last-applied annotation of any annotations under it. ``numbers`` is passed to redact_text."""
    o = opts or from_env()
    if o.reading or not o.enabled:
        stats = Stats()
        return _read_object(value, o, _secret, stats, numbers, 0), stats
    from app.services import redact_floor  # it reads this module

    source, floor, stats = redact_floor.copy_of(value), redact_floor.copy_of(value), Stats()
    now = _read_object(value, replace(o, reading="now"), _secret, stats, numbers, 0)
    floor = _read_object(floor, replace(o, reading="floor", numbered=False), _secret, Stats(), None, 0)
    now, n = redact_floor.keep_hidden_in(source, now, floor)
    stats.add("key_name", n)
    return now, stats


def _read_object(value: Any, o: Options, _secret: bool, stats: Stats, numbers: Optional[Numbers], _am: int) -> Any:
    floor = o.reading == "floor"
    if isinstance(value, dict):
        secret = _secret or value.get("kind") == "Secret"
        secret_list = value.get("kind") == "SecretList"
        skip = set()
        if secret:
            _mask_secret_fields(value, stats)
            skip.update(_SECRET_VALUE_FIELDS)
            # a page snapshot may carry the YAML text next to the object
            if isinstance(value.get("yaml"), str):
                value["yaml"], n = strip_secret_text(value["yaml"])
                stats.add("secret", n)
                skip.add("yaml")
        from app.services import redact_written  # it reads this module

        if not floor:
            redact_written.mask_members(value, stats, o.on("authorization"), o.on("key_name"))
        if not floor and o.on("key_name"):
            from app.services import redact_lists

            redact_lists.mask_command_members(value, stats)
        env_name = value.get("name")  # the key is "value", so the name decides
        for k, v in list(value.items()):
            if k in skip:
                continue
            if k == _LAST_APPLIED_NAME and isinstance(v, str) and not secret:
                res = _redact_json_value(v, o)
                if res is not None:
                    # a value that was not whole JSON goes whole as the mark alone, as in Go; a whole one keeps its end
                    value[k] = res[0] if res[0] == _SECRET_PLACEHOLDER else res[0] + v[len(v.rstrip()):]
                    stats.merge(res[1])
                    continue
            if _am == 3 and k == "secrets" and v is not None:
                value[k] = _mask_header_secret_values(v, stats)
                continue
            if _am in (2, 3) and k == "proxy_connect_header" and isinstance(v, dict):
                for name, h in v.items():
                    if h is not None:
                        v[name] = _mask_header_secret_values(h, stats)
                continue
            if _am in (2, 3) and o.on("key_name") and isinstance(v, str) and v not in ("", _AM_PLACEHOLDER) and _am_key_is_secret(k):
                value[k] = _AM_PLACEHOLDER  # Alertmanager configuration: services/pkg/redact/jsontext.go
                if v != _AM_OWN_PLACEHOLDER:
                    stats.add("alertmanager", 1)
                continue
            if o.on("key_name") and _holds_credential(k, v):
                value[k] = "<REDACTED:" + k + ">"
                stats.add("key_name", 1)
                continue
            if k == "value" and isinstance(env_name, str) and o.on("key_name") and _holds_credential(env_name, v):
                value[k] = "<REDACTED:" + env_name + ">"
                stats.add("key_name", 1)
                continue
            if isinstance(v, list) and o.on("key_name") and _key_is_sensitive(k):
                for i, item in enumerate(v):
                    if _holds_credential(k, item):
                        v[i] = "<REDACTED:" + k + ">"
                        stats.add("key_name", 1)
            if secret_list and k == "items" and isinstance(v, list):
                # A typed list's items carry no kind of their own; kubectl reads them as the list's (apimachinery decodeToList).
                for i, item in enumerate(v):
                    own_kind = isinstance(item, dict) and isinstance(item.get("kind"), str) and item["kind"] != ""
                    v[i] = _read_object(item, o, secret or (isinstance(item, dict) and not own_kind), stats, numbers, _am)
                continue
            child_am = _am
            if o.on("key_name"):
                if k == "receivers" and isinstance(v, list):
                    child_am = 1
                elif k in ("global", "event_recorder") and isinstance(v, dict) and isinstance(value.get("receivers"), list):
                    child_am = 2
                elif k == "tracing" and isinstance(v, dict) and isinstance(value.get("receivers"), list):
                    child_am = 4
                elif _am == 1 and isinstance(v, list) and _am_is_configs(k):
                    child_am = 2
                elif _am in (2, 4) and _normalize_key(k) == "http_headers":
                    child_am = 3
            value[k] = _read_object(v, o, secret, stats, numbers, child_am)
        return value
    if isinstance(value, list):
        if not floor and o.on("key_name"):
            from app.services import redact_lists

            redact_lists.mask_list_items(value, stats)
        for i, v in enumerate(value):
            value[i] = _read_object(v, o, _secret, stats, numbers, _am)
        return value
    if isinstance(value, str):
        out, s = redact_text(value, o, numbers)
        stats.merge(s)
        return out
    return value


# --- command lines --------------------------------------------------------------

# Go's twin is services/pkg/redact/command.go, for a terminal's row; both run the "commands" of redact_shape_cases.json. The
# key-name rule above reads whole lines, so it misses a credential among the words of a command (sh -c "mysql --password=x",
# env TOKEN=x app). ASCII as in Go, with the arguments' separator named, since ASCII \s leaves it out.

_ARG_SEP = "\x1f"  # joins a command's arguments for the rules below, which read it as a space
_WORD = r"""("[^"\x1f]*"|'[^'\x1f]*'|[^\s"',;|&)\]\x1f]+)"""
_CREDENTIAL_WORD = r"(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|dsn|connection[_-]?string|pgpass|[_.\-]pass)"
_WORD_ASSIGN = re.compile(r"""(--from-file=["']?|^|[^\w.\-])((?=[\w.\-]*""" + _CREDENTIAL_WORD + r")[\w.\-]*+)([ \t]*[=:][ \t]*)" + _WORD, re.I | re.A)
_WORD_FLAG = re.compile(r"(^|[^\w.\-])(-(?=[\w.\-]*" + _CREDENTIAL_WORD + r")[\w.\-]*+)([\s\x1f]+)" + _WORD, re.I | re.A)
# What holds a credential by its place, not its name: -p is a port or a path outside these programs, and a header's whole
# value is the credential, a scheme word included.
_PLACED_CREDENTIALS = [
    re.compile(r"(\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b[^|;&\n]{0,500}?[\s\x1f]-p)" + _WORD, re.A),
    re.compile(r"(\bsshpass\b[^|;&\n]{0,500}?[\s\x1f]-p[\s\x1f]*)" + _WORD, re.A),
    re.compile(r"(\bredis-cli\b[^|;&\n]{0,500}?[\s\x1f]-a[\s\x1f]+)" + _WORD, re.A),
    re.compile(r"([\s\x1f](?:-u|--user)[\s=\x1f]+[^\s:\x1f]+:)" + _WORD, re.A),
    re.compile(r"(\b(?:proxy-authorization|authorization|set-cookie|cookie)[ \t]*:[ \t]*)([^\x1f\n\"']+)", re.I | re.A),
]
_SHELL_REFERENCE = re.compile(r"""^["']?\$\{?[A-Za-z_][A-Za-z0-9_]*\}?["']?$""")
_NOT_A_VALUE = _HARMLESS | {"null", "~", "[]", "{}", "|", ">", "|-", ">-"}


def word_key_is_sensitive(key: str) -> bool:
    """A flag or variable named like a credential: PGPASSWORD or --db-token, but not --password-file or --token-ttl."""
    k = key.lstrip("-")
    return _key_is_sensitive(k) or _normalize_key(k).endswith(("password", "passwd", "secret", "token"))


def redact_words(text: str) -> str:
    """Mask the credentials among the words of a command line. A value that names a shell variable is not one."""

    def _value(m: re.Match) -> str:
        before, key, value = m.group(1), m.group(2), m.group(4)
        if not word_key_is_sensitive(key) or _SHELL_REFERENCE.match(value) or value.startswith(("<REDACTED", "-")) or value.lower() in _NOT_A_VALUE:
            return m.group(0)
        if is_working_directory(key, value.strip("\"'")) or _file_after_a_key(before, value):
            return m.group(0)
        return before + key + m.group(3) + "<REDACTED:" + key.lstrip("-") + ">"

    text = _WORD_ASSIGN.sub(_value, text)
    text = _WORD_FLAG.sub(_value, text)
    for rule in _PLACED_CREDENTIALS:
        text = rule.sub(lambda m: m.group(1) + "<REDACTED:password>", text)
    return text


def redact_command(argv: list, opts: Optional[Options] = None) -> list:
    """Mask a command's arguments one for one: each through the text rules, then the words of all of them together, so
    a flag's value may be the next argument."""
    masked = [redact_text(a, opts)[0].replace(_ARG_SEP, " ") for a in argv]
    return redact_words(_ARG_SEP.join(masked)).split(_ARG_SEP)
