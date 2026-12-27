"""Credentials as prose, markdown, tables and command lines write them. Go runs the same cases (written_test.go)."""
import json
import time
from pathlib import Path

import pytest

from app.services.investigation.prompt import alert_message, incident_message
from app.services.redact import Options, redact_object, redact_text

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


@pytest.mark.parametrize("case", _CASES["objects"], ids=lambda c: c["name"])
def test_decoded_members(case):
    assert redact_object(json.loads(json.dumps(case["input"])), Options())[0] == case["want"]


def test_first_message_of_an_investigation_masks_a_table_in_an_annotation():
    alert = {"annotations": {"runbook": "# login\n| password | Qz7demo-pw |\nkeep"}}
    assert "Qz7demo-pw" not in alert_message(cluster="c", alert=alert)
    assert "Qz7demo-pw" not in incident_message(cluster="c", alerts=[alert], total=1)
    assert "Qz7demo-pw" in alert["annotations"]["runbook"]


# A long run a rule reads to its end and then does not take.
_RUNS = [
    "API key: ", "토큰: ", "**password**: ", "| password | ", "| token | ", "app --password ", "app --token ", "curl -u ",
    "curl -u a:", "mysql -p", "Cookie: ", "Cookie: a=", "Authorization: ", "curl -H x-token:", "password:\n  ",
    "token:\n  ", '["app","--token","', "- --token\n- ",
    'app --password "$(', "mysql -p'$(", '["app","--password","$(',
]
_TAILS = ["a", "A", "Aa", "a-", "aA", "1", " ", "-", "_", "=", ":", ".", "\t", "(", "(a)", "$(", "((", "{{", "${a}"]


@pytest.mark.parametrize("head", _RUNS)
def test_time_on_a_run_that_fails_at_its_end(head):
    for unit in _TAILS:
        for size in (40, 20_000):
            text = head + unit * (size // len(unit)) + "1!"
            started = time.perf_counter()
            redact_text(text, Options())
            assert time.perf_counter() - started < 2, (unit, size)


@pytest.mark.parametrize("head", ["", "| x |\n", "[", "command:\n"])
def test_time_on_a_long_blank_line(head):
    text = head + " " * 200_000 + "x |"
    started = time.perf_counter()
    redact_text("| a |\n" + text, Options())
    assert time.perf_counter() - started < 10


_UNITS = [
    "password: ", "**password**: ", "비밀번호: ", ":", "a", " ", "| password ", "| password | x |\n", "curl -u ", "curl ",
    "curl -u a", "-u a:", "mysql -p", " --password ", "--a-", "Authorization: ", "password:\n", "`token`: `", "\\\n",
    "Cookie: a=", "cookie: ;", "curl -u a:b ; ", "| \"", "-H x-token:", "sshpass -v ", "a-", "password: a-",
]


@pytest.mark.parametrize("unit", _UNITS)
def test_time_grows_with_length(unit):
    text = "curl mysql " + unit * (200_000 // len(unit))
    started = time.perf_counter()
    redact_text(text, Options())
    assert time.perf_counter() - started < 10
