"""dashboard_builder.builds reads a long message in time linear in its length and answers as the patterns it replaced did
(written out here) on random messages of the words they read."""
import random
import re
import time

import pytest

from app.services.ai import dashboard_builder

# (either language's noun with either's verb since: the nouns are shared)
OLD_EN = re.compile(r"\b(?:create|make|build|add|import)\b\s+(?:me\s+)?(?:a|an|the|new|one)?\s*(?:\w+\s+){0,3}?(?:(?:dashboards?|panels?)\b|\ub300\uc2dc\ubcf4\ub4dc|\ud328\ub110)")
OLD_KO = re.compile(r"(?:\ub300\uc2dc\ubcf4\ub4dc|\ud328\ub110|(?<![a-z0-9_-])(?:dashboards?|panels?)(?![a-z0-9_-]))\S*\s*(?:\S+\s+){0,2}?(?:\ub9cc\ub4e4\uc5b4|\ucd94\uac00\ud574|\uc0dd\uc131\ud574|\uadf8\ub824|\uac00\uc838\uc640)"
                    r"\s*(?:\uc918|\uc8fc\uc138\uc694|\uc904\ub798|\ubd10)")
PANEL, MAKE, PLEASE = "\ud328\ub110", "\ub9cc\ub4e4\uc5b4", "\uc918"
PARTS = ["create", "make", "add", "me", "a", "an", "new", "dashboard", "dashboards", "panel", "cpu", "x", ".", ",", " ", " ", " ", "  ",
         "\n", "\t", PANEL, "\ub300\uc2dc\ubcf4\ub4dc", "\uc744", MAKE, "\uadf8\ub824", "\uac00\uc838\uc640", PLEASE, "\ubd10", "\uc8fc\uc138\uc694"]


@pytest.fixture(autouse=True)
def writes_offered(monkeypatch):
    monkeypatch.setattr(dashboard_builder, "note", lambda tools: "on")


def test_answers_as_the_patterns_it_replaced():
    rnd = random.Random(7)
    asked = 0
    for _ in range(40000):
        text = "".join(rnd.choice(PARTS) for _ in range(rnd.randint(1, 14)))
        want = bool(OLD_EN.search(text) or OLD_KO.search(text))
        asked += want
        assert dashboard_builder.builds(text, []) is want, repr(text)
    assert asked > 500


@pytest.mark.parametrize("text", [
    PANEL * 50000, (PANEL + " ") * 50000, PANEL + MAKE * 50000, (PANEL + " " + MAKE + " ") * 20000 + "x",
    "create" + " " * 200000, "create " * 30000, "make a " + "x" * 200000, "create " + "x " * 100000,
], ids=["one word", "words", "verb repeated", "both", "spaces", "verbs", "long word", "short words"])
def test_a_long_message_is_read_in_linear_time(text):
    began = time.perf_counter()
    dashboard_builder.builds(text, [])
    assert time.perf_counter() - began < 1


OLD_FALLBACK = re.compile(r"\s+or\s+(?:on\s*\(\s*\)\s*)?vector\(\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*\)\s*$", re.I)
OLD_SET_OP = re.compile(r"\s+(or|unless)\s+", re.I)
EXPR_PARTS = ["a", "sum(x)", "or", "OR", "unless", "on()", "vector(0)", "vector( 1 )", "(", ")", "{", "}", '"', "\\", " ", " ", " ", "  ", "\n"]


def test_a_query_is_split_as_the_patterns_it_replaced_did(monkeypatch):
    rnd = random.Random(11)
    exprs = ["".join(rnd.choice(EXPR_PARTS) for _ in range(rnd.randint(1, 16))) + rnd.choice(["", " or vector(0)", " or on() vector( 1 ) "])
             for _ in range(20000)]
    now = [(dashboard_builder._before_vector_fallback(e), dashboard_builder._or_branches(e)) for e in exprs]
    monkeypatch.setattr(dashboard_builder, "_VECTOR_FALLBACK", OLD_FALLBACK)
    monkeypatch.setattr(dashboard_builder, "_SET_OP", OLD_SET_OP)
    assert now == [(dashboard_builder._before_vector_fallback(e), dashboard_builder._or_branches(e)) for e in exprs]
    assert sum(left is not None for left, _ in now) > 100 and sum(len(branches) > 1 for _, branches in now) > 500


def test_a_query_of_many_spaces_is_split_in_linear_time():
    expr = "a" + " " * 40000 + "b"
    began = time.perf_counter()
    assert dashboard_builder._before_vector_fallback(expr) is None
    assert dashboard_builder._or_branches(expr) == [expr]
    assert time.perf_counter() - began < 1
