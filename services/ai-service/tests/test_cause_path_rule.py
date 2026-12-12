"""ai.causeBriefPath's ledger rule (cause_mode.PATH_RULE): with the switch the chat's prompt asks for one hypothesis on a
Service of the request path that the brief's call 0 can close; it asks for no read, the server adds no note when the
hypothesis is missing, and the answer's usage counts the Service hypotheses. Off, the prompt is what it was to the byte."""
import json

from app.services.ai import cause_ledger, cause_mode

QUESTION = "why does the web workload in shop fail?"
TOOLS = [{"type": "function", "function": {"name": n, "description": "", "parameters": {"type": "object", "properties": {}}}}
         for n in ("issues", "k8s_get_pod_logs", "k8s_describe_resource")]


def turn(monkeypatch, path):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_BRIEF_PATH", "true" if path else "false")
    return cause_mode.chat_turn(QUESTION, TOOLS)


def block(hypotheses, main="h1"):
    return "Answer.\n\n```hypotheses\n" + json.dumps({"main": main, "hypotheses": hypotheses}) + "\n```"


HYPS = [
    {"id": "h1", "statement": "web fails", "resource": "Deployment/shop/web", "state": "cause", "for": [1], "against": []},
    {"id": "h2", "statement": "payments is down", "resource": "Service/shop/payments", "state": "ruled_out", "for": [],
     "against": [0]},
]


def test_off_the_prompt_is_what_it_was(monkeypatch):
    t = turn(monkeypatch, False)
    assert cause_mode.PATH_RULE not in t.prompt and t.path_rule is False
    assert t.prompt.count(cause_ledger.CHAT_RULES) == 1


def test_on_the_rule_follows_the_hypotheses_lines_once_and_asks_for_no_read(monkeypatch):
    t = turn(monkeypatch, True)
    assert t.prompt.count(cause_mode.PATH_RULE) == 1
    assert t.prompt.index(cause_mode.PATH_RULE) == t.prompt.index(cause_ledger.CHAT_RULES) + len(cause_ledger.CHAT_RULES)
    assert not cause_mode.PATH_RULE.endswith("\n")
    assert "do not make a call only for it" in t.prompt


def test_a_service_closed_from_call_0_is_closed_and_counted(monkeypatch):
    t = turn(monkeypatch, True)
    t.brief = {"given": True, "chars": 10, "reads": 1}
    t.brief_read("issues", {}, ok=True, text="{}")
    t.called("k8s_get_pod_logs", {"pod_name": "web-1", "namespace": "shop"}, ok=True, step=1, text="ok")
    got = t._read_ledger(block(HYPS))
    assert got is not None and got.status == "ok" and got.closed and not got.problems
    t.kept_ledger = cause_ledger.record(got)
    path = t.record_ledger()["path"]
    assert path == {"service_hypotheses": 1, "closed_by_brief": 1}


def test_a_missing_service_hypothesis_draws_no_note_and_is_counted_as_none(monkeypatch):
    t = turn(monkeypatch, True)
    t.brief = {"given": True, "chars": 10, "reads": 1}
    t.brief_read("issues", {}, ok=True, text="{}")
    t.called("k8s_get_pod_logs", {"pod_name": "web-1", "namespace": "shop"}, ok=True, step=1, text="ok")
    two = [HYPS[0], {"id": "h2", "statement": "node", "resource": "Node/n1", "state": "ruled_out", "for": [], "against": [1]}]
    got = t._read_ledger(block(two))
    assert got is not None and got.closed and cause_ledger.note_lines(got) == []
    t.kept_ledger = cause_ledger.record(got)
    assert t.record_ledger()["path"] == {"service_hypotheses": 0, "closed_by_brief": 0}


def test_a_name_that_only_starts_with_service_is_not_a_service_hypothesis(monkeypatch):
    t = turn(monkeypatch, True)
    t.brief = {"given": True, "chars": 10, "reads": 1}
    t.brief_read("issues", {}, ok=True, text="{}")
    t.called("k8s_get_pod_logs", {"pod_name": "web-1", "namespace": "shop"}, ok=True, step=1, text="ok")
    mesh = [HYPS[0], {"id": "h2", "statement": "mesh", "resource": "service-mesh/istiod", "state": "ruled_out", "for": [],
                      "against": [0]}]
    got = t._read_ledger(block(mesh))
    assert got is not None
    t.kept_ledger = cause_ledger.record(got)
    assert t.record_ledger()["path"] == {"service_hypotheses": 0, "closed_by_brief": 0}


def test_off_the_usage_has_no_path_entry(monkeypatch):
    t = turn(monkeypatch, False)
    assert "path" not in t.record_ledger()
