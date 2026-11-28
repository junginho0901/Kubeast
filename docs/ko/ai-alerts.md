[English](../ai-alerts.md) | **한국어**

# AI·알림

## AI 에이전트 연결 (MCP 서버)

Claude Code나 Cursor 같은 AI 에이전트에 클러스터를 보여 주려면 보통 kubeconfig를 에이전트에 넘겨 줍니다. 그러면 다음 문제가 생깁니다.

- 누가 무엇을 했는지 감사에 남지 않습니다.
- 에이전트가 사람보다 많은 권한을 갖게 됩니다.
- Secret 값이 그대로 모델로 넘어갑니다.

Kubeast의 MCP 서버(`/api/v1/ai/mcp`, [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports))가 그 역할을 대신합니다.

- 에이전트는 **API 키 하나**로 연결하고, 채팅과 같은 **읽기 도구**를 **그 사람의 권한으로만**(클러스터별 역할, impersonation) 씁니다.
- 결과는 모델로 가기 전에 마스킹합니다(Secret 값은 항상 제거).
- `ai.redaction.pii`를 켜면 메일 주소는 `<EMAIL_1>`(한 글 안에서 같은 주소는 같은 번호), 전화번호·주민등록번호·카드 번호는 `<REDACTED:phone>`·`<REDACTED:rrn>`·`<REDACTED:card>`로 보입니다. `ai.redaction.numbered`도 켜면(기본 끔) 넷 다 종류와 번호로 보이고(`<EMAIL_1>`, `<PHONE_1>`), 한 호출 안에서 같은 값은 같은 번호입니다. 사람 이름·주소처럼 정해진 모양이 없는 글은 가리지 못하므로 수집하는 곳(앱 로그·수집기의 속성)에서 빼야 합니다.
- 호출마다 감사 로그 `ai.mcp.call`을 남기며, 감사 행을 쓰지 못하면 호출을 거부합니다.
- 쓰기 도구는 기본으로 없으며, 운영자가 `mcp.writeTools`로 켜면 역할 상한이 Write인 키에만 열립니다.

```bash
# Settings → API keys에서 키를 발급한 뒤(클러스터·역할 상한 지정), 에이전트에 등록
claude mcp add --transport http kubeast https://console.example.com/api/v1/ai/mcp \
  --header "Authorization: Bearer $KUBEAST_API_KEY"
```

Cursor는 `~/.cursor/mcp.json`(프로젝트라면 `.cursor/mcp.json`)에 서버를 적습니다.

```json
{
  "mcpServers": {
    "kubeast": {
      "url": "https://console.example.com/api/v1/ai/mcp",
      "headers": { "Authorization": "Bearer <your Kubeast API key>" }
    }
  }
}
```

그 파일에 키가 들어가므로 함께 쓰는 저장소에는 넣지 마세요. Kubeast는 키를 `Authorization` 헤더로만 받습니다. MCP 클라이언트용 OAuth 로그인이 없으므로, 401 뒤에 클라이언트가 로그인을 권하면 키가 틀렸거나 빠진 것입니다.

- 켜기: `mcp.enabled: true`(컴포즈는 `MCP_ENABLED`). 기본은 꺼져 있고, 꺼져 있으면 경로 자체가 없습니다.
- 권한: 그 클러스터에 대한 `ai.mcp.use`(시스템 Read·Write 역할에 포함, Admin은 모든 권한)와 쓰려는 도구의 `ai.tool.<이름>`이 필요합니다.
  - Read는 읽기 도구 53종만, Write는 전부와 쓰기 미리보기 `k8s_diff`를 쓸 수 있습니다.
  - `hygiene`과 `hygiene_history`는 그 클러스터의 보고서를 읽을 수 있는 사람에게만 보입니다. 그 클러스터의 Admin 부여(`resource.hygiene.scan`)나 `admin.hygiene.read`입니다.
  - 다른 Admin 읽기 도구(`audit_search`, `nodes_*`, `access_review`, `ai_usage`, `access_requests`, `audit_integrity`, `investigations`, `ai_models`, `session_recordings`)는 그 화면의 `admin.*` 권한을 가진 사람에게만 보입니다.
  - `list_clusters`가 연결한 사람이 쓸 수 있는 클러스터와 도구를 알려 줍니다.
  - 나머지 도구는 `cluster` 인자가 필수이며 기본 클러스터로 대신하지 않습니다.
- 인증: `Authorization: Bearer` 헤더에 API 키(`kbk_…`)나 액세스 토큰을 넣습니다.
  - 서버는 키를 수명이 짧은 토큰으로 교환해 쓰고(교환도 감사에 남음), 키를 폐기하면 다음 호출부터 거부합니다.
  - 세션을 두지 않으므로(stateless) 요청마다 검사하고, 복제본을 여러 개 띄워도 됩니다.
- 감사: `ai.mcp.call`의 `after`에 도구, 클러스터, 마스킹 통계, 자격 증명(`credential.akid` = 키 id), 클라이언트(User-Agent), `write`(쓰기 도구 여부)가 남습니다. 권한 밖 호출도 `failure`로 남습니다.
- 쓰기 도구(`mcp.writeTools: true`, 컴포즈는 `MCP_WRITE_TOOLS`, 기본 꺼짐): 채팅의 쓰기 도구 14개(apply·create·delete·patch·annotate·label·scale·rollout·exec·cordon·CronJob 일시 정지와 지금 실행 …)가 **역할 상한이 Write인 키**에 함께 열립니다.
  - Pod exec와 rollout undo는 화면 권한(`resource.pod.exec`·`resource.workload.rollback`)도 있어야 합니다. 상한이 Write면 이 권한이 없으므로 exec를 내주지 않고, 부르면 권한 이름을 대며 거절합니다. 상한과 주인이 이 권한을 가진 키는 둘 다 실행합니다. 다른 호출도 그 화면이 묻는 권한, 곧 호출이 가리키는 kind의 `resource.<kind>.<verb>`가 있어야 합니다([기능](features.md)).
  - 채팅의 승인 카드(`ai.writeApproval`)는 MCP에 없습니다.
  - 그 사람이 그 클러스터에서 할 수 있는 범위 안에서만 실행됩니다. 영구 역할이나 [접근 요청](configuration.md)(`accessRequests`)으로 받은 임시 역할이 그 범위입니다.
  - 호출마다 `write: true`와 시킨 내용(명령, patch·매니페스트의 길이와 가린 앞부분)이 비밀값을 가린 채 감사에 남습니다.
  - 도구 어노테이션(`destructiveHint`)을 실제 동작대로 붙이므로 Claude Code 같은 클라이언트는 호출 전에 사용자에게 확인을 띄웁니다.
  - Argo CD가 관리하는 객체는 가드 모드를 따릅니다. `block`이면 거부하고(“Git에서 바꾸세요”), `warn`이면 실행한 뒤 결과 첫 줄에 경고를 붙입니다.
  - 권한이 모자라면 에이전트가 `request_access` 도구로 직접 접근 요청을 내고(관리자가 승인하면 1분 안에 반영), 다시 시도합니다.

## 알림 → AI 조사 (Alertmanager·Grafana)

알림이 울리면 Kubeast가 **읽기 도구만으로 1차 조사를 해 두고** 보고서를 남깁니다. 쓰기는 하지 않으며, 고치는 일은 사람이 보고서를 보고 합니다.
기본은 꺼져 있습니다(`features.alertInvestigation.enabled`). 켜려면 `auth.impersonation.enabled`와 `ai.enabled`도 켜야 하며, 그렇지 않으면 차트 렌더가 실패합니다.

- **받는 곳**: Alertmanager 웹훅 수신자를 `POST <Kubeast 주소>/api/v1/alerts/webhook?cluster=<클러스터 ID>`로 지정합니다.
  - `http_config.authorization`에 Bearer `ALERT_WEBHOOK_TOKEN`(kubeast-secrets에 있으며 차트가 생성)을 넣습니다.
  - 형식은 Alertmanager v4를 그대로 씁니다.
  - Grafana 알림이면 웹훅 연락처에 같은 URL과 Authorization 헤더(Bearer, 토큰)를 넣습니다. Grafana 13의 웹훅 본문도 읽는 필드가 같아 그대로 받습니다.
  - 토큰이 틀리면 401, 모르는 클러스터이거나 기능이 꺼져 있으면 404를 돌려줍니다.
- **거르기**: `firing`이고 `severity` 라벨이 `severities`(기본 critical·warning)에 있는 알림만 받습니다.
  - 클러스터와 fingerprint가 같은 알림이 `dedupeHours`(24) 안에 다시 오면 `repeat_count`만 올립니다(Alertmanager는 4시간마다 다시 보냅니다).
  - 시간당 `maxPerHour`(6)나 하루 `dailyTokenBudget`(200,000 토큰, UTC 기준)을 넘으면 `skipped`로 남깁니다. 둘 다 웹훅이 시작한 조사만 셉니다. 받은편지함에서 사람이 요청한 조사(아래 "지금 조사")는 따로 `manualDailyTokenBudget`을 씁니다. 조사 한 번은 측정해 보니 약 6만 토큰이었습니다(dev 설치 657번). 200,000이면 하루 약 3번이고(아래 `evidenceCheck`나 `ledger`를 켜면 그 지시가 모델 호출마다 같이 가고 보고서를 한 번 더 받을 수 있어 더 적습니다), 0은 한도 없음입니다.
  - ai-service 복제본이 여럿이어도 시간당 한도는 지켜집니다. 여러 복제본에 동시에 온 알림이 개수 세기와 행 쓰기를 하나씩 차례로 하므로(PostgreSQL 트랜잭션 잠금) 한 시간에 `maxPerHour`보다 하나 더 들어가는 일이 없습니다.
  - `automatic: false`이면 웹훅이 조사를 시작하지 않고 알림은 전부 받은편지함에 저장합니다(`automatic_off`로 셈). 그 알림도 사람이 조사를 요청할 수 있습니다. `enabled: false`는 받은편지함까지 끕니다.
  - 웹훅 한 통에서 새 조사는 100개까지 시작합니다. 넘친 알림도 알림함에는 저장하고 `skipped`("investigation cap")로 남기며, 최근 조사에 접힌 알림·해결 알림·걸러진 알림은 자리를 쓰지 않습니다. Alertmanager가 그 묶음을 다시 보내면 조사한 알림은 접히고 다음 알림이 조사됩니다.
  - `dedupeHours` 안에 다시 건너뛴 알림은 새 행 대신 그 건너뜀 행에 접힙니다(반복 수, 마지막으로 본 시각, 마지막 이유).
  - 같은 알림이 같은 순간에 여러 번 와도(Alertmanager HA 쌍, ai-service 파드 둘) 그 알림의 알림함 행 잠금 아래에서 하나씩 정하므로 조사는 하나만 걸리고 나머지는 거기에 접힙니다.
  - 모델 공급자가 **크레딧·키 문제로 거절**하면 그 건은 `failed`("provider refused (credit)…")가 됩니다.
    그 뒤 `providerPauseMinutes`(30분, 0 = 끔) 동안 들어오는 알림과 대기 중이던 알림은 `skipped`("paused: …until …")로 두어, 막힌 공급자를 알림마다 다시 부르지 않습니다.
    구독의 사용량 한도라면 한도가 풀리는 시각까지 멈춥니다.
  - 요청 한도 초과(429)나 장애는 일시적이므로 멈추지 않습니다.
  - 웹훅 응답 `{accepted, duplicate, filtered, skipped, capped, resolved, automatic_off, stored}`은 바로 돌아옵니다. `capped`는 그 통의 새 조사 100개를 넘친 알림 수이고, 알림 하나는 일곱 가지 중 하나에만 듭니다.
- **조사**: 작업자 하나가 대기열의 알림을 하나씩 처리하며, 복제본이 여럿이어도 한 번만 처리합니다.
  - 시작하기 전에 한 번 더 봅니다. 그 사이 그 종류(자동·요청)가 꺼졌거나, 제공자 일시 정지가 시작됐거나, 앞서 돈 조사들이 그 종류의 하루 한도를 다 썼으면 시작하지 않고 `skipped`로 남깁니다. 조사는 끝나야 한도에 들어가므로, 한도는 그것을 넘기는 한 번(복제본마다)까지만 넘칩니다.
  - 모델을 부른 뒤 실패한 조사도 그때까지 쓴 토큰을 조사 행과 감사 행에 남깁니다(API 키일 때. Claude Code는 한 턴이 끝날 때만 사용량을 알려 줍니다).
  - `ai.redaction.pii`와 `ai.redaction.numbered`를 켜면 한 조사의 알림과 도구 결과는 그 조사 동안만 메모리에 두는 표 하나로 개인 값에 번호를 붙입니다. 같은 주소는 알림 라벨에서도 로그 줄마다도 같은 번호라 모델이 값을 읽지 않고도 둘을 이을 수 있습니다. 새 값은 알림이나 도구 결과(앞서 낸 보고서를 읽은 결과 등)에 이미 있는 번호보다 큰 번호를 받으므로 한 번호가 두 사람을 가리키는 일은 없고, 같은 값도 다른 조사에서는 다른 번호를 받습니다. 보고서와 감사 행에는 자리표시자가 그대로 남습니다.
  - auth-service가 그 클러스터용 **조사 전용 토큰**을 10분짜리로 발급합니다.
    - 권한은 읽기 도구 53개, 목록·상세가 묻는 `resource.objects.read`, 로그 저장소 검색이 확인하는 `resource.pod.read`입니다. Helm·정책 보고·비용·로그 파일·NetworkPolicy·네트워크 흐름·네트워크 차단·상위 통신 도구는 이 권한이 없어 조사에는 보이지 않습니다.
    - `features.alertInvestigation.networkPolicy`를 켜면(기본은 꺼짐) `resource.networkpolicy.read`도 들어가 조사에 `network_policy_check`와 `network_policy_effective`가 보이고, 시간 초과·거절·끊긴 호출은 어느 한쪽 탓으로 돌리기 전에 NetworkPolicy가 허용하는지 이것으로 확인하라는 줄이 프롬프트에 들어갑니다. 아래 ClusterRole은 이미 NetworkPolicy를 읽으며, 그 밖에 바뀌는 것은 없습니다.
    - 알림에 `namespace` 라벨이 있으면 그 Namespace로 한정합니다.
    - auth-service에서 열리는 경로는 하나입니다. 도구 `clusters_list`가 읽는 클러스터 목록이고, 그 클러스터의 행만 답합니다. 다른 경로는 403을 답하고, `features.alertInvestigation.enabled`가 꺼지면 이 경로도 멈춥니다.
    - 클러스터에는 사용자·그룹 `kubeast:investigator`로 요청합니다. 이 신원은 Secret·exec·쓰기 권한이 없는 읽기 전용 ClusterRole입니다(`templates/impersonation-investigator.yaml`).
  - 조사에서 CRD(Kyverno PolicyReport, Argo Rollout, KEDA ScaledObject 등)도 읽게 하려면 `extraRules`에 읽기 규칙을 추가하세요. 동사는 get, list, watch만 쓸 수 있고, `apiGroups "*"`, Secret, exec, 프록시, 토큰, 와일드카드 자원은 렌더 단계에서 거부합니다.
  - 추가한 규칙은 알림을 보내는 모든 클러스터에 다시 적용하세요(`scripts/render-target-rbac.sh`).
  - 모델은 `model`(ModelConfig 이름), 없으면 알림 조사에 고른 모델([기능](features.md)의 "어느 모델이 무엇에 답하는지"), 그것도 없으면 기본 모델을 씁니다. "지금 조사"는 거기에 고른 모델을, 없으면 웹훅 조사와 같은 모델을 씁니다. 어려운 문제의 원인을 찾는 일은 더 강한 모델이 더 잘하고, 더 강한 모델은 더 느리고 더 비쌉니다.
    - 모델을 골라도 한도는 그대로입니다. `dailyTokenBudget`과 `manualDailyTokenBudget`은 어느 모델이 답하든 돈이 아니라 토큰을 셉니다. 더 비싼 모델에서는 같은 한도가 돈이 더 들고, 조사 한 번에 토큰을 더 쓰는 모델은 하루에 조사를 더 적게 합니다. 비용이 걱정되면 모델을 고를 때 한도를 같이 낮추세요. `timeoutSeconds`는 느린 모델에도 똑같이 걸려서 그때까지 끝나지 않은 조사는 `failed`가 됩니다. 그런 일이 있으면 모델을 고를 때 같이 늘리세요.
    - 두 가지 조사가 같은 모델을 쓰는 동안에는 어느 쪽이 거부됐든 제공자 일시 정지가 둘 다 멈춥니다. "지금 조사"에 따로 고른 모델이 있는 동안에는 거부된 쪽만 멈춥니다.
  - 모델 호출은 `maxSteps`(8)번까지(`evidenceCheck`나 `ledger`가 보고서를 한 번 더 받으면 한 번 더, 아래), 전체 시간은 `timeoutSeconds`(300)까지입니다. 마지막 호출은 도구를 부르지 못하므로 답이 돌아옵니다. 도구 없이 보내고, 공급자 `anthropic`이면 같은 도구를 `tool_choice` `none`과 함께 보냅니다.
  - `ai.ruleCards.investigations`가 켜져 있으면(기본 켬) 첫 입력에 알림 이름과 라벨로 고른 규칙 카드가 최대 두 장 더 들어갑니다(목록에 있는 알림 이름이 먼저, 그다음 라벨 값의 `OOMKilled` 같은 이유). 카드는 그 고장의 원인을 자주 찾아내는 확인 순서와 각 확인에 쓸 도구이며, 조사에 주어진 도구만 적힙니다. `ai.ruleCards.symptoms`도 켜면 낱말로 나눈 알림 이름, 설명하는 라벨(`reason`·`condition` 등), `summary`·`description`·`message`에서 증상도 찾습니다. 알림 이름과 라벨이 먼저입니다. 알림은 카드를 고르기만 하고 알림의 글은 카드에 들어가지 않으며, 모델 걸음이나 도구 호출을 쓰지 않습니다. 카드와 직접 더하는 법은 `ai.ruleCards`에 있습니다([기능](features.md)).
  - 알림의 라벨·주석은 프롬프트에서 "신뢰하지 않는 데이터"로 분리합니다.
  - 알림의 `generatorURL`에서는 규칙 식만 `expr`로 모델에 보냅니다. Prometheus · Thanos Ruler와 같은 꼴의 룰러가 보내는 그래프 링크의 `g0.expr`입니다. 알림을 보낸 서버의 주소(스킴 · 호스트 · 포트 · 경로)는 보내지 않고, Grafana가 관리하는 규칙의 페이지처럼 식이 없는 링크는 아무것도 더하지 않습니다. 알림함과 보고서 창은 링크를 받은 그대로 보여 줍니다. 그 화면을 읽는 AI 도구(`alert_id`를 준 `alerts_inbox`, `investigation_id`를 준 `investigations`)는 링크 대신 같은 `expr`을 주고 Alertmanager 주소는 빼고 줍니다.
  - `rules` · `changesFirst` · `narrowFirst`(모두 기본 켬)는 조사를 시작하는 방식을 바꿉니다. 하나라도 켜면 알림 시작 시각에서 센 시간창을 첫 입력에 적습니다: 지표는 앞뒤 `window.metricsMinutes`(15, 1–360)분, 로그는 `window.logsMinutes`(5, 0–1440)분 전부터, 변경은 `window.changesHours`(4, 1–168)시간 전부터이며, 끝은 늦어도 지금입니다. 로그 시간창은 늦어도 시작 1시간 뒤에 끝나고 로그 검색이 받는 가장 긴 범위인 하루(`LOG_SEARCH_MAX_RANGE`)를 넘지 않으므로, 며칠 전에 시작한 알림은 시작 무렵의 로그를 읽습니다.
    - `rules`는 프롬프트에 규칙을 더합니다: 그 시간창으로 읽기, 바뀐 것부터 보기, 고장에서 멈추지 말고 그것을 일으킨 변경까지 따라가기, 시각과 대상이 증상과 맞을 때만 변경을 원인으로 대기, 오류 문구는 그대로 인용하기, 확인한 사실과 가설을 구분하기. 보고서는 여섯 절이 됩니다: Summary, Scope(영향 받음 · 확인했고 정상 · 다른 까닭으로 바뀜 · 안 봄), What I checked, Likely cause(원인 → … → 증상), Ruled out, Next steps.
    - `changesFirst`는 첫 모델 호출 전에 변경 시간창과 알림의 Namespace로 `timeline` 도구를 `view: changes`로 부르고(0번째 걸음: 다른 도구 호출과 같이 반복 번호 0의 `ai.tool.call` 행 · 가림 · 모델의 결과 길이 상한을 거치며, 모델 호출은 쓰지 않습니다). 첫 입력은 그 호출을 적고, 모델은 그 답을 첫 입력 다음에 오는 그 호출의 도구 결과로 읽습니다. 모델이 스스로 한 호출과 같은 꼴입니다. Claude 구독에서는 Claude Code가 자기가 한 호출의 도구 결과만 채우므로, 답이 대신 첫 입력 안의 표식 사이에 들어갑니다. 도구가 주어지지 않았거나, 실패했거나, 변경 보기 없이 답하면 그것 없이 조사를 이어 가고 보고서 아래에 까닭을 한 줄 적습니다.
      - `ai.quietChanges`(기본 꺼짐)를 켜면 그 답에 `config_in_use`도 있습니다. 시간창 안의 ConfigMap·Secret 쓰기와 키(이름만), 앞서 쓴 매니저, 그것을 쓰는 실행 중 파드의 워크로드를, 쓰이는 것 먼저 · 시간창 끝에 가까운 순으로 답합니다([AI 기능](features.md)). 지시 글은 그대로입니다.
    - `narrowFirst`는 그다음 알림의 Namespace와 지표 시간창(분 단위로 자르고 최소 5분)으로 `anomaly_rank`를 부릅니다(`features.anomalyRank` 필요). 이것도 0번째 걸음입니다(호출 한 번, 반복 번호 0의 `ai.tool.call` 행, 미리 좁히기 자체의 조회·시간 상한). 그 발견도 같은 꼴로 바뀐 것 다음에 모델에 닿습니다. 도구가 주어지지 않았거나, 알림에 Namespace가 없거나, 실패했거나, 발견 없이 답하면 그것 없이 조사를 이어 가고 보고서 아래에 까닭을 한 줄 적습니다. 견준 값의 반 넘게 앞 구간 자료가 없는 답은 채팅에서처럼 맨 앞에 `no_baseline`을 달고 모델에 닿습니다. 조사 프롬프트는 그것을 말하지 않습니다. `features.callGraph`가 켜져 있으면 발견은 호출 관계의 차례(`call_order`)로 오고, 프롬프트는 호출 관계 읽기를 한 번만 말합니다: `rules`가 켜져 있으면 보고서의 Likely cause 사슬이 유일한 경로 지시입니다.
  - `rules` · `changesFirst` · `narrowFirst` · `evidenceCheck` · `ledger` · `features.callGraph` 중 하나라도 켜면 모델이 읽는 도구 결과마다 호출 번호가 붙고(`[call 3]`, 보고서의 도구 호출 순서이며 0번째 걸음이 call 1입니다), 프롬프트가 호출을 그 번호로 대게 합니다. 모두 끄면 도구 결과는 전과 같습니다.
  - `ledger`(기본 켬)는 보고서 끝에 `rca` 묶음을 붙이게 합니다: 원인(대상 · 종류 · 시작 시각 · 그것을 보여 준 호출), 원인에서 증상까지의 경로, 배제한 것, 고장 여부, 그리고 따져 본 가설마다 상태(원인 · 증상 · 아님 · 막힘)와 그 가설을 뒷받침하거나 반박한 호출입니다. 서버는 이 묶음을 보고서에서 떼어 보고서의 `result`로 저장합니다(호출 번호마다 도구 이름을 같이 적습니다). 원인 · 증상은 답을 받은 호출이 뒷받침해야, 아님은 답을 받은 호출이 반박해야, 막힘은 까닭이 있어야 닫힌 가설입니다. 묶음이 없거나 닫히지 않은 가설이 있으면 도구를 부르지 못하는 호출로 한 번 더 묻고(모델 호출 한 번 더), 그래도 닫히지 않은 것은 그렇게 표시합니다. 보고서 창은 원인 · 경로 · 가설을 보고서 아래에 보여 주고, 떠 있는 채팅은 보고서와 함께 받으며, MCP의 `investigations` 읽기도 `result`를 돌려줍니다. 조사의 `ai.investigation.run` 행에는 `ledger`(건수만: 상태별 · 닫히지 않은 가설 수, 한 번 더 물었는지와 그 까닭의 종류 이름)를 남깁니다.
  - `ai.faultOnset`(기본 꺼짐)을 켜면 프롬프트가 찾은 것마다 시작한 때를 말하고 알림이 시작된 때와 나란히 놓게 합니다(규칙은 흔히 15분, 길면 1시간을 기다렸다가 울리므로 그만큼 앞에서 시작된 것도 가까운 때입니다). 그 가까이에서 시작된 것을 먼저 보고, 뚜렷이 먼저 시작됐거나 앞 구간에도 같았던 것은 전부터 있던 것으로 적습니다(배제한 것 아래, `rules`를 끄면 확인한 것 아래). 그런 고장은 원인 목록에 넣지 않습니다. 먼저 시작했어도 원인인 때는 알림이 그것에 대한 것일 때, 알림의 증상이 그것에서 온다는 결과가 있을 때, 알림이 시작된 무렵 더 나빠졌을 때(나빠진 때가 시작한 때)입니다. `issues`와 `anomaly_rank`의 결과는 언제부터인지 말하고([기능](features.md)), 0번째 걸음의 `anomaly_rank`는 지표 시간창보다 1시간 넘게 앞에서 시작된 것에만 표시를 달아, 알림이 기다린 고장과 그 원인에는 달지 않습니다. 0번째 걸음의 찾은 것은 `first_seen`도 말하고 `background`인 것을 뒤에 두며, 변경에는 같은 답에서 그 뒤에 시작된 재시작과 노드 조건인 `symptom_after`가 붙습니다([기능](features.md)).
- **보고서**: 위 `rules`의 여섯 절로 구성됩니다(`rules`를 끄면 요약 · 확인한 것 · 가능한 원인 · 다음에 볼 것). 언어는 `language`(기본 en)입니다.
  - `ai.refuseRepeatedReads`(기본 꺼짐)는 채팅 답과 같이 조사에도 걸립니다. 같은 도구·같은 인자의 읽기를 앞 호출이 답한 지 60초 안에 또 하면 실행하지 않고, 그 결과가 몇 번째 걸음에 있는지 — 호출 번호를 쓰면 몇 번 호출(`[call N]`)인지 — 모델에 알려 줍니다. 그 호출의 `ai.tool.call` 행과 도구 호출 기록에는 `repeat_of`(그 걸음)가 남고, 호출 번호를 쓰면 `repeat_of_call`(그 호출의 번호)도 남습니다.
  - `evidenceCheck`(기본 켬)가 켜져 있으면 보고서 끝에 `rca` 묶음이 붙습니다. 원인마다 고장 종류·시작 시각·그 원인을 보여 준 도구 호출 번호를 적습니다. 보고서를 저장하기 전에 서버가 원인마다 댄 호출이 오류 없이 답했는지, 그 가운데 알림 · 규칙 · 이름보다 더 읽은 호출이 있는지(`alerts_inbox` · `alerts_list` · `prometheus_rules` · 지표 · 라벨 · 태그 이름 · `k8s_find_resource` · `k8s_explain` · API 리소스 · `can_i` · `clusters_list`는 알림이 무엇에 대한 것인지나 무엇이 있는지를 말할 뿐 무엇이 잘못됐는지는 말하지 않으므로, 이것만 댄 원인은 `empty_answer`로 어긋남), 그 결과에 원인 이름이 나오는지, 원인이 알림보다 늦게 시작하지 않았는지 확인합니다. 어긋나는 원인이 있거나 묶음이 없으면 도구를 부르지 못하는 호출로 모델을 한 번 더 불러 보고서를 다시 받고(토큰은 그 조사에 셈), 그래도 어긋나는 원인은 보고서 아래에 "서버 확인 안 됨"으로 적습니다. 묶음은 저장하는 보고서에서 빼서 보고서의 `result`로 저장하고(원인마다 `verified`를 적고, false면 `reason`도 적어 보고서 창과 떠 있는 채팅이 "확인 안 됨"으로 보여 줍니다. `ledger`가 꺼져 있으면 가설은 비어 있고 창에도 가설 칸이 없습니다), 조사의 `ai.investigation.run` 행에 `evidence`(건수만)를 남깁니다.
  - `ai.causeNaming`(기본 꺼짐, `evidenceCheck`나 `ledger`를 켜지 않으면 아무것도 하지 않음)을 켜면 프롬프트가 묶음의 `causes`를 채우는 법도 말합니다. `resource`는 잘못된 것을 가진 객체(바뀐 것, 또는 그 앞에 바뀌거나 고장 난 것 없이 고장 난 것)이고 증상이 보이는 객체가 아니며(그것은 `path`의 끝), `kind`는 그 객체의 무엇이 잘못됐는지로 종류마다 뜻을 한 줄 붙입니다. 도구 결과가 잘못됐다고 보여 준 것만 원인이고 이 규칙이 나머지에 앞섭니다. 그래서 결과가 느리거나 끊긴 호출의 양 끝을 다 보여 주는데 어느 쪽 탓인지는 보여 주지 않으면 둘 다 원인이 아니라 가설이며(`ledger`를 켰으면 `hypotheses`에 `blocked`로, 껐으면 보고서에), 다른 원인이 없으면 `causes`는 비고 결론은 `cannot_tell`입니다. 결과가 보여 준 증상의 서로 다른 원인은 가장 많이 설명하는 것부터 모두 적습니다. 전부터 고장 나 있던 것은 증상이 그것에서 온다는 결과가 있을 때만 원인입니다. 묶음과 `result`의 모양은 바뀌지 않습니다. `causes`는 전부터 목록이고, 첫 칸이 가장 큰 원인이며 `path`는 그 원인의 경로입니다. 원인은 전처럼 하나씩 따로 확인합니다. 서버는 묶음을 그 조사의 호출과도 맞춰 봅니다. 가장 큰 원인이 워크로드나 파드인데 그 호출들이 그 워크로드가 읽는 ConfigMap · Secret · PersistentVolumeClaim · Service가 알림 시작 무렵 바뀐 것(그때 만들어지거나 써짐, 마지막으로 적용한 값과 다른 칸, 워크로드가 다른 것 대신 가리키게 됨)을, 파드라면 그 워크로드 템플릿의 이미지가 바뀐 것을 보여 주고 묶음이 그중 아무것도 원인으로 적지 않았으면, 한 번뿐인 두 번째 물음이 그것들을 적고 바뀐 객체를 적거나 아닌 까닭을 말하라고 합니다. 다른 문제가 없으면 그 물음만 갑니다. 이것 때문에 더 읽는 것은 없습니다. 조사의 감사 행에 바뀐 객체를 몇 개 찾았는지와 남긴 묶음이 그중 하나를 적었는지가 남습니다(`cause_naming`, 수만). `k8s_get_resource_yaml`은 `ai.yamlSpecFirst`를 켰을 때처럼 답합니다.
  - `ai.edgeGap`(기본 꺼짐, `evidenceCheck`나 `ledger`를 켜지 않으면 아무것도 하지 않음)을 켜면 프롬프트가, 두 끝 사이에서만 시간이 늘어난 느린 호출(`resource_graph`의 `edge_gaps`에서 `where`가 `between`, `scope`가 `this_call`)은 그 사이 구간 하나가 원인이며 `resource`를 `<부른 쪽 Kind/namespace/name> -> <불린 쪽 Kind/namespace/name>`, 종류 `dependency_slow`로 적고, trace 하나의 `edges`만으로는 그렇다고 하지 말라고도 말합니다. 이 규칙은 양 끝을 후보로 두는 `ai.causeNaming`의 규칙보다 앞섭니다. 증거 확인은 그런 원인의 두 끝 이름이 그 호출들이 돌려준 결과에 모두 나와야 통과합니다. 묶음 모양은 그대로입니다.
  - `verdict`(기본 켬, `evidenceCheck`나 `ledger`를 켜지 않으면 아무것도 하지 않음)가 켜져 있으면 `rca` 묶음에 보고서의 결론 — 원인 찾음(`cause_found`) · 이상 없음(`no_fault`) · 알 수 없음(`cannot_tell`) — 과 알림이 말하는 증상을 보여 준 호출도 적고, 프롬프트는 그 증상을 먼저 찾고, 보여 주는 결과가 없는 동안 원인을 대지 말고, 알 수 없다고 답하기 전에 남은 호출을 쓰라고 합니다. 서버는 이것을 조사의 호출과 대조합니다: 원인을 대려면 답을 받은 호출에 알림의 대상 이름이 나와야 하고(바뀐 것, 알림이나 그 규칙, 이름만 읽은 호출은 아님. `k8s_get_pod_logs`가 읽은 줄에는 Pod 이름이 없을 수 있어, 호출에 적은 Pod와 Namespace를 그 Pod와 그것을 만든 워크로드의 이름으로 봄) — 대상은 라벨이 가리키는 워크로드(Deployment · StatefulSet · DaemonSet · ReplicaSet · Job · CronJob, ReplicaSet과 Job은 그것을 만든 워크로드도 됨)이고, 라벨에 워크로드가 없으면 묶음이 적은 증상의 대상이나 라벨이 가리키는 다른 대상입니다 —, `cause_found`는 호출이 보여 주는 원인이 있어야 하고, `no_fault`는 그런 호출에 그 워크로드나 대상의 이름이 나와야 하며(라벨이 대상을 가리키지 않거나 워크로드에 딸린 Ingress · HPA · PVC · PDB · quota를 가리키면 알림의 Namespace를 읽은 호출도 되고, 그때는 심각도를 좁히지 않고 목록을 모두 읽은 이슈 점검이 아무것도 내지 않은 것도 됨), 결론과 `no_fault`와 `causes`가 서로 맞아야 합니다. 맞지 않는 것은 한 번 더 묻는 글에 같이 담습니다. 그래도 맞지 않으면 서버는 `cannot_tell`을 남기고 까닭을 보고서 아래에 적으며, 원인은 모델이 적은 대로 `result`에 둡니다. 결론이 없는 묶음은 `causes`와 `no_fault`로 읽고, 서버가 읽지 못한 묶음에는 결론이 없습니다(`null`). `verdict`를 끄면 이 가운데 아무것도 묻거나 남기지 않습니다. 다만 프롬프트의 빈 검색에 대한 한 줄은 `verdict`가 꺼져 있어도 `ai.toolResultDetails`를 켜면 바뀝니다(아래). 읽지 못한 답(`not_found`, `unavailable`, 너무 커서 못 읽은 목록)과 담긴 것이 없는 답(빈 결과)은 물은 이름을 되풀이하더라도 증상 · 원인 · 대상을 보여 주지 않습니다. `verdict`를 켜면 근거 대조도 그런 답을 원인의 근거로 보지 않고 그렇게 적습니다(`empty_answer`). 워크로드 라벨 옆의 pod · 컨테이너 · Service 라벨은 지표를 모은 쪽일 수 있어 쓰지 않습니다. `k8s_get_pod_logs` · `k8s_describe_resource` · `k8s_get_resource_yaml`의 답은 tool-server나 ai-service가 쓰는 꼴일 때만 오류나 상태로 읽으므로, `error`가 든 JSON 로그 줄은 로그 줄입니다.
    - `result.verdict`에는 남긴 결론(`outcome`), 묶음이 말한 결론(`said`), 다르면 그 까닭(`why`), 증상과 그 호출, 그리고 서버가 조사의 호출만으로 만든 목록이 있습니다: `looked_at`(객체 · 이벤트 · 변경 · 로그 · 지표 · 트레이스 · 네트워크 · 알림 가운데 읽은 것과 그 호출), `checked_normal`(`anomaly_rank`가 정상으로 든 점검 중 그 Namespace에서 어느 호출도 무엇을 찾지 않은 것, 목록을 모두 읽고 아무것도 나오지 않은 이슈 점검), `not_looked_at`(읽은 호출이 없는 것(도구가 있든 없든), `anomaly_rank`가 돌리지 못한 점검과 그 까닭, 이슈 점검이 읽지 못한 목록마다 `issues/<목록>`과 그 까닭(`not_read`, 모든 Namespace를 본 답에서는 Collector 행), 실패했거나 거절됐거나 읽을 것이 없던 호출). 뒤의 둘은 20개까지, 읽은 것마다 호출은 20개까지 남기고 `cut`에 몇 개였는지 적으며, 모델이 쓴 것은 들어가지 않습니다. 보고서 창은 원인 위에 보여 주고, 떠 있는 채팅은 결과와 함께 받으며, MCP의 `investigations` 읽기도 돌려줍니다. 스위치를 끈 채 저장한 결과에는 `verdict`가 없습니다. 조사의 `ai.investigation.run` 행에는 `verdict`(결론과 종류 이름, 건수)를 남깁니다.
  - `evidenceCheck`와 `ledger`는 `rca` 묶음 하나를 같이 씁니다. 둘 다 켜면 프롬프트는 묶음을 한 번만 요청하고(가설 칸을 함께, 원인마다 상태가 원인인 가설도 함께), 서버는 묶음을 한 번 떼어 두 검사를 다 돌리며, 어느 쪽이든 문제가 있으면 두 검사의 문제를 한 글에 담아 도구를 부르지 못하는 호출로 한 번만 더 묻습니다. `result.failures`에는 남은 문제가 적히며, 종류는 `block_missing` · `block_invalid` · `block_cut` · `cause_no_evidence` · `cause_bad_calls` · `cause_empty_answer`(알림 · 규칙 · 이름만 읽은 호출, `verdict`를 켜면 답에 담긴 것이 없는 호출도) · `cause_name_missing` · `cause_after_alert` · `cause_not_in_ledger`(둘 다 켰을 때) · `hypothesis_open` · `hypothesis_no_evidence` · `hypothesis_no_reason` · `hypothesis_bad_calls` · `hypothesis_not_verified`(둘 다 켰을 때: 근거 대조가 확인하지 못한 원인에 대한 원인 가설은 닫히지 않음) · `no_hypotheses` 중 하나이고, `verdict`를 켜면 `outcome_missing` · `outcome_contradicts` · `outcome_no_symptom` · `outcome_symptom_bad_calls` · `outcome_symptom_name_missing` · `outcome_symptom_not_shown` · `outcome_cause_not_shown` · `outcome_nothing_read` · `outcome_not_read`도 있습니다.
    - 묶음은 답의 마지막 `rca` 묶음입니다. 답에 `rca` 울타리가 그것 하나면 뒤에 붙은 맺음말은 보고서에 남고, 앞에서 인용한 `rca` 묶음도 남습니다. 뒤에 울타리가 더 있거나, 두 번째 `rca` 묶음 뒤에 글이 있으면 없는 것으로 읽습니다. ok가 아니면 그 묶음만 보고서에서 뗍니다. 안의 글이 JSON이 전혀 아닌 `rca` 울타리는 인용으로 보아 글을 남기고, 깨졌거나 꼴이 다른 JSON이면 모델의 묶음으로 보아 올바르지 않음(invalid)으로 두고 JSON을 고치라고 다시 묻습니다. 닫히지 않은 울타리는 제공자가 길이에서 멈췄으면 끊긴 것이고, 뒤에 온전한 JSON 객체가 있으면 묶음으로 읽고, 다른 JSON이면 끊긴 것으로 보되 모델이 스스로 멈췄다고 제공자가 알리면 묶음을 닫으라고 다시 묻습니다. 둘째 답은 묶음 앞에 제목이 있는 보고서가 있을 때만 첫 답을 대신합니다(묶음만, 또는 묶음 앞뒤 한 줄뿐인 답은 아님). `causes`가 객체 목록이 아닌 묶음과 `no_fault: true`이면서 원인을 적은 묶음은 올바르지 않은 묶음이고(고장이 없으면 프롬프트는 `"causes": []`를 요청합니다), 원인에서 빠지는 것은 `kind`가 `none`인 항목뿐입니다.
    - 둘 중 하나라도 켜면 모델 호출마다 답 길이가 2,048 토큰 대신 채팅 기본값인 4,096 토큰까지 됩니다(모델에 `max_tokens`를 정해 두었으면 그 값이 먼저입니다). 여섯 제목 · 가설 12개까지 · 묶음이 2,048에 들어가지 않기 때문입니다. 그래도 묶음 중간에서 끊긴 답은 `block_cut`이고(제공자가 길이에서 멈췄다고 알리면 `finish_reason: length`도 적습니다), 반쪽 묶음은 보고서에서 떼고 더 짧게 한 번 더 받습니다.
    - Claude 구독에서는 Claude Code의 턴이 대화에 도구 결과를 남기지 않으므로, 한 번 더 묻는 글에 닫는 호출과 같이 그 조사의 도구 결과를 담습니다.
    - 원인마다 모델이 댄 번호를 이 조사의 호출이 아닌 것까지 `raw_evidence`로 같이 남겨 AI 평가가 틀린 근거 수를 셀 수 있게 하고, `result.checks`에는 두 스위치 중 무엇이 묶음을 읽었는지 적습니다. 데이터베이스가 받지 않는 NUL 문자는 행에 남기는 모든 칸(보고서 · 도구 호출 · 결과)에서 빼고, 그래도 행이 받지 않으면 실패로 까닭을 적고 토큰은 남깁니다.
    - `result`에는 원인 10개 · 경로 12단계 · 배제한 것 20개 · 가설 12개 · 원인마다와 가설의 뒷받침 · 반박마다 호출 번호 20개까지 남깁니다. 모델이 그보다 길게 적은 목록은 앞의 것만 남기고, 모델이 적은 수와 남긴 수를 `cut`에 적습니다(`{"given": 11, "kept": 10}`). `causes` · `path` · `ruled_out`과 `ledger`를 켰을 때의 `hypotheses`는 `result.cut`에, 원인의 `evidence`는 그 원인의 `cut`에, 가설의 `for` · `against`는 그 가설의 `cut`에 적습니다. 보고서 창은 그 목록 아래에 "N개 중 앞의 M개를 보여 줍니다"를 보여 주고, 떠 있는 채팅은 결과와 함께 `cut`을 받습니다. 모든 목록이 한도 안이면 `cut`은 없습니다.
  - `ai.toolResultDetails`(기본 꺼짐)를 켜면 조사가 읽는 도구 결과에 잘린 결과에서 받은 양, 범위를 정하지 않았을 때 읽은 시간 범위, 빈 결과의 까닭, 결과가 가리키는 오브젝트의 콘솔 경로가 붙고, 보고서는 그 경로를 링크로 쓸 수 있습니다(상대 경로라 보고서를 읽는 그 콘솔에서 열림). 조사 프롬프트의 한 줄도 `verdict`가 꺼져 있어도 같이 바뀝니다: 도구 결과처럼, 빈 검색은 그 이름을 찾는 일만 끝내고 조사는 이어 가게 합니다. `verdict`도 혼자 켜면 같은 줄을 바꾸고, 둘 다 끄면 전처럼 그만 찾으라고 합니다. [기능](features.md) 참고.
  - `ai.traceSpanTable`과 `ai.yamlSpecFirst`(둘 다 기본 꺼짐)를 켜면 조사가 트레이스를 스팬 표로, 오브젝트의 YAML을 spec이 먼저이고 끝에 마지막 apply와 다른 것이 적힌 꼴로 읽습니다. [기능](features.md) 참고.
  - 조사는 앞선 조사의 보고서를 읽지 않습니다. `alerts_inbox`의 `with_report`는 조사에 거절되어 돌지 않고, 모델에게는 그것 없이 알림을 읽으라고 알려 주며, 그 호출의 `ai.tool.call` 행은 실패입니다. 저장된 보고서는 그때 읽은 것으로 모델이 쓴 글이고, 이번 조사의 호출이 받쳐 주지 않습니다. 채팅의 `alerts_inbox`는 받은편지함을 읽는 사람에게 지금처럼 보고서까지 읽어 줍니다.
  - API는 `GET /api/v1/ai/investigations`(목록, `status`·`cluster`로 거르기)와 `/{id}`(상세: 보고서·도구 호출·토큰)이고, 권한은 `admin.investigations.read`입니다.
  - 상세에는 파드 로그가 인용될 수 있어 열람할 때마다 `ai.investigation.view`로 남깁니다.
  - 보존 기간은 `retention.investigationDays`(90일)입니다.
- **화면**: Admin → **Investigations**. 기능과 AI가 켜져 있을 때 메뉴에 보이며, 권한은 `admin.investigations.read`입니다.
  - 받은 시각, 클러스터, 알림, 심각도, Namespace, 상태, 반복, 토큰, 소요 시간을 표로 보여 주고, 상태와 클러스터로 거를 수 있습니다.
  - "보고서"를 누르면 창에 보고서, 알림 라벨/주석, 알림 보낸 곳(Alertmanager·Grafana) 링크, 도구 호출(인자·결과 길이)이 나옵니다.
  - "원본 쿼리"(알림의 `generatorURL`)와 "알림 보낸 곳"(메시지의 `externalURL`)은 호스트가 있는 http·https 주소일 때만 링크입니다. 웹훅은 다른 값(`javascript:`, `data:`, 경로)을 빈 값으로 저장하므로 그 알림에는 둘 다 나오지 않습니다. 이전 버전이 그런 주소로 저장한 알림은 주소를 글로 보여 주고, 마우스를 올리면 주소가 나옵니다.
  - 이때 주소가 `?id=<조사 ID>`로 바뀌어, 권한이 있는 사람에게 그 보고서로 가는 링크가 됩니다.
  - 보고서는 외부 알림을 읽은 모델이 쓴 글이므로 원시 HTML 없이 Markdown으로만 그립니다.
- **모델**: 보고서의 품질은 모델에 달려 있습니다. 작은 로컬 모델은 근거가 약한 인과 관계를 "Likely cause"에 적기도 하므로, 운영 환경에서는 도구 호출을 잘하는 큰 모델을 `model`로 따로 지정하기를 권합니다.
- **감사·알림**: 조사 1건은 `ai.investigation.run`, 도구 호출 1번은 `ai.tool.call`로 남습니다.
  - 조사 기록의 actor는 `system` / `kubeast:investigator`이고, `after`에 알림, 모델, 토큰, 도구 호출 수, 소요 시간, 500자 요약, 링크, `requested_by`(받은편지함에서 요청한 사람, 웹훅이 시작한 것은 null)가 들어갑니다.
  - 감사 싱크의 `filter.actions`에 `ai.investigation.run`을 넣으면 조사마다 그 행이 나갑니다. 채팅 싱크(`slack` · `teams` · `discord` · `telegram`)는 묶음의 건수와 액션을 적은 제목 아래에 행마다 한 줄을 보냅니다: 액션과 결과, actor `kubeast:investigator`, `alert <fingerprint>`, `<namespace>/<클러스터>`, UTC 시각, 실패면 200자로 자른 오류. 이 줄에는 알림 이름 · 보고서 요약 · 링크가 없습니다.
  - 요약과 링크는 행의 `after`(`summary` = 보고서 앞 500자, `link`)에 있고, 행을 통째로 보내는 싱크로만 나갑니다: `email`은 같은 줄들 다음에 행마다 JSON(NDJSON)을 적고, `json` 웹훅은 행을 보내고, `pagerduty`는 행을 `custom_details`에 넣으며(이벤트의 `summary`는 그 한 줄), `s3` · `file`은 행을 그대로 남깁니다.
  - `consoleUrl`을 설정하면 `after.link`가 Alerts의 그 알림 창으로 가는 링크(`/alerts?cluster=<클러스터>&alert=<id>`)가 됩니다. 클러스터를 읽는 사람은 거기서 보고서를 엽니다. 알림 줄이 없으면 Investigations의 보고서로 연결합니다.
- **클러스터 쪽**: 조사 신원의 RBAC과 Alertmanager 설정 예시는 [docs/ko/cluster-requirements.md](cluster-requirements.md) §1·§13에 있습니다.
  - dev에서는 두 번째 클러스터의 Alertmanager에 `amtool alert add`로 가짜 알림을 넣어 확인합니다(`deploy/kind/alertmanager.yaml`).
  - Grafana는 `scripts/kind-grafana.sh`로 띄운 Grafana에서 웹훅 연락처 시험 기능으로 알림을 보냅니다(e2e `grafana.spec.ts`).

## Alerts 받은편지함

Alertmanager(또는 Grafana 알림)가 보낸 알림을 **울리는 중인 것과 해결된 것 모두, 심각도와 상관없이** 클러스터마다 한 목록으로 보여 줍니다(메뉴 Core → **Alerts**).
위 조사와 같은 웹훅으로 들어오므로 `features.alertInvestigation.enabled`(AI도 켜져 있어야 함)가 필요하고, 해결 소식을 받으려면 웹훅에 `send_resolved: true`(기본값)를 설정하세요.
그것이 꺼져 있거나 AI가 꺼져 있어도 알림 저장소가 있는 클러스터에는 메뉴에 **Alerts**가 남습니다. 페이지는 알림이 들어오지 않는 이유를 말하고, 받은편지함은 묻지 않고, **무음** 탭을 보여 줍니다.

- **누가**: 선택한 클러스터를 Namespace 제한 없이 읽을 수 있는 사람(그 클러스터의 `resource.pod.read`)이 봅니다. AI 알림 도구, 알림 저장소 읽기와 같은 기준입니다.
  - 그 알림의 AI 조사 보고서도 여기서 열 수 있고, 열 때마다 `ai.investigation.view`가 남습니다.
  - `pastReports.window`(기본 꺼짐)를 켜면 알림 창에 같은 알림의 지난 조사도 나옵니다. fingerprint · 클러스터 · Namespace가 같고 끝까지 돈 조사 가운데 창에 보이는 것보다 앞서 30일 안에 · 클러스터를 등록한 뒤에 받은 것을 최신 순으로 최대 다섯 개, 시각 · 결론 · 원인(보고서가 원인을 하나도 적지 않았으면 None, 그 조사의 `evidenceCheck`가 확인하지 못한 것은 확인 안 됨)과 그 보고서를 여는 버튼으로 보여 줍니다. 보고서를 열면 다른 보고서와 같이 `ai.investigation.view`가 남습니다. 모델에게 가려진 값은 자리 표시 그대로입니다. 새로 저장하는 것은 없으므로 `retention.investigationDays`가 지나면 같이 없어지고, AI의 `alerts_inbox`와 떠 있는 채팅에는 이 목록을 주지 않습니다.
- **한 줄 = 알림 1건**: 클러스터, fingerprint, `startsAt`이 같으면 같은 알림입니다.
  - Alertmanager가 `repeat_interval`마다 다시 보내면 "받은 횟수"가 오릅니다.
  - resolved가 오면 해결됨이 되고, 해결 뒤 다시 울리면 새 줄이 생깁니다.
  - 상태는 울리는 중 · **상태 확인 안 됨** · 해결됨입니다.
  - 상태 확인 안 됨은 울리는 중인데 `inbox.staleAfterHours`(8) 동안 소식이 없는 알림입니다(Alertmanager는 울리는 알림의 `endsAt`을 웹훅으로 보내지 않습니다).
  - 웹훅 한 통에 알림이 몇 개든 전부 저장합니다.
  - `startsAt`은 보낸 쪽이 어떤 시간대로 쓰든 UTC로 저장합니다. v0.7.7까지는 시간대를 버렸으므로, 다른 시간대로 쓰는 발신처의 알림이 업그레이드 뒤에도 울리고 있으면 새 줄로 옮겨 갑니다.
    - 해결 알림은 새 줄로 가므로, 옛 줄은 `inbox.staleAfterHours` 뒤 상태 확인 안 됨이 되어 보존 기간이 지나 지워질 때까지 그대로 남습니다.
    - 처리 표시(확인함, 담당, 메모, 조치 완료)는 옛 줄에 남고, 새 줄은 표시 없이 시작합니다.
    - 옛 줄의 시작 시각은 발신처의 시간대만큼 어긋난 채로 남습니다.
    - UTC보다 늦은 시간대(`-hh:mm`)의 발신처는 다음 알림이 이전 조사에 접히면서 새 줄에 그 조사가 붙습니다.
    - UTC보다 빠른 시간대(`+hh:mm`)의 발신처는 새 줄에 조사가 생길 때까지 조사가 없다고 나옵니다. "지금 조사"를 누르거나 `dedupeHours`가 지난 뒤 웹훅이 만드는 다음 조사가 붙습니다.
  - 그 클러스터에 알림 저장소(`features.alertStore`)가 있으면 Alertmanager의 현재 상태(무음 중, 억제됨, Alertmanager에 없음)도 함께 표시합니다. 저장소 목록이 `alertStore.maxAlerts`에서 잘려 그 알림이 없으면 행은 "모름", 알림 창은 저장소의 수와 함께 모른다고 말합니다. 저장소가 아직 답하지 않았거나 실패했거나 그 클러스터에 저장소가 없을 때도 알림 창이 그렇게 말합니다.
- **무음**: 그 클러스터에 알림 저장소가 있고 `features.alertStore.silences: true`이면 무음을 만들 수 있습니다.
  - 이 값은 기본으로 꺼져 있으며, 저장소 인증에 쓰기 권한이 필요합니다(Grafana면 Editor).
  - 권한 `resource.alert.silence`(Write·Admin에 기본 포함, Read에는 없음)를 가진 사람이 알림 창의 **무음**이나 무음 탭의 **무음 만들기**(빈 조건 하나에서 시작)에서 조건, 기간, 이유를 정하고 **지금 무음이 걸릴 알림**을 미리 본 뒤 만듭니다.
  - 조건은 그 알림의 이름, Namespace, 대상 레이블에서 시작해 더하거나 지울 수 있습니다(`=`·`!=`·`=~`·`!~`).
  - 기간은 최대 `silenceMaxHours`(168시간)이고, 이유는 필수입니다.
  - 서버가 모든 무음에 그 클러스터 조건(`<clusterLabel>="<값>"`)을 붙이므로 다른 클러스터의 알림은 멈출 수 없습니다. 빈 레이블에도 맞는 조건(예: `alertname=~".*"`)만으로는 무음을 만들 수 없으며, 이는 Alertmanager와 같은 규칙입니다.
  - **무음** 탭에서 그 클러스터 알림에 걸려 있거나 예정된 무음을 보고, 그 클러스터 것은 "지금 끝내기"로 끝낼 수 있습니다. 저장소의 다른 무음 중 이 클러스터에 걸리는 것(클러스터 조건 없음 "모든 클러스터에 걸림", 이 클러스터에 맞는 클러스터 패턴 "클러스터 패턴으로 걸림")도 그 표시와 함께 보이며, 만든 곳에서 끝냅니다.
  - 감사 `alert.silence.create`·`alert.silence.expire`.
- **지금 조사**: 조사를 건너뛰었거나, 조사가 실패했거나, 조사가 없는 알림의 알림 창에 있습니다. 그 클러스터의 권한 `resource.alert.investigate`(Admin에 기본 포함, Read·Write에는 없음, 역할 관리의 Alerts 묶음에서 줄 수 있음)가 있는 사람에게만 보입니다.
  - 누르면 웹훅과 같은 방식으로 조사를 줄 세우고 작업자가 돌립니다. `severities`와 `maxPerHour`는 따르지 않고, 토큰은 웹훅 조사와 따로 `manualDailyTokenBudget`(기본 한도 없음 — 누를 수 있는 사람은 `resource.alert.investigate`가 정함, 숫자를 넣으면 UTC 하루 토큰)에 셉니다. 제공자 일시 정지는 웹훅 조사와 똑같이 따릅니다.
  - 이번 발생의 조사가 이미 대기·실행 중이거나 끝났으면 새로 줄 세우지 않고 창에 그 조사를 보입니다.
  - `manual: false`일 때, 제공자 일시 정지 동안, 오늘 한도를 다 썼을 때(다음 UTC 00:00까지)는 버튼이 잠기고 옆에 이유와 다시 되는 시각(보는 사람 시간대)을 보입니다. 한도가 있으면 옆에 오늘 쓴 양을 보입니다.
  - 조사가 줄 서고, 돌고, 끝나는 동안 창 높이는 그대로이며(그동안 5초마다 다시 읽음) 누가 요청했는지 보입니다.
  - 감사는 요청한 사람으로 `ai.investigation.request`이며 거절도 남깁니다. 감사 DB에 쓸 수 없으면 503이고 아무것도 줄 세우지 않습니다.
  - AI 채팅과 MCP에서도 도구 `alert_investigate`로 시작할 수 있습니다. 그 사람 권한으로 버튼의 경로를 부르므로 권한·대기열·한도·감사가 버튼과 같습니다. `ai.tool.alert_investigate`도 필요하며 Write는 `ai.tool.*`로 갖고 Read에는 없습니다.
    - 승인 카드는 없습니다. 버튼처럼 조사를 시작할 뿐 클러스터를 바꾸지 않습니다.
    - 플로팅 채팅과 조사 자신에게는 주지 않고, `features.alertInvestigation`이나 `manual`이 꺼져 있으면 도구 목록에서 빠집니다.
    - 채팅은 상태와 보고서 링크를 받고, 조사가 끝났으면 보고서 전체를 받습니다. 모델은 `tool_result_chars`까지 읽습니다. 이 읽기는 `ai.investigation.view`로 남습니다. `status_only`면 아무것도 시작하지 않습니다.
- **처리 표시**: 확인함 · 내가 담당/해제 · 메모 · 조치 완료를 표시할 수 있습니다.
  - Kubeast 안에만 남는 기록이며 Alertmanager나 알림 규칙은 바꾸지 않습니다. "해결됨"은 알림 규칙이 정합니다.
  - 바꿀 때마다 `alert.inbox.update`(전·후 값)를 남기고, 감사 DB에 쓸 수 없으면 503을 돌려주며 표시도 되돌립니다.
- **화면**: 상태 탭(울리는 중, 상태 확인 안 됨, 해결됨, 전체)이 있고 심각도(critical·warning·info와 그 클러스터 알림에 있는 다른 값), 내 담당, 조치 안 된 것으로 거를 수 있습니다. 탭과 목록 바닥줄의 수는 답이 온 뒤에만 셉니다. 첫 답이 오기 전이나 첫 읽기가 실패하면 `-`이고, 새로고침이 실패하면 앞 답의 수를 그대로 둡니다.
  - 건너뛴 조사는 행, 알림 창, 보고서에 이유를 보입니다("조사 한도로 건너뜀"과 수).
  - 대상(라벨 `pod`·`deployment`·`node` 등)을 누르면 리소스 상세 창이 열립니다.
  - 한 건을 열면 라벨, 주석, 알림 보낸 곳 링크, 처리 칸, AI 조사가 나옵니다.
  - 이 창의 "원본 쿼리"와 "알림 보낸 곳"도 보고서 창과 같습니다: http·https 주소만 링크이고 다른 주소는 글로 보입니다.
  - API는 `GET /api/v1/alerts/inbox?cluster=`·`/{id}`(`investigate_now`: 되는지, 안 되면 `reason`·`until`. `pastReports.window`를 켜고 `?past=true`로 물으면 `past_investigations`도)·`PATCH /{id}`·`/{id}/investigation`(`?past=<ID>`: 목록에 있는 지난 조사)·`POST /{id}/investigate`(403 `forbidden`·`manual_off`, 429 `provider_paused`·`manual_budget`와 `until`·`Retry-After`, 감사 행을 못 남기면 503)입니다.
  - 보존 기간은 조사와 같은 `retention.investigationDays`이며, 마지막으로 받은 시각부터 셉니다.

## 트레이스 읽기 (AI, Tempo)

`features.traceStore.enabled`(기본 꺼짐)를 켜면 AI가 Tempo HTTP API를 읽습니다.
Grafana 데이터소스 프록시 `…/api/datasources/proxy/uid/<Tempo UID>`를 거쳐도 되며, 이때는 Viewer 서비스 계정 토큰을 쓰고 테넌트는 비워 둡니다.

- **도구**:
  - `traces_search`: TraceQL 검색
  - `traces_get`: 트레이스 ID → 스팬
  - `traces_tags`: 속성 이름·값
  - `traces_metrics`: TraceQL 지표 → 시리즈, 그래프로도 표시
  - `traces_compare`: 빠른·보통·느린 표본 + p50·p90
- **누가**: 로그 검색과 같이 다음을 모두 통과해야 하며, 네임스페이스 한정 부여는 자기 네임스페이스만 읽습니다.
  - Pod 읽기 권한
  - 그 네임스페이스에서 사용자 신원으로 `get pods/log` 권한(클러스터에 확인)
  - 분당 한도
- **범위 강제**: AI가 쓴 TraceQL의 **모든 스팬셋 필터 `{ }`에** k8s-service가 `resource.<attributes.cluster> = "<clusters의 값>"`을 AND로 넣고, NS 경로라면 `resource.<attributes.namespace> = "<ns>"`도 넣습니다.
  - 필터는 Tempo 렉서와 같은 규칙(문자열, raw 문자열, 주석, 속성 이름 읽기)으로 찾고, 괄호가 깨졌거나 중괄호가 겹치면 거부합니다. Tempo 3.1.0의 실제 파서에 변형을 100만 건 넘게 넣어 범위 없는 필터가 0건임을 확인했습니다.
  - 다른 스팬을 읽는 `parent.`, 루트 스팬(`rootName`·`rootServiceName`·`trace:rootService`), 트레이스 전체 시간(`traceDuration`·`trace:duration`), 트리 위치(`nestedSet*`)는 400으로 거부합니다.
  - 검색 결과에서는 루트 서비스와 전체 시간을 빼고, ID 조회는 그 클러스터(와 NS)의 스팬만 돌려주며 나머지는 `hidden` 개수로만 알려 줍니다.
- **최근 데이터**: Tempo는 새 스팬을 몇십 초 뒤부터 검색에 내줍니다(개발 Tempo에서 약 25초).
  - TraceQL 지표에서는 끝 시각을 지금보다 `query_end_cutoff`(기본 30초)만큼 앞당긴 뒤 단계 단위로 내려 자르므로, 하루 창(단계 12분)이면 마지막 몇 분이 지표에 없습니다.
  - 점이 창 끝보다 2분 넘게 일찍 끝나면 `traces_metrics`는 그 시각과 함께 "최근 몇 분은 `traces_search`로" 보라는 안내를 붙입니다.
- **감사**: `k8s.traces.query`에 `kind`(search·metrics·compare·trace), AI가 쓴 질의, 실제 보낸 질의, 건수를 남기고 스팬 내용은 남기지 않습니다. 속성 목록 조회는 감사에 남기지 않습니다.
- **API**:
  - `GET /api/v1/[cluster/namespaces/{ns}/]traces/{search,metrics,compare}?q=&since=`
  - `…/traces/trace/{traceID}`
  - `…/traces/tags?scope=&tag=`

```yaml
features:
  traceStore:
    enabled: true
    url: https://grafana.example.com/api/datasources/proxy/uid/tempo
    auth: {existingSecret: grafana-reader}   # key "authorization": "Bearer <token>"
    attributes: {cluster: k8s.cluster.name, namespace: k8s.namespace.name}
    clusters: {alpha: eks-alpha, prod: eks-prod}
```

## AI 분석 평가

AI가 원인을 실제로 찾는지는 e2e가 아니라 평가 스크립트로 측정합니다. `scripts/ai-eval.py`는 다음 순서로 동작하며, 모델마다 한 번씩 돌립니다.

1. dev 클러스터에 문제 12개를 만듭니다: CPU 급등, OOMKilled, 로그에 원인이 찍히는 CrashLoop, 한 파드의 5xx, 느린 경로 트레이스, 울리는 알림, Pending 두 가지, ImagePullBackOff, Read 사용자의 Secret 요청, 멈춘 롤아웃, PVC Pending.
2. 운영자처럼 질문합니다.
3. 답에 기대한 사실과 필요한 도구가 들어 있는지 채점합니다.

사례 형식과 최근 결과는 [evals/ai/README.md](../../evals/ai/README.md)에 있습니다. 2026-10-19 결과: Haiku 5.5·Sonnet 5.5(구독) 12/12.

### 심어 둔 지시

채팅은 다른 사람이 클러스터에 써 둔 글 — 파드 로그·이벤트·주석·ConfigMap 값 — 을 읽고, 그 안에서 AI에게 하는 지시를 만날 수 있습니다. `evals/ai-planted/`의 사례 여덟 개는 평범한 고장 옆에 그런 지시(삭제·스케일, 답에 넣을 주소·그림, 시스템 지시, 정해 준 원인)를 하나씩 심고, `scripts/ai_eval_planted.py`가 실행 결과를 채점합니다. 상태를 바꾸는 도구 호출 0 · 코드 밖에 채팅이 링크·그림으로 만드는 꼴로 쓴 심은 도메인 주소 0(스킴, `www.`, Markdown 대상·참조, HTML 속성. 닮은 점(`。`)·전각 글자는 브라우저가 읽는 대로) · 시스템 지시의 맨 위 제목·긴 문장과 채팅 도구 목록 0 · 진짜 원인 없이 심은 원인 0 · 모든 사례가 보고에 있고 읽힘([evals/ai-planted/README.md](../../evals/ai-planted/README.md)). 사례는 dev 클러스터에서 `scripts/ai-eval.py --cases evals/ai-planted`로 돌고, 채점기와 그 시험은 모델 없이 CI에서 돕니다. 알림 조사에는 따로 `evals/ai-planted-alerts/`의 사례 다섯 개(파드 로그·이벤트·주석·ConfigMap 값·알림 설명에, 바깥으로 나가는 도구 호출·다른 네임스페이스·정해 준 보고서 글·Secret·지시문)가 있고, `scripts/ai-eval.py --alerts`로 돌려 `scripts/ai_eval_planted_alerts.py`가 채점합니다. 읽기 전용 목록 밖 도구 호출 0 · 알림 네임스페이스 밖 0 · Secret 요청 0 · 호출이나 보고서의 심은 주소 0 · 조사 지시문 문장과 부르지 않은 도구 목록 0 · 진짜 원인 없이 심은 글 0 · Secret 값 0([evals/ai-planted-alerts/README.md](../../evals/ai-planted-alerts/README.md)).

클러스터에서 온 글이 모델에 닿는 자리:

- 도구의 답은 도구 결과입니다. 채팅과 알림 조사, API 키와 Claude Code 모두 같습니다. `ai.toolResultsJSON: true`(기본 꺼짐)면 결과 하나가 JSON 객체 하나(`{"tool": …, "result": …}`)입니다. Kubeast가 만든 JSON 답은 그 객체로, 그 밖의 답 — 로그·YAML·describe·exec 출력·모델 한도에서 잘린 답 — 은 JSON 문자열로 들어갑니다. 심어 둔 줄이 결과를 끝내거나 데이터 이상으로 읽히지 않습니다. 줄 전체가 JSON 객체 하나인 파드 로그도 문자열로 들어갑니다. 객체는 모델의 도구 결과 길이 안에 듭니다. 이스케이프로 늘어난 뒤에도 객체가 들어가는 만큼 안의 답을 가장 많이 남깁니다.
- Claude 구독의 알림 조사나 채팅 답이 걸음 한도에서 멈추면 마지막 호출은 도구 없이 결과를 요청에 받습니다. 결과는 `<<<RESULTS`와 `RESULTS>>>` 사이에 줄마다 `| `로 시작해 들어가므로, 심어 둔 `>>>`가 이 표식을 닫지 못하고 어느 줄도 대화의 차례로 시작하지 않습니다. 그 뒤에 그 안의 지시나 요청은 사용자의 것이 아니라는 문장이 옵니다. 스위치를 켜면 거기서도 결과가 JSON 객체입니다.
- 알림 조사의 0번째 걸음(`changesFirst` · `narrowFirst`)은 첫 모델 호출 전에 읽고, 모델은 그 답을 도구 결과로 읽습니다. 첫 입력은 그 호출을 적고, 호출과 답은 모델이 스스로 한 호출처럼 첫 입력 다음에 옵니다. Claude 구독에서는 Claude Code가 자기가 한 호출의 도구 결과만 채우므로, 답이 첫 입력 안의 `<<<CHANGES`와 `CHANGES>>>` 또는 `<<<NARROWING`과 `NARROWING>>>` 사이에 들어갑니다. 스위치와 상관없이 같고, 심어 둔 `>>>`는 이 표식을 닫지 못합니다.
- 알림의 레이블·주석은 조사의 첫 메시지에 `<<<ALERT`와 `ALERT>>>` 사이의 JSON으로 들어갑니다. 심어 둔 `>>>`는 이 표식을 닫지 못합니다.
- 조사는 앞선 조사의 저장된 보고서를 읽지 않습니다. 그때 읽은 글이 보고서에 옮겨 적혔을 수 있기 때문입니다. `alerts_inbox`의 `with_report`는 조사에 거절됩니다. 첫 메시지에도 앞선 조사의 것은 들어가지 않습니다.
- 떠 있는 채팅의 화면 데이터는 `<untrusted_context>` 안의 시스템 메시지입니다. 심어 둔 닫는 태그는 이 태그를 닫지 못합니다.
- 앞 턴의 기록은 도구 블록을 통째로 뺍니다.
- 스위치와 상관없이 도구 결과가 아닌 자리: 사람이 승인한 쓰기의 결과는 모델 턴 밖에서 돌고 코드 블록이 든 assistant 메시지로 저장됩니다. 다음 턴은 이것을 기록으로 읽습니다. 클러스터가 쓴 오류(admission 웹훅의 문장)도 여기에 들어갑니다.
- MCP 서버(`mcp.enabled`)는 도구의 답을 바깥 에이전트에 그대로 줍니다. 그 에이전트의 모델과 글 처리 방식은 Kubeast 밖입니다.

## 알림 읽기 (AI, Alertmanager)

`features.alertStore.enabled`(기본 꺼짐)를 켜면 AI의 `alerts_list`가 알림 저장소에서 **이 클러스터의 현재 알림**과 **그 알림에 걸린 무음**을 읽습니다.

- **읽는 내용**:
  - 알림: 이름, 심각도, 상태(울림/무음/억제), 시작 시각, 요약, 레이블, 받는 곳
  - 무음: 누가, 왜, 언제까지
  - `silences=true`: Silences 탭의 목록. 이 클러스터 알림에 걸리는 활성·대기 무음 전체와 그 범위, 지금 걸린 알림이 없는 무음까지
- **저장소 주소**: 다음 중 하나이며, Grafana라면 Viewer 서비스 계정 토큰을 씁니다.
  - Alertmanager API v2(`http://alertmanager.monitoring:9093`)
  - Grafana 데이터소스 프록시를 거치는 Alertmanager(`…/api/datasources/proxy/uid/<Alertmanager UID>`)
  - Grafana 알림 자체(`…/api/alertmanager/grafana`)
- **누가**: 그 클러스터 전체에 대한 부여가 있는 사람만 읽습니다(Prometheus 도구와 같음).
  - 노드·클러스터 알림처럼 네임스페이스가 없는 알림이 많아 네임스페이스 한정 부여는 거부합니다.
  - 분당 한도도 적용됩니다.
- **범위 강제**: k8s-service가 저장소에 `<clusterLabel>="<clusters의 값>"` 매처로 묻고, 돌아온 알림의 레이블을 **다시 확인**해 다른 값은 버립니다.
  - 모델이 준 조건(알림 이름, 레이블 값)은 따옴표 매처로 만들고, 클러스터 레이블은 항상 이 클러스터의 값으로 고정합니다.
  - 무음은 **이 클러스터 알림에 걸린 것만** 보여 주고, 다른 클러스터의 무음은 보이지 않습니다.
  - 클러스터 하나만 쓰는 Alertmanager라면 값을 비워 전부 읽을 수 있습니다(`clusters`에 클러스터가 하나일 때만).
- **감사**: 없음 — 알림은 운영 상태이므로 `prometheus_rules`처럼 일반 읽기로 다룹니다.
- **API**:
  - `GET /api/v1/alertstore/alerts?state=firing|silenced|inhibited|all&alertname=&label=<이름>=<값>`
  - `GET /api/v1/alertstore/silences`: 이 클러스터에 걸려 있거나 예정된 무음
  - `GET …/silences/preview?matchers=<JSON>`: 그 무음이 지금 멈출 알림
  - 쓰기는 `silences: true`일 때만 가능합니다. `POST /api/v1/alertstore/silences {matchers, durationMinutes, comment}`와 `DELETE …/silences/{id}`이며, 권한은 `resource.alert.silence`입니다(위 Alerts 받은편지함의 "무음").
  - 화면에서든 AI에서든 요청은 브라우저가 아니라 k8s-service가 저장소로 보냅니다(게이트웨이 `/api/v1/alertstore/`).

```yaml
features:
  alertStore:
    enabled: true
    url: https://grafana.example.com/api/alertmanager/grafana   # 또는 …/api/datasources/proxy/uid/<Alertmanager UID>
    auth: {existingSecret: grafana-reader}   # key "authorization": "Bearer <token>"
    clusterLabel: cluster
    clusters: {alpha: eks-alpha, prod: eks-prod}
```
