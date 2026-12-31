"""ai-service does not run DDL against Postgres any more: it waits for the goose
schema version that auth-service's migrations write (services/pkg/dbmigrate)."""
import pytest

from app import database


class _Result:
    def __init__(self, value):
        self._value = value

    def scalar(self):
        return self._value


class _Conn:
    def __init__(self, answers):
        self._answers = answers

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, stmt):
        sql = str(stmt)
        if "information_schema.tables" in sql:
            return _Result(self._answers["exists"])
        if "goose_db_version" in sql:
            return _Result(self._answers["version"])
        raise AssertionError(f"unexpected SQL: {sql}")


class _Engine:
    def __init__(self, answers):
        self.answers = answers

    def connect(self):
        return _Conn(self.answers)


@pytest.mark.asyncio
async def test_read_schema_version_without_table_is_zero():
    assert await database.read_schema_version(_Engine({"exists": False, "version": None})) == 0


@pytest.mark.asyncio
async def test_read_schema_version_reads_latest_applied():
    assert await database.read_schema_version(_Engine({"exists": True, "version": 2})) == 2


@pytest.mark.asyncio
async def test_wait_for_schema_returns_when_ready():
    assert await database.wait_for_schema(_Engine({"exists": True, "version": 2}), required=2, timeout_seconds=1, poll_seconds=0.01) == 2


@pytest.mark.asyncio
async def test_wait_for_schema_times_out_with_versions_in_message():
    with pytest.raises(RuntimeError) as exc:
        await database.wait_for_schema(_Engine({"exists": True, "version": 1}), required=2, timeout_seconds=0.05, poll_seconds=0.01)
    assert "version 2 required" in str(exc.value) and "database is at 1" in str(exc.value)


def test_required_version_matches_go_migrations():
    # In step with services/pkg/dbmigrate.Required (it was left at 14 while Go moved to 16; 17, 18, 20 and 21 add
    # columns or tables ai-service reads or writes — model_configs.tier, messages.usage, alert_inbox,
    # alert_investigations.requested_by; 22 gives custom roles the key the tools ask for the lists; 23 gives session
    # recordings an owner and a heartbeat, which only k8s-service reads; 24 adds ended_sign_ins, whose answer
    # ai-service gets through auth-service's token-version route; 25 keeps role names unique ignoring case; 26 gives
    # clusters a config_version, which auth-service writes and k8s-service reads; 27 adds claude_code_slots, the
    # install-wide Claude Code limit ai-service keeps; 28 adds node_drains, which only k8s-service reads; 29 counts
    # how many times a stopping ai-service put a running investigation back in the queue; 30 adds node_shells, which
    # only k8s-service reads; 31 adds alert_investigations.result; 32 makes the self sign-ups a provider's sign-in
    # reached oidc accounts, which only auth-service reads; 33 indexes tool_approvals by (status, decided_at) and
    # session_id for ai-service's sweeps before each new card and a chat's cards and delete; 34 adds model_uses, the
    # config chosen for a use; 35 gives clusters log_search_service, which auth-service writes and k8s-service reads;
    # 36 adds shared_watch_switch, which only k8s-service reads and writes; 37 gives clusters prometheus_tenant, which
    # auth-service writes and k8s-service reads; 38 gives clusters their own trace store columns, which auth-service
    # writes and k8s-service reads; 39 adds ai_answer_feedback, 40 alert_incidents with two alert_inbox columns and
    # 41 model_fallbacks with model_configs.context_tokens, which ai-service writes; 42 adds the four oauth tables,
    # which only auth-service reads and writes; 43 adds the dashboards module's dash_dashboards and dash_versions,
    # which only dashboards-service reads and writes; 44 indexes messages by (session_id, created_at DESC, id DESC)
    # for get_messages' last 100 of a chat and session-service's pages; 46 adds the dashboards module's
    # dash_library_panels and dash_library_panel_uses, which only dashboards-service reads and writes; 47 adds
    # dash_annotations, the dashboards module's hand-written notes, which only dashboards-service reads and writes; 53 adds dash_playlists and dash_playlist_items, the dashboards
    # module's playlists; 54 adds dash_ai_feedback, the marks on the screen AI's answers, and 53 dash_dashboards.expires_at for temporary dashboards, all of which only dashboards-service reads and writes; 62 adds the alert engine's tables and alert_inbox.source; 63 adds dash_library_variables and dash_library_variable_uses, the dashboards module's library variables; 64 adds to dash_dashboards the columns of dashboards kept from files, which only dashboards-service reads and writes; 65 adds alert_investigations.service_context, which ai-service writes and reads; 69 adds password_confirm_failures, which only auth-service reads and writes; 70 adds auth_users.last_sso_login_at and last_sso_issuer, which only auth-service reads and writes; 71 adds auth_users.temp_password_set_at and temp_password_of, which only auth-service reads and writes; 72 adds dash_dashboards.edit_access, 74 the same for library panels and variables, 75 who last changed a note, 76 dash_dashboard_grants, 77 dash_folders and dash_folder_grants, 78 the library visibility "folder" and 79 the playlists' edit_access, all of which only dashboards-service reads and writes; 73 adds user_cluster_roles.addons, which only auth-service reads and writes).
    import pathlib
    import re
    go = (pathlib.Path(__file__).resolve().parents[2] / "pkg" / "dbmigrate" / "dbmigrate.go").read_text()
    assert database.REQUIRED_SCHEMA_VERSION == int(re.search(r"const Required int64 = (\d+)", go).group(1)) == 79
