"""ai.causeClosingJson: the question that asks for an answer in JSON (Korean or English, an array too) is told from one that only names JSON. Names here are written for this test."""
import pytest

from app.services.ai import cause_closing_json as cj
from tests.test_cause_aifix9 import BROKEN, a_turn

ASKS = [
    "원인을 JSON으로 답해줘",
    "JSON 형식으로 알려줘",
    "답 끝에 JSON 객체를 붙여줘",
    "결과를 JSON으로 출력해줘",
    "JSON 형태로 정리해주세요",
    "JSON 배열로 반환해줘",
    "payments 파드가 왜 재시작해? JSON으로 알려줘",
    "왜 로그에 JSON 파싱 오류가 나? 답은 JSON 형식으로 줘",
    "Why does it restart? Answer in JSON.",
    "Respond with JSON only",
    "Please return a JSON object with the cause",
    "Output the result as JSON",
    "End your answer with a JSON array of pods",
    "Why is app-1 failing, and give me the cause as JSON",
    "Format the answer as JSON",
    "Reply in JSON format",
    "Why does it restart? End with a JSON object.",
]
NOT_ASKS = [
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
    "왜 JSON 직렬화에서 죽어?",
    "Is the JSON schema validation failing in the webhook?",
    "JSON 형식 오류가 나는 이유가 뭐야?",
    "not JSON please, why does it restart?",
    "왜 앱이 재시작해?",
]


@pytest.mark.parametrize("question", ASKS)
def test_a_request_for_an_answer_in_json_is_one(question):
    assert cj.asked(question)


@pytest.mark.parametrize("question", NOT_ASKS)
def test_a_question_that_only_mentions_json_is_not_a_request_for_one(question):
    assert not cj.asked(question)


def test_an_answer_that_ends_with_an_array_that_parses_is_ok_and_one_that_does_not_is_missing():
    assert cj.state('x\n[{"pod": "a"}, {"pod": "b"}]') == ("ok", "")
    assert cj.state('x\n```json\n["a", "b"]\n```')[0] == "ok"
    assert cj.state("x [CrashLoopBackOff]")[0] == "missing"
    assert cj.state('x\n["a" "b"]')[0] == "missing"
    assert cj.state(BROKEN)[0] == "broken"


def test_a_question_that_is_about_json_gets_no_note_for_the_answer_that_has_none(monkeypatch):
    turn = a_turn(monkeypatch, ask="Why does the api log invalid JSON errors?", AI_CAUSE_CLOSING_JSON="true")
    assert turn.json_asked is False and turn.note_before_answer(steps_left=9, draft="It restarts.") is None


def test_the_start_of_the_closing_object_takes_its_fence_with_it():
    text = 'answer\n\n```json\n{"a": 1}\n```'
    assert text[cj.closing_start(text):].startswith("```json") and cj.closing_start("no object") == -1
    assert cj.closing_start('answer\n{"a": 1}') == len("answer\n")
