"""With every v0.7.9 switch off, the model is sent what 0.7.8 sent, to the byte: the chat's and the floating chat's
messages and tool definitions for a question in Korean, English and French (the system prompt, the language line, the
floating page masked with REDACTION_PII on), the chat's and an alert investigation's calls around one round of tools (ROUND)
and what they ask tool-server, the MCP server's tool list, and a text masked with REDACTION_PII on. Each is held as the
sha256 of what the merge base of the v0.7.9 pull requests (main d58cf599, the prompt and tool files as in 0.7.8) sends; a
switch's words that reach the model with the switch off change one of them.
Tool results are held for ROUND's stand-in answers only: AI_TOOL_RESULTS_JSON's off path for the other results is held by
its own pull request's tests (#920), tool-server's answers by v079_round_answers_test.go."""
import hashlib
import json
from types import SimpleNamespace

import pytest

from app.models.floating_ai import PageContextPayload, VisibleDataLayer
from tests.test_chat_turn_edges import parsed, stream, text_chunk
from tests.renamed_tools import earlier

# Every v0.7.9 switch and every AI switch since, as the chart's ConfigMap names it; each is off when unset (LOG_SEARCH_QUERY_MAX_BYTES: 0, not asked).
V079_SWITCHES = (
    "AI_TIMELINE_CHANGES", "AI_TIMELINE_CHANGES_MORE", "ANOMALY_RANK_ENABLED", "CALL_GRAPH_ENABLED", "AI_RULE_CARDS_CHAT", "AI_RULE_CARDS_INVESTIGATIONS",
    "AI_RULE_CARDS_SYMPTOMS", "AI_REFUSE_REPEATED_READS", "AI_TOOL_RESULT_DETAILS", "REDACTION_NUMBERED", "LOG_SEARCH_QUERY_MAX_BYTES",
    "ALERT_INVESTIGATION_RULES", "ALERT_INVESTIGATION_CHANGES_FIRST", "ALERT_INVESTIGATION_NARROW_FIRST",
    "AI_CAUSE_COUNTER_CHECK",
    "AI_CAUSE_PATH_OBJECTS",
    "ALERT_INVESTIGATION_EVIDENCE_CHECK", "ALERT_INVESTIGATION_LEDGER", "ALERT_INVESTIGATION_VERDICT", "AI_TOOL_RESULTS_JSON",
    "AI_CAUSE_QUESTIONS", "NODE_NEIGHBORS_ENABLED",
    "AI_PAST_HINTS", "AI_TRACE_SPAN_TABLE", "AI_YAML_SPEC_FIRST", "AI_FAULT_ONSET", "AI_CAUSE_NAMING", "NODE_NEIGHBORS_BUSIEST_CPU", "CALL_GRAPH_CLIENT_LATENCY",
    "AI_FIND_NAMESPACES", "AI_ASK_ONCE_MORE", "AI_QUIET_CHANGES", "AI_EDGE_GAP", "AI_CAUSE_DISCOVERY", "ALERT_INVESTIGATION_NETWORK_POLICY",
    "AI_CAUSE_BRIEF_PATH",
    "AI_CAUSE_READ_SCOPE",
    "AI_CAUSE_NOISE_GUARD",
    "AI_CAUSE_TRACE_FIRST", "AI_TRACE_INSIGHTS", "AI_CAUSE_LEAN_NOTE",
    "AI_ALERT_ROUTING", "AI_SERVICE_KNOWLEDGE",
    "AI_CAUSE_MODE", "AI_LOG_READ_WHOLE", "AI_ATTACHMENTS_ENABLED",
    "AI_DECISIVE_LINES",
)

# The cluster's features with every 0.7.8 feature on and none of 0.7.9's (anomalyRank, callGraph): the most tools 0.7.8 offered.
V078_FEATURES = {
    "prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]}, "traceStore": {"enabled": True, "clusters": ["self"]},
    "alertStore": {"enabled": True, "clusters": ["self"]}, "networkFlows": {"enabled": True, "clusters": ["self"]},
    "networkFlowMonitor": {"enabled": True, "clusters": ["self"]}, "cost": {"enabled": True}, "policyReports": {"enabled": True},
    "alertInvestigation": {"enabled": True}, "logFiles": {"enabled": True},
}

# Each names a failure, which picks a rule card where the chat's rule cards are on.
QUESTIONS = {
    "ko": "shop 네임스페이스의 web 파드가 OOMKilled로 계속 재시작해. 왜 깨졌어?",
    "en": "Why does the web pod in the shop namespace keep restarting with OOMKilled?",
    "fr": "Pourquoi le pod web du namespace shop redémarre-t-il sans cesse (OOMKilled) ?",
}

PAGE = PageContextPayload(
    page_type="resource-list", page_title="Pods", path="/workloads/pods", namespace="shop", snapshot_at="2026-11-15T00:00:00Z",
    base=VisibleDataLayer(source="base", summary="3 pods", data={"rows": [
        {"name": "web-1", "owner": "ann@example.com", "oncall": "010-1234-5678", "card": "4111-1111-1111-1111"},
        {"name": "web-2", "owner": "Ann@Example.com", "note": "ann@example.com paged <EMAIL_3> and 010-1234-5678"},
    ]}),
)

MASKED = ("login ann@example.com Ann@Example.com bob@example.com phone 010-1234-5678 rrn 900101-1234567 "
          "card 4111-1111-1111-1111 earlier <EMAIL_4> <PHONE_2>\npassword: <PHONE_1>\nAuthorization: Bearer abcdefghijklmnop0123\n")

# sha256 of each of the above as main d58cf599 sends it (hashes of the JSON written with ensure_ascii=False).
# 12-20: the hashes of what holds gitops_status's name, description, parameters or prompt lines (tool choice argocd, flux, rollouts) are taken anew; the others are d58cf599's.
# 12-23: taken anew for the chat and MCP tools (audit_search's result takes unknown) and for the floating messages and the
# masked text (a new <EMAIL_n> is past the numbers the text already holds).
# 12-26: the hashes of what holds the description of metrics_rules are taken anew (a shared store lists only the rules
# labelled for this cluster, and the description no longer says they may cover every cluster); no other line changed.
# 12-26: and of what holds the description of optimization (Prometheus reads only the Pods running now); no other line
# changed, and in tests/fixtures/log_store_golden/ only all_sha256.
# 12-27: the floating messages are taken anew: the floating chat's screen goes with the question, no longer a system message.
# 12-26: the chat tools' hash is taken anew: the write tools no longer call the namespace optional (write_namespace.py).
# 12-27: the MCP tools and the investigator's first call are taken anew: neither offers a graph under an answer, which only the
# chat draws (charts.without_graphs); no other line changed.
# 12-27: the chat, floating and MCP tools' hashes and the investigation's first call (it holds the tools) are taken anew: clusters_list says unknown may be health checks off, and
# optimization the StatefulSet exception and an unread metrics store; in tests/fixtures/log_store_golden/ only all_sha256.
# Taken anew again where that change met origin/main, with the StatefulSet exception reworded.
# 12-27: the chat, floating and MCP tools' hashes and the investigation's first call are taken anew: optimization's
# description says memory counts earlier Pods, and names store_mixes_clusters and the currency; in
# tests/fixtures/log_store_golden/ only all_sha256.
# 12-27: the chat and MCP tools are taken anew: audit_search's result says what a started entry of a Helm write is; no
# other line changed.
# 12-27: the floating messages are taken anew: the floating chat's system prompt holds the rules for screen data, which were
# written inside the screen's data block; no other line changed.
# 12-28: the chat, floating and MCP tools' hashes and the investigation's first call are taken anew: optimization's
# description says a store of several clusters leaves earlier Pods out; in tests/fixtures/log_store_golden/ only all_sha256.
# 12-29: the chat, floating and MCP tools' hashes and the investigation's first call are taken anew: the descriptions of
# metrics_query (a period makes a range read) and metrics_names (a namespace's names first, singular or plural); no other line changed.
# 12-29: the chat, floating and MCP tools' hashes and the investigation's first call are taken anew: the read tool
# applications joined the tools, and so did the subscription's chat and investigation hashes in fixtures/subscription_batch_before.json.
# 12-31: the hashes of what holds the description of timeline are taken anew (it tells the model what summary.read_at is);
# no other line changed, and so are those of test_cause_lean_note_paths.py and the recorded turns in tests/fixtures/.
V078 = {
    "chat messages ko": "f58f272b2c5111cd8a960b82fb0fa30b75b5d8f82029a0726542b90f9f5e803c",
    "chat messages en": "06dc6161f7c729621c6c0823f1e472d707f5967e89b45b91756521a3aab59bf9",
    "chat messages fr": "8ec8d61ea2c03de17a81c87ee1509984538dbf5bfacf12e6dd2db1b422b77a97",
    "chat tools": "048a8049490185746a20a48acb5db9691d7b08e74004de1efb193e6adfb9db58",
    "floating messages ko": "35d3e4e88aaa952ee1022803d219a89bc806e89b0e4b2ccd918db30e1008ae76",
    "floating messages en": "f5834bdbba2e214d44ca63e930641e8c0bf914083407b10c8c9e214380c4a04d",
    "floating messages fr": "3c53d47721cc63fc4b3a9a8d1b3eda0376456f142415f83338a0cc0304be1dbd",
    "floating tools": "4de3badd8bddb9d2a526a704e6f74643b55a0ee4a3a14413521f57cac3110b10",
    "chat second call": "ef0e98f3657d9cde1e1be4db71f31f88f0b9904199241ec09b0339e5a21cb300",
    "chat tool-server calls": "5d8da759a4d9aa10e638da55a396fda8b9dea31db8206d81ca9947db3e503c85",
    # Not d58cf599's, on purpose with no switch: the alert leaves out its generatorURL, the address of the server that
    # sent it, and keeps only the rule's expression (none in this alert). With "generatorURL": "" put back in the alert
    # view they are d58cf599's 7e132b9533a49709… and c0724a074ee83bca….
    "investigation first call": "fc687a893a347f6729f9d7def34d7d1e41f702c87f4f7f39df30137fb3389f0e",
    "investigation second call": "38f8b92066992393a12a3ecedd3a41e963158ab2b8b31bd7889b2da0031b6f7a",
    "investigation tool-server calls": "5d8da759a4d9aa10e638da55a396fda8b9dea31db8206d81ca9947db3e503c85",
    "mcp tools": "c236969db7a4bb925cfb3a9650f213f1f9284e8b38120bbb510f853befcd8575",
    "masked text": "051f6cbcc50fc1a044fbb9434df4c6ec67f93433421a1192fc255d5cd2efd5f7",
}


def _sha(value, sort_keys=False) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str, sort_keys=sort_keys)
    return hashlib.sha256(earlier(text).encode()).hexdigest()


# One round of tools the model asks for: the v0.7.9 arguments (timeline's view, resource_graph's calls, anomaly_rank)
# and two tools whose results v0.7.9 shapes (a LogQL metric query, a pod's log). tool-server is stood in by TOOL_ANSWERS.
ROUND = [
    ("timeline", {"namespace": "shop", "view": "changes", "since_time": "2026-11-15T00:00:00Z", "until_time": "2026-11-15T04:00:00Z"}),
    ("resource_graph", {"namespace": "shop", "include": ["calls"], "since": "1h", "since_time": "2026-11-15T03:00:00Z"}),
    ("anomaly_rank", {"namespace": "shop"}),
    ("logs_query", {"logql": "sum by (pod) (count_over_time({namespace=\"shop\"} |= \"error\" [5m]))", "namespace": "shop", "since": "1h", "step": 300}),
    ("k8s_get_pod_logs", {"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": 20}),
]
TOOL_ANSWERS = {
    "timeline": {"namespace": "shop", "summary": {"events_total": 2, "rollouts_total": 1}, "events": [
        {"type": "Warning", "reason": "BackOff", "object": "Pod/web-1", "message": "Back-off restarting failed container app",
         "first_timestamp": "2026-11-15T03:50:00Z", "last_timestamp": "2026-11-15T03:58:00Z", "count": 7}],
        "rollouts": [{"kind": "Deployment", "name": "web", "revision": 4, "created": "2026-11-15T03:40:00Z"}]},
    "resource_graph": {"summary": {"nodes": 2, "edges": 1}, "nodes": [{"id": "Deployment/web", "kind": "Deployment", "name": "web"},
                       {"id": "Service/web", "kind": "Service", "name": "web"}], "edges": [{"from": "Service/web", "to": "Deployment/web", "type": "selector"}]},
    "logs_query": {"resultType": "matrix", "result": [{"metric": {"pod": "web-1"}, "values": [[1763178000, "12"], [1763178300, "30"]]}],
                   "seriesTotal": 1, "effectiveQuery": "sum by (pod) (count_over_time({namespace=\"shop\"} |= \"error\" [5m]))"},
    "k8s_get_pod_logs": "2026-11-15T03:58:01Z ERROR java.lang.OutOfMemoryError: Java heap space\n2026-11-15T03:58:02Z INFO shutting down\n",
}


def _calls_chunk(calls):
    tcs = [SimpleNamespace(index=i, id=f"call_{i + 1}", function=SimpleNamespace(name=name, arguments=json.dumps(args)))
           for i, (name, args) in enumerate(calls)]
    delta = SimpleNamespace(content=None, tool_calls=tcs)
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


def _service(monkeypatch, create, asked):
    """A chat service over the real tool catalogue, dispatch and features gate; the model and tool-server stood in."""
    from app.services.ai import features
    from app.services.ai.intent import filter_tools_for_output_preference
    from app.services.ai.language import build_language_directive
    from app.services.ai.tool_dispatch import execute_function_with_context
    from app.services.ai.tools import get_tools_definition
    from app.services.tool_server_client import ToolServerClient

    async def cluster_features(k8s_client, cluster):
        return json.loads(json.dumps(V078_FEATURES))

    monkeypatch.setattr(features, "fetch_features", cluster_features)

    async def call_tool_server(name, args, approval_id=None, approval_token=None):
        asked.append([name, args])
        answer = TOOL_ANSWERS.get(name, {"status": "ok"})
        return answer if isinstance(answer, str) else json.dumps(answer)

    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="anthropic", user_role="admin", tier="default", cluster_name="self", token=None,
        k8s_service=SimpleNamespace(), client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=ToolServerClient(authorization="Bearer t"),
        _sanitize_history_content=lambda role, content: content, _build_language_directive=build_language_directive,
        _filter_tools_by_role=lambda tools: tools, _filter_tools_for_output_preference=filter_tools_for_output_preference,
        _is_tool_allowed=lambda name: True, _call_tool_server=call_tool_server,
    )
    service._get_tools_definition = lambda: get_tools_definition(service)
    service._execute_function_with_context = lambda name, args, ctx: execute_function_with_context(service, name, args, ctx)
    service.session_chat_stream = lambda **kw: streaming_session(service, **kw)
    return service


def streaming_session(service, **kw):
    from app.services.ai import streaming
    return streaming.session_chat_stream(service, **kw)


async def _chat_calls(monkeypatch, message, floating, round_=None, cc=None):
    """The model calls of one chat turn (the floating chat's with the page above): with round_, the model first asks for
    those tools, and the second call reads their results; with `cc` on a Claude subscription, whose stand-in keeps what
    Claude Code is asked. Returns the calls and what tool-server was asked."""
    from app.services.ai import features, streaming
    from app.services.floating_ai_service import FloatingAIService

    sent, asked = [], []
    replies = ([stream([_calls_chunk(round_)])] if round_ else []) + [stream([text_chunk("ok")])]

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            return SimpleNamespace(id=2)

        async def get_messages(self, sid):
            return [SimpleNamespace(role="user", content=message)]

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            pass

        async def update_session_title(self, sid, title):
            pass

    async def get_db_service():
        return DB()

    async def no_audit(**kw):
        return True

    async def audit_ready():
        return True, None

    async def no_budget(*a, **kw):
        return None

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", no_audit)
    monkeypatch.setattr("app.services.audit_writer.audit_ready", audit_ready)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)

    async def create(**kwargs):
        sent.append(json.loads(json.dumps({"messages": kwargs["messages"], "tools": kwargs.get("tools")}, default=str)))
        return replies.pop(0)

    service = _service(monkeypatch, create, asked)
    if cc is not None:
        service.provider, service.client.claude_code = "claude-code", cc
    actor = {"user_id": "u1", "email": "u1@example.com"}
    if floating:
        turn = FloatingAIService(service).session_chat_stream(session_id="s1", message=message, page_context=PAGE, cluster_name="self", audit_actor=actor)
    else:
        turn = streaming.session_chat_stream(service, "s1", message, audit_actor=actor)
    events = parsed([e async for e in turn])
    assert events[-1] == "[DONE]", events
    features.clear_cache()
    return sent, asked


async def _first_call(monkeypatch, message, floating):
    """The messages and tools of the first model call of one chat turn (the floating chat's with the page above)."""
    sent, _ = await _chat_calls(monkeypatch, message, floating)
    return sent[0]


async def _investigation_calls(monkeypatch, cc=None):
    """The first two model calls of an alert investigation (the second after ROUND) and what tool-server was asked; with
    `cc` on a Claude subscription, whose stand-in keeps what Claude Code is asked."""
    import dataclasses

    from app.services.investigation import runner
    from app.services.investigation import settings as inv_settings
    from tests.test_alert_investigation import FakeCompletions, completion, row, tool_call

    class AsSent(FakeCompletions):
        """Each call as it was sent: the runner goes on adding to the messages list it passed."""

        async def create(self, **kw):
            return await super().create(**json.loads(json.dumps(kw, default=str)))

    asked = []
    # anomaly_rank too: 0.7.8's investigator refuses it as a tool outside its read-only list
    completions = AsSent([completion(calls=[tool_call(f"c{i + 1}", n, a) for i, (n, a) in enumerate(ROUND)]),
                                   completion(content="## Summary\nok")])
    service = _service(monkeypatch, completions.create, asked)
    if cc is not None:
        service.provider, service.client.claude_code = "claude-code", cc

    async def token(c, cluster, ns):
        return "investigator-token"

    async def build(c, t, cluster):
        return service

    async def audit(**kw):
        return True

    async def audit_ready():
        return True, None

    monkeypatch.setattr(runner, "fetch_token", token)
    monkeypatch.setattr(runner, "build_service", build)
    monkeypatch.setattr(runner, "write_audit", audit)
    monkeypatch.setattr(runner, "audit_ready", audit_ready)
    alert = row(namespace="shop", labels={"alertname": "KubePodCrashLooping", "namespace": "shop", "pod": "web-1", "owner": "ann@example.com"},
                annotations={"summary": "web-1 restarts", "oncall": "010-1234-5678"})
    # the settings as the environment gives them, so a v0.7.9 setting that defaults to on changes what is pinned
    await runner.investigate(dataclasses.replace(inv_settings.load(), max_steps=3), alert)
    from app.services.ai import features
    features.clear_cache()
    calls = [{"messages": c["messages"], "tools": c.get("tools"), "max_tokens": c.get("max_tokens")} for c in completions.calls]
    return json.loads(json.dumps(calls, default=str)), asked


async def _what_the_model_reads(monkeypatch):
    from app import mcp_server
    from app.services import redact

    got = {}
    for floating, name in ((False, "chat"), (True, "floating")):
        for language, question in QUESTIONS.items():
            first = await _first_call(monkeypatch, question, floating)
            got[f"{name} messages {language}"] = _sha(first["messages"])
            got[f"{name} tools"] = _sha(first["tools"])
    sent, asked = await _chat_calls(monkeypatch, QUESTIONS["en"], False, ROUND)
    got["chat second call"] = _sha(sent[1]["messages"])
    got["chat tool-server calls"] = _sha(asked, sort_keys=True)  # dispatch builds the arguments from sets
    calls, asked = await _investigation_calls(monkeypatch)
    got["investigation first call"] = _sha(calls[0])
    got["investigation second call"] = _sha(calls[1]["messages"])
    got["investigation tool-server calls"] = _sha(asked, sort_keys=True)
    reads = mcp_server._read_tools()
    got["mcp tools"] = _sha([[name, tool.model_dump(mode="json")] for name, tool in reads.items()])
    got["masked text"] = _sha(redact.redact_text(MASKED, redact.from_env())[0])
    return got


@pytest.mark.asyncio
async def test_with_every_v079_switch_off_the_model_is_sent_what_v078_sent(monkeypatch):
    from app.services.ai import module_ai_tools

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    # A module besides console off too: its AI tools and the dashboards builder's rules are not sent (tests/test_dashboard_builder.py).
    for name in ("MODULES_ON", "MODULE_AI_TOOLS"):
        monkeypatch.delenv(name, raising=False)
    module_ai_tools.clear()
    monkeypatch.setenv("REDACTION_PII", "true")  # a 0.7.8 switch: the masking the model reads with it on
    got = await _what_the_model_reads(monkeypatch)
    assert got == V078


@pytest.mark.asyncio
async def test_with_only_the_investigations_switches_on_a_chat_is_sent_and_asks_what_v078_did(monkeypatch):
    """Alert investigations with each of their v0.7.9 steps on: a chat's round is v0.7.8's (its tools, its second call,
    what it asks tool-server)."""
    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("REDACTION_PII", "true")
    for name in ("ALERT_INVESTIGATION_ENABLED", "ALERT_INVESTIGATION_CHANGES_FIRST", "ALERT_INVESTIGATION_NARROW_FIRST",
                 "ALERT_INVESTIGATION_EVIDENCE_CHECK", "ALERT_INVESTIGATION_LEDGER", "ALERT_INVESTIGATION_VERDICT",
                 "ALERT_INVESTIGATION_RULES", "AI_RULE_CARDS_INVESTIGATIONS"):
        monkeypatch.setenv(name, "true")
    sent, asked = await _chat_calls(monkeypatch, QUESTIONS["en"], False, ROUND)
    got = {"chat tools": _sha(sent[0]["tools"]), "chat second call": _sha(sent[1]["messages"]),
           "chat tool-server calls": _sha(asked, sort_keys=True)}
    assert got == {name: V078[name] for name in got}


@pytest.mark.asyncio
async def test_with_every_switch_off_a_subscription_is_asked_what_it_was_before_the_subscription_batch(monkeypatch):
    """A Claude subscription's AI Chat (ROUND, then an answer that only says what it will read, which ai.askOnceMore asks
    about when on) and alert investigation (ROUND, then the report) with every switch off: what Claude Code and tool-server
    are asked, one run each, held to the commit before the subscription batch (fixtures/subscription_batch_before.json).
    Claude Code's turn limit of the chat's run is not in what its stand-in is asked: test_chat_attachments_subscription
    holds that byte, the one ai.providers.claudeCode.maxTurns' default changes."""
    from tests.test_ask_once_more_subscription import ANNOUNCE, held_to_before
    from tests.test_cause_mode_investigation_subscription import InvestigatorClaudeCode
    from tests.test_cause_mode_subscription import ClaudeCode

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("REDACTION_PII", "true")
    after_round = ClaudeCode([("", ROUND), (ANNOUNCE, [])], [(ANNOUNCE, [])])
    sent, chat_asked = await _chat_calls(monkeypatch, QUESTIONS["en"], False, cc=after_round)
    alone = ClaudeCode([(ANNOUNCE, [])], [(ANNOUNCE, [])])
    await _chat_calls(monkeypatch, QUESTIONS["ko"], False, cc=alone)
    investigation = InvestigatorClaudeCode([("", ROUND), ("## Summary\nok", [])], [("## Summary\nagain", [])])
    calls, investigation_asked = await _investigation_calls(monkeypatch, cc=investigation)
    assert sent == [] and calls == [] and len(after_round.requests) == len(alone.requests) == len(investigation.requests) == 1
    held_to_before("ag-6: every switch off on a subscription", {
        "chat": after_round.requests, "chat tool-server calls": chat_asked, "chat that read nothing": alone.requests,
        "investigation": investigation.requests, "investigation completions": investigation.completed,
        "investigation tool-server calls": investigation_asked,
    })
