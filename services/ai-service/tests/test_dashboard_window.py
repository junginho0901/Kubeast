"""A window a store holds too few samples for: widened, or said, and never called short where nothing shows it is."""
import json

import pytest

from app.services.ai import dashboard_builder, dashboard_fill, features, module_ai_tools

from tests.module_tools_on import forget, modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, _doc, _panel, _person, gateway, reads  # noqa: F401

EMPTY = (200, {"available": True, "results": []})
SETS = [("jobs_done_total", "queue_depth", ["Show the jobs that finished"], "over {w}"),
        ("jumun_cheori_total", "daegi_julgil", ["처리한 주문을 보여줘"], "{w} 동안")]


def _interval(monkeypatch, every):
    async def found(_k8s, _cluster):
        return {"prometheus": {"enabled": True, **({"scrapeIntervals": {"": every}} if every else {})}}

    monkeypatch.setattr(features, "fetch_features", found)


async def _card(written, words):
    async def said():
        return words

    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", written, unit="ops")})},
                                        authorization=AUTH, cluster="c1", said=said)


def _sent(gateway):
    return [r.url.params["query"] for r in reads(gateway, dashboard_builder.INSTANT_PATH)]


@pytest.mark.parametrize("counter,gauge,words,_named", SETS)
async def test_a_short_rate_window_with_no_known_interval_is_widened_only_when_a_longer_one_answers(
        modules_on, gateway, monkeypatch, counter, gauge, words, _named):
    _interval(monkeypatch, None)
    written = f"sum(rate({counter}[1m]))"
    gateway.prom[written] = EMPTY
    made = await _card(written, words)
    assert made.answer is None, made.answer
    saved = made.args["dashboard"]["spec"]["panels"]["p"]["queries"][0]
    assert saved["expr"] == f"sum(rate({counter}[$__rate_interval]))" and saved["minStep"] == "1m"
    assert "[4m0s]" in _sent(gateway)[1]
    assert [n["code"] for n in made.plan.get("filled", []) if n["code"].startswith("window")] == ["window_empty"]


@pytest.mark.parametrize("function", ["increase", "count_over_time"])
@pytest.mark.parametrize("every", ["1m", None])
@pytest.mark.parametrize("counter,gauge,words,_named", SETS)
async def test_another_functions_short_window_is_kept_and_said(modules_on, gateway, monkeypatch, counter, gauge, words, _named,
                                                                every, function):
    _interval(monkeypatch, every)
    written = f"sum({function}({counter}[30s]))"
    gateway.prom[written] = EMPTY
    made = await _card(written, words)
    (query,) = json.loads(made.answer)["problems"] if made.answer else made.plan["panels"][0]["queries"]
    text = query.get("message", "")
    assert "[30s]" in text and "$__rate_interval" in text, text
    assert ("every 1m" in text) is bool(every)
    assert len(_sent(gateway)) == (1 if every else 2)  # a set interval needs no second read
    doc = made.args["dashboard"] if made.args else None
    assert doc is None or doc["spec"]["panels"]["p"]["queries"][0]["expr"] == written


@pytest.mark.parametrize("every", ["1m", None])
@pytest.mark.parametrize("counter,gauge,words,named", SETS)
async def test_a_time_in_the_persons_words_keeps_no_window(modules_on, gateway, monkeypatch, counter, gauge, words, named, every):
    _interval(monkeypatch, every)
    written = f"sum(rate({counter}[1m]))"
    gateway.prom[written] = EMPTY
    made = await _card(written, [f"{words[0]} " + named.format(w="1m" if "over" in named else "1분")])
    assert made.answer is None, made.answer
    assert made.args["dashboard"]["spec"]["panels"]["p"]["queries"][0]["expr"] == f"sum(rate({counter}[$__rate_interval]))"


@pytest.mark.parametrize("answers", [True, False])
@pytest.mark.parametrize("every", ["1m", None])
@pytest.mark.parametrize("counter,gauge,words,_named", SETS)
async def test_a_rate_with_only_a_few_points_is_widened_only_when_the_longer_window_has_a_value_now(
        modules_on, gateway, monkeypatch, counter, gauge, words, _named, every, answers):
    _interval(monkeypatch, every)
    written = f"sum(rate({counter}[1m]))"
    gateway.prom[written] = EMPTY
    gateway.ranges[written] = (200, {"available": True, "results": [{"metric": {}, "values": [[1, "2"]]}]})
    if not answers:
        gateway.prom[f"sum(rate({counter}[4m0s]))"] = EMPTY
    made = await _card(written, words)
    assert made.answer is None, made.answer
    (query,) = made.plan["panels"][0]["queries"]
    assert query["check"] == "ok"
    saved = made.args["dashboard"]["spec"]["panels"]["p"]["queries"][0]["expr"] if made.args else written
    assert saved == (f"sum(rate({counter}[$__rate_interval]))" if answers else written)
    assert ("no value now" in query.get("message", "")) is not answers


@pytest.mark.parametrize("counter,gauge,words,_named", SETS)
async def test_a_longer_read_that_answers_nothing_too_says_nothing_about_the_window(modules_on, gateway, monkeypatch, counter,
                                                                                    gauge, words, _named):
    _interval(monkeypatch, None)
    written = f"sum(count_over_time({gauge}[1m]))"
    gateway.prom[written] = EMPTY
    gateway.prom[f"sum(count_over_time({gauge}[4m0s]))"] = EMPTY
    made = await _card(written, words)
    assert "longer window" not in (made.answer or json.dumps(made.plan, ensure_ascii=False))


async def test_a_longer_read_that_fails_leaves_the_query_as_it_was_read(modules_on, gateway, monkeypatch):
    _interval(monkeypatch, None)
    written = "sum(rate(jobs_done_total[1m]))"
    gateway.prom[written] = EMPTY
    gateway.prom["sum(rate(jobs_done_total[4m0s]))"] = (500, {"detail": "the store did not answer"})
    made = await _card(written, ["Show the jobs that finished"])
    queries = json.loads(made.answer)["problems"] if made.answer else made.plan["panels"][0]["queries"]
    assert queries[0]["check"] == "empty"
    assert "[4m0s]" in _sent(gateway)[1]


@pytest.mark.parametrize("function,window,every,short", [
    ("increase", "1m", "1m", True), ("increase", "2m", "1m", False), ("avg_over_time", "1m", "1m", False),
    ("avg_over_time", "30s", "1m", True), ("delta", "90s", "1m", True), ("changes", "1m", "1m", False),
    ("max_over_time", "3m", None, True), ("max_over_time", "5m", None, False), ("rate", "1m", "1m", False)])
def test_which_windows_of_another_function_are_short(function, window, every, short):
    query = {"expr": f"sum({function}(a_thing[{window}]))", "refId": "A"}
    assert (dashboard_fill.other_window_of(query, [], {"": every} if every else {}) is not None) is short
    # a rate with no known interval is nothing to window_of unless a read is to try it
    assert dashboard_fill.window_of({"expr": "rate(a_total[30s])", "refId": "A"}, [], {}) is None
