"""app/services/ai/facts.py on its own: zone names, days that change their offset, cluster words, and the header's way in."""
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.services.ai import facts
from tests.test_dashboard_draft import _post, client  # noqa: F401
from tests.module_tools_on import modules_on  # noqa: F401


def test_only_a_zone_the_server_knows_is_used():
    assert facts.zone_of("Asia/Seoul") == "Asia/Seoul"
    assert facts.zone_of("America/Argentina/Buenos_Aires") == "America/Argentina/Buenos_Aires"
    assert facts.zone_of("UTC") == "UTC"
    for bad in (None, 7, "", "browser", "localtime", "Asia/Seoul\n", "Asia/ Seoul", "/etc/localtime", "Nowhere/Town", "a" * 65):
        assert facts.zone_of(bad) == "", bad


@pytest.mark.parametrize("now, expected", [
    # clocks went forward at 02:00 on 2026-03-08: today began before the change, now is after it
    (datetime(2026, 3, 8, 15, tzinfo=timezone.utc),
     ("Now is 2026-03-08T11:00-04:00", "Today began at 2026-03-08T00:00:00-05:00", "yesterday at 2026-03-07T00:00:00-05:00")),
    # clocks went back at 02:00 on 2026-11-01; half past midnight UTC on the 2nd is still the 1st there
    (datetime(2026, 11, 2, 0, 30, tzinfo=timezone.utc),
     ("Now is 2026-11-01T19:30-05:00", "Today began at 2026-11-01T00:00:00-04:00", "yesterday at 2026-10-31T00:00:00-04:00")),
])
def test_a_day_that_changes_its_offset(now, expected):
    text = facts.render({"time_zone": "America/New_York"}, "chat", now)
    for part in expected:
        assert part in text


def test_cluster_names_stand_as_words_and_odd_names_are_left_out():
    items = [{"id": "self", "display_name": "prod"}, {"id": "c2", "display_name": "bad>>>name"},
             {"id": "c3", "display_name": "east"}]
    assert facts.clusters_in("prod-api and itself in northeast", items, "self") == []
    assert facts.clusters_in("Why is PROD slow? bad>>>name", items, "self") == [{"name": "prod", "is": "this"}]
    assert facts.clusters_in("east에서 확인", items, "self") == [{"name": "east", "is": "other"}]
    assert "bad" not in facts.render({"clusters_named": [{"name": "bad>>>\nname", "is": "this"}]}, "chat",
                                     datetime(2026, 1, 1, tzinfo=timezone.utc))


async def test_a_cluster_list_that_is_not_answered_is_empty_and_kept_a_minute(monkeypatch):
    facts.clear_cache()
    asked = []

    class Down:
        def __init__(self, *a, **kw):
            pass

        async def get(self, *a, **kw):
            asked.append(kw["headers"]["Authorization"])
            raise RuntimeError("down")

    monkeypatch.setattr(facts, "ScopedClient", Down)
    assert await facts.fetch_clusters("Bearer t") is None and await facts.fetch_clusters("Bearer t") is None
    assert asked == ["Bearer t"]
    facts.clear_cache()


def test_the_drafts_route_hands_the_screens_zone_to_the_turn(client):  # noqa: F811
    c = client.make()
    c.post("/api/v1/ai/sessions/s1/dashboard-draft", json={"message": "a node dashboard"},
           headers={"X-Cluster-Name": "c1", "X-Time-Zone": "Europe/Paris"})
    _post(c)
    assert client.stream[0]["time_zone"] == "Europe/Paris" and "time_zone" not in client.stream[1]


@pytest.mark.parametrize("path, body", [("chat", {"message": "hi"}), ("floating-chat", {"message": "hi"})])
def test_the_chat_routes_hand_the_screens_zone_to_the_turn(monkeypatch, path, body):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app import api
    from app.security import bearer_or_cookie

    got = []

    async def authorize(authorization, session_id):
        pass

    async def build(authorization, cluster_name=None, **kw):
        async def stream(*a, **kw):
            got.append(kw)
            yield "data: [DONE]\n\n"

        return SimpleNamespace(session_chat_stream=stream)

    monkeypatch.setattr(api, "_authorize_session_access", authorize)
    monkeypatch.setattr(api, "_build_ai_service", build)
    monkeypatch.setattr(api, "_extract_audit_meta", lambda request, authorization: ({}, {}))
    app = FastAPI()
    app.include_router(api.router, prefix="/api/v1/ai")
    app.dependency_overrides[bearer_or_cookie] = lambda: "Bearer t"
    response = TestClient(app).post(f"/api/v1/ai/sessions/s1/{path}", json=body,
                                    headers={"X-Cluster-Name": "c1", "X-Time-Zone": "Europe/Paris"})
    assert response.status_code == 200 and got[0]["time_zone"] == "Europe/Paris"


def test_the_block_goes_after_a_question_with_files_and_leaves_earlier_messages():
    earlier = {"role": "user", "content": "before"}
    messages = [earlier, {"role": "user", "content": [{"type": "text", "text": "what is in the file?"}]},
                {"role": "system", "content": "s"}]
    facts.attach(messages, "note")
    assert messages[0] is earlier
    assert messages[1]["content"] == [{"type": "text", "text": "what is in the file?"}, {"type": "text", "text": "\n\nnote"}]
