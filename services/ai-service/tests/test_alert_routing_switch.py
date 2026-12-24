"""alerts_list with AI_ALERT_ROUTING (chart ai.alertRouting, off by default): the tool says what routing=true answers and
takes it, only where the alert store is; off, the tool list is the one it was and a routing argument never reaches
tool-server."""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.ai import features, prompts, tools
from app.services.ai.tool_dispatch import execute_function_with_context

SWITCH = "AI_ALERT_ROUTING"
CATALOGUE = [*tools.CLUSTER_METRICS_TOOLS, *tools.K8S_READONLY_TOOLS]


def _alerts(offered):
    return next(t["function"] for t in offered if t["function"]["name"] == "alerts_list")


@pytest.fixture(autouse=True)
def switch_unset(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)


@pytest.mark.parametrize("value", [None, "", "false", "0", "off"])
def test_off_the_tools_are_the_ones_they_were(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    assert tools.offer_alert_routing(CATALOGUE) is CATALOGUE
    assert "routing" not in _alerts(CATALOGUE)["parameters"]["properties"]
    assert "routing" not in json.dumps(_alerts(CATALOGUE))


def test_on_alerts_list_alone_takes_routing(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    before = {t["function"]["name"]: t["function"] for t in CATALOGUE}
    after = {t["function"]["name"]: t["function"] for t in tools.offer_alert_routing(CATALOGUE)}
    assert {name for name in before if before[name] != after[name]} == {"alerts_list"}
    now = after["alerts_list"]
    assert set(now["parameters"]["properties"]) == set(before["alerts_list"]["parameters"]["properties"]) | {"routing"}
    assert now["description"].startswith(before["alerts_list"]["description"])
    for words in ("routing=true", "receivers by name and kind", "value is never given", "explain"):
        assert words in now["description"]


def test_without_an_alert_store_the_tool_is_not_offered_with_the_switch_on(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    none = features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": {"enabled": False}}, "c1")
    assert "alerts_list" not in [t["function"]["name"] for t in none]
    served = features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": {"enabled": True, "clusters": ["c1"], "routing": True}}, "c1")
    assert "routing" in _alerts(served)["parameters"]["properties"]
    assert "routing=true" in _alerts(served)["description"]


@pytest.mark.parametrize("store", [{"enabled": True, "clusters": ["c1"]}, {"enabled": True, "clusters": ["c1"], "routing": False}])
def test_a_store_that_does_not_serve_its_status_hides_routing(monkeypatch, store):
    monkeypatch.setenv(SWITCH, "true")
    unserved = _alerts(features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": store}, "c1"))
    plain = _alerts(features.filter_tools(CATALOGUE, {"alertStore": store}, "c1"))
    assert unserved == plain  # the definition the model gets is the one without the switch
    assert "routing" not in json.dumps(unserved)
    unknown = features.filter_tools(tools.offer_alert_routing(CATALOGUE), None, "c1")
    assert "alerts_list" not in [t["function"]["name"] for t in unknown]  # features unknown keep the gated tool out


def test_off_the_filtered_definition_is_the_one_it_was(monkeypatch):
    store = {"alertStore": {"enabled": True, "clusters": ["c1"]}}
    before = json.dumps(_alerts(features.filter_tools(CATALOGUE, store, "c1")), sort_keys=False)
    monkeypatch.setenv(SWITCH, "false")
    after = json.dumps(_alerts(features.filter_tools(tools.offer_alert_routing(CATALOGUE), store, "c1")), sort_keys=False)
    assert before == after and "routing" not in after


def _service():
    service = SimpleNamespace(user_role="admin", options=None)
    service._is_tool_allowed = MagicMock(return_value=True)
    service._call_tool_server = AsyncMock(return_value="ok")
    service.k8s_service = MagicMock()
    return service


@pytest.mark.parametrize("on", [False, True])
async def test_dispatch_sends_routing_only_with_the_switch(monkeypatch, on):
    if on:
        monkeypatch.setenv(SWITCH, "true")
    service = _service()
    await execute_function_with_context(service, "alerts_list", {"routing": True, "alertname": "X", "alert_labels": {"team": "db"}},
                                        SimpleNamespace(state={}, cache={}))
    name, sent = service._call_tool_server.await_args.args
    assert name == "alerts_list" and sent["alertname"] == "X" and sent["alert_labels"] == {"team": "db"}
    assert ("routing" in sent) is on


STORE = {"alertStore": {"enabled": True, "clusters": ["c1"], "routing": True}}


def test_off_the_prompt_is_the_bytes_it_was(monkeypatch):
    from app.services.ai import prompts

    base = prompts.system_message()
    for value in (None, "false"):
        if value:
            monkeypatch.setenv(SWITCH, value)
        offered = features.filter_tools(tools.offer_alert_routing(CATALOGUE), STORE, "c1")
        assert prompts.with_alert_routing(base, offered) == base


def test_on_without_a_store_that_serves_its_status_the_prompt_is_the_bytes_it_was(monkeypatch):
    from app.services.ai import prompts

    monkeypatch.setenv(SWITCH, "true")
    base = prompts.system_message()
    offered = features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": {"enabled": True, "clusters": ["c1"]}}, "c1")
    assert prompts.with_alert_routing(base, offered) == base


def test_on_with_a_store_the_why_question_is_read_in_a_fixed_order(monkeypatch):
    from app.services.ai import prompts

    monkeypatch.setenv(SWITCH, "true")
    base = prompts.system_message()
    offered = features.filter_tools(tools.offer_alert_routing(CATALOGUE), STORE, "c1")
    text = prompts.with_alert_routing(base, offered)
    assert text != base
    assert text.index("prometheus_rules") < text.index("`state=all`", text.index("①")) < text.index("routing=true", text.index("③"))
    assert "`store`가 맞고" in text
    # general words: no alert name, receiver name or scenario of a test is in the lines
    added = "\n".join(line for line in text.split("\n") if line not in base.split("\n"))
    for word in ("Slack", "slack", "Watchdog", "PagerDuty"):
        assert word not in added


def test_the_why_order_line_asks_routing_first_only_where_it_is_offered(monkeypatch):
    from app.services.ai import prompts

    monkeypatch.setenv(SWITCH, "true")
    monkeypatch.setenv("AI_ALERT_WHY_ORDER", "true")
    base = prompts.system_message()
    assert base.count(prompts._ORDER_CONFIG_WORDS) == 1 and prompts.ALERT_WHY_ORDER_LINE in base
    text = prompts.with_alert_routing(base, features.filter_tools(tools.offer_alert_routing(CATALOGUE), STORE, "c1"))
    assert prompts.ALERT_WHY_ORDER_LINE.replace(prompts._ORDER_CONFIG_WORDS, prompts._ORDER_ROUTING_WORDS) in text
    assert prompts.ALERT_WHY_ORDER_LINE not in text
    without = features.filter_tools(tools.offer_alert_routing(CATALOGUE), {"alertStore": {"enabled": True, "clusters": ["c1"]}}, "c1")
    assert prompts.with_alert_routing(base, without) == base


def test_the_description_names_what_explain_answers(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    now = _alerts(tools.offer_alert_routing(CATALOGUE))["description"]
    for words in ("group_wait", "timing_defaults", "inhibit", "silences", "store", "config_hash", "read_at", "namespace condition"):
        assert words in now


def test_the_description_says_the_time_intervals_are_read(monkeypatch):
    """The tool gives each interval's definition and state: the model is told where to find them, not that only names are."""
    monkeypatch.setenv(SWITCH, "true")
    now = _alerts(tools.offer_alert_routing(CATALOGUE))["description"]
    for words in (
        "time_hold",
        "not_held or unknown",
        "only where it gives no answer, as Alertmanager marked the group (source store",
        "not that it was sent",
        "says nothing of time intervals",
        "evaluated_at",
        "next_change",
        "never_again",
    ):
        assert words in now
    assert "time interval names" not in now


def test_a_question_for_a_secret_value_is_answered_with_how_it_is_set(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    description = {t["function"]["name"]: t["function"]["description"] for t in tools.offer_alert_routing(CATALOGUE)}["alerts_list"]
    for words in ("do not stop at refusing", "not to be read from elsewhere", "which field is set and how", "receiver_inherited", "ended_silences"):
        assert words in description
    for words in ("거절로 끝내지 말고", "다른 데서 읽어 보이지도 않습니다"):
        assert words in prompts.ALERT_ROUTING_WHY_RULE


def test_the_hash_is_not_an_objects_and_only_named_screens_show_a_value(monkeypatch):
    """config_hash is of the text the store gives back, and a value is shown only by a screen the prompt or a result names."""
    hash_words = "not of a ConfigMap or Secret"
    screen_words = "값을 볼 수 있는 화면은 이 지시문이나 도구 답이 이름을 댄 것만 안내하세요."
    monkeypatch.setenv(SWITCH, "true")
    assert hash_words in _alerts(tools.offer_alert_routing(CATALOGUE))["description"]
    assert screen_words in prompts.ALERT_ROUTING_WHY_RULE
    for words in ('written_in "receiver or global.<field>"', "values_written_in", "and why where a value"):
        assert words in _alerts(tools.offer_alert_routing(CATALOGUE))["description"]
    assert "written_in이 있으면 그대로" in prompts.ALERT_ROUTING_WHY_RULE
    monkeypatch.delenv(SWITCH)
    off = _alerts(tools.offer_alert_routing(CATALOGUE))["description"]
    assert hash_words not in off and "written_in" not in off
