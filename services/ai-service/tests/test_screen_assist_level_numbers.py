"""A level written as a number: what is said of it gives the numbers, which of them are errors and a filter that finds them,
or says that this is not known (facts.py _level_lines). tool-server/level_scale_test.go says the same numbers."""
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.services.ai import dashboard_material, dashboard_pieces, facts

TENS = {"errors": ["50", "60"], "warnings": ["40"]}
TEXT = {"error": '|~ "E|50|60"', "warning": '|~ "W|40"', "warning_or_worse": '|~ "A|40|50|60"'}


def _rendered(**levels):
    return facts.render(facts.clean({"levels": levels}), "write_query", datetime(2026, 12, 27, tzinfo=timezone.utc))


def _numbered(values, numbers=None, name="level", parser="json", lines=100):
    out = {"name": name, "in": parser, "lines": lines, "values": [{"value": v, "lines": n} for v, n in values]}
    return out | ({"numbers": numbers} if numbers else {})


def test_a_known_scale_is_said_with_its_values_its_errors_and_one_filter():
    said = _rendered(lines=100, with_level=0, name="", text_filters=TEXT, numbered=_numbered([("30", 84), ("50", 16)], TENS))
    assert "<<<level>>> (<<<30 84, 50 16>>>). Read as errors: 50, 60; as warnings: 40." in said
    assert f"error: <<<{TEXT['error']}>>>" in said and "Say the number" in said
    assert "does not find" not in said and said.count("copy one of these") == 1


def test_a_number_two_loggers_read_differently_is_said_as_such():
    said = _rendered(lines=100, with_level=0, name="", text_filters=TEXT,
                     numbered=_numbered([("40", 9), ("50", 1)], {"errors": ["50", "60"], "unsure": ["40"]}))
    assert "Read as errors: 50, 60." in said and "40 is a warning for some loggers and an error for others" in said
    assert "warning filter finds level words only" in said


def test_numbers_of_an_unknown_scale_are_listed_and_not_guessed():
    said = _rendered(lines=100, with_level=0, name="", text_filters=TEXT, numbered=_numbered([("100", 3), ("200", 1)], lines=60))
    assert "<<<100 3, 200 1>>>" in said and "is not known: do not guess" in said and "list them" in said
    assert "Read as errors" not in said and f"error: <<<{TEXT['error']}>>>" in said


def test_stored_numbers_of_a_known_scale_are_in_the_filters_said():
    said = _rendered(lines=100, with_level=100, name="level", values=[{"value": "30", "lines": 84}, {"value": "50", "lines": 16}],
                     filters={"error": 'level:~"error|50|60"'}, text_filters=TEXT, stored_numbers=TENS)
    assert "copy one of these exactly" in said and "also find the numbers: errors: 50, 60; warnings: 40" in said


def test_a_filter_that_finds_no_value_is_not_offered_to_be_copied():
    said = _rendered(lines=100, with_level=100, name="level", values=[{"value": "100", "lines": 84}, {"value": "200", "lines": 16}],
                     filters={"error": 'level:~"E"'}, unclassified=["100", "200"])
    assert "copy one of these" not in said and "never search the line" not in said
    assert "No value is a level word" in said and "do not guess" in said


def test_a_name_that_gives_no_line_a_level_is_said():
    said = _rendered(lines=10, with_level=10, name="level", metadata_names=["detected_level"], no_level_names=["detected_level"],
                     values=[{"value": "info", "lines": 10}], filters={"error": "| F"})
    assert "<<<detected_level>>> gives these lines no level" in said


def test_without_a_numbered_level_the_words_are_as_they_were():
    filters = {"error": '| level=~"(?i)(error)"', "warning": '| level=~"(?i)(warn)"'}
    text = {"error": '|~ "E"', "warning": '|~ "W"'}
    said = "\n".join([
        _rendered(lines=100, with_level=60, name="level", values=[{"value": "info", "lines": 60}], filters=filters, text_filters=text),
        _rendered(lines=100, with_level=0, name="", text_filters=text),
    ])
    assert hashlib.sha256(said.encode()).hexdigest() == "25b9b4105af09875a541607ff3fe186a659a89833e905a6ee19cd9eedfd501e7"


# the answers k8s-service makes, written by its own test (logsearch line_scale_test.go), with the longest names it takes
MADE = json.loads((Path(__file__).parent / "fixtures" / "level_filters.json").read_text())


@pytest.mark.parametrize("case", MADE, ids=lambda c: c["case"].replace(" ", "-"))
def test_every_filter_the_server_makes_reaches_the_prompt(case):
    levels = case["levels"]
    cleaned = facts.clean({"levels": levels})["levels"]
    assert cleaned["filters"] == levels["filters"] if levels["filters"] else "filters" not in cleaned
    assert cleaned["text_filters"] == levels["text_filters"]
    said = _rendered(**levels)
    # the dashboard draft's reads copy them too
    for found in (levels["filters"], levels["text_filters"]):
        assert all(text in dashboard_material._filters(found) for text in found.values())
        assert dashboard_pieces._filter({"f": found}, "f") == found.get("error", "")
    for text in (levels["filters"] or levels["text_filters"]).values():
        assert f"<<<{facts.inside_arrows(text)}>>>" in said


def test_a_filter_too_long_to_give_is_said_and_not_dropped_in_silence(caplog):
    said = _rendered(lines=100, with_level=100, name="level", values=[{"value": "info", "lines": 100}],
                     filters={"error": "| level=~\"" + "e" * 2000 + "\"", "warning": "| W"})
    assert "The error filter is not given here (too long): do not write one in its place" in said and "eeee" not in said
    assert "warning: <<<| W>>>" in said and "too long" in caplog.text


def test_a_number_that_is_not_given_is_not_asked_to_be_filtered_on():
    said = _rendered(lines=100, with_level=0, name="", text_filters=TEXT, numbered={"name": "level", "in": "json", "lines": 100})
    assert "filter on that number" not in said and "is not given here" in said and "say so in your answer" in said
