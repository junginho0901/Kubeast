"""Audit rows added on 2026-10-21 (docs/audit-log-plan.md §5-2): AI model settings, the webhook's refused token,
refused report reads and the Optimization budget row."""
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services import audit_writer


class Admin:
    user_id = "u1"
    email = "admin@example.com"
    role = "admin"
    permissions = ("*",)

    def has_permission(self, perm):
        return True


class Reader(Admin):
    def has_permission(self, perm):
        return False


async def fake_end_tool_run(db, approval_id, from_status, record, also=(), **fields):
    """DatabaseService.end_tool_run on a stand-in database: its transition, then the outcome row and the rows with it
    (one transaction there)."""
    moved = await db.transition_tool_approval(approval_id, from_status, **fields)
    if moved is not None:
        for row in (record, *also):
            await audit_writer.write_audit(**row)
    return moved


@pytest.fixture
def rows(monkeypatch):
    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    return out


def _db(monkeypatch, **methods):
    import app.database

    async def get():
        return SimpleNamespace(**methods)

    monkeypatch.setattr(app.database, "get_db_service", get)


def _cfg(**kw):
    base = dict(id=7, name="haiku", provider="anthropic", model="claude-haiku-5-5", base_url=None, api_key_env="ANTHROPIC_API_KEY",
                api_key_secret_name=None, api_key_secret_key=None, extra_headers={"X-Team": "secret-value"}, tls_verify=True,
                ca_cert="-----BEGIN CERTIFICATE-----", options=None, enabled=True, is_default=False, tier="default")
    base.update(kw)
    return SimpleNamespace(**base)


@pytest.mark.asyncio
async def test_a_model_config_change_is_recorded_without_its_key_header_values_or_ca(monkeypatch, rows):
    from app import api

    monkeypatch.setattr(api, "_check_model_config_policy", lambda data, current=None: None)
    monkeypatch.setattr("app.models.model_config.ModelConfigResponse.model_validate", lambda c: c)
    created = _cfg()

    async def create(data):
        return created

    _db(monkeypatch, create_model_config=create)
    await api.create_model_config(None, payload=Admin(), request={"name": "haiku", "provider": "anthropic", "model": "claude-haiku-5-5", "api_key_env": "ANTHROPIC_API_KEY"})
    row = rows[-1]
    assert row["action"] == "ai.model_config.create" and row["result"] == "success" and row["target_id"] == "haiku"
    after = row["after"]["after"]
    assert after["api_key_env"] == "ANTHROPIC_API_KEY" and after["extra_headers"] == ["X-Team"]
    assert "ca_cert" not in after and "secret-value" not in str(row)

    changed = _cfg(model="claude-sonnet-5-5")

    async def get(i):
        return _cfg()

    async def update(i, data, _settle=None):
        return changed

    async def delete(i):
        return True

    _db(monkeypatch, get_model_config=get, update_model_config=update, delete_model_config=delete)
    await api.update_model_config(7, None, payload=Admin(), request={"model": "claude-sonnet-5-5"})
    assert rows[-1]["action"] == "ai.model_config.update"
    assert rows[-1]["after"]["before"]["model"] == "claude-haiku-5-5" and rows[-1]["after"]["after"]["model"] == "claude-sonnet-5-5"
    await api.delete_model_config(7, None, payload=Admin())
    assert rows[-1]["action"] == "ai.model_config.delete" and rows[-1]["after"]["before"]["provider"] == "anthropic"


@pytest.mark.asyncio
async def test_a_refused_model_config_change_is_a_failure_row_and_nothing_runs_unrecorded(monkeypatch, rows):
    from app import api

    with pytest.raises(HTTPException) as exc:
        await api.create_model_config(None, payload=Admin(), request={"name": "x", "model": "m", "api_key": "sk-1"})
    assert exc.value.status_code == 400
    assert rows[-1]["action"] == "ai.model_config.create" and rows[-1]["result"] == "failure"
    assert "sk-1" not in str(rows[-1])

    async def down():
        raise audit_writer.AuditUnavailable("db")

    called = []

    async def delete(i):
        called.append(i)
        return True

    monkeypatch.setattr(audit_writer, "require_audit_ready", down)
    _db(monkeypatch, delete_model_config=delete)
    with pytest.raises(HTTPException) as exc:
        await api.delete_model_config(7, None, payload=Admin())
    assert exc.value.status_code == 503 and called == []


@pytest.mark.asyncio
async def test_the_connection_test_and_the_model_list_are_recorded(monkeypatch, rows):
    from app import api_public

    async def ok(body):
        return {"success": True, "message": "ok"}

    async def listed(body):
        return {"models": [], "error": "the provider answered 401"}

    monkeypatch.setattr(api_public, "_test_model_connection", ok)
    monkeypatch.setattr(api_public, "_list_provider_models", listed)
    body = {"provider": "openai", "model": "gpt-x", "api_key_env": "OPENAI_API_KEY", "base_url": "https://llm.example/v1", "api_key": "sk-literal"}
    await api_public.test_model_connection(None, payload=Admin(), request=body)
    assert rows[-1]["action"] == "ai.model_config.test" and rows[-1]["result"] == "success" and rows[-1]["after"]["ok"] is True
    assert rows[-1]["after"]["after"]["base_url"] == "https://llm.example/v1" and "sk-literal" not in str(rows[-1])
    async def refused(body):
        return {"success": False, "message": "the provider answered 401"}

    monkeypatch.setattr(api_public, "_test_model_connection", refused)
    await api_public.test_model_connection(None, payload=Admin(), request=body)
    assert rows[-1]["result"] == "failure" and rows[-1]["after"]["ok"] is False and rows[-1]["error"] == "the provider answered 401"
    await api_public.list_provider_models(None, payload=Admin(), request=body)
    assert rows[-1]["action"] == "ai.model_config.models" and rows[-1]["result"] == "failure"
    assert rows[-1]["error"] == "the provider answered 401"


@pytest.mark.asyncio
async def test_a_wrong_webhook_token_is_a_refused_row(monkeypatch):
    from app.services.investigation import webhook

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    monkeypatch.setattr(webhook, "write_audit", write)
    monkeypatch.setattr(webhook.inv_settings, "load", lambda: SimpleNamespace(enabled=True, webhook_token="right"))
    request = SimpleNamespace(headers={"x-real-ip": "10.0.0.9", "user-agent": "Alertmanager/0.34"}, client=None,
                              url=SimpleNamespace(path="/api/v1/alerts/webhook"))
    with pytest.raises(HTTPException) as exc:
        await webhook.alert_webhook(request, cluster="self", authorization="Bearer wrong")
    assert exc.value.status_code == 401
    assert out[-1]["action"] == "alert.webhook.refuse" and out[-1]["result"] == "failure"
    assert out[-1]["cluster"] == "self" and out[-1]["after"] == {"reason": "token mismatch"} and out[-1]["request_ip"] == "10.0.0.9"
    with pytest.raises(HTTPException):
        await webhook.alert_webhook(request, cluster="self", authorization=None)
    assert out[-1]["after"] == {"reason": "missing token"}


@pytest.mark.asyncio
async def test_a_refused_report_read_is_recorded(monkeypatch):
    import app.api_investigations as api_inv

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    monkeypatch.setattr(api_inv, "write_audit", write)
    request = SimpleNamespace(headers={}, client=None, url=SimpleNamespace(path="/api/v1/ai/investigations/inv-1"))
    with pytest.raises(HTTPException) as exc:
        await api_inv.get_investigation("inv-1", request, payload=Reader())
    assert exc.value.status_code == 403
    assert out[-1]["action"] == "ai.investigation.view" and out[-1]["result"] == "failure" and out[-1]["target_id"] == "inv-1"


@pytest.mark.asyncio
async def test_an_approved_write_runs_as_ai_tool_execute(monkeypatch):
    import app.api as api

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    approval = SimpleNamespace(id="ap1", user_id="u1", cluster="self", tool="k8s_scale",
                               args={"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "replicas": 2},
                               session_id="s1", result="", status="pending", created_at=None, expires_at=None, decided_at=None)

    class DB:
        end_tool_run = fake_end_tool_run

        async def transition_tool_approval(self, *a, **k):
            for key, value in k.items():
                setattr(approval, key, value)
            return approval

        async def add_message(self, *a, **k):
            messages.append((a, k))

    async def load(approval_id, payload):
        return DB(), approval

    messages = []
    who = {"cluster": "self", "kind": "person", "user": "dev@example.com", "groups": ["kubeast:authenticated", "kubeast:operator"],
           "role": "Write", "impersonation": True}

    sent = {"requests": [{"source": "api", "verb": "patch", "group": "apps", "resource": "deployments", "subresource": "scale",
                          "namespace": "shop", "name": "web", "status": 200, "audit_id": "kubeast-9", "echoed": True}], "total": 1}

    class Service:
        tool_server = SimpleNamespace(last_access=None, last_requests=None)

        async def _call_tool_server(self, tool, args, **kw):
            self.tool_server.last_access, self.tool_server.last_requests = who, sent
            return "deployment.apps/web scaled"

    async def build(authorization, cluster_name=None):
        return Service()

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1", has_permission_for_cluster=lambda perm, cluster: True))
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, auth: ({"user_id": "u1", "email": "dev@example.com"}, {}))
    monkeypatch.setattr(api, "_build_ai_service", build)
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")
    await api.approve_tool_approval("ap1", request=SimpleNamespace(), authorization="Bearer x")
    actions = [r["action"] for r in out]
    assert actions == ["ai.tool.approve", "ai.tool.execute"], actions  # the run is not a read tool's ai.tool.call
    run = out[-1]
    assert run["result"] == "success" and run["target_id"] == "web" and run["namespace"] == "shop" and run["after"]["tool"] == "k8s_scale"
    # the identity the write went out as, in the row and in the chat message
    assert run["after"]["access"] == {**who, "mode": "write"}
    (_, _, content), kw = messages[0]
    assert "<p><strong>🔐 Ran as:</strong> <code>dev@example.com</code>" in content and content.index("🔐") < content.index("```")
    assert kw["tool_calls"][0]["access"] == {**who, "mode": "write"}
    assert run["after"]["requests"] == sent and kw["tool_calls"][0]["requests"] == sent
    assert "patch apps/deployments/scale web in shop → 200 · Audit-ID <code>kubeast-9</code> ✓" in content


@pytest.mark.asyncio
async def test_an_approved_write_refused_before_tool_server_is_failed(monkeypatch):
    # A namespace-scoped grant: _call_tool_server answers a forbidden result instead of calling tool-server.
    import app.api as api

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    approval = SimpleNamespace(id="ap2", user_id="u1", cluster="self", tool="k8s_scale",
                               args={"resource_type": "deployment", "resource_name": "web", "namespace": "db", "replicas": 2},
                               session_id="s1", result="", status="pending", created_at=None, expires_at=None, decided_at=None)
    messages = []

    class DB:
        end_tool_run = fake_end_tool_run

        async def transition_tool_approval(self, *a, **k):
            for key, value in k.items():
                setattr(approval, key, value)
            return approval

        async def add_message(self, *a, **k):
            messages.append((a, k))

    async def load(approval_id, payload):
        return DB(), approval

    class Service:
        tool_server = SimpleNamespace(last_access=None, last_requests=None)

        async def _call_tool_server(self, tool, args, **kw):
            return json.dumps({"status": "forbidden", "message": "forbidden: namespace 'db' is outside your grant on self (web)"})

    async def build(authorization, cluster_name=None):
        return Service()

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1", has_permission_for_cluster=lambda perm, cluster: True))
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, auth: ({"user_id": "u1", "email": "dev@example.com"}, {}))
    monkeypatch.setattr(api, "_build_ai_service", build)
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")
    await api.approve_tool_approval("ap2", request=SimpleNamespace(), authorization="Bearer x")
    run = out[-1]
    assert run["action"] == "ai.tool.execute" and run["result"] == "failure" and run["error"] == "forbidden"
    assert approval.status == "failed"
    assert run["after"]["access"] is None and run["after"]["requests"] is None  # nothing reached the cluster
    (_, _, content), kw = messages[0]
    assert content.startswith("⚠️ `k8s_scale` on `self` was approved and failed.")
    assert kw["tool_calls"][0]["approval_status"] == "failed"


@pytest.mark.asyncio
async def test_an_approved_write_that_fails_keeps_its_output_masked_and_short(monkeypatch):
    import app.api as api

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    approval = SimpleNamespace(id="ap3", user_id="u1", cluster="self", tool="k8s_execute_command",
                               args={"pod_name": "web", "namespace": "shop", "command": ["cat", "conf"]},
                               session_id="s1", result="", status="pending", created_at=None, expires_at=None, decided_at=None)
    messages = []

    class DB:
        end_tool_run = fake_end_tool_run

        async def transition_tool_approval(self, *a, **k):
            for key, value in k.items():
                setattr(approval, key, value)
            return approval

        async def add_message(self, *a, **k):
            messages.append((a, k))

    async def load(approval_id, payload):
        return DB(), approval

    class Service:
        tool_server = SimpleNamespace(last_access=None, last_requests=None)

        async def _call_tool_server(self, tool, args, **kw):
            raise Exception("kubectl failed: boom\npassword: fake-failed-password\n" + "x" * 5000)

    async def build(authorization, cluster_name=None):
        return Service()

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1", has_permission_for_cluster=lambda perm, cluster: True))
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, auth: ({"user_id": "u1", "email": "dev@example.com"}, {}))
    monkeypatch.setattr(api, "_build_ai_service", build)
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")
    await api.approve_tool_approval("ap3", request=SimpleNamespace(), authorization="Bearer x")
    run = next(r for r in out if r["action"] == "ai.tool.execute")
    assert run["result"] == "failure"
    assert out[-1]["action"] == "k8s.pod.exec" and out[-1]["result"] == "failure" and "fake-failed-password" not in out[-1]["error"]
    assert "fake-failed-password" not in run["error"] and "boom" in run["error"] and len(run["error"]) <= 500, run["error"]
    assert "fake-failed-password" not in approval.result
    assert "fake-failed-password" not in repr(messages)


class ConversationGone(Exception):
    """What saving a message raises once its conversation was deleted (messages reference sessions)."""


@pytest.mark.parametrize("tool,args,actions", [
    ("k8s_scale", {"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "replicas": 2},
     ["ai.tool.approve", "ai.tool.execute"]),
    ("k8s_execute_command", {"pod_name": "web-0", "namespace": "shop", "command": ["date"]},
     ["ai.tool.approve", "ai.tool.execute", "k8s.pod.exec"]),
], ids=["scale", "exec"])
async def test_a_run_keeps_its_rows_when_its_conversation_was_deleted_during_it(monkeypatch, tool, args, actions):
    import app.api as api

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    approval = SimpleNamespace(id="ap4", user_id="u1", cluster="self", tool=tool, args=args, session_id="s-gone", result="",
                               status="pending", created_at=None, expires_at=None, decided_at=None)

    class DB:
        end_tool_run = fake_end_tool_run

        async def transition_tool_approval(self, approval_id, from_status, **k):
            if from_status == "approved":
                return None  # the conversation and its approvals were deleted while the call ran
            for key, value in k.items():
                setattr(approval, key, value)
            return approval

        async def get_tool_approval(self, approval_id):
            return None  # deleted with its conversation

        async def add_message(self, session_id, *a, **k):
            raise ConversationGone(session_id)

    async def load(approval_id, payload):
        return DB(), approval

    class Service:
        tool_server = SimpleNamespace(last_access=None, last_requests=None)

        async def _call_tool_server(self, tool, args, **kw):
            return "done"

    async def build(authorization, cluster_name=None):
        return Service()

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1", has_permission_for_cluster=lambda perm, cluster: True))
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, auth: ({"user_id": "u1", "email": "dev@example.com"}, {}))
    monkeypatch.setattr(api, "_build_ai_service", build)
    monkeypatch.setattr("app.services.approval_token.sign", lambda *a, **k: "tok")
    with pytest.raises(ConversationGone):
        await api.approve_tool_approval("ap4", request=SimpleNamespace(), authorization="Bearer x")
    assert [r["action"] for r in out] == actions
    assert all(r["result"] == "success" for r in out[1:]), out
    assert out[1]["after"]["approval_id"] == "ap4" and out[1]["after"]["session_id"] == "s-gone"


async def test_a_rejection_keeps_its_row_when_its_conversation_was_deleted_meanwhile(monkeypatch):
    import app.api as api

    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    approval = SimpleNamespace(id="ap5", user_id="u1", cluster="self", tool="k8s_scale", args={"resource_name": "web"},
                               session_id="s-gone", result="", status="pending", created_at=None, expires_at=None, decided_at=None)

    class DB:
        async def transition_tool_approval(self, approval_id, from_status, **k):
            for key, value in k.items():
                setattr(approval, key, value)
            return approval

        async def add_message(self, session_id, *a, **k):
            raise ConversationGone(session_id)

    async def load(approval_id, payload):
        return DB(), approval

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(api, "_load_own_pending_approval", load)
    monkeypatch.setattr(api, "_caller", lambda auth: SimpleNamespace(user_id="u1"))
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, auth: ({"user_id": "u1", "email": "dev@example.com"}, {}))
    with pytest.raises(ConversationGone):
        await api.reject_tool_approval("ap5", request=SimpleNamespace(), authorization="Bearer x")
    assert [r["action"] for r in out] == ["ai.tool.reject"]
    assert out[0]["after"] == {"approval_id": "ap5", "session_id": "s-gone", "cluster": "self"}
