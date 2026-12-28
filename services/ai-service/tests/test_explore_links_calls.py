"""'Open in Explore' beside a read call: the stream's result event and the saved call carry `explore_links` while the
dashboards module is on and the person may open Explore; with the module off, or without the permission, neither does,
and the text the model reads is the same either way (app/services/ai/console_links.py, tests/test_console_links.py)."""

import json
from types import SimpleNamespace

import pytest

from app.api_investigations import detail_of
from app.security import TokenPayload
from app.services.ai import console_links
from app.services.ai import features as features_mod
from app.services.ai import streaming
from app.services.investigation import runner
from tests.test_alert_investigation import FakeService, cfg, completion, row, tool_call

CLUSTER = "kind-a"
RESULT = json.dumps({"promql": "up", "results": [], "series": 0})
BASE = {
    "prometheus": {"enabled": True},
    "logSearch": {"enabled": True, "clusters": [CLUSTER]},
    "traceStore": {"enabled": True, "clusters": [CLUSTER]},
}


def Token(*held):
    # the call itself must be allowed (the chat's tool permissions), so the link follows a call that ran
    return TokenPayload(user_id="u", role="member", matrix={CLUSTER: ("ai.tool.*", "resource.objects.read", "resource.prometheus.read", *held)})


class Service:
    def __init__(self, token):
        self.cluster_name = CLUSTER
        self.token = token
        self.k8s_service = SimpleNamespace()
        self.tool_server = None

    async def _execute_function_with_context(self, name, args, ctx):
        return RESULT


@pytest.fixture
def features(monkeypatch):
    held = {"features": {**BASE, "modules": {"enabled": ["console", "dashboards"]}}}

    async def fetch(k8s, cluster):
        return held["features"]

    monkeypatch.setattr(features_mod, "fetch_features", fetch)
    return held


async def call(service, name="prometheus_query", args=None):
    return await streaming._call_tool(
        service, None, None, "s1", [], None, name, args or {"promql": "up", "since": "2h"},
        iteration=1, audit_actor=None, audit_http=None, call_id=1,
    )


@pytest.mark.asyncio
async def test_the_event_and_the_saved_call_carry_the_link(features):
    events, entry, llm_text = await call(Service(Token("resource.dashboard.read")))
    payload = json.loads(events[0].removeprefix("data: "))
    assert payload["explore_links"] == entry["explore_links"]
    link = entry["explore_links"][0]
    assert link["store"] == "prometheus" and link["query"] == "up"
    assert link["path"].startswith("/explore?store=prometheus&expr=up&kind=timeseries&from=") and link["path"].endswith("&cluster=kind-a")
    assert "explore" not in llm_text and "/explore" not in events[0].split('"result"')[0]  # the model reads no address


@pytest.mark.asyncio
async def test_with_the_module_off_neither_the_event_nor_the_call_has_a_link(features):
    on = await call(Service(Token("resource.dashboard.read")))
    features["features"] = {**BASE, "modules": {"enabled": ["console"]}}
    events, entry, llm_text = await call(Service(Token("resource.dashboard.read")))
    assert "explore_links" not in json.loads(events[0].removeprefix("data: ")) and "explore_links" not in entry
    assert llm_text == on[2]  # what the model reads is the same


@pytest.mark.asyncio
async def test_without_the_permission_there_is_no_link(features):
    events, entry, _ = await call(Service(Token()))
    assert "explore_links" not in json.loads(events[0].removeprefix("data: ")) and "explore_links" not in entry


@pytest.mark.asyncio
async def test_a_failure_to_read_the_features_leaves_the_call_as_it_was(monkeypatch):
    async def broken(k8s, cluster):
        raise RuntimeError("down")

    monkeypatch.setattr(features_mod, "fetch_features", broken)
    events, entry, _ = await call(Service(Token("resource.dashboard.read")))
    assert "explore_links" not in entry and json.loads(events[0].removeprefix("data: "))["function_result"] == "prometheus_query"


# ---- stored panels that read the same metric as the answer's (the module's `GET /dashboards/panels`) ----

DASH = "0b9c1f64-6d0a-4a56-9a7e-3a3a2f2f6a01"


def panel(i, dash=DASH):
    return {"dashboard_id": dash, "dashboard_title": f"Web {i}", "panel": f"p{i}", "panel_title": f"Panel {i}"}


class PanelService(Service):
    def __init__(self, token, user="u"):
        super().__init__(token)
        self._authorization = "Bearer t"


@pytest.fixture
def panels(monkeypatch):
    seen = {"reads": [], "items": [panel(0)], "more": False}
    console_links._panel_cache.clear()

    async def read(authorization, cluster, expr):
        seen["reads"].append((authorization, cluster, expr))
        return seen["items"], seen["more"]

    monkeypatch.setattr(console_links, "_read_panels", read)
    return seen


def only_panels(entry):
    return [l for l in entry.get("explore_links", []) if l["store"] == "dashboard"]


@pytest.mark.asyncio
async def test_a_metrics_link_also_names_the_stored_panel_reading_the_same_metric(features, panels):
    _, entry, llm_text = await call(PanelService(Token("resource.dashboard.read")))
    assert [l["store"] for l in entry["explore_links"]] == ["prometheus", "dashboard"]
    link = only_panels(entry)[0]
    assert link == {"store": "dashboard", "query": "up", "cluster": CLUSTER, "title": "Web 0 / Panel 0", "path": f"/dashboards/{DASH}?viewPanel=p0&cluster={CLUSTER}"}
    assert panels["reads"] == [("Bearer t", CLUSTER, "up")]
    assert DASH not in llm_text  # the model reads no address


@pytest.mark.asyncio
async def test_no_panel_link_with_the_module_off_or_without_the_permission_and_no_read_is_made(features, panels):
    features["features"] = {**BASE, "modules": {"enabled": ["console"]}}
    _, entry, _ = await call(PanelService(Token("resource.dashboard.read")))
    assert "explore_links" not in entry
    features["features"] = {**BASE, "modules": {"enabled": ["console", "dashboards"]}}
    _, entry, _ = await call(PanelService(Token()))
    assert "explore_links" not in entry
    assert panels["reads"] == []


@pytest.mark.asyncio
async def test_a_log_link_or_a_read_that_failed_gets_no_panel_read(features, panels):
    service = PanelService(Token("resource.dashboard.read", "resource.pod.read"))
    _, entry, _ = await call(service, "loki_query", {"logql": '{app="a"}', "since": "1h"})
    assert only_panels(entry) == [] and panels["reads"] == []


@pytest.mark.asyncio
async def test_a_query_holding_a_placeholder_for_a_masked_value_gets_no_panel_read(features, panels):
    _, entry, _ = await call(PanelService(Token("resource.dashboard.read")), args={"promql": 'up{owner="<EMAIL_1>"}'})
    assert [l["store"] for l in entry["explore_links"]] == ["prometheus"] and panels["reads"] == []


@pytest.mark.asyncio
async def test_at_most_three_panels_and_one_read_for_an_answer(features, panels):
    panels["items"] = [panel(i) for i in range(5)]
    service = PanelService(Token("resource.dashboard.read"))
    _, first, _ = await call(service)
    _, second, _ = await call(service, args={"promql": "rate(up[5m])", "since": "2h"})
    assert len(only_panels(first)) == 3 and only_panels(second) == []
    assert len(panels["reads"]) == 1


@pytest.mark.asyncio
async def test_the_last_panel_link_says_that_more_panels_may_read_the_metric(features, panels):
    panels["items"], panels["more"] = [panel(0), panel(1)], True
    _, entry, _ = await call(PanelService(Token("resource.dashboard.read")))
    assert [l.get("more") for l in only_panels(entry)] == [None, True]


@pytest.mark.asyncio
async def test_a_second_query_of_the_same_answer_is_not_read_while_panels_are_left(features, panels):
    service = PanelService(Token("resource.dashboard.read"))
    _, first, _ = await call(service)
    _, second, _ = await call(service, args={"promql": "rate(up[5m])", "since": "2h"})
    assert len(only_panels(first)) == 1 and only_panels(second) == []
    assert len(panels["reads"]) == 1


@pytest.mark.asyncio
async def test_a_minute_keeps_the_answer_per_person_and_query(features, panels, monkeypatch):
    clock = {"now": 1000.0}
    monkeypatch.setattr(console_links.time, "monotonic", lambda: clock["now"])
    token = Token("resource.dashboard.read")
    await call(PanelService(token))
    clock["now"] += 59
    _, again, _ = await call(PanelService(token))  # another answer of the same person and query
    assert len(panels["reads"]) == 1 and len(only_panels(again)) == 1
    clock["now"] += 2
    await call(PanelService(token))
    assert len(panels["reads"]) == 2


@pytest.mark.asyncio
async def test_another_person_with_the_same_query_is_read_again_not_given_the_kept_answer(features, panels):
    await call(PanelService(Token("resource.dashboard.read")))
    other = PanelService(TokenPayload(user_id="someone-else", role="member", matrix={CLUSTER: ("ai.tool.*", "resource.objects.read", "resource.dashboard.read")}))
    await call(other)
    assert len(panels["reads"]) == 2


@pytest.mark.asyncio
async def test_a_route_that_gives_nothing_usable_makes_no_link_and_no_error(features, panels):
    panels["items"] = [{"dashboard_id": "../x", "panel": "p0"}, {"dashboard_id": DASH, "panel": "a b?"}, "x", None]
    _, entry, _ = await call(PanelService(Token("resource.dashboard.read")))
    assert only_panels(entry) == [] and entry["explore_links"][0]["store"] == "prometheus"


# ---- an alert investigation: links made by the investigator, kept for whoever opens the report ----

INVESTIGATOR = TokenPayload(user_id="system", role="member", matrix={CLUSTER: ("ai.tool.*", "resource.objects.read", "resource.pod.read")})


class InvestigatorService(FakeService):
    """An investigation's service: the investigator's own grant, which holds no dashboard permission."""

    def __init__(self, replies):
        super().__init__(replies)
        self.cluster_name = CLUSTER
        self.token = INVESTIGATOR
        self.k8s_service = SimpleNamespace()

    def _get_tools_definition(self):
        return [{"type": "function", "function": {"name": "prometheus_query"}}]

    async def _execute_function_with_context(self, name, args, ctx):
        return RESULT


async def investigate(monkeypatch, features):
    async def fetch(k8s, cluster):
        return features

    monkeypatch.setattr(features_mod, "fetch_features", fetch)
    service = InvestigatorService([
        completion(calls=[tool_call("c1", "prometheus_query", {"promql": "up", "range": True, "since": "2h"})]),
        completion(content="## Summary\nok"),
    ])

    async def token(c, cluster, ns):
        return "investigator-token"

    async def build(c, t, cluster):
        return service

    async def audit(**kw):
        return True

    monkeypatch.setattr(runner, "fetch_token", token)
    monkeypatch.setattr(runner, "build_service", build)
    monkeypatch.setattr(runner, "write_audit", audit)
    return await runner.investigate(cfg(max_steps=5), row(cluster=CLUSTER))


@pytest.mark.asyncio
async def test_an_investigation_keeps_the_link_though_its_own_token_holds_no_dashboard_grant(monkeypatch):
    out = await investigate(monkeypatch, {**BASE, "modules": {"enabled": ["console", "dashboards"]}})
    links = out["tool_calls"][0]["explore_links"]
    assert [l["store"] for l in links] == ["prometheus"] and links[0]["path"].endswith("&cluster=kind-a")


@pytest.mark.asyncio
async def test_an_investigation_makes_no_panel_read_even_when_it_could(monkeypatch, panels):
    monkeypatch.setattr(InvestigatorService, "_authorization", "Bearer inv", raising=False)
    out = await investigate(monkeypatch, {**BASE, "modules": {"enabled": ["console", "dashboards"]}})
    assert [l["store"] for l in out["tool_calls"][0]["explore_links"]] == ["prometheus"]
    assert panels["reads"] == []


@pytest.mark.asyncio
async def test_an_investigation_with_the_module_off_keeps_none(monkeypatch):
    out = await investigate(monkeypatch, {**BASE, "modules": {"enabled": ["console"]}})
    assert "explore_links" not in out["tool_calls"][0]


def stored_row(links):
    return SimpleNamespace(
        id="inv-1", cluster=CLUSTER, fingerprint="fp1", alertname="A", severity="critical", namespace="apps", status="done",
        skip_reason="", received_at=None, started_at=None, finished_at=None, repeat_count=1, last_seen_at=None, requested_by="",
        model="m", total_tokens=1, iterations=1, labels={}, annotations={}, starts_at=None, generator_url="", alertmanager_url="",
        provider="p", prompt_tokens=1, completion_tokens=0, report="## Summary", error="",
        tool_calls=[{"tool": "prometheus_query", "args": {}, "step": 1, "explore_links": links}, {"tool": "issues", "args": {}, "step": 2}],
    )


LINK = [{"store": "prometheus", "query": "up", "path": "/explore?store=prometheus&expr=up&kind=timeseries&from=1&to=2&cluster=kind-a"}]


def test_a_person_who_may_open_explore_sees_the_links_when_the_report_is_read(monkeypatch):
    monkeypatch.setenv("MODULES_ON", "dashboards")
    opener = TokenPayload(user_id="u", role="member", matrix={CLUSTER: ("resource.dashboard.read",)})
    calls = detail_of(stored_row(LINK), opener)["tool_calls"]
    assert calls[0]["explore_links"] == LINK and "explore_links" not in calls[1]


def test_without_the_grant_with_a_limited_one_or_with_the_module_off_the_report_shows_none(monkeypatch):
    monkeypatch.setenv("MODULES_ON", "dashboards")
    nobody = TokenPayload(user_id="u", role="member", matrix={CLUSTER: ("resource.objects.read",)})
    limited = TokenPayload(user_id="u", role="member", matrix={CLUSTER: ("resource.dashboard.read",)}, namespaces={CLUSTER: ("apps",)})
    for person in (nobody, limited, None):
        assert "explore_links" not in detail_of(stored_row(LINK), person)["tool_calls"][0]
    monkeypatch.setenv("MODULES_ON", "")
    opener = TokenPayload(user_id="u", role="member", matrix={CLUSTER: ("resource.dashboard.read",)})
    assert "explore_links" not in detail_of(stored_row(LINK), opener)["tool_calls"][0]
    row_before = stored_row(LINK)
    detail_of(row_before, nobody)
    assert row_before.tool_calls[0]["explore_links"] == LINK  # the stored report is not changed


@pytest.mark.asyncio
async def test_a_kept_answer_cut_to_what_is_left_says_there_are_more(features, panels):
    panels["items"] = [panel(i) for i in range(2)]
    await call(PanelService(Token("resource.dashboard.read")))  # fills the minute's cache
    service = PanelService(Token("resource.dashboard.read"))
    service._panel_links_left = 1
    _, entry, _ = await call(service)
    assert len(panels["reads"]) == 1
    assert [l.get("more") for l in only_panels(entry)] == [True]


@pytest.mark.asyncio
@pytest.mark.parametrize("body,more", [({"items": [], "more": True}, True), ({"items": []}, False)])
async def test_the_route_s_more_is_read(monkeypatch, body, more):
    from app.services import http_shared
    from app.services.ai.console_links import _read_panels

    class Answer:
        status_code = 200

        def json(self):
            return body

    class Client:
        def __init__(self, *args, **kwargs):
            pass

        async def request(self, *args, **kwargs):
            return Answer()

    monkeypatch.setattr(http_shared, "ScopedClient", Client)
    assert await _read_panels("Bearer t", "c1", "up") == ([], more)
