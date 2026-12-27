"""A panel that names a template panel ("from") takes its queries, unit and variables (dashboard_fill.expand, the
builder's card): every panel of every shipped template expands, one a cluster lacks a metric for is left out and said,
and a variable of the same name with another meaning stops the write."""
import copy
import json
from pathlib import Path

from app.services.ai import dashboard_builder, dashboard_draft, dashboard_fill, module_ai_tools
from app.services.ai import dashboard_plan as plans
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, _person, gateway, reads  # noqa: F401
from tests.test_module_ai_tools import WRITER  # noqa: F401

FILES = Path(__file__).resolve().parents[2] / "dashboards-service-go" / "internal" / "templates" / "files"
TEMPLATES = [json.loads(p.read_text(encoding="utf-8")) for p in sorted(FILES.glob("*.json"))]


def required(template):
    exprs = [q.get("expr", "") for p in template["dashboard"]["spec"]["panels"].values() for q in p.get("queries", [])]
    return sorted({n for e in exprs for n in dashboard_fill.metric_names_of(e)} - set(template.get("optional", [])))


for _t in TEMPLATES:
    _t["requires"] = required(_t)  # as the templates list answers them


def board(panels, variables=None):
    d = copy.deepcopy(DOC)
    d["metadata"]["name"] = "from-templates"
    d["spec"]["panels"] = panels
    d["spec"]["layout"] = {"items": []}
    d["spec"].pop("variables", None)
    if variables is not None:
        d["spec"]["variables"] = variables
    return d


def test_every_panel_of_every_template_expands_with_the_variables_it_reads():
    assert len(TEMPLATES) >= 15
    for t in TEMPLATES:
        spec = t["dashboard"]["spec"]
        doc = board({pid: {"from": f'{t["id"]}/{pid}'} for pid in spec["panels"]})
        out, taken, not_put, problems = dashboard_fill.expand(doc, TEMPLATES)
        assert (not_put, problems) == ([], []), t["id"]
        assert set(taken) == set(spec["panels"])
        declared = [v["name"] for v in out["spec"].get("variables", [])]
        assert declared == [v["name"] for v in spec.get("variables", []) if v["name"] in declared], t["id"]  # their order
        values = plans.values_of(out)
        for pid, panel in out["spec"]["panels"].items():
            assert panel == spec["panels"][pid]
            for q in panel.get("queries", []):
                try:
                    plans.written(q["expr"], values, 3600)
                except plans.Unchecked:
                    pass  # several values outside a matcher: the screens write it
    assert doc["spec"]["panels"]  # the document given is not changed
    assert all(set(p) == {"from"} for p in doc["spec"]["panels"].values())


def test_the_first_value_and_the_title_are_the_model_s():
    doc = board({"a": {"from": "k8s-app/cpu", "title": "Shop CPU", "queries": [{"expr": "up"}]}},
                [{"name": "namespace", "current": "shop"}, {"name": "deployment", "current": "web"}])
    out, _taken, _not_put, problems = dashboard_fill.expand(doc, TEMPLATES)
    assert problems == []
    panel = out["spec"]["panels"]["a"]
    assert panel["title"] == "Shop CPU" and "container_cpu_usage_seconds_total" in panel["queries"][0]["expr"]
    namespace, deployment = out["spec"]["variables"]
    assert (namespace["name"], namespace["current"], namespace["kind"]) == ("namespace", {"text": "shop", "value": "shop"}, "query")
    assert deployment["current"]["value"] == "web" and "$namespace" in deployment["query"]["expr"]


def test_a_variable_of_the_same_name_with_another_meaning_stops_the_write():
    own = {"name": "namespace", "kind": "custom", "options": [{"text": "shop", "value": "shop"}]}
    out, taken, _not_put, problems = dashboard_fill.expand(board({"a": {"from": "k8s-app/cpu"}}, [own]), TEMPLATES)
    assert taken == {} and len(problems) == 1 and "$namespace" in problems[0]
    assert out["spec"]["variables"] == [own]
    # two templates that define the name differently, in one write
    k8s = next(t for t in TEMPLATES if t["id"] == "k8s-workloads")
    pid = next(p for p, v in k8s["dashboard"]["spec"]["panels"].items() if "$namespace" in json.dumps(v))
    both = board({"a": {"from": "k8s-app/cpu"}, "b": {"from": f"k8s-workloads/{pid}"}})
    _out, _taken, _not_put, problems = dashboard_fill.expand(both, TEMPLATES)
    assert len(problems) == 1 and problems[0].startswith("panel b:")


def test_a_panel_whose_metric_is_not_there_is_not_put_and_a_changed_panel_stays():
    doc = board({"a": {"from": "k8s-nodes/load"}, "b": {"from": "k8s-network/rx"}, "c": {"from": "no-such/panel"}})
    doc["spec"]["layout"] = {"items": [{"panel": "a", "x": 0, "y": 0, "w": 12, "h": 8}]}
    have = {"container_network_receive_bytes_total"}
    out, taken, not_put, problems = dashboard_fill.expand(doc, TEMPLATES, names=have)
    assert list(taken) == ["b"] and len(problems) == 1 and "no-such/panel" in problems[0]
    assert [(r["panel"], r["metrics"]) for r in not_put] == [("a", ["node_load1"])]
    assert "a" not in out["spec"]["panels"] and out["spec"]["layout"]["items"] == []
    held = {"kind": "text", "title": "was"}
    out, _taken, _not_put, _problems = dashboard_fill.expand(board({"a": {"from": "k8s-nodes/load"}}), TEMPLATES, names=have, keep={"a": held})
    assert out["spec"]["panels"]["a"] == held
    # not known which metrics are there: the check's reads decide
    assert dashboard_fill.expand(board({"a": {"from": "k8s-nodes/load"}}), TEMPLATES)[2] == []


async def make(gateway, doc, names, **args):
    gateway.answers[("GET", dashboard_builder.TEMPLATES_PATH)] = (200, {"items": TEMPLATES})
    gateway.answers[("GET", dashboard_builder.METRIC_NAMES_PATH)] = (200, {"available": True, "values": names})
    return await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc, **args},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)


async def test_the_card_holds_the_panels_themselves_and_says_where_they_came_from(modules_on, gateway):
    names = ["node_load1", "node_cpu_seconds_total", "node_memory_MemAvailable_bytes", "node_memory_MemTotal_bytes"]
    doc = board({"load": {"from": "k8s-nodes/load"}, "lost": {"from": "k8s-network/rx", "title": "Received"}})
    made = await make(gateway, doc, names)
    assert made.answer is None
    stored = made.args["dashboard"]["spec"]
    assert list(stored["panels"]) == ["load"] and "from" not in stored["panels"]["load"]
    assert stored["panels"]["load"]["queries"][0]["expr"].startswith(("node_load1", "sum", "max", "avg"))
    notes = {(n["code"], n["panel"], n["before"]) for n in made.plan["filled"] if "template" in n["code"]}
    assert notes == {("from_template", "load", "Kubernetes nodes"), ("template_not_put", "Received", "container_network_receive_bytes_total")}
    assert dashboard_builder.pending_fields(made.plan)["not_put"] == [
        {"panel": "Received", "why": "no_metric", "missing": "container_network_receive_bytes_total"}]
    assert len(reads(gateway, dashboard_builder.TEMPLATES_PATH)) == 1 and len(reads(gateway, dashboard_builder.METRIC_NAMES_PATH)) == 1


async def test_a_write_with_nothing_left_or_an_unknown_name_is_answered_without_a_card(modules_on, gateway):
    made = await make(gateway, board({"a": {"from": "k8s-network/rx"}}), ["up"])
    answer = json.loads(made.answer)
    assert made.plan is None and answer["status"] == "invalid" and "container_network_receive_bytes_total" in answer["problems"][-1]
    made = await make(gateway, board({"a": {"from": "nope/nope"}}), ["up"])
    assert "nope/nope" in json.loads(made.answer)["problems"][0]


def test_the_draft_prompt_says_how_a_template_panel_is_named():
    assert '{"from": "template/panel"}' in dashboard_draft.SYSTEM
