"""A shared secret set shorter than 32 bytes stops ai-service's start (app/shared_secrets.py)."""
import os
import subprocess
import sys

import pytest

from app import shared_secrets

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAMES = ("AI_APPROVAL_SECRET", "INTERNAL_API_TOKEN", "ALERT_WEBHOOK_TOKEN", "ALERT_INVESTIGATION_ENABLED")


@pytest.mark.parametrize("name", ["AI_APPROVAL_SECRET", "INTERNAL_API_TOKEN"])
def test_a_secret_under_32_bytes_is_refused_with_its_name_and_length_only(name):
    for value, size in (("s3cret", 6), ("x" * 31, 31), (" " + "y" * 31 + "\n", 31), ("가" * 10, 30)):
        with pytest.raises(shared_secrets.SharedSecretTooShort) as refused:
            shared_secrets.check({name: value})
        message = str(refused.value)
        assert f"{name} is {size} bytes" in message and "32 bytes or more" in message
        assert value.strip() not in message


def test_a_secret_of_32_bytes_or_more_or_none_is_taken():
    for value in ("a" * 32, "b" * 40, "c" * 64, "가" * 11, "", "   "):
        shared_secrets.check({"AI_APPROVAL_SECRET": value, "INTERNAL_API_TOKEN": value})


def test_the_webhook_token_counts_only_with_the_alert_investigation_on():
    shared_secrets.check({"ALERT_WEBHOOK_TOKEN": "short"})
    shared_secrets.check({"ALERT_WEBHOOK_TOKEN": "short", "ALERT_INVESTIGATION_ENABLED": "false"})
    with pytest.raises(shared_secrets.SharedSecretTooShort, match="ALERT_WEBHOOK_TOKEN is 5 bytes"):
        shared_secrets.check({"ALERT_WEBHOOK_TOKEN": "short", "ALERT_INVESTIGATION_ENABLED": "true"})
    shared_secrets.check({"ALERT_WEBHOOK_TOKEN": "w" * 40, "ALERT_INVESTIGATION_ENABLED": "true"})


def _start(env):
    clean = {k: v for k, v in os.environ.items() if k not in NAMES and not k.startswith("AI_TOOL_REPLAY_")}
    return subprocess.run([sys.executable, "-c", "import main"], cwd=ROOT, capture_output=True, text=True, timeout=120,
                          env={**clean, "MCP_ENABLED": "false", "METRICS_ENABLED": "false", **env})


@pytest.mark.parametrize("name", ["AI_APPROVAL_SECRET", "INTERNAL_API_TOKEN", "ALERT_WEBHOOK_TOKEN"])
def test_the_refusal_is_the_first_line_of_the_servers_log(name):
    """Started as the image starts it (Dockerfile's uvicorn), whose traceback of a failed import is 50 lines."""
    short = "zq" * 10
    clean = {k: v for k, v in os.environ.items() if k not in NAMES and not k.startswith("AI_TOOL_REPLAY_")}
    refused = subprocess.run([sys.executable, "-m", "uvicorn", "main:app", "--port", "0"], cwd=ROOT, text=True, timeout=120,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             env={**clean, "MCP_ENABLED": "false", "METRICS_ENABLED": "false",
                                  "ALERT_INVESTIGATION_ENABLED": "true", name: short})
    assert refused.returncode == 1
    assert refused.stdout.startswith(f"SharedSecretTooShort: {name} is 20 bytes; "), refused.stdout[:500]
    assert "Traceback" not in refused.stdout and short not in refused.stdout


def test_the_service_start_stops_on_a_short_secret_and_goes_on_with_a_long_one():
    refused = _start({"AI_APPROVAL_SECRET": "test-secret"})
    assert refused.returncode != 0
    assert "SharedSecretTooShort: AI_APPROVAL_SECRET is 11 bytes" in refused.stderr and "test-secret" not in refused.stderr
    started = _start({"AI_APPROVAL_SECRET": "a" * 64, "INTERNAL_API_TOKEN": "b" * 40})
    assert started.returncode == 0, started.stderr[-2000:]
