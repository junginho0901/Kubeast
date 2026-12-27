"""What the query help checks by code, beyond the model's answer: a namespace that the cluster's list does not have is
not put in the box, data of another kind is pointed to its store, and the person's words come before the query shown."""
import re
from pathlib import Path

import pytest

from app.services.ai import screen_assist as sa
from app.services.ai import screen_assist_scope as scope
from tests.test_screen_assist import _client, _post

LIST = ["default", "kube-system", "shop-api", "shop-web"]


def _panel(store="prometheus", expr=""):
    return {"kind": "timeseries", "queries": [{"ref_id": "A", "store": store, "expr": expr}]}


def _answer(expr, **over):
    return {"say": "Done.", "actions": [{"id": "set_query", "args": {"ref_id": "A", "expr": expr}}], "ask": [], **over}


def _press(monkeypatch, answer, store="prometheus", panel=None, **body):
    client, model, audits, _ = _client(monkeypatch, answer=answer)
    r = _post(client, {"task": "write_query", "panel": panel or _panel(store), "actions": ["set_query"], "namespaces": LIST,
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
    [found] = out["namespace_held"]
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
    assert "namespace_held" not in out and "namespace_unchecked" not in out


def test_without_a_list_nothing_is_said_to_be_missing(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="shop"}'), namespaces=None)
    assert len(out["actions"]) == 1 and "namespace_held" not in out and "namespace_kept" not in out


def test_with_a_cut_list_the_query_goes_in_and_the_name_is_said_to_be_unchecked(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="shop"}'), namespaces_truncated=True)
    assert len(out["actions"]) == 1 and "namespace_held" not in out and out["namespace_unchecked"] == ["shop"]


def test_the_names_are_not_sent_to_the_model(monkeypatch):
    _, model, _ = _press(monkeypatch, _answer("up"), namespaces=["zz-only-listed"])
    assert "zz-only-listed" not in str(model.last)


@pytest.mark.parametrize("store", ["prometheus", "loki"])
def test_data_of_another_connected_kind_is_pointed_to(monkeypatch, store):
    wanted = "logs" if store == "prometheus" else "metrics"
    out, _, _ = _press(monkeypatch, {"say": "", "actions": [], "ask": [{"field": "range"}], "store": wanted}, store, other_stores=[wanted])
    assert out["store"] == wanted and out["actions"] == [] and out["ask"] == []


def test_a_query_given_with_another_kind_goes_in_and_the_kind_is_pointed_to(monkeypatch):
    expr = 'sum(count_over_time({app="a"}[5m]))'
    out, _, _ = _press(monkeypatch, _answer(expr, store="metrics"), "loki", other_stores=["metrics"])
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and out["store"] == "metrics"


@pytest.mark.parametrize("kind", ["traces", "metrics", "nonsense"])
def test_a_kind_that_is_not_another_connected_store_changes_nothing(monkeypatch, kind):
    out, _, _ = _press(monkeypatch, _answer("up", store=kind), other_stores=["logs"])
    assert "store" not in out and len(out["actions"]) == 1


def _told(task, store="prometheus", **body):
    return sa.build_messages(task, {"panel": _panel(store, 'up{namespace="old"}'), "text": "x", "namespaces": LIST, **body}, ["set_query"], None)[1]["content"]


def test_the_model_is_told_the_other_stores_and_never_to_suggest_one():
    told = _told("write_query", other_stores=["logs"]).split("ACTIONS:")[0]
    assert "Can also be asked here: logs." in told and '"store"' in told and "never suggest connecting" in told
    assert "No other kind of data can be asked from here" in _told("write_query", other_stores=[])


def test_the_persons_words_come_before_the_query_shown():
    assert "come before the query already there" in _told("write_query")
    assert "come before the query already there" not in _told("fix_query")


@pytest.mark.parametrize("task", ["write_query", "fix_query"])
def test_the_model_is_told_not_to_judge_whether_a_namespace_exists(task):
    assert "never say whether it exists" in _told(task)


def test_when_what_else_there_is_was_not_said_the_model_is_told_nothing_of_it():
    told = _told("write_query").split("ACTIONS:")[0]
    assert "other kind" not in told and "Can also be asked" not in told and "not connected" in told


def test_a_count_of_log_lines_is_said_to_be_log_data():
    assert "worked out of log lines is log data" in _told("write_query", other_stores=["logs"])
    assert "worked out of log lines is log data" in _told("write_query", "loki", other_stores=["metrics"])


def test_other_tasks_are_told_none_of_it():
    assert "RULES" not in _told("adjust")


def _mixed(monkeypatch, answer, stores=("prometheus", "loki"), exprs=("", ""), task="write_query", **body):
    client, model, audits, _ = _client(monkeypatch, answer=answer)
    panel = {"kind": "timeseries", "queries": [{"ref_id": r, "store": s, "expr": e} for r, s, e in zip("AB", stores, exprs)]}
    r = _post(client, {"task": task, "panel": panel, "actions": ["set_query", "set_unit"], "namespaces": LIST, "namespace_label": "k8s_namespace_name", **body})
    assert r.status_code == 200, r.text
    return r.json(), model, audits


def _set(ref, expr):
    return {"id": "set_query", "args": {"ref_id": ref, "expr": expr}}


def test_a_kind_the_panel_already_reads_is_not_another_one(monkeypatch):
    answer = {"say": "Done.", "actions": [_set("B", '{k8s_namespace_name="shop-api"} |= "error"')], "store": "logs"}
    out, model, _ = _mixed(monkeypatch, answer, other_stores=["logs"])
    assert [a["args"]["ref_id"] for a in out["actions"]] == ["B"] and "store" not in out
    told = model.last["messages"][1]["content"].split("ACTIONS:")[0]
    assert "Can also be asked here: logs" not in told


@pytest.mark.parametrize("store,expr", [
    ("victorialogs", 'k8s_namespace_name:in("shop-api","shop-web")'),
    ("victorialogs", 'k8s_namespace_name:in(shop-api, shop-web) error'),
    ("victorialogs", 'k8s_namespace_name:"shop"*'),
    ("victorialogs", 'k8s_namespace_name:=shop*'),
    ("victorialogs", 'k8s_namespace_name:in(_time:5m | fields k8s_namespace_name)'),
    ("victorialogs", 'k8s_namespace_name:seq("shop", "x")'),
    ("victorialogs", 'k8s_namespace_name:!shop'),
    ("prometheus", 'up{namespace="[[namespace]]"}'),
    ("prometheus", 'up{namespace=~"[[namespace]]"}'),
    ("loki", '{app="a"} | label_format namespace="{{.k8s_namespace_name}}"'),
    ("prometheus", 'up{namespace=~"shop.*|x"}'),
    ("prometheus", 'up{namespace=~"shop-api|shop-web"}'),
])
def test_what_is_no_one_name_is_left_alone(monkeypatch, store, expr):
    out, _, _ = _press(monkeypatch, _answer(expr), store)
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and "namespace_held" not in out


def test_each_name_of_an_in_list_is_checked(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('k8s_namespace_name:in("shop-api","shop")'), "victorialogs")
    assert out["actions"] == [] and out["namespace_held"][0]["names"] == ["shop"]
    assert out["namespace_held"][0]["choices"][0]["expr"] == 'k8s_namespace_name:in("shop-api","shop-web")'


@pytest.mark.parametrize("store,expr,names,first", [
    ("prometheus", 'up{namespace=~"shop"}', ["shop"], 'up{namespace=~"shop-api"}'),
    ("loki", '{k8s_namespace_name=~"shop"}', ["shop"], '{k8s_namespace_name=~"shop-api"}'),
    ("prometheus", 'up{namespace=~"shop-web|shop"}', ["shop"], 'up{namespace=~"shop-web|shop-api"}'),
    ("prometheus", 'up{namespace=~"shop|web"}', ["shop", "web"], None),
])
def test_a_pattern_of_plain_names_is_checked_like_the_names(monkeypatch, store, expr, names, first):
    out, _, _ = _press(monkeypatch, _answer(expr), store)
    assert out["actions"] == []
    [held] = out["namespace_held"]
    assert held["names"] == names
    assert (held["choices"][0]["expr"] if held["choices"] else None) == first


def test_every_query_of_an_answer_is_checked(monkeypatch):
    answer = {"say": "Done.", "actions": [_set("A", 'up{namespace="shop"}'), _set("B", 'up{namespace="web"}')]}
    out, _, audits = _mixed(monkeypatch, answer, ("prometheus", "prometheus"))
    assert out["actions"] == [] and [h["ref_id"] for h in out["namespace_held"]] == ["A", "B"]
    assert sum(1 for a in audits if a.get("error") == "namespace_not_listed") == 2 and out["tries"] == 1


def test_every_query_of_a_cut_list_is_said_to_be_unchecked(monkeypatch):
    answer = {"say": "Done.", "actions": [_set("A", 'up{namespace="one"}'), _set("B", 'up{namespace="two"}')]}
    out, _, _ = _mixed(monkeypatch, answer, ("prometheus", "prometheus"), namespaces_truncated=True)
    assert len(out["actions"]) == 2 and out["namespace_unchecked"] == ["one", "two"]


def test_a_query_of_the_change_task_is_checked_too(monkeypatch):
    answer = {"say": "Done.", "actions": [_set("A", '{k8s_namespace_name="shop"}')]}
    out, _, _ = _mixed(monkeypatch, answer, ("loki",), ("",), task="adjust")
    assert out["actions"] == [] and out["namespace_held"][0]["names"] == ["shop"]


BOX = 'kube_pod_info{namespace="kube-system"}'


@pytest.mark.parametrize("text", ["pods of the shop-api namespace", "shop-api에서 도는 파드", "Shop-API pods.", "I mean shop-api."])
def test_a_namespace_kept_from_the_box_when_the_words_name_another_goes_in_and_is_told(monkeypatch, text):
    expr = 'kube_pod_info{namespace="kube-system",phase="Running"}'
    out, _, audits = _mixed(monkeypatch, {"say": "Done.", "actions": [_set("A", expr)]}, ("prometheus",), (BOX,), text=text)
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and "namespace_held" not in out
    [kept] = out["namespace_kept"]
    assert kept["ref_id"] == "A" and kept["names"] == ["kube-system"] and kept["named"] == ["shop-api"] and kept["unseen"] is False
    assert kept["choices"] == [{"name": "shop-api", "expr": 'kube_pod_info{namespace="shop-api",phase="Running"}'}]
    assert not any(a.get("result") == "failure" for a in audits) and out["dropped"] == [] and out["tries"] == 1


def test_two_names_kept_from_the_box_still_say_which_name_the_words_hold(monkeypatch):
    box = 'up{namespace=~"kube-system|default"}'
    out, _, _ = _mixed(monkeypatch, {"say": "", "actions": [_set("A", box + " > 0")]}, ("prometheus",), (box,), text="shop-web 네임스페이스")
    [kept] = out["namespace_kept"]
    assert kept["names"] == ["kube-system", "default"] and kept["named"] == ["shop-web"] and kept["choices"] == []


@pytest.mark.parametrize("store,text,box,expr", [
    # the name of the words was taken out of the query
    ("prometheus", "leave kube-system out", 'up{namespace=~"shop-api|kube-system"}', 'up{namespace="shop-api"}'),
    ("prometheus", "kube-system은 빼고", 'up{namespace=~"shop-api|kube-system"}', 'up{namespace="shop-api"}'),
    # the name of the words is elsewhere in the query
    ("prometheus", "web 파드만", 'up{namespace="shop-api"}', 'up{namespace="shop-api",pod=~"web.*"}'),
    ("prometheus", "monitoring 잡만 보여줘", 'up{namespace="shop-api"}', 'up{namespace="shop-api",job="monitoring"}'),
    ("victorialogs", "lines that say shop-web", 'NOT k8s_namespace_name:="kube-system"', 'NOT k8s_namespace_name:="kube-system" "shop-web"'),
    # a name that is only a part of a longer one
    ("prometheus", "use web_requests_total instead", 'up{namespace="shop-api"}', 'web_requests_total{namespace="shop-api"}'),
    ("prometheus", "the host web.example.com", 'up{namespace="shop-api"}', 'up{namespace="shop-api",host!=""}'),
    ("prometheus", "example.web 호스트", 'up{namespace="shop-api"}', 'up{namespace="shop-api",host!=""}'),
    ("prometheus", "my_web 지표", 'up{namespace="shop-api"}', 'my{namespace="shop-api"}'),
])
def test_nothing_is_said_of_the_words_when_the_answer_follows_them(monkeypatch, store, text, box, expr):
    names = LIST + ["web", "monitoring"]
    out, _, _ = _mixed(monkeypatch, {"say": "Done.", "actions": [_set("A", expr)]}, (store,), (box,), text=text, namespaces=names)
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and "namespace_held" not in out and "namespace_kept" not in out


@pytest.mark.parametrize("task,text", [
    ("write_query", "shop-api 네임스페이스의 파드"),
    ("write_query", "pods of the shop-api namespace"),
    ("adjust", "shop-api로 바꿔줘"),
    ("write_query", "errors of shop-api"),
])
def test_the_query_of_the_box_given_back_alone_is_told_when_the_words_name_another(monkeypatch, task, text):
    out, _, _ = _mixed(monkeypatch, {"say": "Done.", "actions": [_set("A", BOX)]}, ("prometheus",), (BOX,), task=task, text=text)
    assert [a["args"]["expr"] for a in out["actions"]] == [BOX] and "namespace_held" not in out
    [kept] = out["namespace_kept"]
    assert kept["names"] == ["kube-system"] and kept["named"] == ["shop-api"]
    assert kept["choices"] == [{"name": "shop-api", "expr": 'kube_pod_info{namespace="shop-api"}'}]


@pytest.mark.parametrize("expr", [
    'sum(rate({app="a"} | json [5m])) / sum(rate({k8s_namespace_name="alpha"}[5m]))',
    'sum(rate({app="a"} | logfmt)) / sum(rate({k8s_namespace_name="alpha"}[5m]))',
])
def test_a_parser_stage_ends_at_a_range_or_a_bracket(monkeypatch, expr):
    out, _, _ = _press(monkeypatch, _answer(expr), "loki")
    assert out["actions"] == [] and out["namespace_held"][0]["names"] == ["alpha"]


def test_a_swap_reaches_the_query_after_a_parser_stage(monkeypatch):
    box = 'sum(rate({k8s_namespace_name="payments"} | logfmt [5m])) / sum(rate({k8s_namespace_name="payments"} [5m]))'
    out, _, _ = _mixed(monkeypatch, {"say": "", "actions": [_set("A", box)]}, ("loki",), (box,), text="shop-api 것", namespaces=LIST + ["payments"])
    assert [c["expr"] for c in out["namespace_kept"][0]["choices"]] == [box.replace("payments", "shop-api")]


def test_the_unknown_of_a_destination_is_no_name(monkeypatch):
    expr = 'istio_requests_total{destination_workload_namespace="unknown"}'
    out, _, _ = _press(monkeypatch, _answer(expr))
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and "namespace_held" not in out


def test_errors_of_another_name_over_an_unchanged_query_are_told(monkeypatch):
    box = 'up{namespace="shop-api"}'
    out, _, _ = _mixed(monkeypatch, {"say": "Done.", "actions": [_set("A", box)]}, ("prometheus",), (box,), text="errors of shop-web")
    assert [a["args"]["expr"] for a in out["actions"]] == [box]
    assert out["namespace_kept"][0]["choices"] == [{"name": "shop-web", "expr": 'up{namespace="shop-web"}'}]


def test_a_full_stop_ends_a_name(monkeypatch):
    out, _, _ = _mixed(monkeypatch, {"say": "", "actions": [_set("A", BOX + " > 0")]}, ("prometheus",), (BOX,), text="Show web.", namespaces=LIST + ["web"])
    assert out["namespace_kept"][0]["named"] == ["web"]


def test_a_fix_says_nothing_of_the_names_in_the_words(monkeypatch):
    out, _, _ = _mixed(monkeypatch, {"say": "", "actions": [_set("A", "sum(" + BOX + ")")]}, ("prometheus",), ("sum(" + BOX,), task="fix_query", text="pods of shop-api")
    assert len(out["actions"]) == 1 and "namespace_kept" not in out


def test_only_the_query_that_changed_is_told_of(monkeypatch):
    answer = {"say": "", "actions": [_set("A", BOX), _set("B", '{k8s_namespace_name="shop-api"} |= "error"')]}
    out, _, _ = _mixed(monkeypatch, answer, ("prometheus", "loki"), (BOX, ""), text="B: error lines of shop-api")
    assert len(out["actions"]) == 2 and "namespace_kept" not in out


@pytest.mark.parametrize("task,text", [("write_query", "average over 5 minutes"), ("fix_query", ""), ("adjust", "5분 평균으로")])
def test_an_unlisted_name_the_box_already_had_goes_in_and_is_told(monkeypatch, task, text):
    expr = 'rate(x{namespace="shop-old"}[5m])'
    out, _, audits = _mixed(monkeypatch, {"say": "", "actions": [_set("A", expr)]}, ("prometheus",), ('rate(x{namespace="shop-old"}[1m])',), task=task, text=text)
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and "namespace_held" not in out
    [kept] = out["namespace_kept"]
    assert kept["names"] == ["shop-old"] and kept["unseen"] is True and kept["named"] == []
    assert not any(a.get("result") == "failure" for a in audits)


@pytest.mark.parametrize("text,box,expr", [
    ("pods of shop-old", 'up{namespace="shop-old"}', 'up{namespace="shop-old"} > 0'),
    ("shop-old 파드", 'up{namespace="shop-old"}', 'up{namespace="shop-old"}'),
    ("only running", 'up{namespace="shop-old"}', 'up{namespace="shop-new"}'),
    ("only running", "", 'up{namespace="shop-old"}'),
    ("only running", 'up{namespace="shop-old"}', 'up{namespace=~"shop-old|shop-new"}'),
])
def test_an_unlisted_name_the_person_or_the_model_brings_is_still_held(monkeypatch, text, box, expr):
    out, _, _ = _mixed(monkeypatch, {"say": "", "actions": [_set("A", expr)]}, ("prometheus",), (box,), text=text)
    assert out["actions"] == [] and "namespace_held" in out and "namespace_kept" not in out


def test_a_name_already_in_the_query_is_not_offered(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace=~"shop-api|shop"}'))
    assert [c["name"] for c in out["namespace_held"][0]["choices"]] == ["shop-web"]


def test_a_query_of_a_cut_list_is_told_of_once(monkeypatch):
    box = 'up{namespace="shop-old"}'
    out, _, _ = _mixed(monkeypatch, {"say": "", "actions": [_set("A", box + " > 0")]}, ("prometheus",), (box,), text="shop-api pods", namespaces_truncated=True)
    assert [k["ref_id"] for k in out["namespace_kept"]] == ["A"] and "namespace_unchecked" not in out


@pytest.mark.parametrize("store,expr", [
    ("loki", '{app="a"} | json namespace="kubernetes.namespace_name" | namespace="shop-api"'),
    ("loki", '{app="a"} | logfmt namespace="ns"'),
    ("loki", '{app="a"} | logfmt --strict k8s_namespace_name="meta.ns"'),
    ("loki", '{app="a"} | json a="b|c", namespace="meta.ns"'),
    ("loki", '{app="a"} | label_format namespace="other_label"'),
    ("loki", '{app="a"} | drop namespace="zzz"'),
    ("loki", '{app="a"} | keep k8s_namespace_name="zzz"'),
    ("victorialogs", "NOT k8s_namespace_name:shop error"),
    ("victorialogs", "!k8s_namespace_name:shop error"),
    ("victorialogs", "error not k8s_namespace_name:=shop"),
    ("victorialogs", '! "k8s_namespace_name":="shop"'),
])
def test_a_path_of_a_parser_and_a_negation_are_no_names(monkeypatch, store, expr):
    out, _, _ = _press(monkeypatch, _answer(expr), store)
    assert [a["args"]["expr"] for a in out["actions"]] == [expr] and "namespace_held" not in out


@pytest.mark.parametrize("store,expr", [
    ("loki", '{app="a"} | json | namespace="shop"'),
    ("loki", '{app="a"} |= "| json" | namespace="shop"'),
    ("loki", '{namespace="shop"} | json'),
    ("victorialogs", "cannot k8s_namespace_name:shop"),
    ("victorialogs", "NOT error k8s_namespace_name:shop"),
    ("tempo", '{ .k8s.namespace.name = "shop" }'),
    ("tempo", '{ resource.k8s.namespace.name =~ "shop|shop-api" }'),
    ("tempo", '{.k8s.namespace.name=~"shop"}'),
    ("prometheus", 'up{exported_namespace="shop"}'),
    ("prometheus", 'up{kubernetes_namespace="shop"}'),
    ("prometheus", 'x{destination_workload_namespace="shop"}'),
])
def test_a_name_beside_those_is_still_held(monkeypatch, store, expr):
    out, _, _ = _press(monkeypatch, _answer(expr), store)
    assert out["actions"] == [] and out["namespace_held"][0]["names"] == ["shop"]


@pytest.mark.parametrize("expr", ['{ span.k8s.namespace.name = "shop" }', '{ .k8s.namespace.name =~ "shop.*" }', '{ resource.k8s.namespace.name != "shop" }'])
def test_other_traceql_writing_is_left_alone(monkeypatch, expr):
    out, _, _ = _press(monkeypatch, _answer(expr), "tempo")
    assert len(out["actions"]) == 1 and "namespace_held" not in out and "namespace_kept" not in out


def test_the_metric_labels_are_the_ones_the_coverage_map_reads():
    source = Path(__file__).resolve().parents[3] / "frontend/src/modules/dashboards/coverage/classify.ts"
    listed = re.search(r"NAMESPACE_LABELS = \[([^\]]*)\]", source.read_text()).group(1)
    assert tuple(re.findall(r"'([^']+)'", listed)) == scope.METRIC_LABELS


@pytest.mark.parametrize("text,box,expr", [
    ("only the ones that restarted", BOX, BOX),
    ("pods of kube-system", BOX, BOX),
    ("pods of my-shop-api-v2", BOX, BOX),
    ("shop-api and kube-system", BOX, BOX),
    ("pods of shop-api", BOX, 'kube_pod_info{namespace="shop-web"}'),
    ("pods of shop-api", "", BOX),
    ("all but shop-api", BOX, 'kube_pod_info{namespace!="shop-api"}'),
])
def test_what_does_not_show_a_name_kept_against_the_words_passes(monkeypatch, text, box, expr):
    out, _, _ = _mixed(monkeypatch, {"say": "Done.", "actions": [_set("A", expr)]}, ("prometheus",), (box,), text=text)
    assert len(out["actions"]) == 1 and "namespace_held" not in out and "namespace_kept" not in out


@pytest.mark.parametrize("store,expr,swapped", [
    ("loki", '{k8s_namespace_name="nightly"} |= "timeout"', '{k8s_namespace_name="%s"} |= "timeout"'),
    ("tempo", '{ resource.k8s.namespace.name = "nightly" && duration > 1s }', '{ resource.k8s.namespace.name = "%s" && duration > 1s }'),
    ("prometheus", 'kube_pod_info{namespace="nightly",pod!~"tmp.*"}', 'kube_pod_info{namespace="%s",pod!~"tmp.*"}'),
])
def test_a_word_that_fits_two_namespaces_offers_both_and_keeps_the_rest_of_the_query(monkeypatch, store, expr, swapped):
    out, _, _ = _press(monkeypatch, _answer(expr), store, namespaces=["web", "nightly-pay", "nightly-shop"])
    assert out["actions"] == []
    [found] = out["namespace_held"]
    assert [(c["name"], c["expr"]) for c in found["choices"]] == [(n, swapped % n) for n in ("nightly-pay", "nightly-shop")]


def test_each_query_of_a_panel_that_reads_two_stores_is_checked_by_its_own_stores_labels(monkeypatch):
    panel = {"kind": "timeseries", "queries": [{"ref_id": "A", "store": "prometheus", "expr": ""}, {"ref_id": "B", "store": "loki", "expr": ""}]}
    written = {"A": 'kube_pod_info{kubernetes_namespace="shop"}', "B": '{k8s_namespace_name="shop"} |= "error"'}
    answer = {"say": "Done.", "ask": [], "actions": [{"id": "set_query", "args": {"ref_id": ref, "expr": expr}} for ref, expr in written.items()]}
    out, _, _ = _press(monkeypatch, answer, panel=panel)
    assert [(h["ref_id"], h["names"]) for h in out["namespace_held"]] == [("A", ["shop"]), ("B", ["shop"])]
    assert out["actions"] == []


def test_a_trace_store_is_checked_by_the_attribute_the_screen_names_too():
    named = "resource.service.namespace"
    query = '{resource.service.namespace="shpo"}'
    assert [v for *_, v in scope.namespace_values("tempo", query, named)] == ["shpo"]
    assert scope.namespace_values("tempo", query) == []
    assert [v for *_, v in scope.namespace_values("tempo", '{resource.k8s.namespace.name="shpo"}', named)] == ["shpo"]
    # only a label's shape is read
    assert scope.namespace_values("tempo", '{a b="shpo"}', "a b") == []


def test_the_model_is_told_the_trace_attribute_the_screen_names():
    panel = {"queries": [{"ref_id": "A", "store": "tempo", "expr": ""}]}

    def told(label):
        return scope.named_line("write_query", panel, "errors in shop", ["shop"], label, [])

    assert "by resource.service.namespace;" in told("resource.service.namespace")
    # a log store's label is no trace attribute, and only a label's shape is written into the prompt
    for other in ("", "namespace", "kubernetes_namespace_name", "resource.a b"):
        assert "by resource.k8s.namespace.name;" in told(other)
