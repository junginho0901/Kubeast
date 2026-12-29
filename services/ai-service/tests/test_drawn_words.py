from datetime import datetime, timezone

from app.services.ai import facts

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def said(low, high):
    return facts.render(facts.clean({"drawn": {"series": 1, "min": low, "max": high}}), "adjust", NOW)


def test_the_numbers_are_what_the_queries_returned_not_what_is_drawn():
    assert "The queries returned values from 1 to 3 (raw: before unit, stacking or reducing)." in said(1, 3)
    assert "Every value returned is 7 (raw: before unit, stacking or reducing)." in said(7, 7)
