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
    ("mode", "draft"): {"claude_code": "2b99c98c4fe1c89f56ecf4f9af277ffee5dd5e2976e444a00789c8ae5d1c5a23",
                        "events": "ab0445448fbe6a217a889ca587480abdf08affd5036d50e931cc12f32a71de4c",
                        "rows": "5998c4d83a051a7807a7f31db475800819d0947ccaa50054743adddf0cf2a2a3",
                        "saved": "06d233d3796a25adcecad27ab1e1381e77097d6ee088b1797ffc7f687a6f3125"},
    ("mode", "closed"): {"claude_code": "1d28da072cea203c6e64a01dc9067fc8da9668e7fa760e89607c51b5514bd65f",
                         "events": "b678abf4cb717a84118c222d670de622a5f40c8074e3137ca074f6a0e0d0b914",
                         "rows": "303de3ebd7cbdd1082677fb004fdd2ed2ff471879f2cd40fc75efb6c6cc787d4",
                         "saved": "065881e60840d118ea55920db227f4f6da91662294e8a16e20f73cfe4f0986ad"},
    ("a14", "draft"): {"claude_code": "35f77b82cc0655fb9a80170589d869ab98b07f9e039115916f3a69cbda4eebb0",
                       "events": "698433aa7230507267b88341be8c132af0d2aaeed4353064c723a718c1cf85f4",
                       "rows": "1fba0ecd4a788d12fb1fb45ee2a3468d38f835350702e7aa7cdfae55979f394c",
                       "saved": "c2572a49520a53410eb539e2da7354cf7df00972c6de06261911473181214d53"},
    ("a14", "closed"): {"claude_code": "35dbcd02afa297d243a258708cf95b0bf69a9f3c71e731d7b670794fc1b3304a",
                        "events": "e55b86b7b89bf0517dd4c4acdb9051089cb0638e2f53e5eb55223fe031aed17d",
                        "rows": "6d5820956fd9efffa77ee7b88641c09ef0d1203b9926cf259bfac2487a7e361f",
                        "saved": "6341313608e161284574c0b95b35511c1802367be799201bd4f7badceb6b0303"},
}
# v0.8.4: the traces_search and traces_compare descriptions no longer say "newest" (no trace store promises an order), so the hashes of the sends that hold them changed; no other line did.
# 12-26: the hashes of what holds the description of prometheus_rules are taken anew (a shared store lists only the rules
# labelled for this cluster, and the description no longer says they may cover every cluster); no other line changed.
# 12-27: taken anew, the investigator's tools no longer offer a graph (charts.without_graphs); no other byte changed.
INVESTIGATION = {
    ("mode", "s"): "118a31b49039827cc88720b90def2d31edbd02f3e6a5a4acf3b3523f280eeb46",
    ("a14", "s"): "358cb5d471ede6766803258f1607ed6878f382760f35fca088e79d90bead514e",
    ("mode", "requests to app-1 return 503 and time out"): "1e4334fc613873817d0ff934eb7669080c1baf5a49547a914c6d76e18c88238e",
    ("a14", "requests to app-1 return 503 and time out"): "dda1c34ca8ea0436f5b58ae7ecaac8ff8aa0bcf26e16912c0890ec724b1268c6",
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
