"""What the query help checks by code, beyond the model's answer: a namespace that the cluster's list does not have is
not put in the box, data of another kind is pointed to its store, and the person's words come before the query shown."""
import pytest

from app.services.ai import screen_assist as sa
from tests.test_screen_assist import _client, _post

LIST = ["default", "kube-system", "shop-api", "shop-web"]


def _panel(store="prometheus", expr=""):
    return {"kind": "timeseries", "queries": [{"ref_id": "A", "store": store, "expr": expr}]}


def _answer(expr, **over):
    return {"say": "Done.", "actions": [{"id": "set_query", "args": {"ref_id": "A", "expr": expr}}], "ask": [], **over}


def _press(monkeypatch, answer, store="prometheus", **body):
    client, model, audits, _ = _client(monkeypatch, answer=answer)
    r = _post(client, {"task": "write_query", "panel": _panel(store), "actions": ["set_query"], "namespaces": LIST,
                       "namespace_label": "k8s_namespace_name", **body})
    assert r.status_code == 200, r.text
    return r.json(), model, audits


@pytest.mark.parametrize("store,expr,swapped", [
    ("prometheus", 'kube_pod_info{namespace="shop"}', 'kube_pod_info{namespace="shop-api"}'),
    ("loki", '{k8s_namespace_name="shop"} |= "error"', '{k8s_namespace_name="shop-api"} |= "error"'),
    ("victorialogs", 'k8s_namespace_name:="shop" error', 'k8s_namespace_name:="shop-api" error'),
    ("victorialogs", 'k8s_namespace_name:=shop error', 'k8s_namespace_name:=shop-api error'),
    ("tempo", '{ resource.k8s.namespace.name = "shop" }', '{ resource.k8s.namespace.name = "shop-api" }'),
])
def test_a_namespace_that_is_not_listed_is_not_put_in_the_box_and_the_similar_names_are_offered(monkeypatch, store, expr, swapped):
    out, _, audits = _press(monkeypatch, _answer(expr), store)
    assert out["actions"] == []
    found = out["namespace"]
    assert found["names"] == ["shop"] and found["ref_id"] == "A" and found["expr"] == expr
    assert [c["name"] for c in found["choices"]] == ["shop-api", "shop-web"]
    assert found["choices"][0]["expr"] == swapped
    assert any(a["action"] == sa.AUDIT_ACTION and a.get("error") == "namespace_not_listed" for a in audits)
    assert out["tries"] == 1


@pytest.mark.parametrize("store,expr", [
    ("prometheus", 'kube_pod_info{namespace="shop-api"}'),
    ("prometheus", 'kube_pod_info{namespace=~"shop.*"}'),
    ("prometheus", 'kube_pod_info{namespace!="shop"}'),
    ("prometheus", 'kube_pod_info{namespace="$namespace"}'),
    ("prometheus", 'sum by (namespace) (kube_pod_info)'),
    ("loki", '{app="a"} |= `namespace="shop"`'),
    ("loki", '{app="a"} |= "namespace=\\"shop\\""'),
])
def test_what_names_no_unlisted_namespace_passes(monkeypatch, store, expr):
    out, _, _ = _press(monkeypatch, _answer(expr), store)
    assert [a["args"]["expr"] for a in out["actions"]] == [expr]
    assert "namespace" not in out and "namespace_unchecked" not in out


def test_without_a_list_nothing_is_said_to_be_missing(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="shop"}'), namespaces=None)
    assert len(out["actions"]) == 1 and "namespace" not in out


def test_with_a_cut_list_the_query_goes_in_and_the_name_is_said_to_be_unchecked(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="shop"}'), namespaces_truncated=True)
    assert len(out["actions"]) == 1 and "namespace" not in out and out["namespace_unchecked"] == ["shop"]


def test_the_names_are_not_sent_to_the_model(monkeypatch):
    _, model, _ = _press(monkeypatch, _answer("up"), namespaces=["zz-only-listed"])
    assert "zz-only-listed" not in str(model.last)


@pytest.mark.parametrize("store", ["prometheus", "loki"])
def test_data_of_another_connected_kind_is_pointed_to_and_no_query_is_put_in(monkeypatch, store):
    wanted = "logs" if store == "prometheus" else "metrics"
    out, _, _ = _press(monkeypatch, _answer("up", store=wanted), store, other_stores=[wanted])
    assert out["store"] == wanted and out["actions"] == [] and out["ask"] == [] and "namespace" not in out


@pytest.mark.parametrize("kind", ["traces", "metrics", "nonsense"])
def test_a_kind_that_is_not_another_connected_store_changes_nothing(monkeypatch, kind):
    out, _, _ = _press(monkeypatch, _answer("up", store=kind), other_stores=["logs"])
    assert "store" not in out and len(out["actions"]) == 1


def _told(task, store="prometheus", **body):
    return sa.build_messages(task, {"panel": _panel(store, 'up{namespace="old"}'), "text": "x", "namespaces": LIST, **body}, ["set_query"], None)[1]["content"]


def test_the_model_is_told_the_other_stores_and_never_to_suggest_one():
    told = _told("write_query", other_stores=["logs"]).split("ACTIONS:")[0]
    assert "Also connected: logs." in told and '"store"' in told and "never suggest connecting" in told
    assert "No other kind of data is connected" in _told("write_query", other_stores=[])


def test_the_persons_words_come_before_the_query_shown():
    assert "come before the query already there" in _told("write_query")
    assert "come before the query already there" not in _told("fix_query")


@pytest.mark.parametrize("task", ["write_query", "fix_query"])
def test_the_model_is_told_not_to_judge_whether_a_namespace_exists(task):
    assert "never say whether it exists" in _told(task)


def test_other_tasks_are_told_none_of_it():
    assert "RULES" not in _told("adjust")
