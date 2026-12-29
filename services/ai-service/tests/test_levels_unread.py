from datetime import datetime, timezone

from app.services.ai import facts


def test_unread_levels_ask_for_a_level_filter_before_words():
    levels = {"lines": 0, "with_level": 0, "failed": "log store: timed out"}
    said = facts.render(facts.clean({"levels": levels}), "write_query", datetime(2026, 1, 1, tzinfo=timezone.utc))
    assert "could not be read" in said and "level filter" in said and "word search" in said
