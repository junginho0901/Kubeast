"""ai.causeTraceFirst (AI_CAUSE_TRACE_FIRST, nothing without ai.causeMode): the rule that asks for the requests before the
objects, and traces_tags inside the mode's tool limit (app/services/ai/trace_first.py). Off, the prompt and the tools are
what they were. No model call, no cluster."""
import pytest

from app.services.ai import cause_mode, trace_first
from app.services.ai import tools as catalog
from tests.test_cause_mode import ALL_TOOLS

QUESTION = "Why is ordering-api failing?"
TRACE_TOOLS = {"traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare"}


@pytest.fixture(autouse=True)
def switches(monkeypatch):
    for name in ("AI_CAUSE_MODE", "AI_CAUSE_TRACE_FIRST"):
        monkeypatch.delenv(name, raising=False)


def names(tools):
    return [t["function"]["name"] for t in tools]


def without(tools, dropped):
    return [t for t in tools if t["function"]["name"] not in dropped]


@pytest.mark.parametrize("flag, mode, on", [("true", "true", True), ("true", "false", False), ("false", "true", False),
                                            ("", "true", False)])
def test_on_only_beside_the_cause_mode(monkeypatch, flag, mode, on):
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", flag)
    monkeypatch.setenv("AI_CAUSE_MODE", mode)
    assert trace_first.on() is on


def test_the_rule_is_written_only_where_a_trace_search_is_offered(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    assert trace_first.rule_for({"traces_search", "issues"}) == trace_first.RULE
    assert trace_first.rule_for({"issues", "k8s_get_pod_logs"}) == ""


def test_off_the_prompt_and_the_tools_are_as_before(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    before = cause_mode.chat_turn(QUESTION, ALL_TOOLS)
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "false")
    off = cause_mode.chat_turn(QUESTION, ALL_TOOLS)
    assert off.prompt == before.prompt and names(off.tools) == names(before.tools)
    assert trace_first.RULE not in off.prompt


def test_on_the_rule_follows_the_mode_rules_and_traces_tags_is_offered(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.chat_turn(QUESTION, ALL_TOOLS)
    assert "traces_tags" not in names(off.tools) and len(off.tools) == cause_mode.TOOL_LIMIT
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    on = cause_mode.chat_turn(QUESTION, ALL_TOOLS)
    assert trace_first.RULE in on.prompt and trace_first.RULE not in off.prompt
    assert on.prompt.index(cause_mode.RULES) + len(cause_mode.RULES) == on.prompt.index(trace_first.RULE)
    assert "traces_tags" in names(on.tools) and len(on.tools) == cause_mode.TOOL_LIMIT


def test_without_a_trace_store_nothing_shows(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    tools = without(ALL_TOOLS, TRACE_TOOLS)
    off = cause_mode.chat_turn(QUESTION, tools)
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    on = cause_mode.chat_turn(QUESTION, tools)
    assert on.prompt == off.prompt and names(on.tools) == names(off.tools)
    assert not TRACE_TOOLS & set(names(on.tools)) and trace_first.RULE not in on.prompt


@pytest.mark.parametrize("written, put_right", [
    ('{ resource.service.name = "a" && status = error }', '{ resource.service.name = "a" && status = error }'),
    ("service.name == 'cart' && status = \"error\"", '{ resource.service.name = "cart" && status = error }'),
    ('{ .service.name = "a" }', '{ .service.name = "a" }'),
    ('{ name = "x == y" }', '{ name = "x == y" }'),
    ('{ resource.service.name = "a" } | rate()', '{ resource.service.name = "a" } | rate()'),
    ("rate()", "rate()"),
    # a single quote inside a double-quoted string stays, whatever else is in the query
    ('{ name = "can\'t reach \'db\'" }', '{ name = "can\'t reach \'db\'" }'),
    ('name = "can\'t reach \'db\'"', '{ name = "can\'t reach \'db\'" }'),
    ("{ name = 'db' && message = \"it's down\" }", '{ name = "db" && message = "it\'s down" }'),
    # status = "error" is the status only when nothing dotted stands before it
    ('{ span.payment.status = "error" }', '{ span.payment.status = "error" }'),
    ('{ span.payment.status = "error" && status = "error" }', '{ span.payment.status = "error" && status = error }'),
    ('{ status = "error" }', '{ status = error }'),
    ('{ name = "status = \\"error\\"" }', '{ name = "status = \\"error\\"" }'),
    # braces are never added to a query that has a | or || outside its strings
    ('resource.service.name = "a" || resource.service.name = "b"', 'resource.service.name = "a" || resource.service.name = "b"'),
    ('{ resource.service.name = "a" } || { resource.service.name = "b" }', '{ resource.service.name = "a" } || { resource.service.name = "b" }'),
    ('name = "a||b"', '{ name = "a||b" }'),
])
def test_tidy_puts_common_slips_right_and_leaves_the_rest(written, put_right):
    assert trace_first.tidy(written) == put_right


def test_an_investigation_picks_the_same_way(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert "traces_tags" not in names(cause_mode.investigation_turn(ALL_TOOLS).tools)
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    assert "traces_tags" in names(cause_mode.investigation_turn(ALL_TOOLS).tools)
    assert catalog is not None


@pytest.mark.parametrize("text", [
    "502가 계속 나요", "504를 봤어요", "503이 납니다", "5xx가 늘었다", "5xx가", "p99가 튀었어", "latency가 올랐다",
    "error rate가 올랐다", "bad gateway가 뜬다", "service unavailable이라고 뜬다", "connection refused가 납니다",
    "econnreset이 뜬다", "deadline exceeded가 발생", "upstream에서 502s만", "timeout이 request에서 난다",
    "http가 slow", "grpc에서 error", "api가 timeout",
    "503대", "500대 에러", "502 개선", "502 분석", "502일 때",
])
def test_a_korean_particle_on_an_english_or_number_word_still_names_the_symptom(text):
    assert trace_first.request_symptom(text)


@pytest.mark.parametrize("text", [
    "5020이 났다", "a502b가 났다", "502b를 봤다", "503개", "503개가 떠 있다", "로그가 503건 쌓였다", "503회 재시도", "503초가 걸렸다",
    "503명이 접속", "503번째 줄", "503퍼센트", "502ms가 걸린다", "500m가 요청량", "CPU 요청량이 500m이다",
    "cpu request가 500m이라 timeout", "memory limits와 requests를 늘려줘", "p999x가",
])
def test_a_quantity_or_a_longer_word_before_korean_text_names_no_symptom(text):
    assert not trace_first.request_symptom(text)


@pytest.mark.parametrize("text", [
    "ingress controller에서 502 에러가 나요", "ingress controller로 들어오는 요청이 실패해요", "ingress-controller에서 504 나는 원인",
    "etcd를 재시작한 뒤 결제 서비스에서 503 에러가 납니다", "etcd가 느려서 요청이 timeout 나요",
    "admission webhook을 바꾼 뒤 결제 api 응답이 느려요", "api server가 timeout", "connect가 refused 됐어요", "connect가 reset 됩니다",
    "연결\u00a0실패", "응답\u3000없음", "타임\u00a0아웃 요청", "타임 아웃\u202f요청", "502만 뜬다",
    "502만 개발 환경에서 나요", "503만 회사 망에서 떠요",
])
def test_what_was_a_symptom_before_the_particle_rule_still_is(text):
    assert trace_first.request_symptom(text)


@pytest.mark.parametrize("text", [
    "로그 500줄 보여줘", "500분", "500시간", "500만 건", "500킬로바이트", "500마이크로초", "503µs", "503μs", "503件", "503秒", "503個",
    "502만 건", "503만건이 쌓였어요", "failed to do request를 봤어", "took 503\u00a0ms",
])
def test_more_quantities_and_an_image_pull_stay_off(text):
    assert not trace_first.request_symptom(text)
