"""A draft turn's operations end as the whole document on the card, its material holds what this turn's tools would read
and the names dashboards are made of, and a VictoriaLogs zero past a filter nobody read stays empty."""
import asyncio
import json
import time
from types import SimpleNamespace

import pytest

from app import api_dashboard_draft as api
from app.services.ai import dashboard_builder, dashboard_draft as draft, dashboard_material, dashboard_zero, streaming, write_args
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_cause_conclusion import catalog, chat, text_chunk, tokens_chunk
from tests.test_dashboard_builder import AUTH, _doc, _panel, _person, gateway, reads  # noqa: F401
from tests.test_dashboard_draft_reads import _answers, _base, _card, _gather, _ok, _Stores
from tests.test_module_ai_tools import ADMIN

WRITE_TAKES = {"dashboard", "visibility", "message"}


def _complete(expr):
    """A document the code has nothing to fill in."""
    return _doc({"a": _panel("stat", "A", expr, unit="short"), "b": _panel("stat", "B", "up", unit="short")})


async def _stored(service, args):
    """The arguments the approval row is made with (streaming._call_tool)."""
    service._authorization, service.tool_server, service.cluster_name = AUTH, SimpleNamespace(numbers=None), "c1"
    _cluster, answer, _plan, held = await streaming._card_cluster(service, "dashboards_create", args)
    return answer, held


async def test_the_card_of_a_fix_to_what_was_sent_holds_the_whole_document(modules_on, gateway):
    gateway.prom["bad("] = (400, {"error": "parse error"})
    service = _person(ADMIN)
    refused, _ = await _stored(service, {"dashboard": _complete("bad(")})
    assert refused is not None
    answer, held = await _stored(service, {"operations": [{"op": "replace", "path": "/spec/panels/a/queries/0/expr", "value": "up"}]})
    assert answer is None and "operations" not in held
    assert held["dashboard"]["spec"]["panels"]["a"]["queries"][0]["expr"] == "up"


@pytest.mark.parametrize("args", [
    {"dashboard": _complete("up"), "about": {"kind": "service", "whole": True}, "left_out": [{"what": "traces"}]},
    {"operations": [{"op": "remove", "path": "/spec/panels/mem"}], "about": {"kind": "service", "whole": False}, "visibility": "shared"},
])
async def test_the_card_holds_the_writes_own_arguments_only(modules_on, gateway, args):
    service = _person(ADMIN)
    service.dashboard_base = _base()
    answer, held = await _stored(service, args)
    assert answer is None and isinstance(held["dashboard"], dict) and set(held) <= WRITE_TAKES
    assert held.get("visibility") == args.get("visibility")


async def test_the_card_of_a_change_holds_the_cluster_it_is_saved_on(modules_on, gateway):
    """The editor's document may be one of every cluster: what is stored is what the run sends."""
    service = _person(ADMIN)
    base = _base()
    base["metadata"]["scope"] = {"cluster": "*"}
    service.dashboard_base = base
    answer, held = await _stored(service, {"operations": [{"op": "remove", "path": "/spec/panels/mem"}]})
    assert answer is None and held["dashboard"]["metadata"]["scope"]["cluster"] == "c1"


async def test_an_empty_dashboard_beside_operations_is_no_document(modules_on, gateway):
    service = _person(ADMIN)
    service.dashboard_base = _base()
    made = await _card(service, {"dashboard": {}, "operations": [{"op": "replace", "path": "/spec/panels/cpu/title", "value": "CPU now"}]})
    assert made.answer is None and made.args["dashboard"]["spec"]["panels"]["cpu"]["title"] == "CPU now"


async def test_a_call_with_no_document_does_not_replace_the_held_one(modules_on, gateway):
    service = _person(ADMIN)
    service.dashboard_base = _base()
    gateway.schema = [{"path": "spec", "message": "is required"}]
    assert (await _card(service, {"dashboard": {"metadata": {"title": "x"}}})).answer is not None
    gateway.schema = []
    made = await _card(service, {"operations": [{"op": "replace", "path": "/spec/panels/cpu/title", "value": "CPU now"}]})
    assert made.answer is None


async def test_operations_that_do_not_apply_are_told_which_document_they_were_applied_to(modules_on, gateway):
    gateway.prom["bad("] = (400, {"error": "parse error"})
    service = _person(ADMIN)
    service.dashboard_base = _base()
    drop = {"op": "remove", "path": "/spec/panels/mem"}
    first = await _card(service, {"operations": [drop, {"op": "replace", "path": "/spec/panels/cpu/queries/0/expr", "value": "bad("}]})
    assert first.answer is not None
    message = json.loads((await _card(service, {"operations": [drop]})).answer)["message"]
    assert "as your last call left it" in message and "the document you were given" not in message


EVERY = sorted([f"apiserver_thing_{i:03}_total" for i in range(230)] + ["container_cpu_usage_seconds_total", "http_requests_total"])


class _Prometheus(_Stores):
    """The names read as the server answers it: the first 200 by name, of those the selector matches."""

    async def request(self, method, path, params=None):
        if path == dashboard_builder.METRIC_NAMES_PATH and params.get("label") == "__name__":
            import re
            chosen = re.fullmatch(r'\{__name__=~"(.*)"\}', params.get("selector") or '{__name__=~".*"}').group(1)
            found = [n for n in EVERY if re.fullmatch(chosen, n)]
            self.answers[(path, "__name__")] = _ok(values=found[:200], truncated=len(found) > 200)
        return await super().request(method, path, params)


async def test_past_the_first_200_names_the_ones_the_templates_read_are_still_found():
    stores = _Prometheus(_answers())
    out = await _gather(stores)
    assert "web/rps: Requests (reqps)" in out.text and "http_requests_total" in out.text and "no/" not in out.text
    assert "in all" not in out.text.splitlines()[1] and "more are there" in out.text and out.names[2] is True
    assert len(stores.seen) == 6  # past a cluster whose names fit one answer: the templates' names, the namespace's


async def test_the_second_read_that_did_not_answer_is_said():
    class Cut(_Prometheus):
        async def request(self, method, path, params=None):
            if (params or {}).get("selector"):
                self.seen.append((path, dict(params)))
                return SimpleNamespace(status_code=500, json=lambda: {}, text="{}")
            return await super().request(method, path, params)

    out = await _gather(Cut(_answers()))
    assert "which templates' metrics are here: could not be read" in out.text and "web/rps" not in out.text


async def test_many_namespaces_do_not_push_out_the_logs():
    answers = _answers()
    answers[(dashboard_builder.METRIC_NAMES_PATH, "namespace")] = _ok(values=[f"team-{i:03}-payments-production-eu" for i in range(200)])
    out = await _gather(_Stores(answers), message="errors of team-199-payments-production-eu")
    assert "Namespaces (200): team-199-payments-production-eu" in out.text and "and more" in out.text and "Log label names" in out.text


def _service(names):
    return SimpleNamespace(_get_tools_definition=lambda: [{"type": "function", "function": {"name": n}} for n in names], token=None, user_role="admin")


async def test_a_role_without_an_ai_read_gives_the_model_none_of_its_names(monkeypatch, modules_on):
    stores = _Stores(_answers())

    async def gate(tools, service):
        return tools

    monkeypatch.setattr(api, "gate_tools", gate)
    monkeypatch.setattr(dashboard_material, "reader", lambda authorization: stores)
    out = await api.read_material(_service(["metrics_names", "dashboards_create"]), "Bearer x", "c1", "m")
    assert "Metric names" in out.text and "Log label" not in out.text and "Namespaces" not in out.text
    assert [p for p, _ in stores.seen if p == dashboard_builder.LOG_LABELS_PATH] == [] and out.unread == []


async def test_the_whole_reading_is_held_to_its_time(monkeypatch):
    async def slow(tools, service):
        await asyncio.sleep(3)
        return tools

    monkeypatch.setattr(api, "gate_tools", slow)
    monkeypatch.setattr(dashboard_material, "SECONDS", -0.9)
    began = time.monotonic()
    assert await api.read_material(_service([]), "Bearer x", "c1", "m") is None
    assert time.monotonic() - began < 1


SEEN = {"lines": 100, "with_level": 100, "name": "level", "values": [{"value": "info", "lines": 60}, {"value": "error", "lines": 40}]}
NOT_SEEN = {"lines": 100, "with_level": 100, "name": "level", "values": [{"value": "info", "lines": 100}]}


@pytest.mark.parametrize("expr, levels, check", [
    ('{app="web"} (level:=error namspace:=nosuch) | stats count() n', NOT_SEEN, "empty"),  # a group is its level filter and more
    ('{app="web"} level:=error | namspace:=nosuch | stats count() n', NOT_SEEN, "empty"),  # filter may be left out of a pipe
    ('{app="web"} level:=error | !namspace:nosuch | stats count() n', NOT_SEEN, "empty"),
    ('{app="web"} level:=error | "timed out" | stats count() n', NOT_SEEN, "empty"),
    ('{app="web"} level:=error | stats by (pod) count() if (namspace:=nosuch) n', NOT_SEEN, "empty"),
    ('{app="web"} level:=error | stats count() n', SEEN, "empty"),  # lines of that level are there: something else is wrong
    ('{app="web"} level:=error | stats count() n', NOT_SEEN, "ok"),
    ('{app="web"} (level:=error or level:=fatal) | stats by (pod) count() n | sort by (n) desc | limit 5', NOT_SEEN, "ok"),
    ('{app="web"} level:~"(?i)^(error|fatal)$" | count() n', NOT_SEEN, "ok"),
    ('{app="web"} _time:5m level:error | count() n', NOT_SEEN, "ok"),
    ('{app="web"} _time:1h30m level:error | count() n', NOT_SEEN, "ok"),
    # a time filter that need not reach into what was read: the zero may be the filter's own
    ('{app="web"} _time:2020-01-01 level:error | count() n', NOT_SEEN, "empty"),
    ('{app="web"} _time:[2020-01-01, 2020-01-02] level:error | count() n', NOT_SEEN, "empty"),
    ('{app="web"} _time:>1d level:error | count() n', NOT_SEEN, "empty"),
    ('{app="web"} _time:5m offset 1d level:error | count() n', NOT_SEEN, "empty"),
    ('{app="web"} NOT _time:1d level:error | count() n', NOT_SEEN, "empty"),
    ('{app="web"} _time:0s level:error | count() n', NOT_SEEN, "empty"),
])
def test_a_victorialogs_zero_is_the_levels_only_when_nothing_else_could_leave_no_line(expr, levels, check):
    verdict = dashboard_zero.log_verdict(expr, levels, "the last 1h", "victorialogs", '{app="web"}')
    assert (verdict[0] if verdict else "empty") == check, verdict


async def test_every_chat_turn_offers_one_create_and_the_instruction_stands_outside_the_data(modules_on, monkeypatch):
    held = []

    async def card(*a, **kw):
        return (_base(), "private") if held else (None, None)

    monkeypatch.setattr(draft, "waiting_card", card)
    monkeypatch.setattr("tests.test_cause_conclusion.ALL_TOOLS", catalog.module_tools())  # read with the module on

    async def turn(question):
        _e, _s, sent, _r = await chat(monkeypatch, [[text_chunk("ok"), tokens_chunk(50)]], question=question, offered=("dashboards_create",))
        tool = sent[0]["tools"][0]
        return json.dumps(tool, sort_keys=True), sent[0]["messages"]

    first, _ = await turn("how many pods are there?")
    held.append(1)
    change, messages = await turn("remove the memory panel from the dashboard")
    assert first == change and "operations" in first
    _asked_to_change(messages)

    # the draft's own turn: the route keeps its system text and sets the document on the service
    real = streaming.session_chat_stream
    monkeypatch.setattr(streaming, "session_chat_stream", lambda *a, **kw: real(*a, system_prompt_override=draft.SYSTEM, **kw))
    _e, _s, sent, _r = await chat(monkeypatch, [[text_chunk("ok"), tokens_chunk(50)]], question="remove it",
                                  offered=("dashboards_create",), dashboard_base=_base())
    _asked_to_change(sent[0]["messages"], data=False)


def _asked_to_change(messages, data=True):
    """The fixed sentence ends the question, after the data block, and no system text holds it."""
    assert not any(draft.CHANGE_LINE in str(m.get("content")) for m in messages if m["role"] == "system")
    asked = [m for m in messages if m["role"] == "user"][-1]["content"]
    text = asked if isinstance(asked, str) else "".join(b.get("text", "") for b in asked)
    assert text.endswith(draft.CHANGE_LINE)
    if data:
        assert text.index('"panels"') < text.rindex("</") < text.index(draft.CHANGE_LINE)


@pytest.mark.parametrize("args", [{"dashboard": _doc({}), "about": "web", "left_out": ["logs: none"]},
                                  {"operations": [{"op": "remove", "path": "/spec/panels/mem"}]}])
async def test_the_argument_gate_lets_the_checks_own_names_in_before_the_card_and_the_card_passes_the_approval(modules_on, gateway, args):
    assert write_args.refusal("dashboards_create", args, "c1") is None
    service = _person(ADMIN)
    service.dashboard_base = _base()
    made = await _card(service, args)
    assert write_args.refusal("dashboards_create", made.args, made.cluster, stored=True) is None


def test_the_argument_gate_is_no_wider_than_that(modules_on):
    # not on a stored card, not on the other write, and no other name
    assert write_args.refusal("dashboards_create", {"about": "x"}, "c1", stored=True)
    assert write_args.refusal("dashboards_patch", {"about": "x"}, "c1")
    assert write_args.refusal("dashboards_create", {"replace": "x"}, "c1")


# ---- the second review
class _SlowLogs(_Prometheus):
    async def request(self, method, path, params=None):
        if path == dashboard_builder.LOG_LABELS_PATH:
            await asyncio.sleep(30)
        return await super().request(method, path, params)


async def test_a_slow_log_store_does_not_take_the_time_of_the_names_past_a_cut_list():
    out = await dashboard_material.gather(SimpleNamespace(), _SlowLogs(_answers()), "c1", "requests", None, seconds=0.5)
    assert "web/rps: Requests (reqps)" in out.text and "log labels: could not be read" in out.text


def _text_filter(*words):
    """What the log door writes for lines without a level name (logsearch/levels.go textPattern)."""
    alt, head = "|".join(words), "|".join(w.upper() for w in words)
    return "|~ " + json.dumps(r"""(?i:\b(?:level|lvl|severity|loglevel)["']?\s*[=:]\s*["']?(?:""" + alt + r""")\b|\[(?:""" + alt
                              + r""")\b)|^[\d\s.:,/+\-TZ]*\b(?:""" + head + r""")\b|^[EF]\d{4} """)


async def test_a_level_filter_to_copy_is_whole_or_not_there():
    texts = {"error": _text_filter("error", "err", "fatal", "panic", "critical", "crit", "emerg", "alert"), "odd": "x" * 600}
    assert len(texts["error"]) > 200
    answers = _answers()
    answers[(dashboard_builder.LOG_LABELS_PATH, "")] = _ok(values=["app"], levels={
        "lines": 100, "with_level": 0, "name": "", "values": [], "filters": {}, "text_filters": texts})
    out = await _gather(_Stores(answers))
    assert f"filters to copy (error: {texts['error']})" in out.text and "xxx" not in out.text


async def test_who_sees_a_draft_goes_with_its_document_not_with_an_earlier_one(modules_on, gateway):
    gateway.prom["bad("] = (400, {"error": "parse error"})
    service = _person(ADMIN)
    service.dashboard_base, service.dashboard_visibility = _base(), "shared"  # a waiting card everyone would see
    other = _doc({"b": _panel("stat", "B", "bad(", unit="short")})
    assert (await _card(service, {"dashboard": other})).answer is not None  # another one, which says nothing: private
    fixed = await _card(service, {"operations": [{"op": "replace", "path": "/spec/panels/b/queries/0/expr", "value": "up"}]})
    assert fixed.answer is None and fixed.args.get("visibility") in (None, "private")
    # and a call with no document leaves the held one and who sees it
    service = _person(ADMIN)
    service.dashboard_base, service.dashboard_visibility = _base(), "shared"
    gateway.schema = [{"path": "spec", "message": "is required"}]
    assert (await _card(service, {"dashboard": {"metadata": {"title": "x"}}})).answer is not None
    gateway.schema = []
    assert (await _card(service, {"operations": [{"op": "remove", "path": "/spec/panels/mem"}]})).args["visibility"] == "shared"
