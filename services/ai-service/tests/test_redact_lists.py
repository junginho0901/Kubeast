"""A command written as a list. Go runs the same cases (lists_test.go)."""
import json
import time
from pathlib import Path

import pytest

from app.services.redact import Options, redact_object, redact_text

_CASES = json.loads((Path(__file__).parent / "fixtures" / "redact_list_cases.json").read_text())


@pytest.mark.parametrize("case", _CASES["masked"], ids=lambda c: c["name"])
def test_masked(case):
    out, stats = redact_text(case["input"], Options())
    assert out == case["want"]
    assert stats.count >= 1
    assert redact_text(out, Options())[0] == out


@pytest.mark.parametrize("text", _CASES["kept"])
def test_kept(text):
    assert redact_text(text, Options())[0] == text


@pytest.mark.parametrize("case", _CASES["objects"], ids=lambda c: c["name"])
def test_decoded_members(case):
    assert redact_object(json.loads(json.dumps(case["input"])), Options())[0] == case["want"]


@pytest.mark.parametrize("unit", ["[", "[\\\"", "[\\\"-", "\\\"-", "[\"--a\",", "- --password\n", "- a\n", "- --x\n- y\n", "args: [", "[\"-", "\"-", "command: [\"mysql\"]\n"])
def test_time_grows_with_length(unit):
    text = unit * (200_000 // len(unit))
    started = time.perf_counter()
    redact_text(text, Options())
    assert time.perf_counter() - started < 10
