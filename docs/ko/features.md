[English](../features.md) | **한국어**

# 기능 한눈에


## 🤖 AI 어시스턴트

- **다중 LLM 지원** — OpenAI · Anthropic · Gemini · Ollama 등 (OpenAI 호환 어댑터로 통합, Anthropic은 Messages API)
- **스트리밍 채팅** — SSE 기반 실시간 응답, 세션/히스토리 보존.
  모델에는 최근 user/assistant 메시지 `ai.chat.historyMessages`(기본 10)개가 그대로 가고, 그보다 앞의 대화는 **요약 하나**로 접혀 세션 컨텍스트에 남습니다.
  요약은 같은 모델이 밀려난 턴마다 메모를 덧붙여 만들고(`ai.chat.summary.enabled`, 기본 켬), 마스킹을 거치며 `maxChars`를 넘으면 오래된 메모끼리 합칩니다.
  그래서 대화가 길어도 앞부분의 사실을 잃지 않고 프롬프트도 커지지 않습니다.
  - 요약은 새 메시지가 창 밖으로 밀려날 때만 덧붙여 갱신하고, 그때마다 `ai.chat.summarize`로 감사 로그에 남깁니다.
  - 답마다 아래에 그 턴의 토큰("입력 · 출력 · 캐시 %")이 보이고, 툴팁에는 모델 호출 수와 모델이 나옵니다.
    이 값은 메시지에 저장되므로(`messages.usage`, 그 턴의 `ai.chat.complete`와 같은 값) 새로고침한 뒤에도 남습니다.
  - 그 줄(토큰·Copy)은 답이 나오는 동안 닫혀 있다가, 답이 끝나거나 멈추면 열리면서 서서히 나타납니다. 운영체제에서 움직임 줄이기를 켜 두었다면 바로 나타납니다.
  - 답을 멈추면 그때까지의 글이 "멈춤 · 사용량을 표시할 수 없음" 표시와 함께 저장됩니다.
  - 답이 끝나기 전에 연결이 끊겨도 그때까지 온 글이 "오류로 끝남" 표시와 함께 저장됩니다.
  - 둘 다 그 질문이 아직 대화의 마지막 메시지일 때만 저장하므로, 서버가 이미 저장한 답(끝나는 순간 멈추거나 끊긴 답)은 두 번 저장되지 않습니다.
  - session-service는 표식 `{"stopped": true}`와 `{"failed": true}`만 받고 토큰 수는 받지 않습니다.
  - 대화는 맨 아래에 있을 때만 새 글을 따라가고, 위로 스크롤하면 그 자리에 멈추고 "맨 아래로" 버튼이 나타납니다.
  - 답 속의 표에는 가로·세로 선이 있고, 답 옆에는 Kubeast 아이콘이 붙습니다.
- **다중 라운드 Tool Calling** — AI가 허용 목록에 든 툴로 K8s를 조회하고 변경합니다(답 하나에 모델 호출 `ai.chat.maxSteps`번까지, 기본 20, 1~100).
  읽기/쓰기/관리 툴은 **사용자 권한(JWT)에 따라 허용됩니다**.
  없는 이름, 없는 종류, 없는 기능(metrics-server 등)은 kubectl 오류 대신 **`not_found`(비슷한 이름 목록 포함)·`unknown_kind`·`unavailable` 결과**로 돌아옵니다.
  그래서 AI는 네임스페이스를 바꿔 가며 되묻지 않고, 한 번 찾아본 뒤 어디를 봤는지 말하고 질문합니다. 비슷한 이름은 그 사람의 네임스페이스 범위 안에서만 찾습니다.
  Service 점검(`k8s_check_service_connectivity`)은 클러스터에 없는 Service만 `NotFound`라고 답합니다. 그 사람이 읽을 수 없는 것은 `Forbidden`, 읽지 못한 것은 `Unknown`이고 까닭을 함께 적으며, 읽지 못한 엔드포인트는 0과 `NotReady`가 아니라 null과 까닭(`endpoints_error`)으로 답합니다.
  - 답 하나의 마지막 모델 호출은 도구를 부를 수 없습니다. 읽은 것으로 답하고, 읽지 못한 것은 못 읽었다고 말하고, 질문의 언어로 쓰라는 지시를 받습니다. 그래도 글이 없으면 답에 그 까닭이 나옵니다. 호출을 모두 썼다는 말(올릴 설정의 이름과 함께), 답 최대 길이에 닿았다는 말, 공급자의 콘텐츠 필터가 막았다는 말 가운데 하나입니다. 길이에서 끊긴 답은 도구를 부르지 못하는 호출 3번까지 이어 쓰며, 이 호출은 여기서 세지 않습니다.
  - Claude 구독에서는 Claude Code가 `ai.providers.claudeCode.maxTurns`(기본 10)에서 멈추고, 도구 없는 호출 하나가 도구들이 돌려준 것으로 답합니다.
  - `ai.askOnceMore`(기본 꺼짐)를 켜면 API 키로 도는 AI Chat이 도구를 하나도 부르지 않고 무엇을 읽겠다고만 한 답(마지막 문장이 확인하겠다·찾아보겠다고 하는 짧은 한 문단, 답만 보고 정함)에 한 번 더 묻습니다. 아직 아무것도 읽지 않았다고 한 번 알리고, 같은 모델 호출 수 안에서 도구 반복을 이어 갑니다. `ai.causeNaming`도 켜면 이렇게 한 번 더 물은 답은 `rca` 블록으로 다시 묻지 않습니다. 답 하나에 다시 묻기는 한 번까지입니다. 플로팅 채팅·알림 조사·MCP 서버·Claude 구독은 전과 같습니다.
  - `ai.refuseRepeatedReads`(기본 꺼짐)를 켜면 한 답 안에서 같은 도구·같은 인자의 읽기를 앞 호출이 답한 지 60초 안에 또 할 때 실행하지 않고, 그 결과가 몇 번째 걸음에 있는지와 새로 읽으려면 인자를 바꾸라고 모델에 알려 줍니다. 그 호출의 `ai.tool.call` 행에는 `status: repeated`와 `repeat_of`(그 걸음)가 남습니다. 실패했거나 거부된 호출은 다시 할 수 있습니다. 60초가 지나면 여느 호출처럼 지나가며, 채팅이 읽기마다 5분 동안 갖고 있는 답으로 답할 수 있습니다. 그 답에서 쓰기가 실행된 뒤(`ai.writeApproval` 끔)나 답이 나오는 동안 승인 카드로 쓴 뒤에는 둘 다 걸리지 않아, 같은 읽기를 다시 하면 클러스터를 새로 읽습니다. 승인한 쓰기 뒤에 시작한 답도 클러스터를 새로 읽습니다([ai-service 파드가 여럿일 때](high-availability.md#2대-이상이면-달라지는-것)).
  - `ai.causeQuestions`(기본 꺼짐)를 켜면 왜 고장 났는지 묻는 질문에 맨 처음 그럴듯한 근거에서 답하지 않게 합니다. 채팅 지시가 먼저 확인할 것(증상이 실제로 있었나, 바뀐 것은 후보일 뿐, 부르는 쪽과 불리는 쪽의 로그, 크래시한 파드의 설정, 서로 관계없는 워크로드가 같이 느려지고 어느 것도 CPU 제한에 걸리지 않았을 때의 노드와 다른 네임스페이스, 못 읽은 것과 정상은 다름)을 정하고, 답은 원인 확인(증상을 보여 준 호출과 함께)·이상 없음(확인한 것과 함께)·알 수 없음(없는 것과 함께) 중 하나입니다. 이름을 못 찾으면 그 이름 찾기만 끝나고 읽기는 이어집니다. `ai.toolResultDetails`와 함께 켜기를 권합니다. 그것이 꺼져 있으면 `k8s_find_resource`가 못 찾은 이름에 돌려주는 글은 여전히 검색을 멈추고 물으라고 합니다. 그만큼 더 읽습니다. AI Chat에만 적용되고, 플로팅 채팅·알림 조사·MCP 서버는 전과 같습니다.
  - `ai.faultOnset`(기본 꺼짐)을 켜면 채팅은 찾은 고장마다 시작한 때를 말하고, 먼저 보인 고장을 물은 고장으로 여기지 않습니다. 질문이 말한 때(없으면 호출로 본 증상이 시작된 때) 가까이에서 시작된 것을 먼저 보고, 질문이 무엇이 안 되는지 말하지 않았으면 요청을 받는 워크로드(Ready인 것도)의 최근 로그에서 증상부터 찾습니다. 그보다 뚜렷이 먼저 시작됐거나 앞 구간에도 같았던 고장은 "전부터 있던 것"으로 따로 적습니다. 그것을 원인으로 대는 것은 질문이 그것을 물었을 때, 증상이 그것에서 온다는 호출이 있을 때, 그 무렵 더 나빠졌을 때(나빠진 때가 시작한 때)뿐입니다. 파드가 뜬 뒤 1분 안에 난 연결 거부·readiness 실패가 그 뒤 다시 나지 않았으면 기동 중에 지나간 잡음으로 보고 원인에서 뺍니다. 질문이 그때를 묻거나 지금도 이어지면 원인입니다. 그만큼 더 읽습니다.
    - `issues`와 `anomaly_rank`는 그때 `since`를 답합니다. 기록에 그 객체가 끊김 없이 고장 나 있는 것으로 나오는 시각이고, 이미 읽는 목록에서만 구합니다. Pending 파드는 만들어진 때, Failed 파드는 마지막 컨테이너가 끝난 때, Ready가 아닌 파드는 Ready 조건의 시각, 계속 재시작하는 파드는 back-off 이벤트가 이어진 처음, 워크로드는 그 파드 가운데 마지막이 내려간 때, 계속 오는 이벤트는 그 처음입니다. 실제로는 더 먼저 시작됐을 수 있고, `since`가 없으면 모르는 것이지 새것이 아닙니다. 한동안 멀쩡하다가 다시 난 고장은 이벤트에 그 틈이 보이면 없고, 노드 조건, CronJob, HPA, PVC에도 없습니다.
    - `anomaly_rank`는 그 앞 구간 내내, 그리고 기간이 시작될 때 이미 1시간 넘게 그랬던 상태(알림 규칙은 기다렸다가 울리고, 흔한 규칙은 최대 1시간을 기다립니다)에 `already_there`를 달고 나머지 뒤에 둡니다. 다른 검사가 그 파드에서 새로 나타나거나 늘어난 것을 찾았으면(`worse`, 재시작·메모리·스로틀은 Prometheus가 있어야 합니다) 자리를 지킵니다. 플로팅 채팅과 MCP 서버도 이 결과를 받고, 알림 조사에는 따로 규칙이 있습니다([AI 알림](ai-alerts.md)).
    - 두 도구는 찾은 것마다 처음 본 때도 말합니다(`first_seen`: 기록이 보여 주는 가장 이른 때 — 이슈의 `since` 또는 가장 새 Warning 이벤트의 처음 시각, 종료 까닭의 기간 안 가장 이른 종료, 오류 모양의 첫 표본, 실패 비율이 5 %를 넘은 첫 걸음, 느린 서비스가 찾은 수준에 이른 첫 걸음). 나머지 뒤에 두는 것에는 `background`를 답니다. `stopped`는 기록상 더는 실패하지 않는 것(한 번 재시작하고 도는 파드, 또는 목록에서 실패로 보이지 않은 파드·워크로드·노드·PVC에 대한 Warning 이벤트로, 한 번만 왔거나 15분 동안 오지 않았거나 readiness·startup 프로브의 것), `before_symptom`은 도구에 준 `symptom_start`(질문이 말한 때, 또는 결과로 본 첫 오류)보다 5분 넘게 먼저부터 끊김 없이 실패한 것, `symptom_start`가 없으면 `before_window`(`issues`: 이벤트 시간창보다 앞서, 그리고 1시간 더 먼저부터 · `anomaly_rank`: `already_there`이고 `worse`가 아닌 것)입니다. 이런 것도 질문이 그것을 물었거나 증상이 그것에서 온다는 결과가 있으면 원인입니다. `timeline`은 롤아웃마다, 변경 보기에서는 변경마다 같은 답의 행으로 `symptom_after`를 붙입니다. 그 뒤에 되풀이해 실패하기 시작한 것 — 이벤트 보기에서는 두 번 넘게 온 Warning 이벤트, 변경 보기에서는 재시작한 컨테이너와 나빠진 노드 조건 — 으로, 롤아웃이면 그 워크로드와 그 파드의 것, 다른 변경이면 그 네임스페이스의 것입니다. `[]`는 그 행에 없다는 뜻이고, 행이 변경 앞에서 잘렸거나 한 종류·한 객체·Normal 이벤트로 좁혀졌으면 붙이지 않습니다. 로그·트레이스·지표는 거기서 비교하지 않습니다. 어느 것도 더 읽지 않습니다.
  - `ai.causeNaming`(기본 꺼짐)을 켜면 채팅 지시가 답에서 원인을 적는 법을 정합니다(글로 답할 때도, 질문이 표나 JSON을 달라고 할 때도). 증상이 보이는 객체가 아니라 잘못된 것을 가진 객체(설정을 읽어 오는 ConfigMap이나 Secret, 이미지·명령·env·limits가 자기 것이면 그 워크로드, NetworkPolicy, 노드를 다 쓰는 워크로드)를 적고, 종류는 증상의 모양이 아니라 그 객체의 무엇이 잘못됐는지를 고르며, 증상의 서로 다른 원인은 가장 큰 것부터 모두 적습니다(전부터 고장 나 있던 것은 증상이 그것에서 온다는 결과가 있을 때만 원인). 도구 결과가 잘못됐다고 보여 준 것만 원인입니다. 느리거나 끊긴 호출에서 어느 쪽 탓인지 결과로 못 가르는 양 끝은 후보이고, 다른 원인이 없으면 알 수 없다고 답합니다. 종류는 조사의 `rca` 묶음과 같고(`crash` · `oom` · `image` · `config_change` · `rollout` · `network_policy` · `dns` · `resource_limit` · `quota` · `node` · `dependency_down` · `dependency_slow` · `storage` · `none`) 하나마다 뜻을 한 줄 붙입니다. 채팅에는 자기 묶음이 없어서, 그런 양식을 달라고 하지 않으면 전처럼 글로 답합니다. `ai.causeQuestions`와 함께 켜도 되고 따로 켜도 됩니다. 켜면 `k8s_get_resource_yaml`이 `ai.yamlSpecFirst`를 켰을 때처럼 답해서(spec 먼저, 마지막 줄에 마지막으로 적용한 값과 다른 칸) 바뀐 칸이 모델이 읽는 범위에 들어옵니다. 답이 `rca` 묶음으로 끝나고(질문이 그것을 달라고 한 경우) 그 가장 큰 원인이 워크로드나 파드인데, 그 답의 호출 결과가 그 워크로드가 읽는 ConfigMap · Secret · PersistentVolumeClaim · Service가 증상 시작 무렵 바뀐 것(그때 만들어지거나 써짐, 마지막으로 적용한 값과 다른 칸, 워크로드가 다른 것 대신 가리키게 됨)을, 파드라면 그 워크로드 템플릿의 이미지가 바뀐 것을 보여 주면, 서버가 도구 없이 모델에 한 번 더 물어 그 객체를 원인으로 적거나 아닌 까닭을 말하게 하고, 그 답을 첫 답 아래에 가로줄을 두고 붙입니다. 이 확인은 호출이 이미 돌려준 것만 읽고, 모델 호출을 많아야 하나 더하며, 찾은 것이 없거나 묶음이 이미 그 객체 중 하나를 원인으로 적었으면 더하지 않습니다. 알림 조사는 [AI 알림](ai-alerts.md)을 보세요. 플로팅 채팅과 MCP 서버는 같은 `k8s_get_resource_yaml` 답과 설명을 받고, 나머지는 전과 같습니다.
  - `ai.quietChanges`(기본 꺼짐)와 `ai.timelineChanges`를 켜면, 무엇이 안 되는지 말하지 않은 질문이나 먼저 찾은 고장이 증상보다 뚜렷이 먼저 시작된 질문에서 채팅이 그 고장을 원인으로 대기 전에 증상 무렵의 `timeline` changes 보기를 읽습니다. ConfigMap·Secret을 제자리에서 고치면 롤아웃·새 파드·이벤트가 없어도 그것을 볼륨으로 마운트한 파드는 1~2분 안에 새 내용을 읽기 때문입니다. 그것을 쓰는 워크로드의 로그에서 증상이 그 쓰기 뒤에 시작됐으면 그 변경이 원인이고, 증상보다 늦게 쓰였거나 증상이 있는 워크로드가 쓰지 않으면 원인으로 대지 않습니다. 전부터 있던 고장은 `ai.faultOnset`과 같이, 증상이 그것에서 온다는 호출이 없으면 따로 적습니다.
  - `ai.edgeGap`(기본 꺼짐)을 켜면 느린 호출이 그 시간이 어디에 쓰였는지 말합니다. `include` `calls`를 준 `resource_graph`(`features.callGraph` 필요)에 `edge_gaps`가 붙습니다: 바로 앞 같은 길이 구간보다 시간이 늘어난 호출마다 부른 쪽이 기다린 평균(client 스팬), 불린 쪽이 쓴 평균(server 스팬)과 그 차이를 지금과 앞 구간 둘 다, service graph 히스토그램 둘의 평균에서 읽습니다(읽기마다 Prometheus 쿼리 4개 더). `where`는 늘어난 시간이 두 끝 사이인지 불린 쪽인지, 차이가 늘었으면 `scope`는 두 끝의 다른 호출도 늘었는지(`this_call`, `caller_side`, `callee_side`, `both_sides`, `not_compared`)를 말합니다. `traces_get`에는 이미 읽은 스팬으로 만든 그 trace의 호출이 부른 쪽·불린 쪽별로 `edges`에 붙습니다. 채팅 지시는 요청이 느린데 실패·재시작·바뀐 것이 없을 때, 그리고 증상을 말하지 않은 질문에서 그런 것이 보이지 않을 때 이것들을 읽고, 두 끝 사이에서만 느려진 호출은 그 사이 구간 하나가 원인이며 `<부른 쪽 Kind/namespace/name> -> <불린 쪽 Kind/namespace/name>`, 종류 `dependency_slow`로 적으라고 말합니다(글로 답할 때도, 질문이 준 양식에서도). 이 규칙은 호출의 양 끝을 후보로 두는 `ai.causeNaming`의 규칙보다 앞섭니다. 끄면 쿼리·답·지시가 바뀌지 않습니다.
  - `ai.causeDiscovery`(기본 꺼짐)를 켜면 모델이 읽는 것이 처음 보인 고장이나 가장 시끄러운 고장 너머를 가리킵니다. `issues`와 `anomaly_rank`에 종류 Service의 경고 행이 붙습니다: `MixedBackends`(셀렉터가 두 앱 이상의 파드를 고름. 한 워크로드가 만들었거나, `app.kubernetes.io/name`이나 `app.kubernetes.io/instance`가 같거나, 태그와 상관없이 같은 이미지를 같은 명령으로 돌리면 한 앱이라서 한 앱의 카나리·블루그린은 따로 세지 않고, `app.kubernetes.io/part-of`는 잇지 않음), `TargetPortNotExposed`(고른 파드 일부가 보내는 포트를 선언하지 않음), `SelectorNotAsApplied`(셀렉터가 kubectl이 마지막으로 적용한 것과 다르고 다른 파드를 고름). Services는 사용자로 한 번 나열합니다. 행마다 `timing`이 붙습니다: 몇 번, 처음과 마지막, 파드라면 시작 뒤 몇 초, 지금도 나는지, 그리고 파드 시작 1분 안에 시작해 2분 안에 끝나고 다시 나지 않은 것의 `at_start_only`. 행의 심각도는 그대로이고, 재시작이 계속되는 파드는 지금도 나는 것입니다. 네임스페이스를 준 `issues`는 심각·경고 행마다 `changed_near`를 붙입니다: 그 행이 시작된 무렵 그 객체, 그 파드를 만든 워크로드, 파드가 쓰는 ConfigMap과 Secret, 그 파드를 고르는 Service와 NetworkPolicy의 spec 변경을 많아야 셋, 지난 24시간 changes 보기와 NetworkPolicy 목록 한 번에서 읽습니다. 변경 시각은 그 관리자의 마지막 쓰기이고, 못 읽은 출처는 그렇다고 말합니다. `logsearch`와 `loki_query`는 돌려준 줄을 모양별로(숫자·ID·주소를 가림) 몇 번, 처음과 마지막, 파드, 컨테이너 시작 뒤 몇 초(파드 읽기 한 번), 지금도 나는지와 함께 묶습니다. `k8s_check_service_connectivity`에는 Service의 `path`가 붙습니다: 앱별 파드, 선언되지 않은 포트, 셀렉터에서 엔드포인트까지 홉마다 결과와 처음 끊긴 홉 `broken_at`을 파드에 아무것도 보내지 않고 읽습니다. 채팅 지시는 원인을 묻는 질문에서 호출 몇 번이나 소스 하나에서 읽기를 끝내라는 줄을 빼고(`ai.causeQuestions`와 같은 방식이며, 그것이 켜져 있으면 그쪽 줄이 남음) 원인을 대기 전에 요청이 어디로 가는지, 언제 몇 번 났는지, 그 무렵 무엇이 바뀌었는지를 읽으라고 말합니다. 규칙 카드를 켜면 엉뚱한 파드로 가는 트래픽 카드가 더해지고, crash 카드의 "기동 때 거절하는 의존" 줄은 그것이 다시 나거나 지금도 날 때만 해당합니다. 그만큼 더 읽습니다. 대시보드의 이슈 확인은 전과 같습니다. 끄면 읽기·답·카드·지시가 바뀌지 않습니다.
  - **규칙 카드**(`ai.ruleCards`, `investigations` 기본 켬 · `chat` 기본 꺼짐): `chat`을 켜면 카드가 아는 고장(`OOMKilled`·`ImagePullBackOff` 같은 이유나 알림 이름)을 적은 질문은 그 턴에 카드를 최대 두 장 받습니다. 카드는 그 고장의 원인을 자주 찾아내는 확인 순서와 각 확인에 쓸 도구이며, 그 턴에 주어진 도구만 적힙니다. 기본 카드는 고장 종류마다 한 장이고(`app/services/rule_cards.json`), `cards`로 카드를 더하거나 바꾸고 `remove`로 기본 종류를 뺍니다. `investigations`는 알림 조사에 같은 일을 합니다([AI 알림](ai-alerts.md)). `symptoms`를 켜면(기본 꺼짐) `HighErrorRate` 같은 알림 이름이나 "요청이 느려요" 같은 구절로도 카드를 고릅니다(영어·한국어). 구절은 대상과 상태가 한 문장에 있거나 두 낱말 이상인 것이고, 한 낱말만으로는 고르지 않습니다. `error_rate`·`latency`·`resource_pressure` 카드가 더해집니다. `cards`의 카드에도 `symptoms`를 적을 수 있습니다: `alerts`(이름)와 `phrases`(각각 `subject` 목록과 `state` 목록, 또는 `subject` 목록만, 원하면 `unless` 목록). 카드당 구절 8개, 목록당 80개, 항목 하나에 다섯 낱말까지입니다. `symptoms`만 있는 카드는 끄면 빠집니다.
  - 읽기 도구 53종에는 다음이 들어 있습니다.
    - 이름 조각이나 레이블로 여러 종류와 네임스페이스를 한 번에 찾는 `k8s_find_resource`
    - API 스키마를 묻는 `k8s_explain`
    - 죽은 컨테이너의 직전 로그(`previous`), 기간, 전체 컨테이너, 텍스트 필터를 지원하는 Pod 로그
    - 객체·종류·`type=Warning`으로 좁히는 이벤트
  - 도구 블록 맨 위에는 **🔐 줄이 있어 클러스터가 그 호출을 누구로 봤는지** 보여 줍니다.
    - 사용자와 그룹은 클러스터에 실제로 보낸 impersonation 값이고, 보낸 서비스가 알려 준 그대로입니다(tool-server, 또는 k8s-service의 `X-Kubeast-Access` 헤더).
    - Kubeast 역할, 네임스페이스 범위, 읽기인지 쓰기인지도 함께 보입니다.
    - 같은 값이 그 호출의 감사 행(`after.access`)에 남으므로, 클러스터 감사 로그의 `impersonatedUser`와 맞춰 볼 수 있습니다.
    - impersonation이 꺼져 있으면(`auth.impersonation.enabled=false`) Kubeast 자체 자격 증명으로 실행됐다고 알립니다.
    - 알림 조사 보고서에는 어떤 신원으로 클러스터를 읽었는지 나옵니다.
  - 🔐 줄 아래 **🧾 Cluster requests**에는 그 호출이 보낸 쿠버네티스 요청이 나옵니다. 요청마다 Kubeast가 붙인 `Audit-ID`와 API 서버가 그 값을 돌려줬는지가 있어, 클러스터 감사 로그에서 그 호출을 찾을 수 있습니다([보안·감사](security-audit.md#클러스터-감사-로그에서-ai-도구-호출-찾기)).
    - Kubeast 자체 캐시로 답했으면 그렇게 표시하고, 클러스터에 보낸 요청은 없습니다.
    - kubectl 도구는 tool-server 안의 중계를 거쳐 클러스터에 닿고, 중계가 신원과 `Audit-ID`를 붙입니다. kubectl 자체의 탐색 요청은 목록에 넣지 않습니다.
  - Kubeast 기능을 쓰는 도구는 kubectl이 아니라 k8s-service API를 **그 사람 토큰으로** 부르므로, 권한·감사·마스킹이 화면과 같습니다. 이런 도구는 다음과 같습니다.
    - `issues` — 이슈 점검: 파드·워크로드·노드·PVC·경고 이벤트를 한 번에. 네임스페이스나 심각도로 좁힌 답은 읽지 못한 목록이 있으면 그 이름을 `not_read`에 적습니다. 한정된 권한의 어떤 네임스페이스가 거절한 목록도 그 네임스페이스나 여러 네임스페이스에 대한 답에 적습니다
      - `ai.quietChanges`(기본 꺼짐)를 켜면 selector가 어떤 파드에도, 또는 준비된 파드에 맞지 않는 Service가 이유 `NoReadyEndpoints`의 경고가 됩니다(지워지는 중이 아니고 Ready인 파드가 준비된 엔드포인트 — EndpointSlice 컨트롤러가 세는 대로, 준비 안 된 주소도 내는 Service는 맞는 파드면 다 셈). 0으로 줄인 워크로드는 파드가 없어 파드 이슈도 없고 이것만 남습니다. ExternalName과 selector 없는 Service는 빼고, 파드를 못 읽은 네임스페이스는 판정하지 않습니다. 파드는 점검이 원래 읽는 것이고, Service는 스위치를 켜면 selector를 함께 두는 개요 인포머에서 — 클러스터가 그 사용자에게 Service 목록을 허락할 때 — 읽습니다. 이 점검을 위해 Service 목록을 따로 읽지는 않습니다: 그 공유 캐시가 없으면(그 클러스터에 돌고 있지 않거나 사용자가 그곳 Service를 list할 수 없으면) 점검을 하지 않고 `Collector` 행 `service_endpoints`(이유 `NotChecked`)가 까닭을 말하며, 네임스페이스로 좁힌 답은 `not_read`에 적습니다. 끄면 Service를 묻지 않고 전과 같게 답합니다. 대시보드의 점검은 묻지 않습니다.
    - `anomaly_rank` — 한 네임스페이스(또는 워크로드 하나의 파드)가 기간(기본 최근 1시간)과 그 바로 앞 같은 길이 구간 사이에 무엇이 달라졌는지, 모델이 둘러보기 전에 서버가 순위를 매겨 줍니다. 지금 고장 난 객체, 종료 이유별 컨테이너 종료 수, 클러스터 Prometheus의 재시작·CPU 걸림·메모리 limit 근처, 로그 저장소의 오류 로그 모양(Loki 패턴)과 컨테이너별 오류 줄 수, 트레이스 저장소의 서버 스팬으로 본 서비스별 요청 수·실패 비율·p90, 그 파드들이 도는 노드의 상태(CPU가 얼마나 바쁜지는 안 봄, `node_conditions_not_cpu`)를 봅니다. 발견은 최대 10개(약 3,000자)이고 새로 나타난 것(앞 구간에 자료가 있고 거기엔 없던 것)과 지금 critical인 것이 먼저, 다음이 요약에 "no earlier data"라고 적힌 값(구간 안에 만든 파드, 계속 재시작하거나 앞 종료가 가려진 컨테이너, 그때 자료가 없는 지표·오류 줄·실패 비율. 새것인지 알 수 없음), 그다음이 더 크게 늘어난 것, 맨 끝이 지금 상태의 경고("warning now: …")이며, 아무것도 못 찾은 검사는 정상으로, 못 한 검사(Prometheus·로그·트레이스 저장소나 시리즈 없음, 그 구간에 읽을 것이 없음, 볼 파드나 노드가 없음, 앞 구간에 견줄 것이 없는 요청 수·p90·로그 모양, 네임스페이스로 한정된 권한, `get pods/log` 없음, 로그 저장소 색인이 허용하는 양을 넘는 로그, 시간·조회 한도를 다 씀)는 까닭과 함께 못 함으로 적습니다. 읽을 것의 일부만 읽고 돈 검사(찾은 것 옆에 못 읽은 목록이 있음, 로그·트레이스 저장소 답이 읽는 쪽이 받는 시리즈 100개를 넘음, 또는 p90을 견줄 앞 구간이 없는 서비스)는 못 읽은 것과 함께 `partial`에 적고, 그 발견이나 정상은 읽은 부분에 대한 것입니다. 검사가 견준 값(정상인 것 포함)이 셋 이상이고 그 반 넘게 앞 구간 자료가 없으면(앞 구간보다 새 네임스페이스나 파드, 또는 구간 안에서 파드가 모두 바뀜) 답 맨 앞에 `no_baseline`으로 그렇다고 적고(견준 값의 수, 그 가운데 앞 구간 자료가 없는 수, 첫 발견을 쫓기 전에 그 네임스페이스의 이벤트·최근 바뀐 것·로그를 읽으라는 글), 앞 구간과 견주어 늘어난 값을 앞 구간 자료가 없는 값보다 앞에 둡니다. 이때 앞 구간 자료가 없는 값은 달라진 것이 아니라 지금 있는 것을 보여 줍니다. 도구가 제공되는 설치에서는 채팅 프롬프트도 같은 말을 합니다. 로그·트레이스 검사는 로그 도구와 같은 문을 지나고 같은 감사 행을 남깁니다. `features.callGraph`가 켜져 있고 발견이 워크로드 둘 이상을 가리키면 같은 구간의 호출 관계를 읽어, 자기가 부르는 쪽은 멀쩡한 고장 워크로드를 그것을 부르는 워크로드 앞에 둡니다(`call_order`. `maxQueries`가 12 이상이면 조회 셋을 따로 잡아 두고 나머지는 검사들이 남긴 것에서 쓰며, 한도가 다 쓰였으면 수치 차례를 그대로 두고 까닭을 적습니다). 기본 켬(`features.anomalyRank`)이고, 채팅 시스템 프롬프트와 MCP 도구 목록에는 `features.anomalyRank.enabled`가 켜져 있을 때만 나오고, 꺼져 있으면 이 도구를 부르면 도구가 생기기 전처럼 모르는 함수로, 알림 조사에서는 읽기 전용 목록 밖의 도구로 답합니다. 올릴 때 내장 Read 역할은 시작할 때 `ai.tool.anomaly_rank`를 받고 Write는 `ai.tool.*`를 가집니다. AI 도구를 하나씩 나열한 사용자 정의 역할은 `ai.tool.anomaly_rank`를 더해야 받습니다
    - `node`를 준 `get_node_metrics`(`features.nodeNeighbors`를 켠 경우, 기본 꺼짐) — 노드 하나의 CPU를 기간(기본 최근 30분)에 누가 썼는지를 바로 앞 같은 길이 구간과 견줍니다. 그 노드의 컨테이너를 네임스페이스를 넘어 쓴 코어로 순위를 매기고 늘어난 코어·요청·한도·시작 시각·걸림(스로틀)·CPU를 기다린 시간을 붙이며, 꽉 찬 CPU 하나는 평균에 안 보이므로 노드의 CPU를 하나씩 봅니다. 의심할 컨테이너, 그 피해자로 보이는 컨테이너(노드가 바쁠 때 걸리지 않았는데 느려진 것), 자기 한도에 걸린 컨테이너를 나눠 적습니다 — 의심이지 증명이 아닙니다. 파드 목록을 볼 수 없는 네임스페이스는 수만 세고 이름은 적지 않습니다. Prometheus가 없으면 지금 값만 주고 역할은 없습니다. 채팅은 언제 읽을지 안내를 받고(워크로드 여럿이 같은 때 느려졌고 어느 것도 걸리지 않았을 때), 네임스페이스가 없는 알림의 조사도 받습니다. 네임스페이스가 있는 알림의 조사는 그 네임스페이스로 한정되어 이 도구가 거절됩니다. 지표 저장소와 metrics API 읽기는 최대 6번이고, 읽기가 다 된 답은 같은 사람에게 1분 동안 그대로 줍니다.
      - `features.nodeNeighbors.busiestCPU`도 켜면(기본 꺼짐) `node` 없는 `get_node_metrics`가 노드 사용량 앞에 한 줄 `busiest_cpu`를 더합니다(목록 대신 `{busiest_cpu, nodes}`). 최근 1시간에 클러스터 노드들의 가장 바쁜 CPU(꽉 찬 CPU 하나는 노드의 퍼센트에 안 보이므로 2분 걸음 30개로 읽음), 그 CPU가 90% 이상이던 때와 그때 그 노드 CPU들의 평균, 그만큼 바쁘던 마지막 걸음에 그 노드에서 CPU를 가장 많이 쓴 파드 다섯을 네임스페이스를 넘어 적습니다. 파드 목록을 볼 수 없는 네임스페이스의 파드는 수만 세고 이름은 적지 않습니다. 노드의 파드를 목록으로 못 읽었으면 그 까닭을 적고, 볼 수 있는지 물어보지 않은 네임스페이스도 수만 셉니다. Prometheus에 다른 서버가 있어도 노드들의 시리즈만 읽습니다. 못 읽은 줄은 까닭을 적습니다(Prometheus 없음, 노드들의 CPU별 시리즈 없음, 노드들의 CPU가 합쳐 2,000개를 넘거나 이름이 질의 하나에 안 들어감). 평균이 높지 않다고 꽉 찬 CPU가 없는 것은 아니기 때문입니다. Prometheus 질의는 최대 4번이고, 읽기가 다 된 줄은 같은 사람에게 1분 동안 그대로 줍니다. 노드 하나(`node`)의 구간도 1/30 이하(2분 이상)의 걸음으로 나눕니다. 꺼져 있으면 1/12입니다. 2시간을 볼 때 6분 동안 꽉 찬 CPU가 보입니다.
    - `prometheus_query` — PromQL 즉시·범위 질의, 절대 시각 범위도 가능합니다.
      `chart=true`·제목·단위를 주면 결과를 **답 아래 그래프**로 그립니다(AI 채팅과 플로팅에 같은 그래프, 시리즈 최대 10개, "크게 보기", 저장된 답에도 보존).
      Prometheus가 NaN·±Inf로 답한 값(0/0, x/0, 요청이 없는 구간의 분위수)은 즉시 결과에서 `null`이고 범위 결과에서는 빠집니다. 다른 값과 시리즈는 그대로입니다. `loki_query` 지표 질의도 그런 점을 뺍니다.
    - `prometheus_metrics`·`prometheus_labels` — 질의 전에 지표 이름·타입·설명, 레이블 이름·값 찾기
    - `prometheus_rules` — 알림·기록 규칙과 지금 울리는 알림. 알림을 조사할 때 먼저 씁니다.
    - `prometheus_targets` — 수집 대상 up/down. 지표가 빌 때 씁니다. 여러 클러스터가 함께 쓰는 저장소이거나 targets API가 없으면 `up` 지표로 판단합니다.
    - `alerts_list` — 알림 저장소에 있는 이 클러스터의 알림(울림·무음·억제 상태)과 그 알림을 덮은 무음. `silences=true`면 Silences 탭의 무음 전체, 지금 걸린 알림이 없는 무음까지
    - `alert_investigate` — Alerts 받은편지함의 알림 하나를 "지금 조사" 버튼처럼 정식 조사로 시작([AI 알림](ai-alerts.md) 참고)
    - `clusters_list` — 그 사람이 볼 수 있는 클러스터와 연결 상태. 클러스터 선택기 목록과 같고 값은 마지막 확인 결과와 그 시각입니다. k8s-service가 기본 60초마다(`multicluster.healthcheckIntervalSec`) 확인하고, Admin → Clusters의 Test도 이 값을 씁니다. `admin.clusters.list`가 있으면 Admin → Clusters 목록도 받습니다. kubeconfig·자격 증명은 나가지 않습니다
    - `alerts_inbox` — Alerts 받은편지함. 알림을 누가 확인했고 누가 맡았고 끝났는지, `alert_id`로 읽으면 메모까지, `with_report`를 주면 Report 버튼이 여는 보고서까지 보여 줍니다(`ai.investigation.view`로 남습니다. 알림 조사에는 `with_report`가 거절됩니다). 읽기만 하며 표시 변경은 화면에서 합니다
    - `pod_rbac` — 파드의 서비스 계정, 그 계정에 걸리는 바인딩, 각 역할이 허용하는 일. 파드 RBAC API와 파드 창 RBAC 탭의 답과 같습니다. 클러스터가 호출자에게 거절한 것은 비우지 않고 이름을 말합니다
    - `logfiles` — 컨테이너 안 로그 파일. 로그 파일 탭처럼 목록을 보거나 읽습니다(고정 `tail`, 마지막 N줄, 따라가기 없음. [컨테이너 안 로그 파일](operations.md#컨테이너-안-로그-파일-log-files) 참고)
    - `storage_summary` — Storage 창의 PVC(사용량 포함)·PV 상태별 개수와 PVC→PV 연결
    - `network_policy_effective` — 파드나 워크로드를 고르는 NetworkPolicy와 방향별 허용 규칙. 드로어의 Network Policies 칸과 같습니다
    - `limit_range_violations` — LimitRange 범위를 벗어난 컨테이너. 그 창의 Violating Pods와 같습니다
    - `logsearch` — 로그 저장소 검색, 사라진 파드 포함
    - `loki_query` — LogQL. 로그 줄, 또는 `count_over_time`·`rate` 같은 메트릭 쿼리로 시간대별 에러 수 시리즈를 받고, 그래프로도 그립니다. `features.logSearch.queryMaxBytes`를 정하면 먼저 로그 저장소 색인에 그 질의가 읽을 양을 묻고, 넘으면 좁히는 법과 함께 거절합니다.
    - `loki_labels` — 로그 레이블 이름·값
    - `loki_patterns` — 로그 패턴, 에러 유형별 줄 수
    - `traces_search`·`traces_get`·`traces_tags`·`traces_metrics`·`traces_compare` — 트레이스 저장소에 TraceQL 질의
      - 느리거나 실패한 요청, 한 트레이스의 스팬, 속성 찾기, 요청 수·오류율·p95 추이 그래프, 빠른·느린 표본
    - `helm_read` — 릴리스 목록·values·manifest·이력·리소스·이미지·리비전·두 리비전 diff, **읽기 전용**. 화면에서 원문을 볼 수 있는 사람도 언제나 가린 본을 읽습니다.
    - `policy_reports` — PolicyReport 요약·결과. 결과는 화면처럼 쪽 단위로 읽고 출처와 정렬을 고를 수 있습니다
    - `cost` — OpenCost 배분. 합계는 답한 행을 더한 값입니다
    - `optimization` — requests 대비 사용량·권고
    - `can_i` — 그 사용자가 할 수 있는지 확인. 종류 전체나 개체 하나를 물을 수 있습니다
    - `network_policy_check` — NetworkPolicy가 연결을 허용하는지와 그렇게 정한 정책·규칙([NetworkPolicy 보기와 연결 확인](#networkpolicy-보기와-연결-확인))
    - `network_flows` — 클러스터의 Hubble Relay가 본 네임스페이스·파드·워크로드의 최근 연결. 연결별로 합치고, 막힌 이유와 판정한 정책을 붙입니다([최근 흐름](#최근-흐름-hubble)).
    - `network_drops` — Hubble 에이전트가 센 네임스페이스·파드·워크로드의 차단 수를 클러스터의 Prometheus에서 사유·상대별로, 최대 1일 전까지([네트워크 차단](#네트워크-차단-hubble-지표)).
    - `network_top_flows` — EKS 클러스터의 Network Flow Monitor에서, 네임스페이스·파드·워크로드가 가장 많이 주고받거나 재전송·재전송 시간 초과가 가장 많은 상대([상위 통신](#상위-통신-network-flow-monitor)).
    - `resource_graph` — 네임스페이스 객체와 그 연결. 파드가 10개 넘는 소유자의 정상 파드는 화면처럼 개수를 단 노드 하나로 — `features.callGraph`를 켜면(기본 꺼짐) `include: ["calls"]`가 지금부터 거꾸로 `since`, 또는 고정 구간 `since_time`–`until_time`(`anomaly_rank`와 같은 읽기) 동안 트레이스 서비스 그래프 지표와 Hubble 지표로 누가 누구를 부르는지, 부르는 쪽이 멀쩡한 고장 워크로드부터 놓은 목록, 그 사이 원인 → … → 증상 경로를 더하고, 알림 조사는 여러 워크로드가 같이 고장 나면 이것을 읽음. `features.callGraph.clientLatency`도 켜면(기본 꺼짐) 호출마다 부른 쪽이 잰 p90을 받은 쪽 p90 옆에 붙이고, 받은 쪽이 일한 것보다 부른 쪽이 훨씬 오래 기다린 호출을 따로 적어 느린 호출의 시간이 어느 쪽에서 쓰였는지 보임. MCP 도구 목록에는 `features.callGraph.enabled`가 켜져 있을 때만 그 인자가 나오고, 꺼져 있으면 그 인자를 넣은 호출도 인자 없이 감([클러스터 요구사항 §20](cluster-requirements.md#20-호출-관계-ai-resource_graph의-include-calls))
    - `timeline` — Timeline 화면의 변경 이력. 네임스페이스·객체 하나·전체 네임스페이스의 이벤트와 롤아웃 리비전을 기간·이벤트 종류로 읽습니다. 숫자는 화면과 같고, 목록이 잘리면 "N개 중 최신 M개", 롤아웃을 못 읽으면 그 까닭을 함께 답하고, 한정된 권한의 일부 네임스페이스가 거절한 것은 `summary.not_read_in`에 적습니다. `view: "changes"`면 기간(주지 않으면 지금 전 4시간) 동안 바뀐 것을 최신부터 최대 50개, 이벤트가 사라진 뒤에도 객체에 남는 것으로 답합니다: 롤아웃마다 앞 리비전과 비교한 것(이미지, 파드 템플릿의 다른 필드 이름, 더하고 빼고 바뀐 env·label·annotation 키), ConfigMap·Secret마다 마지막으로 쓴 시각과 쓴 field manager(메타데이터만 읽음), Helm 릴리스 리비전, HPA 크기 조정, 노드 생성과 상태 변화, Argo CD 동기화, 컨테이너 재시작과 그 이유. `ai.timelineChangesMore`를 켜지 않으면 새 리비전 없이 바뀐 레플리카 수(`kubectl scale` · 스케일 버튼), 지운 객체, 다른 종류(Service · NetworkPolicy 등)의 변경은 이 보기에 나오지 않으므로, 목록이 비었다고 바뀐 것이 없는 것은 아닙니다. 그런 스케일은 이벤트가 남아 있는 동안 이벤트 보기에 나옵니다(Deployment면 `ScalingReplicaSet`). `ai.timelineChangesMore`(기본 꺼짐)를 켜면 지정한 네임스페이스에서 기간 동안 만들어진 Job과 그것을 만든 CronJob·다른 컨트롤러·field manager(최신 15개, CronJob 하나에 최대 4개, 세는 것은 전부), NetworkPolicy 쓰기, selector나 port를 정하는 manager의 Service 쓰기, Deployment의 레플리카 수 변경(스케일은 API 서버가 시각을 남기지 않아 ReplicaSet의 수가 정해진 시각)과 StatefulSet의 레플리카 수 쓰기도 답합니다. 종류마다 목록 하나를 메타데이터만 더 읽고(Job, NetworkPolicy, Service, Deployment, 있을 수 있으면 StatefulSet), 시계보다 앞선 시각은 빼며, 목록을 못 읽는 종류는 읽지 못했다고 이름을 말합니다. 네임스페이스를 주지 않으면 이것들은 읽지 않습니다. 값은 읽지 않고, 사용자가 목록을 못 읽는 출처는 까닭과 함께 이름을 말하고 세지 않으며, 한정된 권한에서 일부 네임스페이스만 거절한 출처는 나머지를 세고 그 네임스페이스를 `summary.not_read_in`에 적습니다. 출처는 하나씩 차례로 읽고, 같은 순간 같은 질문은 한 번만 읽습니다. 네임스페이스를 주지 않으면 전체 네임스페이스의 재시작은 클러스터 전체 파드를 목록할 수 있는 사용자에게만 읽고, 아니면 건너뛴 것으로 이름을 말합니다. 모델에 이 보기를 주고 "왜 깨졌나"에 먼저 보라고 채팅에 지시하는 것은 `ai.timelineChanges`를 켰을 때뿐입니다(기본 꺼짐).
      - `ai.timelineChangesMore`에서 안 나옴: 롤아웃 뒤, 옛 ReplicaSet의 수가 정해지고 나서 옛 파드의 종료 유예(`terminationGracePeriodSeconds`) + 1분 안에 한 Deployment 스케일(`kubectl scale`, HPA의 마지막 스케일은 HPA 줄로 나옴). 그 롤아웃의 끝과 구별되지 않기 때문입니다.
      - `ai.timelineChangesMore`에서 안 나옴: 옛 ReplicaSet을 하나도 남기지 않고(`revisionHistoryLimit: 0`) 가장 새 ReplicaSet이 기간 안에 만들어진 Deployment의 스케일. 그 롤아웃이 언제 끝났는지 알 수 없기 때문입니다. 두 경우 모두 이벤트(`view` 없이)에는 남아 있는 동안 `ScalingReplicaSet`으로 나옵니다.
      - `ai.quietChanges`(기본 꺼짐)를 켜면 changes 보기가 목록 앞에 `config_in_use`도 답합니다. 기간 안의 ConfigMap·Secret 쓰기를, 실행 중 파드가 쓰는 것 먼저, 그다음 `near_time`(증상이 시작된 때, 주지 않으면 기간 끝)에 가까운 순으로 최대 6개입니다. 쓰기마다 언제, 어느 필드 매니저가, 그 매니저가 정하는 data 키(managedFields에서 이름만, Secret도 이름만, 값은 없음), 앞서 쓴 매니저, 그 객체를 쓰는 실행 중 파드의 워크로드(볼륨·`subPath`·env)와, 새 내용을 읽는 파드 수(볼륨, 또는 쓰기 뒤에 시작된 컨테이너)와 컨테이너가 다시 시작될 때까지 앞 내용을 쓰는 파드 수를 답합니다. 보기가 원래 읽는 ConfigMap·Secret·파드 목록에서 만들어 클러스터에 요청을 더 보내지 않습니다. 리더 선출 잠금, Helm 릴리스, 모든 파드의 서비스 어카운트 토큰 볼륨에 든 CA 묶음은 빼고, API로 객체를 읽는 파드는 쓰는 파드로 세지 않으며, 파드를 못 읽었으면 `used_by`가 null이고 `config_users_not_read`가 까닭을 말합니다. 기간에서 가장 새 쓰기 50개까지, 쓰기마다 키 10개 · 워크로드 5개까지 남기고 나머지는 셉니다.
      - `ai.quietChanges`를 켜면 지정한 네임스페이스에서 changes 보기가 Deployment·StatefulSet마다 기간 동안 바뀐 레플리카 수도 답합니다(`what: replicas`, `by: kube-state-metrics`). 클러스터 Prometheus의 `kube_deployment_spec_replicas`·`kube_statefulset_replicas`를 사용자로 구간 조회 한 번에 읽고, 걸음마다 가장 낮은 수(기간을 약 120걸음으로, 30초 이상)를 봅니다. 그래서 객체에는 마지막 수만 남고 이벤트는 한 시간쯤 사는 0으로 줄였다 되돌리기도, 수마다 처음 읽힌 때와 함께 나옵니다. 워크로드마다 변화 6개까지 남기고 모두 `by_source.replica_history`에 셉니다. Prometheus가 없거나 네임스페이스를 주지 않으면 `summary`가 그렇게 말하고 수는 null입니다.
    - `gpu` — GPU 화면들의 숫자. 회사별·노드별 GPU 수와 사용·남은 수, 파드별 요청, device plugin, DeviceClass, ResourceClaimTemplate, DCGM 사용률(dcgm-exporter 4.9.0 전 지표 이름과 4.9.0 이름 둘 다)을 읽습니다. 읽지 못한 곳은 이름을 대고 그 숫자는 0이 아니라 null입니다.
    - `hygiene` — 위생 보고, 그 클러스터의 Admin 부여
  - 다음 경우에는 그 도구가 도구 목록에서 빠집니다(`/api/v1/features`, 1분 캐시).
    - 그 클러스터에 기능이 없을 때: Prometheus 미설정, 로그·트레이스·알림 저장소 없음, 네트워크 흐름 꺼짐, 비용·정책 보고 꺼짐
    - 설치에서 껐을 때: `features.anomalyRank.enabled`가 꺼진 `anomaly_rank`(`features.nodeNeighbors.enabled`가 꺼지면 `get_node_metrics`는 `node` 없이 남습니다)
    - 그 사람에게 k8s-service가 확인하는 권한(`resource.hygiene.scan` 또는 `admin.hygiene.read`·`resource.helm.read`·`resource.policyreport.read`·`resource.cost.read`·`resource.networkflow.read`)이 없을 때
  - 결과가 길면 시리즈 100개, 점 120개, 로그 200줄, 행 200개, 그래프 노드 200개/엣지 400개, 텍스트 64 KB에서 자릅니다.
  - `ai.toolResultDetails`(기본 꺼짐)를 켜면 결과에 이미 가진 것만으로(`k8s_find_resource` 말고는 더 읽지 않음) 다음을 붙입니다.
    - 지표·로그·트레이스·타임라인 도구: `cut`은 잘린 결과에서 보인 양("시리즈 340개 중 100개", 저장소가 한도에서 멈추고 남은 수를 알려 주지 않으면 "200줄, 전체 수는 모름"), `default_window`는 호출이 시간 범위를 정하지 않았을 때 읽은 범위(1시간, 타임라인은 24시간), `empty_reason`은 빈 결과가 까닭을 말하지 않던 곳의 까닭(순간 `prometheus_query`는 마지막 5분의 샘플만 읽음, 수집 대상 없음)입니다.
    - kubectl 읽기 도구: 아무것도 없는 읽기에 `empty_reason`(표와 로그는 그 뒤 한 줄)을 붙입니다. 이벤트(`k8s_get_events` · 이벤트 목록 · describe의 `Events: <none>`. 기본 약 1시간만 남으므로 그 전은 로그와 지표), 한 종류의 목록(없는 네임스페이스도 같은 답이고, 네임스페이스를 정하지 않으면 기본 네임스페이스만 읽음), Pod 로그와 맞는 줄이 없는 `grep`(재시작 전 로그, 다른 컨테이너), Pod 지표, 엔드포인트가 없는 Service입니다. 빈 `k8s_get_events`는 `[]` 대신 `{events, empty_reason}`, 빈 Pod 지표도 `[]` 대신 `{pods, empty_reason}`입니다.
    - `k8s_find_resource`: 네임스페이스 이름도 같은 한도 안에서 찾습니다. 기본 종류 뒤에 찾고, `kinds`를 정한 호출은 맞는 것이 없을 때만 찾습니다. 목록을 하나 더 읽습니다(네임스페이스로 한정된 권한은 그 네임스페이스만 이름으로). 네임스페이스 하나를 정했거나 레이블로 찾을 때는 보지 않습니다. 아무것도 없으면 검색을 멈추라는 대신, 같은 검색을 되풀이하지 말고 아는 것으로 계속하라고 답합니다.
    - 채팅과 알림 조사의 모든 읽기 도구: 결과 앞에 `console_links` — 호출과 결과가 가리키는 오브젝트의 콘솔 경로(그 종류 목록 화면에서 연 드로어 `?detail=<Kind>/<namespace>/<name>`, Pod 드로어에는 로그와 지표가 있음 · Alerts의 알림 · 네임스페이스의 Resource Graph)로, 모델이 답에 링크로 붙일 수 있습니다. 상대 경로이고 콘솔 자신의 화면과 Kubernetes 이름 규칙을 따르는 이름으로만 만들므로, 링크는 읽은 그 콘솔을 엽니다. 트레이스 화면은 없어 트레이스에는 링크가 없습니다.
  - `ai.findNamespaces`(기본 꺼짐)는 그 네임스페이스 이름 찾기만 켭니다. 네임스페이스 하나를 정하지도, 레이블로 찾지도 않은 `k8s_find_resource` 검색이 아무것도 못 찾으면 네임스페이스 이름도 찾고(목록 하나 더, 한도와 권한 규칙은 같음), 그 낱말을 가진 네임스페이스가 있으면 그 안을 나열하라고 답합니다. 답의 나머지는 바뀌지 않고, 어디에서도 못 찾은 검색은 여전히 검색을 멈추라고 답합니다. 기본 종류를 찾을 때마다 이름도 찾는 `ai.toolResultDetails`와 함께면 더하는 것이 없습니다.
  - `ai.pastHints`(기본 꺼짐, 혼자 또는 `ai.toolResultDetails`와 함께)는 이미 끝난 일을 묻는 질문을 위한 것입니다.
    - 이벤트가 하나도 없는 답(`k8s_get_events` · 이벤트 목록 · describe의 `Events: <none>`)이 이벤트(기본 약 1시간만 남음)보다 앞을 읽을 것을 알려 줍니다: 로그 저장소의 그 네임스페이스 오류 줄(`loki_query`), 더 긴 구간의 `kube_deployment_spec_replicas`·`kube_statefulset_replicas`·`kube_pod_container_status_restarts_total`(`prometheus_query`). 이벤트가 모두 어드미션 정책의 `PolicyViolation`인 `k8s_get_events`도 이벤트 앞의 `past_hint`에 같은 것을 적습니다. 이 이벤트는 객체가 그대로인 동안 되풀이해서 쓰입니다.
    - 줄이 하나도 없는 `k8s_get_pod_logs`는 그 로그의 줄이 언제부터 언제까지인지, 맞는 줄이 없는 `grep`은 찾아본 줄이 언제부터 언제까지인지와 로그가 어디까지 거슬러 가는지 말합니다. 로그의 첫 줄과 마지막 줄(과 찾아본 첫 줄) 앞의 시각을 그 사람 권한으로 컨테이너마다 36바이트씩 읽고, 로그의 줄은 답에 들어가지 않습니다. 시각을 못 읽으면 아무 말도 붙이지 않습니다.
    - `issues`는 이유가 `PolicyViolation`인 것을 다른 것 뒤에 두고 몇 개인지 `listed_last`에 적습니다. 그것뿐이면(모든 목록을 읽었고 심각도를 좁히지 않았을 때) 지금 다른 고장은 없다고 적습니다.
  - `ai.traceSpanTable`(기본 꺼짐)을 켜면 `traces_get`이 스팬과 속성 대신 표를 답합니다. 스팬마다 한 줄이고 호출 순서이며, 한 단계 내려갈 때마다 `·` 하나입니다.
    - 칸은 첫 스팬 뒤로 지난 시작 시각, 걸린 시간, 자기 시간(자식 스팬이 덮지 않는 시간), 서버 밖 시간, 서비스, 종류, 이름(실패한 스팬은 상태 코드와 메시지도)입니다. 서버 밖 시간은 클라이언트 스팬의 시간에서 그것이 부른 서버 스팬의 시간을 뺀 것으로, `서비스 → 서버의 서비스`로 두 끝을 함께 적습니다. 네트워크·프록시·연결·대기열에서 쓴 시간이고 서버가 일한 시간이 아닙니다. 클라이언트가 기다리기를 그만둔 뒤 서버가 계속했으면 음수이고, 읽을 수 있는 것 안에 서버 스팬이 없으면 `none`(그때는 `서비스 → 부른 주소`)입니다.
    - 줄은 트레이스가 무엇이든 답의 나머지와 함께 6,000자 안입니다. 스팬 24개짜리는 전부 나오고, 더 긴 트레이스는 실패한 스팬, 그다음 자기 시간이나 서버 밖 시간이 긴 스팬을, 자리가 되면 부른 스팬들과 함께 남깁니다. 몇 개를 뺐고 그중 가장 긴 시간이 얼마인지 적습니다. `ai.redaction.pii`를 켰으면 개인정보가 든 이름이나 메시지는 240자까지 자르지 않으므로 값이 통째로 가려지고, 더 길면 길이만 적습니다(`(5078 characters, personal data)`).
    - 다른 속성은 빠집니다. `traces_search`의 `select(…)`로 읽습니다.
  - `ai.yamlSpecFirst`(기본 꺼짐)를 켜면 `k8s_get_resource_yaml`이 그 오브젝트의 내용(`spec`, ConfigMap의 `data`, Role의 `rules` …)을 먼저, 그다음 `managedFields`와 kubectl apply의 `last-applied-configuration` 주석을 뺀 `metadata`, 그다음 `status`를 줍니다.
    - 그 주석이 있는 오브젝트의 마지막 줄은 `# differs from last-applied:`입니다. `kubectl apply`가 마지막으로 정한 필드 중 지금 값이 다르거나 없어진 것과, 그 뒤 거기에 더해진 항목(환경 변수, ConfigMap 키, 재시작 주석)을 `경로: 전 → 지금`으로 적습니다. API 서버가 채운 기본값처럼 apply가 정하지 않은 필드는 비교하지 않습니다. 다른 것이 없으면 `nothing`이라고 적습니다. 자격 증명은 `(changed, value masked)`이고, `ai.redaction.pii`를 켜면 개인정보가 든 값은 보여 주지 않습니다.
    - YAML이 모델이 읽는 길이보다 길면 그 줄 위에서 자릅니다.
    - 나머지 줄은 모두 kubectl이 찍은 줄입니다. Secret이 나오는 것, 목록, tool-server가 자른 답, 256 KiB가 넘는 오브젝트는 kubectl이 찍은 그대로입니다.
  - 둘 다 채팅·알림 조사·MCP 서버에 똑같이 적용되고, 더 읽는 것은 없으며, 꺼져 있으면 모든 답이 전과 같습니다.
  - 범위 질의 결과(`prometheus_query`·`loki_query` 지표 질의)가 모델이 한 번에 읽는 길이(모델의 도구 결과 최대 길이, 정하지 않으면 6,000자)를 넘으면, 자르는 대신 값이 큰 시리즈 10개의 최저·최고·평균·마지막 값과 12점 개요로 줄여서 줍니다.
    그래프로 그린 결과도 같은 요약을 씁니다.
  - `gitops_status`는 Argo CD Application CR을 그 사람 권한으로 읽어 sync, health, 마지막 operation, 오류 조건, OutOfSync 리소스를 앱별로 정리합니다.
    Argo CD가 없는 클러스터에서는 unavailable을 돌려주고, 중앙 Argo CD를 쓴다면 관리 클러스터에서 물어야 합니다.
  - Admin 전용 도구는 다음과 같습니다.
    - `audit_search` — auth-service의 감사 로그 API를 읽습니다(`admin.audit.read`, 읽기 자체도 감사 대상).
    - 다른 Admin 전용 읽기 도구는 Admin 화면이 보여 주는 것을 같은 API에서 쪽 단위로 답하고, 호출은 다른 도구처럼 감사에 남습니다(`ai.tool.call`, `ai.mcp.call`).
      - `access_review` — Access review처럼 누가 어떤 권한을 가졌는지 답합니다(`admin.review.read`): 카드, 계정, 클러스터별 역할, API 키, 임시 권한, 역할, 지난 서명과 그때 저장한 보고서. 전역 역할에 `*`가 있는 계정은 클러스터별 역할에 행이 없어도 모든 클러스터에 닿습니다.
      - `ai_usage` — AI Usage처럼 기간별로 사용자·모델·클러스터별 AI 사용량을 답합니다(`admin.audit.read`).
      - `access_requests` — Access requests처럼 대기 중인 요청과 처리된 요청을 답합니다(`admin.users.update`). 승인과 거절은 화면에서만 합니다.
      - `audit_integrity` — 감사 로그 체인이 어디까지 봉인됐는지와 마지막 앵커를 답합니다(`admin.audit.read`). 체인을 검사하지는 않습니다. 검사는 Audit Logs의 Verify 버튼이 합니다.
      - `hygiene_history` — 클러스터의 위생 점검 서명 이력, 서명 주기(`interval_days`), 서명 때 저장한 보고서를 답합니다(`resource.hygiene.scan` 또는 `admin.hygiene.read`).
      - `investigations` — Investigations처럼 모든 클러스터 또는 한 클러스터의 알림 조사 보고서를 답합니다(`admin.investigations.read`). `investigation_id`를 주면 보고서 본문, 도구 호출, 라벨, 주석까지 열며 `ai.investigation.view`로 남습니다.
      - `ai_models` — AI Models가 읽는 값에서 모델마다 이름, 제공자, 지금 쓰이는 곳(`used_for`), 한도, 이 설치에서 쓸 수 없는 제공자를 답합니다(`admin.ai_models.*`). `enabled_only`는 켜진 모델만 답합니다. `key_env_set`은 키 변수가 `api_key_env`나 옛 칸 `api_key_secret_key`에 정해져 있는지만 말합니다. 모델은 둘 다 똑같이 읽습니다. false는 카드의 "키 환경변수 없음" 경고이고, null은 키를 묻지 않는 제공자입니다. API 키, 키를 담은 변수 이름, 헤더, 인증서, 주소는 답하지 않습니다.
      - `session_recordings` — Session recordings처럼 터미널 세션이 녹화됐다는 사실과 그 정보를 답합니다(`admin.sessions.read`): 누가, 종류, 클러스터, 대상, 시각, 크기(`kept_bytes`, Size 칸), 상태. 터미널에 나온 내용은 읽지 않습니다. 내용은 그 화면에서만 열리고 `admin.session.read`로 남습니다.
      - `audit_search`와 Kubeast 자체 기록을 읽는 이 도구들은(클러스터를 읽는 `hygiene_history`와 `nodes_*` 도구는 빼고) 화면처럼 모든 클러스터 권한을 가진 사람에게 어느 클러스터에서든 답합니다. 그 사람의 부여가 네임스페이스로 한정된 클러스터에서도 그렇습니다. 그 밖의 사람은 거기서 거절됩니다.
      - 이 답은 주는 칸을 하나하나 정해 둡니다. API 키 값과 비밀번호 해시는 들어 있지 않고, `key_prefix`는 목록에 보이는 키 앞부분입니다. 메일 주소는 `ai.redaction.pii`를 따릅니다.
    - `nodes_stats_summary`·`nodes_log` — kubelet의 stats summary와 로그 질의를 API 서버 프록시로 읽습니다(`admin.nodes.read` + 클러스터 RBAC `nodes/proxy`).
      로그 질의는 kubelet의 `enableSystemLogQuery`가 켜져 있어야 하며, 꺼져 있으면 unavailable로 답합니다.
  - 큰 목록은 다음 도구로 줄여 받습니다.
    - `k8s_jq_query` — `kubectl get -o json`을 jq로 걸러 필요한 필드만, 환경·파일 접근 없음, 5초 상한. 프로그램은 메모리 상한이 있는 자식 프로세스에서 한 번에 하나씩 돕니다(1 MiB 목록이면 약 40 MiB, 리눅스에서는 커널도 그 상한을 겁니다). 긴 range나 반복한 문자열처럼 그보다 많이 만드는 프로그램은 그 이유로 거절하고 tool-server는 그대로 돕니다. 차례를 기다리다 호출 시간이 다 되면 tool-server가 바쁘니 다시 물으라고 답합니다.
    - `k8s_tabular_query` — 고른 열만 표로
    - `k8s_count` — 개수, 그룹별 개수
    - **Secret 값은 이 길로 나가지 않습니다.** `k8s_jq_query`·`k8s_count`는 값을 뺀 목록을 읽습니다. 키 이름은 남고 값은 `<REDACTED:secret>`입니다. kubectl이 직접 계산하는 출력은 먼저 지울 수 없으므로, Secret의 표와 `jsonpath`·`go-template`·`custom-columns` 출력, `.data`로 묶은 개수는 다른 길을 안내하며 거절합니다. 여러 종류를 함께 읽으면 다른 종류의 값은 그대로입니다. 실패한 도구의 글도 답과 똑같이 가립니다.
    - **다른 자격 증명은 키와 모양으로 찾습니다.** `key: value` 줄, 그리고 줄의 낱말 사이에 있는 `key=value`와 `=`·`:` 뒤의 따옴표 값입니다(로그 줄의 `password=…`, URL 쿼리의 토큰). 키의 끝 낱말이 자격 증명일 때만 값으로 봅니다. 앞 낱말과 떨어져 있든 붙어 있든 같습니다(`DB_PASSWORD`, `PGPASSWORD`, `APIKEY`). 복수형(`api_keys`, `passwords`, 목록이면 항목마다)과 다른 낱말 뒤의 비밀번호 줄임말(`DB_PASS`, `PGPASS`. `pass` 혼자, `first_pass`, `bypass`는 아닙니다)도 같습니다. `tokens`와 `secrets`는 세지 않습니다. 모델이 쓴 양과 리소스 종류를 뜻하기 때문입니다. 그래서 `password_policy=strict`·`token_count=5`는 그대로이고, 개수(`token=5`)·상태(`token=expired`)·참조(`password=$DB_PASSWORD`)·Secret 이름(`secret=kube-system/my-tls`, 차트가 이름에 쓰는 키의 `existingSecret: my-tls`·`tlsSecret: my-tls`)·짧은 이름 아래 작은 숫자(`foo_pass: 3`)·kubectl에 준 파일(`--from-file=token=./token.txt`)·셸의 작업 폴더(`PWD=/app`, `OLDPWD=/root`, `PWD=/home/me/My Docs`. `DB_PWD=/x`는 비밀번호로 보고, 소문자 `pwd` 아래 인코딩한 글처럼 읽히는 값도 그렇습니다)도 그대로입니다. 문장도 같은 꼴이므로(`invalid password: too short`) 줄 가운데서 `:` 뒤의 따옴표 없는 값도 그대로입니다. `DB_PASSWORD=x` 뒤의 나머지는 명령으로 읽히면(`psql -h db`, `HOME=/root`, `./run.sh`) 남기고, 공백 있는 값과 구분할 수 없으면 가립니다. Secret은 YAML 흐름 꼴이나 로그 줄 안의 이스케이프된 JSON으로 적혀 있어도 알아봅니다.
  - 파드는 kubectl이 아니라 k8s-service가 Pods 목록용으로 들고 있는 줄(`/pods/page`)에서 읽어, 큰 클러스터도 전부 봅니다.
    - 이름 없는 `k8s_get_resources`가 파드 25개를 넘으면 전체에 대한 개수(phase·상태·카드 색·네임스페이스·노드별)와, 오류·경고부터 손볼 순서로 파드 25개를 답하고 `next_offset`으로 이어 읽습니다. 25개 이하는 지금처럼 kubectl로 답합니다.
    - `k8s_find_resource`는 파드 전부를 찾습니다. `키=값`은 레이블 셀렉터로, 그 밖에는 단어가 모두 이름이나 레이블 하나에 있는 파드를 찾습니다. 네임스페이스 없이 이름만 받은 로그 도구도 같은 규칙으로 파드를 찾습니다. 네임스페이스로 한정된 권한에서 클러스터가 어떤 종류를 거절한 네임스페이스는 `notes`에 이름과 까닭을 적고, 그 종류를 나머지 네임스페이스에서 마저 찾습니다. 파드는 그렇지 않아, 그런 네임스페이스를 말없이 빼고 찾습니다.
    - `k8s_count`는 파드를 줄에서 셉니다(묶지 않거나 네임스페이스·노드·phase로, 레이블 셀렉터 있어도 됨). 필드 셀렉터나 다른 필드는 kubectl로 셉니다.
  - 질의 도구는 API 서버가 받는 필드 셀렉터를 모두 받습니다(`status.phase!=Running`·`spec.nodeName=node-1`). `k8s_get_events`는 이벤트 필드만 받습니다.
    - 없는 파드 이름의 비슷한 이름은 파드 전부를 받지 않고, 그 이름의 단어를 가진 파드에서 찾습니다.
    - `k8s_jq_query`·`k8s_tabular_query`는 지금도 kubectl로 파드를 받는데, kubectl은 받은 파드를 전부 메모리에 듭니다. 그래서 네임스페이스·레이블 셀렉터 범위의 파드가 5,000개를 넘으면 개수와 크기 상관없이 답하는 도구를 알려 주며 `too_large`로 답합니다.
  - 다른 종류는 kubectl로 목록을 받기 전에 크기를 먼저 묻습니다. kubectl은 출력 방식과 상관없이 목록 전체를 들고 있기 때문입니다(이벤트 11만 개에 1~1.8GB). API 서버가 객체 없이 개수를 답합니다(`limit=1`과 남은 수, 셀렉터가 있으면 500개씩 5,001개까지 셈). 한 쪽이 도구 출력보다 길면 바이트로는 개수를 알 수 없으므로 객체 수를 반으로 줄여 다시 묻고, 객체 하나가 그보다 긴 목록은 개수 없이 `too_large`로 답합니다. 5,000개를 넘으면 `k8s_get_resources`·`k8s_jq_query`·`k8s_tabular_query`·필드로 묶은 `k8s_count`는 목록을 받지 않고 개수와 함께 `too_large`로 답하고, 묶지 않은 `k8s_count`는 크기와 상관없이 그 개수로 답합니다.
  - `k8s_get_events`는 최신 이벤트를 최신 순으로 답합니다(기본 200, 최대 1,000). k8s-service가 쪽 단위로 읽으며, 더 많으면 전체 수를 함께 말합니다.
  - kubectl 목록이 도구 출력 상한(`TOOL_OUTPUT_MAX_BYTES`, 1 MiB)보다 길면 잘렸다고 답합니다. `k8s_jq_query`·`k8s_count`는 `too_large`, `k8s_tabular_query`는 "전체 수는 모름"으로 답하며, 읽기 오류나 틀린 개수를 내지 않습니다.
  - 쓰기 전에는 `k8s_diff`로 바뀔 내용을 먼저 보여 줍니다. AI가 값 대신 읽은 글자가 든 manifest는 `placeholders`로 알려 줍니다. diff는 그 글자를 비교한 것이고 쓰기는 거절되기 때문입니다. 서버 dry-run 결과를 라이브 객체와 비교한 diff이며 **실제로 적용하지 않고**, 쓰기 권한이 있는 사용자에게만 보입니다. Secret이면 값 없이 바뀌는 키 이름만 보여 줍니다. `resource.secret.reveal`이 없으면 화면과 같이 값을 비교하지 않습니다. 매니페스트에 적은 키 가운데 Secret에 이미 있는 키는 값이 달라졌든 아니든 바뀜으로 보이고, `values_not_compared`가 그 까닭을 말합니다. 맞는 값을 적어도 틀린 값과 똑같이 보입니다. 새로 생기는 키와 빠지는 키는 그대로 알려 줍니다.
  - AI가 값 대신 읽은 글자(이름에 무엇이 들었든 `<REDACTED:…>`, `k8s_diff`의 `<REDACTED:secret:new value>`, `REDACTION_PII`의 `<EMAIL_n>`과 `REDACTION_NUMBERED`일 때의 `<PHONE_n>`·`<RRN_n>`·`<CARD_n>`, `SecretList` 안의 것까지 Secret의 `***`, 인코딩한 꼴 포함)를 담은 쓰기는 그 글자가 저장되므로 누구든 거절합니다. 승인 카드 전에 걸리고 tool-server에서 한 번 더 걸립니다. 거절 글이 대신 할 일을 말합니다: 다른 칸만 패치하고, 새 값은 사용자에게 받습니다.
  - `ai.redaction.pii`와 `ai.redaction.numbered`를 켜면(numbered는 기본 끔 — 끄면 나머지 종류는 `<REDACTED:phone>`·`<REDACTED:rrn>`·`<REDACTED:card>`, 주소는 한 글 안에서 `<EMAIL_n>`) 플로팅 채팅이 보내는 화면과 답 하나의 도구 결과는 그 답 동안만 메모리에 두는 표 하나로 개인 값에 번호를 붙입니다. 같은 메일 주소는 어느 결과에서나 같은 번호라 모델이 주소를 읽지 않고도 두 줄이 같은 사람임을 이을 수 있습니다. 새 답의 번호는 대화에 이미 보이는 가장 큰 번호 다음부터 시작하므로 한 번호가 두 사람을 가리키는 일은 없습니다. 같은 값도 다음 답에서는 새 번호를 받으므로, 잘못 잇는 일 대신 못 잇는 일이 생길 수 있습니다. 답이 끝나면 물은 사람의 화면에는 자리표시자 자리에 값이 보입니다. 도구가 그 사람의 권한으로 읽은 값이기 때문입니다. 결과에 이미 들어 있던 자리표시자(앞서 낸 보고서 등)는 글자 그대로 둡니다. 저장되는 답, Copy, 다음 질문 때 모델에 보내는 대화 기록, 감사 로그에는 자리표시자가 그대로 남고, 값은 그 페이지의 메모리에만 있습니다. 새로고침한 뒤나 멈추거나 끊기거나 오류로 끝난 답에는 자리표시자가 보입니다. 알림 조사 보고서와 MCP 답에는 값이 가지 않습니다.
- **플로팅 AI 위젯(AI Chat)** — 모든 페이지에 떠 있는 위젯이 **현재 화면 컨텍스트**(보고 있는 리소스)를 이해하고 답합니다.
  - 답할 때는 read-only 툴만 씁니다.
  - 첫 글자가 나오기 전에는 대기 점이, 끝난 답 옆에는 작은 복사 아이콘이 보이고 토큰 줄은 없습니다. 넓은 표는 상자 안에서 스크롤되고 머리 줄은 고정됩니다.
  - 위젯은 모달 위에도 떠 있어서 열린 창을 보면서 물을 수 있고, 1348px 이상 화면에서는 오른쪽 상세 드로어가 열리면 드로어 왼쪽으로 비켜납니다.
  - 위젯 안에서 Esc를 누르면 위젯만 닫힙니다.
  - Mac은 ⌘/, Windows·Linux는 Ctrl+/로 어느 화면에서든(입력칸에 쓰는 중에도) 위젯을 열고 닫습니다. 열면 입력칸에 포커스가 가고 닫으면 있던 곳으로 돌아가며, 버튼 툴팁에 키가 나옵니다. 위젯이 열려 있고 포커스가 위젯 밖(드로어·창·화면)에 있으면 이 키는 위젯을 닫지 않고 입력칸으로 포커스를 옮깁니다. 위젯 안에서 다시 누르면 위젯이 닫히고 포커스는 있던 곳으로 돌아갑니다.
  - 첫 질문으로 대화를 만드는 동안에도 입력칸이 포커스를 지킵니다. 화면 읽기 프로그램에는 대화를 만드는 중, 답을 쓰는 중, 답이 끝났음을 알리는 줄이 읽힙니다.
  - 목록 화면은 비어 있어도 "0개"를 넘기고, 불러오는 중에는 넘기지 않습니다.
  - 정보를 보여 주는 창은 그 내용을 넘깁니다.
    - 대시보드 목록·문제·최적화·스토리지
    - Cluster View 파드
    - Helm 리비전·테스트·업그레이드 미리보기
    - 알림 조사 보고서
  - 생성·확인 창은 "무슨 작업 + 대상"만 넘깁니다. 관리자 메뉴(알림 조사는 예외)와 내 계정 화면은 아무것도 넘기지 않습니다.
  - 대화는 브라우저 탭마다 하나이고 새로고침해도 이어집니다. 입력칸 왼쪽의 "+"를 누르면 새 대화가 시작되고 이전 대화는 AI Chat 목록에 남습니다. 로그아웃하면 대화가 비워집니다.
- **리소스 최적화 제안** — 네임스페이스 관측값(requests/limits·사용량) 표 + AI 제안 스트리밍 + 행마다 **재시작 없이 적용**(그 행 워크로드의 API 그룹까지 맞는 파드에, Pod `resize` 하위 리소스, Kubernetes 1.35+, `features.inPlaceResize`).
  Pod 드로어의 컨테이너 카드에서도 값을 직접 넣어 같은 방식으로 조정할 수 있습니다.
- **비용(OpenCost)** — 클러스터 안의 OpenCost를 Prometheus와 같은 방식으로 찾습니다(이름에 `opencost`가 든 9003 Service, API 서버 프록시).
  Namespace별·워크로드별 비용 표(Cost 메뉴)와 최적화 표의 **월 비용·월 절약** 열을 보여 줍니다(`features.cost`).
  권한은 `resource.cost.read`이고, Namespace 범위로 부여받았다면 그 Namespace만 봅니다.
- **정책 보고서(Policy Reports)** — Kyverno·Trivy Operator 등이 쓰는 `wgpolicyk8s.io` PolicyReport/ClusterPolicyReport를 읽어 보여 줍니다(`features.policyReports`).
  - Security → Policy Reports: 정책별·Namespace별 pass/fail/warn/error/skip과 결과 행. Namespace 하나로 좁히면 이 화면과 AI의 `policy_reports`는 그 Namespace 개체에 대해 ClusterPolicyReport가 담은 결과도 드로어처럼 세고, 못 읽었으면 까닭을 말합니다.
  - 보고서가 가리킬 수 있는 개체의 모든 드로어: "Policy violations" 절(클러스터 범위 개체는 ClusterPolicyReport에서, 네임스페이스 개체는 그 네임스페이스의 보고서와 그 개체를 가리키는 ClusterPolicyReport에서, 그것을 못 읽었으면 까닭을 말함, 워크로드는 파드 포함, 워크로드·커스텀 리소스는 Kind·이름이 같은 다른 그룹 개체를 뺌)
  - CRD가 없으면 "설치되어 있지 않습니다"가 나옵니다.
  - 권한은 `resource.policyreport.read`이고, Namespace 범위로 부여받았다면 그 Namespace만 봅니다.
- **AI 에이전트 연결(MCP 서버)** — Claude Code·Cursor가 kubeconfig 대신 API 키로 연결해 같은 읽기 도구를
  **그 사람 권한으로만**, 마스킹·감사를 거쳐 씁니다(기본 꺼짐). 운영자가 켜면(`mcp.writeTools`) 상한이 Write인 키는 쓰기 도구와
  접근 요청 도구도 씁니다. Pod exec와 rollout undo는 아래 Admin 전용 목록처럼 그 권한이 있는 사람만 씁니다. 승인 카드 없이 그 사람 권한(영구·임시)을 그대로 쓰며, Argo CD 가드와 감사는 똑같이 적용됩니다.
- **모델 설정** — `ModelConfig` CRD와 DB로 관리하고, Admin UI에서 추가하고 테스트합니다.
  등급(`tier`, CRD `spec.tier`)이 `economy`인 설정을 켜 두면 채팅 이력 요약과 플로팅 어시스턴트는 보통 더 싼 그 모델을 쓰고, 채팅은 기본 모델을 그대로 씁니다.
  어느 쪽인지는 스트림의 `model_info.tier`로 알 수 있습니다. economy 설정이 없거나 키가 없어 쓸 수 없으면 둘 다 기본 모델을 씁니다.
  - 설정마다 **답 최대 길이**(`max_tokens`, 비우면 채팅 답 4,096 · 알림 조사 한 단계 2,048, 조사의 `evidenceCheck`나 `ledger`를 켜면 4,096)와 **도구 결과 최대 길이**(`tool_result_chars`, 1,000~200,000자, 비우면 6,000)를 편집 창(모든 공급자)이나 `ModelConfig` 리소스의 `spec.maxTokens`·`spec.toolResultChars`로 정할 수 있습니다(리소스의 CA 인증서는 `spec.caCert`). 설정의 옵션에 저장하며, 도구 결과 최대 길이는 공급자에 보내지 않습니다. 더 긴 결과는 그 길이에서 잘려 모델이 앞부분을 읽습니다. `k8s_get_pod_logs`, `logfiles`, `nodes_log`는 최신 줄이 있는 끝부분을 남기고, tool-server의 상한(`TOOL_OUTPUT_MAX_BYTES`)을 넘을 때도 그렇습니다. 구독은 Claude Code가 답 길이를 정합니다.
  - 카드마다 서버가 지금 그 설정으로 돌리는 곳(채팅 · 플로팅 어시스턴트 · 이력 요약 · 알림 조사, 그리고 모델을 골랐을 때는 지금 조사 · Optimization 설명)을 ai-service가 모델을 고르는 규칙 그대로 계산해 보여 줍니다. "활성"은 채팅을 돌리는 설정입니다.
  - **어느 모델이 무엇에 답하는지** — 채팅(활성 모델), 플로팅 어시스턴트와 이력 요약(economy 모델) 말고도, 모델을 관리하는 사람(`admin.ai_models.*`)이 알림 조사 · "지금 조사" · Optimization 화면의 설명에 쓸 모델을 고를 수 있습니다. Admin → AI Models의 "어느 모델이 답하는지"에서 고르거나, `PUT /api/v1/ai/model-configs/uses/{use}`에 `{"config_id": <id>}`를 보냅니다. `{use}`는 `investigation`, `investigate_now`, `optimization` 중 하나이고, `{"config_id": null}`은 고른 것을 없앱니다. `GET /api/v1/ai/model-configs/uses`는 쓰는 곳마다 어느 모델이 왜 답하는지 알려 줍니다.
    - 고르지 않은 곳은 전과 같습니다. 알림 조사는 `features.alertInvestigation.model`, 없으면 활성 모델을 쓰고, "지금 조사"는 알림 조사와 같은 모델을, Optimization 설명은 활성 모델을 씁니다.
    - 차트가 `features.alertInvestigation.model`을 정해 두면 알림 조사는 그 값을 따르고, 알림 조사에 모델을 고르는 요청은 거부됩니다. "지금 조사"는 그때도 따로 고를 수 있습니다. 차트가 모델을 정하기 전에 고른 것은 남아 있다가 차트가 모델을 정하지 않으면 다시 답합니다. 화면은 잠긴 칸 아래에 그것을 알리고(꺼진 모델이면 답하지 않는다고 알림), 고른 것을 없애는 버튼을 보여 줍니다.
    - 고른 모델을 끄거나 지우면 그곳은 전에 쓰던 모델로 돌아갑니다. 켜져 있지만 쓸 수 없는 모델(ai-service에 키가 없거나 허용되지 않은 주소)은 다른 모델로 바꾸지 않습니다. 고른 모델은 그 데이터가 어디로 가는지도 정하므로, 조사는 그 이유로 실패하고 화면은 그 이유로 답합니다.
    - 고른 것은 요청을 받은 ai-service Pod에서는 바로, 다른 Pod에서는 30초 안에 반영됩니다. 바꿀 때마다 감사 로그에 `ai.model_config.use` 행이 남습니다.
    - 이 기능이 없는 버전(0.7.9까지)은 고른 것을 읽지 않습니다. 그런 버전으로 되돌리면 알림 조사와 "지금 조사"는 차트가 정한 모델, 없으면 활성 모델을 쓰고 Optimization 설명은 활성 모델을 쓰므로, 사내 모델로 고른 자료가 그 모델로 갑니다. 되돌리기 전에 그 사내 모델을 활성으로 두거나 `features.alertInvestigation.model`에 적거나, 그 기능을 끄세요. 고른 것은 데이터베이스에 남아 있다가 다시 업그레이드하면 적용됩니다.
  - **어려운 문제에는 더 강한 모델** — 어려운 문제의 원인을 찾는 일은 더 강한 모델이 더 잘합니다. 더 강한 모델은 더 느리고 더 비싸므로, "지금 조사"처럼 그럴 만한 곳에 고르고 나머지는 더 싼 모델로 두세요.
  - OpenAI·Azure OpenAI에는 답 길이를 `max_completion_tokens`로 보냅니다. 추론 모델(o 시리즈, GPT-5)은 `max_tokens`를 받지 않습니다. 모델이 받지 않는 매개변수를 400으로 지목하면(추론 모델은 `temperature`·`top_p` 등을 거부) 그것을 빼고 한 번 다시 보내고, 그 모델에는 이후로도 보내지 않습니다.
  - OpenAI·Azure OpenAI의 GPT-6 Sol·GPT-6 Luna(`gpt-6-sol`, `gpt-6-luna`, 이름 뒤에 날짜가 붙은 것도)에 보내는 호출은 도구가 있든 없든 모두 `reasoning_effort: "none"`을 같이 보냅니다. OpenAI 문서에 따르면 이 모델들은 Chat Completions에서 `none`일 때만 함수 도구를 받습니다. 기본 effort(`medium`)에서는 추론이 답 길이를 먹어 이력 요약이 빈 글로 오고, `temperature`도 거부됩니다. 이름이 다른 배포 · 게이트웨이 · 별칭이 도구를 붙인 호출에 OpenAI의 400 "Function tools with reasoning_effort are not supported"로 답하면, 그 호출을 `none`으로 다시 보냅니다. 기본 effort에서 거부됐던 `temperature` · `top_p` · `top_logprobs` · `logprobs`도 다시 보냅니다. 그 뒤의 호출은 도구가 없는 호출까지 처음부터 `none`을 붙입니다. 그 거부가 이런 모델이라는 뜻이기 때문입니다(공급자 · 주소 · 모델마다, ai-service 파드마다 다시 시작할 때까지). 다른 모델에는 `reasoning_effort`를 보내지 않습니다. 엔드포인트가 이 값을 거부하면 위와 같이 빼고 다시 보냅니다. 설정의 옵션에 `reasoning_effort`가 있으면 그 값을 그대로 보냅니다(편집 창은 Azure OpenAI와 Custom에서 옵션 칸을 보여 줍니다). `ModelConfig` 리소스로는 아직 OpenAI·Azure OpenAI의 옵션을 넣을 수 없습니다. 컨트롤러가 `spec.ollama.options`만 옮기고, 동기화할 때마다 옵션을 덮어씁니다.
  - Gemini(공급자 Google): Gemini 3 이상은 걸음마다 첫 함수 호출에 thought signature를 붙이고, 지금 턴의 호출을 서명 없이 돌려보낸 요청은 400으로 거부합니다. 채팅과 알림 조사는 호출마다 모델이 준 서명(OpenAI 호환 주소에서 `extra_content.google.thought_signature`)을 그대로 두었다가 그 호출과 같이 돌려보냅니다. 조사가 첫 모델 호출 전에 직접 하는 읽기에는 Google 문서가 모델이 하지 않은 호출에 쓰라고 한 자리 표시 값(`skip_thought_signature_validator`)을 붙입니다. 모델이 서명 없이 한 호출(생각을 끈 Gemini 2.5)은 온 그대로 돌려보냅니다. Google이 자리 표시 값을 마지막 수단이라고 하기 때문입니다. 다른 공급자의 요청은 바뀌지 않습니다. 다른 공급자 이름으로 Google 주소를 가리킨 설정에는 적용되지 않습니다.
  - OpenAI · OpenAI 호환 · Azure OpenAI 설정의 연결 테스트는 채팅 호출처럼 도구 정의 하나와 설정의 옵션을 같이 보냅니다. 그래서 도구를 받지 않는 모델은 공급자의 메시지와 함께 테스트에서 실패합니다. Anthropic · Gemini · Ollama 테스트는 도구도 옵션도 보내지 않습니다. 저장이 거부할 옵션(한도)은 테스트도 저장과 같은 문장으로 거부합니다.

## 🌐 멀티클러스터 & RBAC

- **클러스터 레지스트리** — in-cluster(self) + 외부 클러스터(kubeconfig) 등록/검증/헬스체크
- **클러스터별 RBAC** — 사용자×클러스터마다 역할 부여, **deny-by-default**
  (권한이 없는 클러스터는 목록에도 보이지 않습니다)
- **부하/장애 격리** — 클러스터별 클라이언트 풀(LRU) · 서킷 브레이커 · 헬스체크 ·
  rate limit · Prometheus 쿼리 캐시
- **클러스터 스위처** — UI 상단에서 전환, 탭별 독립(URL 쿼리 기반)
- **커스텀 역할** — 리소스 단위 권한(`resource.*.read/create/edit/delete`, 목록·상세만이면 `resource.objects.read`),
  메뉴 가시성(`menu.*`), AI 툴(`ai.tool.*`)

### 역할과 권한 — 기본 역할이 무엇을 할 수 있고, 클러스터에는 누구로 가나

| Kubeast 역할 | 어디에 주나 | 앱 권한 | 클러스터 안 신원(impersonation 그룹) |
| --- | --- | --- | --- |
| **Pending** | 가입·SSO 직후 기본값 | 없음 — 로그인은 되지만 API는 403 | — |
| **Member** | 계정 등급 | 전역 권한 없음, **클러스터별 부여로만** 접근 | `kubeast:authenticated`(권한 없음) |
| **Read** | 클러스터별 | 메뉴 10개 · `resource.*.read`(아래 **읽기 API**의 라우트가 묻는 권한: 목록·상세, 비용 `resource.cost.read`와 자기 권한을 묻는 다른 읽기. 클러스터가 보여 주는 것은 오른쪽 칸을 따릅니다) · Helm 읽기(권한 키는 있지만 Release 기록이 Secret이라 클러스터가 거부 — 오른쪽 칸 참고) · 컨테이너 안 로그 파일 읽기(`resource.pod.logfile`, 기능을 켰을 때) · AI 채팅의 읽기 도구 53종(`ai.tool.<읽기 도구>`)과 MCP 연결(`ai.mcp.use`) — 쓰기 도구는 없음 | `kubeast:viewer` = `view` + `kubeast:cluster-reader`. `view`는 Secret과 `services/proxy`를 제외하므로, Secret과 Helm 릴리스(Secret에 저장)는 클러스터가 거부하고 화면에는 권한 안내가 뜹니다. API 서버 프록시로 읽는 Prometheus·OpenCost(최적화 사용량·스토리지 분석·비용·드로어 메트릭)는 차트 값 `auth.impersonation.viewerProxyServices`에 적은 Service만 **GET으로** 열립니다. 허용은 그 Namespace의 Role로 주고, 이름은 정확히 `<service>:<port>`로 적으며, 다른 Service·POST·NS 범위 부여는 계속 거부됩니다([설정](configuration.md)의 values 주석). 적지 않으면 거부됩니다(프록시는 `kubeast:operator`=`edit`부터 허용) |
| **Write** | 클러스터별 | `menu.*` · 리소스 생성/수정/삭제 · CronJob suspend/trigger · Secret 값 보기 · 로그 파일 읽기 · Helm rollback/upgrade/test · AI 툴 전부(`ai.tool.*`, 쓰기 도구 포함, 아래 Admin 전용 목록은 빼고) · MCP 연결 | `kubeast:operator` = `edit` + viewer |
| **Admin** | 계정 등급(`*`) 또는 클러스터별 | 전부 — 관리자 메뉴, 모든 클러스터(나중에 등록한 것 포함) | `kubeast:admin` = `cluster-admin` |
| 커스텀 | 클러스터별 | 고른 권한만(만드는 사람이 가진 권한 안에서) | `kubeast:role:<이름>` — 클러스터가 이 그룹을 바인딩하기 전에는 모든 호출이 403입니다(`auth.impersonation.customRoles`). 화면의 권한 없음 배너와 역할 만들기 창에 이 그룹 이름이 나옵니다 |

- **Admin만 되는 것**: Pod exec · Node shell · cordon/drain · 워크로드 rollback · Helm uninstall · Cluster Hygiene 보고서.
  `resource.pod.exec`·`resource.node.cordon/drain/shell`·`resource.workload.rollback`·`resource.helm.uninstall`·`resource.hygiene.scan`은 Write에 없으므로, 필요하면 커스텀 역할에 넣으세요.
  Admin 부여는 그 클러스터에서만 이 권한을 가집니다. 보고서 내보내기와 서명은 모든 클러스터에 닿는 `admin.hygiene.export`·`admin.hygiene.signoff`이고, `admin.hygiene.read`는 모든 클러스터의 보고서를 읽습니다.
  - AI도 같은 권한을 봅니다(아래). Write에는 exec를 내주지 않고 왜 안 되는지 알려 줍니다. Admin과 그 권한을 받은 커스텀 역할은 전처럼 실행합니다.
  - 클러스터 쪽에서 보면 기본 `edit` ClusterRole에 `pods/exec`가 들어 있으므로, Write 그룹(`kubeast:operator`)은 원래 모든 네임스페이스에서 exec할 수 있습니다.
    Pod exec가 Admin 전용인 이유는 Kubeast의 앱 권한 때문입니다. 그래서 Kubeast의 impersonation 자격 증명(`kubeast-impersonator`)은 그 그룹들의 전체 권한만큼 중요하게 지켜야 합니다.
  - 로그 파일 보기(`features.logFiles`, 기본 off)는 Kubeast가 명령을 `ls`·`tail`로 고정하므로 Read와 Write도 쓸 수 있습니다.
    이를 위해 차트는 적어 둔 네임스페이스에서만 Read 그룹(`kubeast:viewer`)에 `pods/exec`를 바인딩합니다([컨테이너 안 로그 파일](operations.md#컨테이너-안-로그-파일-log-files)).
- **Kubeast가 도는 클러스터의 자기 Namespace는 전역 관리자(모든 클러스터의 `*`) 전용입니다.** 로그인 키와 다른 클러스터의 자격 증명이 거기 있기 때문입니다.
  - 그 클러스터의 Write나 Admin 부여를 포함해 그 밖의 사람은 화면, API, AI 도구, MCP에서 403으로 거절됩니다. 대상은 그 안의 Secret과 Helm release, 그 안의 변경 전부, 그 안의 파드에 exec·attach와 로그 파일입니다. 여러 Namespace에 걸친 Secret 목록에서는 빠지고, 리소스 서랍은 거절될 동작의 버튼을 숨깁니다.
  - 파드, 로그, 이벤트, ConfigMap은 계속 읽을 수 있습니다. 다른 클러스터에 있는 같은 이름의 Namespace는 평범한 Namespace입니다.
  - 버튼도 따라갑니다. `/cluster/features`의 `writeGuardedNamespaces`가 이 사람의 쓰기를 거절하는 곳을 말하므로, 거기서는 목록의 만들기 버튼, Cluster View의 파드 메뉴, Optimization의 Apply가 행마다 묻지 않고 사라집니다. 전체 네임스페이스 목록에서는 YAML이 네임스페이스를 정하므로 만들기 버튼이 남습니다.
  - 이것은 앱의 제한입니다. 클러스터 쪽에서 그 클러스터의 Write는 여전히 전체에 걸친 `edit`, Admin은 `cluster-admin`이므로, 쿠버네티스를 직접 쓰는 사람은 RBAC으로 따로 막아야 합니다([자세히](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)).
- **노드 셸의 Namespace(`nodeShell.namespace`)는 어느 클러스터에서든 `resource.node.shell`을 가진 사람 전용입니다.** 특권 파드가 허용되는 곳이고 노드 셸의 로그는 곧 그 화면이므로, 그 밖의 사람은 그 안의 변경 전부와 그 안의 파드에 exec·attach, 로그 파일, 로그가 거절됩니다([자세히](cluster-requirements.md#9-노드-셸)).
- **AI는 화면이 묻는 것을 묻습니다.** `ai.tool.<도구>`는 도구를 엽니다. 호출마다 그 클러스터에서, 같은 화면 뒤의 라우트가 묻는 권한도 있어야 합니다. 채팅과 MCP가 같고, 클러스터 RBAC이 역할의 그룹에 무엇을 허용하든 같습니다. 커스텀 역할의 그룹을 바인딩해도 AI로 그 역할의 화면보다 더 하지는 못합니다.
  - `k8s_delete_resource`는 `resource.<kind>.delete`가 필요합니다.
  - `k8s_patch_resource`, `k8s_scale`, annotate·label 도구, restart·pause·resume의 `k8s_rollout`은 `resource.<kind>.edit`이 필요합니다.
  - `k8s_create_resource`는 `resource.<kind>.create`가 필요합니다.
  - `k8s_apply_manifest`와 미리 보기 `k8s_diff`는 `resource.<kind>.edit`이 필요합니다. `kubectl apply`는 없는 것을 만들기도 하므로, 아직 없는 객체에는 `resource.<kind>.create`도 필요합니다. 이 권한이 없으면 먼저 사용자 권한으로 객체를 찾아 보고, 없거나 클러스터가 답하지 않으면 거절합니다.
  - `k8s_execute_command`는 `resource.pod.exec`, undo의 `k8s_rollout`은 `resource.workload.rollback`이 필요합니다.
  - `k8s_cordon_node`, `k8s_cronjob_suspend`, `k8s_cronjob_trigger`는 Cordon, Suspend, Run now 버튼을 그 라우트로 누르며 `resource.node.cordon`, `resource.cronjob.suspend`, `resource.cronjob.trigger`가 필요합니다. 버튼 권한만 가진 역할도 화면에서 되는 일을 AI로 할 수 있습니다. Node의 YAML 적용은 화면에서도 AI에서도 `resource.node.edit`을 묻고, 클러스터 RBAC이 그 역할의 그룹에 노드 patch를 허용하면(`edit`은 허용하지 않습니다) 다른 칸처럼 `spec.unschedulable`도 바꿀 수 있습니다.
  - `<kind>`는 화면이 쓰는 이름(`permResource`)입니다. kind를 소문자로 쓴 것, `hpa`·`vpa`·`pdb`·`pv`·`pvc`·`crd`, 자기 이름이 없는 kind는 `customresource`입니다.
  - 호출이 가리키는 kind는 전부 봅니다. 쉼표 목록, 매니페스트의 문서 하나하나, List의 items가 모두 그렇습니다. `all`·`api-extensions`·`gateway-api`와 읽을 수 없는 매니페스트는 `resource.*.<verb>`가 필요합니다. CRD가 스스로 정한 짧은 이름이나 카테고리는 `customresource`로 봅니다.
  - 화면이 권한을 묻는 읽기: `k8s_get_pod_logs`, `logsearch`, `loki_*` 도구, `alerts_list`는 `resource.pod.read`가 필요합니다. `helm_read`는 `resource.helm.read`, `cost`는 `resource.cost.read`, `policy_reports`는 `resource.policyreport.read`, `network_policy_check`와 `network_policy_effective`는 `resource.networkpolicy.read`, `network_*` 흐름 도구는 `resource.networkflow.read`, `logfiles`는 `resource.pod.logfile`, `alerts_inbox`는 `resource.pod.read`가 필요합니다. `hygiene`과 `hygiene_history`는 `admin.hygiene.read`, `audit_search`·`ai_usage`·`audit_integrity`는 `admin.audit.read`, `access_review`는 `admin.review.read`, `access_requests`는 `admin.users.update`, `investigations`는 `admin.investigations.read`, `ai_models`는 `admin.ai_models.*`, `session_recordings`는 `admin.sessions.read`, `nodes_*` 도구는 `admin.nodes.read`가 필요합니다. `alert_investigate`는 버튼이 묻는 `resource.alert.investigate`와 `resource.pod.read`가 필요합니다.
  - 나머지 읽기 도구는 그 뒤의 목록·상세처럼 `resource.objects.read`가 필요하고(아래 읽기 API), 그다음은 클러스터 RBAC이 정합니다. `resource.*.read`가 이 권한을 포함합니다. Secret 값은 AI로 가지 않습니다.
  - `k8s_get_available_api_resources`, `k8s_get_cluster_configuration`, `k8s_explain`, `can_i`, `clusters_list`는 답에 개체가 없어 더 필요한 것이 없습니다.
  - 절대 부를 수 없는 도구는 채팅, `list_clusters`, MCP `tools/list` 어디서도 내주지 않습니다. `tools/list`는 어느 클러스터에서든 호출이 될 수 있는 것을 답합니다. 그 클러스터에 `ai.tool.<도구>`와 도구가 묻는 권한이 다 있어야 합니다. 거절된 호출은 실행되지 않고 승인 카드도 없으며, 없는 권한을 말하고 실패 행(`ai.tool.call`, `ai.mcp.call`)을 남깁니다. 표(`services/tool-server/screen_permissions.go`, `app/services/ai/screen_permissions.py`)에 없는 도구는 누구에게나 거절됩니다.
- **쓰기 API는 전부** 핸들러에서 권한을 검사하며, 감사 행을 남기지 못하면 거부됩니다(fail-closed).
  - **읽기 API**는 세 단계로 막습니다. "그 클러스터에 역할이 있는가"(클러스터 미들웨어, deny-by-default), "그 역할에 읽기 권한이 있는가"(읽기 게이트 `internal/handler/read_gate.go`, 토큰에서 답하며 클러스터·DB를 부르지 않고, 실시간 목록은 열 때 한 번 묻습니다), 클러스터의 RBAC(viewer 그룹)입니다.
    - 모든 목록·상세는 `resource.objects.read`를 묻습니다. 새 라우트도 달리 적기 전까지 같습니다(`TestEveryReadRouteSaysWhatItAsks`).
    - 일부 읽기는 대신 자기 권한을 묻고, `resource.objects.read`로는 열리지 않습니다: Pod 로그·로그 검색·Alerts 읽기(`resource.pod.read`), Helm(`resource.helm.read`), Cost(`resource.cost.read`), Policy Reports(`resource.policyreport.read`), NetworkPolicy 확인(`resource.networkpolicy.read`), 네트워크 흐름·드롭·트래픽(`resource.networkflow.read`).
    - `resource.*.read`("All resources: read")는 위를 전부 포함합니다. Read와 Write가 이 권한을, Admin이 `*`를 가지므로 내장 역할은 바뀌지 않습니다.
    - 답에 개체가 없는 것은 묻지 않습니다: 클러스터가 제공하는 종류, 버전, 기능 스위치, can-i, 저장소 상태입니다.
    - 둘 다 없는 커스텀 역할은 클러스터가 무엇을 바인딩했든 목록을 읽지 못하고, 권한 없음 안내가 없는 권한을 말합니다. 역할 화면에서 만드는 새 역할은 만드는 사람이 줄 수 있으면 `resource.objects.read`가 체크된 채 시작하고, API로 만드는 역할은 적은 그대로입니다.
    - v0.7.6으로 올리면 권한이 있고 위 와일드카드가 없는 커스텀 역할에 `resource.objects.read`가 더해집니다(마이그레이션 22). 읽던 것을 그대로 읽고 로그·Helm·Cost는 새로 열리지 않습니다. `admin.*` 키만 있는 역할은 클러스터에 부여돼 있을 때만 더해집니다. 그 키는 클러스터가 아니라 페이지를 열기 때문입니다. 더해진 역할을 클러스터에 받은 사람은 한 번 다시 로그인합니다. 전에 받은 토큰에는 이 권한이 없기 때문입니다.
  - `menu.*`는 화면 메뉴만 가리며, 역할 창도 그렇게 말합니다. 그 그룹의 화면은 주소로 열리고 AI도 읽습니다. 위 읽기 권한과 클러스터가 허락하는 만큼입니다. 사이드바 그룹마다 하나씩 있습니다. 기본 역할에는 `menu.*`가 있으므로 커스텀 역할에서만 그룹이 빠집니다.
    - Core(대시보드·Cluster View·Monitoring·Alerts·Cost·AI Chat·Resource Graph·Change History·Advanced Search)는 `menu.dashboard`입니다. Alerts·Cost·AI Chat은 그 기능을 켰을 때만 나타납니다.
    - Cluster와 Custom Resources는 `menu.cluster`입니다.
    - Workloads·Storage·Network·Gateway·GPU·Security·Configuration·Helm은 같은 이름의 키를 따릅니다.
    - Admin은 관리 화면마다 그 화면의 권한을 가진 사람에게 보입니다(`frontend/src/utils/adminAccess.ts`: User Management `admin.users.read`, Audit Logs `admin.audit.read`, Role Management `admin.roles.create/update/delete` 중 하나 …). 그래서 관리 권한 일부만 가진 커스텀 역할은 그 화면만 보고 엽니다. 관리 권한은 화면을 열 뿐 클러스터를 열지는 않습니다. 모든 클러스터에 닿는 것은 `*`뿐입니다. 받은 권한이 없는 클러스터에서 전역 관리 키가 여는 것은 그 화면이 읽는 것뿐입니다. `admin.hygiene.*`는 Cluster Hygiene, `admin.clusters.create`·`.update`는 클러스터 편집 창의 저장소 상태, 그리고 `/cluster/features`입니다. 세션 녹화는 클러스터를 넘는 예외입니다([자세히](security-audit.md#세션-기록-exec--노드-셸)).
- **대시보드 개수**(네임스페이스·파드·노드 …)는 클러스터별 informer 캐시(`kubeast:cache` 신원)에서 셉니다.
  그래서 사용자 신원이 네임스페이스를 list할 수 있는지(SelfSubjectAccessReview, 60초 캐시) 먼저 묻고, 안 되면 403을 돌려줍니다.
  그룹이 아직 바인딩되지 않은 커스텀 역할이나 네임스페이스 하나에만 묶인 사용자가 클러스터 전체 개수를 보지 못하게 하기 위해서입니다.
- **Pods 목록**은 같은 캐시에서 서버가 페이지로 나눠 보냅니다. 캐시는 파드마다 작은 줄 하나(약 0.4KB)를 들고 있어서, 파드 10만 개 클러스터에서도 브라우저는 파드 전체가 아니라 한 페이지만 받습니다.
  - 줄을 보내기 전에 사용자 신원이 파드를 list할 수 있는지(SelfSubjectAccessReview, 60초 캐시) 묻습니다. 모든 네임스페이스에서 안 되면 고른 네임스페이스, 또는 네임스페이스로 한정된 권한의 네임스페이스마다 묻습니다. 클러스터가 거부한 네임스페이스는 빼고, 전부 거부하면 403을 돌려줍니다.
  - 검색·정렬·요약 카드·페이지는 서버가 계산합니다. 화면은 3초마다 다시 묻고, 화면이 세는 파드(고른 네임스페이스, 전체면 사용자가 볼 수 있는 모든 네임스페이스의 파드)가 1만 개를 넘으면 10초마다 묻습니다. 그래서 k8s-service가 받은 변경은 3초, 1만 개를 넘으면 10초 안에 화면에 보입니다. 볼 수 있는 줄이 바뀌었을 때만 줄을 다시 받습니다. 이 요청은 클러스터가 아니라 캐시가 답합니다.
  - 캐시가 동기화되기 전이나 `kubeast:cache`가 파드를 watch할 수 없을 때는 사용자 신원으로 500개씩 나눠 받고, 화면은 30초마다 다시 묻습니다.
- **Cluster View**는 노드 지도에 노드마다 칸 하나, 파드마다 점 하나를 카드와 같은 색(오류·주의·정상)으로 그립니다. 서버가 같은 줄과 같은 사용자 확인으로 세어 주므로, 큰 클러스터도 파드 전체를 브라우저로 받지 않고 한눈에 봅니다. 점의 모양도 같은 것을 말하므로 색 없이도 구별됩니다. 오류는 X, 주의는 세모, 정상은 네모입니다(4px보다 작은 점은 네모로 남습니다).
  - 지도 아래 노드 상자는 화면에 들어올 때 그 노드의 파드를 받고 그 노드를 watch합니다(`fieldSelector=spec.nodeName`). 그래서 화면에 보이는 상자에서는 파드가 뜨고, 끝나고, 다른 노드에 다시 뜨는 것이 바로 보이고, 지도는 2초 안에 따라옵니다.
  - 검색은 서버가 셉니다(파드 이름·네임스페이스·노드·IP, Pods 목록의 검색과 같음). 맞는 파드가 있는 노드는 어디에 있든 지도와 상자에 나옵니다.
  - 지도는 콘솔의 포커스 테두리와 함께 키보드 포커스를 받습니다. 화살표 키로 칸 사이를 옮기고 Enter로 그 노드의 화면을 열며, 화면 읽기 프로그램은 옮겨 간 칸을 읽습니다.
- **Resource Graph**는 파드가 10개 넘는 소유자(ReplicaSet·StatefulSet·DaemonSet·Job)의 파드를 묶습니다. 정상이고 선이 같은 파드는 상자 하나("Running 98", 파드마다 점 하나)가 되고, 그 상자의 선은 안의 파드 모두의 선이며 선에 개수가 붙습니다. 정상이 아니거나 선이 다른 파드는 따로 그립니다. 머리줄은 모든 파드 수(묶음·따로)를 보여 줍니다.
  - StatefulSet이 파드마다 만든 PVC와 그 PV도 파드와 함께 묶습니다. Node·Instance로 묶기는 그대로이며, 묶음은 그 경계를 넘지 않습니다.
  - 묶음을 누르면 그 소유자의 파드 전부(따로 그린 것도)가 카드 색별 개수·검색·문제 먼저로 나오고, 파드를 누르면 상세 창이 열립니다. 검색은 묶음 안의 파드도 찾습니다.
  - 창의 "그래프에 이 묶음 펼치기"나 "모두 펼치기"를 누르면 전처럼 파드를 하나씩 그립니다. 파드가 2,000개를 넘으면 모두 펼치기 전에 한 번 묻습니다.
  - 파드는 500개씩 받아 짧은 줄로 들고 있으므로, 파드가 많은 네임스페이스도 통째로 들지 않습니다.
  - 키보드 포커스가 있는 상자에서 Enter를 누르면 클릭과 같은 것이 열립니다. 상자의 상세 창이 열리고, 묶음이면 파드 목록이 열립니다. Space는 전처럼 선택만 합니다. 그 상세 창이나 목록을 닫으면 포커스가 상자로 돌아갑니다.
- **그 밖의 파드 목록**도 같은 서버 페이지에서 보여 줄 것만 받습니다. RuntimeClass·PriorityClass·ClusterRoleBinding 상세 창은 그것을 쓰는 파드를 10개씩, Dashboard의 Pods 창은 그림에서 고른 phase와 검색을 서버가 거른 50개씩, Monitoring Pods는 사용량과 함께 파드마다 limit을 받습니다. Cluster Hygiene는 파드를 500개씩 받는 대로 점검하고 결과만 남기며, 네트워크 흐름은 모든 파드의 워크로드 이름을 붙입니다(전에는 네임스페이스당 5,000개까지).
- **파드 상세 창**의 Status 칸은 Pods 목록·kubectl과 같은 글자입니다. Reason·Message는 파드 자신의 값(`Evicted`와 그 까닭)이고, Last State는 컨테이너마다 앞서 끝난 까닭과 종료 코드·시각입니다. 모든 상세 창의 파드 표도 phase가 아니라 같은 Status를 보여 줍니다.
- **노드 상세 창**의 Allocated Resources는 `kubectl describe node`가 찍는 값이고, 사용자 권한으로 파드를 읽어 계산합니다. 네임스페이스로 한정된 부여는 그 네임스페이스만 세며 그렇다고 알려 주고, 파드를 읽지 못하면 0이 아니라 까닭을 보여 줍니다. "Ready 변경 후"는 Ready 조건이 마지막으로 바뀐 뒤의 시간입니다. API에는 가동 시간 값이 없습니다.
- **초기화 중인 파드**는 Pods 목록·다른 파드 목록·상세 창에서 kubectl과 같은 STATUS·READY·RESTARTS로 보입니다. `Init:Error`·`Init:CrashLoopBackOff`·`Init:1/2`와 init 컨테이너의 재시작 수입니다(`PodInitializing`·0이 아님). 네이티브 사이드카(`restartPolicy: Always`인 init 컨테이너)도 kubectl처럼 READY에 셉니다.
- **목록 화면은 네임스페이스를 주소(`?namespace=`)에 둡니다.** 링크나 새로고침으로 같은 네임스페이스가 열리고, All namespaces를 고르면 빠집니다.
- **Resource Graph에서 네임스페이스를 여러 개 고르면** 클러스터 전체가 아니라 고른 네임스페이스마다 받습니다. 그래서 네임스페이스 권한만 있는 계정도 볼 수 있고, 일부 네임스페이스에서만 거부된 종류는 그 네임스페이스와 함께 알려 줍니다. **Issues** 필터는 노랑·빨강으로 그려진 것(아직 `Progressing`인 Deployment 포함)을 남기고, 떠 있는 채팅도 같은 것을 문제로 셉니다.
- **선택 칸은 너비가 바뀌지 않습니다.** Resource Graph의 네임스페이스 칸은 여러 개를 고르면 첫 이름과 개수로 보이고(마우스를 올리면 전부), Cluster View의 네임스페이스 칸과 로그 파일 칸은 너비가 고정이며, 목록 화면 칸의 긴 네임스페이스 이름은 말줄임으로 줄입니다. 그래서 뒤의 칸들이 밀리지 않습니다.
- **YAML 생성·편집**은 문서마다 그 Kind의 `resource.<이름>.create`(편집은 대상의 `resource.<이름>.edit`)를 확인합니다.
  - 이름은 Kind의 소문자 형태이고, 자기 이름이 없는 Kind(CR 등)는 `customresource`를 씁니다.
    단, HorizontalPodAutoscaler·VerticalPodAutoscaler·PodDisruptionBudget·PersistentVolume·PersistentVolumeClaim·CustomResourceDefinition은 `hpa`·`vpa`·`pdb`·`pv`·`pvc`·`crd`를 씁니다.
  - Write 그룹의 `edit`는 클러스터 범위 객체(Namespace·ClusterRole·StorageClass 등)를 만들 수 없어 클러스터가 거부합니다.
    그래서 그 화면들(클러스터 범위 15종 + Role·RoleBinding·Endpoints·EndpointSlice·ResourceQuota·LimitRange)의 생성 버튼은 앱 권한에 더해 클러스터에도 직접 묻습니다(`GET /api/v1/cluster/can-i?verb=create&group=&resource=`, 사용자 신원의 SelfSubjectAccessReview = `kubectl auth can-i`).
  - 상세 창의 "Delete <Kind>"도 그 개체로 같이 묻습니다(`verb=delete&…&namespace=&name=`, Namespace는 자기 이름의 네임스페이스로).
  - 클러스터가 안 된다고 답하면 버튼을 보여 주지 않습니다. 묻는 동안에는 버튼을 숨기고, 물을 수 없으면 앱 권한으로 정합니다.
- **네임스페이스 범위 부여**: 클러스터별 역할을 네임스페이스 목록(최대 50개)으로 한정할 수 있습니다.
  목록은 사용자 상세의 역할 옆 칸이나 클러스터 접근 창에 적고, 비우면 클러스터 전체입니다. 부여 API는 이 목록을 `namespaces`로 받아 `/auth/me`(`cluster_namespaces`)와 토큰(`ns` 클레임)에 싣습니다.
  - 접근 요청에도 목록을 넣을 수 있고, 범위가 정해진 부여를 받은 사람은 그 안에서만 요청할 수 있습니다(폼에 미리 채워지며 필수).
  - 이런 부여에서는 Kubeast가 클러스터에 묻기 전에 **그 네임스페이스 밖을 403으로 거절합니다**(쓰기는 감사 행을 남김). 경로, 쿼리(`namespace`·`namespaces`), 본문, YAML(문서마다 `metadata.namespace`, 문서 하나라도 밖이면 하나도 만들지 않음) 어느 쪽으로 불러도 같습니다.
    - 경로에 네임스페이스가 없는 라우트는 `internal/handler/namespace_scope_routes.go`에 규칙이 있습니다. 규칙이 없으면 이런 부여에는 거절하므로 새 라우트는 닫힌 채로 시작합니다.
    - 네임스페이스 없이 여러 네임스페이스를 읽는 것(이벤트, 타임라인, Helm 릴리스와 실시간 갱신, 파드 지표, 리소스 그래프, 커스텀 리소스 종류별 목록, IngressClass의 Ingress, GPU 파드, StorageClass의 PVC)은 부여된 네임스페이스만 읽습니다.
    - 하는 일 자체가 다른 네임스페이스에 닿는 것(노드 drain, 노드 셸, Hygiene 보고)은 거절합니다.
    - 요약 화면은 부여된 네임스페이스에 있는 것을 보여 주고, 그 밖에서 클러스터가 거절한 것은 이름을 말합니다. 대시보드와 Cluster View는 네임스페이스의 객체를 세고 Node를 말합니다. Monitoring의 Nodes 탭은 Node와 metrics를 말하고 Pods 탭은 네임스페이스의 파드를 보여 줍니다. Custom resource 인스턴스는 CRD 목록을 못 읽으면 그 이름을 말합니다. Timeline·GPU Pods·리소스 그래프는 거기서 읽을 수 있는 것을 거절하지 않습니다. GPU Dashboard와 GPU Nodes(숫자가 노드의 것)와 Alerts(라벨을 네임스페이스로 가를 수 없음)는 이런 부여에 닫혀 있고 그렇게 말합니다.
    - 네임스페이스에 속하지 않는 객체(Node, PV, ClusterRole, CRD)는 지금처럼 클러스터 RBAC이 답합니다. `/cluster/can-i`는 밖의 네임스페이스에 묻지 않고 no로 답합니다.
    - 네임스페이스 목록은 부여 목록 그대로 보여 줍니다.
    - "전체 네임스페이스" 조회는 목록의 네임스페이스를 하나씩 조회해 합칩니다.
    - 대시보드 개수도 그 안에서만 셉니다(`scoped: true`, 노드·PV는 0).
  - AI 도구와 MCP는 `namespace`를 반드시 받고, 부여된 네임스페이스와 함께 주어도 `all_namespaces`는 거부하며, 클러스터 전체 도구(노드 메트릭·apply·create·API 목록·클러스터 설정)는 거부합니다.
    - 여덟 도구는 화면처럼 스스로 그 범위 안에서만 읽으므로 네임스페이스 없이도 됩니다: `issues`, `cost`, `k8s_find_resource`, `gitops_status`, `storage_summary`, `timeline`, `gpu`, `get_cluster_overview`. `get_cluster_overview`는 대시보드 개수를 답하고 노드·PV는 세지 않은 값(null)으로 답합니다. `k8s_explain`과 `clusters_list`는 객체 데이터를 읽지 않습니다.
  - 클러스터 쪽 신원은 `kubeast:role:<slug>` 그룹이므로 **그 네임스페이스마다 RoleBinding을 묶기 전에는 클러스터가 거부합니다**.
    차트 `auth.impersonation.customRoles`에 `{name: Read, namespaces: [a, b], clusterRoles: [view]}`처럼 적으면 그 RoleBinding이 렌더됩니다(등록한 클러스터마다 적용하세요).
  - 화면에서는 네임스페이스 선택기에 부여된 네임스페이스만 보이고, 권한 없음 안내에 "이 클러스터에서는 네임스페이스 a, b만"이 붙으며, 실시간 갱신도 네임스페이스별로 구독합니다. 클러스터 범위 종류는 클러스터 RBAC이 그 사용자의 list를 허용하면 구독 하나로 따라가고, 허용하지 않으면 그 목록을 볼 수 있는 화면은 위 안내가 그렇다고 말합니다. 부여 범위로 좁혀 답하는 Namespace 목록도 그렇습니다.
  - 외부 메트릭 저장소는 Kubeast 자격으로 읽어 클러스터 RBAC이 호출자를 볼 수 없습니다. 그래서 읽으려면 그 클러스터의 `resource.pod.read`가 필요합니다(로그 저장소와 같습니다). API 서버 프록시로 읽는 경로는 클러스터가 판단합니다.
  - Access Review 보고서와 CSV에 `namespaces` 열이 있습니다.
- **SSO 그룹 → 역할**: OIDC 공급자가 주는 그룹을 다음과 같이 역할로 바꿉니다. `syncRoles`를 켜면 로그인할 때마다 다시 맞춥니다.
  - 계정 등급: `auth.oidc.roleMapping`(`<그룹>=<Admin|Member|커스텀>`)
  - 클러스터별 부여: 그룹 이름 `<clusterGroupPrefix><클러스터>:<역할>`
  - 이름을 정할 수 없는 그룹(Google 그룹 이메일·Entra 그룹 ID)의 클러스터별 부여: `auth.oidc.clusterGroupMapping`(`<그룹>=<클러스터>:<역할>`)
  - **Google 로그인은 ID 토큰에 그룹이 없으므로**, `auth.oidc.googleGroups`를 켜면 로그인할 때 Admin SDK Directory API로 그 사람의 Workspace 그룹을 읽어 매핑에 걸리는 그룹만 더합니다.
    회사 그룹 전체를 감사 행에 남기지는 않습니다.
  - 서비스 계정에는 Workspace 관리자 역할 **Groups Reader**를 줍니다. 도메인 전체 위임은 쓰지 않고, 대신 요청에 `domain`이 붙습니다.
    자격 증명은 Secret의 `credentials.json` 하나로, 키 없는 Workload Identity Federation 설정 파일(`external_account`, 이 클러스터 토큰이면 `tokenAudience`) 또는 서비스 계정 키입니다.
    조회가 실패하면 지금 역할을 그대로 두고 로그인 감사 행에 `groups_lookup: failed`를 남깁니다.
  - 관리자는 `GET /api/v1/auth/admin/oidc/groups?email=`로 그 사람의 매핑 결과를 미리 볼 수 있습니다(매핑된 그룹 이름 + 나머지 개수, 감사 `admin.oidc.groups.read`).
  - **그룹이 200개보다 많은 Entra ID 사용자**는 ID 토큰에 그룹이 없어 로그인이 거부됩니다. `auth.oidc.entraGroups`를 켜면 그 로그인의 액세스 토큰으로 Microsoft Graph에서 그 사람의 그룹을 읽어 매핑에 걸리는 그룹만 씁니다. 읽기에 실패하면 그대로 거부합니다.
  - 공급자별 설정 순서(Keycloak·Google·Entra ID·Okta), 첫 관리자, 로그인 실패 코드는 [docs/ko/oidc.md](oidc.md)를 보세요.
- `auth.impersonation.enabled=false`는 데모용입니다. k8s-service는 `cluster-admin`, tool-server는 `*` 권한으로 돌고, 읽기 API는 클러스터 부여만으로 열립니다.
- **비밀번호**: 새 비밀번호가 흔한 비밀번호 20,000개 목록에 있거나(대소문자 무관) `kubeast` 같은 이 제품의 낱말을 품으면(`Kube-4st`처럼 써도) 거절합니다. 무엇을 · 어디서 검사하고 무엇은 검사하지 않는지는 [보안·감사](security-audit.md#비밀번호-passwords)에 있습니다.
- **계정 관리는 자기가 가진 범위 안에서만 됩니다.**
  - 비밀번호 재설정은 그 계정을 관리자에게 넘기는 일입니다. 그래서 관리자가 갖지 않은 것을 가진 계정이면 거부합니다. 그 계정의 전역 권한과 클러스터별 부여(네임스페이스 포함)를 비교합니다.
  - SSO가 만든 계정(`auth_source` `oidc`)은 재설정으로 비밀번호를 받지 않습니다. 400으로 거부되고 감사 로그에 실패로 남으며, User Management는 버튼 자리에 "SSO 계정"을 보입니다. 승인을 기다리던 자기 가입 계정(가입 화면이 만든 계정)에 공급자 로그인이 닿으면 그때부터 이런 계정입니다([OIDC](oidc.md) §5). 관리자가 만든 계정은 계정 등급이 무엇이든(`Pending` 포함) 비밀번호 계정으로 남습니다. 공급자가 닿기 전에 관리자가 승인한 자기 가입 계정도 같지만, 공급자가 닿을 때 다시 `Pending`이면 넘겨받습니다. 차트의 admin 계정(`admin.email`)은 무엇이 만들었든 재설정됩니다. 공급자가 만들었으면 화면이 `auth_source`만 읽으므로 User Management에는 "SSO 계정"으로 보이고 Account 화면에는 Change password가 없습니다. 서버는 재설정을 받습니다(`reset-admin`, 또는 `POST /api/v1/auth/admin/users/{user_id}/reset-password`). 이런 계정은 재설정이 비밀번호를 주기 전엔 비밀번호가 없고, 받은 뒤에는 `POST /api/v1/auth/change-password`로 바꿉니다.
  - 그런 계정이 이미 가진 비밀번호(이전 버전에서 재설정으로 받은 것)로도 로그인하지 않습니다. 비밀번호 로그인은 틀린 비밀번호와 같은 답을 주고, 잠금 실패 횟수에 세지 않으며, `user.login.failed`에 `single_sign_on_account`로 남깁니다. 차트의 admin 계정(`admin.email`)은 무엇이 만들었든 비밀번호로 로그인합니다. 공급자가 멈췄을 때 들어오는 길입니다. 그 주소 그대로 저장된 계정이 차트의 admin 계정이고, 대소문자만 다른 주소의 계정은 다른 계정입니다.
  - 계정 삭제, 역할 변경, 잠금 해제, 부여 설정·회수는 관리자에게 권한을 주지 않고, 권한을 빼는 일을 그 권한을 가진 사람이 올 때까지 미룰 수 없습니다. 그래서 관리자가 갖지 않은 전역 권한(`*`, `admin.*`)을 가진 계정만 거부합니다. 클러스터별 부여는 보지 않습니다. 관리자가 새로 주는 것은 각 부여의 상한을 그대로 따릅니다.
  - 이름이나 팀만 바꾸는 일은 제한하지 않습니다.
  - 거부는 403이고 감사 로그에 실패로 남습니다. 전역 관리자(`*`)와 자기 계정을 바꾸는 일은 제한하지 않습니다.
  - 다른 사람의 API 키 폐기는 `admin.users.update`로 계속 됩니다. 유출된 키를 바로 막기 위해서이고, 소유자가 다시 발급할 수 있습니다.
  - 역할에 더하는 권한은 그 역할이 부여된 모든 클러스터에서, 부여된 네임스페이스 범위까지 고치는 사람이 갖고 있어야 합니다.
- **역할 고치기와 세션**: 역할에서 권한을 빼면 그 권한을 아직 쓸 수 있는 세션과 키 토큰이 바로 끝납니다. 그 역할을 클러스터에서 부여받은 모든 사람의 것이고, `*`·`admin.*` 권한이면 전역 역할로 가진 사람의 것도 끝납니다. 다른 그룹이 되도록 이름을 바꾸면 부여받은 모든 사람의 것이 끝납니다. 권한을 더하거나 설명만 고치면 아무것도 끝나지 않으며, 더한 권한은 다음 갱신 때 받습니다. 그 역할을 가진 사람이 고치면 그 사람도 다시 로그인합니다. 이렇게 되는 저장 앞에는 역할 창이 미리 말합니다.
- **역할 이름**: 역할은 클러스터에서 이름으로 만든 그룹으로 동작합니다. 새 이름과 이름 바꾸기는 내장 역할과 대소문자·공백만 다르거나, 다른 역할과 같은 그룹이 되면(`a b`와 `a-b`, `Ops 팀`과 `OPS-팀`) 거부됩니다. 차트가 바인딩한 그룹(`auth.impersonation.customRoles`)이 되는 이름에는 모든 권한(`*`)이 필요합니다. 그 역할이 권한 키로 나타나지 않는 그 바인딩을 받기 때문입니다([클러스터 요구 사항](cluster-requirements.md) §1). 역할 창은 그 이름을 가진 역할을 이름 칸 아래에 알려 주고 저장을 막습니다. 데이터베이스도 이름마다 만들어지는 그룹의 인덱스로 거부하므로(마이그레이션 25) 동시에 저장한 두 요청이 함께 통과하지 못합니다. 기본 역할(`Pending`, `Member`, `Read`, `Write`, `Admin`)은 클러스터에서도 계정 등급으로도 정확한 이름으로만 알아봅니다. 기본 역할과 대소문자나 공백만 다른 이름의 사용자 정의 역할(`ADMIN`, ` read `)은 클러스터에서 어떤 역할 그룹으로도 동작하지 않고, 다른 역할과 같은 그룹이 되는 역할은 부여나 승인으로 주지 않습니다(400 `role_same_group`, 역할 관리 화면과 클러스터 접근 선택 목록, 승인 버튼이 알려 줌). 업그레이드 뒤에는 그런 역할이 남지 않으므로 이 둘은 두 번째 확인입니다.
  - **이름이 그룹이 되는 방법**: 앞뒤의 Go 공백을 깎습니다. `A`–`Z`는 소문자로 바꾸고, Go가 `i`·`k`로 낮추는 `İ`(U+0130)와 켈빈 기호(U+212A)도 그렇게 바꿉니다. `a`–`z`·`0`–`9`·`.`·`_`·`-`는 그대로 두고, 그 밖의 ASCII 글자는 `-`로 적습니다. ASCII가 아닌 글자는 `~`와 유니코드 코드 포인트 16진수 네 자리로 적고, U+FFFF 위는 `~~`와 여섯 자리로 적습니다. 그래서 `운영팀`은 `kubeast:role:~c6b4~c601~d300`, `개발팀`은 `kubeast:role:~ac1c~bc1c~d300`으로 동작합니다. ASCII가 아닌 이름은 `A`–`Z` 대소문자·공백·ASCII 기호만 다를 때만 같은 그룹이 되고, ASCII 이름은 `~`를 만들지 않습니다. `A`–`Z` 밖의 대소문자와 유니코드 정규화는 맞추지 않습니다. `Équipe`와 `équipe`, `é`와 결합 악센트가 붙은 `e`는 서로 다른 그룹입니다. 그룹은 ASCII로만 적히므로 `Impersonate-Group` 헤더에 그대로 실립니다. 역할 창이 이름이 만드는 그룹을 보여 줍니다.
  - **이 규칙 전에 저장된 역할**(0.7.8로 업그레이드할 때, 마이그레이션 25): 이름이 같은 그룹이 되는 역할들(글자 수가 같은 한글 이름은 서로 다른 그룹이라 이름을 지킵니다) 가운데 기본 역할, 없으면 가장 오래된 역할이 이름을 지킵니다. 나머지와 기본 역할의 그룹이 되는 사용자 정의 역할(`ADMIN`, ` read `, `PENDING`)은 `<이름>-renamed-<id>`로 이름이 바뀌고 클러스터에서 가졌던 것을 잃습니다. 그 역할의 부여는 지워지고(임시 부여는 되돌릴 역할로 돌아감), 그 역할로 돌아갈 임시 부여는 끝날 때 돌아갈 역할 없이 끝나며, 대기 중이거나 승인된 접근 요청은 종료됩니다(`role_renamed`). 부여가 바뀐 사람과 계정 등급이 그런 역할인 계정은 다시 로그인합니다. 계정 등급은 바뀐 이름의 역할로 남습니다. 다만 `Pending` 그룹의 역할(`PENDING`, `pending`)은 예외입니다. 이전 빌드는 이를 Pending으로 읽어 계정을 승인 대기로 두었으므로, 그 계정은 기본 `Pending`으로 옮겨지고(아직 없으면 그때 저장) 계속 승인을 기다립니다. 바뀐 것마다 `system` / `migration`이 남긴 감사 행이 있습니다(`admin.roles.update`, `user.cluster_role.unset`, `access.request.expire`, `user.role.update`, [감사 로그 계획](audit-log-plan.md) §5-2). 이름이 바뀐 역할이 아직 필요하면 다시 부여하세요. 새 이름은 이미 유일하므로 먼저 이름을 고칠 필요는 없습니다. 업그레이드 전에 바뀔 역할과 각 역할이 잃는 것을 보는 쿼리는 [시작하기](getting-started.md)의 "업그레이드"에 있습니다. 옛 이름으로 바뀐 역할을 적은 차트 설정은 아래와 같이 되고, auth-service는 시작할 때 그런 이름마다 설정과 함께 경고를 남깁니다(`a chart setting names a role not stored as written`).
    - `auth.oidc.roleMapping`, `auth.oidc.defaultRole`: 그 설정이 적용되는 사람의 로그인이 `oidc_role_missing`으로 실패합니다([OIDC](oidc.md) §6).
    - `auth.oidc.clusterGroupMapping`, OIDC 클러스터 그룹: 그 클러스터 부여만 로그에 경고를 남기고 건너뛰며, 로그인은 계속됩니다.
    - `auth.accessRequests.roles`: 기본 역할 이름을 대소문자만 달리 쓴 항목(`WRITE`)은 기본 역할(`Write`)을 뜻합니다. 기본 역할의 권한은 이름이 바뀐 사용자 정의 역할보다 넓을 수 있습니다. 그 밖의 옛 이름은 `Unknown role`로 거절됩니다.
    - `auth.impersonation.customRoles`: 차트는 이름이 만드는 그룹을 바인딩합니다. 그 이름의 역할이 바뀌었으면 바인딩은 그룹의 이름을 지킨 역할에 남거나, 어떤 역할에도 붙지 않습니다.
- **목록이 비었을 때 화면에 나오는 문구**는 다음과 같습니다.
  - 권한이 없으면(403): "볼 권한이 없습니다"(위쪽 배너 + 표)
  - 서버 오류나 응답 없음: "불러오지 못했습니다(서버 오류 503)"와 다시 시도
  - 클러스터에 그 CRD가 없으면(Gateway API·VPA): "설치되어 있지 않습니다"
    - k8s-service가 discovery로 확인해 빈 목록에 `X-Kubeast-Not-Installed` 헤더를 붙입니다. 역할과 상관없이 같은 답이고, 생성 버튼은 없습니다.
  - 그 종류가 클러스터가 제공하지 않는 Kubernetes 내장 API면(DRA·Admission Policy — 버전이 낮거나 API가 꺼짐): CRD 문구 대신 "API를 제공하지 않습니다"
  - 그 밖의 경우: "없습니다"
  - 없는 주소는 404 화면을 보여 줍니다.
- 회귀 확인용 스펙
  - `e2e/tests/rbac-matrix.spec.ts`(역할 × 동작 403/200 표)
  - `permission-ceiling.spec.ts`(남에게 자기 이상 못 줌, 자기보다 많이 가진 계정을 재설정 못 함, 더 넓은 전역 권한을 가진 계정을 관리 못 함)
  - `reader-ui-notices.spec.ts`(Read의 화면 안내)
  - `notices.spec.ts`(서버 오류·설치 안 됨·404·생성 버튼 can-i·권한 요청 안내)

## ☸️ Kubernetes 리소스 관리

| 도메인 | 리소스 |
| --- | --- |
| **Workloads** | Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob, HPA, VPA, PDB |
| **Network** | Service, Endpoint(1.33부터 폐기된 API — 객체 화면은 남기고, Service 상세·리소스 그래프·AI 서비스 점검은 EndpointSlice를 읽음), EndpointSlice, Ingress, IngressClass, NetworkPolicy |
| **Gateway API** | Gateway, GatewayClass, HTTPRoute, GRPCRoute, ReferenceGrant, BackendTLSPolicy, Policies(모든 구현체의 정책 한 화면 — `gateway.networking.k8s.io/policy` 라벨 CRD 자동 탐색 + Envoy Gateway·Istio 내장 + `gatewayApi.policyKinds`). 여섯 목록의 열·카드는 서버가 만든 한 줄(`internal/gatewayrow`)에서 오고 실시간 갱신도 같은 줄이며, 실시간 갱신은 여섯 종류 모두 클러스터가 제공하는 버전으로 받습니다. 상세 창도 같은 줄에 개체 메타데이터와 `kubectl describe`가 보여 주는 이벤트를 더해 읽고, 조건 배지는 kubectl 열처럼 조건의 상태(True·False·Unknown)를 그대로 보여 줍니다 |
| **Storage** | PV, PVC, StorageClass, VolumeAttachment |
| **Configuration** | ConfigMap, Secret, ResourceQuota, LimitRange, PriorityClass, RuntimeClass, Lease |
| **Security (RBAC)** | Role, ClusterRole, RoleBinding, ClusterRoleBinding, ServiceAccount · Policy Reports(`wgpolicyk8s.io` 보고서 모음, CRD 있을 때) |
| **Cluster** | Node, Namespace, Webhook Configuration(Mutating/Validating), Admission Policy(Validating/Mutating — `admissionregistration.k8s.io/v1`, 읽기 전용, API가 없으면 "API를 제공하지 않음"; `features.admissionPolicies.readOnly: true`면 공용 YAML 적용과 AI 쓰기 도구도 정책·바인딩 4종을 거부하므로 Git으로만 바꿀 수 있습니다) |
| **Custom Resources** | CRD 동적 탐색 및 인스턴스 편집. 인스턴스의 출력 열은 목록과 상세 창 모두 API 서버가 CRD 열로 만든 Table(읽은 버전, 서버 함수 하나)이고, 상세 창은 링크로도 열립니다(`detailApi=<group>/<version>/<plural>`). 고급 검색·Timeline·Helm 릴리스의 리소스·Policy Reports·대시보드의 Issues와 Optimization 창·Cluster Hygiene·Alerts inbox(kube-state-metrics 커스텀 리소스 상태 알림)·상세 창의 소유자와 스케일 대상 링크·HTTPRoute와 GRPCRoute의 parentRef·backendRef 링크(그룹과 Kind — CRD가 우선하는 버전으로)는 개체를 apiVersion과 함께 열고, 상세 창은 kubectl describe처럼 그룹과 Kind로 고릅니다: 전용 창의 그룹이 아닌 Kind를 CRD가 내면(두 그룹의 같은 Kind, Istio의 Gateway) 그 CRD의 커스텀 리소스로 엽니다. 상세 창은 spec·status 밖 필드(PolicyReport의 results·scope·summary)도 보여 주고, CRD 상세 창은 이벤트도 보여 줍니다 |

- **YAML 편집** (Monaco), **Pod Exec / 로그** (xterm.js, WebSocket)
  - 키보드: 터미널(Pod Exec, Node Shell)에서 Tab과 Esc는 셸로 가고, Ctrl+M(Mac은 Ctrl+Shift+M)을 누르면 Tab이 초점을 터미널 밖으로 옮깁니다(다시 누르면 셸로) — 터미널 아래 줄이 알려 줍니다. YAML 편집기에서 Tab은 들여쓰기이고 Monaco의 같은 키로 초점 이동으로 바뀌며, 편집 중에 편집기 아래 줄이 알려 줍니다. Edit 뒤 초점은 편집기로 가고, 저장했거나 바꿀 것이 없던 Apply 뒤에는 YAML을 다시 읽은 다음 Edit로, Cancel 뒤에는 바로 Edit로 가며, 실패했거나 보내지 않은 Apply 뒤에는 Apply에 남고, 고르거나 Esc로 닫은 목록은 초점을 그 단추로 돌려줍니다. YAML 탭의 Refresh는 YAML을 다시 읽는 동안에도 초점을 지킵니다. Pod 드로어의 로그 상자, 로그 파일·로그 검색 상자, Cluster View의 Logs 탭은 Tab 차례에 들어 있어 키로 스크롤됩니다.
- **목록 행은 키보드로 열립니다.** 드로어나 창을 여는 행은 Tab 차례를 받고 Enter나 Space로 열리며, 드로어를 닫으면 초점이 그 행으로 돌아갑니다(행이 없어졌으면 그 목록으로). 초점을 받은 표의 행은 칸의 글자를 이름으로 가져 화면 읽기 프로그램이 그 행을 읽습니다.
- **실시간 갱신** — WebSocket 멀티플렉서로 리소스 변경 스트리밍

### NetworkPolicy 보기와 연결 확인

Pod·워크로드 드로어에 "NetworkPolicy" 칸이 있습니다.

- 파드를 고르는 NetworkPolicy를 들어오는 연결·나가는 연결별로, 규칙이 허용하는 것과 함께 보여 줍니다.
- "연결 확인"은 다른 파드·워크로드·Service·IP 주소와의 연결 하나를 NetworkPolicy가 허용하는지 묻습니다.
- 답은 허용·거부·알 수 없음이고, 그렇게 정한 정책·규칙이나 규칙마다 맞지 않은 이유가 함께 나옵니다.
- Service는 뒤에 있는 파드의 포트로 확인합니다. 이름으로 된 대상 포트는 파드마다 찾습니다.
- 알 수 없음은 다음 둘 중 하나입니다.
  - 네트워크 플러그인이 정하는 경우: 파드 IP를 포함하는 `ipBlock`(Calico·kindnet은 적용하고 Cilium은 적용하지 않음), hostNetwork 파드
  - 규칙이 네임스페이스를 레이블로 고르는데, 권한이 없어 Kubeast가 그 레이블을 읽지 못한 경우
- 출발 쪽 나가기 정책이 클러스터 DNS를 허용하지 않으면, Service 이름이 풀리지 않는다고 알려 줍니다(IP로는 됩니다).
- Kubernetes NetworkPolicy만 평가합니다. 그 네임스페이스의 Cilium·Calico·network-policy-api 정책은 답에 들어가지 않는다고 따로 보여 줍니다.
- 모든 읽기는 로그인한 사람의 권한으로 하며, 네임스페이스가 정해진 사용자는 자기 네임스페이스 안의 연결만 확인할 수 있습니다.
- AI 도구 `network_policy_check`도 같은 답을 줍니다.
- 평가기(`services/pkg/netpol`)는 외부 의존이 없습니다. 시험에서 자동으로 만든 정책으로 np-guard/netpol-analyzer와 대조하고(`services/netpol-oracle`), e2e에서는 kind의 kindnet에서 실제 접속과 대조합니다.
- 대상 클러스터에 필요한 것은 [클러스터 요구사항 §7](cluster-requirements.md#7-있으면-보여-주는-api)에 있습니다.

### 최근 흐름 (Hubble)

클러스터에 `features.networkFlows`를 켜면 Pod·워크로드 드로어에 "최근 흐름" 칸도 생깁니다.

- 클러스터의 Hubble Relay가 본 그 파드·워크로드의 들어오고 나간 연결을 보여 줍니다.
  - 칸: 판정, 방향, 상대, 포트, 횟수, 마지막으로 본 시각, 막힌 이유 또는 판정한 정책
- 흐름 읽기는 감사 로그(`k8s.networkflows.query`)에 남으므로 "흐름 보기"를 눌러야 읽습니다.
  - 범위는 최근 5분·15분·1시간 중에서 고르고, 막힌 것만 볼 수도 있습니다.
- 한 줄은 연결 하나입니다. 응답 패킷은 그 연결에 합치고, 양쪽 노드에서 본 연결도 한 번만 나옵니다.
- 막힌 연결의 "왜?"를 누르면 위의 NetworkPolicy 연결 확인이 그 상대·포트·방향으로 열려, 막은 규칙을 알려 줍니다.
- Relay는 로그인한 사람의 권한으로 읽습니다. 읽는 길은 클러스터 API 서버의 서비스 프록시(`proxy`, 기본값)나 TLS 주소(`https://`)입니다.
  - 클러스터가 그 사람에게 Relay Service의 `services/proxy` create를 허용해야 합니다. `templates/impersonation-viewer-hubble.yaml`이 Read 그룹에 이 권한을 줍니다.
- 네임스페이스가 정해진 사용자에게는 자기 네임스페이스 밖의 상대가 네임스페이스와 주소로만 보이고, URL의 쿼리 문자열은 지웁니다.
- Microsoft Retina의 Hubble 컨트롤 플레인도 같은 Relay를 제공합니다. 그 흐름에는 파드 이름만 있어, Kubeast가 로그인한 사람의 권한으로 파드 목록을 읽어 워크로드를 붙입니다. Service로 가는 연결은 클라이언트에서 나간 곳에서 Service의 cluster IP로 보입니다.
- Calico에서는 흐름을 Whisker에서 읽고(같은 방식, 로그인한 사람의 신원), Calico가 합쳐서 줍니다. 수는 패킷이고, 파드에는 Calico가 함께 나타내는 같은 ReplicaSet·Job 파드들의 흐름이 보입니다.
- AI 도구 `network_flows`도 같은 연결을 읽고, 막힌 연결이면 `network_policy_check`로 이어 보라고 알려 줍니다.
- 대상 클러스터에 필요한 것은 [클러스터 요구사항 §16](cluster-requirements.md#16-hubble-relay-네트워크-흐름)에 있습니다.

### 네트워크 차단 (Hubble 지표)

클러스터의 Prometheus에 Hubble 차단 지표가 있으면 Pod·워크로드 드로어에 "네트워크 차단" 칸이 생깁니다.

- Hubble 에이전트가 센 그 파드·워크로드의 차단을 보여 줍니다. 범위는 최근 15분·1시간·6시간·1일 중에서 고릅니다.
  - 들어옴·나감 합계와, 상대별 차단 수·사유
- 하나는 막힌 패킷 하나입니다. 거부된 연결이 다시 시도하면 여러 번 셉니다.
- `POLICY_DENIED` 줄의 "왜?"를 누르면 NetworkPolicy 연결 확인이 그 상대·방향으로 열려 규칙을 알려 줍니다.
- 드로어 그래프처럼 바로 읽고 감사 로그에는 남기지 않습니다. 다른 지표와 같은 길로, 로그인한 사람의 권한으로 클러스터의 Prometheus를 읽습니다.
- Prometheus나 지표가 없으면 칸이 나오지 않습니다. 지표에 파드·워크로드 레이블이 없으면 그렇다고 알려 줍니다.
- 지표에 파드 레이블이 없으면 파드는 그 워크로드의 차단 수를 보여 주고, 그렇다고 알려 줍니다.
- 네임스페이스가 정해진 사용자에게는 자기 네임스페이스 밖의 상대가 네임스페이스로만 보입니다.
- AI 도구 `network_drops`도 같은 수를 읽습니다.
- 대상 클러스터에 필요한 것은 [클러스터 요구사항 §17](cluster-requirements.md#17-hubble-지표-네트워크-차단)에 있습니다.

### 상위 통신 (Network Flow Monitor)

EKS 클러스터에 `features.networkFlowMonitor`를 켜면 Pod·워크로드 드로어에 "상위 통신" 칸이 생깁니다. EKS 콘솔의 흐름 표와 같은 내용입니다.

- 클러스터의 Amazon CloudWatch Network Flow Monitor 모니터에서, 그 파드·워크로드가 최근 15분·1시간·2시간 동안 가장 많이 주고받은 상대를 보여 줍니다. 상대·포트·값·가용 영역·구분이 나옵니다.
  - 보기: 클러스터 안(같은 영역·영역 간), AWS 서비스(Amazon S3·DynamoDB), AWS 밖(인터넷 또는 온프레미스)
  - 순위 기준: 전송량, 재전송, 재전송 시간 초과
  - 워크로드는 그중 어느 파드였는지도 보여 줍니다.
- AWS에 묻고 감사 로그(`k8s.networkflows.query`, `provider: nfm`)에 남으므로 "상위 통신 보기"를 눌러야 읽습니다.
- Kubeast가 자기 AWS 신원으로 읽으므로, 사용자가 그 네임스페이스의 파드를 볼 수 있어야 합니다. 파드를 볼 수 없는 네임스페이스의 상대는 네임스페이스와 주소만 보입니다.
- 양쪽 끝에서 잰 연결(노드마다 에이전트가 잰 것을 보냄)은 연결을 연 쪽에서 잰 한 줄로 보여 줍니다. 포트가 없는 줄은 연 쪽 줄이 응답에 없는 연결의 받은 쪽이며, 그 끝의 Service cluster IP는 Service 이름으로 보여 줍니다.
- AI 도구 `network_top_flows`도 같은 줄을 읽습니다.
- 클러스터와 AWS에 필요한 것은 [클러스터 요구사항 §19](cluster-requirements.md#19-network-flow-monitor-상위-통신-eks)에 있습니다.

### Resource Graph의 통신 선 (Hubble)

클러스터에 최근 흐름이나 Hubble 지표가 있으면 Resource Graph 머리줄에 전환이 생깁니다: **구조**(지금까지처럼 오브젝트와 그 관계), **통신**(고른 네임스페이스의 워크로드 사이에 누가 누구와 통신하는지), **둘 다**.

- 켜기 전에는 읽지 않고, 켤 때와 새로 고칠 때만 한 번 읽습니다.
- 출처는 두 가지입니다.
  - **최근 흐름**: 고른 네임스페이스 전체를 Hubble Relay에서 한 번에 읽습니다. 드로어처럼 감사 로그에 남습니다(`k8s.networkflows.query`, `graph: true`와 네임스페이스 목록). 최근 15분, 흐름 최대 `features.networkFlows.graphMaxFlows`개(2,000)입니다.
  - **지표 1시간·24시간**: 클러스터 Prometheus의 Hubble TCP 지표(연 연결, `flag="SYN"`)와 차단 지표입니다. 드로어의 차단처럼 감사 로그에 남기지 않습니다. DNS 같은 UDP 통신은 세지 않습니다.
  - 지표가 파드만 나타내고 차단의 한쪽만 이름을 붙이면(remote context를 끈 Microsoft Retina는 그 차단을 본 노드의 파드만 나타냄), 다른 쪽은 파드 밖이 아니라 "지표에 이름이 없는 상대" 상자로 그리고 상태 줄에 그 까닭을 적습니다. 양쪽 끝 모두 파드 이름이 없는 차단은 어느 네임스페이스에도 넣을 수 없어 그 수를 상태 줄에 알립니다.
- 선은 연결을 연 워크로드에서 닿은 워크로드로 갑니다. 허용은 초록, 차단은 빨강, 둘 다면 주황입니다. 많이 쓰일수록 굵고, 숫자는 흐름 수(최근 흐름) 또는 연결 수·차단된 패킷 수(지표)입니다.
- 선은 상자를 피해 직각으로 돌아가고, 숫자는 아무것도 가리지 않는 자리에 놓입니다. 상자나 선에 마우스를 올리면 그 선만 밝게 남고 나머지는 흐려져 끝까지 따라갈 수 있습니다. 드로어를 연 상자는 열려 있는 동안 그 선이 밝게 남습니다. 통신 보기에서는 받는 상자에 선들이 가는 포트와 그 수를 줄마다 적고, 선은 자기 포트 줄로 들어갑니다(Hubble UI 서비스 맵과 같은 방식). 많이 쓰인 포트 6개만 줄을 갖고 나머지는 마지막 `+n` 줄에 모입니다. 둘 다 보기에서는 선의 숫자를 포트부터 적습니다(`80 · 1.0k`, `UDP 53 · 420`). 선이 보이는 동안 상자는 배치된 자리에 고정됩니다.
- 그래프에 없는 상대(다른 네임스페이스, 클러스터의 파드 밖, 필터로 숨긴 종류)는 점선 상자로 그립니다. 드로어가 있는 상대는 누르면 열립니다.
- 선을 누르면 오른쪽에 자세한 내용이 나옵니다: 포트, 차단 사유, 막은 정책, (최근 흐름이면) 최근 연결. 차단된 선의 "왜?"는 NetworkPolicy 연결 확인을 열고, 각 끝의 드로어에서 최근 흐름을 볼 수 있습니다. 키보드 포커스가 있는 선에서 Enter를 눌러도 열리고, 포커스는 그 제목으로 옮겨 갑니다. Escape나 X로 닫으면 포커스가 선으로 돌아갑니다.
- 통신 보기는 워크로드를 선을 따라 왼쪽에서 오른쪽으로 놓습니다. 둘 다 보기는 구조 배치를 그대로 두고 선을 위에 그립니다.
- 위쪽 상자가 무엇을 읽었고 무엇이 빠졌는지 알려 줍니다: Relay가 돌려준 최근 흐름만이라는 것, 없는 지표, 네임스페이스가 정해진 사용자의 범위 밖 상대(네임스페이스만).
- 볼 수 있는 사람: `resource.networkflow.read`와, 출처에 필요한 권한(§16의 Relay 권한 또는 Prometheus).
- 대상 클러스터에 필요한 것은 [클러스터 요구사항 §18](cluster-requirements.md#18-resource-graph-통신-선)에 있습니다.

## ⎈ Helm 릴리스 관리

- 릴리스 목록 / 상세 / 히스토리 / values / 매니페스트 / 리소스 보기
- **Rollback · Upgrade · Uninstall · Test** (모두 dry-run 미리보기 + 확인 후 실행)
- `resource.secret.reveal`이 없으면 values는 가려져 보입니다. `<REDACTED:…>`로 보이는 값은 그 줄을 그대로 두면 유지되고 미리보기가 어느 값인지 말해 줍니다. 그 자리에 새 값을 쓰면 바뀌고, 줄을 지우면 사라집니다. 미리보기는 이 자리들도 말해 줍니다. 보낸 글만 보고 숨겨진 값과 비교하지 않으므로, 쓴 값이 맞았는지는 알려 주지 않습니다. 다른 자리의 가림 글자는 대신할 값이 없어 그 자리를 말하며 거절합니다. 목록 항목은 같은 글로 보인 항목과 짝이 되므로 항목을 지우거나 옮겨도 값은 자기 항목을 따라가고, 한 항목의 다른 칸은 그 자리에서 고칠 수 있습니다. 같은 글의 항목은 모두 남아 있어야 합니다. 아니면 어느 값인지 말할 수 없어 그 자리를 말하며 거절합니다. 가림이 숨기지 못하는 것이 하나 있습니다. 숨긴 값의 체크섬을 렌더하는 차트입니다(값이 바뀌면 Deployment를 다시 띄우는 annotation). 체크섬은 매니페스트와 Deployment를 읽는 사람에게 보이고, 미리보기에서도 맞는 값과 틀린 값이 다르게 나옵니다([보안과 감사](security-audit.md#가린-helm-values가-숨기지-못하는-것) 참고)
- 보내는 values가 보이는 values와 다르면 미리보기에서 적용할 수 있습니다. 매니페스트에 차이가 보이지 않을 때도 그렇습니다(`resource.secret.reveal` 없이 Secret에만 들어가는 값, 훅에서만 쓰는 값, 차트가 쓰지 않는 값). 미리보기가 그렇다고 말해 줍니다. 주석이나 띄어쓰기만 다른 것은 변경이 아닙니다

## 🎮 GPU & DRA (Dynamic Resource Allocation)

- NVIDIA·AMD·Intel GPU를 세는 GPU 노드 / Pod / 사용률 대시보드(노드·Pod마다 제조사), NVIDIA GPU 메트릭
- DeviceClass, ResourceClaim, ResourceClaimTemplate, ResourceSlice 관리

## 📊 관측성 (Observability)

- **Topology View** — 클러스터 리소스 관계 시각화 (React Flow / dagre / elkjs)
- **Dependency Graph** — 워크로드 간 의존성 그래프
- **Monitoring** — Prometheus 시계열 차트, 이상 감지, 상관 분석, GPU 심층 메트릭 (대상 클러스터에 있어야 하는 Prometheus·지표는 [docs/ko/cluster-requirements.md §3](cluster-requirements.md#3-prometheus))
- **Node Shell** — 웹 기반 노드 터미널. 설정(켜기·이미지)은 이 브라우저의 것으로 Account 화면에 있습니다
- **Node drain** — 노드를 cordon하고 Eviction API로 파드를 축출합니다(PodDisruptionBudget을 지키고 강제 삭제는 하지 않으며, 길어야 5분). 진행은 데이터베이스(`node_drains`)에 두므로 k8s-service가 여러 대여도 어느 서버든 드레인 창에 답합니다. 드레인을 맡은 서버가 5초마다 살아 있음을 적고, 20초 동안 적지 못한 드레인(서버가 강제로 끝났거나 DB에 닿지 못함)은 **중단됨**으로 보입니다. 그 20초 동안 자기도 DB에 닿아 있던 서버만 그렇게 판단하므로, DB 자체가 멈춘 경우(파드가 다른 노드로 옮겨짐)에는 아무 드레인도 중단되지 않습니다. 15초 동안 살아 있음을 적지 못한 서버는 적을 수 있을 때까지 축출을 멈췄다가 이어 가고, 그 사이 중단됨으로 적혔으면 드레인을 멈춥니다. 정상 종료하는 서버는 자기 드레인을 바로 중단됨으로 적고 새 드레인에는 503으로 답합니다. 창은 클러스터에서 아직 cordon 상태인 노드를 보여 주고 **다시 시작**을 내놓습니다 — 같은 라우트와 감사 기록으로 새 드레인을 시작합니다. 중단됨으로 적은 서버가 그 드레인의 끝 감사 행을 남기고, 끝난 줄은 하루 뒤 지웁니다
- **로그 파일** — 로그를 파일로 쓰는 앱의 컨테이너 안 로그를 허용된 경로에서만 읽고 따라가기(고정 `tail`, 기본 off, [자세히](operations.md#컨테이너-안-로그-파일-log-files))
- **로그 검색** — 재시작·삭제된 파드의 로그까지 Loki에서 텍스트·기간으로 찾기, 클러스터 RBAC(`pods/log`) 기준(기본 off, [자세히](operations.md#로그-검색-loki))
- **Advanced Search** — 표현식 기반 전역 리소스 탐색. 고른 리소스마다 나눠 받아 화면 설정 "Max items per resource"(최대 10,000)에서 멈추고, 멈추면 알려 줍니다. 네임스페이스를 고르면 좁혀집니다. 두 API 그룹이 같은 이름으로 내는 리소스(core와 events.k8s.io의 Event)는 따로 고르고 따로 읽습니다. 실패한 종류는 새로고침마다 다시 읽고 매번 알리며, 중간에 실패한 목록은 몇 개를 읽었는지 알려 줍니다

## 🔐 인증 · 감사

- JWT 기반 자체 인증(JWKS) — 조직(Organization) / 팀(Team) / 사용자 계층
- **API 키** — 스크립트·CI용 자격 증명(Settings → API keys). 키는 짧은 액세스 토큰으로 교환해 쓰고, 클러스터 범위·역할 상한·만료가 있으며, 발급자의 권한을 넘지 못합니다([API 키](security-audit.md#api-키-자동화))
- **감사 로그** — 모든 쓰기 작업 + 민감 조회(Secret 열람, Node Shell, 컨테이너 로그 파일 열람, 로그 검색, Helm 변경 등)를
  기록하고, 성공과 실패를 모두 추적합니다
- **클러스터 위생 점검** — Pod Security Standards, 이미지 태그, 리소스, Namespace 정책, RBAC, TLS 만료를 보는 사람의 권한으로 읽어 한 장에 모읍니다.
  CSV/JSON으로 내보내고 클러스터별로 월간 서명을 남길 수 있습니다(Cluster → Cluster Hygiene, [자세히](operations.md#클러스터-위생-점검-cluster-hygiene)).
- **AI 사용량** — 채팅 턴과 Optimization의 AI 설명마다 남는 `ai.chat.complete` 감사 행(제공자가 보낸 토큰 수를 턴 단위로 합산)을 사용자·모델·클러스터별로 집계합니다(Admin → AI Usage). 알림 조사(`ai.investigation.run`)는 채팅 행에 더하지 않고 "알림 조사" 표시가 붙은 따로 된 행으로 세며(사용자 기준이면 조사기 `kubeast:investigator` 한 행), 합계에는 넣되 채팅과 조사를 나눠 보입니다. 출처마다 토큰이 많은 500개 그룹까지 목록에 두고, 합계는 모든 그룹을 세며, 목록이 잘리면 표 아래에 그렇게 말합니다.
  - 한도는 없고, 누가 얼마나 썼는지 보여 줍니다. 제공자가 usage를 보내지 않은 호출은 합계에서 빼고 건수로 따로 표시합니다.
  - 입력 토큰 옆의 **캐시 적중**은 제공자가 캐시에서 내준 입력 토큰(Anthropic `cache_read_input_tokens`, OpenAI `prompt_tokens_details.cached_tokens`)과 그 비율입니다.
  - 입력 토큰 칸의 툴팁은 ai-service가 실제로 보낸 프롬프트의 평균 크기(시스템·도구 정의·이력·메시지의 JSON 문자 수, `prompt_chars`)입니다.
    제공자 집계와 상관없이 이력 창·요약·도구 설명을 바꾼 효과를 보는 지표입니다.
  - 같은 행의 합계로 **채팅 토큰 예산**을 걸 수 있습니다(기본 0 = 끔).
    - `ai.chat.budget.sessionTokens` — 세션 누적
    - `ai.chat.budget.userDailyTokens` — 사용자별 UTC 하루 누적
    - 예산을 넘으면 그 턴은 모델을 호출하지 않고 거부되며, 채팅에 안내가 뜨고 `ai.chat.budget_exceeded`로 감사 로그에 남습니다. 사용량 기준은 이 화면과 같습니다.
    - 예산은 턴을 시작할 때 확인하고 모델 호출 사이에는 확인하지 않습니다. 예산 안에서 시작한 턴은 모델 호출 `ai.chat.maxSteps`번까지 끝까지 가고 그다음 턴이 거부되므로, 한 턴의 토큰만큼 예산을 넘을 수 있습니다.
    - Optimization AI 설명도 사용자 하루 예산을 넘으면 관측 표만 보여 주고 모델은 부르지 않습니다.
  - 모델 공급자가 요청을 거절하면 채팅·플로팅·Optimization이 그 이유를 **종류별로** 화면 언어로 알려 주고, 공급자 이름과 원문(마스킹)도 함께 보여 줍니다(`app/services/ai/model_errors.py`).
    - 크레딧·한도 소진(OpenAI `insufficient_quota`, Claude API `billing_error`·지출 한도, Gemini 402)
    - 너무 잦은 요청(429)
    - 키·토큰 거부(401·403)
    - 공급자 과부하·장애(5xx·529·시간 초과)
    - 구독 사용량 한도(풀리는 시각과 함께)
- **i18n** — 한국어 · 영어. Kubernetes 리소스 종류(`StatefulSet`, `ConfigMap`, `Namespace` …)와 화면 이름(사이드바 항목·페이지 제목)은 두 언어 모두 영어로, 동사·설명·안내문만 번역합니다(예: "StatefulSet 생성", "전체 Namespace")
