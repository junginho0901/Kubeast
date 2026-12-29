from datetime import datetime, timezone

from app.services.ai import facts

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
TEXT = {"error": '|~ "T-error"', "warning": '|~ "T-warn"', "warning_or_worse": '|~ "T-both"'}


def said(**levels):
    return facts.render(facts.clean({"levels": {"lines": 0, "with_level": 0, "failed": "log store: timed out", **levels}}), "write_query", NOW)


def test_unread_levels_give_the_text_filters_and_ask_for_no_guessed_name():
    text = said(text_filters=TEXT)
    assert '<<<|~ "T-error">>>' in text and '<<<|~ "T-warn">>>' in text
    assert "label_names" in text and "text was searched" in text
    assert "filter once by the level" not in text


def test_unread_levels_with_no_filter_at_all_search_words_and_say_so():
    text = said()
    assert "could not be read" in text and "word search" in text and "label_names" in text
