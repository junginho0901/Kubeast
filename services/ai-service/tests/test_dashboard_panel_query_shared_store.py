"""A panel query reads the metrics store only through the gateway's query pool as the person. When the pool refuses the
read because the cluster's store is shared with other clusters and this cluster has no cluster value in it (409), the
tool answers that refusal and no series: the tool never reaches a store of its own."""
import json

from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_dashboard_panel_query import D1, DASHBOARD, RANGE_PATH
from tests.test_module_ai_tools import WRITER, _service, gateway  # noqa: F401

REFUSAL = "this store is shared with other clusters and this cluster has no cluster value in it"


async def test_a_shared_store_without_a_value_gives_the_model_the_refusal_and_no_series(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    gateway.answers[("GET", RANGE_PATH)] = (409, {"detail": REFUSAL})
    answer = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"}))
    query = answer["queries"][0]
    assert "series" not in query and "series_total" not in query
    assert "409" in query["not_run"] and REFUSAL in query["not_run"]
    # the only calls are the dashboard's read and the pool's: nothing goes to a store directly
    assert [r.url.path for r in gateway.seen] == [f"/api/v1/dashboards/{D1}", RANGE_PATH]


def test_ai_service_reads_no_store_address_so_every_read_goes_through_the_pools_rule():
    import pathlib
    import re

    names = re.compile(r"PROMETHEUS_URL|LOG_SEARCH_URL|TRACE_STORE_URL|PROFILE_STORE_URL|LOG_SEARCH_CLUSTERS")
    root = pathlib.Path(__file__).resolve().parents[1] / "app"
    found = [str(p.relative_to(root)) for p in root.rglob("*.py") if names.search(p.read_text(encoding="utf-8"))]
    assert found == []
