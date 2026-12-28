"""A text is read by 0.9.1's rules as well as today's (app/services/redact_floor.py). Go twin: services/pkg/redact/floor_test.go."""

import json
import random
import re
import time
from dataclasses import replace
from pathlib import Path

import pytest
import yaml

from app.services.redact import Options, _decode_quoted, _unfold_double, redact_command, redact_object, redact_text
from app.services.redact_floor import keep_hidden

_CASES = json.loads((Path(__file__).parent / "fixtures" / "redact_floor_cases.json").read_text(encoding="utf-8"))
_DOCS = json.loads((Path(__file__).parent / "fixtures" / "redact_floor_doc_cases.json").read_text(encoding="utf-8"))
_WORDS = re.compile(r"Zq[0-9]+k")


def _floor(text):
    return redact_text(text, replace(Options(), reading="floor", done={}))[0]


@pytest.mark.parametrize("case", _CASES, ids=[c["name"] for c in _CASES])
def test_shared_texts(case):
    # "floor" is what 0.9.1 answers, taken from its tag and not written again
    assert _floor(case["input"]) == case["floor"]
    assert redact_text(case["input"], Options())[0] == case["want"]


@pytest.mark.parametrize("case", _DOCS, ids=[c["name"] for c in _DOCS])
def test_shared_documents(case):
    # "want" is a document's answer, read as JSON; "hidden" is what the answer to a text does not show
    if "want" in case:
        assert redact_object(json.loads(case["input"]))[0] == case["want"]
    else:
        assert case["hidden"] not in redact_text(case["input"], Options())[0]


_PIECES = [
    "password", "token", "DB_PASSWORD", "api_key", "host", "name", "value", "--password", " -p", '"', '\\"', "'", ":", "=", " ", " ", ",", "{", "}", "[", "]",
    "\n", "\n  ", "\r\n", "\\n", "\\", "password: ", "password=", '"password":"', "- name: ", "\n  value: ", "<REDACTED:", "<REDACTED:password>", "<EMAIL_1>",
    ">", " x ", ".", "|", "**", "`", "비밀번호", ": ", "é", "é", "😀", "!@#", "://", "user:", "@", "mysql -u a -p", "curl -u ", "Authorization: Bearer ",
    "\\u0041", "\\x41", "%",
]


@pytest.mark.parametrize("few", [False, True])
def test_a_word_the_older_rules_do_not_show_is_not_shown(few):
    r = random.Random(1)
    for _ in range(3000):
        parts = []
        for i in range(r.randint(3, 30)):
            parts.append(f"Zq{r.randrange(3) if few else i}k" if r.randrange(4) == 0 else r.choice(_PIECES))
        text = "".join(parts)
        shown = set(_WORDS.findall(_floor(text)))
        assert set(_WORDS.findall(redact_text(text, Options())[0])) <= shown, text


def test_a_decoded_member_is_held_to_both_readings():
    assert redact_object({"note": r',PASSWORD:"aaaa1111\\\"'})[0] == {"note": ',PASSWORD:"<REDACTED:PASSWORD>"'}


@pytest.mark.parametrize("text", ["", "\r\n", "<REDACTED:password>", "password: <REDACTED:password>\r\n", "password=" + "x " * 100_000])
def test_edges(text):
    out = redact_text(text, Options())[0]
    assert redact_text(out, Options())[0] == out


def test_time_with_many_names():
    names = ["".join("abcdefghij"[int(c)] for c in str(i)) for i in range(30_000)]
    text = "".join(f"{n}_password Zq{i}k\n" for i, n in enumerate(names))
    now = "".join(f"{n}_password <REDACTED:{n}_password>\n" for n in names)
    floor = text.replace("Zq0k", "<REDACTED:password>")
    start = time.process_time()
    keep_hidden(text, now, floor)
    assert time.process_time() - start < 5


@pytest.mark.parametrize("unit", ["--token", "--password-", "token_", "secret.", "-pwd"])
def test_time_of_a_command_with_a_long_name(unit):
    start = time.process_time()
    redact_command(["app", unit * (65536 // len(unit)) + " x"])
    assert time.process_time() - start < 5


_QUOTED_PARTS = ["a", "b", " ", " ", "\t", "\n", "\n  ", "\r\n", "\r", "\\", '\\"', "\\\n", "\\ ", "\\n", "\\/", "\\x41", "\\u00e9", "\\ud800", "\\U00110000", "\\q",
                 '"', "'", ":", "#", "---", "...", "é", "한", "\x85", "\u2028", "\x00", "\ufeff", "😀"]


def test_a_double_quoted_value_unfolds_as_yaml_loads_it():
    r, unfolded = random.Random(1), 0
    for _ in range(20_000):
        lit = '"' + "".join(r.choice(_QUOTED_PARTS) for _ in range(r.randint(0, 8))) + r.choice(['"', '"', ""])
        value = _unfold_double(lit)
        if value is not None:
            unfolded += 1
            assert value == yaml.safe_load(lit), repr(lit)
    assert unfolded > 3000


def test_a_surrogate_is_no_decoded_text():
    assert _decode_quoted('"a\\ud800"', True) is None


@pytest.mark.parametrize("quote", ['"', "'"])
@pytest.mark.parametrize("run", [" " * 100_000, "\t" * 100_000, "\n" * 100_000, " \n" * 50_000, " " * 100_000 + "\n"], ids=["spaces", "tabs", "blank lines", "lines of a space", "spaces at a line end"])
def test_time_of_a_long_run_inside_a_quoted_value(quote, run):
    start = time.process_time()
    redact_text(f"log: {quote}a\n  b{run}c{quote}")
    assert time.process_time() - start < 5
