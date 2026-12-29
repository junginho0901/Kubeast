"""store_words.py answers as tool-server's eitherNumber and valuesSaid do (tool-server store_words_test.go)."""
import json
from pathlib import Path

from app.services.ai import store_words

CASES = json.loads((Path(__file__).parent / "fixtures" / "store_words_cases.json").read_text(encoding="utf-8"))


def test_the_same_answers_as_the_tool_server():
    assert [store_words.either_number(w) for w in CASES["either_number"]] == CASES["answers"]["either_number"]
    assert [store_words.values_said(*c) for c in CASES["values_said"]] == CASES["answers"]["values_said"]


def test_the_label_a_written_name_means():
    tables = json.loads((Path(__file__).parent / "fixtures" / "store_words_cases.json").read_text())["closest_label"]
    for table in tables:
        said = [[written, store_words.closest_label(written, table["names"]) or ""] for written, _ in table["cases"]]
        assert said == table["cases"]
