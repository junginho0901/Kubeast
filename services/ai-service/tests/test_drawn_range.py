from datetime import datetime, timezone

import pytest

from app.services.ai import facts

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def said(drawn, task="write_query"):
    return facts.render(facts.clean({"drawn": drawn}), task, NOW)


@pytest.mark.parametrize("low, high, low_said, high_said", [
    (0.00125, 0.5, "0.00125", "0.5"),
    (-40, 3221225472, "-40", "3221225472"),
    (1.25e-9, 98.123456789, "1.25e-09", "98.1235"),
])
def test_the_lowest_and_highest_value_drawn_are_said(low, high, low_said, high_said):
    text = said({"series": 4000, "min": low, "max": high})
    assert f"from {low_said} to {high_said}" in text
    assert "4000 series" in text
    assert "unit" in text  # said to be the query's own numbers


def test_one_value():
    assert "Every value drawn is 7." in said({"series": 1, "min": 7, "max": 7.0})


@pytest.mark.parametrize("drawn", [
    {"series": 2}, {"series": 2, "min": float("nan"), "max": 1}, {"series": 2, "min": 1, "max": float("inf")},
    {"series": 2, "min": 2, "max": 1}, {"series": 2, "min": True, "max": 3}, {"series": 2, "min": "1", "max": "2"},
    {"series": 2, "min": 1}, {"series": 2, "min": 0, "max": 10**400},
])
def test_no_range_is_said_of_what_is_no_pair_of_numbers(drawn):
    assert "from " not in said(drawn) and "Every value" not in said(drawn)


def test_values_without_a_count_say_nothing():
    assert said({"min": 1, "max": 2}) == ""


def test_an_explanation_has_its_numbers_from_the_summary():
    assert "from 1 to 2" not in said({"series": 1, "min": 1, "max": 2}, "explain_panel")
