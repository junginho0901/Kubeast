"""ai.causeClosingJson: 30 sentences the rule was fixed against (15 requests for an answer in JSON, 15 questions that only mention it,
Korean and English half each). It missed 4 of the 15 requests before that fix: they show the fix holds and say nothing about
sentences it has not seen. Names here are written for this test."""
import pytest

from app.services.ai import cause_closing_json as cj

SENTENCES = [
    (True, 'checkout 파드가 OOMKilled 되는 원인을 분석하고 결과를 JSON으로 정리해 줘'),
    (True, 'ingress-nginx 5xx가 늘었어. 원인이랑 근거를 JSON 형식으로 알려 줘'),
    (True, '왜 order-worker가 계속 CrashLoopBackOff야? 답변은 JSON 한 개로만 줘'),
    (True, 'node-3 디스크 압박 원인 조사. 출력은 JSON으로 부탁드립니다'),
    (True, '배포 후 지연이 늘었는데 원인 가설을 JSON 배열로 반환해 주세요'),
    (True, '결제 서비스 장애 원인을 찾아서 마지막에 JSON 객체를 붙여 주세요'),
    (True, '응답 형식: JSON 으로 해주세요. 왜 etcd가 느려졌어?'),
    (True, 'redis 연결이 끊기는 이유를 JSON으로 답해 주세요'),
    (True, 'Why did the billing pods get evicted last night? Respond with a JSON object containing cause and evidence.'),
    (True, 'Find the root cause of the 502s on the gateway and return the result as JSON.'),
    (True, 'Investigate the failing cronjob. Please answer in JSON only.'),
    (True, 'What is restarting the search-indexer pods? Output your findings as a JSON array.'),
    (True, 'Diagnose high memory on the cache nodes, and end your answer with a JSON object listing the suspects.'),
    (True, 'Output format: JSON. Why is the ingress returning 504s?'),
    (True, 'I need the cause of the node NotReady events in JSON.'),
    (False, 'payments-api가 JSON 파싱에서 계속 죽는데 원인이 뭐야?'),
    (False, '스키마 검증에 실패하는 JSON 페이로드가 어디서 오는지 알려줘'),
    (False, '로그가 JSON 형식으로 찍히도록 바꾼 뒤 알람이 안 와. 왜 그래?'),
    (False, '상품 목록을 JSON으로 내려주는 API 응답이 느려졌어. 원인 알려줘'),
    (False, '알림 규칙에서 JSON 메트릭 라벨이 사라진 것 같아. 어느 파드 문제야?'),
    (False, 'kafka consumer가 JSON 역직렬화 예외를 던지는 이유를 설명해 줘'),
    (False, 'JSON으로 내보낸 감사 로그가 s3에 안 올라와. 어디가 막혔어?'),
    (False, 'Why does the gateway return 502 when the upstream sends a JSON body larger than 1MB?'),
    (False, "Which deployment started logging in JSON after yesterday's rollout and flooded Loki?"),
    (False, 'The exporter emits JSON metrics but Prometheus shows nothing. Where is it stuck?'),
    (False, 'Tell me what changed in the JSON config of the ingress before the 504s began.'),
    (False, 'Explain why the admission webhook rejects the JSON patch from our operator.'),
    (False, 'Is the sidecar that rewrites JSON headers the reason requests are slow?'),
    (False, 'Check whether the JSON logging sidecar is eating CPU on node-7.'),
    (False, 'Summarize the incident where the JSON schema registry went down.'),
]


@pytest.mark.parametrize("asks, question", SENTENCES)
def test_a_sentence_is_a_request_for_json_only_when_it_asks_for_the_answer_in_it(asks, question):
    assert cj.asked(question) is asks
