"""ai.causeMode (AI_CAUSE_MODE, app/services/ai/cause_mode.py): which questions it takes, the axes each tool reads, the
tools it offers, the prompts without the lines that end the reading early, and the one note before an answer, in the
chat's loop and the investigator's, with stand-in model answers. Off, and for other questions, the turn is as before:
test_cause_mode_off.py."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai import cause_mode, prompts
from app.services.ai import tools as catalog
from app.services.ai.tool_turn import run_tool_turn
from app.services.investigation import prompt as inv_prompt
from tests.test_chat_turn_edges import parsed, stream, text_chunk

ALL_TOOLS = catalog.module_tools()
NAMES = {t["function"]["name"] for t in ALL_TOOLS}


def hypotheses(main, *entries) -> str:
    """An answer's hypotheses block (cause_ledger): "main" and each entry (id, state, resource, for, against, blocked)."""
    return "```hypotheses\n" + json.dumps({"main": main, "hypotheses": list(entries)}) + "\n```"

CAUSE_QUESTIONS = [
    # English
    "Why does app-1 in ns-1 keep restarting?",
    "app-1 keeps crashing, why?",
    "Why is the api slow since this morning?",
    "why are requests to svc-1 timing out",
    "What is the root cause of the 503s on app-1?",
    "What's wrong with ns-1?",
    "Something is wrong with app-1, can you take a look?",
    "Find the problems in namespace ns-1.",
    "Are there any issues in the cluster?",
    "Is ns-1 healthy?",
    "Investigate ns-1 and detect any anomalies.",
    "What caused the outage of app-1?",
    "Troubleshoot app-1 in ns-1.",
    "Why can't app-1 reach app-2?",
    "why is pod app-1-7d9 Pending",
    # Korean
    "ns-1 네임스페이스의 app-1이 왜 계속 재시작해?",
    "app-1이 왜 안 돼?",
    "app-1 응답이 왜 이렇게 느려?",
    "app-1 장애 원인 찾아줘",
    "ns-1에 문제 있어?",
    "클러스터에 문제 있는지 봐줘",
    "뭐가 문제야?",
    "app-1 이상한 거 있어?",
    "ns-1 정상인지 확인해 줘",
    "app-1이 계속 죽어. 왜?",
    "app-1 파드가 OOMKilled로 계속 재시작해. 왜 깨졌어?",  # "재시작해." says what it does, it asks for nothing
]
OTHER_QUESTIONS = [
    # English
    "List the pods in ns-1.",
    "Show me the logs of app-1.",
    "What is a Service?",
    "Why use Helm instead of plain manifests?",
    "How many pods are Pending?",
    "What does CrashLoopBackOff mean?",
    "Restart app-1 in ns-1.",
    "Why is app-1 failing? Restart it please.",
    "Scale app-1 to 3 replicas.",
    "Show app-1 as yaml",
    # Korean
    "ns-1 파드 목록 보여줘",
    "app-1 로그 보여줘",
    "왜 헬름을 써?",
    "CrashLoopBackOff가 뭐야?",
    "Pending 파드 몇 개야?",
    "app-1 재시작해 줘",
    "app-1이 왜 죽는지 보고 재시작해 줘",
    "app-1 이미지를 바꿔 줘",
    "",
]

# The lines (and their words with other switches) that end the reading early, none of which a cause question reads.
EARLY_STOP = (
    "보통 1~3회면", "거기 나온 객체만", "검색을 멈추고", "하나의 소스로 원인 파악이 되면 바로 분석", "로그를 받았으면 바로 분석",
    "로그를 받아 바로 분석", "이미 필요한 정보를 확보했으면", "analyse from the one source", "Minimum response length",
    "(최우선 규칙",
)
PROMPT_SWITCHES = ("AI_TIMELINE_CHANGES", "AI_TIMELINE_CHANGES_MORE", "ANOMALY_RANK_ENABLED", "CALL_GRAPH_ENABLED",
                   "NODE_NEIGHBORS_ENABLED", "AI_CAUSE_QUESTIONS", "AI_FAULT_ONSET", "AI_CAUSE_NAMING", "AI_QUIET_CHANGES",
                   "AI_EDGE_GAP", "AI_CAUSE_DISCOVERY", "AI_SERVICE_KNOWLEDGE")


@pytest.mark.parametrize("question", CAUSE_QUESTIONS)
def test_a_cause_question_is_taken(question):
    assert cause_mode.is_cause_question(question)


@pytest.mark.parametrize("question", OTHER_QUESTIONS)
def test_another_question_is_not(question):
    assert not cause_mode.is_cause_question(question)


def test_the_switch_reads_the_one_rule(monkeypatch):
    for value, want in (("true", True), ("ON", True), (" 1 ", True), ("false", False), ("", False)):
        monkeypatch.setenv("AI_CAUSE_MODE", value)
        assert cause_mode.on() is want
    monkeypatch.delenv("AI_CAUSE_MODE")
    assert not cause_mode.on()


# --- axes ---------------------------------------------------------------------------------------------------------


def test_every_tool_of_the_catalogue_has_its_axes():
    """A new tool fails here until TOOL_AXES says what a call of it reads (Reads() for none)."""
    assert set(cause_mode.TOOL_AXES) == NAMES


def test_the_names_the_mode_uses_are_tools_and_axes():
    assert set(cause_mode.TOOL_ORDER) <= NAMES
    assert len(set(cause_mode.TOOL_ORDER)) == len(cause_mode.TOOL_ORDER)
    assert {t for tools in cause_mode.SUGGEST.values() for t in tools} <= NAMES
    assert set(cause_mode.SUGGEST) == set(cause_mode.DESCRIBE) == set(cause_mode.AXES)
    assert {a for r in cause_mode.TOOL_AXES.values() for a in r.axes} <= set(cause_mode.AXES)


@pytest.mark.parametrize("name, args, axes", [
    ("k8s_get_resources", {"resource_type": "networkpolicies", "namespace": "ns-1"}, {"network_policy"}),
    ("k8s_get_resources", {"resource_type": "pods,svc"}, {"workload_state", "service"}),
    ("k8s_describe_resource", {"resource_type": "deployment.apps", "resource_name": "app-1"}, {"workload_state"}),
    ("k8s_get_resource_yaml", {"resource_type": "deployment", "resource_name": "app-1"}, {"workload_state", "config"}),
    ("k8s_get_resource_yaml", {"resource_type": "configmap", "resource_name": "coredns", "namespace": "kube-system"}, {"config", "dns"}),
    ("k8s_get_pod_logs", {"pod_name": "coredns-5d78c9869d-abcde", "namespace": "kube-system"}, {"logs", "dns"}),
    ("k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k", "namespace": "ns-1"}, {"logs"}),
    ("k8s_jq_query", {"resource_type": "validatingwebhookconfigurations", "jq": ".items[].metadata.name"}, {"admission"}),
    ("k8s_get_events", {"namespace": "ns-1"}, {"workload_state"}),
    ("k8s_get_events", {"kind": "Node", "name": "node-1"}, {"workload_state", "scheduling"}),
    ("timeline", {"namespace": "ns-1", "view": "changes"}, {"changes"}),
    ("timeline", {"namespace": "ns-1"}, {"changes", "workload_state"}),
    ("network_policy_check", {"src": "pod/ns-1/app-1", "dst": "service/ns-1/app-2"}, {"network_policy"}),
    ("get_node_metrics", {}, {"resources", "scheduling"}),
    ("k8s_find_resource", {"query": "coredns"}, set()),
    ("k8s_delete_resource", {"resource_type": "pods", "resource_name": "app-1"}, set()),
    ("no_such_tool", {"resource_type": "pods"}, set()),
])
def test_the_axes_of_a_call(name, args, axes):
    assert cause_mode.axes_of(name, args) == axes


def test_what_a_tool_can_read_holds_what_its_calls_read():
    for name, args, _axes in test_the_axes_of_a_call.pytestmark[0].args[1]:
        assert cause_mode.axes_of(name, args) <= cause_mode.can_read(name)


# --- tools --------------------------------------------------------------------------------------------------------


def test_at_most_the_limit_of_tools_is_offered_and_no_write():
    picked = cause_mode.pick_tools(ALL_TOOLS)
    names = [cause_mode.tool_name(t) for t in picked]
    assert len(names) == cause_mode.TOOL_LIMIT == 24
    # the alerts, the rules, the trace metrics and the inbox are offered where the store is on (AI fix 1, P-2)
    assert {"alerts_list", "prometheus_rules", "traces_metrics"} <= set(names)
    assert names == [n for n in (t["function"]["name"] for t in ALL_TOOLS) if n in names]  # the catalogue's order
    assert not set(names) & {t["function"]["name"] for t in catalog.module_tools("writes", "previews", "actions")}
    assert {"issues", "k8s_get_pod_logs", "timeline", "network_policy_check", "k8s_check_service_connectivity"} <= set(names)


def test_the_four_alert_and_trace_metric_tools_come_after_traces_compare_and_the_next_tool_fills_a_missing_one():
    order = cause_mode.TOOL_ORDER
    at = order.index("traces_compare")
    assert order[at + 1:at + 5] == ("alerts_list", "prometheus_rules", "traces_metrics", "alerts_inbox")
    names = {cause_mode.tool_name(t) for t in cause_mode.pick_tools(ALL_TOOLS)}
    assert {"alerts_list", "prometheus_rules", "traces_metrics"} <= names
    # a store that is off leaves its tools out of what is offered: the next tool in the order takes the place
    without = [t for t in ALL_TOOLS if cause_mode.tool_name(t) not in ("alerts_list", "alerts_inbox", "traces_metrics")]
    got = {cause_mode.tool_name(t) for t in cause_mode.pick_tools(without)}
    assert len(got) == cause_mode.TOOL_LIMIT and "prometheus_rules" in got and not got & {"alerts_list", "traces_metrics"}


def test_fewer_tools_are_all_offered_and_first_comes_first():
    few = [t for t in ALL_TOOLS if t["function"]["name"] in ("k8s_get_resources", "prometheus_rules", "hygiene")]
    assert [cause_mode.tool_name(t) for t in cause_mode.pick_tools(few)] == ["k8s_get_resources", "prometheus_rules"]
    many = cause_mode.pick_tools(ALL_TOOLS, first=("prometheus_rules",))
    assert "prometheus_rules" in {cause_mode.tool_name(t) for t in many} and len(many) == 24


# TOOL_ORDER before traces_search and traces_get moved up.
ORDER_BEFORE = (
    "issues", "anomaly_rank", "k8s_describe_resource", "k8s_get_pod_logs", "k8s_get_events", "k8s_get_resources", "timeline",
    "k8s_get_resource_yaml", "k8s_find_resource", "k8s_check_service_connectivity", "network_policy_check", "resource_graph",
    "get_pod_metrics", "get_node_metrics", "prometheus_query", "logsearch", "traces_compare", "alerts_list", "prometheus_rules",
    "traces_metrics", "alerts_inbox", "helm_read", "k8s_jq_query",
    "loki_query", "traces_get", "network_policy_effective", "gitops_status", "prometheus_metrics",
    "loki_patterns", "traces_search", "network_drops", "network_flows", "policy_reports", "nodes_stats_summary", "nodes_log",
    "k8s_count", "storage_summary", "prometheus_labels", "loki_labels", "traces_tags",
    "logfiles", "k8s_tabular_query", "limit_range_violations", "k8s_explain", "get_cluster_overview", "network_top_flows",
    "pod_rbac", "can_i", "k8s_get_cluster_configuration", "k8s_get_available_api_resources",
)


def test_the_trace_search_and_read_are_offered_where_there_are_trace_tools(monkeypatch):
    names = {cause_mode.tool_name(t) for t in cause_mode.pick_tools(ALL_TOOLS)}
    assert {"traces_search", "traces_get"} <= names and len(names) == 24

    without = [t for t in ALL_TOOLS if not t["function"]["name"].startswith("traces_")]
    offers = [
        without,
        [t for t in without if not t["function"]["name"].startswith("prometheus_")],
        [t for t in without if t["function"]["name"] not in ("anomaly_rank", "logsearch", "loki_query", "resource_graph")],
        without[::2],
        without[:12],
    ]
    now = [[cause_mode.tool_name(t) for t in cause_mode.pick_tools(o)] for o in offers]
    assert set(ORDER_BEFORE) == set(cause_mode.TOOL_ORDER) and len(ORDER_BEFORE) == len(cause_mode.TOOL_ORDER)
    monkeypatch.setattr(cause_mode, "TOOL_ORDER", ORDER_BEFORE)
    assert [[cause_mode.tool_name(t) for t in cause_mode.pick_tools(o)] for o in offers] == now


def test_the_find_tool_says_to_go_on():
    (find,) = [t for t in cause_mode.pick_tools(ALL_TOOLS) if cause_mode.tool_name(t) == "k8s_find_resource"]
    described = find["function"]["description"]
    assert cause_mode.FIND_ONCE in described and catalog.FIND_ONCE not in described and "say so and ask" not in described
    # the catalogue's own definition is left as it was
    (own,) = [t for t in ALL_TOOLS if t["function"]["name"] == "k8s_find_resource"]
    assert catalog.FIND_ONCE in own["function"]["description"]


# --- prompts ------------------------------------------------------------------------------------------------------


def _switch_sets():
    yield ()
    for name in PROMPT_SWITCHES:
        yield (name,)
    yield PROMPT_SWITCHES


@pytest.mark.parametrize("on", list(_switch_sets()), ids=lambda on: "+".join(on) or "none")
def test_the_lines_that_end_early_are_gone_in_the_mode_and_there_without_it(monkeypatch, on):
    for name in PROMPT_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    for name in on:
        monkeypatch.setenv(name, "true")
    offered = {cause_mode.tool_name(t) for t in cause_mode.pick_tools(ALL_TOOLS)}
    text = prompts.cause_mode_message(offered)
    assert [s for s in EARLY_STOP if s in text] == []
    assert text.count(cause_mode.CHAT_SECTION) == 1
    assert text.index(cause_mode.CHAT_SECTION) < text.index("### 효율적 도구 사용")
    assert "## 구조화된 출력 형식" not in text and "# Critical Rules" in text
    plain = prompts.system_message()
    for start, end in (("### 정보 수집 도구", "## 도구 사용 원칙"), ("# Available Tools (kubectl equivalent)", "# Example Workflow")):
        listed = plain[plain.index(start):plain.index(end)].split("\n")
        for line in listed:  # a line about tools none of which is offered is left out, the others are kept
            named = prompts.listed_tools(line) & NAMES
            assert (line in text.split("\n")) == (not named or bool(named & offered)), line
    if not on:  # the same prompt without the mode holds them
        assert [s for s in ("보통 1~3회면", "거기 나온 객체만", "검색을 멈추고", "하나의 소스로 원인 파악이 되면 바로 분석") if s not in plain] == []


def test_each_line_the_mode_changes_is_found_in_the_prompt():
    lines = prompts.SYSTEM_MESSAGE.split("\n")
    for start in (*prompts.CAUSE_MODE_DROPPED[:2], *prompts.CAUSE_MODE_DROPPED[3:], *prompts.CAUSE_MODE_LINES):
        if start == "2. **When you find a problem**":
            assert prompts.DISCOVERY_FOUND_RULE.startswith(start)
            continue
        assert len([line for line in lines if line.startswith(start)]) == 1, start
    assert prompts.CAUSE_QUESTION_LINES[prompts._LOGS_RULE].startswith(prompts.CAUSE_MODE_DROPPED[2])


def test_the_tool_list_lines_name_their_tools():
    assert prompts.listed_tools("- `prometheus_metrics` · `prometheus_labels`: 지표 이름 — `network_policy_check`") == \
        {"prometheus_metrics", "prometheus_labels"}
    assert prompts.listed_tools("- `issues(namespace, severity)` - What is failing right now: pods") == {"issues"}
    assert prompts.listed_tools("- `hygiene`(Admin): 클러스터 위생") == {"hygiene"}
    assert prompts.listed_tools("1. Which namespace? `k8s_find_resource`") == set()


@pytest.mark.parametrize("kw", [{}, {"rules": True}, {"verdict": True, "go_on": True}, {"rules": True, "fault_onset": True, "call_paths": True}])
def test_an_investigations_prompt_in_the_mode(kw):
    base = dict(cluster="c1", namespace="ns-1", language="en", **kw)
    on, off = inv_prompt.system_prompt(**base, cause_mode=True), inv_prompt.system_prompt(**base, cause_mode=False)
    assert off == inv_prompt.system_prompt(**base)
    for line in ("Use a few targeted tool calls", "When you know enough, stop calling tools", "stop looking"):
        assert line not in on
    assert "Use a few targeted tool calls" in off and "When you know enough, stop calling tools" in off
    assert cause_mode.INVESTIGATION_RULES in on and cause_mode.INVESTIGATION_DONE in on and "go on without that name" in on


# --- the note -----------------------------------------------------------------------------------------------------


def _turn(*names, report=False):
    return cause_mode.Turn(offered=frozenset(names), report=report)


def test_unread_axes_give_one_note_and_no_second():
    turn = _turn("k8s_get_pod_logs", "timeline", "network_policy_check")
    turn.called("k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"}, ok=True, step=1)
    note = turn.note_before_answer(steps_left=5)
    assert note is not None and turn.noted
    assert "what changed recently (timeline)" in note and "NetworkPolicies (network_policy_check)" in note
    assert "cluster DNS" in note and "logs (" not in note
    assert note.startswith("The answer above was not shown to the user.")
    assert turn.note_before_answer(steps_left=5) is None
    # timeline reads events too, so the workload's state is one of its axes
    assert turn.record() == {"read": ["logs"], "tried": [], "unread": ["workload_state", "changes", "network_policy", "dns"],
                             "noted": True}


def test_every_axis_read_gives_no_note():
    turn = _turn("k8s_get_pod_logs", "timeline")
    turn.called("timeline", {"view": "changes"}, ok=True, step=1)
    turn.called("k8s_get_pod_logs", {"pod_name": "coredns-7d9f8-x2x4k", "namespace": "kube-system"}, ok=True, step=1)
    turn.called("timeline", {}, ok=True, step=2)
    assert turn.unread() == [] and turn.note_before_answer(steps_left=5) is None
    assert turn.record() == {"read": ["workload_state", "logs", "changes", "dns"], "tried": [], "unread": [], "noted": False}


def test_failing_tools_give_no_note():
    turn = _turn("k8s_get_pod_logs", "timeline")
    turn.called("timeline", {"view": "changes"}, ok=True, step=1)
    turn.called("k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"}, ok=False, step=2)
    assert turn.failing() and turn.note_before_answer(steps_left=5) is None
    assert turn.record()["tried"] == ["logs"]
    turn.called("timeline", {}, ok=True, step=3)  # a round with an answer
    assert not turn.failing()


def test_no_note_without_two_model_calls_left():
    turn = _turn("k8s_get_pod_logs")
    assert turn.note_before_answer(steps_left=1) is None and not turn.noted
    assert turn.note_before_answer(steps_left=2) is not None


def test_an_answered_result():
    assert cause_mode.answered("pod-1 Running")
    assert cause_mode.answered('{"items": []}')
    assert not cause_mode.answered('{"error": "forbidden"}')
    assert not cause_mode.answered('{"status": "not_permitted", "message": "no"}')
    assert cause_mode.answered('{"status": "not_found", "similar": []}')  # an answer: nothing of that name


def test_the_usage_keeps_the_axes_only_in_the_mode():
    assert cause_mode.with_axes({"prompt_tokens": 1}, None) == {"prompt_tokens": 1}
    assert cause_mode.with_axes(None, None) is None
    turn = _turn("timeline")
    assert cause_mode.with_axes(None, turn) == {"cause_axes": turn.record(), "cause_checks": turn.record_checks()}
    assert turn.record_checks() == {"noted": [], "kept": [], "notes": 0}


# --- the chat's loop ----------------------------------------------------------------------------------------------


def _tool_chunk(cid, name, args):
    fn = SimpleNamespace(name=name, arguments=json.dumps(args))
    delta = SimpleNamespace(content=None, tool_calls=[SimpleNamespace(index=0, id=cid, function=fn)])
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


async def chat(monkeypatch, question, replies, answers, offered=("k8s_get_pod_logs", "timeline")):
    """One AI Chat turn with the mode on: the model's replies stood in, each tool answering from `answers`."""
    from app.services.ai import streaming

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    saved, sent = [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append({"role": role, "content": content, **kw})

        async def get_messages(self, sid):
            return [SimpleNamespace(role="user", content=question)]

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

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", no_audit)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    replies = list(replies)

    async def create(**kwargs):
        sent.append(json.loads(json.dumps({"messages": kwargs["messages"], "tools": kwargs.get("tools")}, default=str)))
        return stream(replies.pop(0))

    async def execute(tool, tool_args, ctx):
        return json.dumps(answers[tool])

    tools = [t for t in ALL_TOOLS if t["function"]["name"] in offered]
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="anthropic", user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
    )
    events = parsed([e async for e in streaming.session_chat_stream(service, "s1", question)])
    assert events[-1] == "[DONE]", events
    assert not replies, "every stand-in answer was asked for"
    shown = "".join(e.get("content", "") for e in events if isinstance(e, dict))
    return shown, saved, sent


def _notes(sent):
    return [m["content"] for m in sent[-1]["messages"] if m["role"] == "user" and "Before you answer:" in m["content"]]


@pytest.mark.asyncio
async def test_the_chat_gives_one_note_and_the_first_answer_is_not_shown(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, "Why does app-1 in ns-1 keep restarting?", [
        [text_chunk("Let me look."), _tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k", "namespace": "ns-1"})],
        [text_chunk("It runs out of memory.")],  # the draft: logs only
        [_tool_chunk("c2", "timeline", {"namespace": "ns-1", "view": "changes"})],
        [text_chunk("The limit was lowered at 10:02; it runs out of memory since.")],
    ], {"k8s_get_pod_logs": "OOM at 10:03", "timeline": {"changes": []}})
    assert "Let me look." in shown and "It runs out of memory." not in shown
    assert shown.endswith("The limit was lowered at 10:02; it runs out of memory since.")
    assert len(_notes(sent)) == 1 and "what changed recently (timeline)" in _notes(sent)[0]
    assert sent[0]["messages"][0]["content"] == prompts.cause_mode_message({"k8s_get_pod_logs", "timeline"})
    (answer,) = [m for m in saved if m["role"] == "assistant"]
    assert "It runs out of memory." not in answer["content"]
    assert answer["usage"]["cause_axes"] == {"read": ["logs", "changes"], "tried": [], "unread": ["workload_state", "dns"],
                                             "noted": True}


@pytest.mark.asyncio
async def test_the_chat_with_every_axis_read_gives_no_note(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, "app-1이 왜 계속 죽어?", [
        [_tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "coredns-7d9f8-x2x4k", "namespace": "kube-system"})],
        [_tool_chunk("c2", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k", "namespace": "default"})],  # the symptom's own log
        [text_chunk("DNS answers nothing.\n\n" + hypotheses(  # closed, nothing ruled out: no hypotheses' line
            "h1", {"id": "h1", "state": "cause", "resource": "Deployment/kube-system/coredns", "for": [1]},
            {"id": "h2", "state": "symptom", "resource": "Deployment/app-1", "for": [2]}))],
    ], {"k8s_get_pod_logs": "no upstream"}, offered=("k8s_get_pod_logs",))
    assert shown == "DNS answers nothing." and _notes(sent) == [] and len(sent) == 3
    (answer,) = [m for m in saved if m["role"] == "assistant"]
    assert answer["usage"]["cause_axes"] == {"read": ["logs", "dns"], "tried": [], "unread": [], "noted": False}


@pytest.mark.asyncio
async def test_the_chat_with_failing_tools_gives_no_note(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, "Why is app-1 down?", [
        [_tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"})],
        [text_chunk("The logs could not be read.")],
    ], {"k8s_get_pod_logs": {"error": "forbidden"}})
    assert shown == "The logs could not be read." and _notes(sent) == [] and len(sent) == 2
    (answer,) = [m for m in saved if m["role"] == "assistant"]
    assert answer["usage"]["cause_axes"]["tried"] == ["logs"] and not answer["usage"]["cause_axes"]["noted"]


@pytest.mark.asyncio
async def test_the_chat_takes_another_question_as_before(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, "Show me the logs of app-1.", [
        [_tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"})],
        [text_chunk("Here they are.")],
    ], {"k8s_get_pod_logs": "ok"})
    assert sent[0]["messages"][0]["content"] == prompts.system_message() and _notes(sent) == []
    (answer,) = [m for m in saved if m["role"] == "assistant"]
    assert answer.get("usage") == {"cluster": "self"}  # nothing of the mode's: only the cluster the answer read


# --- the investigator's loop --------------------------------------------------------------------------------------


def _completion(content="", calls=None):
    msg = SimpleNamespace(content=content, tool_calls=calls)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason="stop")], usage=None)


def _call(cid, name, args):
    return SimpleNamespace(id=cid, function=SimpleNamespace(name=name, arguments=json.dumps(args)))


async def _investigator_turn(replies, results, max_steps=6):
    sent = []
    replies = list(replies)

    async def create(**kw):
        sent.append(json.loads(json.dumps(kw["messages"], default=str)))
        return replies.pop(0)

    service = SimpleNamespace(provider="openai", model="m", client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))))
    cause = cause_mode.Turn(offered=frozenset({"k8s_get_pod_logs", "timeline"}), report=True)

    async def run_tool(name, args, step):
        ok = not isinstance(results[name], dict)
        cause.called(name, args, ok=ok, step=step)
        return json.dumps(results[name])

    tools = [t for t in ALL_TOOLS if t["function"]["name"] in cause.offered]
    turn = await run_tool_turn(service, [{"role": "system", "content": "s"}, {"role": "user", "content": "alert"}], tools, run_tool,
                               max_steps=max_steps, final_message="Write the report now.", remaining=lambda: 60.0, cause=cause)
    assert not replies
    return turn, cause, sent


@pytest.mark.asyncio
async def test_the_investigator_gives_one_note_and_keeps_the_later_report():
    turn, cause, sent = await _investigator_turn([
        _completion(calls=[_call("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"})]),
        _completion("## Summary\nfirst"),
        _completion(calls=[_call("c2", "timeline", {"view": "changes"})]),
        _completion("## Summary\nsecond"),
    ], {"k8s_get_pod_logs": "OOM", "timeline": "[]"})
    assert turn.answer == "## Summary\nsecond" and turn.steps == 4
    notes = [m for m in sent[-1] if m["role"] == "user" and "Before you answer:" in m["content"]]
    assert len(notes) == 1 and notes[0]["content"].startswith("The report above was not kept.")
    assert cause.record() == {"read": ["logs", "changes"], "tried": [], "unread": ["workload_state", "dns"], "noted": True}


@pytest.mark.asyncio
async def test_the_investigator_with_failing_tools_or_no_steps_left_reports_at_once():
    turn, cause, _ = await _investigator_turn([
        _completion(calls=[_call("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"})]),
        _completion("## Summary\nno logs"),
    ], {"k8s_get_pod_logs": {"error": "forbidden"}})
    assert turn.answer == "## Summary\nno logs" and not cause.noted
    turn, cause, _ = await _investigator_turn([_completion("## Summary\nat once")], {}, max_steps=2)
    assert turn.answer == "## Summary\nat once" and not cause.noted


@pytest.mark.asyncio
async def test_an_investigation_runs_in_the_mode(monkeypatch):
    """The runner: at most 20 tools, the mode's prompt, one note, and the axes in the result."""
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row, tool_call

    class AllTools(FakeService):
        def _get_tools_definition(self):
            return ALL_TOOLS

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = AllTools([
        completion(calls=[tool_call("c1", "k8s_get_resources", {"resource_type": "pods", "namespace": "apps"})]),
        completion(content="## Summary\nfirst"),
        completion(calls=[tool_call("c2", "timeline", {"namespace": "apps", "view": "changes"})]),
        completion(content="## Summary\nsecond"),
        completion(content="## Summary\nsecond again"),  # the rca block's second ask
    ])
    install_loop(monkeypatch, service, [])
    out = await runner.investigate(cfg(max_steps=6, cause_mode=True, ledger=True), row())
    first = service.completions.calls[0]
    assert len(first["tools"]) <= cause_mode.TOOL_LIMIT and first["tools"][0]["function"]["name"] in cause_mode.TOOL_ORDER
    assert cause_mode.INVESTIGATION_RULES in first["messages"][0]["content"]
    notes = [m for m in service.completions.calls[3]["messages"] if m["role"] == "user" and "Before you answer:" in m["content"]]
    assert len(notes) == 1
    assert "second" in out["report"] and "first" not in out["report"]
    axes = out["result"]["cause_axes"]
    assert axes["noted"] and {"workload_state", "changes"} <= set(axes["read"])


@pytest.mark.parametrize("question, alerts", [
    ("why didn't the alert reach anyone?", True), ("why was the alert silenced?", True), ("why is Alertmanager muting it?", True),
    ("is the alert inhibited, and why?", True), ("알림이 안 와요 왜?", True), ("왜 알람이 안 울려?", True), ("경보가 왜 사라졌어?", True),
    ("무음이 왜 걸려 있어?", True), ("왜 억제됐어?", True),
    # an alert asked about without the word: it fires, or it rang or did not
    ("HighErrorRate is firing, why did nothing reach Slack?", True), ("why did HighErrorRate not fire?", True),
    ("HighErrorRate가 firing인데 왜 슬랙으로 안 왔어?", True), ("HighErrorRate가 왜 안 울렸어?", True), ("왜 HighErrorRate가 안 울려?", True),
    ("서울리전 파드가 왜 죽어?", False), ("두 설정이 왜 안 어울려?", False), ("둘이 왜 안 어울릴까?", False),
    ("HighErrorRate가 왜 안 울립니까?", True), ("이 룰은 왜 안 울릴까?", True), ("노티가 왜 안 와?", True), ("얼러트가 왜 안 와?", True),
    ("why does the firewall pod crash?", False),
    ("why does the api pod crash?", False), ("왜 HTTPRoute가 404를 내?", False), ("why is the otel receiver failing?", False),
    ("왜 web 파드가 재시작해?", False),
    # known and kept: a name that holds the word matches (the two tools take the place of two others, the mode stays), and a
    # question about being paged, with none of the words, does not
    ("alert-service keeps crashing, why?", True), ("why was nothing paged when api went down?", False),
])
def test_alert_topic_words(question, alerts):
    assert cause_mode.asks_about_alerts(question) is alerts


def test_an_alert_question_takes_the_two_alert_tools_before_the_others(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_ALERT_ROUTING", "true")
    monkeypatch.setattr(cause_mode, "TOOL_LIMIT", 2)  # the limit leaves room for the first two picked
    tools = catalog.offer_alert_routing(catalog.module_tools())

    def offered(question):
        return {cause_mode.tool_name(t) for t in cause_mode.chat_turn(question, tools).tools}

    assert {"prometheus_rules", "alerts_list"} <= offered("why didn't the alert reach anyone?")
    assert not {"prometheus_rules", "alerts_list"} & offered("why does the api pod crash?")


def test_an_alert_config_cause_raises_no_object_check(monkeypatch):
    reading = {"explain": {"matches": [{"path": ["(root)"], "receiver": "none"}], "inhibit": [{"name": "rule-1"}]}}
    cs = [cause_mode.cause_verify.Call(1, "alerts_list", {"routing": True, "alertname": "X"}, True, json.dumps(reading))]
    text = "## Root cause\nAn inhibit rule hides the alert; no object fails.\n\n```rca\n" + json.dumps(
        {"no_fault": False, "causes": [{"resource": "AlertmanagerConfig/monitoring/main", "kind": "config", "started_at": None,
                                        "evidence": [1]}], "path": ["AlertmanagerConfig/monitoring/main"], "ruled_out": []}) + "\n```"
    # the tools the chat is really offered for an alert question: twenty, with the log tools whose checks run
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_ALERT_ROUTING", "true")
    turn = cause_mode.chat_turn("why didn't the alert reach anyone?", catalog.offer_alert_routing(catalog.module_tools()))
    offered = [cause_mode.tool_name(t) for t in turn.tools]
    assert len(offered) == cause_mode.TOOL_LIMIT and {"alerts_list", "prometheus_rules"} <= set(offered)
    assert cause_mode.cause_verify.check(text, cs, offered=offered) == []
    assert cause_mode.cause_verify.check("The alert is inhibited by rule-1.", cs, offered=offered) == []


def test_the_investigation_turn_is_the_same_with_routing(monkeypatch):
    def names():
        return [cause_mode.tool_name(t) for t in cause_mode.investigation_turn(catalog.module_tools()).tools]

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.delenv("AI_CAUSE_TRACE_FIRST", raising=False)  # the shell's value would change the two sides alike or not
    monkeypatch.delenv("AI_ALERT_ROUTING", raising=False)
    off = names()
    monkeypatch.setenv("AI_ALERT_ROUTING", "true")
    on = [cause_mode.tool_name(t) for t in cause_mode.investigation_turn(catalog.offer_alert_routing(catalog.module_tools())).tools]
    assert on == off
