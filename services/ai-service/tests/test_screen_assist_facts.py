"""What the screen-assist route makes of a request's facts, and what it sends back beside the actions: notices, look_for,
cut, the unit held with a held query, and the explanation that reads nothing."""
import json
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from app import api_screen_assist as api
from app.services.ai import screen_assist as sa
from app.services.ai import screen_assist_scope as scope
from tests.test_screen_assist import _client, _post


def _panel(store="prometheus", expr="", kind="timeseries"):
    return {"kind": kind, "queries": [{"ref_id": "A", "store": store, "expr": expr}]}


def _answer(expr, *more, **over):
    return {"say": "Done.", "actions": [{"id": "set_query", "args": {"ref_id": "A", "expr": expr}}, *more], "ask": [], **over}


def _press(monkeypatch, answer, store="prometheus", **body):
    client, model, audits, gateway = _client(monkeypatch, answer=answer)
    r = _post(client, {"task": "write_query", "panel": _panel(store), "actions": ["set_query", "set_unit", "set_kind"], **body})
    assert r.status_code == 200, r.text
    return r.json(), model, audits


def _prompt(model):
    return model.last["messages"][1]["content"]


ODD_FACTS = [
    "not an object", ["a"], 7,
    {"unknown": {"deep": [1]}, "time_zone": 5, "namespace": {"a": 1}, "clusters_named": "x", "stores": [1, None], "lists": {"of": "metrics"},
     "levels": [], "result": {"ref": "A", "rows": -1}, "drawn": "many", "filters": [{"n": "1"}], "variables": [{}]},
    {"lists": [{"of": "labels", "state": "ok", "names": [f"label_{i:04d}_{'x' * 60}" for i in range(250)]}]},
]


@pytest.mark.parametrize("facts", ODD_FACTS, ids=["text", "list", "number", "shapes", "17kb"])
def test_facts_of_any_shape_are_taken(monkeypatch, facts):
    out, model, _ = _press(monkeypatch, _answer("up"), facts=facts)
    assert [a["id"] for a in out["actions"]] == ["set_query"] and model.calls == 1
    assert len(_prompt(model).split("FACTS (")[-1].encode()) < 17 * 1024


def test_a_request_without_facts_is_asked_as_it_was(monkeypatch):
    _, model, _ = _press(monkeypatch, _answer("up"))
    assert "FACTS" not in _prompt(model)


def test_the_facts_go_at_the_end_in_words(monkeypatch):
    facts = {
        "time_zone": "Asia/Seoul", "namespace": "payments", "clusters_named": [{"name": "east-one", "is": "other"}],
        "stores": [{"signal": "traces", "kind": "jaeger", "metrics_query": False}],
        "lists": [{"of": "metrics", "ref": "A", "state": "ok", "cut": True, "looked_for": ["restart"]},
                  {"of": "labels", "ref": "B", "state": "ok", "names": ["zz_label", "bad>>>name"]},
                  {"of": "metadata", "ref": "B", "state": "ok", "names": ["sev_x"]},
                  {"of": "variable:pod", "state": "failed"}],
        "result": {"ref": "A", "rows": 0}, "drawn": {"series": 0, "log_lines": 500},
    }
    _, model, _ = _press(monkeypatch, _answer("up"), facts=facts)
    prompt = _prompt(model)
    said = prompt.split("FACTS (of the screen and this server):\n")[1]
    assert prompt.endswith(said)
    for part in ("time zone Asia/Seoul", "<<<payments>>> picked", "<<<east-one>>>", "answers no metrics query", "is cut",
                 '"look_for": [{"list": "metrics"', "<<<restart>>>", "<<<zz_label>>>", "| name=\"value\"", "were not received",
                 "returned 0 rows", "0 series, 500 log lines"):
        assert part in said, part
    assert "bad>>>" not in said


@pytest.mark.parametrize("name", ["detected_level", "severity"])
def test_the_level_filter_is_given_as_the_store_reads_it(monkeypatch, name):
    flt = f'| {name}=~"(?i)(error|fatal)"'
    facts = {"levels": {"lines": 100, "with_level": 88, "name": name, "kind": "metadata", "values": [{"value": "error", "lines": 12}],
                        "filters": {"error": flt}, "text_filters": {"error": "|~ `level=error`"}}}
    _, model, _ = _press(monkeypatch, _answer('{app="a"}'), "loki", facts=facts)
    assert f"<<<{flt}>>>" in _prompt(model) and "never search the line" in _prompt(model)


def test_lines_with_no_level_are_searched_by_their_words(monkeypatch):
    facts = {"levels": {"lines": 100, "with_level": 0, "text_filters": {"error": "|~ `level=error`"}}}
    _, model, _ = _press(monkeypatch, _answer('{app="a"}'), "loki", facts=facts)
    assert "<<<|~ `level=error`>>>" in _prompt(model)


# ---- the explanation ------------------------------------------------------------------------------------------------

def _explain(monkeypatch, queries, facts=None, status=200):
    client, model, audits, gateway = _client(monkeypatch, answer={"say": "It rises.", "actions": []})
    read = []

    async def fetch_for(authorization):
        async def fetch(query, start, end, step, cluster, source="", store="prometheus", dashboard=""):
            read.append((store, query, dashboard))
            body = {"series": [{"metric": {"a": "b"}, "points": [{"t": 1, "v": 2}]}], "seriesTotal": 3, "results": [], "available": True}
            return status, json.dumps(body).encode()
        return fetch

    monkeypatch.setattr(api, "fetch_range", fetch_for)
    r = _post(client, {"task": "explain_panel", "panel": {"kind": "logs", "queries": queries}, "window": {"start": 1000, "end": 4600, "step": 60},
                       **({"facts": facts} if facts is not None else {})})
    assert r.status_code == 200, r.text
    return r.json(), model, read


def _q(store, expr, ref="A"):
    return {"ref_id": ref, "store": store, "expr": expr}


@pytest.mark.parametrize("queries", [
    [_q("loki", '{app="a"} |= "x"')], [_q("victorialogs", "error")], [_q("tempo", "{ status = error }")], [],
])
def test_a_panel_with_nothing_to_read_or_drawn_asks_no_model(monkeypatch, queries):
    out, model, read = _explain(monkeypatch, queries)
    assert model.calls == 0 and read == [] and out["say"] == "" and out["invalid"] is False
    assert out["summary"]["reads"] == 0


def test_a_read_that_was_refused_asks_no_model(monkeypatch):
    out, model, _ = _explain(monkeypatch, [_q("prometheus", "up")], status=403)
    assert model.calls == 0 and "403" in out["summary"]["notes"][0]


def test_lines_the_screen_drew_are_explained_from_their_count(monkeypatch):
    out, model, read = _explain(monkeypatch, [_q("loki", '{app="a"}')], facts={"drawn": {"log_lines": 40}})
    assert model.calls == 1 and read == [] and "40 log lines" in _prompt(model) and out["say"] == "It rises."


@pytest.mark.parametrize("store,expr", [
    ("loki", 'sum(count_over_time({app="a"}[5m]))'), ("victorialogs", "error | stats count()"), ("tempo", "{ } | rate()"),
])
def test_a_log_or_trace_count_is_read_by_the_server_and_summarised(monkeypatch, store, expr):
    out, model, read = _explain(monkeypatch, [_q(store, expr)])
    assert read == [(store, expr, "d1")] and model.calls == 1
    assert out["summary"]["queries"][0]["series_total"] == 3
    assert out.get("evidence") is None


# ---- beside the actions ---------------------------------------------------------------------------------------------

def test_a_held_query_takes_its_unit_and_kind_with_it(monkeypatch):
    more = [{"id": "set_unit", "args": {"unit": "bytes"}}, {"id": "set_kind", "args": {"kind": "stat"}}]
    out, _, audits = _press(monkeypatch, _answer('up{namespace="shopp"}', *more), namespaces=["shop"])
    assert out["actions"] == []
    assert out["namespace_held"][0]["with"] == more
    assert "set_query" not in [x["id"] for h in out["namespace_held"] for x in h["with"]]
    assert out["tries"] == 1  # a held answer is a try too
    assert {a["after"]["action"] for a in audits if a["action"] == sa.AUDIT_ACTION and a.get("result", "success") == "success"} == {"set_unit", "set_kind"}


def test_a_query_that_goes_in_keeps_its_unit_beside_it(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer("up", {"id": "set_unit", "args": {"unit": "bytes"}}), namespaces=["shop"])
    assert [a["id"] for a in out["actions"]] == ["set_query", "set_unit"] and "namespace_held" not in out


def test_a_metrics_query_of_a_store_that_answers_none_is_not_put_in(monkeypatch):
    facts = {"stores": [{"signal": "traces", "kind": "jaeger", "metrics_query": False}]}
    out, _, _ = _press(monkeypatch, _answer("{ } | rate()", {"id": "set_unit", "args": {"unit": "reqps"}}), "tempo", facts=facts)
    assert out["actions"] == [] and out["notices"] == [{"id": "no_metrics_query", "args": {"kind": "jaeger"}}]
    out, _, _ = _press(monkeypatch, _answer("{ status = error }"), "tempo", facts=facts)
    assert len(out["actions"]) == 1 and "notices" not in out


def test_another_namespace_than_the_picked_one_and_a_cluster_name_are_noticed(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="web"}'), facts={"namespace": "shop"}, namespaces=["shop", "web"])
    assert out["notices"] == [{"id": "other_namespace", "args": {"name": "web", "chosen": "shop"}}]
    out, _, _ = _press(monkeypatch, _answer('up{namespace="east"}'), facts={"clusters_named": [{"name": "east", "is": "other"}]},
                       namespaces=["shop"])
    assert out["notices"] == [{"id": "cluster_name", "args": {"name": "east"}}] and out["actions"] == []


def test_look_for_is_taken_for_a_cut_list_only(monkeypatch):
    asked = [{"list": "metrics", "word": "restart"}, {"list": "metrics", "word": "old"}, {"list": "labels", "word": "pod"},
             {"list": "metrics", "word": "two words"}, {"list": "metrics", "word": "restart"}, 4]
    lists = [{"of": "metrics", "state": "ok", "cut": True, "looked_for": ["old"]}, {"of": "labels", "state": "ok"}]
    out, _, _ = _press(monkeypatch, {"say": "", "actions": [], "look_for": asked}, facts={"lists": lists})
    assert out["look_for"] == [{"list": "metrics", "word": "restart"}] and out["notices"] == [{"id": "list_cut"}]


def test_a_list_that_was_not_read_is_noticed(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer("up"), facts={"lists": [{"of": "labels", "state": "loading"}]})
    assert out["notices"] == [{"id": "list_unread"}] and "look_for" not in out


def _cut(monkeypatch, content, task="explain_transform"):
    client, model, audits, _ = _client(monkeypatch, answer=content)
    real = model.create

    async def create(**kw):
        response = await real(**kw)
        response.choices[0].finish_reason = "length"
        return response

    model.chat = SimpleNamespace(completions=SimpleNamespace(create=create))
    return _post(client, {"task": task}).json(), audits


@pytest.mark.parametrize("content,say", [
    ('{"say":"The panel shows', "The panel shows"), ('{"say": "a \\"b\\" and \\', 'a "b" and '), ('{"say":"\\u00', ""),
])
def test_an_answer_that_ended_at_its_length_keeps_what_it_said_and_says_it_was_cut(monkeypatch, content, say):
    out, audits = _cut(monkeypatch, content)
    assert out["cut"] is True and out["say"] == say and out["invalid"] is (not say)
    assert [a for a in audits if a["action"] == "ai.chat.complete"][0]["after"]["finish_reason"] == "length"


def test_a_cut_answer_that_was_to_change_the_panel_keeps_no_sentence(monkeypatch):
    out, _ = _cut(monkeypatch, '{"say":"I wrote the query.","actions":[{"id":"set_query","args":{"ref_id":"A","expr":"sum(up)"}},{"id":"set', "write_query")
    assert out["invalid"] is True and out["cut"] is True and out["say"] == "" and out["actions"] == []


# ---- the dashboard's view -------------------------------------------------------------------------------------------

VIEW = {"variables": [{"name": "env", "label": "env", "options": ["dev", "prod", "qa"], "value": ["dev"]},
                      {"name": "one", "label": "one", "options": ["a", "b"], "value": ["a"]}], "filters": [{"key": "pod", "operator": "="}]}
VIEW_FACTS = {"variables": [{"name": "env", "multi": True}, {"name": "one", "multi": False}],
              "filters": [{"n": 1, "key": "pod", "op": "=", "fixed": False}, {"n": 2, "key": "job", "op": "=", "fixed": True}]}


@pytest.mark.parametrize("action,args,reason", [
    ({"id": "remove_filter", "args": {"n": 1}}, {"n": 1}, ""),
    ({"id": "remove_filter", "args": {"n": 2}}, None, "fixed_filter"),
    ({"id": "remove_filter", "args": {"n": 3}}, None, "unknown_filter"),
    ({"id": "set_variable", "args": {"name": "env", "values": ["prod", "qa"]}}, {"name": "env", "values": ["prod", "qa"]}, ""),
    ({"id": "set_variable", "args": {"name": "one", "values": ["b"]}}, {"name": "one", "value": "b"}, ""),
    ({"id": "set_variable", "args": {"name": "one", "values": ["a", "b"]}}, None, "not_multi"),
    ({"id": "set_variable", "args": {"name": "env", "values": ["prod", "live"]}}, None, "value_not_listed"),
    ({"id": "set_variable", "args": {"name": "env", "reset": True}}, {"name": "env", "reset": True}, ""),
    ({"id": "set_variable", "args": {"name": "env", "value": "qa"}}, {"name": "env", "value": "qa"}, ""),
])
def test_the_views_filters_come_off_and_variables_take_several(monkeypatch, action, args, reason):
    client, model, _, _ = _client(monkeypatch, answer={"say": "ok", "actions": [action]})
    r = _post(client, {"task": "adjust_view", "actions": ["add_filter", "set_variable", "remove_filter"], "view": VIEW, "facts": VIEW_FACTS})
    assert r.status_code == 200, r.text
    assert [a["args"] for a in r.json()["actions"]] == ([args] if args else [])
    assert [d["reason"] for d in r.json()["dropped"]] == ([reason] if reason else [])
    assert "- remove_filter:" in _prompt(model) and '"values":' in _prompt(model)


def test_an_older_screen_is_offered_the_view_as_it_was(monkeypatch):
    client, model, _, _ = _client(monkeypatch, answer={"say": "ok", "actions": [{"id": "set_variable", "args": {"name": "env", "values": ["qa", "prod"]}}]})
    r = _post(client, {"task": "adjust_view", "actions": ["add_filter", "set_variable"], "view": VIEW})
    assert r.json()["actions"] == [] and "remove_filter" not in _prompt(model) and '"values":' not in _prompt(model)


# ---- the names a query reads ----------------------------------------------------------------------------------------

def _values(expr, store="victorialogs"):
    return [v for *_, v in scope.namespace_values(store, expr, "k8s_namespace_name")]


@pytest.mark.parametrize("expr,found", [
    ('{k8s_namespace_name in ("alpha","beta")} error', ["alpha", "beta"]),
    ('k8s_namespace_name:(alpha OR beta)', ["alpha", "beta"]),
    ('k8s_namespace_name:(alpha beta)', []),
    ('NOT (k8s_namespace_name:shop) error', []),
    ('!(level:x OR k8s_namespace_name:shop)', []),
    ('(k8s_namespace_name:shop OR level:x)', ["shop"]),
    ('!(a) k8s_namespace_name:shop', ["shop"]),
])
def test_logsql_lists_groups_and_negations(expr, found):
    assert _values(expr) == found


def test_a_value_with_a_slash_is_no_namespace():
    assert _values('cw{namespace="AWS/EC2"}', "prometheus") == []


def test_a_name_used_as_the_start_of_another_is_not_asked_about(monkeypatch):
    client, _, _, _ = _client(monkeypatch, answer=_answer('up{namespace="shop",pod=~"web-.*"}'))
    r = _post(client, {"task": "write_query", "panel": _panel(expr='up{namespace="shop"}'), "actions": ["set_query"],
                       "namespaces": ["shop", "web"], "text": "only the web pods"})
    assert "namespace_kept" not in r.json() and len(r.json()["actions"]) == 1


def test_without_a_list_the_names_the_query_reads_are_said_to_be_unchecked(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="shop"}'), namespaces=None)
    assert out["namespace_unchecked"] == ["shop"]
    out, _, _ = _press(monkeypatch, _answer("up"), namespaces=None)
    assert "namespace_unchecked" not in out


def test_the_rules_allow_leaving_a_namespace_out():
    words = scope.rules("write_query", _panel(), None)
    assert "with = unless their words ask to leave it out" in words


# ---- what was not read, or only in part -----------------------------------------------------------------------------

@pytest.mark.parametrize("names", [[f"n{i:03d}" for i in range(250)], ["app", "kubernetes.labels.app.kubernetes.io/name"], ["app", "x" * 65]])
def test_a_list_whose_names_were_not_all_taken_is_said_to_be_cut(monkeypatch, names):
    _, model, _ = _press(monkeypatch, _answer("up"), facts={"lists": [{"of": "labels", "ref": "B", "state": "ok", "names": names}]})
    assert "is cut" in _prompt(model)


def test_levels_of_no_line_are_not_said_to_be_missing(monkeypatch):
    facts = {"levels": {"lines": 0, "with_level": 0, "text_filters": {"error": "|~ `level=error`"}}}
    _, model, _ = _press(monkeypatch, _answer('{app="a"}'), "loki", facts=facts)
    assert "No log line was read" in _prompt(model) and "carries a level" not in _prompt(model)


@pytest.mark.parametrize("sent", [{}, {"namespaces": ["a"], "namespaces_truncated": True}, {"namespaces": ["prod"]}])
def test_a_cluster_name_is_no_namespace_only_where_the_whole_list_says_so(monkeypatch, sent):
    out, _, _ = _press(monkeypatch, _answer('up{namespace="prod"}'), facts={"clusters_named": [{"name": "prod", "is": "this"}]}, **sent)
    assert "notices" not in out and len(out["actions"]) == 1


@pytest.mark.parametrize("expr", ['sum(count_over_time({ns="$namespace"}[5m]))', 'sum(rate({a="b"}[$__auto]))', 'sum(rate({a="${x}"}[5m]))', 'sum(rate({a="[[x]]"}[5m]))'])
def test_a_log_count_with_a_variable_left_in_is_not_read(monkeypatch, expr):
    out, _, read = _explain(monkeypatch, [_q("loki", expr)], facts={"drawn": {"series": 4}})
    assert read == [] and out["summary"]["not_read_other_store_or_hidden"] == ["A"]


def test_a_dollar_at_the_end_of_a_pattern_is_no_variable(monkeypatch):
    expr = 'sum(count_over_time({a="b"} |~ "done$" [5m]))'
    assert _explain(monkeypatch, [_q("loki", expr)])[2] == [("loki", expr, "d1")]


@pytest.mark.asyncio
async def test_a_store_that_answered_with_a_part_is_said_to_have():
    async def fetch(*_, **__):
        return 200, json.dumps({"series": [{"metric": {}, "points": [{"t": 1, "v": 5}]}], "seriesTotal": 1, "warnings": ["part of the data"]}).encode()

    out = await sa.read_panel([_q("victorialogs", "error | stats count()")], (1, 100, 10), "c1", fetch)
    assert len(out["queries"]) == 1 and "may not hold all" in out["notes"][0]


def test_a_look_for_of_another_shape_is_left_out(monkeypatch):
    out, _, _ = _press(monkeypatch, _answer("up", look_for=[{"list": ["metrics"], "word": "x"}]))
    assert len(out["actions"]) == 1 and "look_for" not in out


def test_a_name_the_kept_namespace_begins_with_is_told(monkeypatch):
    box = 'up{namespace="web-prod"}'
    client, _, _, _ = _client(monkeypatch, answer=_answer(box))
    r = _post(client, {"task": "write_query", "panel": _panel(expr=box), "actions": ["set_query"], "namespaces": ["web", "web-prod"], "text": "show the web namespace"})
    assert r.json()["namespace_kept"][0]["named"] == ["web"]


@pytest.mark.parametrize("expr,found", [('k8s_namespace_name:(=alpha OR ="beta")', ["alpha", "beta"]), ("knot (k8s_namespace_name:shop)", ["shop"]), ("NOT ( (k8s_namespace_name:shop) )", [])])
def test_exact_values_of_a_group_and_words_that_end_in_not(expr, found):
    assert _values(expr) == found


def test_a_negation_is_looked_for_once_a_group():
    started = time.process_time()
    assert _values("(" * 2000 + " k8s_namespace_name:a" * 90) == ["a"] * 90
    assert time.process_time() - started < 3


@pytest.mark.parametrize("more", [{"reset": False}, {"values": []}])
def test_a_value_beside_an_empty_one_of_the_newer_arguments_is_taken(more):
    action = {"id": "set_variable", "args": {"name": "env", "value": "qa", **more}}
    assert sa.check_action(action, registered=["set_variable"], panel={}, view=VIEW, facts=VIEW_FACTS) == ({"id": "set_variable", "args": {"name": "env", "value": "qa"}}, "")


def test_a_field_left_out_for_its_length_is_said_to_be_and_the_shorter_ones_stay(monkeypatch):
    filters = [{"n": i, "key": "\uac00" * 128, "op": "=", "value": "\uac00" * 256, "fixed": False} for i in range(1, 17)]
    levels = {"lines": 9, "with_level": 9, "name": "lv", "filters": {"error": '| lv=~"e"'}}
    _, model, _ = _press(monkeypatch, _answer("up"), facts={"filters": filters, "levels": levels})
    assert "not given here: the filters now on" in _prompt(model) and '| lv=~"e"' in _prompt(model)


def test_an_answer_given_as_a_list_of_text_parts_is_read(monkeypatch):
    async def create(self, **kw):
        self.calls, self.last = self.calls + 1, kw
        content = [{"type": "text", "text": json.dumps(self.answer)}]
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))], usage=None)

    monkeypatch.setattr("tests.test_screen_assist.Model.create", create)
    out, _, _ = _press(monkeypatch, _answer("up"))
    assert not out.get("invalid") and [a["id"] for a in out["actions"]] == ["set_query"]


def _rendered(**facts):
    from app.services.ai import facts as f
    return f.render(f.clean(facts), "write_query", datetime(2026, 12, 27, tzinfo=timezone.utc))


def test_a_store_that_was_not_found_is_not_said_to_be_empty():
    line = _rendered(lists=[{"of": "metrics", "state": "none"}])
    assert "was not found" in line and "never say that a name does not exist" in line


def test_names_of_variables_and_filter_signs_cannot_write_lines_of_their_own():
    lines = _rendered(lists=[{"of": "variable:env", "state": "ok", "names": ["qa"]}],
                      filters=[{"n": 1, "key": "pod", "op": "\n-", "value": "a"}, {"n": 2, "key": "pod", "op": "=", "value": "a\nb"},
                               {"n": 3, "key": "pod", "op": "!~", "value": "c"}])
    assert "variable <<<env>>>" in lines
    assert "Filter 1" not in lines
    assert "Filter 2 now on: <<<pod>>> =." in lines
    assert "Filter 3 now on: <<<pod>>> !~ <<<c>>>." in lines


@pytest.mark.parametrize("second, taken", [(True, False), (None, False), (False, True)])
def test_a_metrics_query_is_taken_out_only_when_no_trace_store_answers_one(second, taken):
    other = {"signal": "traces", "kind": "tempo", **({} if second is None else {"metrics_query": second})}
    answer = {"actions": [{"id": "set_query", "args": {"ref_id": "A", "expr": "{} | rate()"}}], "dropped": []}
    got = sa.drop_unanswerable(answer, _panel("tempo"), {"stores": [{"signal": "traces", "kind": "jaeger", "metrics_query": False}, other]})
    assert bool(got) is taken


def test_the_model_is_told_which_variables_take_several_values():
    line = _rendered(variables=[{"name": "pod", "multi": True}, {"name": "env", "multi": False}])
    assert "take several values: <<<pod>>>" in line


@pytest.mark.parametrize("actions, said", [([], True), ([{"id": "set_variable", "args": {"name": "env", "value": "qa"}}], False)])
def test_a_cut_variable_list_is_noticed_on_the_view(actions, said):
    facts = {"lists": [{"of": "variable:env", "state": "ok", "cut": True}]}
    got = sa.notices_of({"actions": actions}, task="adjust_view", panel={}, facts=facts, namespaces=None, log_label="namespace")
    assert ({"id": "list_cut"} in got) is said


def test_lines_that_partly_carry_a_level_also_get_the_text_search():
    lines = _rendered(levels={"lines": 100, "with_level": 40, "name": "detected_level",
                              "filters": {"error": '| detected_level="error"'}, "text_filters": {"error": '|= "error"'}})
    assert '| detected_level="error"' in lines and '|= "error"' in lines and "60 lines carry none" in lines


@pytest.mark.parametrize("sign", ["=|", "!=|"])
def test_a_filter_on_several_values_is_told_with_its_own_sign(sign):
    line = _rendered(filters=[{"n": 1, "key": "namespace", "op": sign, "fixed": False, "value": "a"}])
    assert f"Filter 1 now on: <<<namespace>>> {sign} <<<a>>>." in line


def test_a_change_of_the_view_that_needed_no_list_says_nothing_of_a_cut_one():
    facts = {"lists": [{"of": "variable:env", "state": "ok", "cut": True}]}
    answer = {"actions": [{"id": "set_time_range", "args": {"from": "now-6h", "to": "now"}}]}
    assert sa.notices_of(answer, task="adjust_view", panel={}, facts=facts, namespaces=None, log_label="namespace") == []


@pytest.mark.parametrize("expr,left", [
    ('up{ns="[[ns]]"}', True), ('up{ns=~"[[ns:regex]]"}', True), ("$x", True), ("${x:csv}", True),
    ('{app=~"[a-z]+"}', False), ("rate(up[5m])", False), ("[[a:" * 50_000, False),
])
def test_a_variable_left_in_a_query_is_found_in_linear_time(expr, left):
    started = time.perf_counter()
    assert bool(sa._UNFILLED.search(expr)) is left
    assert time.perf_counter() - started < 2  # time grows with the length, not with its square


def test_a_variable_list_that_was_not_read_is_said_with_a_view_answer_too():
    facts = {"lists": [{"of": "variable:env", "state": "failed", "cut": False}]}
    answer = {"actions": [{"id": "set_variable", "args": {"name": "env", "value": "qa"}}]}
    assert sa.notices_of(answer, task="adjust_view", panel={}, facts=facts, namespaces=None, log_label="namespace") == [{"id": "list_unread"}]


def test_yesterday_is_dated_in_the_screens_zone_and_a_range_written_in_it_is_passed_on_as_written(monkeypatch):
    seoul = ZoneInfo("Asia/Seoul")

    def yesterday():
        return datetime.now(seoul).date() - timedelta(days=1)

    day = yesterday()
    asked = {"from": f"{day}T14:00:00+09:00", "to": f"{day}T15:00:00+09:00"}
    client, model, _, _ = _client(monkeypatch, answer={"say": "Set.", "actions": [{"id": "set_time_range", "args": asked}], "ask": []})
    r = _post(client, {"task": "adjust", "panel": _panel(expr="up"), "actions": ["set_time_range"], "facts": {"time_zone": "Asia/Seoul"}})
    assert r.status_code == 200, r.text
    assert r.json()["actions"] == [{"id": "set_time_range", "args": asked}]
    # the day may turn between the two readings
    assert any(f"yesterday at {d}T00:00:00+09:00" in _prompt(model) for d in (day, yesterday()))


def test_the_queries_an_explanation_did_not_read_are_named_to_the_model_and_the_screen(monkeypatch):
    client, model, _, gateway = _client(monkeypatch, answer={"say": "Flat.", "actions": []})
    panel = {"kind": "timeseries", "queries": [{"ref_id": r, "store": "prometheus", "expr": f"up_{r}"} for r in "ABCDEF"]}
    r = _post(client, {"task": "explain_panel", "panel": panel, "actions": [],
                       "window": {"start": 1_000, "end": 1_600, "step": 60}})
    assert r.status_code == 200, r.text
    assert len(gateway) == 4 and r.json()["summary"]["not_read_over_the_limit"] == ["E", "F"]
    assert '"not_read_over_the_limit": ["E", "F"]' in _prompt(model)
