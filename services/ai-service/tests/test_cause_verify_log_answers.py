"""ai.causeMode's start_up_only check (app/services/ai/cause_verify.py) on k8s_get_pod_logs answers as the whole-log read
writes them (AI_LOG_READ_WHOLE): fixtures/whole_log_cause_answers.json is written by tool-server's
TestLogReadWhole_CauseAnswersFixture, so a change of the answer's shape lines fails here. An error marked start-up and
ended is start-up only; an error still logged, also one numbered from the end after a read stopped at its budget,
is what fails now; the shapes a search without a match lists are read as well."""
import json
import pathlib

import pytest

from tests.test_cause_verify import LOGS, answer, block, calls, fired, line

ANSWERS = json.loads((pathlib.Path(__file__).parent / "fixtures" / "whole_log_cause_answers.json").read_text())
REPORT = "## Root cause\nDeployment app-1 fails on its config."
CAUSE = "Deployment/ns-1/app-1"


@pytest.mark.parametrize("name", ["start-up error", "search without a match"])
def test_an_error_at_the_start_that_ended_is_start_up_only(name):
    cs = calls((*LOGS, ANSWERS[name]))
    text = answer(REPORT, block(CAUSE))
    assert fired(text, cs) == ["start_up_only"]
    assert "(06:00:05, +7s after the start)" in line(text, cs, "start_up_only")


@pytest.mark.parametrize("name", ["start-up error, one still", "start-up error, one still, end"])
def test_an_error_still_logged_is_what_fails_now(name):
    cs = calls((*LOGS, ANSWERS[name]))
    assert fired(answer(REPORT, block(CAUSE)), cs) == []


def test_the_fixture_holds_the_shape_lines_the_check_reads():
    assert "\nE ×1 L6 06:00:05 +7s start-up ended: " in ANSWERS["start-up error"]
    assert "\n# E ×1 L6 06:00:05 +7s start-up ended: " in ANSWERS["search without a match"]
    assert "\nE ×20 end-199→end-9 06:56:40→06:59:50 +3402s still [505→506; values per <_>: 1, 7]: " in ANSWERS["start-up error, one still, end"]
