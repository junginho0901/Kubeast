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
    "JSON으로 간단한 요약 알려줘",
    "JSON으로 자세한 원인 알려줘",
    "JSON으로 상세한 진단 부탁해",
    "JSON으로 정확한 결과 보여줘",
    "Give me the root cause with JSON output",
    "Return the diagnosis in JSON mode",
    "Print the summary as JSON output",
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
    "JSON으로 받은 응답 보여줘",
    "JSON으로 응답한 요청 보여줘",
    "JSON으로 출력한 로그 보여줘",
    "Show failed requests with JSON output",
    "Show failed requests in JSON mode",
    "Show me the errors the app prints on startup in JSON",
    "JSON으로 받은 알림 내역 알려줘",
    "JSON으로 전송한 이벤트 목록 보여줘",
    "JSON으로 반환한 오류 응답 알려줘",
    "JSON으로 기록한 감사 로그 알려줘",
    "JSON으로 생성한 리포트 보여줘",
    "JSON으로 읽은 설정 값 알려줘",
    "Print the failed jobs with JSON output",
    "Give me the services running in JSON mode",
    "Show the logs the service emits at startup in JSON",
    "Give me the warnings the worker prints during retries in JSON",
    "Report the lines the proxy writes on reload as JSON",
    "Send me the events the controller emits on shutdown in JSON",
]


@pytest.mark.parametrize("question", ASKS)
def test_a_noun_before_the_request_or_a_stated_state_before_it_leaves_the_request_one(question):
    assert cj.asked(question) is True


@pytest.mark.parametrize("question", NOT_ASKS)
def test_json_that_describes_a_noun_or_another_subject_is_no_request(question):
    assert cj.asked(question) is False
