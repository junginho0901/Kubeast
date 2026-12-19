"""The five patterns of redact.py that took time growing with the square or the cube of a long line now read it in time
linear in its length. Each answers as the pattern it replaced did (the earlier ones are written out here) on random
texts of the characters and words they read, and 200,000 characters built to make the earlier ones slow are redacted in
under a second. A length limit would leave the secret of a long line unmasked, so there is none."""
import random
import time

import re

import pytest

from app.services import redact

OLD_KEY_VALUE_LINE = re.compile(
    r'^([ \t]*-?[ \t]*(?:export[ \t]+)?"?([A-Za-z0-9_.\-]+)"?[ \t]*[:=][ \t]*)("?)([^"\r\n]*?)("?[ \t]*,?)[ \t]*$', re.M
)
OLD_ENV_LIST_YAML = re.compile(
    r'^([ \t]*-?[ \t]*name:[ \t]*"?([A-Za-z0-9_.\-]+)"?[ \t]*\r?\n[ \t]*value:[ \t]*)("?)([^"\r\n]*?)("?)[ \t]*$', re.M
)
OLD_LIST_ITEM = re.compile(r"^([ \t]*-[ \t]+)((?:[ \t]*(?:[^ \t\r]|\r(?=.)))*)([ \t]*\r?)$")
OLD_PRIVATE_KEY = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----")
OLD_URL_CREDENTIALS = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*://[^:/\s@\"']+:)[^@\s\"']+(@)", re.A)

LIST_PARTS = ["-", "- ", " ", "\t", "  ", "\r", "a", "x y", ":", '"', "'", "#", "b"]
KV_PARTS = [" ", "\t", "  ", "-", "- ", "export", "export ", '"', "password", "a", "b", ":", "=", ",", ", ", "\r", "x",
            "_", ".", "token", "'", "#"]
ENV_PARTS = [" ", "\t", "-", "- ", "name:", "name: ", "value:", "value: ", "\n", "\r", "\r\n", '"', "password", "a", "b",
             ",", "x y", "'"]
PK_PARTS = ["-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----",
            "-----END RSA PRIVATE KEY-----", "-----BEGIN ", "-----END ", "PRIVATE KEY-----", " PRIVATE KEY", "x", "\n", " ",
            "-", "A1", "-----"]
URL_PARTS = ["A", "a", "z", "1", "+", ".", "-", "://", ":", "/", "@", " ", "\t", '"', "'", "u", "p", "!", "\n",
             "postgres://", "user:pw@", "é", "_", "%"]

ROUNDS = 20000


def _texts(parts, longest, seed, extra=()):
    rnd = random.Random(seed)
    pool = list(parts) + list(extra)
    return ["".join(rnd.choice(pool) for _ in range(rnd.randint(0, longest))) for _ in range(ROUNDS)]


def _found(p, s):
    return [(m.span(), m.groups()) for m in p.finditer(s)]


def _one(p, s):
    m = p.match(s)
    return None if m is None else (m.span(), m.groups())


def _old_list_item(s):
    m = OLD_LIST_ITEM.match(s)
    return None if m is None else m.groups()


def test_list_item_same_answer():
    for s in _texts(LIST_PARTS, 14, 1):
        assert redact._list_item(s) == _old_list_item(s), repr(s)


@pytest.mark.parametrize("line, parts", [
    ("- a", ("- ", "a", "")),
    ("\t- \t a b \t", ("\t- \t ", "a b", " \t")),
    ("- a\r", ("- ", "a", "\r")),
    ("- a \r", ("- ", "a", " \r")),
    ("- a\r\r", ("- ", "a\r", "\r")),
    ("- a\rb", ("- ", "a\rb", "")),
    ("- \r", ("- ", "", "\r")),
    ("- \t\t", ("- \t\t", "", "")),
    ("-\t\t", ("-\t\t", "", "")),
    ("-", None),
    ("-a", None),
    ("a - b", None),
])
def test_list_item_parts(line, parts):
    assert redact._list_item(line) == parts
    assert _old_list_item(line) == parts


def test_list_item_with_newlines_is_read_in_a_second():
    for n in (1000, 10_000, 100_000):
        for s in ("-\t" + "\t\t" * n + "\r\n-", "-\t" + "\t\t" * n + "\n", "- " + "a \t" * n + "\r\n- "):
            t0 = time.perf_counter()
            redact._list_item(s)
            assert time.perf_counter() - t0 < 1.0, (n, s[:12])


@pytest.mark.parametrize("extra", [(), ("\n", "\r\n")])
def test_key_value_line_same_answer(extra):
    for s in _texts(KV_PARTS, 16, 2, extra):
        assert _found(redact._KEY_VALUE_LINE, s) == _found(OLD_KEY_VALUE_LINE, s), repr(s)


def test_env_list_yaml_same_answer():
    for s in _texts(ENV_PARTS, 16, 4):
        assert _found(redact._ENV_LIST_YAML, s) == _found(OLD_ENV_LIST_YAML, s), repr(s)


def test_private_key_same_answer():
    for s in _texts(PK_PARTS, 10, 5):
        stats = redact.Stats()
        new = redact._sub_private_key(s, stats)
        old, n = OLD_PRIVATE_KEY.subn("<REDACTED:private_key>", s)
        assert (new, stats.kinds.get("private_key", 0)) == (old, n), repr(s)


def test_url_credentials_same_answer():
    for s in _texts(URL_PARTS, 18, 6):
        stats = redact.Stats()
        new = redact._sub_url_credentials(s, stats)
        old, n = OLD_URL_CREDENTIALS.subn(lambda m: m.group(1) + "<REDACTED:password>" + m.group(2), s)
        assert (new, stats.kinds.get("url_credentials", 0)) == (old, n), repr(s)


def _line(prefix, suffix, n):
    return prefix + "\t" * (n - len(prefix) - len(suffix)) + suffix


N = 200_000
WORST = {
    "list item, tabs inside": lambda: "passwords:\n" + _line("- a", "b", N),
    "key value, tabs inside the value": lambda: _line("password: a", "b", N),
    "key value, tabs in the head": lambda: _line("", "!", N),
    "key value, a quote that fails": lambda: _line("password: a", '"x"y', N),
    "key value, commas": lambda: "password: a" + " ," * (N // 2) + "x",
    "key value, commas at the end": lambda: "password: a" + "," * N,
    "key value, spaced commas at the end": lambda: "password: a" + " ," * (N // 2),
    "env list, tabs in the head": lambda: _line("", "!", N),
    "env list, tabs inside the value": lambda: _line("name: password\nvalue: a", "b", N),
    "private key, begins with no end": lambda: ("-----BEGIN PRIVATE KEY-----" * (N // 27 + 1))[:N],
    "url, a run of letters": lambda: "@://" + "A" * N,
    "url, letters and digits": lambda: "@://" + "A1" * (N // 2),
    "url, scheme repeated": lambda: "@" + "A://!:" * (N // 6),
    "url, the at sign last": lambda: "x://u:" + "A://!:" * (N // 6) + "@",
}


@pytest.mark.parametrize("name", list(WORST))
def test_long_input_is_read_in_a_second(name):
    text = WORST[name]()
    t0 = time.perf_counter()
    redact.redact_text(text, redact.Options())
    assert time.perf_counter() - t0 < 1.0, name


def test_long_line_secret_is_still_masked():
    text = "password: " + "x" * 150_000 + "\t" * 50_000 + "z"
    out, _ = redact.redact_text(text, redact.Options())
    assert "xxxxxxxx" not in out
    url = "postgres://u:" + "p" * 150_000 + "@host/db"
    assert "ppppppp" not in redact.redact_text(url, redact.Options())[0]


# The earlier order of the key-value value's branches (commit 09879c8ea put the single comma first): the comma runs were
# tried first and a line of trailing commas was read again once per comma. The test puts that order back in the pattern
# and asks for the slowness, so a timing test above that no longer fails on it is found here.
_KV_VALUE_COMMA_RUNS_FIRST = r'''(?:[^"\r\n \t,]++|[ \t,]++(?=[^"\r\n \t,])|[ \t,]++(?=")|[ \t]*+,(?=[ \t]*+,))*+'''


def _timed(pattern, text, runs=3):
    best = None
    for _ in range(runs):
        t0 = time.perf_counter()
        pattern.sub("", text)
        took = time.perf_counter() - t0
        best = took if best is None else min(best, took)
    return best


def test_key_value_comma_order_mutant_is_found_by_the_timing_inputs():
    assert redact._KV_VALUE in redact._KEY_VALUE_LINE.pattern
    mutant = re.compile(redact._KEY_VALUE_LINE.pattern.replace(redact._KV_VALUE, _KV_VALUE_COMMA_RUNS_FIRST), re.M)
    assert mutant.pattern != redact._KEY_VALUE_LINE.pattern
    # Both patterns run on the same text in the same process, so the slowness is judged by their ratio and not by a
    # wall-clock limit, which a slow or a fast runner moves (the real pattern is linear, the mutant takes the square).
    text = "password: a" + "," * 20_000
    mutant_time = _timed(mutant, text)
    real_time = _timed(redact._KEY_VALUE_LINE, text)
    assert mutant_time > 20 * max(real_time, 1e-4), (real_time, mutant_time)
