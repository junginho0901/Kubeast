"""The words of a query press: the namespaces among them, the units a panel can take, and what is not said."""
import pytest

from app.services.ai import screen_assist as sa
from app.services.ai import screen_assist_scope as scope

SPACES = ["harbor-tools", "quillfish"]
STORES = [("prometheus", "up", "namespace"), ("loki", '{job="x"}', "k8s_namespace"), ("tempo", "{}", "resource.k8s.namespace.name"),
          ("victorialogs", "*", "k8s_namespace")]


def _built(task="write_query", text="errors of quillfish", store="prometheus", expr="", namespaces=SPACES, **more):
    body = {"task": task, "text": text, "panel": {"kind": "timeseries", "queries": [{"ref_id": "A", "store": store, "expr": expr}]},
            "namespaces": namespaces, "namespace_label": "k8s_namespace", "labels": [], "metrics": [], **more}
    return sa.build_messages(task, body, ["set_query", "set_unit"], None)[1]["content"]


@pytest.mark.parametrize("store, _expr, label", STORES)
@pytest.mark.parametrize("task", ["write_query", "fix_query", "adjust"])
def test_a_namespace_in_the_words_is_said_with_the_stores_label(task, store, _expr, label):
    assert f"Namespaces in the person's words: <<<quillfish>>>. Filter one meant as a namespace by {label};" in _built(task, store=store)


@pytest.mark.parametrize("over", [{"namespaces": None}, {"namespaces": ["harbor-tools"]}, {"text": "errors of quillfish-api"}, {"task": "adjust_view"}])
def test_nothing_is_said_of_a_name_that_is_not_known_to_be_a_namespace(over):
    task = over.pop("task", "write_query")
    assert scope.named_line(task, {"queries": []}, over.get("text", "errors of quillfish"), over.get("namespaces", SPACES), "", []) == ""


def test_a_name_in_a_cut_list_is_still_said_and_no_other_name_of_the_list_is():
    said = _built(namespaces_truncated=True)
    assert "<<<quillfish>>>" in said and "harbor-tools" not in said


@pytest.mark.parametrize("store, expr, rewritten", [
    ("prometheus", 'up{app="quillfish"}', 'up{namespace="quillfish"}'),
    ("loki", '{service_name="quillfish"} |= "error"', '{k8s_namespace="quillfish"} |= "error"'),
    ("tempo", '{ resource.service.name = "quillfish" }', '{ resource.k8s.namespace.name = "quillfish" }'),
    ("victorialogs", 'app:="quillfish" error', 'k8s_namespace:="quillfish" error'),
])
def test_a_named_namespace_given_to_another_label_is_offered_rewritten(store, expr, rewritten):
    answer = {"say": "", "actions": [{"id": "set_query", "args": {"ref_id": "A", "expr": expr}}], "dropped": [], "ask": []}
    got, held = scope.check(answer, None, task="write_query", panel={"queries": [{"ref_id": "A", "store": store, "expr": ""}]}, other_stores=None,
                            namespaces=SPACES, truncated=False, log_label="k8s_namespace", words="errors of quillfish", labels=[])
    assert got["actions"] == answer["actions"] and not held
    assert [(o["expr"], o["was"]) for o in got["namespace_elsewhere"]] == [(rewritten, expr)]


@pytest.mark.parametrize("expr", [
    'up{namespace="quillfish"}', 'up{app!="quillfish"}', 'up{app="quillfish-api"}', 'up{namespace="harbor-tools",app="quillfish"}',
    'up{namespace="quillfish"} # app="quillfish"', '{job="x"} | json a="quillfish"', 'up{app="harbor-tools"}',
])
def test_no_rewrite_is_offered_where_the_name_is_not_given_to_another_label(expr):
    assert scope.elsewhere("loki", expr, ["quillfish"], "", []) == []


def test_every_unit_of_the_list_is_said_and_taken():
    said = _built("adjust", text="show it in bytes")
    for unit in ("bytes", "ms", "percentunit", "percent", "reqps", "binBps"):
        assert f" {unit} " in said
        assert sa.check_action({"id": "set_unit", "args": {"unit": unit}}, registered=["set_unit"], panel={}) == ({"id": "set_unit", "args": {"unit": unit}}, "")
    assert all(sa._UNIT.fullmatch(u) or u == "µs" for u in sa.UNIT_IDS)


def test_a_box_with_a_query_is_told_a_new_question_carries_nothing_over_and_an_empty_box_is_not():
    assert sa.NEW_QUESTION in _built("adjust", expr='up{namespace="harbor-tools"}')
    assert sa.NEW_QUESTION not in _built("adjust") and sa.NEW_QUESTION not in _built("write_query", expr="up")


def test_a_screen_with_facts_is_told_no_empty_field():
    panel = {"kind": "timeseries", "unit": "", "queries": [{"ref_id": "A", "store": "prometheus", "expr": "up", "hidden": False}], "error": "", "empty": False, "thresholds": []}
    said = sa.build_messages("adjust", {"panel": panel, "facts": {"time_zone": "UTC"}, "answers": {}}, ["set_unit"], None)[1]["content"].split("SCREEN: <<<")[1]
    assert '"queries": [{"ref_id": "A", "store": "prometheus", "expr": "up"}]' in said
    assert not any(f'"{k}":' in said for k in ("unit", "hidden", "error", "empty", "thresholds", "answers"))
