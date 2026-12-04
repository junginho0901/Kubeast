"""A Claude subscription's run that fails (_failure) or ends without a result (_ended) gives the last lines Claude Code wrote
to stderr in its error (app/services/claude_code.py), and the chat shows, logs and audits that error. A credential in those
lines is masked before the 600-character cut (app/services/redact.py), and with REDACTION_PII an email address too; the
chat's error, its log line and its audit row mask credentials whatever REDACTION_ENABLED says (debug_dump.safe_error)."""
import json
import logging

import pytest

from app.services import claude_code
from tests import claude_code_fake as fake
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes


def _r(n: int) -> str:
    return ("aB3dE6" * n)[:n]


# Built from pieces so the file holds no key-shaped literal (as test_redact.py).
SETUP_TOKEN = "sk-" + "ant-oat01-" + _r(60)
BEARER = _r(40)
EMAIL = "ops-oncall@example.com"
LINES = [
    "Claude Code starting",
    "API Error: 401 the token " + SETUP_TOKEN + " was refused",
    "retrying with Authorization: Bearer " + BEARER,
    "account " + EMAIL + " has no subscription",
]
ENDINGS = {
    "no result": ([], "Claude Code ended without a result | Claude Code starting"),
    "raised": ([fake.Raise(RuntimeError("Command failed with exit code 1"))],
               "Claude Code failed: Command failed with exit code 1: Claude Code starting"),
}


@pytest.fixture(autouse=True)
def redaction_defaults(monkeypatch):
    for name in ("REDACTION_ENABLED", "REDACTION_PII", "REDACTION_DISABLE", "REDACTION_NUMBERED"):
        monkeypatch.delenv(name, raising=False)


async def failed_text(monkeypatch, script) -> str:
    fake.install(monkeypatch, script)
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete([{"role": "user", "content": "why?"}], model="m", token="t")
    return str(err.value)


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", sorted(ENDINGS))
async def test_a_credential_in_the_stderr_lines_of_a_failed_run_is_masked_in_its_error(monkeypatch, slots_db, ending):
    tail, head = ENDINGS[ending]
    text = await failed_text(monkeypatch, [*(fake.Stderr(line) for line in LINES), *tail])
    assert text.startswith(head), text
    assert SETUP_TOKEN not in text and BEARER not in text, text
    assert text.count("<REDACTED:") >= 2 and "API Error: 401" in text and "retrying with" in text, text
    assert EMAIL in text  # personal data is masked only with REDACTION_PII, as in what a model reads


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", sorted(ENDINGS))
async def test_with_redaction_pii_an_email_in_the_stderr_lines_is_masked_too(monkeypatch, slots_db, ending):
    monkeypatch.setenv("REDACTION_PII", "true")
    tail, head = ENDINGS[ending]
    text = await failed_text(monkeypatch, [*(fake.Stderr(line) for line in LINES), *tail])
    assert text.startswith(head), text
    assert EMAIL not in text and "account <EMAIL_1> has no subscription" in text, text
    assert SETUP_TOKEN not in text and BEARER not in text, text


@pytest.mark.asyncio
async def test_a_credential_across_the_600_character_cut_leaves_no_part_of_it(monkeypatch, slots_db):
    """The token starts 15 characters before the cut: masked first, then cut, no letter of it is left; cut first, its first
    15 characters would be too short for the key rule and would stay."""
    filler = "w" * 582  # with " | " the token starts at 585 of the joined lines
    text = await failed_text(monkeypatch, [fake.Stderr(filler), fake.Stderr(SETUP_TOKEN)])
    assert text.startswith("Claude Code ended without a result | " + filler + " | <REDACTED:"), text
    assert len(text) == len("Claude Code ended without a result | ") + 600
    assert SETUP_TOKEN[:12] not in text, text


@pytest.mark.asyncio
@pytest.mark.parametrize("env", [{}, {"REDACTION_ENABLED": "false"}], ids=["defaults", "redaction off"])
async def test_the_chat_shows_logs_and_audits_a_runs_stderr_with_its_credentials_masked(monkeypatch, slots_db, caplog, env):
    caplog.set_level(logging.INFO, logger="kubeast.ai")
    turn = await fake.chat(monkeypatch, [fake.Stderr(line) for line in LINES], env=env)
    errors = [e for e in turn.events if isinstance(e, dict) and e.get("error")]
    assert len(errors) == 1 and "Claude Code ended without a result | Claude Code starting" in errors[0]["error"], errors
    logged = [r.getMessage() for r in caplog.records if r.name == "kubeast.ai" and "Claude Code turn failed" in r.getMessage()]
    assert len(logged) == 1 and "Claude Code ended without a result" in logged[0], logged
    row = fake.complete_row(turn)
    assert row["result"] == "failure" and "Claude Code ended without a result" in json.dumps(row), row
    for shown in (errors[0]["error"], json.dumps(errors[0]["error_args"]), logged[0], json.dumps(row)):
        assert "<REDACTED:" in shown, shown
    everything = json.dumps([turn.events, turn.saved, turn.rows], default=str) + "\n".join(r.getMessage() for r in caplog.records)
    assert SETUP_TOKEN not in everything and BEARER not in everything
