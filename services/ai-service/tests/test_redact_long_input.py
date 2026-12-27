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
    r'^([ \t]*-?[ \t]*(?:export[ \t]+)?"?([A-Za-z0-9_.\-]+)"?[ \t]*[:=][ \t]*)("?)([^"\r\n]*?)("?[ \t]*,?)[ \t]*(\r?)$', re.M
)
OLD_ENV_LIST_YAML = re.compile(
    r'^([ \t]*-?[ \t]*name:[ \t]*"?([A-Za-z0-9_.\-]+)"?[ \t]*\r?\n[ \t]*value:[ \t]*)("?)([^"\r\n]*?)("?)[ \t]*(\r?)$', re.M
)
OLD_LIST_ITEM = re.compile(r"^([ \t]*-[ \t]+)((?:[ \t]*(?:[^ \t\r]|\r(?=.)))*)([ \t]*\r?)$")
OLD_PRIVATE_KEY = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----")
# The loop's rule written as one regex: the user's name may be empty, and the password runs on to the last "@" before the
# path.
OLD_EMAIL = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b", re.A)
OLD_JWT = re.compile(r"\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\b", re.A)
URL_PASSWORD = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*://[^:/\s@\"']*:)([^@\s\"']*@(?:[^@\s\"'/?#,]*@)*)", re.A)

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

EMAIL_PARTS = ["a", "b1", "_", "-", ".", "+", "%", "@", "@", "@x.io", ".com", "é", " ", "a@b.io", "c"]
JWT_PARTS = ["eyJabcdefgh.abcdefgh.abcdefgh", "eyJ", "eyJ", "-", "_", ".", ".", "a", "abcdefgh", "abcdefgh", "eyJabcdefgh", " ", "é"]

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


def _fastest(run, limit):
    """The CPU seconds of the fastest of up to three runs: other work on the machine does not count against the limit."""
    best = None
    for _ in range(3):
        t0 = time.process_time()
        run()
        took = time.process_time() - t0
        best = took if best is None else min(best, took)
        if best < limit:
            break
    return best


def test_list_item_with_newlines_is_read_in_a_second():
    for n in (1000, 10_000, 100_000):
        for s in ("-\t" + "\t\t" * n + "\r\n-", "-\t" + "\t\t" * n + "\n", "- " + "a \t" * n + "\r\n- "):
            assert _fastest(lambda: redact._list_item(s), 1.0) < 1.0, (n, s[:12])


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


def test_email_same_answer():
    masked = 0
    for s in _texts(EMAIL_PARTS, 12, 8):
        found = []
        want, n = OLD_EMAIL.subn(lambda m: found.append(m.group(0)) or "<E>", s)
        stats, given = redact.Stats(), []
        got = redact._sub_emails(s, lambda address: given.append(address) or "<E>", stats)
        assert (got, given, stats.kinds.get("email", 0)) == (want, found, n), repr(s)
        masked += n
    assert masked > 1000


@pytest.mark.parametrize("unit", ["a-", "a@b-", "a@b.", "-@", "a@b.io"])
def test_personal_data_in_a_long_line_is_read_in_time(unit):
    text = unit * (N // len(unit))
    assert _fastest(lambda: redact.redact_text(text, redact.Options(pii=True)), 2.0) < 2.0


def test_jwt_same_answer():
    only = redact.Options(disabled=frozenset({"key_name"}))
    masked = 0
    for s in _texts(JWT_PARTS, 14, 7):
        want, n = OLD_JWT.subn("<REDACTED:jwt>", s)
        assert redact.redact_text(s, only)[0] == want, repr(s)
        masked += n
    assert masked > 1000


def test_url_credentials_same_answer():
    for s in _texts(URL_PARTS, 18, 6):
        stats = redact.Stats()
        new = redact._sub_url_credentials(s, stats)
        found = []

        def mask(m):
            if m.group(2)[:-1] in ("", "<REDACTED:password>"):
                return m.group(0)
            found.append(m)
            return m.group(1) + "<REDACTED:password>@"

        old = URL_PASSWORD.sub(mask, s)
        n = len(found)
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
    "a value of quotes and dots": lambda: "password=a" + '".' * (N // 2) + "a.",
    "jwt, starts with no dot after them": lambda: "eyJ-" * (N // 4),
    "jwt, starts after one dot": lambda: "eyJabcdefgh." + "eyJ-" * (N // 4),
    "url, a run of letters": lambda: "@://" + "A" * N,
    "url, letters and digits": lambda: "@://" + "A1" * (N // 2),
    "url, scheme repeated": lambda: "@" + "A://!:" * (N // 6),
    "url, the at sign last": lambda: "x://u:" + "A://!:" * (N // 6) + "@",
    "alertmanager, header lists that never close": lambda: _am("    X:\n      secrets: [\n", N),
    "alertmanager, closed header lists": lambda: _am("    X:\n      secrets: [a]\n", N),
    "alertmanager, many header keys on a line": lambda: _am_line("  http_headers: {", "secrets: [a], " * (N // 14)),
    "alertmanager, many unclosed quotes": lambda: _am_line("  http_headers: {", "secrets: ['a, " * (N // 14)),
    "alertmanager, many dashes before a flow value": lambda: _am("      " + "- " * 1000 + "{secrets: [\n", N),
    "alertmanager, proxy header lists that never close": lambda: _am("  proxy_connect_header:\n    X: [\n", N),
    "alertmanager, many proxy collections on a line": lambda: _am_line("  a: {", "proxy_connect_header: {X: [a]}, " * (N // 32)),
    "alertmanager, proxy collections that never close": lambda: _am_line("  a: {", "proxy_connect_header: {X: [a], " * (N // 32)),
    "alertmanager, quoted items that never close": lambda: _am('      secrets:\n      - "a\n', N),
    "alertmanager, commented lines": lambda: _am("    # secrets: [a, {url: b}, c: d\n", N),
    "alertmanager, many key-like quotes": lambda: _am_line("  a: {", 'url: "\\", ' * (N // 9)),
    "alertmanager, many marks left over": lambda: _am("    X: <REDACTED:a>,\n", N),
    "alertmanager, blanks in front of a mark": lambda: _am(" " * N + "password: abc x <REDACTED:a>\n", 1),
    "alertmanager, dashes in front of a mark": lambda: _am("- " * (N // 2) + "x <REDACTED:a>\n", 1),
    "alertmanager, a line of hashes": lambda: _am("    " + "#" * N + "x\n", 1),
    "alertmanager, dashes as a secrets value": lambda: _am("    secrets: " + "- " * (N // 2) + "\n", 1),
    "alertmanager, many header maps that never close": lambda: _am("    X: {secrets: [\n", N // 20),
    "alertmanager, brackets behind anchors": lambda: _am_header_line("x " + "&[ " * (N // 3)),
    "alertmanager, brackets behind tags": lambda: _am_header_line("x " + "!{ " * (N // 3)),
    "alertmanager, commas and brackets after blanks": lambda: _am_header_line(" " * (N // 2) + "a" + ",[" * (N // 4)),
    "alertmanager, blanks after a mark": lambda: _am_header_line("x: <REDACTED:a>" + " " * N + "y"),
}


def _am_header_line(rest):
    return "receivers:\n- webhook_configs:\n  - http_config:\n      http_headers:\n        " + rest + "\n"


def _am(line, n):
    # the comment holds what the rule looks for before it reads a text at all
    return "receivers:\n  http_headers: # _configs:\n" + line * (n // len(line))


def _am_line(head, rest):
    return "receivers:\n" + head + rest + "\n# _configs:\n"


@pytest.mark.parametrize("name", list(WORST))
def test_long_input_is_read_in_a_second(name):
    text = WORST[name]()
    assert _fastest(lambda: redact.redact_text(text, redact.Options()), 1.0) < 1.0, name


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


def _grows_linearly(short, long):
    """Whether reading `long`, twice the length of `short`, takes about twice as long. A limit in seconds does not hold on
    a busy machine: the two are read in turn, in CPU time, and only a pair that is over the ratio every time fails."""
    def read(text):
        t0 = time.process_time()
        redact.redact_text(text, redact.Options())
        return time.process_time() - t0

    for _ in range(5):
        took_short, took_long = read(short), read(long)
        if took_long <= 3 * took_short + 0.1:
            return True
    return False


def _quoted_texts(k):
    """The texts of the test below; those of k=2 are half as long as those of k=1."""
    n = 100_000 // k
    opened = "".join(" " * (i % 40) + "k: ''x\n" for i in range(n // 5))
    return ['a: "' + "x\\n" * (66_000 // k) + '"', 'a: "' + "x\n  " * (n // 2), "a: '" + "''" * n, opened,
            "a" + "\t" * (2 * n) + '"x"', "- " * n + '"x"', "- " * (n // 2) + "-a " * (30_000 // k) + '"x"',
            "'\"\n" * (330_000 // k), "  key: 'it was open\n" * (n // 10),
            '{"name": "A_TOKEN",' + "\n" * (2 * n) + '"value": "x', '"name": "DB_PASSWORD",' + " \n" * n + "x",
            "- name:" + " " * (2 * n) + "!\n  value: |\n    x\n", ".yml" * (n // 2) + ': "x"',
            "- name: A_TOKEN\r\n  value: a" + " \t" * n + "\rb\r\n"]


def test_quoted_values_are_read_in_time():
    for short, long in zip(_quoted_texts(2), _quoted_texts(1)):
        assert _grows_linearly(short, long), long[:20]


def test_a_surrogate_written_as_escapes_leaves_text_that_encodes():
    out = redact.redact_text('msg: "hi \\ud83d\\ude00\\npassword: x\\n"\n', redact.Options())[0]
    out.encode()


@pytest.mark.parametrize("unit", ["hooks.slack.com/services/", "https://hooks.slack.com/services/a/", " discord.com/api/v1", "discord.com/api/webhooks/", "a.logic.azure.com/", ".logic.azure.com/x?sig=a&"])
def test_webhook_addresses_are_read_in_time(unit):
    def texts(n):
        return unit * (n // len(unit)), "https://hooks.slack.com/services/" + "a/" * (n // 2) + "<", " discord.com/api/v" + "1" * n

    for short, long in zip(texts(1 << 19), texts(1 << 20)):
        assert _grows_linearly(short, long), (unit, long[:30])
