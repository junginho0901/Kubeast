"""The namespace check over the calls of one answer: what it keeps back, what it says, and that the card comes."""
import json
import time
from types import SimpleNamespace

import httpx
import pytest

from app.services import http_shared
from app.services.ai import dashboard_builder, module_ai_tools

from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, _doc, _panel, _person, gateway, reads  # noqa: F401

LABELS = dashboard_builder.METRIC_NAMES_PATH
SETS = [
    {"ns": "shop", "other": "billing", "label": "namespace", "app": "http_requests", "words": ["compare the namespaces"]},
    {"ns": "pay-kr", "other": "logistics", "label": "k8s_namespace_name", "app": "jumun_cheori", "words": ["네임스페이스별로 비교해줘"]},
]
ABOUT = {"kind": "namespace", "whole": True}


def _store(gateway, monkeypatch, s, clock=None, values=None):
    pool = http_shared._pools[(module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS)]
    before = pool._transport.handler

    def handle(request):
        if request.url.path == LABELS and request.url.params.get("selector"):
            gateway.seen.append(request)
            if clock:
                clock()
            if request.url.params.get("label"):
                return httpx.Response(200, json={"values": values or [s["ns"], s["other"]]})
            return httpx.Response(200, json={"names": ["__name__", s["label"]]})
        return before(request)

    monkeypatch.setattr(pool._transport, "handler", handle)


async def _call(person, args, words=()):
    async def said():
        return list(words)

    return await dashboard_builder.card(person, module_ai_tools.get("dashboards_create"), args, authorization=AUTH, cluster="c1", said=said)


def _problems(made):
    return {p["id"]: p.get("problem", "") for p in made.plan["panels"] if p.get("problem")}


def _rate(s, n, held=""):
    return f'sum(rate({s["app"]}{n}_total{held}[5m]))'


def _many(exprs):
    return {"kind": "timeseries", "title": "many", "fieldDefaults": {"unit": "short"},
            "queries": [{"refId": "ABCD"[n], "store": "prometheus", "expr": e} for n, e in enumerate(exprs)]}


@pytest.mark.parametrize("s", SETS)
async def test_a_board_that_compares_namespaces_and_names_none_gets_its_card(modules_on, gateway, monkeypatch, s):
    _store(gateway, monkeypatch, s)
    doc = _doc({"a": _panel("timeseries", "a", f'sum by ({s["label"]}) (rate({s["app"]}_total[5m]))', unit="short")})
    made = await _call(_person(), {"dashboard": doc, "about": ABOUT}, s["words"])
    assert made.answer is None, made.answer


@pytest.mark.parametrize("s", SETS)
async def test_the_condition_told_is_the_one_the_boards_other_queries_write(modules_on, gateway, monkeypatch, s):
    _store(gateway, monkeypatch, s)
    variable = {"name": "ns", "kind": "custom", "current": {"text": s["ns"], "value": s["ns"]}}
    doc = _doc({"a": _panel("timeseries", "a", _rate(s, 1, f'{{{s["label"]}="$ns"}}'), unit="short"),
                "b": _panel("timeseries", "b", _rate(s, 2), unit="short")}, [variable])
    found = _problems(await _call(_person(), {"dashboard": doc, "about": ABOUT}))
    assert f'{s["label"]}="$ns"' in found["b"] and f'"{s["ns"]}"' not in found["b"] and '=~".+"' in found["b"]


@pytest.mark.parametrize("exprs", [
    lambda s: [_rate(s, n) for n in range(1, 5)],
    lambda s: [f"{_rate(s, 1)} / ({_rate(s, 2)} + {_rate(s, 3)} + {_rate(s, 4)})"],
])
@pytest.mark.parametrize("s", SETS)
async def test_every_missing_condition_of_a_panel_is_said_at_once(modules_on, gateway, monkeypatch, s, exprs):
    _store(gateway, monkeypatch, s)
    doc = _doc({"held": _panel("timeseries", "h", _rate(s, 0, f'{{{s["label"]}="{s["ns"]}"}}'), unit="short"), "many": _many(exprs(s))})
    person = _person()
    found = _problems(await _call(person, {"dashboard": doc, "about": ABOUT}))
    assert all(f'{s["app"]}{n}_total add {s["label"]}="{s["ns"]}"' in found["many"] for n in range(1, 5)), found
    fixes = []
    for i, expr in enumerate(exprs(s)):
        for n in range(1, 5):
            expr = expr.replace(f"{s['app']}{n}_total[", f'{s["app"]}{n}_total{{{s["label"]}="{s["ns"]}"}}[')
        fixes.append({"op": "replace", "path": f"/spec/panels/many/queries/{i}/expr", "value": expr})
    made = await _call(person, {"operations": fixes})
    assert made.answer is None, made.answer


@pytest.mark.parametrize("s", SETS)
async def test_a_panel_left_open_twice_is_noted_on_the_card_and_does_not_keep_it(modules_on, gateway, monkeypatch, s):
    _store(gateway, monkeypatch, s)
    person = _person()
    doc = _doc({"held": _panel("timeseries", "h", _rate(s, 0, f'{{{s["label"]}="{s["ns"]}"}}'), unit="short"),
                "b": _panel("timeseries", "b", _rate(s, 1), unit="short")})
    first = await _call(person, {"dashboard": doc, "about": ABOUT})
    again = {"operations": [{"op": "replace", "path": "/spec/panels/b/title", "value": "b2"}]}
    second = await _call(person, again)
    third = await _call(person, {"operations": [{"op": "replace", "path": "/spec/panels/b/title", "value": "b3"}]})
    assert first.answer and second.answer and third.answer is None, third.answer
    assert {"code": "reads_every_namespace", "panel": "b"} in third.plan["filled"]


@pytest.mark.parametrize("s", SETS)
async def test_slow_label_reads_keep_no_card(modules_on, gateway, monkeypatch, s):
    real, skew = time.monotonic, [0.0]
    monkeypatch.setattr(dashboard_builder.time, "monotonic", lambda: real() + skew[0])

    def tick():
        skew[0] += 20.0

    _store(gateway, monkeypatch, s, clock=tick, values=[s["other"]])
    panels = {f"p{n}": _panel("timeseries", f"P{n}", _rate(s, n), unit="short") for n in range(8)}
    panels["held"] = _panel("timeseries", "H", _rate(s, 9, f'{{{s["label"]}="{s["ns"]}"}}'), unit="short")
    made = await _call(_person(), {"dashboard": _doc(panels), "about": ABOUT})
    assert made.answer is None, made.answer


@pytest.mark.parametrize("s", SETS)
async def test_the_labels_of_a_metric_are_read_once_in_an_answer(modules_on, gateway, monkeypatch, s):
    _store(gateway, monkeypatch, s)
    person = _person()
    doc = _doc({"held": _panel("timeseries", "h", _rate(s, 0, f'{{{s["label"]}="{s["ns"]}"}}'), unit="short"),
                "b": _panel("timeseries", "b", _rate(s, 1), unit="short")})
    await _call(person, {"dashboard": doc, "about": ABOUT})
    count = len([r for r in reads(gateway, LABELS) if r.url.params.get("selector")])
    await _call(person, {"dashboard": doc, "about": ABOUT})
    assert count == 2 == len([r for r in reads(gateway, LABELS) if r.url.params.get("selector")])


@pytest.mark.parametrize("log_names,trace_names", [
    (["app", "kubernetes_namespace_labels_team", "kubernetes_namespace_name"], ["resource.service.name", "resource.service.namespace"]),
    (["앱", "namespace"], ["span.messaging.consumer.namespace", "resource.k8s.namespace.name"]),
])
@pytest.mark.parametrize("s", SETS)
async def test_a_log_or_trace_query_is_told_only_a_label_the_board_holds(modules_on, gateway, monkeypatch, s, log_names, trace_names):
    _store(gateway, monkeypatch, s)
    person = _person()
    person.dashboard_material = SimpleNamespace(cluster="c1", names=None, templates=None, log_names=log_names, trace_names=trace_names,
                                                log_state="ok", trace_state="ok", log_backend="loki", levels=None, log_cut=False,
                                                trace_cut=False)
    held = _panel("timeseries", "c", _rate(s, 0, f'{{{s["label"]}="{s["ns"]}"}}'), unit="short")
    slow = _panel("table", "slow", '{resource.service.name="checkout" && duration > 500ms}', store="tempo")
    logs = _panel("logs", "l", '{app="checkout"} |= "error"', store="loki")
    made = await _call(person, {"dashboard": _doc({"c": held, "slow": slow, "logs": logs}), "about": ABOUT})
    assert not _problems(made), _problems(made)


@pytest.mark.parametrize("s", SETS)
async def test_a_log_query_is_told_the_label_another_log_query_holds(modules_on, gateway, monkeypatch, s):
    _store(gateway, monkeypatch, s)
    held = _panel("logs", "m", f'{{{s["label"]}="{s["ns"]}"}} |= "warn"', store="loki")
    logs = _panel("logs", "l", '{app="checkout"} |= "error"', store="loki")
    found = _problems(await _call(_person(), {"dashboard": _doc({"mine": held, "logs": logs}), "about": ABOUT}))
    assert f'add {s["label"]}="{s["ns"]}"' in found["logs"]


async def test_a_template_panels_problem_gives_the_query_the_model_did_not_write():
    from app.services.ai import dashboard_namespace as ns

    async def read(params):
        return {"values": ["shop"]} if params.get("label") else {"names": ["namespace"]}

    doc = _doc({"t": _panel("timeseries", "t", "sum(rate(a_total[5m]))"), "w": _panel("timeseries", "w", "sum(rate(b_total[5m]))")})
    found = await ns.problems(read, doc, {"t", "w"}, {"shop"}, values={}, cluster="c1", since="1h", shown={"t"})
    assert "(the query: sum(rate(a_total[5m])))" in found["t"] and "the query:" not in found["w"]
