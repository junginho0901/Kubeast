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
    ("mode", "draft"): {"claude_code": "811e64274f71a6193801c2e34401c6010c96cf4adc88f1d4eba04fef0adf6869",
                        "events": "525dfebc8efa3236ab86200f6a88ea5999669ec6e400b8c434d4dcb4dba24c72",
                        "rows": "6ac5c055577977a95c2f474aae5afe4c349e21f37c7b71ac9df525aa1ee68626",
                        "saved": "06d233d3796a25adcecad27ab1e1381e77097d6ee088b1797ffc7f687a6f3125"},
    ("mode", "closed"): {"claude_code": "f2b75a47e5e62290319160589dab99920695a8ea75e9e585a8a68820ced87868",
                         "events": "9b110aee1314a991c5a2f8d668f4ea620c923309e9a27c535a085991760fc8b3",
                         "rows": "20875cf1b3cb36b5193d95bcfc5e2b93b2be592a480ccf69d394ad9db38ff0aa",
                         "saved": "065881e60840d118ea55920db227f4f6da91662294e8a16e20f73cfe4f0986ad"},
    ("a14", "draft"): {"claude_code": "f4037472b6b887eee610a65fd1acb5c5fdd2be031ce9c4d082e7b279cb9c9557",
                       "events": "507224efe60a8f87c4dc97570436c2e577d52a74b78a7f340c17faad0431939b",
                       "rows": "e10df0506d4fc39854dc1d99c7833f2b9e4c1769d9c6a72b46b25d095df0f0f7",
                       "saved": "c2572a49520a53410eb539e2da7354cf7df00972c6de06261911473181214d53"},
    ("a14", "closed"): {"claude_code": "4c49b42cd81e4d1236dc0d2c002d660b1db60bb768eabd50cdfde38c5f8339e1",
                        "events": "3c781a9ec66cc25959a4d73c1ccba74760fc89e9aee445f89227b82d8a61fa46",
                        "rows": "f5697fa36eb25719e9f1ba784495c260a5e062b6ed27739cae9f9135b98f26f1",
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
