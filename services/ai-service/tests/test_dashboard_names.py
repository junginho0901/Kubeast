"""A draft's metric names from a store of many more than are listed, and what an empty panel is told of its values."""
import pytest

from app.services.ai import dashboard_builder, dashboard_material, module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, _doc, _panel, _person, gateway, reads  # noqa: F401

# the person's words share no letters with the names looked for
SETS = [
    {"ns": "shop", "message": "shop 네임스페이스가 왜 느린지 보여줘", "app": "zz_latency_seconds_bucket", "asked": "zz_requests_total"},
    {"ns": "pay-kr", "message": "how is pay-kr doing", "app": "yrpc_duration_seconds_bucket", "asked": "yrpc_requests_total"},
]


def _reads(monkeypatch, s, cut=True):
    """A store of 3000 names: the names label answers the first 200 by name, the metric route the namespace's first."""
    every = sorted([f"aaa_{n:04d}_requests_total" for n in range(3000)] + [s["app"], s["asked"]])
    first = [s["app"], s["asked"], *every[:198]]
    asked = []

    async def get(client, path, params, deadline):
        asked.append((path, dict(params)))
        if path == dashboard_builder.TEMPLATES_PATH:
            return "ok", {"items": []}
        if path == dashboard_builder.METRIC_INFO_PATH:
            return "ok", {"metrics": [{"name": n} for n in first], "namespace_names": 2}
        if path == dashboard_builder.METRIC_NAMES_PATH and params.get("label") == "namespace":
            return "ok", {"values": [s["ns"], "kube-system"]}
        return "ok", {"results": []}

    def names_reader(client, cluster, deadline, held=None):
        async def names():
            return "ok", every[:200] if cut else [s["app"], s["asked"]], cut

        return names

    monkeypatch.setattr(dashboard_material, "_get", get)
    monkeypatch.setattr(dashboard_builder, "_names_reader", names_reader)
    return asked


async def _gathered(message):
    offered = {dashboard_material.METRICS_TOOL, dashboard_material.LABELS_TOOL}
    return await dashboard_material.gather(None, None, "c1", message, None, offered=offered)


@pytest.mark.parametrize("s", SETS)
async def test_the_asked_namespaces_names_are_listed_from_a_store_of_many(monkeypatch, s):
    asked = _reads(monkeypatch, s)
    made = await _gathered(s["message"])
    lines = [line for line in made.text.splitlines() if line.startswith("- ")]
    assert any(s["app"] in line for line in lines) and any(line.startswith(f"- requests: {s['asked']}") for line in lines), lines
    (route,) = [p for path, p in asked if path == dashboard_builder.METRIC_INFO_PATH]
    assert route == {"cluster": "c1", "limit": "200", "spread": "1", "namespace": s["ns"]}


@pytest.mark.parametrize("s", SETS)
async def test_a_whole_list_with_no_namespace_asked_reads_nothing_more(monkeypatch, s):
    asked = _reads(monkeypatch, s, cut=False)
    await _gathered("보여줘")
    assert not [p for path, p in asked if path == dashboard_builder.METRIC_INFO_PATH]


@pytest.mark.parametrize("word,name", [("restarts", "zz_restart_requests_total"), ("policies", "zz_policy_requests_total")])
def test_a_word_of_many_finds_the_name_of_one(word, name):
    listed = dashboard_material._by_signal([f"aaa_{n}_total" for n in range(20)] + [name], {word}, set())
    assert any(name == row[0] for row in listed.values())


VALUES = [
    {"metric": "a_total", "label": "app", "wrong": "payments", "have": ["payment-api", "checkout"]},
    {"metric": "jumun_total", "label": "service", "wrong": "결제", "have": ["결제-api", "주문"]},
]


@pytest.mark.parametrize("s", VALUES)
async def test_an_empty_panel_is_told_which_value_is_not_there(modules_on, gateway, monkeypatch, s):
    from app.services import http_shared
    import httpx

    written = f'sum(rate({s["metric"]}{{{s["label"]}="{s["wrong"]}"}}[5m]))'
    empty = (200, {"available": True, "results": []})
    gateway.prom[written] = empty
    gateway.ranges[written] = empty
    pool = http_shared._pools[(module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS)]
    before = pool._transport.handler

    def handle(request):
        if request.url.path == dashboard_builder.METRIC_NAMES_PATH and request.url.params.get("selector"):
            gateway.seen.append(request)
            if request.url.params.get("label"):
                return httpx.Response(200, json={"values": s["have"]})
            return httpx.Response(200, json={"names": ["__name__", s["label"]]})
        return before(request)

    monkeypatch.setattr(pool._transport, "handler", handle)
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", written, unit="ops")})},
                                        authorization=AUTH, cluster="c1")
    (query,) = made.plan["panels"][0]["queries"]
    assert f'{s["label"]}="{s["wrong"]}" matches no value of {s["label"]}: 2 values: {", ".join(s["have"])}.' in query["message"]


async def _empty_panel(gateway, monkeypatch, written, names, have):
    """The query of a draft's one panel, whose query answers nothing; the labels route answers names and, of each, have."""
    from app.services import http_shared
    import httpx

    empty = (200, {"available": True, "results": []})
    gateway.prom[written] = empty
    gateway.ranges[written] = empty
    pool = http_shared._pools[(module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS)]
    before = pool._transport.handler

    def handle(request):
        if request.url.path == dashboard_builder.METRIC_NAMES_PATH and request.url.params.get("selector"):
            gateway.seen.append(request)
            label = request.url.params.get("label")
            return httpx.Response(200, json={"values": have.get(label, [])} if label else {"names": ["__name__", *names]})
        return before(request)

    monkeypatch.setattr(pool._transport, "handler", handle)
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", written, unit="ops")})},
                                        authorization=AUTH, cluster="c1")
    (query,) = made.plan["panels"][0]["queries"]
    return query["message"]


@pytest.mark.parametrize("asked, there, beside", [
    ("pod_name", "pod", "pod_ip"), ("container_name", "container", "container_id"), ("node_name", "node", "node_ip"),
    ("service_name", "service", "service_port"), ("k8s_namespace_name", "namespace", "exported_namespace"),
])
async def test_a_label_that_is_not_there_is_answered_with_the_labels_there_are(modules_on, gateway, monkeypatch, asked, there, beside):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate(a_total{{{asked}="x-1"}}[5m]))', [beside, there], {})
    assert f"none with the label {asked} (its labels: {', '.join(sorted([beside, there]))})" in message
    assert f"The closest label to {asked} is {there}." in message


@pytest.mark.parametrize("moved", ["offset 3d", "@ 1700000000"])
@pytest.mark.parametrize("metric, label, value", [("a_total", "pod", "web-old-1"), ("jumun_total", "service", "결제")])
async def test_a_query_of_another_time_is_told_nothing_of_todays_values(modules_on, gateway, monkeypatch, moved, metric, label, value):
    written = f'sum(rate({metric}{{{label}="{value}"}}[5m] {moved}))'
    message = await _empty_panel(gateway, monkeypatch, written, [label], {label: ["other"]})
    assert "no value" not in message and "other" not in message


@pytest.mark.parametrize("metric, label, value", [("a_total", "pod", "web-old-1"), ("jumun_total", "service", "결제")])
async def test_a_value_that_is_not_there_names_the_time_looked_at(modules_on, gateway, monkeypatch, metric, label, value):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate({metric}{{{label}="{value}"}}[5m]))', [label], {label: ["other"]})
    assert f'In the series of the last 6h: {label}="{value}" matches no value of {label}' in message


@pytest.mark.parametrize("word", ["Shop_A", "pay.kr"])
async def test_only_a_name_a_namespace_can_have_is_sent_as_one(monkeypatch, word):
    s = {**SETS[0], "ns": word}
    asked = _reads(monkeypatch, s)
    await _gathered(f"{word} errors")
    (route,) = [p for path, p in asked if path == dashboard_builder.METRIC_INFO_PATH]
    assert "namespace" not in route
