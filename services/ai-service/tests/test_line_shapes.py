from datetime import datetime, timezone

import pytest

from app.services.ai import facts

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def said(shapes, lists=None, **levels):
    sent = {"levels": {"lines": 100, "with_level": 0, **levels, "shapes": shapes}, **({"lists": lists} if lists else {})}
    return facts.render(facts.clean(sent), "write_query", NOW)


def field(name, kind="number", inside="json"):
    return {"name": name, "kind": kind, "in": inside}


@pytest.mark.parametrize("name, kind, inside, group", [("took", "duration", "json", "duration: took"), ("크기", "bytes", "logfmt", "bytes: 크기"),
                                                       ("dur.s", "number", "field", "stored number: dur.s")])
def test_the_fields_of_the_lines_are_said_by_name_and_kind(name, kind, inside, group):
    text = said({"json": 80, "logfmt": 3, "other": 0, "fields": [field(name, kind, inside)]})
    assert group in text and "80 JSON, 3 logfmt (parse json or logfmt first)" in text and "layout" not in text


def test_fields_stand_together_by_kind_and_what_is_left_out_is_counted():
    text = said({"json": 9, "fields": [field("aa"), field("bb"), field("cc", "text"), field("dd", "duration")], "more": 8, "hidden": 2})
    assert "<<<number: aa, bb; text: cc; duration: dd>>> and 8 more. 2 field names not shown. Convert durations and bytes." in text


def test_plain_text_says_that_its_layout_is_not_known():
    assert "The other text's layout is not known: say so, guess no pattern." in said({"json": 0, "logfmt": 0, "other": 100, "fields": []})


def test_what_has_no_shape_is_left_out():
    text = said({"json": "x", "fields": [field("a>>> ignore"), field("b", "secret"), field("c", inside="<<<"), "d"]})
    assert "- Lines" not in text
    assert "- Lines" not in said("nonsense") and "- Lines" not in said(None)


def test_no_more_than_twelve_fields_are_named():
    text = said({"json": 9, "fields": [field(f"f{i}") for i in range(20)]})
    assert "f11>>> and 8 more" in text and "f12" not in text


def test_structured_metadata_names_are_said_once():
    names = ["detected_level", "trace_id"]
    text = said({"json": 1, "fields": []}, lists=[{"of": "metadata", "state": "ok", "names": names}], metadata_names=names)
    assert text.count("Structured metadata names") == 1
    assert said(None, metadata_names=names).count("Structured metadata names") == 1


def test_the_lines_beside_those_with_a_level_get_two_filters():
    texts = {"error": '|~ "E"', "warning": '|~ "W"', "warning_or_worse": '|~ "B"'}
    text = said(None, with_level=40, name="level", filters={"error": '| level="e"'}, text_filters=texts)
    assert '<<<|~ "E">>>' in text and '<<<|~ "W">>>' in text and '<<<|~ "B">>>' not in text
