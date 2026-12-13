"""ai.causeLeanNote and ai.causeTraceFirst off: what a Claude subscription's run and an alert investigation send is as it was to
the byte, with ai.causeMode alone on and with the fourteen switches of 0.8.4's first candidate on (test_cause_lean_note.py holds
the chat's API-key loop). The sha256 below were taken from the tree before these switches."""
import hashlib
import json

import pytest

from app.services.ai import tools as catalog
from tests.test_cause_lean_note import A14, H_CAUSE, H_SYMPTOM, hypotheses

OTHERS = ("AI_CAUSE_LEAN_NOTE", "AI_CAUSE_TRACE_FIRST")
SETS = {"mode": ("AI_CAUSE_MODE",), "a14": A14}

SUBSCRIPTION = {
    ("mode", "draft"): {"claude_code": "2b99c98c4fe1c89f56ecf4f9af277ffee5dd5e2976e444a00789c8ae5d1c5a23",
                        "events": "43d3ac0d32cc79996af6dc5949695c76f63d9925e52277db992d8898375ad588",
                        "rows": "5998c4d83a051a7807a7f31db475800819d0947ccaa50054743adddf0cf2a2a3",
                        "saved": "cb05735437c4f74240887925ffd5d5dc42032d20b1e951f6294d0cc073f2fefd"},
    ("mode", "closed"): {"claude_code": "1d28da072cea203c6e64a01dc9067fc8da9668e7fa760e89607c51b5514bd65f",
                         "events": "46da18d99f215ed4d0e8787e9c773d626e596734e9db416c05aeb28893348ed7",
                         "rows": "303de3ebd7cbdd1082677fb004fdd2ed2ff471879f2cd40fc75efb6c6cc787d4",
                         "saved": "a64204046a96dd78cc664a8b29563e868a552e176932f3411e3cd3690d598bab"},
    ("a14", "draft"): {"claude_code": "35f77b82cc0655fb9a80170589d869ab98b07f9e039115916f3a69cbda4eebb0",
                       "events": "bea66a13a91b7ae36b256330f71b620bf5ddb3f90a1f5c71792c60283f7a27d6",
                       "rows": "1fba0ecd4a788d12fb1fb45ee2a3468d38f835350702e7aa7cdfae55979f394c",
                       "saved": "cb56e1850c9a97bc7523172d86f7f4070652ed0b6d65e0829caff9efc69e8ad9"},
    ("a14", "closed"): {"claude_code": "35dbcd02afa297d243a258708cf95b0bf69a9f3c71e731d7b670794fc1b3304a",
                        "events": "e1fdef34c43b955c63788d43af9f3b29e48beccec2af7817960afb0b525b10ee",
                        "rows": "6d5820956fd9efffa77ee7b88641c09ef0d1203b9926cf259bfac2487a7e361f",
                        "saved": "3c04c282efbb969bed1f0f926b91f3f1bf5766ccf45f598c9c34a4d215234cb8"},
}
INVESTIGATION = {
    ("mode", "s"): "4ca0a92951a8fe90c17c66555a02dc4c0d94b5b02892b784a9e5777b16e917df",
    ("a14", "s"): "11b9f1ea2f2bd225873eb0a4963d096fe67b2e2ead35b170beac392d95c56a0f",
    ("mode", "requests to app-1 return 503 and time out"): "c3edf5d951ee37db8d0ed0accb4cb353d06f3f88aba9479e2e2d3ed4645739c6",
    ("a14", "requests to app-1 return 503 and time out"): "1328862d09089e9f0582518da58f9632c33ec9c20d0358005e75ddcdfb995f77",
}


def sha(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest()


@pytest.fixture(autouse=True)
def env(monkeypatch):
    for name in (*A14, *OTHERS):
        monkeypatch.delenv(name, raising=False)


@pytest.mark.asyncio
@pytest.mark.parametrize("label", ["mode", "a14"])
@pytest.mark.parametrize("scene", ["draft", "closed"])
async def test_off_a_subscriptions_run_is_the_bytes_it_was(monkeypatch, label, scene):
    from tests import test_cause_mode_subscription as sub

    draft = sub.DRAFT if scene == "draft" else ("## Root cause\nThe ConfigMap ordering-settings lost its key.\n" + hypotheses(
        "h1", {"id": "h1", "statement": "the key is gone", "resource": "ConfigMap/ordering/ordering-settings",
               "state": "cause", "for": [1]},
        {"id": "h2", "statement": "the API fails", "resource": "Deployment/ordering/ordering-api", "state": "symptom", "for": [1]}))
    cc = sub.ClaudeCode([(sub.CHECKING, [sub.DESCRIBE]), (draft, [])], [("", [sub.DESCRIBE_2]), (sub.FINAL, [])],
                        [(sub.FINAL, [])], [(sub.FINAL, [])], [(sub.FINAL, [])])
    replies = sub.api_replies((sub.FINAL, []), (sub.FINAL, []), (sub.FINAL, []), (sub.FINAL, []))
    turn = await sub.chat(monkeypatch, cc=cc, env={n: "true" for n in SETS[label]}, replies=replies)
    parts = {"events": turn.events, "saved": turn.saved, "rows": turn.rows, "claude_code": turn.cc.requests}
    assert {k: sha(sub.without_times(v)) for k, v in parts.items()} == SUBSCRIPTION[(label, scene)]


@pytest.mark.asyncio
@pytest.mark.parametrize("label", ["mode", "a14"])
@pytest.mark.parametrize("summary", ["s", "requests to app-1 return 503 and time out"])
async def test_off_an_investigations_calls_are_the_bytes_they_were(monkeypatch, label, summary):
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row, tool_call

    for name in SETS[label]:
        monkeypatch.setenv(name, "true")
    all_tools = catalog.module_tools()

    class AllTools(FakeService):
        def _get_tools_definition(self):
            return all_tools

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = AllTools([
        completion(calls=[tool_call("c1", "traces_search", {"query": "{ status = error }"})]),
        completion(content="## Summary\nfirst"),
        completion(calls=[tool_call("c2", "timeline", {"namespace": "apps", "view": "changes"})]),
        completion(content="## Summary\nsecond"),
        completion(content="## Summary\nsecond again"),
        completion(content="## Summary\nthird"),
        completion(content="## Summary\nfourth"),
    ])
    install_loop(monkeypatch, service, [])
    out = await runner.investigate(cfg(max_steps=6, cause_mode=True, ledger=True),
                                   row(annotations={"summary": summary, "description": "d"}))
    assert sha(service.completions.calls) == INVESTIGATION[(label, summary)] and out["report"] == "## Summary\nsecond"
