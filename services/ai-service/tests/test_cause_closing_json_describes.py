"""ai.causeClosingJson: asked() on a noun before the request in Korean, on a clause that states its subject's state and then asks, and on JSON that is
the body or the output of another thing. Sentences are written for this test."""
import pytest

from app.services.ai import cause_closing_json as cj

ASKS = [
    "JSON으로 원인 알려줘",
    "JSON으로 답변 부탁해요",
    "JSON으로 진단 결과 알려줘",
    "JSON으로 한번 알려줘",
    "JSON으로 확인 결과 보여줘",
    "The checkout is slow, find the cause and answer in JSON",
    "Our cart API is slow, give me the cause in JSON",
    "My checkout is slow: respond in JSON",
    "The database is slow, return the diagnosis in JSON format",
    "Show me the 5xx rate in JSON",
    "Why is the mailer stuck? Respond with a JSON body",
    "Find out why the queue grows and print it as JSON output",
    "Why do the uploads fail? Answer in JSON mode",
    "Print why the gateway returns 502 as JSON",
    "메일 발송이 왜 멈췄는지 JSON으로 정확한 이유 알려줘",
    "업로드가 왜 느린지 JSON으로 짧은 요약 부탁해",
]

NOT_ASKS = [
    "JSON으로 쓴 설정 파일을 알려줘",
    "JSON으로 저장한 설정이 어디 있어?",
    "JSON으로 보낸 요청이 왜 실패해?",
    "JSON으로 만든 보고서를 열어줘",
    "The pods restart and respond with JSON",
    "Show failed requests with a JSON body",
    "Give me the errors the app writes in JSON",
    "Show the logs the app writes in JSON",
    "Why does the response use JSON output mode?",
]


@pytest.mark.parametrize("question", ASKS)
def test_a_noun_before_the_request_or_a_stated_state_before_it_leaves_the_request_one(question):
    assert cj.asked(question) is True


@pytest.mark.parametrize("question", NOT_ASKS)
def test_json_that_describes_a_noun_or_another_subject_is_no_request(question):
    assert cj.asked(question) is False
