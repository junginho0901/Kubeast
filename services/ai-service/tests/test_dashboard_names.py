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
