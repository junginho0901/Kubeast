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
    "JSON으로 명확한 원인 알려줘",
    "JSON으로 깔끔한 정리 부탁해",
    "JSON으로 구체적인 원인 알려줘",
    "JSON으로 발생한 장애 알려줘",
    "JSON으로 남은 작업 알려줘",
    "JSON으로 분석한 결과 알려줘",
    "JSON으로 찾은 원인 알려줘",
    "JSON으로 완전한 답 줘",
    "JSON으로 내린 결론 알려줘",
    "JSON으로 발생한 원인 알려줘",
    "JSON으로 확실한 이유 부탁해",
    "JSON으로 찾은 문제 알려줘",
    "Give me the cause of the outage in JSON output",
    "Return the diagnosis for the checkout service in JSON mode",
    "Summarize what happened last night in JSON output",
    "Give me the timeline in JSON output",
    "Show me the 5xx rate in JSON output",
    "Report the findings in JSON mode",
    "Return it in JSON mode",
    "Give me the root cause and the fix with JSON output",
    "Give me the recommendations in JSON output",
    "Show me the memory usage of the worker in JSON mode",
    "Return the error budget in JSON output",
    "Print the latency percentiles for each route in JSON output",
    "Give me the top offender and its cost in JSON mode",
    "Provide the explanation in JSON mode",
    "Show me the logs the app writes and answer in JSON",
    "Show me the errors the gateway returns and give me the cause in JSON",
    "Show me the jobs the scheduler runs and report the failures in JSON",
    "Print the events the worker emits, then summarize the cause in JSON",
    "Show the pods the controller restarts and then answer in JSON",
    "Print how many requests the gateway returns per second as JSON",
    "Give me the number of bytes the service sends per request in JSON",
    "Print the total of requests the gateway serves per minute in JSON",
    "Show me how many errors the gateway returns on each route as JSON",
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
    "JSON으로 전송한 이벤트 목록 보여줘",
    "JSON으로 반환한 오류 응답 알려줘",
    "JSON으로 기록한 감사 로그 알려줘",
    "JSON으로 호출한 API 목록 알려줘",
    "JSON으로 호출한 엔드포인트 알려줘",
    "Return the rows the exporter outputs in JSON",
    "Give me the alerts the monitor sends to the team in JSON",
]


@pytest.mark.parametrize("question", ASKS)
def test_a_noun_before_the_request_or_a_stated_state_before_it_leaves_the_request_one(question):
    assert cj.asked(question) is True


@pytest.mark.parametrize("question", NOT_ASKS)
def test_json_that_describes_a_noun_or_another_subject_is_no_request(question):
    assert cj.asked(question) is False


# an unclear sentence is read as a request (known reading in 0.8.4)
@pytest.mark.parametrize("question", [
    "JSON으로 받은 응답 보여줘",
    "JSON으로 응답한 요청 보여줘",
    "JSON으로 출력한 로그 보여줘",
    "JSON으로 받은 알림 내역 알려줘",
    "JSON으로 생성한 리포트 보여줘",
    "JSON으로 읽은 설정 값 알려줘",
    "JSON으로 송신한 메시지 보여줘",
    "JSON으로 송신한 알림 보여줘",
    "Show failed requests with JSON output",
    "Show failed requests in JSON mode",
    "Print the failed jobs with JSON output",
    "Print the failed deployments with JSON output",
    "Show the producers and consumers with JSON output",
    "Show me the payloads the webhook delivers as JSON",
    "Print the endpoints with JSON payloads",
    "Show the connections with JSON mode on",
    "Show the connections with JSON output on",
    "Show the exporters with JSON output on and the clients with it off",
    "Print the result as JSON output on a single line",
    "Give me the cause in JSON output on one line",
    "Return the diagnosis in JSON mode on a single line",
    "Show me the errors the app prints on startup in JSON",
    "웹훅이 JSON으로 돌려준 값을 보여줘",
    "Give me the services running in JSON mode",
    "Show the logs the service emits at startup in JSON",
    "Give me the warnings the worker prints during retries in JSON",
    "Report the lines the proxy writes on reload as JSON",
    "Send me the events the controller emits on shutdown in JSON",
    "Show the webhooks configured with JSON output",
    "Print the exporters running in JSON mode",
    "Show the clients connected in JSON mode",
    "Print the consumers with JSON output enabled",
    "Show the workers connected in JSON mode",
    "Show the hooks registered in JSON mode",
    "Show me the messages the broker sends on failover in JSON",
    "Give me the records the job emits after each batch in JSON",
    "Show the replies the bot generates for each ticket in JSON",
    "Show the requests the gateway serves over HTTP/2 in JSON",
    "Show me the lines the sidecar prints at boot as JSON",
    "Show me the tasks the scheduler writes at night in JSON",
    "Print the metrics the agent emits every minute in JSON",
    "Show the lines the proxy prints before each restart in JSON",
    "에이전트가 JSON으로 정확한 원인 알려줘",
    "빠짐없이 JSON으로 정리한 목록 보여줘",
    "Give me the restart counts our pods had during the night in JSON",
])
def test_the_shape_of_the_sentence_does_not_tell_what_the_json_goes_with_so_it_is_left_as_a_request(question):
    assert cj.asked(question) is True


@pytest.mark.parametrize("question", [
    "Show me the reason the job writes 3 GB per hour as JSON",
    "Answer with JSON arrays",
    "Show the exporters and return the answer in JSON mode",
    "서버 상태를 JSON으로 정확한 원인 알려줘",
])
def test_a_clause_of_its_own_subject_or_a_form_noun_after_the_json_is_still_a_request(question):
    assert cj.asked(question) is True
