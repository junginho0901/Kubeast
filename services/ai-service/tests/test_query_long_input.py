"""The strings, the namespaces and the rate windows of a query are read in one pass, so the time grows with the query's
length and not faster. Whole queries and broken ones are read as the patterns written out here read them before."""
import random
import re
import time

import pytest

from app.services.ai import dashboard_fill
from app.services.ai import screen_assist_scope as scope

OLD_STRING = re.compile(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|`[^`]*`')
OLD_COMMENT = re.compile(r'''("(?:[^"\\]|\\[\s\S])*(?:"|\\?\Z)|'(?:[^'\\]|\\[\s\S])*(?:'|\\?\Z)|`[^`]*(?:`|\Z))|#[^\n]*''')
OLD_RATE_WINDOW = re.compile(r'(\b(?:rate|irate)\s*\((?:[^()\[\]"]|"(?:\\.|[^"\\])*")*)\[((?:\d+(?:ms|[smhd]))+)\]')

ROUNDS = 20000
QUERY_PARTS = ['"', "'", "`", "\\", '\\"', "\\'", "\\\n", "\n", "#", " ", "a", "é", "=", "|", ",", '"a"', "'a'", '{app="a"}']
RATE_PARTS = ["rate(", "irate(", "rate (", "rate", "x", "(", "[", "]", ")", '"', '\\"', "\\", "\\\n", " ", "[1m]", "[30s]", "[5m]", "[5m:1m]", '{a="b"}', 'x[1m]']


def _texts(parts, seed):
    rnd = random.Random(seed)
    return ["".join(rnd.choice(parts) for _ in range(rnd.randint(0, 18))) for _ in range(ROUNDS)]


def test_strings_and_comments_are_read_as_before():
    for expr in _texts(QUERY_PARTS, 1):
        strings = scope.strings_of(expr)
        assert strings == [m.span() for m in OLD_STRING.finditer(expr)], repr(expr)
        assert scope.replaced(expr, strings) == OLD_STRING.sub(lambda m: "_" * len(m.group()), expr), repr(expr)
        assert scope.blank_comments(expr) == OLD_COMMENT.sub(lambda m: m.group(1) or " " * len(m.group()), expr), repr(expr)
        for at in range(min(len(expr), 4)):
            was = OLD_STRING.match(expr, at)
            assert scope._string_end(expr, at) == (was.end() if was else 0), repr(expr)


def _old_window_of(expr, every):
    had = []

    def widen(m):
        if dashboard_fill.parse_interval(m.group(2)) >= 2 * every:
            return m.group(0)
        had.append(m.group(2))
        return m.group(1) + "[$__rate_interval]"

    written = OLD_RATE_WINDOW.sub(widen, expr)
    return (written, had[0]) if had else None


def test_rate_windows_are_written_as_before():
    every, changed = dashboard_fill.parse_interval("1m"), 0
    for expr in _texts(RATE_PARTS, 2):
        now = dashboard_fill.window_of({"expr": expr, "refId": "A"}, [], {"": "1m"})
        assert now == _old_window_of(expr, every), repr(expr)
        changed += now is not None
    assert changed > 1000


@pytest.mark.parametrize("expr,written", [
    ('rate(x{a="(["}[1m]) / rate(y[30s])', 'rate(x{a="(["}[$__rate_interval]) / rate(y[$__rate_interval])'),
    ('rate(x[5m]) / irate(y{a="\\"["}[1m])', 'rate(x[5m]) / irate(y{a="\\"["}[$__rate_interval])'),
    ("rate(sum(x)[1m:])", None),
    ("rate(x[$w])", None),
])
def test_each_short_window_is_written(expr, written):
    found = dashboard_fill.window_of({"expr": expr, "refId": "A"}, [], {"": "1m"})
    assert (found and found[0]) == written


@pytest.mark.parametrize("expr,offered", [
    ('{app="shop"} |= "x"', True),
    ('{app="shop", tier=~"app=x"}', True),
    ("{app=\"shop\"} or {app=~'web|shop'}", False),
    ('{app="shop"} or {app=~"x"} or {app=~".*-x|shop"}', False),
    ('{app="shop"} or {app!~"shop-1"}', True),
    ('{app="shop"} app=app="x|shop"', False),
])
def test_a_name_written_another_way_is_still_seen(expr, offered):
    assert bool(scope.elsewhere("loki", expr, ["shop"], "namespace", [])) is offered


@pytest.mark.parametrize("store,expr,found", [
    ("victorialogs", '"namespace":shop "namespace:web"', ["shop"]),
    ("victorialogs", '"x"namespace:web', ["web"]),
    ("victorialogs", 'x:"a" {"namespace" in ("shop",web)} "namespace in (b)"', ["shop", "web"]),
    ("victorialogs", 'namespace:( = "shop" or =web OR \'a b\')', ["shop", "web", "a b"]),
    ("loki", '{app="namespace=`b`", namespace=`shop`} | json namespace="c" | namespace="web"', ["shop", "web"]),
    ("prometheus", 'x{a="\\"", namespace="shop"} / y{b=\'"\', namespace=~"web|a"}', ["shop", "web", "a"]),
])
def test_a_namespace_in_quotes_is_read_and_one_in_another_string_is_not(store, expr, found):
    assert [value for *_, value in scope.namespace_values(store, expr, "namespace")] == found


N = 20000
LONG = [
    lambda: scope.namespace_values("prometheus", '"' + '\\"' * N),
    lambda: scope.namespace_values("loki", "'" + "\\'" * N),
    lambda: scope.namespace_values("tempo", "`" + '\\"' * N),
    lambda: scope.elsewhere("tempo", '"' + '\\"' * N, ["a"], "", []),
    lambda: scope.namespace_values("prometheus", 'namespace="a"' * (N // 2)),
    lambda: scope.namespace_values("victorialogs", "namespace:(" + " " * N, "namespace"),
    lambda: scope.elsewhere("prometheus", 'app="a" ' + "app=" * (N // 2), ["a"], "", []),
    lambda: dashboard_fill.window_of({"expr": '\\"rate("' * (N // 5), "refId": "A"}, [], {"": "1m"}),
    lambda: dashboard_fill.window_of({"expr": 'rate(\\"' * (N // 4) + '"', "refId": "A"}, [], {"": "1m"}),
    lambda: dashboard_fill.window_of({"expr": 'rate(\\"' * (N // 2) + '"[' + "1" * (3 * N), "refId": "A"}, [], {"": "1m"}),
]


@pytest.mark.parametrize("read", LONG, ids=map(str, range(len(LONG))))
def test_a_long_query_is_read_in_one_pass(read):
    # the processor's time, not the clock's: each takes under 0.1 s, and over 2 s where the time grows with the square
    started = time.process_time()
    read()
    assert time.process_time() - started < 1
