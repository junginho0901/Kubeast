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
    ("mode", "draft"): {"claude_code": "cc5a2df6eb552a85b10a2ed51fc33c346e73afd65fd2b251b75596eb14aa8092",
                        "events": "ec407d2fce227b94f1426b21607b1458058f855f96e9cb193a2115ad32126acc",
                        "rows": "b95d66725a62c44288c8599bab266a3f1553c74c64ab5ad65776c1189a90661d",
                        "saved": "06d233d3796a25adcecad27ab1e1381e77097d6ee088b1797ffc7f687a6f3125"},
    ("mode", "closed"): {"claude_code": "fa616df109aef7dd0fcace1b5dde84870f7864a3ae663f10323471ebc817fc91",
                         "events": "62a7331ca05e0295adcd4217ae43627b66251de0dab39a116ea476067b778fe9",
                         "rows": "b76e1b8024e1536d87396a9b61cf6d8f050e2e0b61715c97385ae9af70ff6108",
                         "saved": "065881e60840d118ea55920db227f4f6da91662294e8a16e20f73cfe4f0986ad"},
    ("a14", "draft"): {"claude_code": "5bab157bb8d351805f912bb8343958d7eb2c55ba1823e724ca4c96738c227de3",
                       "events": "c0e4d8b091038e94df6f6fa637dd300df10dbc3c23f66d9605369acf0640ecef",
                       "rows": "0ad25ff4658050d580873c4eb02015c6853105513237f0fc14de8bd7f588b9c0",
                       "saved": "c2572a49520a53410eb539e2da7354cf7df00972c6de06261911473181214d53"},
    ("a14", "closed"): {"claude_code": "569920d9b9cd9c8c1f8e14ed9039e00199ddf0a9645ba16678b0d02a828afaf5",
                        "events": "dbc64571b6ce7270e379248a21c31aca2e1f1754f34068361f142e4f77f18ae5",
                        "rows": "6d16e91320a27e17244dfe0f0261f7d2e892565192ff83c46d40802934dcd363",
                        "saved": "6341313608e161284574c0b95b35511c1802367be799201bd4f7badceb6b0303"},
}
# v0.8.4: the traces_search and traces_compare descriptions no longer say "newest" (no trace store promises an order), so the hashes of the sends that hold them changed; no other line did.
# 12-26: the hashes of what holds the description of prometheus_rules are taken anew (a shared store lists only the rules
# labelled for this cluster, and the description no longer says they may cover every cluster); no other line changed.
# 12-27: taken anew, the investigator's tools no longer offer a graph (charts.without_graphs); no other byte changed.
INVESTIGATION = {
    ("mode", "s"): "5c44faf2a96f63ba9b1a258076fb6ae2591c15782c67a90c56bfc1930db72e65",
    ("a14", "s"): "ceebd0ed6373c4a240f2f32f27897ec6d821e8d76446636551bdc837155eb927",
    ("mode", "requests to app-1 return 503 and time out"): "e12f48be1a243a659dcdfadda62cf50824c7510d109670f8ebe1f2c53616706f",
    ("a14", "requests to app-1 return 503 and time out"): "400a086756aaf99fdd44de64e22abae428e25a5df96c6fa294cd5dadc43e6439",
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
