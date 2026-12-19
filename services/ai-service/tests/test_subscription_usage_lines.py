"""A Claude subscription's chat turn gives one usage line per model response, as the API-key loop gives one per call
(claude_code_call_N, the fields of session_chat_iteration_N): their tokens add up to the run's own usage, the run's total
is a line of its own that holds no `usage` (so a reader summing the lines counts each token once), and what the turn
keeps (the audit row's tokens) is the run's total as before."""
import pytest

from app.services import claude_code
from tests import claude_code_fake as fake
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes
from tests.test_subscription_failed_run_tokens import U1, U2

CALL = ("k8s_get_resources", {"resource_type": "pods", "namespace": "ordering"})
U3 = {"input_tokens": 30, "cache_read_input_tokens": 1500, "cache_creation_input_tokens": 0, "output_tokens": 55}


def total_of(*usages):
    return {k: sum(u[k] for u in usages) for k in claude_code.USAGE_KEYS}


def call_lines(turn):
    return [e for e in turn.events if isinstance(e, dict) and str(e.get("usage_phase", "")).startswith("claude_code_call_")]


def line_sum(lines, key):
    return sum(e["usage"][key] for e in lines)


@pytest.mark.asyncio
async def test_each_model_response_is_a_usage_line_and_the_lines_add_up_to_the_run(monkeypatch, slots_db):
    run = total_of(U1, U2, U3)
    turn = await fake.chat(monkeypatch, [
        fake.Response("Listing.", calls=[CALL], stop="tool_use", usage=U1, id="m1"),
        fake.Response("More.", calls=[CALL], stop="tool_use", usage=U2, id="m2"),
        fake.Response("Two pods.", usage=U3, id="m3"),
        fake.Result(num_turns=3, result="Two pods.", usage=run),
    ])
    lines = call_lines(turn)
    assert [e["usage_phase"] for e in lines] == ["claude_code_call_1", "claude_code_call_2", "claude_code_call_3"]
    assert [e["usage"]["completion_tokens"] for e in lines] == [40, 90, 55]
    assert [e["usage"]["cached_tokens"] for e in lines] == [1000, 1200, 1500]
    # prompt_tokens holds the cache reads and writes, as the API-key path's lines do; the write has its own key where there is one
    assert [e["usage"]["prompt_tokens"] for e in lines] == [1250, 1270, 1530]
    assert [e["usage"].get("cache_creation_tokens") for e in lines] == [200, None, None]
    assert line_sum(lines, "prompt_tokens") == claude_code.usage_of(run)["prompt_tokens"]
    assert line_sum(lines, "completion_tokens") == run["output_tokens"]
    assert line_sum(lines, "cached_tokens") == run["cache_read_input_tokens"]
    assert line_sum(lines, "total_tokens") == claude_code.usage_of(run)["total_tokens"]
    # the run's total is one line with no `usage` of its own
    (total,) = [e for e in turn.events if isinstance(e, dict) and e.get("usage_phase") == "claude_code_turn"]
    assert "usage" not in total and total["run_usage"]["prompt_tokens"] == claude_code.usage_of(run)["prompt_tokens"]
    assert sum(e["usage"]["prompt_chars"] for e in lines) == total["run_usage"]["prompt_chars"]
    # what the turn keeps is the run's total, as before
    assert fake.complete_row(turn)["after"]["prompt_tokens"] == claude_code.usage_of(run)["prompt_tokens"]


@pytest.mark.asyncio
async def test_what_the_responses_did_not_report_goes_to_the_last_line(monkeypatch, slots_db):
    """No message_delta (a cut stream) leaves the placeholder output; the result's total says the rest."""
    run = total_of(U1, U2)
    turn = await fake.chat(monkeypatch, [
        fake.Response("Listing.", calls=[CALL], stop="tool_use", usage=U1, id="m1"),
        fake.Response("Two pods.", usage=U2, id="m2", delta=False),
        fake.Result(num_turns=2, result="Two pods.", usage=run),
    ])
    lines = call_lines(turn)
    assert len(lines) == 2
    assert line_sum(lines, "completion_tokens") == run["output_tokens"]
    assert line_sum(lines, "prompt_tokens") == claude_code.usage_of(run)["prompt_tokens"]


def test_calls_of_gives_the_lines_the_run_adds_up_to():
    spent = claude_code._Spent()
    spent.responses = {"a": {"input_tokens": 10, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 5, "output_tokens": 1},
                       "b": {"input_tokens": 20, "cache_read_input_tokens": 200, "cache_creation_input_tokens": 0, "output_tokens": 1}}
    result = {"input_tokens": 30, "cache_read_input_tokens": 300, "cache_creation_input_tokens": 5, "output_tokens": 70}
    lines = claude_code.calls_of(spent, result)
    assert [line["completion_tokens"] for line in lines] == [1, 69]
    for key, got in (("prompt_tokens", sum(line["prompt_tokens"] for line in lines)),
                     ("completion_tokens", sum(line["completion_tokens"] for line in lines))):
        assert got == claude_code.usage_of(result)[key]
    # responses that reported more than the run's total are cut back to it, never below zero
    result_less = {"input_tokens": 25, "cache_read_input_tokens": 300, "cache_creation_input_tokens": 5, "output_tokens": 2}
    lines = claude_code.calls_of(spent, result_less)
    assert sum(line["prompt_tokens"] for line in lines) == claude_code.usage_of(result_less)["prompt_tokens"]
    assert all(line["prompt_tokens"] >= 0 for line in lines)
    # nothing reported by the responses: the run's usage is the one line; an empty usage is no line
    assert claude_code.calls_of(claude_code._Spent(), result) == [claude_code.usage_of(result)]
    assert claude_code.calls_of(claude_code._Spent(), None) == []
