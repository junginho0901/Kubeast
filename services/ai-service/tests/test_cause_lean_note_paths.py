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

# "saved" written again when a saved answer got the cluster it read (ai/history_notes.py); only that hash changed.
SUBSCRIPTION = {
    ("mode", "draft"): {"claude_code": "866acc03e803c2339b5e5264473a2d305229ea6b8f8a89b019361962b9ed4b10",
                        "events": "acb23c310f570e4874f852559492606af427a4684ae7ad26245e7eaeaf2e4c22",
                        "rows": "384831584e5f8bdb2a242ff1922bc6522729cbd3b6ea918e54507757b99f911c",
                        "saved": "06d233d3796a25adcecad27ab1e1381e77097d6ee088b1797ffc7f687a6f3125"},
    ("mode", "closed"): {"claude_code": "8e3c1017c241006c7db6b969dd769ea1a917933232dfa992c95a0e2f35ddef87",
                         "events": "0961a18b2c4895464d6283a591c6c654edf288861cfe164e5647c6ee039b4dfe",
                         "rows": "f8da4eb46a346631d3904ca1b77649161e23d56a216a8d12ea588e9b00c95685",
                         "saved": "065881e60840d118ea55920db227f4f6da91662294e8a16e20f73cfe4f0986ad"},
    ("a14", "draft"): {"claude_code": "19bded3a2c72c1c6c1ff56f083a2ecdd3020553fac632c87ed56a1c0b93211a0",
                       "events": "0c1231e7ad6be4fcc4c5364570c4b729038021edcb75b16427ea4be9eb7e7197",
                       "rows": "ca9e129b8c187ee9a8ff3ff4d4abb80440ea0840391652e5f71c39224f3f8870",
                       "saved": "c2572a49520a53410eb539e2da7354cf7df00972c6de06261911473181214d53"},
    ("a14", "closed"): {"claude_code": "863c979c1613e109e7171b98a44a0bc7067768118e1de0f12f5bba85d41a64b9",
                        "events": "a34492e4aed8e4eb2b97357339456f565603d28806336397dd25079c9ec62a1f",
                        "rows": "0f86f10c61e975f05f91e44add800012c488e46c3afd9596330eff3db524422e",
                        "saved": "6341313608e161284574c0b95b35511c1802367be799201bd4f7badceb6b0303"},
}
# v0.8.4: the traces_search and traces_compare descriptions no longer say "newest" (no trace store promises an order), so the hashes of the sends that hold them changed; no other line did.
# 12-26: the hashes of what holds the description of metrics_rules are taken anew (a shared store lists only the rules
# labelled for this cluster, and the description no longer says they may cover every cluster); no other line changed.
# 12-27: taken anew, the investigator's tools no longer offer a graph (charts.without_graphs); no other byte changed.
# 12-29: taken anew for the descriptions of metrics_query and metrics_names; no other line changed.
# 12-30: taken anew for the read_at sentence of the Timeline tool's description; no other line changed.
INVESTIGATION = {
    ("mode", "s"): "15cd232aa4ccda9f592af7676e31e21fc73e970fcf9970ff3697267fc9803c9a",
    ("a14", "s"): "12c6afbc2b473bf82cf21ebd95838f68d5e05b07a97c31bf29a745d72e0084f2",
    ("mode", "requests to app-1 return 503 and time out"): "3eaebc420b616382371da65aa65b794fb4ba76947e4aa21f6d64439e808b5a63",
    ("a14", "requests to app-1 return 503 and time out"): "f14de899b450dd20cff5d389192715f221f8f16f419ed4fe800fad27ef93885d",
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
