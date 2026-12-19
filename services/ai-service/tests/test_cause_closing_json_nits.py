"""ai.causeClosingJson: a reference at the end of an answer is no JSON array, a js or jsonc fence is the closing object's fence, and the
note for a missing value does not say "object" for an array. Names here are written for this test."""
from app.services.ai import cause_closing_json as cj


def test_an_answer_that_ends_with_a_reference_is_missing_its_json():
    assert cj.state("It is the config, see [1]")[0] == "missing" and cj.state("x\n[12]")[0] == "missing"
    assert cj.state("see [1, 2]")[0] == "missing" and cj.state("x\n[1.5, 2]")[0] == "missing"
    assert cj.state('x\n["a"]')[0] == "ok" and cj.state('x\n[{"a": 1}, 2]')[0] == "ok" and cj.state("x\n[]")[0] == "ok"


def test_a_js_or_jsonc_fence_goes_with_the_closing_object():
    for tag in ("js", "jsonc", "javascript", "JSON"):
        text = f'answer\n\n```{tag}\n{{"a": 1}}\n```'
        assert text[cj.closing_start(text):].startswith("```" + tag)


def test_the_note_for_a_missing_value_names_the_json_the_question_asks_for_not_an_object():
    note = cj.line("missing")
    assert "that one JSON object" not in note and "the JSON the question asks for" in note and "ending with that JSON" in note
