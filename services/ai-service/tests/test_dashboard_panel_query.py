"""The dashboards module's version tools and its panel query tool (helm/kubeast/files/modules/dashboards.yaml): versions
and one version are reads, a restore is a write the approval card is made for, and a panel query runs a panel's
Prometheus queries through the gateway as the person and answers a summary of the series, for the chat's cluster only."""
import copy
import json
import time

import pytest
from pathlib import Path

from app import api_screen_assist
from app.services import redact
from app.services.ai import features
from app.services.ai import dashboard_builder, dashboard_panel_query, dashboard_zero, masked_cut, module_ai_tools, screen_assist
from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, DOC, ERRORS, _person
from tests.test_dashboard_builder import gateway as builder_gateway  # noqa: F401
from tests.test_module_ai_tools import D1, WRITER, _service, gateway  # noqa: F401

DASHBOARD = {"apiVersion": "kubeast.io/dashboards/v1alpha1", "kind": "Dashboard",
             "metadata": {"id": D1, "name": "web", "title": "Web", "version": 3, "scope": {"cluster": "c1"}},
             "spec": {"time": {"from": "now-6h", "to": "now"},
                      "variables": [{"name": "ns", "kind": "custom", "current": {"value": "shop"}}],
                      "panels": {
                          "rate": {"kind": "timeseries", "title": "Rate", "fieldDefaults": {"unit": "reqps"},
                                   "queries": [{"refId": "A", "store": "prometheus", "expr": 'sum(rate(http_total{namespace="$ns"}[5m])) by (pod)'}]},
                          "logs": {"kind": "logs", "title": "Lines", "queries": [{"refId": "A", "store": "loki", "expr": '{namespace="$ns"}'}]}},
                      "layout": {"items": [{"panel": "rate", "x": 0, "y": 0, "w": 12, "h": 8},
                                           {"panel": "logs", "x": 12, "y": 0, "w": 12, "h": 8}]}}}
RANGE = {"available": True, "more": 1, "results": [
    {"metric": {"pod": "a"}, "points": [{"t": 1, "v": 1.0}, {"t": 2, "v": 3.0}, {"t": 3, "v": "NaN"}]},
    {"metric": {"pod": "b"}, "points": []}]}
RANGE_PATH = "/api/v1/obs/prometheus/query_range"


def _get(name):
    return module_ai_tools.get(name)


def _over(kind, value, unit):
    return {"matcher": {"kind": kind, "value": value}, "set": {"unit": unit}}


async def test_a_panel_query_says_each_querys_own_unit_and_none_it_cannot_tell(modules_on, gateway):
    memory = {"kind": "timeseries", "title": "Use", "fieldDefaults": {"unit": "percent"},
              "queries": [{"refId": "A", "store": "prometheus", "expr": "cpu"}, {"refId": "B", "store": "prometheus", "expr": "mem"}]}
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)

    async def units(**panel):
        doc = json.loads(json.dumps(DASHBOARD))
        doc["spec"]["panels"]["rate"] = memory | panel
        gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc})
        out = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"}))
        return out["unit"], [q.get("unit") for q in out["queries"]]

    assert await units() == ("percent", [None, None])
    assert await units(overrides=[_over("byRefId", "B", "bytes")]) == ("", ["percent", "bytes"])
    assert await units(overrides=[_over("byType", "number", "bytes")]) == ("bytes", [None, None])
    # which query a series' name picks is not known here
    assert await units(overrides=[_over("byName", "mem", "bytes")]) == ("", [None, None])
    assert await units(overrides=[_over("byName", "mem", "")]) == ("", [None, None])
    assert await units(fieldDefaults={"unit": "none"}) == ("", [None, None])
    # the read numbers are those before a transformation, whatever unit is written for what comes out of it
    assert await units(transforms=[{"id": "calculate"}], overrides=[_over("byRefId", "B", "decgbytes")]) == ("", [None, None])
    assert await units(transforms=[{"id": "calculate", "disabled": True}]) == ("percent", [None, None])


async def test_a_panel_query_answers_a_summary_of_the_series(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    answer = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate", "from": "now-1h"}))
    read, run = gateway.seen
    assert read.url.path == f"/api/v1/dashboards/{D1}"
    assert run.url.path == RANGE_PATH and run.url.params["cluster"] == "c1"
    assert run.url.params["query"] == 'sum(rate(http_total{namespace="shop"}[5m])) by (pod)'
    assert run.headers["authorization"] == "Bearer the-persons-token"
    assert int(run.url.params["end"]) - int(run.url.params["start"]) == 3600
    assert answer["status"] == "ok" and answer["unit"] == "reqps" and answer["window_seconds"] == 3600
    query = answer["queries"][0]
    assert query["series_total"] == 3 and len(query["series"]) == 2
    assert query["series"][0] == {"labels": {"pod": "a"}, "points": 2, "last": 3.0, "min": 1.0, "max": 3.0, "mean": 2.0}
    assert query["series"][1] == {"labels": {"pod": "b"}, "points": 0}


async def test_vars_replace_the_current_values_and_a_bad_one_runs_nothing(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    service = _service(WRITER)
    await service._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate", "vars": {"ns": "pay"}})
    assert 'namespace="pay"' in gateway.seen[-1].url.params["query"]
    before = len(gateway.seen)
    for bad in ({"nope": "x"}, {"ns": 'a"b'}):
        answer = json.loads(await service._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate", "vars": bad}))
        assert answer["status"] == "invalid"
    assert [r.url.path for r in gateway.seen[before:]] == [f"/api/v1/dashboards/{D1}"] * 2


async def test_a_log_panel_a_missing_panel_and_another_cluster_run_no_query(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    service = _service(WRITER)
    logs = json.loads(await service._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "logs"}))
    assert "not_run" in logs["queries"][0]
    assert json.loads(await service._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "zzz"}))["status"] == "not_found"
    elsewhere = json.loads(await _service(WRITER, cluster="c2")._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"}))
    assert elsewhere["status"] == "forbidden"
    assert [r.url.path for r in gateway.seen if r.url.path == RANGE_PATH] == []


async def test_a_refused_dashboard_read_is_the_modules_answer(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (403, {"detail": "You do not hold resource.dashboard.read on c1"})
    answer = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"}))
    assert answer["status"] == "forbidden" and len(gateway.seen) == 1


async def test_the_version_tools_go_to_their_routes(modules_on, gateway):
    service = _service(WRITER)
    await service._call_tool_server("dashboards_versions", {"id": D1})
    await service._call_tool_server("dashboards_version_get", {"id": D1, "version": 2})
    await service._call_tool_server("dashboards_restore", {"id": D1, "version": 2, "message": "back"}, approval_id="a1")
    versions, version, restore = gateway.seen
    assert (versions.method, versions.url.path) == ("GET", f"/api/v1/dashboards/{D1}/versions")
    assert (version.method, version.url.path) == ("GET", f"/api/v1/dashboards/{D1}/versions/2")
    assert (restore.method, restore.url.path) == ("POST", f"/api/v1/dashboards/{D1}/versions/2/restore")
    assert json.loads(restore.content) == {"message": "back"}
    assert [_get(n).writes for n in ("dashboards_versions", "dashboards_version_get", "dashboards_restore", "dashboards_panel_query")] \
        == [False, False, True, False]


async def test_a_restores_card_names_the_dashboards_cluster(modules_on, gateway):
    assert module_ai_tools.read_of(_get("dashboards_restore")).name == "dashboards_get"
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    named, answer, _doc = await module_ai_tools.changed_document(
        _get("dashboards_restore"), {"id": D1, "version": 1}, authorization="Bearer t", cluster="c9")
    assert (named, answer) == ("c1", None)


async def test_a_summary_read_sends_its_view_and_panels(modules_on, gateway):
    await _service(WRITER)._call_tool_server("dashboards_get", {"id": D1, "view": "summary", "panels": ["a", "b"]})
    request = gateway.seen[0]
    assert request.url.params["view"] == "summary" and request.url.params.get_list("panels") == ["a", "b"]


def test_the_tools_are_not_there_while_the_module_is_off(modules_off):
    assert [_get(n) for n in ("dashboards_versions", "dashboards_version_get", "dashboards_restore", "dashboards_panel_query")] == [None] * 4
    assert dashboard_panel_query.TOOL == "dashboards_panel_query"


async def test_a_panel_query_and_a_panels_state_carry_the_stores_remarks_bounded_and_masked(modules_on, gateway):
    infos = ["PromQL info: metric might not be a counter, password=hunter2secret", "x" * 400, "a third"]
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    gateway.answers[("GET", RANGE_PATH)] = (200, {**RANGE, "infos": infos})
    text = await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"})
    said = json.loads(text)["queries"][0]["store_infos"]
    assert len(said) == 2 and said[0].startswith("PromQL info: ") and len(said[1]) == 201 and "hunter2secret" not in text
    state = await _service(WRITER)._call_tool_server("dashboards_panel_state", {"id": D1, "panels": ["rate"]})
    entry = json.loads(state)["panels"][0]["queries"][0]
    assert len(entry["store_infos"]) == 2 and "hunter2secret" not in state
    for got in (json.loads(text)["queries"][0], entry):
        assert got["store_infos_note"] == dashboard_panel_query.STORE_INFOS_NOTE
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    assert "store_infos" not in await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"})


async def test_a_panel_reads_warnings_come_with_it_and_an_empty_warned_answer_is_partial(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    warnings = ["No StoreAPIs matched password=hunter2secret", "y" * 400, "a third"]
    empty = {**RANGE, "results": [], "warnings": warnings, "infos": ["PromQL info: metric might not be a counter"]}
    for reply, state in ((empty, "partial"), ({**RANGE, "warnings": warnings}, "shown"), ({**RANGE, "results": [], "infos": ["a remark"]}, "no_data")):
        gateway.answers[("GET", RANGE_PATH)] = (200, reply)
        text = await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"})
        query = json.loads(text)["queries"][0]
        said = await _service(WRITER)._call_tool_server("dashboards_panel_state", {"id": D1, "panels": ["rate"]})
        panel = json.loads(said)["panels"][0]
        assert panel["state"] == state and panel["queries"][0]["state"] == state
        for got in (query, panel["queries"][0]):
            assert got.get("store_infos") == reply.get("infos")
            assert ("store_infos_note" in got) == ("infos" in reply)
            if "warnings" in reply:
                assert len(got["store_warnings"]) == 2 and len(got["store_warnings"][1]) == 201 and "part of the data" in got["store_warnings_note"]
            else:
                assert "store_warnings" not in got
        assert "hunter2secret" not in text + said


def test_the_line_about_the_store_itself_is_no_partial_answer():
    go = (Path(__file__).resolve().parents[2] / "pkg" / "storeurl" / "storeurl.go").read_text(encoding="utf-8")
    for notice in dashboard_panel_query.STORE_NOTICES:
        assert f'"{notice}"' in go
        assert dashboard_panel_query.store_said({"warnings": [notice]}) == {"store_notice": notice}
        both = dashboard_panel_query.store_said({"warnings": ["first", notice, "second"]})
        assert both["store_notice"] == notice and both["store_warnings"] == ["first", "second"] and both["store_warnings_note"]
    assert dashboard_panel_query.STORE_PARTIAL in (Path(__file__).resolve().parents[2] / "tool-server" / "store_warnings.go").read_text(encoding="utf-8")


def test_a_text_is_masked_before_it_is_cut():
    key = "AKIAIOSFODNN7EXAMPLE"
    said = dashboard_panel_query.store_said({"warnings": ["a " * 93 + key + " b" * 40],
                                             "infos": ["token " + "d " * 140 + "AKIAIOSF…"]})
    assert "AKIA" not in str(said) and len(said["store_warnings"][0]) <= 201
    labels = dashboard_panel_query.series_summary({"metric": {"url": "x " * 33 + key + " tail"}, "points": []})["labels"]
    assert "AKIA" not in labels["url"] and len(labels["url"]) <= 80
    assert masked_cut.clipped("y" * 100, 80) == "y" * 80


SHARED = json.loads((Path(__file__).parent / "fixtures" / "store_warning_cases.json").read_text(encoding="utf-8"))


async def test_the_three_reads_say_the_same_of_a_stores_warnings(modules_on, gateway):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    for case in SHARED:
        said = dashboard_panel_query.store_said({"warnings": case["warnings"]})
        assert said.get("store_warnings", []) == case["store_warnings"], case["name"]
        assert ("store_warnings_note" in said) == case["partial"] and said.get("store_notice", "") == case["store_notice"], case["name"]
        gateway.answers[("GET", RANGE_PATH)] = (200, {**RANGE, "results": [], "warnings": case["warnings"]})
        state = await _service(WRITER)._call_tool_server("dashboards_panel_state", {"id": D1, "panels": ["rate"]})
        assert json.loads(state)["panels"][0]["state"] == ("partial" if case["partial"] else "no_data"), case["name"]
        query = await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"})
        assert ("store_warnings_note" in json.loads(query)["queries"][0]) == case["partial"], case["name"]


async def test_two_people_keep_two_numbers_where_labels_are_cut(modules_on, gateway, monkeypatch):
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv("REDACTION_NUMBERED", "true")
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    series = [{"metric": {"owner": f"{who}@example.com " + "b " * 60}, "points": [{"t": 1, "v": 1}]} for who in ("ann", "bob")]
    gateway.answers[("GET", RANGE_PATH)] = (200, {**RANGE, "results": series})
    text = await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"})
    owners = [s["labels"]["owner"] for s in json.loads(text)["queries"][0]["series"]]
    assert owners[0].startswith("<EMAIL_1>") and owners[1].startswith("<EMAIL_2>"), owners


def test_a_cut_line_of_no_spaces_keeps_what_comes_before_a_quote():
    line = '{"level":"error","kind":"payment","body":"' + "z" * masked_cut.MASKED_HEAD_CHARS + '"}'
    assert "payment" in masked_cut.masked_cut(line, 200)


def test_the_builder_the_zero_note_and_the_screen_mask_before_they_cut():
    key = "AKIAIOSFODNN7EXAMPLE"

    class Response:
        status_code, text = 500, "w " * 143 + key + " tail"

        def json(self):
            raise ValueError

    said = [dashboard_builder._detail(Response())]
    said.append(str(dashboard_builder._largest([{"value": 1, "metric": {"url": "x " * 23 + key + " tail"}}])))
    said.append(dashboard_builder._words_of("x " * 23 + key + " tail", 60))
    levels = {"name": "level", "lines": 3, "with_level": 3, "values": [{"value": "v " * 9 + key}]}
    said.append(str(dashboard_zero.log_verdict('{app="a"} | level="verbose"', levels, "the last hour")))
    assert "seen: none shown (left out as not plain names: 1)" in said[-1]
    said.append(screen_assist.summarize([{"metric": {"url": "x " * 92 + key}, "points": [{"t": 1, "v": 1}]}])["series"][0]["series"])
    for text in said:
        assert "AKIA" not in text, text


async def test_two_people_keep_two_numbers_in_a_panels_state_and_in_a_plan(modules_on, gateway, monkeypatch):
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv("REDACTION_NUMBERED", "true")
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": DASHBOARD})
    warnings = [f"{who}@example.com " + "b " * 150 for who in ("ann", "bob")]
    gateway.answers[("GET", RANGE_PATH)] = (200, {**RANGE, "warnings": warnings})
    text = await _service(WRITER)._call_tool_server("dashboards_panel_state", {"id": D1, "panels": ["rate"]})
    said = json.loads(text)["panels"][0]["queries"][0]["store_warnings"]
    assert said[0].startswith("<EMAIL_1>") and said[1].startswith("<EMAIL_2>"), said


async def test_a_plan_numbers_two_people_apart_where_labels_are_cut(modules_on, builder_gateway, monkeypatch):
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv("REDACTION_NUMBERED", "true")
    series = [{"metric": {"owner": f"{who}@example.com " + "b " * 60}, "value": 1} for who in ("ann", "bob")]
    builder_gateway.prom[ERRORS] = (200, {"available": True, "results": series})
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": DOC},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    now = next(p for p in made.plan["panels"] if p["id"] == "errors")["queries"][0]["now"]
    owners = [row["labels"]["owner"] for row in now]
    assert owners[0].startswith("<EMAIL_1>") and owners[1].startswith("<EMAIL_2>"), owners


def test_a_value_of_a_cut_text_is_still_shown_to_the_person_who_asked(monkeypatch):
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv("REDACTION_NUMBERED", "true")
    numbers = redact.Numbers()
    numbers.keep_values()
    token = masked_cut._NUMBERS.set(numbers)
    try:
        said = masked_cut.masked_cut("ann@example.com " + "b " * 150, 200)
    finally:
        masked_cut._NUMBERS.reset(token)
    masked, _ = redact.redact_object({"said": said}, redact.from_env(), numbers=numbers)
    assert numbers.revealed(masked["said"]) == {"<EMAIL_1>": "ann@example.com"}


def test_a_text_within_the_limit_keeps_its_own_dots():
    assert masked_cut.clipped("loading…", 80) == "loading…" and masked_cut.masked_cut("loading…", 80) == "loading…"


def test_a_cut_inside_a_command_list_leaves_the_list_out():
    value = "Qz7demo-pw"
    db = {"spec": {"containers": [{"args": ["-uroot", "-p" + value, "db1"], "command": ["mysql"], "name": "db"}]}}
    compact = json.dumps(db, separators=(",", ":"))
    quoted = json.dumps({"last": compact}, separators=(",", ":"))
    yaml = ("spec:\n  containers:\n  - args:\n    - -uroot\n    - -p%s\n    - db1\n    command:\n    - mysql\n"
            "    name: db\n  dnsPolicy: x\n" % value)
    cases = [(compact, '"mysql"]'), (json.dumps(db, indent=4), '"mysql"\n                ]'), (quoted, ']}}"'),
             (json.dumps({"said": quoted}), ']}}\\"'), (yaml, "\n    n")]
    for text, end in cases:
        closed = text.index(end) + len(end)
        for at in range(text.index(value) + 1, closed):
            said = masked_cut.masked_cut(text[:at] + "…", at)
            assert value[:6] not in said, (text, at, said)
        whole = text[:closed] + "\nand more"
        assert masked_cut._before_open_list(whole) == whole, text
    words = "the args: none\nrun the command: now {"
    assert masked_cut._before_open_list(words) == words


@pytest.mark.parametrize("expr, every, window", [("rate(up[$__rate_interval])", {}, "[1m0s]"), ("rate(up[$__rate_interval])", {"": "2m"}, "[8m0s]"),
                                                 ("avg_over_time(up[$__interval])", {}, "[1m]"), ("avg_over_time(up[$__interval])", {"": "5m"}, "[5m]")])
async def test_a_panel_is_read_with_the_window_the_screen_draws_it_with(modules_on, gateway, monkeypatch, expr, every, window):
    async def found(_k8s, _cluster):
        return {"prometheus": {"enabled": True, "scrapeIntervals": every}}
    monkeypatch.setattr(features, "fetch_features", found)
    analysed = []

    async def ranges(_authorization):
        async def fetch(query, *_args, **_kwargs):
            analysed.append(query)
            return 200, b"{}"
        return fetch
    monkeypatch.setattr(api_screen_assist, "fetch_range", ranges)
    dashboard = copy.deepcopy(DASHBOARD)
    dashboard["spec"]["panels"]["rate"]["queries"] = [{"refId": "A", "expr": expr}]
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": dashboard})
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    for name, args in (("dashboards_panel_query", {"id": D1, "panel": "rate"}), ("dashboards_panel_state", {"id": D1, "panels": ["rate"]}),
                       ("dashboards_analysis", {"id": D1, "panel": "rate"})):
        gateway.seen.clear()
        await _service(WRITER)._call_tool_server(name, args)
        sent = analysed if name == "dashboards_analysis" else [r.url.params["query"] for r in gateway.seen if "query" in r.url.params]
        assert sent and all(window in q for q in sent), (name, sent)


def test_what_stands_behind_a_closed_command_list_stays():
    for text in ('{"args":["serve"],"error":"connect db: timeout', "failed to exec command: [sh -c x] : connection refused",
                 "  - args:\n    - serve\n    image: web:1\n    na", '{"args":["serve"]}'):
        assert masked_cut._before_open_list(text) == text, text
    value = "Qz7demo-pw"
    for behind in ("", ",", ',"comm', ',"command":', ',"command":["mys'):
        assert value not in masked_cut._before_open_list('{"args":["-p%s"]%s' % (value, behind)), behind
    for behind in ("\n    command:\n    - mys", "\n    command:\n    - mysql\n", "\n  "):
        assert value not in masked_cut._before_open_list("- args:\n    - -p%s%s" % (value, behind)), behind
    for text in ('{"args":["a[0]","-p%s"],"x":1' % value, '{"args":["x]","-p%s"' % value, '{"args":[' + '"b",' * 1000 + '"c"],"x":1'):
        assert masked_cut._before_open_list(text) == '{"', text[:80]


def test_an_unended_private_key_is_left_out_where_text_is_cut():
    said = "key -----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49\nAgEGCCqGSM49AwEHBG0w more…"
    assert "MIGH" not in masked_cut.masked_cut(said, 60)


def test_cut_texts_give_no_email_number_where_answers_are_not_numbered(monkeypatch):
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv("REDACTION_NUMBERED", "false")
    for who in ("ann", "bob"):
        said = masked_cut.masked_cut(f"{who}@example.com <EMAIL_7> " + "b " * 150, 200)
        assert said.startswith("<REDACTED:email> <EMAIL_7> "), said


def test_a_quoted_value_cut_in_two_is_left_out():
    value = "Qz7demo-pw"
    for before in ('password="', "msg password='", '{"a":"b","password": "', '{"said":"{\\"password\\":\\"'):
        text = before + value + " and more words ta…"
        said = masked_cut.masked_cut(text, len(text) - 1)
        assert value not in said, (before, said)
    for whole in ('password="a b" said ', '{"a":"b: ","c":"d e"} ', "don't stop ", "a='x\ny z "):
        assert masked_cut._open_quotes(whole) == "", whole
    for text, closing in (('{"said":"{\\"password\\":\\"a b ', '\\""'), ("msg=\"say 'a b ", "'\""), ("it's the '90s job password='a b ", "'"), ("'x: 'y' z='a b ", "'"),
                          ('{"a":"b: ","c":\'d\' ', ""), ('{"msg":"the \'90s "x', ""),
                          ('{"msg":"login password=\\"it\'s a b ', '\\""')):
        assert masked_cut._open_quotes(text) == closing, text


def test_a_quoted_text_cut_in_two_keeps_its_words():
    for before in ('{"level":"error","msg":"', 'level=error msg="', '{"args":["serve"],"error":"',
                   'Loki answered 400: {"status":"error","error":"', "job failed in the '90s style runner: ", '{"said":"{\\"msg\\":\\"'):
        # the unbroken end is left out, so the whole of the answer is seen: no quote put behind it for the masking stays
        said = masked_cut.masked_cut(before + "disk is full more " + "x" * 500 + "…", 200)
        assert said == before + "disk is full more …", said


async def test_a_relative_time_that_does_not_read_is_said_as_the_screen_says_it(modules_on, gateway):
    doc = json.loads(json.dumps(DASHBOARD))
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    service = _service(WRITER)

    async def asked(tool, time_from, **args):
        doc["spec"]["panels"]["rate"]["ext"] = {"timeFrom": time_from}
        gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc})
        return json.loads(await service._call_tool_server(tool, {"id": D1, **args}))

    one = await asked("dashboards_panel_query", "abc", panel="rate")
    assert one["window_seconds"] == 6 * 3600 and "abc does not read and is not applied" in one["range_note"]
    analysed = await asked("dashboards_analysis", "abc", panel="rate")
    assert "abc does not read and is not applied" in analysed["range_note"]
    state = await asked("dashboards_panel_state", "abc", panels=["rate"])
    assert "abc does not read and is not applied" in state["panels"][0]["range_note"]
    assert "range_note" not in state
    for read in ("1h", "now/d", "6h/h", "", 5):
        assert "does not read" not in (await asked("dashboards_panel_query", read, panel="rate")).get("range_note", "")


async def test_a_time_shift_that_does_not_read_is_said_alone_and_beside_the_relative_time(modules_on, gateway):
    doc = json.loads(json.dumps(DASHBOARD))
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    service = _service(WRITER)

    async def asked(tool, ext, **args):
        doc["spec"]["panels"]["rate"]["ext"] = ext
        gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc})
        return json.loads(await service._call_tool_server(tool, {"id": D1, **args}))

    both = {"timeFrom": "abc", "timeShift": "1d/d"}
    for note in ((await asked("dashboards_panel_query", {"timeShift": "1d/d"}, panel="rate"))["range_note"],
                 (await asked("dashboards_analysis", {"timeShift": "1d/d"}, panel="rate"))["range_note"]):
        assert "time shift 1d/d does not read and is not applied" in note and "relative time" not in note
    for note in ((await asked("dashboards_panel_query", both, panel="rate"))["range_note"],
                 (await asked("dashboards_panel_state", both, panels=["rate"]))["panels"][0]["range_note"]):
        assert "relative time abc does not read" in note and "time shift 1d/d does not read" in note
    for shift in ("1h", "", 5):
        assert "does not read" not in (await asked("dashboards_panel_query", {"timeShift": shift}, panel="rate")).get("range_note", "")


async def test_an_unread_relative_time_says_nothing_of_the_time_that_was_read(modules_on, gateway):
    doc = json.loads(json.dumps(DASHBOARD))
    doc["spec"]["panels"]["rate"]["ext"] = {"timeFrom": "abc/d"}
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc})
    gateway.answers[("GET", RANGE_PATH)] = (200, RANGE)
    answer = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate", "from": "now-1h"}))
    note = answer["range_note"]
    assert answer["window_seconds"] == 3600 and "abc/d does not read and is not applied" in note
    assert "dashboard's time was read" not in note and "rounded" not in note


def test_an_open_flag_list_or_substitution_is_left_out_where_text_is_cut():
    table = json.loads((Path(__file__).parent / "fixtures" / "cut_list_cases.json").read_text())
    for case in table["cut"]:
        before = "token=" + "x" * 400 + "\n"  # masked to less, so that the limit leaves all of the case
        said = masked_cut.masked_cut(before + case["text"] + "…", len(before + case["text"]))
        assert case["secret"] not in said, (case["name"], said)
    for case in table["cases"]:
        assert masked_cut._before_open_list(case["text"]) == case["kept"], case["name"]
    said = masked_cut.masked_cut('run ["app", "--password", "Qz7demo-pw",' + ' "more",' * 40 + "…", 100)
    assert said == "run …", said


def test_the_search_for_an_open_list_grows_with_the_length_of_the_text():
    for unit in ('["', '["-a",[', '["\\"', '[\\"a\\",', '-a "$(x) ', "[", '["a", "b" ', '-a "$((', 'nested'):
        text = '-a "$(' * 1300 + ")" * 1300 if unit == "nested" else unit * (16000 // len(unit))
        started = time.perf_counter()
        masked_cut._before_open_list(text)
        assert time.perf_counter() - started < 1, unit


def test_a_place_between_items_is_read_once_for_all_lists(monkeypatch):
    read = []

    class Counted:
        def match(self, *args):
            read.append(None)
            return separators.match(*args)

    separators = masked_cut._SEPARATORS
    monkeypatch.setattr(masked_cut, "_SEPARATORS", Counted())
    text = """['"[['\\"'["1,1 """ * 250
    masked_cut._open_flag_list(text)
    assert len(read) < 0.75 * len(text), len(read)


async def test_a_panel_query_in_a_date_unit_answers_dates_beside_the_numbers(modules_on, gateway):
    doc = json.loads(json.dumps(DASHBOARD))
    doc["spec"]["panels"]["rate"]["fieldDefaults"] = {"unit": "dateTimeAsIso"}
    doc["spec"]["timezone"] = "Asia/Seoul"
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc})
    gateway.answers[("GET", RANGE_PATH)] = (200, {"available": True, "results": [{"metric": {}, "points": [{"t": 1, "v": 1735372800000}]}]})
    answer = json.loads(await _service(WRITER)._call_tool_server("dashboards_panel_query", {"id": D1, "panel": "rate"}))
    assert answer["queries"][0]["series"][0]["last_date"] == "2024-12-28 17:00:00+09:00"
