"""The dashboards builder where the cluster's log store is VictoriaLogs (features.logSearch.backend)."""
import pytest

from app.services.ai import dashboard_builder, dashboard_plan as plans, dashboard_zero


def test_stats_rule_is_the_screens():
    assert plans.is_logsql_stats('{k8s.namespace.name="shop"} error | stats count() n')
    assert plans.is_logsql_stats("error | STATS by (x) count()")
    assert not plans.is_logsql_stats('{k8s.namespace.name="shop"} error')
    assert not plans.is_logsql_stats('error "| stats" # | stats')
    assert not plans.is_logsql_stats("error | (a | stats count())")
    assert not plans.is_logsql_stats("error | statsx")
    # the server's rule: by, or a stats function and its ( also start a stats pipe
    assert plans.is_logsql_stats("error | count()") and plans.is_logsql_stats("error | BY (k8s.pod.name) count()")
    assert not plans.is_logsql_stats("error | count") and not plans.is_logsql_stats("error | fields x")


def test_store_problems_follow_the_clusters_log_store():
    stats, lines = "error | stats count() n", '{k8s.namespace.name="shop"} error'
    assert plans._store_problem("victorialogs", "timeseries", stats, "victorialogs") == ""
    assert plans._store_problem("victorialogs", "logs", lines, "victorialogs") == ""
    assert "stats" in plans._store_problem("victorialogs", "logs", stats, "victorialogs")
    assert "logs panel only" in plans._store_problem("victorialogs", "stat", lines, "victorialogs")
    assert "use store victorialogs" in plans._store_problem("loki", "logs", lines, "victorialogs")
    assert "use store loki" in plans._store_problem("victorialogs", "logs", lines, "loki")
    assert plans._store_problem("loki", "logs", lines, "loki") == ""
    assert plans._store_problem("nope", "logs", lines) == "store 'nope' is not drawn yet: use prometheus, loki or tempo"


def test_note_swaps_the_loki_words_only_on_victorialogs():
    note = dashboard_builder.NOTE
    assert dashboard_builder.note_for(note, "loki") == note
    swapped = dashboard_builder.note_for(note, "victorialogs")
    assert swapped != note and "LogsQL" in swapped and "victorialogs or tempo" in swapped
    assert "LogQL log query" not in swapped and "LogQL metric query" not in swapped


@pytest.mark.parametrize("expr", ['{app="api"} timeout', '{app="api"} status:500', '{app="api"} level:=error user:="x"'])
def test_a_zero_of_words_or_a_field_says_that_lines_of_the_selection_are_there(expr):
    levels = {"lines": 40, "with_level": 40, "name": "level", "values": [{"value": "error", "lines": 4}]}
    check, message = dashboard_zero.log_verdict(expr, levels, "the last 1h", "victorialogs", '{app="api"}')
    # it stays empty: the lines were read without these filters, so the zero is not shown to be a true one
    assert check == "empty"
    assert message == ('no log line in the last 1h; lines of {app="api"} are there, so its other filters leave none or '
                       "name a field that no line has")


@pytest.mark.parametrize("expr,selector,told", [
    ('!{pod="x"} timeout', "*", None),
    ('!{pod="x"} timeout', "", None),
    ('{app="api"} !{pod="x"} timeout', '{app="api"}', '{app="api"}'),
    ('{app="api"} timeout | filter _stream:{pod="x"}', '{app="api"}', '{app="api"}'),
])
def test_a_zero_names_only_the_selector_the_server_read_lines_of(expr, selector, told):
    levels = {"lines": 40, "with_level": 40, "name": "level", "values": [{"value": "error", "lines": 4}]}
    verdict = dashboard_zero.log_verdict(expr, levels, "the last 1h", "victorialogs", selector)
    if told is None:
        assert verdict is None
    else:
        assert verdict == ("empty", f"no log line in the last 1h; lines of {told} are there, so its other filters leave "
                                    "none or name a field that no line has")
