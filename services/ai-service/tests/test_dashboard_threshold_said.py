"""A threshold is kept without a word only when the person surely said its number; one that may be theirs is kept and
marked on the card; one whose digits they never wrote is removed. Also: a retried read, and the checklist's signals."""
import time
from types import SimpleNamespace

import pytest

from app.services.ai import dashboard_builder, dashboard_grounds, dashboard_plan as plans, dashboard_signals
from tests.test_dashboard_builder import _doc, _panel
from tests.test_dashboard_builder_review import _threshold_doc
from tests.test_dashboard_builder_zero import NOW, _Answer, _levels


def _judged(unit, value, words):
    doc = _threshold_doc(unit, value)
    ops, notes = dashboard_grounds.ground(doc, said=[words])
    steps = plans.apply_patch(doc, ops)["spec"]["panels"]["p"]["fieldDefaults"].get("thresholds", {}).get("steps", [])
    codes = [(n["code"], n["before"]) for n in notes]
    if value not in [s.get("value") for s in steps]:
        assert codes == [("threshold_removed", [value])]
        return "removed"
    if codes:
        assert codes == [("threshold_unsure", [value])]
        return "marked"
    return "said"


@pytest.mark.parametrize("unit, value, words", [
    ("%", 80, "에러율 80% 넘으면"), ("%", 95, "go red above 95 percent"), ("millicores", 500, "CPU 500 넘으면 빨갛게"),
    ("mCPU", 250, "warn when it passes 250"), ("percent", 80, "CPU 80 초과하면 빨갛게"), ("short", 5, "재시작 5 초과면"),
    ("short", 7, "7 초과 시 경고"), ("percent", 70, "메모리 70이상이면"), ("s", 2, "latency over 2 seconds"),
    ("s", 1209600, "older than 2 weeks"), ("short", 3000, "queue depth above 3,000"),
])
def test_a_surely_said_number_is_kept_without_a_word(unit, value, words):
    assert _judged(unit, value, words) == "said"


@pytest.mark.parametrize("unit, value, words", [
    ("percentunit", 0.05, "last 5m error rate per service"), ("percentunit", 0.1, "rate over 10m"),
    ("percentunit", 0.1, "10k 사용자 기준 대시보드"), ("percentunit", 0.05, "5M events a day"),
    ("short", 5, "web-5d8f7c9b4d-x2k9p keeps restarting"), ("percent", 5, "api-5b7 파드가 죽어요"),
    ("short", 1, "1h30m 전부터 느려요"), ("short", 3, "deploy at 3am broke it"),
    ("short", 1000000, "1 million requests 넘으면"), ("short", 10000, "over 10 thousand"), ("bytes", 2 * 1024 ** 3, "about 2 gigs"),
    ("short", 90, "90 조건으로 빨갛게"), ("short", 3, "3일 경우만"), ("short", 100, "100req/s 넘으면"),
    ("short", 10, "more than 10pods"), ("short", 200, "200tps를 넘기면"),
])
def test_a_number_that_may_not_be_theirs_is_kept_and_marked(unit, value, words):
    assert _judged(unit, value, words) == "marked"


@pytest.mark.parametrize("unit, value, words", [
    ("percentunit", 0.25, "last 5m error rate"), ("short", 42, "restarts over the last day"), ("percent", 80, "에러율이 높으면 빨갛게"),
])
def test_a_number_whose_digits_they_never_wrote_is_removed(unit, value, words):
    assert _judged(unit, value, words) == "removed"


class _Turns:
    """Answers in turn: (status, body, Retry-After); 429 when they run out."""

    def __init__(self, *turns):
        self.turns = list(turns)

    async def request(self, method, path, params=None):
        status, body, after = self.turns.pop(0) if self.turns else (429, {}, "0.01")
        answer = _Answer(status, body)
        answer.headers = {"Retry-After": after} if after else {}
        return answer


_NONE, _BUSY = (200, {"lines": []}, ""), (429, {}, "0.01")


@pytest.mark.parametrize("turns", [
    [_NONE, _BUSY, _BUSY],
    [_NONE, _BUSY, _NONE, _BUSY, _BUSY],
])
async def test_a_query_read_empty_stays_empty_when_its_second_try_is_refused(turns):
    q = plans.Query(panel="p", ref="A", store="loki", expr='{app="nosuch"} |= "x"', sent='{app="nosuch"} |= "x"')
    await dashboard_builder._read_all(_Turns(*turns), [SimpleNamespace(queries=[q])], "c1", 3600, NOW, time.monotonic() + 30)
    assert q.check == "empty" and q.message


def _signals(expr):
    return dashboard_signals._of_query("prometheus", expr, "stat")


@pytest.mark.parametrize("expr", [
    "sum(rate(grpc_server_handling_duration_count[5m]))", 'rate({__name__="http_server_request_duration_seconds_count"}[5m])',
])
def test_a_count_alone_is_not_latency_however_it_is_named(expr):
    assert "latency" not in _signals(expr)


@pytest.mark.parametrize("expr, signal", [
    ('{__name__=~"(container|node)_memory.+"}', "memory"), ('{__name__=~".*memory.*"}', "memory"),
    ('{__name__=~"node_(cpu|load).*"}', "cpu"),
])
def test_a_name_picked_by_a_pattern_is_read(expr, signal):
    assert signal in _signals(expr)


def test_a_part_of_the_signals_asked_takes_no_reason_the_board_denies():
    doc = _doc({"e": _panel("stat", "E", 'sum(rate(http_requests_total{code=~"5.."}[5m]))')})
    out = dashboard_signals.checklist(doc, {"kind": "service", "whole": False}, stores={"metrics": "ok"}, names=[],
                                      left_out=[{"what": "error rate", "why": "no such metric", "signal": "errors"}])
    assert out["asked"] == [{"what": "error rate", "signal": "errors"}]


@pytest.mark.parametrize("unit, value, words", [
    ("percentunit", 0.01, "last 10m error rate per service"), ("percentunit", 0.05, "50m 전부터 이상해요"),
    ("s", 0.1, "cpu request 100m 인 서비스들"),
])
def test_milli_grounds_nothing_on_a_share_or_a_time(unit, value, words):
    assert _judged(unit, value, words) == "marked"


@pytest.mark.parametrize("unit, value, words, how", [
    ("short", 90, "노랑은 80-90% 구간", "said"), ("short", -5, "영하 10도 말고 -5 아래면", "marked"), ("short", -10, "영하 10도면 파랗게", "marked"),
    ("short", 10, "ip-10-0-1 노드를 봐 줘", "marked"),
])
def test_ranges_negatives_and_names(unit, value, words, how):
    assert _judged(unit, value, words) == how


def test_a_threshold_note_comes_before_the_notes_of_each_query():
    panels = {f"p{i}": _panel("stat", f"P{i}", "sum(rate(m%d_total[$__rate_interval]))" % i) for i in range(45)}
    for p in panels.values():
        p["fieldDefaults"] = {"unit": "percentunit", "thresholds": {"mode": "absolute",
                                                                    "steps": [{"color": "state-ok"}, {"value": 0.05, "color": "state-crit"}]}}
    _ops, notes = dashboard_builder._Completion(_doc(panels), None, ["last 5m error rate"])()
    assert {n["code"] for n in notes[:len(panels)]} == {"threshold_unsure"}


class _Seen:
    """A pattern or the re module, noting how long each string it is given is."""

    def __init__(self, real, lengths):
        self.real, self.lengths = real, lengths

    def __getattr__(self, name):
        found = getattr(self.real, name)
        if name not in ("search", "match", "findall"):
            return found

        def call(*args, **kwargs):
            self.lengths.append((name, len(args[-1])))
            return found(*args, **kwargs)
        return call


def _work(monkeypatch, repeats):
    """(the longest slice searched for one number, strings read for their digits, comparisons) of one grounding."""
    text = "GET /api/v2 200 1532 ip-10-0-1 0.003s\n" * repeats
    sliced, digits, compared = [], [], []
    with monkeypatch.context() as patched:
        patched.setattr(dashboard_grounds, "re", _Seen(dashboard_grounds.re, sliced))
        if hasattr(dashboard_grounds, "_IN_A_NAME"):
            patched.setattr(dashboard_grounds, "_IN_A_NAME", _Seen(dashboard_grounds._IN_A_NAME, sliced))
        patched.setattr(dashboard_grounds, "_DIGITS", _Seen(dashboard_grounds._DIGITS, digits))
        same = dashboard_grounds._same
        patched.setattr(dashboard_grounds, "_same", lambda a, b: compared.append(1) or same(a, b))
        dashboard_grounds.ground(_threshold_doc("short", 41, 42, 43), said=[text])
    return max((n for name, n in sliced if name in ("search", "match") and n != len(text)), default=0), len(digits), len(compared)


def test_a_long_paste_costs_what_its_numbers_cost_not_its_length(monkeypatch):
    short, long = _work(monkeypatch, 20), _work(monkeypatch, 2000)
    assert long[0] <= 40  # what is looked at before or after one number
    assert long[1] == 1  # the text is read for its digits once, not once per threshold
    assert long[2] == short[2]  # the same numbers again are compared no more often
