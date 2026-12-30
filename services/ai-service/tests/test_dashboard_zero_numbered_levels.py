"""A filter for a stored level "or" the number the lines write, as the log store's levels read makes it
(fixtures/level_filters.json): an app with no error line is a zero through it, and a wrong one still is not."""
import json
import re
from pathlib import Path

import pytest

from app.services.ai import dashboard_builder, dashboard_material, dashboard_pieces, dashboard_zero
from app.services.ai import dashboard_plan as plans
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import gateway, reads  # noqa: F401
from tests.test_dashboard_pieces import board, piece, sources
from tests.test_dashboard_pieces_checks import LABELS, LOGS, NO_LINES, answer, card, material, serve

FIXTURES = {c["case"]: c["levels"] for c in json.loads((Path(__file__).parent / "fixtures" / "level_filters.json").read_text())}
SELECTOR = {"loki": '{namespace="shop"}', "victorialogs": 'namespace:="shop"'}


def apps(store):
    """(the joined levels of a cluster, the levels of four apps of it with no error line)."""
    cluster = FIXTURES[f"{store} joined"]
    stored = {"lines": 8, "with_level": 4, "name": cluster["name"], "values": [{"value": "info", "lines": 4}]}
    return cluster, {"words": stored, "mixed": {**stored, "numbered": cluster["numbered"]},
                     "numbers": {"lines": 6, "with_level": 0, "name": "", "numbered": cluster["numbered"]},
                     "plain": {"lines": 6, "with_level": 0, "name": ""}}


def verdict(store, expr, levels):
    return dashboard_zero.log_verdict(f"{SELECTOR[store]} {expr}", levels, "the last 1h", store, SELECTOR[store])[0]


@pytest.mark.parametrize("store", ["loki", "victorialogs"])
def test_no_error_line_is_a_zero_through_a_joined_filter(store):
    cluster, found = apps(store)
    error = cluster["filters"]["error"]
    assert {app: verdict(store, error, levels) for app, levels in found.items()} == {
        "words": "ok", "mixed": "ok", "numbers": "ok", "plain": "empty"}


@pytest.mark.parametrize("store", ["loki", "victorialogs"])
def test_a_wrong_joined_filter_is_still_empty(store):
    cluster, found = apps(store)
    error, name = cluster["filters"]["error"], cluster["numbered"]["name"]
    numbers = error.replace("50|60", "500|600")
    other = (error.replace(f'{name}="[\\"{name}\\"]"', 'loglevel="[\\"loglevel\\"]"').replace(f" or {name}=~", " or loglevel=~")
             if store == "loki" else error.replace(name.replace(".", "\\\\."), "loglevel"))
    wrong = [numbers, other] + ([error.replace(f'[\\"{name}\\"]', '[\\"nothing\\"]')] if store == "loki" else [])
    for expr in wrong:
        assert expr != error
        assert [verdict(store, expr, found[app]) for app in ("mixed", "numbers")] == ["empty", "empty"], expr
    stored = error.replace(cluster["name"], "loglevel")
    assert [verdict(store, stored, found[app]) for app in ("words", "mixed")] == ["empty", "empty"]


def test_a_text_search_of_victorialogs_for_a_level_is_a_zero_and_another_is_not():
    levels = apps("victorialogs")[1]["words"]
    assert verdict("victorialogs", FIXTURES["victorialogs text"]["text_filters"]["error"], levels) == "ok"
    assert verdict("victorialogs", '_msg:~"timeout"', levels) == "empty"


@pytest.mark.parametrize("app", [None, "web"])
async def test_the_error_panel_of_an_app_that_writes_numbers_only_makes_a_card(modules_on, gateway, monkeypatch, app):
    store = "loki"

    async def backend(*_a):
        return plans.LogBackend(store)

    monkeypatch.setattr(dashboard_builder, "_log_backend", backend)
    serve(gateway)
    cluster, found = apps(store)
    selector = '{namespace="shop", app="web"}' if app else '{namespace="shop"}'
    gateway.logs[f'{selector} {cluster["filters"]["error"]}'] = NO_LINES
    gateway.answers[("GET", LABELS)] = (200, {"available": True, "levels": found["numbers"], "selector": selector})
    where = {"namespace": "shop", **({"app": app} if app else {})}
    made = await card(board({"e": piece("logs/errors", where=where)}), material(levels=cluster, log_backend=store))
    assert made.answer is None, answer(made)
    assert [r.url.params["levels"] for r in reads(gateway, LABELS)] == ["only"] and len(reads(gateway, LOGS)) == 1


@pytest.mark.parametrize("there", [True, False])
async def test_the_error_panel_of_victorialogs_reads_the_lines_of_its_where_with_or_without_the_field(
        modules_on, gateway, monkeypatch, there):
    """The level read drops a name the install does not know (app), so the lines are read; a number counts as a level."""
    async def backend(*_a):
        return plans.LogBackend("victorialogs")

    monkeypatch.setattr(dashboard_builder, "_log_backend", backend)
    serve(gateway)
    cluster = apps("victorialogs")[0]
    name, written = cluster["name"], cluster["numbered"]["name"].replace(".", "\\\\.")
    selector = 'namespace:="shop" app:="web"'
    words = " or ".join(f"_msg:{n}" for n in (10, 20, 30, 40, 50, 60))
    has = (f'{selector} ("{name}":* or (({words}) _msg:~"(?i:\\"{written}\\"\\\\s*:\\\\s*\\"?(?:[1-6]0)\\\\b|'
           f'(?:^|\\\\s){written}=\\"?(?:[1-6]0)\\\\b)"))')
    sent = cluster["filters"]["error"].replace(" or _msg:~", " or ((_msg:50 or _msg:60) _msg:~") + ")"
    gateway.logs[f'{selector} {sent}'] = NO_LINES
    gateway.logs[has] = (200, {"lines": [{"line": "x"}] if there else []})
    made = await card(board({"e": piece("logs/errors", where={"namespace": "shop", "app": "web"})}),
                      material(levels=cluster, log_backend="victorialogs"))
    assert reads(gateway, LOGS)[-1].url.params["q"] == has and not reads(gateway, LABELS)
    assert (made.answer is None) == there, made.answer and answer(made)


def test_numbers_loki_would_parse_by_another_format_are_not_the_filters():
    cluster, found = apps("loki")
    other = {**cluster["numbered"], "in": "logfmt"}
    for app in ("mixed", "numbers"):
        assert verdict("loki", cluster["filters"]["error"], {**found[app], "numbered": other}) == "empty"


@pytest.mark.parametrize("store", ["loki", "victorialogs"])
def test_a_warning_filter_reads_the_field_even_where_no_number_is_a_settled_warning(store):
    cluster, found = apps(store)
    numbered = {**cluster["numbered"], "numbers": {"errors": ["50", "60"], "warnings": []}}
    levels = {**found["mixed"], "numbered": numbered}
    warning, name = cluster["filters"]["warning"], cluster["numbered"]["name"]
    wrong = (warning.replace(f'{name}="[\\"{name}\\"]"', 'lvl="[\\"lvl\\"]"').replace(f" or {name}=~", " or lvl=~")
             if store == "loki" else warning[:warning.index(" or _msg:~")] + ' or _msg:~"timeout")')
    assert [verdict(store, f, levels) for f in (warning, wrong)] == ["ok", "empty"]


@pytest.mark.parametrize("text", ['_msg:~"level=error"', '_msg:~"error"'])
def test_a_text_search_is_no_zero_where_the_read_saw_lines_of_that_level(text):
    cluster, found = apps("victorialogs")
    stored = {**found["words"], "values": [{"value": "error", "lines": 3}]}
    numbered = {**found["numbers"], "numbered": {**cluster["numbered"], "values": [{"value": "50", "lines": 2}]}}
    assert [verdict("victorialogs", text, lv) for lv in (stored, numbered)] == ["empty", "empty"]
    quiet = {**found["numbers"], "numbered": {**cluster["numbered"], "values": [{"value": "30", "lines": 2}]}}
    assert [verdict("victorialogs", text, lv) for lv in (found["words"], quiet, found["plain"])] == ["ok"] * 3


@pytest.mark.parametrize("text", ['_msg:~"level=error"', '_msg:~"level=warn"'])
def test_a_text_search_is_no_zero_where_the_numbers_read_have_no_known_class(text):
    """A scale that is not known (400; a number inside an object) has no `numbers`, and 40 is a warning or an error."""
    cluster, found = apps("victorialogs")
    bare = {k: v for k, v in cluster["numbered"].items() if k != "numbers"}

    def read(numbered, value):
        return {**found["numbers"], "numbered": {**numbered, "values": [{"value": value, "lines": 2}]}}

    python = {**cluster["numbered"], "numbers": {"errors": ["50", "60"], "unsure": ["40"]}}
    assert [verdict("victorialogs", text, lv) for lv in (read(bare, "400"), read(bare, "50"), read(python, "40"))] == ["empty"] * 3
    pino = {**cluster["numbered"], "numbers": {"errors": ["50", "60"], "warnings": ["40"]}}
    quiet = (found["words"], read(pino, "30"), read(python, "20"), found["plain"])
    assert [verdict("victorialogs", text, lv) for lv in quiet] == ["ok"] * 4


def test_a_number_of_no_known_class_is_not_said_to_be_of_the_class_searched_for():
    cluster, found = apps("victorialogs")
    bare = {k: v for k, v in cluster["numbered"].items() if k != "numbers"}
    levels = {**found["numbers"], "numbered": {**bare, "values": [{"value": "400", "lines": 2}]}}
    said = dashboard_zero.log_verdict(f'{SELECTOR["victorialogs"]} _msg:~"level=error"', levels, "the last 1h",
                                      "victorialogs", SELECTOR["victorialogs"])[1]
    assert "a number that may be of the error class" in said and "do carry" not in said


def test_a_draft_is_told_of_the_numbered_lines_its_filters_leave_out():
    levels = {"lines": 100, "with_level": 40, "name": "level", "filters": {"error": 'level:~"error"'},
              "numbered": {"name": "log.level", "in": "json", "lines": 8}}
    note = "; 8 of the newest 100 lines write their level as a number in log.level; these filters leave them out"
    assert dashboard_material._level(levels).endswith(note)
    assert dashboard_material._level({**levels, "name": "", "text_filters": {"error": "x"}}).endswith(note)
    found = {**levels, "numbered": {**levels["numbered"], "numbers": {"errors": ["50"]}}}
    assert "leave them out" not in dashboard_material._level(found)


# The two ways a numbered level is written: the read's filter has the one of the cluster's newest lines.
FORMATS = {"json": r'(?i:"{key}"\s*:\s*"?(?:{numbers})\b)', "logfmt": r'(?i:(?:^|\s){key}="?(?:{numbers})\b)'}


def one_format(written_in, name="log.severity", numbers="50|60"):
    cluster = FIXTURES["victorialogs joined"]
    pattern = FORMATS[written_in].replace("{key}", re.escape(name)).replace("{numbers}", numbers)
    error = f'({cluster["filters"]["error"].split(" or _msg:~")[0].lstrip("(")} or _msg:~{json.dumps(pattern)})'
    return {**cluster, "filters": {**cluster["filters"], "error": error},
            "numbered": {**cluster["numbered"], "name": name, "in": written_in,
                         "numbers": {"errors": numbers.split("|"), "warnings": []}}}


def error_panel(cluster):
    """(the query of the code's error panel, the lines the check reads to say that the app's lines are there)."""
    got = sources(cluster, "victorialogs")
    out = dashboard_pieces.expand(board({"e": piece("logs/errors")}), got)[0]
    return out["spec"]["panels"]["e"]["queries"][0]["expr"], got.selections["e"]


def finds(expr, line):
    """Whether the text search of a query's _msg:~ finds the line."""
    return re.search(json.loads(expr[expr.index("_msg:~") + len("_msg:~"):expr.rindex('"') + 1]), line) is not None


@pytest.mark.parametrize("written_in", ["json", "logfmt"])
def test_the_error_panel_finds_a_number_in_either_format(written_in):
    expr = error_panel(one_format(written_in))[0]
    for line in ('{"log.severity":50,"msg":"bad"}', '{"log.severity": "50"}', '{\n  "msg": "bad",\n  "log.severity": 60\n}',
                 "log.severity=50 msg=bad", '2026-01-02T03:04:05Z log.severity="60" msg=bad'):
        assert finds(expr, line), line
    for line in ('{"log.severity":30,"msg":"ok"}', "log.severity=30 msg=ok"):
        assert not finds(expr, line), line


@pytest.mark.parametrize("written_in,quoting", [
    ("json", '{"log.severity":30,"msg":"set log.severity=50 now"}'),
    ("logfmt", 'log.severity=30 msg="got {\\"log.severity\\":50}"')])
def test_the_added_format_does_not_read_a_line_that_quotes_it(written_in, quoting):
    assert not finds(error_panel(one_format(written_in))[0], quoting)


@pytest.mark.parametrize("written_in", ["json", "logfmt"])
def test_the_code_panel_checked_again_is_a_zero_for_an_app_with_no_error_line(written_in):
    cluster = one_format(written_in)
    found = apps("victorialogs")[1]
    expr = error_panel(cluster)[0].split(" ", 1)[1]
    levels = {app: {**lv, **({"numbered": cluster["numbered"]} if "numbered" in lv else {})} for app, lv in found.items()}
    assert {app: verdict("victorialogs", expr, lv) for app, lv in levels.items()} == {
        "words": "ok", "mixed": "ok", "numbers": "ok", "plain": "empty"}


@pytest.mark.parametrize("written_in", ["json", "logfmt"])
@pytest.mark.parametrize("numbers,other,its_own", [("50|60", (200, 400), (30, 50)), ("0|1|2|3", (17, 200), (6, 3))])
def test_a_number_of_another_scale_does_not_show_that_errors_would_be_found(written_in, numbers, other, its_own):
    has = error_panel(one_format(written_in, "severity", numbers))[1]
    line = '{{"severity":{}}}' if written_in == "json" else "severity={} msg=m"
    assert [finds(has, line.format(n)) for n in other] == [False, False]
    assert [finds(has, line.format(n)) for n in its_own] == [True, True]


@pytest.mark.parametrize("written_in", ["json", "logfmt"])
@pytest.mark.parametrize("numbers,words", [("50|60", "(_msg:50 or _msg:60)"), ("0|1|2|3", "(_msg:0 or _msg:1 or _msg:2 or _msg:3)")])
def test_the_error_panel_narrows_by_the_numbers_as_words_before_the_pattern(written_in, numbers, words):
    expr = error_panel(one_format(written_in, "severity", numbers))[0]
    named = '_msg:i("severity") ' if numbers == "0|1|2|3" else ""  # the digits of 0 to 7 are in lines of any program
    assert f" or ({named}{words} _msg:~" in expr and expr.endswith('"))')


@pytest.mark.parametrize("written_in", ["json", "logfmt"])
def test_the_name_word_of_the_0_to_7_scale_is_read_again_as_the_field_it_names(written_in):
    cluster = one_format(written_in, "severity", "0|1|2|3")
    found = apps("victorialogs")[1]
    levels = {**found["mixed"], "numbered": cluster["numbered"]}
    expr = error_panel(cluster)[0].split(" ", 1)[1]
    assert dashboard_zero._without_numbers(expr, levels, "victorialogs") is not None
    other = expr.replace('_msg:i("severity")', '_msg:i("status")')
    assert other != expr and dashboard_zero._without_numbers(other, levels, "victorialogs") is None


@pytest.mark.parametrize("written_in", ["json", "logfmt"])
def test_words_that_leave_out_a_number_of_errors_are_not_the_filter(written_in):
    cluster = one_format(written_in)
    found = apps("victorialogs")[1]
    levels = {**found["mixed"], "numbered": cluster["numbered"]}
    expr = error_panel(cluster)[0].split(" ", 1)[1]
    for wrong in (expr.replace(" or _msg:60)", ")"), expr.replace("(_msg:50 or _msg:60)", "(_msg:500)")):
        assert wrong != expr and verdict("victorialogs", wrong, levels) == "empty", wrong


# the filter the levels read gives a cluster with no stored level: the level's words in the text, or its error numbers
def read_text_filter(word="error", numbers="50|60"):
    words = {"error": "error|err|fatal", "warn": "warn|warning"}[word]
    pattern = rf'(?i)level=({words})|"level"\s*:\s*"({words})"|(?i:"level"\s*:\s*"?(?:{numbers})\b)'
    return f"_msg:~{json.dumps(pattern)}"


def pino_read(numbers, *written):
    numbered = {"name": "level", "in": "json", "lines": 6, "numbers": numbers,
                "values": [{"value": n, "lines": 2} for n in written]}
    return {"lines": 6, "with_level": 0, "name": "", "numbered": numbered}


PINO = {"errors": ["50", "60"], "unsure": ["40"]}


@pytest.mark.parametrize("error", [read_text_filter(), '_msg:~"(?i:\\"level\\"\\s*:\\s*\\"?(?:50|60)\\b)|level=error"'])
def test_a_search_that_finds_the_error_numbers_is_a_zero_where_only_a_warning_is_written(error):
    """pino and bunyan warn with 40: Python's logging, where 40 is an error, passes the same way."""
    assert verdict("victorialogs", error, pino_read(PINO, "30", "40")) == "ok"


@pytest.mark.parametrize("search", ['_msg:~"level=error"', '_msg:~"level=warn"', read_text_filter("warn", "30|31"),
                                    '_msg:~"level=warn|\\"level\\":(50|60)"'])
def test_a_search_that_may_miss_the_forty_is_still_no_zero(search):
    assert verdict("victorialogs", search, pino_read(PINO, "30", "40")) == "empty"


def test_a_number_of_a_scale_not_known_is_no_zero_whatever_the_search_finds():
    assert verdict("victorialogs", read_text_filter(), pino_read(None, "400")) == "empty"
