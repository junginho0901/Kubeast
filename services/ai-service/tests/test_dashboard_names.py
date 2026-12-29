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


async def _empty_panel(gateway, monkeypatch, written, names, have, time=None):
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
    doc = _doc({"p": _panel("stat", "P", written, unit="ops")})
    if time:
        doc["spec"]["time"] = time
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                        authorization=AUTH, cluster="c1")
    (query,) = made.plan["panels"][0]["queries"]
    return query["message"]


@pytest.mark.parametrize("asked, there, beside", [
    ("pod_name", "pod", "pod_ip"), ("container_name", "container", "container_id"), ("node_name", "node", "node_ip"),
    ("service_name", "service", "service_port"), ("k8s_namespace_name", "namespace", "exported_namespace"),
])
async def test_a_label_that_is_not_there_is_answered_with_the_labels_there_are(modules_on, gateway, monkeypatch, asked, there, beside):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate(a_total{{{asked}="x-1"}}[5m]))', [beside, there], {})
    assert (f"none with the label {asked}. The closest label to {asked} is {there} "
            f"(its labels: {', '.join(sorted([beside, there]))})") in message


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


LONG = [f"kubernetes_pod_label_{i}" for i in range(12)]


@pytest.mark.parametrize("asked, there", [("pod_name", "pod"), ("servce", "service")])
async def test_the_closest_label_is_said_before_a_long_list_cuts_the_message(modules_on, gateway, monkeypatch, asked, there):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate(a_total{{{asked}="x-1"}}[5m]))', [there, *LONG], {})
    assert f"The closest label to {asked} is {there}" in message


@pytest.mark.parametrize("metric, label, value, have", [("a_total", "code", "500", ["200", "404"]),
                                                        ("jumun_total", "state", "실패", ["완료", "대기"])])
async def test_a_value_not_seen_yet_is_not_to_be_replaced(modules_on, gateway, monkeypatch, metric, label, value, have):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate({metric}{{{label}="{value}"}}[5m]))', [label], {label: have})
    assert message.count("`or vector(0)`") == 1 and message.index("`or vector(0)`") < message.index(have[0])


@pytest.mark.parametrize("metric, label", [("a_total", "pod"), ("jumun_total", "service")])
async def test_a_board_of_a_past_time_is_told_nothing_of_todays_values(modules_on, gateway, monkeypatch, metric, label):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate({metric}{{{label}="old-1"}}[5m]))', [label], {label: ["new-1"]},
                                 time={"from": "now-7d", "to": "now-6d"})
    assert "no value" not in message and "new-1" not in message


@pytest.mark.parametrize("metric, label", [("a_total", "pod"), ("jumun_total", "service")])
async def test_a_condition_written_twice_is_said_once(modules_on, gateway, monkeypatch, metric, label):
    one = f'rate({metric}{{{label}="typo"}}[5m])'
    message = await _empty_panel(gateway, monkeypatch, f"sum({one}) / sum({one})", [label], {label: ["other"]})
    assert message.count(f'{label}="typo" matches') == 1


@pytest.mark.parametrize("written", ['sum(rate(a_total{code="200"}[5m])) and sum(rate(a_total{code="201"}[5m]))',
                                     'sum(rate(a_total{code="200", pod="p", path!="/x"}[5m]))'])
async def test_values_are_said_to_be_there_on_their_own_only_of_one_plain_selector(modules_on, gateway, monkeypatch, written):
    message = await _empty_panel(gateway, monkeypatch, written, ["code", "pod", "path"],
                                 {"code": ["200", "201"], "pod": ["p"], "path": ["/x"]})
    assert "on its own" not in message


@pytest.mark.parametrize("s", SETS)
async def test_a_namespace_that_ends_a_sentence_is_known(monkeypatch, s):
    asked = _reads(monkeypatch, s)
    await _gathered(f"It is for {s['ns']}.")
    (route,) = [p for path, p in asked if path == dashboard_builder.METRIC_INFO_PATH]
    assert route["namespace"] == s["ns"]


@pytest.mark.parametrize("metric, label, value, have", [("a_total", "code", "500", ["200", "404"]),
                                                        ("jumun_total", "state", "실패", ["완료", "대기"])])
async def test_or_vector_is_offered_only_for_a_count_or_a_rate_with_no_by(modules_on, gateway, monkeypatch, metric, label, value, have):
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate({metric}{{{label}="{value}"}}[5m]))', [label], {label: have})
    assert "`or vector(0)` is only for a count or request rate without `by`" in message


@pytest.mark.parametrize("metric, label, typed, there", [("a_total", "namespace", "shopp", "shop"),
                                                         ("jumun_total", "service", "결제-ap", "결제-api")])
async def test_a_wrong_value_behind_or_vector_is_still_said(modules_on, gateway, monkeypatch, metric, label, typed, there):
    written = f'sum(rate({metric}{{{label}="{typed}"}}[5m])) or vector(0)'
    from app.services import http_shared
    import httpx

    zero = (200, {"available": True, "results": [{"metric": {}, "value": [1, "0"]}]})
    gateway.prom[written] = zero
    gateway.ranges[written] = (200, {"available": True, "results": [{"metric": {}, "values": [[1, "0"]]}]})
    pool = http_shared._pools[(module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS)]
    before = pool._transport.handler

    def handle(request):
        path, params = request.url.path, request.url.params
        if path == dashboard_builder.METRIC_NAMES_PATH and params.get("selector"):
            asked = params.get("label")
            return httpx.Response(200, json={"values": [there]} if asked else {"names": ["__name__", label]})
        if path == dashboard_builder.RANGE_PATH and params.get("query") != written:
            some = params.get("query") in (f"count({metric})", f'count({metric}{{{label}!=""}})')
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "values": [[1, "1"]]}] if some else []})
        return before(request)

    monkeypatch.setattr(pool._transport, "handler", handle)
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"),
                                        {"dashboard": _doc({"p": _panel("stat", "P", written, unit="ops")})},
                                        authorization=AUTH, cluster="c1")
    (query,) = made.plan["panels"][0]["queries"]
    assert query["check"] == "ok" and f'{label}="{typed}" matches no value of {label}: 1 values: {there}.' in query["message"]
    assert "Keep a right but unseen value" not in query["message"] and "on its own" not in query["message"]


@pytest.mark.parametrize("written, first, second", [
    ('a_bytes{namespace="shop",container="web"} / a_limit_bytes', "namespace", "container"),
    ('jumun_open{tenant="kr",queue="relay"} - on() jumun_done', "tenant", "queue"),
])
async def test_values_are_not_said_to_be_there_on_their_own_beside_a_second_metric(modules_on, gateway, monkeypatch, written, first, second):
    have = {"namespace": ["shop"], "container": ["web"], "tenant": ["kr"], "queue": ["relay"]}
    message = await _empty_panel(gateway, monkeypatch, written, [first, second], have)
    assert "on its own" not in message


@pytest.mark.parametrize("one, two, label", [("a_total", "b_total", "namespace"), ("jumun_total", "gyeolje_total", "service")])
async def test_two_metrics_with_wrong_values_say_what_to_keep_once(modules_on, gateway, monkeypatch, one, two, label):
    written = f'sum(rate({one}{{{label}="typo-a"}}[5m])) / sum(rate({two}{{{label}="typo-b"}}[5m]))'
    message = await _empty_panel(gateway, monkeypatch, written, [label], {label: ["shop"]})
    assert message.count("`or vector(0)`") == 1 and message.count("In the series of the last") == 1
    assert f'{label}="typo-a" matches' in message and f'{label}="typo-b" matches no value of {label}: 1 values: shop.' in message


@pytest.mark.parametrize("label, stored", [("path", "C:\\x"), ("dir", "D:\\자료")])
async def test_a_value_written_with_escapes_is_not_said_to_be_missing(modules_on, gateway, monkeypatch, label, stored):
    escaped = stored.replace("\\", "\\\\")
    message = await _empty_panel(gateway, monkeypatch, f'sum(rate(a_total{{{label}="{escaped}", code="1"}}[5m]))', [label, "code"],
                                 {label: [stored], "code": ["1"]})
    assert "matches no value" not in message and "on its own" not in message


@pytest.mark.parametrize("s", SETS)
async def test_the_count_of_names_read_is_of_all_that_were_read(monkeypatch, s):
    _reads(monkeypatch, s)
    made = await _gathered(s["message"])
    assert made.read["metric_names"] > 200 and f"Metric names ({made.read['metric_names']} read, the list was cut" in made.text


@pytest.mark.parametrize("zero, metric, label", [("a_total", "b_total", "app"), ("jumun_total", "gyeolje_total", "service")])
async def test_an_empty_panel_is_read_before_panels_that_or_vector_answers(modules_on, gateway, monkeypatch, zero, metric, label):
    from app.services import http_shared
    import httpx

    zeros = [f'sum(rate({zero}_{i}{{{label}="shopp"}}[5m])) or vector(0)' for i in range(dashboard_builder.MAX_LABEL_READS)]
    written = f'sum(rate({metric}{{{label}="shopp"}}[5m]))'
    empty = (200, {"available": True, "results": []})
    gateway.prom[written] = gateway.ranges[written] = empty
    for query in zeros:
        gateway.prom[query] = (200, {"available": True, "results": [{"metric": {}, "value": [1, "0"]}]})
        gateway.ranges[query] = (200, {"available": True, "results": [{"metric": {}, "values": [[1, "0"]]}]})
    pool = http_shared._pools[(module_ai_tools.GATEWAY_URL, module_ai_tools.TIMEOUT_SECONDS)]
    before = pool._transport.handler

    def handle(request):
        path, params = request.url.path, request.url.params
        if path == dashboard_builder.METRIC_NAMES_PATH and params.get("selector"):
            return httpx.Response(200, json={"values": ["shop"]} if params.get("label") else {"names": ["__name__", label]})
        if path == dashboard_builder.RANGE_PATH and params.get("query") not in (*zeros, written):
            some = params.get("query", "").startswith(f"count({zero}_") and "shopp" not in params["query"]
            return httpx.Response(200, json={"available": True, "results": [{"metric": {}, "values": [[1, "1"]]}] if some else []})
        return before(request)

    monkeypatch.setattr(pool._transport, "handler", handle)
    panels = {f"z{i}": _panel("stat", f"Z{i}", q, unit="ops") for i, q in enumerate(zeros)}
    panels["p"] = _panel("stat", "P", written, unit="ops")
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": _doc(panels)},
                                        authorization=AUTH, cluster="c1")
    queries = [q for panel in made.plan["panels"] for q in panel["queries"]]
    (left,) = [q for q in queries if q["check"] == "empty"]
    assert f'{label}="shopp" matches no value' in left["message"]
