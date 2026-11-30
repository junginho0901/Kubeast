"""features.alertInvestigation.networkPolicy in an alert investigation: auth-service's investigator token then holds
resource.networkpolicy.read, which the screens of network_policy_check and network_policy_effective ask, so the
investigation is offered both, and its prompt says when to read them. Off, the token is what it was, the two tools are
not offered and the prompt is what it was, to the byte."""
import itertools

import pytest

from app.security import TokenPayload
from app.services.ai import features, screen_permissions
from app.services.investigation import prompt as inv_prompt
from app.services.investigation import runner
from app.services.investigation.settings import InvestigationSettings, load
from app.services.tool_whitelists import READONLY_TOOL_NAMES
from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row
from tests.test_switch_cases import CASES

NETPOL_TOOLS = ("network_policy_check", "network_policy_effective")
# auth-service repository.InvestigatorPermissions: the read tools, the lists and details, the log store's search.
INVESTIGATOR = (*(f"ai.tool.{n}" for n in sorted(READONLY_TOOL_NAMES)), "resource.objects.read", "resource.pod.read")
NETPOL_READ = "resource.networkpolicy.read"


def investigator_token(*more):
    return TokenPayload(user_id="system", role="member", email="kubeast:investigator", matrix={"self": (*INVESTIGATOR, *more)})


def test_the_two_tools_ask_the_one_key_the_switch_adds():
    for name in NETPOL_TOOLS:
        assert name in READONLY_TOOL_NAMES
        assert screen_permissions.app_permissions(name, {}) == [NETPOL_READ]


@pytest.mark.parametrize("more,offered", [((), False), ((NETPOL_READ,), True)])
def test_the_token_decides_whether_they_are_offered(more, offered):
    token = investigator_token(*more)
    assert all(features.permitted(name, token, "self") is offered for name in NETPOL_TOOLS)
    # the rest of the investigator's reads are as they were either way
    assert features.permitted("k8s_get_resources", token, "self") and features.permitted("k8s_get_pod_logs", token, "self")
    assert not features.permitted("helm_read", token, "self") and not features.permitted("network_flows", token, "self")


def test_the_line_is_added_once_and_only_with_the_switch():
    for rules, call_paths, verdict, go_on in itertools.product((False, True), repeat=4):
        kw = dict(cluster="self", namespace="apps", language="en", rules=rules, call_paths=call_paths, verdict=verdict, go_on=go_on)
        off, on = inv_prompt.system_prompt(**kw), inv_prompt.system_prompt(**kw, network_policies=True)
        assert on.replace(inv_prompt._NETWORK_POLICY_READ, "", 1) == off and inv_prompt.NETWORK_POLICY_TOOL not in off
        assert on.count(inv_prompt._NETWORK_POLICY_READ) == 1 and inv_prompt._NETWORK_POLICY_READ.endswith("\n")
    assert inv_prompt.NETWORK_POLICY_TOOL == NETPOL_TOOLS[0]


@pytest.mark.parametrize("case", CASES, ids=lambda c: repr(c["value"]))
def test_the_switch_reads_the_one_switch_rule(monkeypatch, case):
    monkeypatch.setenv("ALERT_INVESTIGATION_NETWORK_POLICY", case["value"])
    assert load().network_policy is case["on"]


def test_the_switch_is_off_by_default(monkeypatch):
    monkeypatch.delenv("ALERT_INVESTIGATION_NETWORK_POLICY", raising=False)
    assert InvestigationSettings().network_policy is False and load().network_policy is False


class NetpolService(FakeService):
    def _get_tools_definition(self):
        return super()._get_tools_definition() + [{"type": "function", "function": {"name": n}} for n in NETPOL_TOOLS]


@pytest.mark.parametrize("switch_on,holds", [(False, False), (True, False), (False, True), (True, True)])
@pytest.mark.asyncio
async def test_a_run_offers_the_tools_as_the_token_holds_and_says_the_line_only_with_both(monkeypatch, switch_on, holds):
    service = NetpolService([completion(content="## Summary\nok")])
    service.token = investigator_token(*((NETPOL_READ,) if holds else ()))
    install_loop(monkeypatch, service, [])
    await runner.investigate(cfg(network_policy=switch_on), row())
    sent = service.completions.calls[0]
    offered = {t["function"]["name"] for t in sent.get("tools") or []}
    assert set(NETPOL_TOOLS) & offered == (set(NETPOL_TOOLS) if holds else set())
    assert "k8s_get_resources" in offered and "k8s_delete_resource" not in offered
    system = sent["messages"][0]["content"]
    said = switch_on and holds
    assert system == inv_prompt.system_prompt(cluster="self", namespace="apps", language="en", network_policies=said)
    assert (inv_prompt._NETWORK_POLICY_READ in system) is said
