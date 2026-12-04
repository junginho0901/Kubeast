"""A Claude subscription's run that fails (_failure), ends without a result (_ended) or ends with an error result
(_result_error) gives Claude Code's own text in its error (app/services/claude_code.py): the last lines it wrote to stderr,
the exception, the result's text. The chat, the model connection Test and an alert investigation show, log and audit that
error. A credential in that text is masked before the 600-character cut with every credential rule, whatever
REDACTION_ENABLED and REDACTION_DISABLE say (claude_code._shown); an email address as the text a model reads has it
(REDACTION_PII, with REDACTION_ENABLED)."""
import json
import logging
import string
from types import SimpleNamespace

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
# Letters and digits in turn, no part of it repeated: a setup-token whose last 12 characters stand for it alone.
HELD_TOKEN = "sk-" + "ant-oat01-" + "".join(string.ascii_letters[i * 7 % 52] + string.digits[i % 10] for i in range(30))
PIECE = HELD_TOKEN[-12:]
# The token cut at a line end: the shape rules take its first part, and its last 12 characters start the next line.
CUT_LINES = [
    "Claude Code starting",
    "API Error: 401 the request sent " + HELD_TOKEN[:-12],
    PIECE + " was refused",
]
ENDINGS = {
    "no result": ([], "Claude Code ended without a result | Claude Code starting"),
    "raised": ([fake.Raise(RuntimeError("Command failed with exit code 1"))],
               "Claude Code failed: Command failed with exit code 1: Claude Code starting"),
}
# REDACTION_ENABLED on and off, and on with the credential rules of these lines left out for what a model reads
ENVS = {
    "redaction on": {"REDACTION_ENABLED": "true"},
    "redaction off": {"REDACTION_ENABLED": "false"},
    "rules left out": {"REDACTION_DISABLE": "authorization,provider_key,key_name"},
}


@pytest.fixture(autouse=True)
def redaction_defaults(monkeypatch):
    for name in ("REDACTION_ENABLED", "REDACTION_PII", "REDACTION_DISABLE", "REDACTION_NUMBERED"):
        monkeypatch.delenv(name, raising=False)


def set_env(monkeypatch, env: dict) -> None:
    for name, value in env.items():
        monkeypatch.setenv(name, value)


def holds_no_credential(text: str) -> bool:
    return SETUP_TOKEN not in text and BEARER not in text and SETUP_TOKEN[:16] not in text


async def failed_text(monkeypatch, script) -> str:
    fake.install(monkeypatch, script)
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete([{"role": "user", "content": "why?"}], model="m", token="t")
    return str(err.value)


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
@pytest.mark.parametrize("ending", sorted(ENDINGS))
async def test_a_credential_in_the_stderr_lines_of_a_failed_run_is_masked_in_its_error(monkeypatch, slots_db, ending, env):
    set_env(monkeypatch, ENVS[env])
    tail, head = ENDINGS[ending]
    text = await failed_text(monkeypatch, [*(fake.Stderr(line) for line in LINES), *tail])
    assert text.startswith(head), text
    assert holds_no_credential(text), text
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
    assert holds_no_credential(text), text


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", sorted(ENDINGS))
async def test_with_redaction_off_an_email_stays_as_in_what_a_model_reads_and_the_credentials_go(monkeypatch, slots_db, ending):
    set_env(monkeypatch, {"REDACTION_ENABLED": "false", "REDACTION_PII": "true"})
    tail, head = ENDINGS[ending]
    text = await failed_text(monkeypatch, [*(fake.Stderr(line) for line in LINES), *tail])
    assert text.startswith(head), text
    assert holds_no_credential(text) and text.count("<REDACTED:") >= 2, text
    assert "account " + EMAIL + " has no subscription" in text, text


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
async def test_a_credential_across_the_600_character_cut_leaves_no_part_of_it(monkeypatch, slots_db, env):
    """The token starts 15 characters before the cut: masked first, then cut, no letter of it is left; cut first, its first
    15 characters would be too short for the key rule and would stay."""
    set_env(monkeypatch, ENVS[env])
    filler = "w" * 582  # with " | " the token starts at 585 of the joined lines
    text = await failed_text(monkeypatch, [fake.Stderr(filler), fake.Stderr(SETUP_TOKEN)])
    assert text.startswith("Claude Code ended without a result | " + filler + " | <REDACTED:"), text
    assert len(text) == len("Claude Code ended without a result | ") + 600
    assert SETUP_TOKEN[:12] not in text, text


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
async def test_a_credential_in_an_error_results_text_is_masked_in_its_error(monkeypatch, slots_db, env):
    set_env(monkeypatch, ENVS[env])
    result = fake.Result("error_during_execution", is_error=True, result=" | ".join(LINES[1:3]), status=401)
    text = await failed_text(monkeypatch, [result])
    assert text.startswith("Claude Code (HTTP 401): API Error: 401 the token <REDACTED:"), text
    assert holds_no_credential(text) and text.count("<REDACTED:") >= 2 and "retrying with" in text, text


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
async def test_the_chat_shows_logs_and_audits_a_runs_stderr_with_its_credentials_masked(monkeypatch, slots_db, caplog, env):
    caplog.set_level(logging.INFO, logger="kubeast.ai")
    turn = await fake.chat(monkeypatch, [fake.Stderr(line) for line in LINES], env=ENVS[env])
    errors = [e for e in turn.events if isinstance(e, dict) and e.get("error")]
    assert len(errors) == 1 and "Claude Code ended without a result | Claude Code starting" in errors[0]["error"], errors
    logged = [r.getMessage() for r in caplog.records if r.name == "kubeast.ai" and "Claude Code turn failed" in r.getMessage()]
    assert len(logged) == 1 and "Claude Code ended without a result" in logged[0], logged
    row = fake.complete_row(turn)
    assert row["result"] == "failure" and "Claude Code ended without a result" in json.dumps(row), row
    for shown in (errors[0]["error"], json.dumps(errors[0]["error_args"]), logged[0], json.dumps(row)):
        assert "<REDACTED:" in shown, shown
    everything = json.dumps([turn.events, turn.saved, turn.rows], default=str) + "\n".join(r.getMessage() for r in caplog.records)
    assert holds_no_credential(everything)


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
@pytest.mark.parametrize("ending", sorted(ENDINGS))
async def test_the_model_test_shows_and_audits_a_runs_stderr_with_its_credentials_masked(monkeypatch, slots_db, ending, env):
    """Admin → AI Models "Test" of a subscription setting: its answer and its ai.model_config.test row hold the run's error."""
    from app import api_public
    from app.services import audit_writer

    set_env(monkeypatch, ENVS[env])
    monkeypatch.setenv(claude_code.TOKEN_ENV, SETUP_TOKEN)  # the token the run is given, which its refusal repeats
    rows = []

    async def write(**kw):
        rows.append(json.loads(json.dumps(kw, default=str)))
        return True

    async def ready():
        return None

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    tail, head = ENDINGS[ending]
    fake.install(monkeypatch, [*(fake.Stderr(line) for line in LINES), *tail])
    body = {"provider": "claude-code", "model": "claude-haiku-5-5", "api_key_env": claude_code.TOKEN_ENV}
    admin = SimpleNamespace(user_id="u1", email="admin@example.test")
    out = await api_public.test_model_connection(None, payload=admin, request=body)
    assert out["success"] is False and out["message"].startswith(head), out
    (row,) = rows
    assert row["action"] == "ai.model_config.test" and row["result"] == "failure", row
    assert row["error"] == out["message"][:300], row
    for shown in (out["message"], row["error"]):
        assert "<REDACTED:" in shown, shown
    assert holds_no_credential(json.dumps([out, rows]))


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
@pytest.mark.parametrize("ending", sorted(ENDINGS))
async def test_the_model_test_masks_12_characters_of_its_token_on_a_line_of_their_own_and_holds_it_no_longer(
        monkeypatch, slots_db, caplog, ending, env):
    """The run holds its token for masking (redact.hold_secret): the token's last 12 characters, which no shape rule takes,
    are masked in the Test's answer, its ai.model_config.test row and the log, and once the Test has answered no list
    holds the token."""
    from app import api_public
    from app.services import audit_writer, redact

    set_env(monkeypatch, ENVS[env])
    caplog.set_level(logging.INFO)
    monkeypatch.setenv(claude_code.TOKEN_ENV, HELD_TOKEN)
    rows = []

    async def write(**kw):
        rows.append(json.loads(json.dumps(kw, default=str)))
        return True

    async def ready():
        return None

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    tail, head = ENDINGS[ending]
    fake.install(monkeypatch, [*(fake.Stderr(line) for line in CUT_LINES), *tail])
    body = {"provider": "claude-code", "model": "claude-haiku-5-5", "api_key_env": claude_code.TOKEN_ENV}
    admin = SimpleNamespace(user_id="u1", email="admin@example.test")
    out = await api_public.test_model_connection(None, payload=admin, request=body)
    assert out["success"] is False and out["message"].startswith(head), out
    assert out["message"].endswith(" | API Error: 401 the request sent <REDACTED:api_key> | <REDACTED:api_key> was refused"), out
    (row,) = rows
    assert row["action"] == "ai.model_config.test" and row["error"] == out["message"][:300], row
    everything = json.dumps([out, rows]) + caplog.text
    assert PIECE not in everything and HELD_TOKEN[:16] not in everything
    assert redact._HELD_SECRETS == {} and HELD_TOKEN not in redact._REMEMBERED
    assert claude_code._shown(PIECE + " was refused") == PIECE + " was refused"  # held no longer, and no shape rule takes it


@pytest.mark.asyncio
@pytest.mark.parametrize("env", sorted(ENVS))
async def test_an_alert_investigation_stores_audits_and_logs_a_runs_stderr_with_its_credentials_masked(monkeypatch, slots_db,
                                                                                                         caplog, env):
    """The investigation's row and its ai.investigation.run row hold the run's error, and the worker logs it with its
    traceback."""
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeSubscriptionService, cfg, install_loop, row
    from tests.test_v079_switches_off import V079_SWITCHES

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    set_env(monkeypatch, ENVS[env])
    caplog.set_level(logging.INFO)
    fake.install(monkeypatch, [fake.Stderr(line) for line in LINES])
    service = FakeSubscriptionService(claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t"))
    audits, finished = [], []
    install_loop(monkeypatch, service, audits)

    async def same_tools(tools, service):
        return tools

    async def ready():
        return True, None

    async def finish(db, inv_id, **fields):
        finished.append(fields)

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    monkeypatch.setattr(runner, "audit_ready", ready)
    monkeypatch.setattr(runner.store, "finish", finish)
    assert await runner.run_one(cfg(max_steps=3), None, row()) == "failed"
    (stored,) = finished
    run = audits[-1]
    assert run["action"] == "ai.investigation.run" and run["result"] == "failure" and run["error"] == stored["error"], run
    assert "ClaudeCodeError: Claude Code ended without a result | Claude Code starting" in stored["error"], stored
    logged = caplog.text
    assert "investigation inv-1 failed" in logged, logged
    assert "ClaudeCodeError: Claude Code ended without a result | Claude Code starting" in logged, logged
    assert "<REDACTED:" in logged, logged
    assert holds_no_credential(json.dumps([finished, audits], default=str) + logged)
