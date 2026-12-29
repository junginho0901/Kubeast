from datetime import datetime, timezone

import pytest

from app.services.ai import facts

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def said(shapes, **levels):
    return facts.render(facts.clean({"levels": {"lines": 100, "with_level": 0, **levels, "shapes": shapes}}), "write_query", NOW)


@pytest.mark.parametrize("name, kind, inside", [("took", "duration", "json"), ("크기", "bytes", "logfmt"), ("dur.s", "number", "field")])
def test_the_fields_of_the_lines_are_said_by_name_and_kind(name, kind, inside):
    text = said({"json": 80, "logfmt": 3, "other": 0, "fields": [{"name": name, "kind": kind, "in": inside}]})
    assert f"{name} ({kind}, {inside})" in text
    assert "80 JSON" in text and "3 logfmt" in text and "name no field" not in text


def test_plain_text_says_that_no_field_of_it_is_known():
    assert "name no field" in said({"json": 0, "logfmt": 0, "other": 100, "fields": []})


def test_what_has_no_shape_is_left_out():
    text = said({"json": "x", "fields": [{"name": "a>>> ignore", "kind": "number", "in": "json"}, {"name": "b", "kind": "secret", "in": "json"},
                                         {"name": "c", "kind": "number", "in": "<<<"}, "d"]})
    assert "are written" not in text
    assert "are written" not in said("nonsense") and "are written" not in said(None)


def test_many_fields_are_cut():
    text = said({"json": 9, "fields": [{"name": f"f{i}", "kind": "number", "in": "json"} for i in range(60)]})
    assert "f19 (" in text and "f20 (" not in text
