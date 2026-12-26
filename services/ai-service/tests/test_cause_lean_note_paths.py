"""ai.causeLeanNote and ai.causeTraceFirst off: what a Claude subscription's run and an alert investigation send is as it was to
the byte, with ai.causeMode alone on and with the fourteen switches of 0.8.4's first candidate on (test_cause_lean_note.py holds
the chat's API-key loop). The sha256 below were taken from the tree before these switches; the subscription's `events` and the investigations'
requests were taken again at 0.8.4's AI fix 1: a run's usage is one line per model response (claude_code_call_N) and the
cause question mode offers 24 tools, not 20."""
import hashlib
import json

import pytest

from app.services.ai import tools as catalog
from tests.test_cause_lean_note import A14, H_CAUSE, H_SYMPTOM, hypotheses

OTHERS = ("AI_CAUSE_LEAN_NOTE", "AI_CAUSE_TRACE_FIRST")
SETS = {"mode": ("AI_CAUSE_MODE",), "a14": A14}

SUBSCRIPTION = {
    ("mode", "draft"): {"claude_code": "d0733c04dc224cfb53a7b044e6054535ef17abe75cd8caf6152af8e8a65ca309",
                        "events": "c8def23675a170fb0b834288b3a7e80dd6e3fb8e2b746280f6cf1b5ec52f962e",
                        "rows": "2f98b3804fd5bbdab21b644465f556d8cd62a3742f85680549e55ad7e8f429da",
                        "saved": "cb05735437c4f74240887925ffd5d5dc42032d20b1e951f6294d0cc073f2fefd"},
    ("mode", "closed"): {"claude_code": "f7c389b450724b9d1b9da2046e2482d481a5654cfe1fb52bbcd76dc3c792a771",
                         "events": "40b1bb002a149e6bfee2e398a11953964bae7dfb86dae7f16fee26b79c6004ab",
                         "rows": "b95b74ded545dfc3f8d22a6a67f566639b52d3684e9b02ea06daf9427b0f82d0",
                         "saved": "a64204046a96dd78cc664a8b29563e868a552e176932f3411e3cd3690d598bab"},
    ("a14", "draft"): {"claude_code": "08138c8300e2ed827f25a39a7597905a965992927a3a326d1bd8ffa2384994fc",
                       "events": "b945c3498e2aef06e4bdad3781aa6b35f2272dfbec9383f639c5a34f476a6619",
                       "rows": "90f377677cc43f58ac128250cb33c36399648728ba28a480f88693ce4c44cfed",
                       "saved": "cb56e1850c9a97bc7523172d86f7f4070652ed0b6d65e0829caff9efc69e8ad9"},
    ("a14", "closed"): {"claude_code": "28fe4f5b066b6735c734115a66dafdbf66fbd9e153fa07d5cbb6a7c46422e4d6",
                        "events": "de58163ae0c653d53f012b632a22e046614a825efc711391aeb33cff0290fed8",
                        "rows": "e8c4b251ca9c0066228245a8da16d389dd64017fbc812671997b06670122da2c",
                        "saved": "3c04c282efbb969bed1f0f926b91f3f1bf5766ccf45f598c9c34a4d215234cb8"},
}
# v0.8.4: the traces_search and traces_compare descriptions no longer say "newest" (no trace store promises an order), so the hashes of the sends that hold them changed; no other line did.
# 12-26: the hashes of what holds the description of prometheus_rules are taken anew (a shared store lists only the rules
# labelled for this cluster, and the description no longer says they may cover every cluster); no other line changed.
INVESTIGATION = {
    ("mode", "s"): "7d50a321076fa31c84e2279a66378f64111523ecdfaea18577c917856e5fb49e",
    ("a14", "s"): "d5730cbb9505cfa10c5638a1e2d1bcb77b287a50b73034452ed1d8f16a9676ee",
    ("mode", "requests to app-1 return 503 and time out"): "4dfba6fc62eefc185c05752f3d7a2ff1da862eedb96301d46eca437d64ae82b1",
    ("a14", "requests to app-1 return 503 and time out"): "6a6fe8025c28db026fac3b4f77f6f07b53ce65274ed6dc40ba2e65a6ecfa1c7a",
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
