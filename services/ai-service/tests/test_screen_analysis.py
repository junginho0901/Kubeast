"""The dashboards range comparison (S12, 12-1): by code, as the person, at most six reads of 256 KiB, no model, one audit row."""
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import api_screen_analysis as api
from app.security import TokenPayload, bearer_or_cookie, require_auth
from app.services.ai import module_ai_tools
from app.services.ai import screen_analysis as an
from app.services.ai import screen_assist as sa


def _series(name, values):
    return {"metric": {"pod": name}, "points": [{"t": i, "v": v} for i, v in enumerate(values)]}


def test_the_series_that_moved_the_level_is_named_with_its_share_and_the_change_index():
    now = [_series("a", [1] * 8), _series("b", [1] * 4 + [9] * 4), _series("c", [2] * 8)]
    before = [_series("a", [1] * 8), _series("b", [1] * 8), _series("c", [2] * 8)]
    out = an.compare(now, before)
    assert [t["series"] for t in out["top"]] == ["pod=b"] and out["top"][0]["share"] == 1.0
    assert out["delta"] == 4 and out["ratio"] == 2 and out["change_index"] == 4


def test_two_series_whose_shown_names_are_alike_are_both_counted():
    def one(code, level):
        return {"metric": {"a": "x" * 250, "code": code}, "points": [{"t": i, "v": level} for i in range(8)]}

    out = an.compare([one("200", 3), one("500", 4)], [one("200", 1), one("500", 1)])
    assert out["series_total"] == 2 and out["before"] == 2 and out["after"] == 7 and out["delta"] == 5
    assert len({r["series"] for r in out["top"]}) == 2  # the card keys its rows by these


@pytest.mark.asyncio
async def test_the_series_the_pool_left_out_are_said_for_a_compared_and_a_skipped_query():
    async def fetch(query, start, end, step, cluster):
        n = an.MAX_LABEL_VALUES + 1 if query == "wide" else 1
        return 200, json.dumps({"available": True, "results": [_series(f"p{i}", [1, 2, 3]) for i in range(n)], "more": 7}).encode()

    out = await an.read_comparison([{"ref_id": "A", "expr": "m"}, {"ref_id": "B", "expr": "wide"}], (1000, 1100, 10), "c1", fetch)
    assert [(q.get("skipped"), q["series_more"]) for q in out["queries"]] == [(None, 7), ("high_cardinality", 7)]


def test_a_steady_or_short_series_has_no_change_point_and_a_wide_label_is_skipped():
    assert an.change_point([1, 2, 3]) is None
    assert an.change_point([3.0] * 12) is None
    many = [_series(f"p{i}", [1, 2, 3]) for i in range(an.MAX_LABEL_VALUES + 1)]
    assert an.compare(many, [])["skipped"] == "high_cardinality"


def test_the_range_before_is_four_times_as_long_with_four_times_the_step():
    assert an.previous_window((1000, 1100, 10)) == (600, 1000, 40)
    assert an.previous_window((50, 150, 10))[0] == 1


@pytest.mark.asyncio
async def test_a_comparison_reads_two_ranges_of_at_most_three_queries_and_names_what_it_did_not_read():
    queries = [{"ref_id": r, "store": "prometheus", "expr": f"m{r}"} for r in "ABCD"]
    queries.append({"ref_id": "L", "store": "loki", "expr": "{a=\"b\"}"})
    seen = []

    async def fetch(query, start, end, step, cluster):
        seen.append((query, start, end, step))
        if query == "mB" and start == 1000:
            return 403, b""
        return 200, json.dumps({"available": True, "results": [_series("x", [1, 2, 3])]}).encode()

    out = await an.read_comparison(queries, (1000, 1100, 10), "c1", fetch)
    assert out["reads"] == 6 and len(seen) == 6 and {s[0] for s in seen} == {"mA", "mB", "mC"}
    assert out["not_read_over_the_limit"] == ["D"]
    assert [q["ref_id"] for q in out["queries"]] == ["A", "C"] and "B" in out["notes"][0]


@pytest.mark.asyncio
async def test_an_answer_past_the_limit_is_not_compared():
    async def fetch(query, *_):
        return 200, b" " * (sa.MAX_ANSWER_BYTES + 1)

    out = await an.read_comparison([{"ref_id": "A", "expr": "m"}], (1000, 1100, 10), "c1", fetch)
    assert out["queries"] == [] and "256 KiB" in out["notes"][0]


# ---- the route ---------------------------------------------------------------------------------------------------

def _client(monkeypatch, permissions, on=True, audit_ready=True):
    module_ai_tools.clear()
    if on:
        monkeypatch.setenv("MODULES_ON", "dashboards")
    else:
        monkeypatch.delenv("MODULES_ON", raising=False)
    audits, gateway = [], []

    async def fetch_for(authorization):
        async def fetch(query, start, end, step, cluster):
            gateway.append((query, start, end, step, cluster))
            return 200, json.dumps({"available": True, "results": [_series("x", [1, 2, 3, 4, 5, 6, 7, 8])]}).encode()
        return fetch

    async def audit(**kw):
        audits.append(kw)
        return True

    async def ready():
        if not audit_ready:
            raise api.AuditUnavailable("down")

    monkeypatch.setattr(api, "fetch_range", fetch_for)
    monkeypatch.setattr(api, "write_audit", audit)
    monkeypatch.setattr(api, "require_audit_ready", ready)
    app = FastAPI()
    app.include_router(api.router, prefix="/api/v1/ai")
    app.dependency_overrides[require_auth] = lambda: TokenPayload(user_id="u1", role="member", email="me@x", matrix={"c1": tuple(permissions)})
    app.dependency_overrides[bearer_or_cookie] = lambda: "Bearer t"
    return TestClient(app), audits, gateway


BODY = {"queries": [{"ref_id": "A", "store": "prometheus", "expr": "up"}], "window": {"start": 1000, "end": 1100, "step": 10}, "dashboard_id": "d1"}
GRANTS = [an.PERMISSION, an.READ_PERMISSION]


def _post(client, body=None, cluster="c1"):
    return client.post("/api/v1/ai/screen-analysis", json=body or BODY, headers={"X-Cluster-Name": cluster} if cluster else {})


def test_a_press_reads_as_the_person_and_leaves_one_tool_call_row(monkeypatch):
    client, audits, gateway = _client(monkeypatch, GRANTS)
    r = _post(client)
    assert r.status_code == 200 and r.json()["reads"] == 2
    assert [g[4] for g in gateway] == ["c1", "c1"]
    assert [a["action"] for a in audits] == ["ai.tool.call"] and audits[0]["after"]["tool"] == "dashboards_analysis"


def test_the_module_off_the_cluster_missing_and_a_cluster_in_the_body_are_refused(monkeypatch):
    client, audits, gateway = _client(monkeypatch, GRANTS, on=False)
    assert _post(client).status_code == 404 and gateway == []
    client, audits, gateway = _client(monkeypatch, GRANTS)
    assert _post(client, cluster="").status_code == 400
    assert _post(client, {**BODY, "cluster": "prod"}).status_code == 422
    assert gateway == []


@pytest.mark.parametrize("held", [[an.PERMISSION], [an.READ_PERMISSION], []])
def test_either_missing_permission_reads_nothing_and_leaves_a_failure_row(monkeypatch, held):
    client, audits, gateway = _client(monkeypatch, held)
    assert _post(client).status_code == 403 and gateway == []
    assert audits[0]["result"] == "failure" and audits[0]["error"] == "permission"


def test_a_range_past_the_limit_and_an_audit_that_cannot_take_a_row_read_nothing(monkeypatch):
    client, audits, gateway = _client(monkeypatch, GRANTS)
    assert _post(client, {**BODY, "window": {"start": 1, "end": 1 + 40 * 86400, "step": 3600}}).status_code == 422
    client, audits, gateway = _client(monkeypatch, GRANTS, audit_ready=False)
    assert _post(client).status_code == 503 and gateway == []


def test_a_query_with_a_name_past_the_limit_is_left_out_and_the_others_are_compared(monkeypatch):
    client, _, gateway = _client(monkeypatch, GRANTS)
    one = BODY["queries"][0]
    r = _post(client, {**BODY, "queries": [{**one, "ref_id": "n" * 65}, {**one, "ref_id": "n" * 64}]})
    assert r.status_code == 200, r.text
    assert [q["ref_id"] for q in r.json()["queries"]] == ["n" * 64] and len(gateway) == 2
