"""ai.causeClosingJson: the question that asks for an answer in JSON (Korean or English, an array too) is told from one that only names JSON. Names here are written for this test."""
import pytest

from app.services.ai import cause_closing_json as cj
from tests.test_cause_aifix9 import BROKEN, a_turn

ASKS = [
    "Your final answer must be a single JSON object.",
    "JSON only.",
    "JSON으로 부탁해",
    "마지막 줄에 JSON 한 줄을 적어 주세요",
    "원인을 JSON으로 답해줘",
    "원인을 JSON 형식으로 알려줘",
    "결과를 JSON 배열로 반환해줘",
    "답 끝에 JSON 객체를 붙여줘",
    "JSON으로 답해 주세요",
    "payments가 왜 재시작해? JSON으로 알려줘",
    "Why does it restart? Answer in JSON.",
    "Respond with JSON only",
    "Please return a JSON object with the cause",
    "Output the result as JSON",
    "End your answer with a JSON array of pods",
    "Give me the cause as JSON",
    "Format the answer as JSON",
    "Reply in JSON format",
    "Why is app-1 failing? End with a JSON object.",
    "Write your answer in valid JSON.",
    "Return JSON with the keys cause and evidence",
    "Output JSON.",
    "JSON 객체 하나로 답해 주세요",
    "출력 형식: JSON",
]
NOT_ASKS = [
    "api가 JSON으로 응답해야 하는데 HTML이 와",
    "로그를 JSON 형식으로 남기는데 왜 수집이 안 돼?",
    "Show me why the JSON parse fails in api",
    "return JSON.parse(body) throws in my handler",
    "nightly-report-json 파드가 왜 죽어?",
    "왜 payments 파드 로그에 JSON 파싱 오류가 계속 나?",
    "Why does the api log invalid JSON errors?",
    "왜 자꾸 재시작해? JSON 말고 표로 알려줘",
    "configmap의 JSON 설정이 왜 깨져?",
    "the JSON in the configmap fails to parse, why?",
    "Why does the service return invalid JSON?",
    "config.json 파일이 왜 안 읽혀?",
    "JSON으로 된 로그가 왜 계속 쌓여?",
    "Do not answer in JSON, use a table",
    "kubectl -o json 결과가 왜 비어 있어?",
    "Is the JSON schema validation failing in the webhook?",
    "not JSON please, why does it restart?",
    "Explain the JSON payload the webhook receives",
    "The deploy writes JSON logs; show me the pods",
    "List the pods that serve JSON traffic",
    "Print the JSON of the pod",
    "Which services emit JSON logs?",
    "JSON 로그를 수집하는 파드를 알려줘",
    "응답이 JSON인지 알려줘",
    "로그를 JSON으로 파싱하는 방법 알려줘",
    "Why is the log JSON only?",
    "`return JSON.parse(x)` 이 줄이 왜 죽어?",
    "왜 앱이 재시작해?",
    "재고를 JSON 형식으로 알려주는 엔드포인트가 느려졌어. 원인이 뭐야?",
    "Report which deployment started to log in JSON yesterday and why",
]


@pytest.mark.parametrize("question", ASKS)
def test_a_request_for_an_answer_in_json_is_one(question):
    assert cj.asked(question)


@pytest.mark.parametrize("question", NOT_ASKS)
def test_a_question_that_only_mentions_json_is_not_a_request_for_one(question):
    assert not cj.asked(question)


def test_the_word_alone_is_what_the_notes_for_a_broken_object_read():
    assert cj.mentions("왜 payments 파드 로그에 JSON 파싱 오류가 계속 나?") and cj.mentions("Why is the log JSON only?")
    assert not cj.mentions("a jsonnet file") and not cj.mentions(None) and not cj.mentions("왜 앱이 재시작해?")


@pytest.mark.parametrize("question", [
    "why json -" + " " * 16000, "\n" * 100000, "a" * 100000, "- " * 50000, "json " * 20000, "json" + "." * 100000,
    "`" * 100000, "json -" + "- " * 30000, "JSON " + "으로 " * 20000, "Answer in " + "a " * 50000 + "JSON", "!" * 100000 + "json",
    "Output " + "JSON " * 20000, "JSON 한 개로" * 5000, "I need " + "a " * 40000 + "in JSON"])
def test_a_long_question_is_read_in_a_bounded_time(question):
    import time

    start = time.perf_counter()
    cj.asked(question)
    assert time.perf_counter() - start < 1.0


def test_a_question_that_only_names_json_gets_no_missing_note_and_a_broken_object_still_gets_one(monkeypatch):
    about = a_turn(monkeypatch, ask="왜 payments 파드 로그에 JSON 파싱 오류가 계속 나?", AI_CAUSE_CLOSING_JSON="true")
    assert about.json_asked and not about.json_strict
    assert about.note_before_answer(steps_left=9, draft="It restarts.") is None and about.json_notes == 0
    note = about.note_before_answer(steps_left=9, draft=BROKEN)
    assert note and "does not parse" in note and about.json_notes == 1


def test_an_answer_that_ends_with_an_array_that_parses_is_ok_and_one_that_does_not_is_missing():
    assert cj.state('x\n[{"pod": "a"}, {"pod": "b"}]') == ("ok", "")
    assert cj.state('x\n```json\n["a", "b"]\n```')[0] == "ok"
    assert cj.state("x [CrashLoopBackOff]")[0] == "missing"
    assert cj.state('x\n["a" "b"]')[0] == "missing"
    assert cj.state(BROKEN)[0] == "broken"


def test_the_start_of_the_closing_object_takes_its_fence_with_it():
    text = 'answer\n\n```json\n{"a": 1}\n```'
    assert text[cj.closing_start(text):].startswith("```json") and cj.closing_start("no object") == -1
    assert cj.closing_start('answer\n{"a": 1}') == len("answer\n")
