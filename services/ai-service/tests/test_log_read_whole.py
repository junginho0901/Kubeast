"""k8s_get_pod_logs with AI_LOG_READ_WHOLE (chart ai.logReadWhole, off by default), whose whole-log read tool-server makes
(pod_log_whole.go): the tool says what it reads and answers and takes head_lines, summary, since_time and until_time, the
chat sends tool-server how much of a result the model reads and tail_lines only when the model gave it, and the answer,
which starts with what was read, is cut keeping its start. Off, the tool, the call and the cut are as they were.
fixtures/whole_log_answers.json is written by tool-server's TestLogReadWhole_AnswersFixture."""
import json
import pathlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.ai import features, formatters, tool_results, tools
from app.services.ai.tool_dispatch import execute_function_with_context
from app.services.investigation import answers

SWITCH = "AI_LOG_READ_WHOLE"
CATALOGUE = [*tools.CLUSTER_METRICS_TOOLS, *tools.K8S_READONLY_TOOLS]
ANSWERS = json.loads((pathlib.Path(__file__).parent / "fixtures" / "whole_log_answers.json").read_text())
NEW_PARAMS = {"head_lines", "summary", "since_time", "until_time", "around_line", "around"}


def _pod_logs(offered):
    return next(t["function"] for t in offered if t["function"]["name"] == "k8s_get_pod_logs")


@pytest.fixture(autouse=True)
def switch_unset(monkeypatch):
    for name in (SWITCH, "AI_TOOL_RESULTS_JSON"):
        monkeypatch.delenv(name, raising=False)


def _service(options=None):
    service = SimpleNamespace(user_role="admin", options=options)
    service._is_tool_allowed = MagicMock(return_value=True)
    service._call_tool_server = AsyncMock(return_value="ok")
    service.k8s_service = MagicMock()
    return service


def _ctx():
    return SimpleNamespace(state={}, cache={})


@pytest.mark.parametrize("value", [None, "", "false", "0", "off"])
def test_off_the_tools_are_the_ones_they_were(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    assert tools.offer_log_read_whole(CATALOGUE) is CATALOGUE
    logs = _pod_logs(CATALOGUE)
    assert logs["description"].startswith(tools.POD_LOGS_TAIL)
    assert not NEW_PARAMS & set(logs["parameters"]["properties"])


def test_on_the_pod_log_tool_alone_says_what_it_reads_and_takes_the_new_parameters(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    before = {t["function"]["name"]: t["function"] for t in CATALOGUE}
    offered = tools.offer_log_read_whole(CATALOGUE)
    after = {t["function"]["name"]: t["function"] for t in offered}
    assert {name for name in before if before[name] != after[name]} == {"k8s_get_pod_logs"}
    was, now = before["k8s_get_pod_logs"], after["k8s_get_pod_logs"]
    assert was["description"].count(tools.POD_LOGS_TAIL) == 1 and was["description"].count(tools.POD_LOGS_GREP_TAIL) == 1
    assert now["description"].startswith(tools.POD_LOGS_WHOLE)
    for words in ("whole log", "first and the last matching lines", "summary=true", "head_lines", "since_time", "previous=true", "not_found",
                  "around_line", "first→last line number"):
        assert words in now["description"]
    assert "2000 lines" not in now["description"] and "the last tail_lines lines" not in now["description"]
    assert set(now["parameters"]["properties"]) == set(was["parameters"]["properties"]) | NEW_PARAMS
    assert "whole log" in now["parameters"]["properties"]["grep"]["description"]
    assert now["parameters"]["required"] == was["parameters"]["required"]
    assert _pod_logs(CATALOGUE) == was  # the catalogue itself is left as it is


@pytest.mark.asyncio
@pytest.mark.parametrize("on", [False, True])
async def test_the_chat_and_an_investigation_are_offered_it_by_the_switch(monkeypatch, on):
    monkeypatch.setenv(SWITCH, "true" if on else "false")

    async def served(k8s_client, cluster):
        return {}

    monkeypatch.setattr(features, "fetch_features", served)
    offered = _pod_logs(await features.gate_tools(CATALOGUE, SimpleNamespace(cluster_name="self", token=None, k8s_service=SimpleNamespace())))
    assert offered["description"].startswith(tools.POD_LOGS_WHOLE if on else tools.POD_LOGS_TAIL)
    assert (NEW_PARAMS <= set(offered["parameters"]["properties"])) is on


def test_the_mcp_server_lists_it_by_the_switch(monkeypatch):
    from app import mcp_server

    off = mcp_server._read_tools()
    monkeypatch.setenv(SWITCH, "true")
    on = mcp_server._read_tools()
    assert {name for name in off if off[name] != on[name]} == {"k8s_get_pod_logs"}
    assert NEW_PARAMS <= set(on["k8s_get_pod_logs"].input_schema["properties"])
    assert not NEW_PARAMS & set(off["k8s_get_pod_logs"].input_schema["properties"])
    assert on["k8s_get_pod_logs"].input_schema["additionalProperties"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [None, "false"])
async def test_off_the_call_is_the_one_it_was(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    service = _service({"tool_result_chars": 20000})
    args = {"pod_name": "web-1", "namespace": "shop", "container": "app", "head_lines": 5, "summary": True, "since_time": "1h", "grep": "x"}
    await execute_function_with_context(service, "k8s_get_pod_logs", args, _ctx())
    service._call_tool_server.assert_awaited_once_with(
        "k8s_get_pod_logs", {"namespace": "shop", "pod_name": "web-1", "tail_lines": 50, "container": "app", "grep": "x"})


@pytest.mark.asyncio
async def test_on_the_call_names_what_the_model_gave_and_how_much_it_reads(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    service = _service()
    await execute_function_with_context(service, "k8s_get_pod_logs", {"pod_name": "web-1", "namespace": "shop", "container": "app"}, _ctx())
    service._call_tool_server.assert_awaited_once_with(
        "k8s_get_pod_logs", {"namespace": "shop", "pod_name": "web-1", "container": "app", "result_chars": 6000})

    service = _service({"tool_result_chars": 20000})
    args = {"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": 9000, "head_lines": "7", "summary": "true",
            "previous": True, "since": " 10m ", "since_time": "2026-11-30T06:00:00Z", "until_time": "2026-11-30T07:00:00Z", "grep": "refused|timeout"}
    await execute_function_with_context(service, "k8s_get_pod_logs", args, _ctx())
    service._call_tool_server.assert_awaited_once_with("k8s_get_pod_logs", {
        "namespace": "shop", "pod_name": "web-1", "container": "app", "tail_lines": 2000, "head_lines": 7, "previous": True, "summary": True,
        "since": "10m", "grep": "refused|timeout", "since_time": "2026-11-30T06:00:00Z", "until_time": "2026-11-30T07:00:00Z",
        "result_chars": 20000})


@pytest.mark.asyncio
async def test_on_around_line_and_around_go_as_whole_numbers_within_their_bounds(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    for given, sent in (({"around_line": "1501"}, {"around_line": 1501}),
                        ({"around_line": "L1501", "around": "0"}, {"around_line": 1501, "around": 0}),  # the line alone
                        ({"around_line": 42.0, "around": 500}, {"around_line": 42, "around": 100}),
                        ({"around_line": 7, "around": -1}, {"around_line": 7}),
                        ({"around_line": 0, "around": 3}, {}), ({"around_line": -5}, {}), ({"around_line": "abc"}, {}),
                        ({"around_line": True}, {}), ({"around_line": 1.5}, {}),
                        ({"around": 3}, {})):  # around alone reads nothing apart
        service = _service()
        args = {"pod_name": "web-1", "namespace": "shop", "container": "app", **given}
        await execute_function_with_context(service, "k8s_get_pod_logs", args, _ctx())
        service._call_tool_server.assert_awaited_once_with(
            "k8s_get_pod_logs", {"namespace": "shop", "pod_name": "web-1", "container": "app", **sent, "result_chars": 6000})


@pytest.mark.parametrize("name", ["lines", "summary", "search", "search no line, one hidden"])
def test_on_a_whole_log_answer_is_cut_keeping_what_was_read(monkeypatch, name):
    answer = ANSWERS[name]
    monkeypatch.setenv(SWITCH, "true")
    limit = min(1000, len(answer) * 3 // 4)
    cut = formatters._truncate_tool_result_for_llm(answer, limit, tool="k8s_get_pod_logs")
    assert len(cut) <= limit and cut.endswith("\n... (truncated for LLM) ...")
    kept = cut[: -len("\n... (truncated for LLM) ...")]
    assert answer.startswith(kept + "\n") and formatters.WHOLE_LOG_HEAD in kept
    assert formatters._truncate_tool_result_for_llm(answer, len(answer), tool="k8s_get_pod_logs") == answer
    # in one JSON object it keeps what was read too
    monkeypatch.setenv("AI_TOOL_RESULTS_JSON", "true")
    wrapped = json.loads(tool_results.for_model("k8s_get_pod_logs", answer, limit))
    assert formatters.WHOLE_LOG_HEAD in wrapped["result"]


def test_off_and_for_another_answer_the_cut_keeps_the_end(monkeypatch):
    answer = ANSWERS["lines"]
    before = formatters._truncate_tool_result_for_llm(answer, 1000, tool="k8s_get_pod_logs")
    assert formatters.WHOLE_LOG_HEAD not in before and before.endswith(answer.rstrip("\n").rsplit("\n", 1)[1] + "\n")
    monkeypatch.setenv(SWITCH, "true")
    assert formatters._truncate_tool_result_for_llm(answer, 1000, tool="k8s_get_pod_logs") != before
    tail = "\n".join(f"line {i} " + "x" * 40 for i in range(500))
    assert formatters._truncate_tool_result_for_llm(tail, 1000, tool="k8s_get_pod_logs").endswith("line 499 " + "x" * 40)


def test_an_investigation_reads_a_whole_log_answer_as_it_reads_a_tail():
    assert answers.empty("k8s_get_pod_logs", ANSWERS["search no line"])
    assert answers.empty("k8s_get_pod_logs", ANSWERS["search no line, one hidden"])
    assert answers.empty("k8s_get_pod_logs", ANSWERS["window no line"])
    assert answers.log_text("k8s_get_pod_logs", ANSWERS["window no line"]) == ""
    for name in ("lines", "summary", "search"):
        assert not answers.empty("k8s_get_pod_logs", ANSWERS[name])
        assert answers.log_text("k8s_get_pod_logs", ANSWERS[name]) == ANSWERS[name]
