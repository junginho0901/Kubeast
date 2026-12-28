"""A `#` comment of a PromQL, LogQL or LogsQL query is no part of it: the check of a log query that answered nothing and
the namespaces a query asks for are read without it."""
import time

import pytest

from app.services.ai import dashboard_zero
from app.services.ai import screen_assist_scope as scope

LEVELS = {"lines": 100, "with_level": 90, "name": "level", "metadata_names": ["level"], "values": [{"value": "info"}],
          "text_filters": {}, "failed": ""}


def _namespaces(store, expr):
    return [v for *_, v in scope.namespace_values(store, expr, "")]


@pytest.mark.parametrize("store,expr,found", [
    ("victorialogs", 'error # namespace:=shop', []),
    ("victorialogs", '# not\nnamespace:=shop', ["shop"]),
    ("victorialogs", '"# x" namespace:=shop # namespace:=other', ["shop"]),
    ("loki", '{app="a"} # {namespace="shop"}', []),
    ("prometheus", 'up # it\'s {namespace="shop"}\n{namespace="web"}', ["web"]),
])
def test_a_comment_names_no_namespace(store, expr, found):
    assert _namespaces(store, expr) == found


def test_the_places_of_a_namespace_stay_those_of_the_query():
    expr = '# it\'s\nnamespace:=shop error'
    [(start, end, value)] = scope.namespace_values("victorialogs", expr, "")
    assert expr[start:end] == value == "shop"


@pytest.mark.parametrize("note", ["# level:=fatal", "# it's level:i(fatal)", "# | filter x", "# words"])
def test_a_comment_is_no_filter_of_a_log_query_that_answered_nothing(note):
    expr = '{app="shop"} boom'
    bare = dashboard_zero.log_verdict(expr, dict(LEVELS, with_level=0), "the last 1h", "victorialogs", expr)
    assert bare and bare[0] == "ok"
    assert dashboard_zero.log_verdict(f"{expr} {note}", dict(LEVELS, with_level=0), "the last 1h", "victorialogs", expr) == bare


def test_comments_are_blanked_in_linear_time():
    started = time.perf_counter()
    scope.blank_comments('"' + '\\"' * 20000)
    scope.blank_comments('#"' * 20000)
    assert time.perf_counter() - started < 0.2
