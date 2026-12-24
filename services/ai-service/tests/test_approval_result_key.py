"""An approval's result is a tool's output or a sentence ai-service itself wrote: the run was interrupted, the call was
closed unrun because its audit row could not be stored, or the run came back after its approval was ended as
interrupted, that sentence above the tool's output. Every approval answer names the catalog key of those sentences as
result_key, beside the English result, so the card words them in the reader's language; a tool's output, and an
approval with no result yet, has the key "". The stored result stays the English sentence."""
import copy
import json
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import app.database
from app.database import (
    APPROVAL_RESULT_KEYS, APPROVED_RUN_LIMIT_SECONDS, AUDIT_UNAVAILABLE_RESULT, INTERRUPTED_RESULT, LATE_RESULT_KEYS,
    SUPERSEDED_RESULT, DatabaseService, approval_result_key, late_result_note, utcnow,
)
from app.services import audit_writer

ARGS = {"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "replicas": 2}


@pytest.fixture
def rows(monkeypatch):
    written = []

    async def ready():
        return None

    async def probe():
        return True, None

    async def write(**kw):
        written.append(kw)
        return True

    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(audit_writer, "audit_ready", probe)
    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setenv("AI_WRITE_APPROVAL", "true")
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")
    return written


@pytest.fixture
async def db(tmp_path, rows, monkeypatch):
    service = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/result_key.db")
    await service.init_db()
    await service.create_session("s1", user_id="u1", title="t")

    async def get():
        return service

    monkeypatch.setattr(app.database, "get_db_service", get)
    yield service
    await service.engine.dispose()


def _api(monkeypatch, ran):
    import app.api as api

    class Service:
        tool_server = SimpleNamespace(last_access=None, last_requests=None)

        async def _call_tool_server(self, tool, args, **_kw):
            ran.append(tool)
            return "deployment.apps/web scaled"

    async def built(_authorization, cluster_name=None):
        return Service()

    monkeypatch.setattr(api, "_caller", lambda _auth: SimpleNamespace(user_id="u1"))
    monkeypatch.setattr(api, "_extract_audit_meta", lambda _request, _auth: ({"user_id": "u1", "email": "u1@example.com"}, {}))
    monkeypatch.setattr(api, "_build_ai_service", built)
    monkeypatch.setattr("app.services.ai.permissions.app_permission_error", lambda *a, **k: None)
    return api


async def _card(db):
    return await db.create_tool_approval(session_id="s1", user_id="u1", user_email="u1@example.com", cluster="prod",
                                         tool="k8s_scale", args=copy.deepcopy(ARGS))


async def _listed(api, monkeypatch):
    async def own_session(_authorization, _session_id):
        return None

    monkeypatch.setattr(api, "_authorize_session_access", own_session)
    return await api.list_tool_approvals("s1", authorization="Bearer x")


def test_only_the_sentences_ai_service_writes_have_a_key():
    assert approval_result_key(INTERRUPTED_RESULT) == "interrupted"
    assert approval_result_key(AUDIT_UNAVAILABLE_RESULT) == "audit_unavailable"
    assert approval_result_key(SUPERSEDED_RESULT) == "superseded"
    assert sorted(APPROVAL_RESULT_KEYS.values()) == ["audit_unavailable", "interrupted", "superseded"]
    for output in (None, "", "deployment.apps/web scaled", "error: audit unavailable", "audit unavailable: the database",
                   INTERRUPTED_RESULT + ".", "interrupted: the server stopped twice", AUDIT_UNAVAILABLE_RESULT.upper()):
        assert approval_result_key(output) == "", output


def test_a_late_runs_sentence_is_read_from_the_first_paragraph_only():
    for status in ("executed", "failed"):
        note = late_result_note(status)
        assert note == f"{status} after this approval was ended as interrupted: the run took longer than 10 minutes."
        assert approval_result_key(f"{note}\n\ndeployment.apps/web patched") == f"late_{status}"
        assert approval_result_key(f"{note}\n\n") == approval_result_key(note) == f"late_{status}"
    assert sorted(LATE_RESULT_KEYS.values()) == ["late_executed", "late_failed"]
    for output in (late_result_note("executed") + " deployment.apps/web patched", late_result_note("rejected") + "\n\nx",
                   "deployment.apps/web patched\n\n" + late_result_note("executed"), INTERRUPTED_RESULT + "\n\nmore",
                   AUDIT_UNAVAILABLE_RESULT + "\n\nmore"):
        assert approval_result_key(output) == "", output


def test_the_screen_has_a_sentence_for_every_key_in_english_and_korean():
    locales = Path(__file__).resolve().parents[3] / "frontend" / "src" / "i18n" / "locales"
    keys = sorted([*APPROVAL_RESULT_KEYS.values(), *LATE_RESULT_KEYS.values()])
    minutes = str(APPROVED_RUN_LIMIT_SECONDS // 60)
    for lang in ("en", "ko"):
        said = json.loads((locales / f"{lang}.json").read_text(encoding="utf-8"))["aiChat"]["approval"]["result"]
        assert sorted(said) == keys, lang
        for key in LATE_RESULT_KEYS.values():
            assert minutes in said[key], (lang, key, "the catalog says the server's limit")


async def test_a_waiting_card_and_a_run_card_have_no_key(db, rows, monkeypatch):
    ran = []
    api = _api(monkeypatch, ran)
    row = await _card(db)
    waiting = await api.get_tool_approval(row.id, authorization="Bearer x")
    assert (waiting["status"], waiting["result"], waiting["result_key"]) == ("pending", None, "")
    [listed] = await _listed(api, monkeypatch)
    assert listed["id"] == row.id and listed["result_key"] == ""

    done = await api.approve_tool_approval(row.id, request=SimpleNamespace(), authorization="Bearer x")
    assert ran == ["k8s_scale"]
    assert done["status"] == "executed" and "deployment.apps/web scaled" in done["result"] and done["result_key"] == ""
    assert (await api.get_tool_approval(row.id, authorization="Bearer x"))["result_key"] == ""


async def test_an_interrupted_card_answers_its_key_beside_the_english_sentence(db, rows, monkeypatch):
    api = _api(monkeypatch, [])
    row = await _card(db)
    assert await db.transition_tool_approval(
        row.id, "pending", status="approved", decided_at=utcnow() - timedelta(seconds=APPROVED_RUN_LIMIT_SECONDS + 1))
    card = await api.get_tool_approval(row.id, authorization="Bearer x")
    assert (card["status"], card["result"], card["result_key"]) == ("failed", INTERRUPTED_RESULT, "interrupted")
    assert (await db.get_tool_approval(row.id)).result == INTERRUPTED_RESULT, "the row keeps the English sentence"


async def test_a_call_closed_unrun_for_its_audit_row_answers_audit_unavailable_by_key(db, rows, monkeypatch):
    ran = []
    api = _api(monkeypatch, ran)

    async def no_approve_row(**kw):
        rows.append(kw)
        return kw["action"] != "ai.tool.approve"

    monkeypatch.setattr(audit_writer, "write_audit", no_approve_row)
    row = await _card(db)
    with pytest.raises(HTTPException) as refused:
        await api.approve_tool_approval(row.id, request=SimpleNamespace(), authorization="Bearer x")
    assert (refused.value.status_code, refused.value.detail) == (503, "audit unavailable")
    assert ran == []
    card = await api.get_tool_approval(row.id, authorization="Bearer x")
    assert (card["status"], card["result"], card["result_key"]) == ("failed", AUDIT_UNAVAILABLE_RESULT, "audit_unavailable")
