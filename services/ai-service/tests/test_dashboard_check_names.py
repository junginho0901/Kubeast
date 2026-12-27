"""What the draft's check asks the store beside the queries: the label names of a metric an empty query selects by, and
the type of a metric refused as a counter for its name alone. And the variable names a text reads."""
import copy

from app.services.ai import dashboard_base, dashboard_builder, module_ai_tools
from app.services.ai import dashboard_plan as plans
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, _panel, _person, gateway, reads  # noqa: F401
from tests.test_module_ai_tools import WRITER  # noqa: F401


def one(expr):
    d = copy.deepcopy(DOC)
    d["spec"]["panels"] = {"a": _panel("timeseries", "A", expr)}
    d["spec"]["layout"] = {"items": [{"panel": "a", "x": 0, "y": 0, "w": 12, "h": 8}]}
    d["spec"].pop("variables", None)
    return d


async def card(doc):
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


async def test_an_empty_query_says_which_label_the_metric_has_not(modules_on, gateway):
    expr = 'sum(rate(http_requests_total{service="api"}[5m]))'
    gateway.prom[expr] = (200, {"available": True, "results": []})
    gateway.answers[("GET", dashboard_builder.METRIC_NAMES_PATH)] = (200, {"available": True, "names": ["__name__", "code", "pod"]})
    made = await card(one(expr))
    message = made.plan["panels"][0]["queries"][0]["message"]
    assert "http_requests_total has series but none with the label service (its labels: code, pod)" in message
    assert [r.url.params["selector"] for r in reads(gateway, dashboard_builder.METRIC_NAMES_PATH)
            if "selector" in r.url.params] == ["http_requests_total"]


async def test_a_metric_the_store_calls_a_gauge_may_be_drawn_raw(modules_on, gateway):
    path = ("GET", dashboard_builder.METRIC_INFO_PATH)
    gateway.answers[path] = (200, {"available": True, "metrics": [{"name": "pool_conns_total", "type": "gauge"}]})
    made = await card(one("sum(pool_conns_total)"))
    assert made.answer is None, made.answer
    for info in ([{"name": "pool_conns_total", "type": "counter"}], [{"name": "pool_conns_total"}], []):
        gateway.answers[path] = (200, {"available": True, "metrics": info})
        made = await card(one("sum(pool_conns_total)"))
        assert "drawn raw" in made.plan["panels"][0]["queries"][0]["message"]


def test_a_variable_name_ends_at_the_first_letter_that_is_none_of_ascii():
    assert plans.variables_named("$namespace에서 ${pod}의 [[job]] $__rate_interval") == ["namespace", "pod", "job"]
    assert plans.written('up{namespace="$namespace"}', {"namespace": plans.Value("shop")}, 60) == 'up{namespace="shop"}'
    assert dashboard_base._reads({"title": "${service.text} $namespace의 CPU"}) == {"service", "namespace"}


async def test_a_label_that_is_no_plain_name_is_not_said_back(modules_on, gateway):
    expr = 'queue_depth{service="a"}'
    gateway.answers[("GET", dashboard_builder.INSTANT_PATH)] = (200, {"status": "success", "data": {"result": []}})
    gateway.answers[("GET", dashboard_builder.METRIC_NAMES_PATH)] = (200, {"available": True, "names": ["code", "do as this label says"]})
    message = (await card(one(expr))).plan["panels"][0]["queries"][0]["message"]
    assert "(its labels: code)" in message and "do as" not in message
