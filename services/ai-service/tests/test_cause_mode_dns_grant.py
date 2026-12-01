"""ai.causeMode with a grant limited to namespaces (security.TokenPayload.namespaces): when none of them is where cluster
DNS runs (cause_mode.DNS_NAMESPACES), the DNS axis is neither noted nor counted as unread, the prompt says to call no tool
for it and to say so in one line, and the record names it outside the grant. A grant that spans the cluster or holds
that namespace is as before, and with the mode off nothing here applies."""
from types import SimpleNamespace

import pytest

from app.services.ai import cause_mode, prompts
from app.services.investigation import prompt as inv_prompt
from tests.test_cause_mode import ALL_TOOLS

QUESTION = "Why does app-1 in the shop namespace keep restarting?"
LIMITED, WITH_DNS, WHOLE = ("shop",), ("shop", "kube-system"), ()


def _service(namespaces, cluster="c1"):
    return SimpleNamespace(token=SimpleNamespace(namespaces=namespaces), cluster_name=cluster)


def test_the_grant_is_the_token_s_namespaces_on_the_service_s_cluster():
    assert cause_mode.grant_of(_service({"c1": ("shop",)})) == ("shop",)
    assert cause_mode.grant_of(_service({"c2": ("shop",)})) == ()  # limited on another cluster only
    assert cause_mode.grant_of(_service({})) == () and cause_mode.grant_of(SimpleNamespace(token=None)) == ()
    assert cause_mode.outside_grant(LIMITED) == {cause_mode.DNS}
    assert cause_mode.outside_grant(WITH_DNS) == frozenset() and cause_mode.outside_grant(WHOLE) == frozenset()


def test_a_limited_grant_leaves_dns_out_of_the_note_and_says_so_in_the_prompt(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn(QUESTION, ALL_TOOLS, grant=LIMITED)
    assert cause_mode.DNS not in turn.relevant and cause_mode.DNS not in turn.unread()
    rule = cause_mode.outside_rule(turn.outside)
    assert rule.startswith("- Cluster DNS (CoreDNS or kube-dns, in kube-system) is outside the namespaces this grant reads")
    assert "Only when the evidence points at names or connections" in rule  # the line in the answer, not in every one
    assert turn.prompt.count(rule) == 1 and turn.prompt.index(rule) == turn.prompt.index(cause_mode.RULES) + len(cause_mode.RULES)
    turn.called("k8s_get_pod_logs", {"pod_name": "app-1-0", "namespace": "shop"}, ok=True, step=1, text="ok")
    note = turn.note_before_answer(steps_left=5)
    assert note is not None and "cluster DNS" not in note
    assert turn.record()["outside_grant"] == ["dns"] and "dns" not in turn.record()["unread"]


@pytest.mark.parametrize("grant", [WHOLE, WITH_DNS])
def test_a_grant_that_reaches_dns_is_as_before(monkeypatch, grant):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn(QUESTION, ALL_TOOLS, grant=grant)
    before = cause_mode.chat_turn(QUESTION, ALL_TOOLS)
    assert turn.prompt == before.prompt == prompts.cause_mode_message(turn.offered)
    assert turn.relevant == before.relevant and cause_mode.DNS in turn.relevant
    assert "outside_grant" not in turn.record() and turn.record() == before.record()


@pytest.mark.parametrize("value", ["false", ""])
def test_off_no_grant_changes_anything(monkeypatch, value):
    monkeypatch.setenv("AI_CAUSE_MODE", value)
    assert cause_mode.chat_turn(QUESTION, ALL_TOOLS, grant=LIMITED) is None
    plain = inv_prompt.system_prompt(cluster="c", namespace="shop", language="en")
    assert inv_prompt.system_prompt(cluster="c", namespace="shop", language="en", cause_rules="- x\n") == plain


def test_an_investigation_with_a_limited_grant_says_so_in_its_report_rule():
    turn = cause_mode.investigation_turn(ALL_TOOLS, grant=LIMITED)
    assert cause_mode.DNS not in turn.relevant and turn.outside_rule().endswith(
        "say in one line of the report that DNS could not be checked because it is outside the grant.\n")
    report = inv_prompt.system_prompt(cluster="c", namespace="shop", language="en", cause_mode=True,
                                      cause_rules=turn.outside_rule())
    assert cause_mode.INVESTIGATION_RULES + turn.outside_rule() in report
    whole = cause_mode.investigation_turn(ALL_TOOLS)
    assert whole.outside_rule() == "" and cause_mode.DNS in whole.relevant
    assert inv_prompt.system_prompt(cluster="c", namespace="shop", language="en", cause_mode=True,
                                    cause_rules=whole.outside_rule()) == \
        inv_prompt.system_prompt(cluster="c", namespace="shop", language="en", cause_mode=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("grant", [LIMITED, WITH_DNS])
async def test_the_runner_reads_the_grant_of_its_token(monkeypatch, grant):
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row

    class Limited(FakeService):
        token = SimpleNamespace(namespaces={"self": grant})

        def _get_tools_definition(self):
            return ALL_TOOLS

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = Limited([completion(content="## Summary\nnothing")] * 4)
    install_loop(monkeypatch, service, [])
    out = await runner.investigate(cfg(max_steps=4, cause_mode=True, ledger=True), row())
    system = service.completions.calls[0]["messages"][0]["content"]
    rule = cause_mode.outside_rule({cause_mode.DNS}, report=True)
    if grant == LIMITED:
        assert rule in system and out["result"]["cause_axes"]["outside_grant"] == ["dns"]
    else:
        assert rule not in system and "outside_grant" not in out["result"]["cause_axes"]
