"""The dashboard AI's readers of a query and the chat's readers of an answer go over a text once, so the time grows with its
length and not faster. Each is held to the pattern written out here, which it was read by before."""
import random
import re
import time

import pytest

from app.services import cause_object, edge_gap
from app.services.ai import (
    dashboard_builder, dashboard_grounds, dashboard_plan, dashboard_signals, dashboard_zero, debug_dump, history,
    screen_assist, tool_result_compact, trace_first,
)

ROUNDS = 6000
STRING = r'"(?:\\.|[^"\\])*"|`[^`]*`'
OLD_STRINGS = re.compile(STRING)
OLD_BRACES = re.compile(r'\{(?:' + STRING + r'|[^{}"`])*\}')
NAME = r'(?P<neg>(?:!|-|\bNOT\s+))?(?P<name>"[^"\\]+"|[A-Za-z_][\w.\-]*)\s*'
OLD_FILTER = re.compile(NAME + r'(?P<op>:=|:~|=~|!~|!=|=|:)\s*(?P<value>' + STRING + r'|in\([^)]*\)|[A-Za-z_][\w\-]*)')
OLD_UNREAD = re.compile(NAME + r"(?::=|:~|=~|=|:)\s*(?!in\()(?:[A-Za-z_]\w*)?\(")
OLD_MATCHER = re.compile(r'([A-Za-z_][\w.]*)\s*(=~|!~|!=|=)\s*(?:"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\'|`([^`]*)`)', re.A)
OLD_COMPARISON = re.compile(
    r"""("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`)|(?:==|!=|>=|<=|>|<)\s*(?:bool\s+)?[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?![\w.])""")
OLD_SELECTOR = re.compile(r"([A-Za-z_:][A-Za-z0-9_:]*)\s*\{([^{}]*)\}")
OLD_EQUAL = re.compile(r'([A-Za-z_]\w*)\s*(=~|=)\s*"((?:\\.|[^"\\])*)"')
OLD_PIECES = re.compile(r'''("(?:[^"\\]|\\.)*")|('[^'"\\]*')''')
OLD_REFS = re.compile(r"\$(?:\{([^}]+)\}|([A-Za-z_]\w*))")
OLD_BLOCK = re.compile(r"(`{3,}).*?\1", re.DOTALL)
OLD_ENDS = re.compile(r"\s*(?:->|→)\s*")
OLD_LINK = re.compile(r"\]\(/[^)\s]*\)")
OLD_CREATED = re.compile(r"^CreationTimestamp:[ \t]+(.+?)[ \t]*$", re.M)
OLD_QUERY = re.compile(r"(://[^\s\"'?]*)\?[^\s\"']*")

QUERY_PARTS = ['"', '"', "'", "`", "\\", '\\"', "\\\n", "\n", " ", "a", "é", "1", ".", "-", "=", ":", "=~", "!=", "NOT ", "a-NOT ", "in(", "i(", "(", ")", ",", "{", "}", "{", "}",
               "level", "level:error", 'severity="error"', '{app="a"}', "node", "ready", "by (a)", "> 1", "== bool 2 ", "$", "${", "[5m]", "5m"]
TEXT_PARTS = ["`", "``", "```", "````", "`````", " ", "  ", "\t", "\n", "\u3000", "a", "->", "→", "](/", "](", "/x", ")", "://h", "?", "?a=b", '"', "CreationTimestamp:", "CreationTimestamp:  Thu, 13 Oct "]


def _texts(parts, seed, rounds):
    rnd = random.Random(seed)
    return ["".join(rnd.choice(parts) for _ in range(rnd.randint(0, 18))) for _ in range(rounds)]


def _found(pattern, expr):
    return [(m.start(), m.groupdict()) for m in pattern.finditer(expr) if m.group("name")]


def test_log_and_trace_queries_are_read_as_before():
    selectors = filters = 0
    for expr in _texts(QUERY_PARTS, 1, 3 * ROUNDS):
        assert dashboard_zero._strings(expr) == [m.span() for m in OLD_STRINGS.finditer(expr)], repr(expr)
        assert dashboard_zero._selectors(expr) == [m.span() for m in OLD_BRACES.finditer(expr)], repr(expr)
        assert _found(dashboard_zero._MATCHER, expr) == _found(OLD_FILTER, expr), repr(expr)
        assert _found(dashboard_zero._UNREAD_LEVEL, expr) == _found(OLD_UNREAD, expr), repr(expr)
        pieces = trace_first._pieces(expr)
        assert "".join(text for _, text in pieces) == expr, repr(expr)
        assert [text for kind, text in pieces if kind == "s"] == [m.group() for m in OLD_PIECES.finditer(expr)], repr(expr)
        selectors += bool(dashboard_zero._selectors(expr))
        filters += bool(_found(OLD_FILTER, expr))
    assert selectors > 1000 and filters > 1000


def _takes_nothing(value):
    try:
        return re.fullmatch(value, "") is not None
    except re.error:
        return True


def test_metric_queries_are_read_as_before():
    for expr in _texts(QUERY_PARTS, 2, 2 * ROUNDS):
        matchers = [(m[1], m[2], next((g for g in m.groups()[2:] if g is not None), "")) for m in OLD_MATCHER.finditer(expr)]
        assert dashboard_signals._matchers(expr) == matchers, repr(expr)
        bare = re.sub(r"\s+\)", ")", OLD_COMPARISON.sub(lambda m: m.group(1) or "", expr)).strip()
        assert dashboard_builder._without_comparisons(expr) == bare, repr(expr)
        need = {}
        for m in OLD_SELECTOR.finditer(expr):
            for label, op, value in OLD_EQUAL.findall(m[2]):
                if value and (op == "=" or not _takes_nothing(value)):
                    need.setdefault(m[1], set()).add(label)
        assert dashboard_builder._required_labels(expr) == need, repr(expr)
        reads = dashboard_plan._formula_reads({"ext": {"type": "math", "expression": expr}})
        assert reads == [a or b for a, b in OLD_REFS.findall(expr.strip())], repr(expr)
        for name in re.findall(r"\w+", expr):
            ready = re.search(r"kube_node_status_condition|node.*(not_?)?ready|unschedulable", name, re.I)
            assert bool(dashboard_signals._RESOURCE_NAME["not_ready"].search(name)) == bool(ready), repr(name)


@pytest.mark.parametrize("expr,names", [
    ('sum by (pod) (rate(http_requests_total{code="5..", pod=~"a"}[5m])) / on (pod) up', ["http_requests_total", "up"]),
    ('label_replace(up{a="by (x)"}, "ns", "$1", \'on (y)\', "")', ["up"]),
    ("sum by (a) (x) / sum by (b", ["x", "b"]),
    ("up[5m offset 5m", ["up"]),
])
def test_the_metrics_a_query_reads(expr, names):
    assert dashboard_signals.metric_names_of(expr) == names


@pytest.mark.parametrize("expr,filters", [
    ('{app="a", level="error"} |= "level:warn"', [("level", "=", ["error"], True)]),
    ("a-NOT level:error", []),
    ("NOT NOT level:error", []),
    ('x "level":in(error, "warn")', [("level", ":", ["error", "warn"], False)]),
    ('{a="\\"level=x"} | level = `error`', [("level", "=", ["error"], False)]),
])
def test_a_level_filter_is_found_where_it_stands(expr, filters):
    assert dashboard_zero._level_filters(expr) == filters


def test_answers_are_read_as_before():
    for text in _texts(TEXT_PARTS, 3, 3 * ROUNDS):
        assert history._without_blocks(text) == OLD_BLOCK.sub("[output omitted]", text), repr(text)
        assert edge_gap._EDGE_SPLIT.split(text) == OLD_ENDS.split(text), repr(text)
        assert tool_result_compact.links_in(text) == len(OLD_LINK.findall(text)), repr(text)
        now, was = cause_object._DESCRIBE_CREATED.search(text), OLD_CREATED.search(text)
        assert (now and now[1]) == (was and was[1]), repr(text)
        cut = debug_dump._QUERY.sub(lambda m: m.group(1) + ("?…" if m.group(2) else ""), text)
        assert cut == OLD_QUERY.sub(r"\1?…", text), repr(text)


@pytest.mark.parametrize("text,answer", [
    ('```json\n{"a": 1}\n```', {"a": 1}),
    ('  ``` {"a": "```"} ```  ', {"a": "```"}),
    ('Here it is: {"a": {"b": 2}} done', {"a": {"b": 2}}),
    ("```json\n[1]\n```", None),
    ("```json {} ``` and }", None),
])
def test_an_answer_in_a_fence_is_read(text, answer):
    assert screen_assist.parse_answer(text) == answer


@pytest.mark.parametrize("text,plain", [
    ("a ```` x ``` y ```` b", "a [output omitted] b"),
    ("a ```` x ``` y", "a [output omitted] y"),
    ("a `````` b", "a [output omitted] b"),
    ("a ````` b", "a  b"),
    ("a ``` b", "a  b"),
    ("one \t \n\n\n\ntwo", "one\n\ntwo"),
])
def test_a_block_ends_at_its_own_fence(text, plain):
    assert history.to_plain(text) == plain


N = 20000
OPEN = '"' + '\\"' * N
LONG = [
    lambda: dashboard_signals.metric_names_of(OPEN),
    lambda: dashboard_signals.metric_names_of("a" * 2 * N),
    lambda: dashboard_signals.metric_names_of("by(" * 2 * N),
    lambda: dashboard_signals._RESOURCE_NAME["not_ready"].search("node" * N),
    lambda: dashboard_grounds._counts(OPEN),
    lambda: dashboard_builder._without_comparisons(OPEN),
    lambda: dashboard_builder._without_comparisons("a" + " " * 4 * N + "b"),
    lambda: dashboard_builder._required_labels("a" * 2 * N),
    lambda: dashboard_builder._required_labels("a{" + "a" * 2 * N + "}"),
    lambda: dashboard_zero._emptied(OPEN),
    lambda: dashboard_zero._pipes("'" + "\\'" * N),
    lambda: dashboard_zero._selectors('{\\"' * N),
    lambda: dashboard_zero._selectors('{"' + '{\\"' * N + '"' + " " * N),
    lambda: dashboard_zero._level_filters("a" * 2 * N),
    lambda: dashboard_zero._unread_level_filter("a" * 2 * N),
    lambda: dashboard_zero._level_filters('{a="b"} | level="error" ' * (N // 4)),
    lambda: trace_first.tidy(OPEN),
    lambda: dashboard_plan._formula_reads({"ext": {"type": "math", "expression": "${" * 2 * N}}),
    lambda: history.to_plain("a" + "`" * N),
    lambda: history.to_plain("a" + " " * 4 * N + "b"),
    lambda: tool_result_compact.links_in("](/" * 2 * N),
    lambda: edge_gap.ends("a" + " " * 4 * N + "b"),
    lambda: cause_object._DESCRIBE_CREATED.search("CreationTimestamp: a" + " " * 4 * N + "b"),
    lambda: debug_dump._QUERY.sub("", "://" * 2 * N),
    lambda: screen_assist.parse_answer("```json " + " " * (N // 4) + "x"),
]


@pytest.mark.parametrize("read", LONG, ids=map(str, range(len(LONG))))
def test_a_long_text_is_read_once(read):
    # the processor's time, not the clock's: each takes under 0.1 s, and over 2 s where the time grows with the square
    started = time.process_time()
    read()
    assert time.process_time() - started < 1
