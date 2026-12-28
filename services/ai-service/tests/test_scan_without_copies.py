"""A scan that looks ahead of each character or match reads the text where it is: cutting the rest of the text at each
one copies it again and again, and the time grows with the square of the length."""
from app.services.ai import cause_closing_json, dashboard_plan, dashboard_signals, debug_dump, screen_assist


class Whole(str):
    """A text of which no open-ended slice is taken."""

    def __getitem__(self, key):
        assert not (isinstance(key, slice) and key.stop is None and key.start), "the rest of the text was copied"
        return super().__getitem__(key)


def test_the_logsql_pipes_are_read_where_they_are():
    assert dashboard_plan.is_logsql_stats(Whole("a | fields x | b " * 50 + "| stats count()"))
    assert not dashboard_plan.is_logsql_stats(Whole("a | fields x " * 50))


def test_the_look_ahead_patterns_match_from_a_position():
    assert screen_assist._scan_regex(Whole("(a+){2}x{3}(b)*"))[0]
    assert not screen_assist._scan_regex(Whole("(a)x(b){"))[0]
    assert screen_assist._GROUP_QUANTIFIER.match("x)  {3", 2)
    assert screen_assist._BOUND_START.match("ab{3}", 2)
    assert debug_dump._IMAGE_TAIL.match("host:5000/team/app:v1", 9)
    assert dashboard_signals._CALL_AHEAD.match("rate (x)", 4)
    assert cause_closing_json._KO_AFTER.match("json 형식", 4).group(1) == "형식"
