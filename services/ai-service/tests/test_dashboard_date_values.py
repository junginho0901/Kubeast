"""A query read in a date unit gives its values as dates too, and the AI help's unit ids and sizes are the unit table's."""
import json
import re
from pathlib import Path

from app.services.ai import dashboard_builder, dashboard_grounds, dashboard_panel_query as pq

TABLE = json.loads((Path(__file__).parents[3] / "frontend/src/utils/units.json").read_text())
UNITS = {row["id"]: row for row in TABLE["units"]}


def test_a_date_is_written_from_the_number_before_it_is_rounded():
    item = {"points": [{"v": "1735372800000"}, {"v": "1735372801000"}]}
    out = pq.series_summary(item, "Asia/Seoul")
    assert out["last_date"] == "2024-12-28 17:00:01+09:00"
    assert (out["min_date"], out["max_date"]) == ("2024-12-28 17:00:00+09:00", "2024-12-28 17:00:01+09:00")
    assert "mean_date" not in out
    assert "last_date" not in pq.series_summary(item)
    assert "last_date" not in pq.series_summary({"points": [{"v": "1e300"}]}, "UTC")


def test_only_a_date_unit_is_written_as_a_date():
    for unit in ("dateTimeAsIso", "dateTimeFromNow", "time:HH:mm"):
        assert pq.date_zone(unit, "UTC") == "UTC", unit
    for unit in ("", "s", "dtdurations", "bytes"):
        assert pq.date_zone(unit, "UTC") == "", unit


def test_the_units_the_prompt_names_are_in_the_table():
    named = re.search(r"Units: (.*?)\. In PromQL", dashboard_builder.NOTE_BASE).group(1)
    ids = re.sub(r"\([^)]*\)", "", named).split(",")
    assert [i.strip() for i in ids if i.strip() not in UNITS] == []
    # the two that only a turn about a dashboard is told
    for unit in ("dateTimeAsIso", "dtdurations"):
        assert unit in dashboard_builder.LAYOUT_KEYS and unit not in dashboard_builder.NOTE_BASE and unit in UNITS, unit


def test_the_sizes_the_help_compares_by_are_the_tables():
    for unit, (dimension, size) in dashboard_grounds._DIMENSIONS.items():
        row = UNITS[unit]
        if dimension == "time":
            assert row.get("mul", 1) / row.get("div", 1) == size, unit
        elif dimension in ("bytes", "bits"):
            base = 1024 if row["kind"] == "iec" else 1000
            assert base ** row.get("start", 0) == size, unit
