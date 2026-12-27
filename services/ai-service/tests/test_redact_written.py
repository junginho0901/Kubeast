"""Credentials as prose, markdown, tables and command lines write them. Go runs the same cases (written_test.go)."""
import json
import time
from pathlib import Path

import pytest

from app.services.redact import Options, redact_text

_CASES = json.loads((Path(__file__).parent / "fixtures" / "redact_written_cases.json").read_text())


@pytest.mark.parametrize("case", _CASES["masked"], ids=lambda c: c["name"])
def test_masked(case):
    out, stats = redact_text(case["input"], Options())
    assert out == case["want"]
    assert stats.count >= 1
    assert redact_text(out, Options())[0] == out


@pytest.mark.parametrize("text", _CASES["kept"])
def test_kept(text):
    assert redact_text(text, Options())[0] == text


_UNITS = [
    "password: ", "**password**: ", "비밀번호: ", ":", "a", " ", "| password ", "| password | x |\n", "curl -u ", "curl ",
    "curl -u a", "-u a:", "mysql -p", " --password ", "--a-", "Authorization: ", "password:\n", "`token`: `", "\\\n",
]


@pytest.mark.parametrize("unit", _UNITS)
def test_time_grows_with_length(unit):
    text = "curl mysql " + unit * (200_000 // len(unit))
    started = time.perf_counter()
    redact_text(text, Options())
    assert time.perf_counter() - started < 10
