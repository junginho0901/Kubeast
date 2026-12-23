"""The builder's prompt teaches the drawing keys the screens read, and only those.

The fixture is a document written the way the prompt says (no model). The dashboards service's own test
(TestTheDocumentTheBuilderPromptTeachesPassesTheCheckBeforeACard) runs it through POST /validate, and the frontend's
aiBuilderFixture.test.ts reads it with the screens' own functions.
"""
import json
import re
from pathlib import Path

from app.services.ai import dashboard_builder

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = Path(__file__).parent / "fixtures"
FIXTURE = FIXTURES / "dashboard_builder_draw_keys.json"
DASH = ROOT / "frontend" / "src" / "modules" / "dashboards"
PANELS = DASH / "panels"
SERVER = ROOT / "services" / "dashboards-service-go" / "internal" / "model"
FULL = dashboard_builder.NOTE_FULL


def _doc():
    return json.loads(FIXTURE.read_text())


def _drawn():
    return json.loads((FIXTURES / "dashboard_drawn_keys.json").read_text())


def _words(text):
    found = set(re.findall(r"[A-Za-z][A-Za-z0-9_.\-]*", text))
    # a dotted name (options.timezone) names its parts too
    return found | {part for word in found for part in word.split(".") if part}


def _line(start):
    return next(l for l in dashboard_builder.DRAW_KEYS.splitlines() + dashboard_builder.LAYOUT_KEYS.splitlines() if l.startswith(start))


def _fixture_keys():
    keys = set()
    for panel in _doc()["spec"]["panels"].values():
        custom = (panel.get("ext") or {}).get("fieldConfig.defaults.custom") or {}
        keys.update(custom)
        for over in panel.get("overrides", []):
            keys.update(over["set"])
        for part in ("legend", "tooltip"):
            keys.update((panel.get("options") or {}).get(part) or {})
        keys.update((panel.get("ext") or {}).get("kubeast.tooltip") or {})
        keys.update((panel.get("options") or {}).keys())
    return keys


def test_every_key_of_the_fixture_is_named_in_the_prompt():
    named = _words(dashboard_builder.DRAW_KEYS)
    missing = sorted(k for k in _fixture_keys() if k not in named)
    assert missing == []


def test_the_prompt_parts_are_in_the_full_note_and_are_ascii():
    assert dashboard_builder.DRAW_KEYS in FULL and dashboard_builder.LAYOUT_KEYS in FULL
    assert FULL.startswith(dashboard_builder.NOTE_BASE)
    assert dashboard_builder.DRAW_KEYS.isascii() and dashboard_builder.LAYOUT_KEYS.isascii() and dashboard_builder.NOTE_BASE.isascii()


def _start_sizes():
    source = (DASH / "edit" / "layoutEdit.ts").read_text()
    body = re.search(r"const START_SIZES: Record<string, \{ w: number; h: number \}> = \{(.*?)\n\}", source, re.S).group(1)
    return {k: (int(w), int(h)) for k, w, h in re.findall(r"'?([\w-]+)'?: \{ w: (\d+), h: (\d+) \}", body)}


def test_the_size_table_is_the_editors_start_sizes_for_the_kinds_the_builder_makes():
    sizes = _start_sizes()
    line = _line("- Size a panel")
    taught = {k: (int(w), int(h)) for k, w, h in re.findall(r"([\w-]+) (\d+)x(\d+)", line) if k != "..."}
    # a kind the base note names (the builder can make it) is taught when it differs from the default 12x8
    named = _words(dashboard_builder.NOTE_BASE)
    assert taught == {k: v for k, v in sizes.items() if v != (12, 8) and k in named}
    assert all(taught[k] == sizes[k] for k in taught)
    assert "any other kind (timeseries, table, heatmap, ...) 12x8" in line
    assert "keep the panels of one line to one height" in line


def test_the_fixture_is_sized_by_that_table_and_every_panel_is_placed_once():
    sizes = _start_sizes()
    doc = _doc()["spec"]
    placed = {}
    for item in doc["layout"]["items"]:
        panel = doc["panels"][item["panel"]]
        placed[item["panel"]] = placed.get(item["panel"], 0) + 1
        want = sizes.get(panel["kind"], (12, 8))
        if (panel.get("repeat") or {}).get("direction") == "h":
            assert (item["x"], item["w"], item["h"]) == (0, 24, want[1]), item["panel"]  # a line of its own
        else:
            assert (item["w"], item["h"]) == want, item["panel"]
    assert placed == {name: 1 for name in doc["panels"]}


def test_the_fixtures_cells_do_not_overlap_and_a_horizontal_repeat_has_its_line_to_itself():
    doc = _doc()["spec"]
    items = doc["layout"]["items"]
    for a in items:
        for b in items:
            if a is not b:
                assert not (a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"] and a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"]), (a, b)
    repeated = next(i for i in items if (doc["panels"][i["panel"]].get("repeat") or {}).get("direction") == "h")
    assert [i["panel"] for i in items if repeated["y"] <= i["y"] < repeated["y"] + repeated["h"]] == [repeated["panel"]]


def test_the_unit_rules_follow_the_editors_name_rules():
    source = (DASH / "edit" / "unit" / "units.ts").read_text()
    for suffix in ("_bytes", "_seconds", "_milliseconds", "_ratio", "_utilization", "_percent", "_celsius", "_hertz"):
        # units.ts writes some of them as one pattern, `_(ratio|utilization|utilisation)$`
        assert suffix.lstrip("_") in source and suffix in dashboard_builder.LAYOUT_KEYS, suffix
    for unit in ("binBps", "ops", "reqps", "percentunit", "celsius", "hertz"):
        assert f"id: '{unit}'" in source, unit
        assert unit in dashboard_builder.NOTE_BASE, unit


def test_a_saved_panel_is_never_given_an_automatic_unit_so_the_prompt_says_to_write_one():
    # edit/panel/auto.ts: withAutoUnit is the preview's; "The view of a saved dashboard never does this."
    source = (DASH / "edit" / "panel" / "auto.ts").read_text()
    assert "The view of a saved dashboard never does this" in source
    assert "Always write fieldDefaults.unit" in dashboard_builder.LAYOUT_KEYS
    for panel in _doc()["spec"]["panels"].values():
        if panel["kind"] in ("timeseries", "stat", "table"):
            assert panel.get("fieldDefaults", {}).get("unit"), panel["title"]


def test_the_fixtures_shared_query_is_no_duplicate_and_the_unshared_copy_is():
    from app.services.ai import dashboard_plan as plans

    doc = _doc()
    assert plans.duplicate_queries(doc) == []
    twin = json.loads(json.dumps(doc))
    del twin["spec"]["panels"]["restarts"]["queries"][0]["ext"]
    found = plans.duplicate_queries(twin)
    assert found and found[0]["panel"] == "restarts" and found[0]["sharedFrom"] == {"panel": "pods", "refId": "A"}
    shared = _line("- Write a query once")
    assert "ext.sharedFrom" in shared and "where the two panels have the same width the store is read once" in shared
    # sharedQuery.ts: a stat keeps its own width, so only panels of one width read one request
    assert "if (panel.kind === 'stat') return null" in (DASH / "sharedQuery.ts").read_text()


def test_the_repeat_and_auto_grid_keys_it_names_are_the_ones_the_model_holds():
    layout = dashboard_builder.LAYOUT_KEYS
    for word in ("repeat", "direction", "maxPerRow", "maxColumns", "columnWidthMode", "columnWidth", "rowHeightMode", "rowHeight", "fillScreen", "multi", "includeAll"):
        assert word in _words(layout), word
    spec = _doc()["spec"]
    variable = next(v for v in spec["variables"] if v["name"] == spec["panels"]["memory"]["repeat"]["variable"])
    assert variable["multi"] is True and variable["includeAll"] is True
    model = (DASH / "model.ts").read_text()
    assert "repeat?: { variable: string; direction?: string; maxPerRow?: number }" in model
    assert "maxColumns?: number" in model and "fillScreen?: boolean" in model


def test_the_series_override_keys_it_names_are_drawn_by_the_screens():
    drawn = set(_drawn()["override"])
    taught = {w.rstrip(",.;)") for w in _line("- timeseries, one series").split() if w.startswith("custom.")}
    assert {"custom.hideFrom", "custom.stacking", "custom.axisPlacement"} <= taught
    assert sorted(k for k in taught if k not in drawn) == []


def test_the_panel_wide_settings_it_names_are_drawn_by_the_screens_and_hideFrom_is_not_one_of_them():
    drawn = set(_drawn()["custom"])
    line = _line("- timeseries and trend, panel-wide")
    # the part after the panel's ext key, without the value choices (a|b|c)
    after = re.sub(r"[A-Za-z0-9\-+]+(?:\|[A-Za-z0-9\-+]+)+", "", line.split("]:", 1)[1])
    camel = set(re.findall(r"\b([a-z][A-Za-z]*[A-Z][A-Za-z]*|stacking|lineWidth)\b", after))
    assert {"drawStyle", "lineWidth", "fillOpacity", "stacking", "lineStyle", "axisPlacement", "scaleDistribution", "barAlignment", "thresholdsStyle"} <= camel
    assert sorted(camel - drawn) == []
    assert "hideFrom" not in line
    for key in (_doc()["spec"]["panels"]["requests"]["ext"]["fieldConfig.defaults.custom"]):
        assert key in drawn, key


def _declared_choices():
    """The literal choices the frontend's Custom type allows for each key that has them."""
    source = (PANELS / "timeseries.ts").read_text()
    body = re.search(r"export interface Custom \{(.*?)\n\}", source, re.S).group(1)
    out = {}
    for key, rest in re.findall(r"^\s+(\w+)\?: ([^\n]*)$", body, re.M):
        values = re.findall(r"'([^']+)'|(-?\d+)", rest)
        flat = {a or b for a, b in values}
        if flat and "{" not in rest:
            out[key] = flat
    out["lineStyle"] = set(re.findall(r"'(solid|dash|dot)'", body))
    return out


def _taught_choices(line, key):
    found = re.search(rf"\b{key}\b[^|;]*?((?:[\w+\-]+\|)+[\w+\-]+)", line)
    return set(found.group(1).split("|")) if found else None


def test_the_value_choices_it_gives_are_the_ones_the_frontend_accepts():
    line = _line("- timeseries and trend, panel-wide")
    declared = _declared_choices()
    for key in ("drawStyle", "showPoints", "lineInterpolation", "axisPlacement", "barAlignment", "lineStyle"):
        taught = _taught_choices(line, key)
        assert taught == declared[key], (key, taught, declared[key])
    legend = (PANELS / "timeseries.ts").read_text()
    assert "placement === 'right'" in legend and "displayMode === 'table'" in legend and "displayMode !== 'hidden'" in legend
    assert "placement bottom|right" in _line("- a panel that draws a legend") and "displayMode list|table|hidden" in _line("- a panel that draws a legend")


def test_the_legend_line_names_every_panel_kind_that_reads_the_legend_options_and_its_width_and_limit():
    line = _line("- a panel that draws a legend")
    named = set(re.search(r"\(([^)]*)\)", line).group(1).replace(" ", "").split(","))
    reading = {
        p.name.removesuffix("Panel.tsx").lower()
        for p in PANELS.glob("*Panel.tsx")
        if "legendLayoutOf" in p.read_text()
    }
    # the panel files are named BarChartPanel, PieChartPanel, XYChartPanel ...: the kind names are the same words in lower case
    assert {"barchart", "piechart", "histogram", "trend", "xychart", "candlestick", "timeseries"} == reading
    assert named == reading
    assert "width (" in line and "limit (" in line


def test_the_largest_number_of_auto_grid_columns_is_the_servers_and_the_screens():
    server = int(re.search(r"MaxAutoColumns\s*=\s*(\d+)", (SERVER / "model.go").read_text()).group(1))
    screen = int(re.search(r"maxColumns \?\? AUTO_DEFAULT_COLUMNS\) \|\| AUTO_DEFAULT_COLUMNS, 1\), (\d+)\)", (DASH / "structure.ts").read_text()).group(1))
    assert server == screen == 12
    assert f"maxColumns 1-{server}" in dashboard_builder.LAYOUT_KEYS


def test_the_matchers_it_teaches_are_the_ones_whose_value_it_gives():
    line = _line("- timeseries, one series")
    for kind in ("byName", "byRegexp", "byRefId"):
        assert kind in line
    for kind in ("byNames", "byType", "byValue"):
        assert kind not in dashboard_builder.DRAW_KEYS  # the screens read another shape of value than a model guesses


def test_the_threshold_colours_it_names_are_the_servers_theme_tokens():
    server = (SERVER / "validate.go").read_text()
    tokens = set(re.findall(r'"([a-z]+(?:-[a-z0-9]+)?)": true', re.search(r"var ColorTokens = map\[string\]bool\{(.*?)\n\}", server, re.S).group(1)))
    line = _line("- thresholds")
    for token in ("state-ok", "state-warn", "state-crit", "state-info", "neutral", "series-1"):
        assert token in tokens and token in line, token
    assert "series-10" in tokens and "series-1 to series-10" in line


def test_the_link_forms_it_names_are_the_ones_the_screens_draw():
    cases = json.loads((FIXTURES / "dashboard_link_cases.json").read_text())
    for case in cases:
        assert dashboard_builder.link_ok(case["url"]) is case["ok"], case["url"]
    line = _line("- links")
    assert "/dashboards/<" in line and "/explore?" in line and "any other path is not drawn as a link" in line
    for link in [*(_doc()["spec"].get("links") or []), *[l for p in _doc()["spec"]["panels"].values() for l in (p.get("fieldDefaults") or {}).get("links", [])]]:
        if link.get("type") == "dashboards":
            assert link["tags"] and "url" not in link
            continue
        assert dashboard_builder.link_ok(link["url"]), link["url"]
    assert dashboard_builder.link_problems(_doc()) == []


def test_a_new_dashboard_with_a_link_the_screens_drop_gets_a_problem_for_each_such_link():
    doc = _doc()
    doc["spec"]["links"].append({"title": "Pods", "url": "/pods?namespace=shop"})
    doc["spec"]["panels"]["requests"]["fieldDefaults"]["links"][0]["url"] = "/dashboards"
    doc["spec"]["panels"]["pods"]["overrides"][0]["set"]["links"] = [{"title": "x", "url": "example.com"}, {"title": "tag", "type": "dashboards", "tags": ["a"]}]
    found = dashboard_builder.link_problems(doc)
    assert [p["path"] for p in found] == [
        "spec.links[3].url", "spec.panels.requests.fieldDefaults.links[0].url", "spec.panels.pods.overrides[0].set.links[0].url"]
    assert all(p["message"] == dashboard_builder.LINK_PROBLEM for p in found)


def test_the_annotation_query_conditions_are_the_screens():
    source = (DASH / "annotations.ts").read_text()
    assert "QUERY_CHARS = 500" in source and "QUERIES_MAX = 3" in source
    line = _line("- annotations")
    assert "no $variables" in line and "500 characters" in line


def test_the_chat_gets_the_prompt_part_with_the_builder_and_the_victorialogs_swap_still_applies():
    swapped = dashboard_builder.note_for(FULL, "victorialogs")
    assert dashboard_builder.DRAW_KEYS in swapped and dashboard_builder.LAYOUT_KEYS in swapped
    assert "LogsQL" in swapped


def test_the_prompt_part_stays_small():
    # one prompt line per kind of key, not a manual
    assert len(dashboard_builder.DRAW_KEYS) < 3600
    assert len(dashboard_builder.LAYOUT_KEYS) < 2800
