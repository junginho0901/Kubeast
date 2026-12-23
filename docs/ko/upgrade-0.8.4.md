[English](../upgrade-0.8.4.md) | **한국어**

# 0.8.3에서 0.8.4로 업그레이드

**바꿔야 하는 차트 값: 없음. 다만 AI 동작이 저절로 바뀝니다.** `ai.*` 값 여럿이 기본 켬입니다([1.16](#116-ai-값-기본-켬)의 목록). 0.8.3 값을 그대로 이어 받으면 AI의 원인 질문 모드, 더 자세한 도구 답, 추가 읽기가 켜집니다. 0.8.3의 AI를 지키려면 그 목록의 값을 모두 `false`로 둡니다. 공유 실시간 목록의 첫 행은 새 값이고 기본 끔이라 실시간 목록은 0.8.3처럼 열립니다. 켜는 법과 켜면 바뀌는 것은 [2](#2-첫-행-켜기)에 있습니다. 사용자 지정 역할은 확인하세요. 파드가 0.8.4로 바뀌는 즉시 역할 편집 화면의 Restart 키를 가진 역할은 `resource.<kind>.edit` 없이도 Deployment, StatefulSet, DaemonSet을 재시작합니다([1.1](#11-restart-키)). Claude 구독에서는 답변 길이가 들어 있는 모델 설정이 이제 Claude Code 실행마다 그 길이로 출력을 제한합니다([1.2](#12-claude-구독-실행)). 차트에 든 PostgreSQL은 고정한 이미지로 한 번 다시 뜹니다. 노드가 미러나 허용 목록으로 이미지를 받는다면 업그레이드 전에 그곳에 `postgres:18.7-alpine3.24`를 더하세요([1.6](#16-차트에-든-postgresql-이미지)). Kubeast API를 부르는 스크립트가 쓰기 경로가 읽지 않는 필드를 보내면 이제 그 필드를 적은 400을 받습니다. API가 문서에 적은 필드만 보내세요([1.7](#17-쓰기-요청이-읽지-않는-필드)). 감사 sink의 웹훅은 이제 리다이렉트를 따라가지 않으니 최종 주소를 넣으세요([1.19](#119-리다이렉트하는-감사-sink-웹훅)). `secrets.existingSecret`을 쓰면 그 Secret에 서비스가 이제 이름으로 읽는 키가 모두 있는지, `KUBEAST_AI_KEY_*`를 포함한 모델 키가 모두 `ai.apiKeysSecret`에 있는지 확인하세요(주 Secret의 `KUBEAST_AI_KEY_*`는 ai-service 환경에서 빠집니다). 읽지 않는 키는 그 서비스의 환경 변수에 더 이상 없습니다([1.10](#110-서비스마다-주-secret에서-읽는-것)).

이 쪽은 0.8.3 설치를 위한 것입니다. 저절로 바뀌는 것, 새 값, 첫 행을 켜고 끄는 법, 파드가 바뀌는 동안 일어나는 일, 되돌리는 법을 적습니다.
업그레이드 명령은 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 이번 릴리스의 `--version`을 쓴 것입니다.

아래 명령은 네임스페이스 `kubeast`의 릴리스 이름 `kubeast`를 씁니다. 자기 이름으로 바꿔 쓰세요.

## 요약

- `nodeShell.images`를 비워 둔 설치(`[]`, null, 빈 문자열)는 이제 허용하는 이미지가 없어 노드 셸이 모두 거절됩니다. 비워 둔 설치는 업그레이드 뒤에 쓰는 이미지를 적습니다.
- `features.sharedWatch.firstRows` · `features.sharedWatch.firstRowsCheck`는 새 값이고 0.8.3에서 가져온 값(`--reset-then-reuse-values`)에서도 꺼져 있습니다. 끄면 차트는 이 둘에 대해 0.8.3과 같게 렌더합니다. k8s-service에 새 변수가 없고, `GET /api/v1/cluster/features`에 `sharedWatch` 키가 없으며, 실시간 목록의 모든 프레임이 전과 같은 바이트입니다([1](#1-저절로-바뀌는-것)).
- k8s-service의 `/metrics`에 첫 행을 끈 동안 0인 counter 두 무리가 새로 생깁니다: `kubeast_shared_first_rows_total` · `kubeast_shared_first_rows_check_total`([메트릭](metrics.md)). counter `kubeast_k8s_access_answers_dropped_total`과 gauge `kubeast_grant_watch_up`도 새로 생깁니다([1.8](#18-rbac-변경-때-지우는-권한-확인-답)).
- `PUT /api/v1/sharedwatch/off`의 끄기 목록이 `firstRows` · `checkFirstRows`를 받습니다([운영](operations.md)).
- 데이터베이스 스키마가 37에서 43으로 올라갑니다. 이주 `00038_cluster_trace_store.sql`이 `clusters`에 빈 칸 다섯 개를 더하고, 그 뒤 클러스터별 트레이스 저장소를 Admin → Clusters → 편집에서 고를 수 있습니다([1.14](#114-클러스터마다-트레이스-저장소)). 이주 39~43은 빈 테이블과 칸만 더합니다(`ai_answer_feedback`, `alert_inbox`의 칸 둘과 `alert_incidents`, `model_configs.context_tokens`와 `model_fallbacks`, `oauth_*` 테이블 넷, 기본 꺼짐인 [그룹에서 팀 만들기](oidc.md#그룹에서-팀-만들기)용 `auth_user_teams`와 `organizations.external_id`). 이를 쓰는 기능을 쓰기 전에는 행을 쓰지 않습니다. 둘은 스위치 없이 쓰입니다. 로그인한 사람이 답을 평가하면 `ai_answer_feedback`에 행이 생기고, 저장된 모델 설정을 고를 때마다 `model_fallbacks`를 읽습니다([1.17](#117-스위치-없이-동작하는-것)).
- `images.gateway`가 `nginx/nginx-unprivileged:1.31.11-alpine3.24`(nginx 1.31.10에서 1.31.11)라서 게이트웨이 파드가 업그레이드 중 차례로 바뀝니다. 노드가 미러나 허용 목록으로 이미지를 받는 설치는 업그레이드 전에 이 이미지를 더합니다. 그러지 않으면 새 게이트웨이 파드가 시작하지 못합니다. `images.gateway`를 따로 정한 설치는 그 이미지를 그대로 씁니다.
- `images.postgres`가 `postgres:18.7-alpine3.24`라서 차트에 든 PostgreSQL 파드가 업그레이드 중 한 번 다시 뜹니다([1.6](#16-차트에-든-postgresql-이미지)).
- 기본 설치가 이제 각 클러스터의 RBAC 객체를 watch하고, 관리자가 지운 바인딩이나 롤이 덮던 권한이 최대 1분 뒤가 아니라 즉시 멈춥니다([1.8](#18-rbac-변경-때-지우는-권한-확인-답)).
- 대상 클러스터에 새로 필요한 것은 v0.7.4의 RBAC 파일 말고는 없습니다. 더 오래된 파일을 넣은 클러스터는 다시 넣어야 하고, 그 전까지는 답이 시간으로 끝납니다([대상 클러스터 요구 사항](cluster-requirements.md)).
- **0.8.3 값을 그대로 두면 AI 기능이 켜집니다.** `ai.causeMode`와 [1.16](#116-ai-값-기본-켬) 목록의 다른 `ai.*` 값이 0.8.4 기본 켬이고, 0.8.3 값을 이어 받아도(`--reset-then-reuse-values`) 같습니다. AI Chat의 "왜" 질문과 모든 알림 조사가 더 읽고 토큰을 더 씁니다. 0.8.3처럼 두려면 그 목록의 값을 모두 `false`로 끕니다.
- `ai.causeCounterCheck`와 `ai.causeBriefPath`는 새 alpha 값이고 `ai.causeMode`를 켠 때만 동작합니다. `ai.causeBriefPath`는 기본 켬이고 `ai.causeCounterCheck`는 끔입니다([1.11](#111-새-ai-값-둘), [1.16](#116-ai-값-기본-켬)).
- `ai.causePathObjects`, `ai.causeReadScope`, `features.traceStore.backend: jaeger`는 새 alpha 값이고 모두 기본은 끔입니다. 올릴 때 할 일은 없습니다([1.12](#112-새-스위치-셋-끔)).
- `features.prometheus.namespaceScopedReads`, `features.timelineDiff.enabled`, `features.networkPath.enabled`, `features.issuesWider`, `features.hygiene.reliabilityChecks`는 새 값이고 기본 끔입니다. 올릴 때 할 일은 없습니다([설정](configuration.md)).
- `mcp.oauth.enabled` · `mcp.oauth.issuer`는 새 값이고 0.8.3에서 가져온 값에서도 꺼져 있습니다(`false`와 빈 값). 끄면 차트는 0.8.3이 이 값에 대해 그리던 것과 같게 그립니다: 경로 · 메타데이터 · 화면이 없고, 올릴 때 할 일은 없습니다.
- `auth.oidc.teamSync.enabled`(와 `prefix` · `mapping` · `maxGroups`)는 새 값이고 0.8.3에서 가져온 값에서도 꺼져 있습니다. 끄면 차트는 팀 변수를 그리지 않고 Teams 화면은 0.8.3이 보이던 것을 그대로 보입니다. 올릴 때 할 일은 없습니다.
- 역할 편집 화면의 Restart 키(`resource.workload.restart`)로 이제 워크로드를 재시작할 수 있습니다. 재시작 단추와 AI 모두 해당합니다([1.1](#11-restart-키)).
- Claude 구독에서: 모델 설정의 답변 길이를 쓰고, 길이에서 잘린 답을 한 답으로 읽고, 실패한 실행도 토큰을 세며, Claude Code가 파드 디스크에 세션 기록을 남기지 않습니다([1.2](#12-claude-구독-실행)).
- 아무것도 오지 않는 실시간 목록 소켓은 60초가 아니라 30초 뒤에 놓고, 20초 안에 열리지 않은 소켓도 놓습니다. 파드가 바뀌는 동안 릴리스가 다른 콘솔과 k8s-service는 60초를 그대로 씁니다([1.3](#13-실시간-목록-소켓), [3](#3-파드가-바뀌는-동안)).
- 쓰기 요청의 JSON 본문에 경로가 읽지 않는 필드가 있으면, 그 필드 없이 실행하던 것을 이제 그 필드를 적은 400으로 거절합니다([1.7](#17-쓰기-요청이-읽지-않는-필드)).
- 감사 sink의 웹훅이 이제 리다이렉트를 따라가지 않습니다. 리다이렉트로 답하는 주소를 쓰는 sink에는 최종 주소를 넣어야 합니다([1.19](#119-리다이렉트하는-감사-sink-웹훅)).
- ai-service · auth-service · session-service · tool-server · ModelConfig 컨트롤러 · 이주 Job은 주 Secret을 통째로 받던 것을 쓰는 키만 이름으로 읽습니다. ai-service는 `ai.apiKeysSecret`이 있으면 모델 키를 거기서만 읽습니다([1.10](#110-서비스마다-주-secret에서-읽는-것)).
- AI는 이제 트레이스 스팬에 담긴, 모델에게 묻고 모델이 답한 글(GenAI 프롬프트 · 답 · 메시지 · 도구 인자와 결과)을 읽지 않습니다. 트레이스 도구는 그 자리에 `[redacted: gen_ai content]`를 보여 줍니다. 항상 켜져 있고 값은 없으며, 그런 속성이 없는 트레이스는 0.8.3과 같게 답합니다([1.15](#115-ai-트레이스-답의-genai-내용)).

## 1. 저절로 바뀌는 것

첫 행을 끈 기본 상태에서 목록 화면은 0.8.3처럼 목록을 읽고 RESYNC 뒤 다시 읽습니다. 아래는 새 값 없이 파드가 0.8.4로 바뀌면 달라지는 것입니다.

### 1.1 Restart 키

- 역할 편집 화면의 Restart 키(`resource.workload.restart`)를 가진 클러스터에서 Deployment, StatefulSet, DaemonSet을 `resource.<kind>.edit`처럼 재시작할 수 있습니다. 행 메뉴와 드로어 머리의 재시작, `POST …/{kind}/{name}/restart`, AI의 restart `k8s_rollout`이 해당합니다. 0.8.3에서는 이 키가 역할 편집 화면에만 있고 아무것도 열지 않았습니다.
- 그 밖의 것은 열지 않습니다. 스케일, 이미지 바꾸기, AI의 pause·resume·undo는 전과 같은 권한이 필요합니다.
- Write와 Admin은 전처럼 재시작하고, Read에는 둘 다 없습니다. 해당 종류의 edit 없이 이 키를 가진 사용자 지정 역할은 업그레이드 뒤 재시작 단추를 봅니다. 재시작하면 안 되는 역할에서는 이 키를 빼세요.
- 드로어는 여전히 클러스터가 그 사람에게 객체 patch를 허용할 때만 재시작을 보여 줍니다. 재시작은 전처럼 그 사람의 신원으로 클러스터에 가고 `k8s.<kind>.restart` 감사 행을 남기며, Argo CD 가드는 edit과 같게 이 키를 확인합니다.
- 거절 메시지에는 둘이 함께 나옵니다. 라우트는 `requires resource.deployment.edit permission in cluster "c", or resource.workload.restart`, AI는 `needs the permission resource.deployment.edit or resource.workload.restart`입니다. 거절 글을 읽는 스크립트는 이 글을 봅니다.

### 1.2 Claude 구독 실행

- **답변 길이**: 옵션에 답변 길이(`max_tokens`, Admin → AI Models "Answer length", `ModelConfig`의 `spec.maxTokens`)가 있는 모델 설정은 그 설정과 그 Test의 Claude Code 실행마다 출력을 그 길이로 제한합니다(`CLAUDE_CODE_MAX_OUTPUT_TOKENS`). 모델 자체 상한보다 큰 값은 Claude Code가 상한으로 낮춥니다. 0.8.3에서는 구독에서 이 칸이 꺼져 있었고 옵션에 든 값도 쓰지 않았습니다. Claude Code 자체 길이를 쓰려면 비우세요. 이미지에 든 Claude Code 2.1.330은 작은 길이에서 글을 쓰기 전에 잘린 응답 뒤 대화를 압축하거나 "Prompt is too long"이라고 할 수 있습니다([기능](features.md)).
- **잘린 답**: 길이에서 잘린 답은 Claude Code가 스스로 3번까지 이어 씁니다. 이제 Kubeast는 그 조각들을 한 답으로 보여 주고 저장하고 확인합니다. 0.8.3에서는 이어 쓴 조각마다 새 문단이 시작됐고, 원인 질문 모드의 확인, `ai.causeNaming`, 원인 결론용으로 남긴 답, 알림 조사 보고서가 마지막 조각만 읽었습니다. 그 뒤에도 잘린 답은 API 키처럼 쓴 만큼 남고 끝난 까닭은 `length`이며, 알림 조사 보고서에는 잘렸다고 표시됩니다. 0.8.3에서는 `API Error: Claude's response exceeded the … output token maximum`을 보여 주는 실패한 답이었습니다.
- **실패한 실행의 토큰**: 실패한 Claude Code 실행(오류 결과, 멈추거나 시간이 다 된 실행)도 모델 응답이 쓴 만큼 세므로 AI Usage와 채팅 토큰 예산에 들어갑니다. 0.8.3에서는 실패한 실행은 하나도 세지 않았습니다. Claude Code가 바빴을 때, 클라이언트가 떠났을 때, 조사 자체의 시간이 실행 중에 끝났을 때는 여전히 토큰을 알 수 없습니다.
- **세션 파일**: 실행마다 `--no-session-persistence`로 시작하므로 Claude Code는 ai-service `/tmp` 볼륨의 실행 임시 디렉터리에 세션 기록(질문의 파일·이미지가 든 프롬프트, 도구 결과)을 쓰지 않습니다. 0.8.3에서는 실행마다 하나를 쓰고 실행이 끝나면 디렉터리와 함께 지웠습니다. 콘솔에서 새로 보이는 것은 없습니다. 이 릴리스의 `-claude-code` 이미지에 든 Claude Code 2.1.330은 이 플래그를 받습니다. 직접 만든 이미지로 ai-service를 돌린다면(`images.aiService`, `ai.providers.claudeCode.imageTagSuffix`) 업그레이드 전에 그 `claude --help`에 `--no-session-persistence`가 있는지 확인하세요.
- **Claude Code에 닿지 않은 질문**: SDK가 한 줄을 Claude Code에 쓰지 못한 이미지 질문은 `Claude Code ended without a result`만이 아니라 `the question (N MiB written as one line) did not reach Claude Code`라고 하며 실패합니다. 결과 없이 끝난 실행에는 Claude Code가 stderr에 쓴 마지막 줄도 가려서 붙습니다.
- **Claude Code 오류 글의 자격 증명**: 실행 오류에 든 Claude Code 글(stderr 줄, 오류 결과)의 자격 증명은 이제 `ai.redaction.enabled: false`에서도 늘 가립니다. 메일 주소 같은 개인정보는 여전히 가림 설정(`ai.redaction.pii`)대로만 가립니다.
- **`ai.debugDump`**: 켜 두면 구독의 AI Chat 도구 호출도 API 키처럼 인자를 가려서 로그에 남기므로 로그 줄이 늘어납니다.
- **원인 결론**: `ai.causeMode`에서 Admin → AI Models "Which model answers"가 원인 결론에 Claude 구독 설정도 받습니다. 0.8.3은 400으로 거절했습니다. 고르기 전에는 아무것도 바뀌지 않습니다.
- **알림 뒤 실행**: `ai.causeMode`에서 구독의 알림 뒤 실행은 AI Chat에서 새 문단에서 글을 시작하고, AI Chat과 알림 조사에서 답할 언어(AI Chat은 질문의 언어, 알림 조사는 설정의 보고서 언어)를 듣습니다. 그래서 한국어 답에 다른 언어 문장이 섞이지 않습니다. API 키 루프는 그대로입니다.

### 1.3 실시간 목록 소켓

- k8s-service는 요청한 실시간 목록 소켓(콘솔은 `alive=1`로 요청)에 ALIVE 프레임을 먼저 보내고 그 뒤 10초마다 보냅니다. 0.8.3에서는 25초 핑마다 하나를 보냈습니다. 프레임에는 그 박자가 적힙니다: `{"type":"ALIVE","path":"","query":"","everyMs":10000}`. 요청하지 않은 소켓은 전과 같은 프레임을 받습니다.
- 콘솔은 세 박자(30초) 동안 프레임이 없으면 소켓을 놓고 새로 엽니다. 0.8.3에서는 60초를 기다렸습니다. 20초 안에 열리지 않은 소켓도 k8s-service 릴리스와 상관없이 같게 놓으며, 페이지에 오류를 남기지 않습니다.
- 프레임에 박자가 없거나 박자가 1~25초 밖인 k8s-service에는 콘솔이 60초를 그대로 씁니다([3](#3-파드가-바뀌는-동안)).

### 1.4 화면

- AI Chat: 다른 대화에 있는 동안 서버가 거절한 질문은 그 대화를 다시 열 때 파일과 함께 입력창으로 돌아오고, 입력창 위 "보내지 못했습니다" 줄에 사유가 표시됩니다. 열려 있는 대화에서 거절된 질문도 입력창에 다른 파일이 없으면 파일이 함께 돌아옵니다. 0.8.3에서는 파일을 다시 첨부해야 했습니다. 떠 있는 채팅에서는 여전히 다시 첨부해야 합니다.
- 떠 있는 채팅: 추천 질문 단추로 보낸 질문을 서버가 거절하면, 그사이 입력한 글이 없을 때 입력창으로 돌아옵니다.
- 채팅 칩의 긴 파일 이름은 가운데를 줄여 확장자가 보입니다.
- 원인 답변의 제외한 가설 머리는 질문 언어와 상관없이 콘솔 언어로 표시됩니다.
- Cluster View의 파드 메뉴는 아무 스크롤에나 닫히지 않고, 페이지나 그 파드 카드를 담은 상자의 스크롤에 닫힙니다.
- Access review에서 상자보다 넓은 역할 표가 더는 페이지를 넓히지 않습니다.
- Helm values: `resource.secret.reveal` 권한이 없으면 Alertmanager 설정의 자격 증명 칸이 `<REDACTED:alertmanager_secret>`로 보입니다. 보인 자리에 그대로 둔 값은 저장해도 원래 값이 남습니다. 값이 여러 개인 헤더 `secrets` 목록에서 하나만 바꾸거나 빼면 어느 값인지 알 수 없어 저장이 거부되므로, 그 목록의 값을 모두 새로 쓰세요.
- Account → Color mode에 네 번째 선택지 고대비가 생겼습니다. 흰 바탕에 거의 검은 글자(7:1)입니다. 다른 모드처럼 브라우저에 저장되며 시스템의 대비 설정이 켜지 않습니다. 고대비를 고른 브라우저는 0.8.3으로 되돌리면 기본 색으로 보입니다.

### 1.5 메트릭과 끄기 목록

- k8s-service 파드마다 `/metrics`에 새 두 무리가 모든 계열 0으로 나옵니다. 서비스의 계열 수를 세는 대시보드나 알람은 이것을 봅니다.
- 이 릴리스가 쓰는 끄기 목록은 새 두 칸을 `true`일 때만 적습니다. 그래서 둘을 정하지 않은 목록은 0.8.3이 쓴 바이트와 같습니다.

### 1.6 차트에 든 PostgreSQL 이미지

차트는 이제 `images.postgres`를 PostgreSQL과 Alpine 버전을 고정한 `postgres:18.7-alpine3.24`로 둡니다. [0.8.2 쪽](upgrade-0.8.2.md#17-차트에-든-postgresql-이미지)이 0.8.2 다음 릴리스에서 한다고 적은 것입니다. 0.8.3은 새 PostgreSQL 18 · Alpine 빌드가 나올 때마다 옮겨 가는 태그 `postgres:18-alpine`을 썼습니다. 파드는 노드에 그 이름의 이미지가 없을 때만 받으므로, 노드마다 처음 받은 빌드에 머물렀습니다.

- 태그가 바뀌므로 `postgres` 파드가 업그레이드 중 한 번 다시 뜹니다. 하나씩 바꾸지 않고 통째로 바꿉니다(`Recreate`). 옛 파드가 멈춘 뒤 새 파드가 시작합니다. 새 파드가 준비될 때까지 로그인, 감사 행을 쓰는 모든 동작처럼 데이터베이스가 필요한 요청은 실패하고, 그사이 시작하는 Kubeast 파드는 데이터베이스를 기다립니다.
- 데이터는 볼륨에 그대로 있습니다. `postgres:18-alpine`으로 더 옛 PostgreSQL 18을 돌리던 노드는 같은 데이터 디렉터리에서 18.7을 시작합니다. PostgreSQL 18의 모든 릴리스가 그 디렉터리를 읽으므로 덤프도 이주도 없습니다.
- 노드가 미러나 허용 목록으로 이미지를 받는 설치는 업그레이드 전에 `postgres:18.7-alpine3.24`를 더합니다. 그러지 않으면 새 파드가 시작하지 못하고, 시작할 수 있을 때까지 데이터베이스가 멈춰 있습니다.
- `images.postgres`를 직접 지정했다면 업그레이드 후에도 지정한 이미지를 쓰고, 이 일로 파드가 다시 뜨지 않습니다. 바깥 데이터베이스(`postgresql.enabled: false`)에는 이 파드가 없습니다.
- Docker Compose도 같은 이미지를 씁니다. 이 릴리스로 처음 `docker compose up -d`를 하면 `postgres` 컨테이너가 한 번 바뀌고, 데이터는 `postgres_data` 볼륨에 그대로 있습니다.

### 1.7 쓰기 요청이 읽지 않는 필드

auth-service, k8s-service, session-service, tool-server의 쓰기 경로(`POST`, `PUT`, `PATCH`, `DELETE`)는 JSON 본문을 값 하나로 읽고, 그 값에는 경로가 읽는 필드만 있어야 합니다. 전에는 경로가 읽지 않는 필드를 버리고 그 필드 없이 요청을 실행했습니다. 그래서 철자가 틀린 필드(`replicas` 대신 `replica`)나 다른 주소로 간 본문이 그 필드가 없는 것처럼 실행됐습니다.

- 경로가 읽지 않는 필드가 본문 맨 위나 안의 객체에 있으면 400으로 거절하고 아무것도 실행하지 않습니다. 답은 경로가 읽지 못한 본문에 쓰던 글 뒤에 그 필드를 적습니다. k8s-service는 `{"detail": "invalid request body: unknown field \"replica\""}`, auth-service와 session-service는 `Invalid request body: unknown field "…"`, tool-server는 `{"error": "invalid json: unknown field \"…\""}`입니다.
- 본문을 받지 않는 경로(삭제, 재시작, cordon, 로그아웃)는 필드가 든 JSON 객체 본문을 거절합니다: `unknown field "…": this address takes no body`. 빈 본문과 `{}`는 전처럼 지나갑니다.
- 첫 JSON 값 뒤에 값이 하나 더 있는 본문도 400으로 거절합니다(`the body holds more than one JSON value`).
- 내용이 자유로운 필드는 어떤 키든 받습니다. 네임스페이스의 `labels`, 메시지의 `tool_calls`, 도구 호출의 `arguments`, YAML과 Helm values 글이 그렇습니다.
- 할 일: 이 API를 부르는 스크립트는 API가 문서에 적은 필드만 보냅니다. 경로마다 받는 입력은 [입력 규칙](input-rules.md)에 있습니다. 400이 적은 필드를 빼거나 문서대로 고치세요. 콘솔, AI 도구, MCP 서버, 이 저장소의 스크립트는 이미 그 필드만 보냅니다.

### 1.8 RBAC 변경 때 지우는 권한 확인 답

- 기본 설치의 동작이 바뀝니다. 사용자 본인으로 요청을 보내는 설치(`auth.impersonation.enabled`, 기본값)에서는 각 k8s-service 파드가 권한 확인 답을 보관하는 클러스터마다 RoleBinding, ClusterRoleBinding, Role, ClusterRole을 `kubeast:cache`로 watch하고 10분 동안 쓰지 않으면 멈춥니다. `kubeast:cluster-reader`는 v0.7.4부터 이 읽기를 허용하며 차트의 RBAC는 바뀌지 않습니다. 관리자가 바인딩이나 롤을 지우면 그것이 덮던 권한이 그 사람에게서 Pods 페이지, 노드·네임스페이스 목록, 대시보드 개수, 공유 읽기 모두에서 즉시 멈춥니다. 0.8.3에서는 최대 1분 동안 계속 보였습니다. 롤에서 뺀 규칙은 첫 변경이면 즉시, 그 뒤의 변경이면 1초 안에 반영되고, 롤 변경이 닿는 실시간 목록은 다음 훑기(5초)에 다시 물어봅니다. 규칙만 더하는 롤(`view`·`edit`·`admin`에 CRD가 더해짐)은 허락 답을 지우지 않습니다. 이 객체 밖에서 준 권한(인가 웹훅, Node authorizer)은 여전히 최대 1분 동안 반영됩니다.
- 메모리: 파드마다 주체, 가리키는 롤, 규칙만 남긴 객체를 들고 있으며 바인딩 5 000개와 롤 2 000개 클러스터에서 약 5~6 MiB이고 쓰는 클러스터마다 한 벌입니다(추정치이며 [아키텍처](architecture.md)의 설치 크기별 측정값에는 들어 있지 않습니다).
- 등록한 클러스터마다 확인합니다. `kubectl --context <cluster> auth can-i watch rolebindings -A --as=kubeast:cache --as-group=kubeast:viewer`가 `yes`여야 하고 `clusterrolebindings`, `roles`, `clusterroles`도 같습니다. v0.7.4 이전의 `impersonation-rbac.yaml`을 넣은 클러스터나 `auth.impersonation.clusterRoles: false`로 설치한 클러스터는 `no`이므로 현재 파일을 다시 넣으세요(`scripts/render-target-rbac.sh`). 그 전까지는 0.8.3처럼 답이 시간으로 끝나고 `kubeast_grant_watch_up{cluster}`는 0이며 k8s-service가 5분마다 로그 한 줄을 남깁니다.
- `kubeast_k8s_access_answers_dropped_total{reason}`와 `kubeast_grant_watch_up{cluster}`는 새 메트릭입니다([메트릭](metrics.md)).

### 1.9 Prometheus 즉시 질의 답

`GET /api/v1/cluster/prometheus/query`와 범위 없이 부르는 AI의 `prometheus_query`는 scalar·문자열 식을 오류 대신 값으로, 범위 벡터 식을 `0` 대신 `points`와 `null` 값으로 답합니다. 이런 식의 답을 읽는 스크립트는 `value` 대신 `points`나 `text`를 읽습니다. 벡터 답은 전과 같은 바이트입니다.

### 1.10 서비스마다 주 Secret에서 읽는 것

0.8.3에서는 ai-service · auth-service · session-service · tool-server · ModelConfig 컨트롤러 · 이주 Job(`migrations.mode: job`)이 주 Secret(`kubeast-secrets`, 또는 `secrets.existingSecret`의 Secret)을 통째로 환경 변수로 받았고, ai-service는 `ai.apiKeysSecret`도 통째로 받았습니다. 0.8.4부터는 k8s-service가 0.7.9부터 하던 대로 [직접 관리하는 Secret](configuration.md#직접-관리하는-secret)의 표에 있는 키만 이름으로 읽습니다. 기본 설치에서 서비스가 보는 값은 그대로이고, 쓰지 않는 키가 환경 변수에서 빠질 뿐입니다.

- 표에서 필수인 키는 Secret에 있어야 합니다. 없으면 그 파드는 `CreateContainerConfigError`에 머물고 롤아웃이 끝나지 않습니다. 0.8.3은 그 변수 없이 띄웠습니다. 차트가 그리는 Secret에는 모두 있습니다. `secrets.existingSecret`의 Secret은 업그레이드 전에 확인하세요. 키 이름만 보는 명령은 [0.7.9 문서 1.4](upgrade-0.7.9.md)에 있습니다.
- `AI_APPROVAL_SECRET`은 없어도 됩니다. 없으면 ai-service와 tool-server는 0.8.3처럼 뜨고, AI의 쓰기 도구는 503으로 거절됩니다.
- `ai.apiKeysSecret`: 값이 있으면 ai-service는 0.8.3처럼 그 Secret을 통째로 받고, 모델 키(`OPENAI_API_KEY` · `ANTHROPIC_API_KEY` · `GEMINI_API_KEY` · `CLAUDE_CODE_OAUTH_TOKEN`)를 주 Secret에서 읽지 않습니다. `ai.openaiApiKey` 등은 주 Secret에 씁니다. AI가 쓰는 모델 키를 모두 `ai.apiKeysSecret`에 넣거나 비워 두세요.
- **`KUBEAST_AI_KEY_*`는 올리기 전에 `ai.apiKeysSecret`으로 옮기세요.** 모델 설정의 `api_key_env`는 위 네 이름 말고 `KUBEAST_AI_KEY_<이름>` 변수도 가리킬 수 있습니다(Azure 기본은 `KUBEAST_AI_KEY_AZURE`). 렌더할 때는 그 이름을 알 수 없어서, 주 Secret에 둔 것은 ai-service 환경에서 빠지고 그 모델은 "environment variable … is not set in ai-service"로 실패합니다. `ai.apiKeysSecret`에 있으면 전처럼 들어갑니다.
- 그 밖에 이 서비스들을 위해 주 Secret에 넣어 둔 키는 더 이상 읽히지 않습니다. `kubeast-config`의 키와 같은 이름으로 그 값을 대신하던 키와 소문자 `http_proxy`도 그렇습니다.
- 차트에는 서비스에 직접 변수를 주는 값(`extraEnv` · `extraEnvFrom`)이 없습니다. 위에 없는 키는 values로 되살릴 길이 없고, 되살리려면 차트를 바꿔야 합니다. 키와 서비스를 적어 이슈로 알려 주세요.
- Redis 사용자: 사용자별 키가 주 Secret에 있어도(`redis.acl.existingSecretHasKeys: true`) 어떤 백엔드도 남의 비밀번호를 갖지 않게 되어, 설치 안내의 그 경고는 없어졌습니다.
- 파드는 스펙이 바뀌어 어차피 다시 뜹니다. 파드가 가진 변수 이름은 `kubectl -n kubeast get deploy auth-service -o jsonpath='{.spec.template.spec.containers[0].env[*].name}'`으로 봅니다(값은 나오지 않습니다).

### 1.11 새 AI 값 둘

`ai.causeCounterCheck`와 `ai.causeBriefPath`는 새 alpha 값이고, 0.8.3 값을 그대로 이어 받아도(`--reset-then-reuse-values`) 같습니다. `ai.causeBriefPath`는 기본 켬이라 [1.16](#116-ai-값-기본-켬) 목록에 있고, `ai.causeCounterCheck`는 끔입니다. 기본값은 [설정](configuration.md)에 있습니다.

- 둘 다 `ai.causeMode`를 켠 때만 동작합니다. 그것을 끄면 값을 켜도 달라지는 것이 없습니다.
- `ai.causeCounterCheck`: AI Chat에서 가설이 주 원인을 대는데 다른 가설이 열려 있거나 확인이 무언가 찾은 답은 남기기 전에 모델 호출을 하나 더 받습니다. 도구도 답의 글도 없습니다. 주 원인이 반증됐거나 안 읽은 대상을 읽어야 한다고 하면 알림 하나와 한 턴을 더 돌며 두 번의 알림 안에 듭니다. 답마다 한 번, API 키와 구독이 같습니다.
- `ai.causeBriefPath`: AI Chat에서 사건 요약에 질문한 워크로드의 요청 길 절(앞 Service, 부르는 Service의 준비 파드·NetworkPolicy·Warning 이벤트·바뀐 것. 읽기 2개 더, 도구 결과 길이 안, 기본 12,000자)이 들어가고 가설 규칙이 그 길 위 Service 가설 하나를 요구합니다. 읽기를 강제하지 않고 알림도 더하지 않습니다.
- 꺼진 쪽을 써 보려면 `--set ai.causeMode=true --set ai.causeCounterCheck=true`. 둘 다 [설정](configuration.md)에 있습니다.

### 1.12 새 스위치 셋, 끔

`ai.causePathObjects`, `ai.causeReadScope`, `features.traceStore.backend: jaeger`(와 `features.traceStore.jaeger.services`)는 새 alpha 값입니다. 셋 모두 기본은 끔이며, 0.8.3 값을 그대로 이어 받아도(`--reset-then-reuse-values`) 끔입니다. 기본은 `ai.causePathObjects: false`, `ai.causeReadScope: false`, `features.traceStore.backend: tempo`입니다. 끄면 차트는 전과 같은 것을 렌더하고, 올릴 때 할 일은 없습니다.

- `ai.causePathObjects`는 `ai.causeMode`를 켠 때만 동작합니다. 지금까지의 결과가 이름으로 댄 증상 길 위 객체(고장 난 파드 앞의 Service, 그것이 부르는 Service와 그 워크로드의 로그, 고장 난 워크로드의 스펙, 어드미션 웹훅 설정, 클러스터 DNS ConfigMap, issue 행이 표시한 객체, 길 위 다른 워크로드의 스펙, 고장 난 워크로드의 스펙이 읽는 ConfigMap. Secret은 넣지 않습니다)를 이름으로 셉니다. 그 종류의 목록 읽기나 같은 종류 다른 객체의 읽기로는 그 축이 읽힌 것이 되지 않고, 답 앞의 알림이 안 연 것을 최대 넷까지 적습니다. 읽기를 따로 더하지 않고 답이 받을 수 있는 알림 두 번 안에 듭니다.
- `ai.causeReadScope`는 `ai.causeMode`를 켠 때만 동작합니다. AI Chat의 답이 서버가 호출 인자와 결과 머리에서 쓴 절(로그·메트릭·이벤트·타임라인·트레이스 읽기마다 무엇을 덮었는지, 지금 상태 읽기의 횟수)로 끝나고, 알림 조사 보고서도 같은 줄로 끝납니다. 규칙 한 줄이 어떤 결과에도 안 보이는 원인 단계는 추정이라고 쓰게 합니다. 호출이나 읽기를 더하지 않습니다.
- `features.traceStore.backend: jaeger`는 Tempo API 대신 Jaeger query의 api_v3(HTTP)를 트레이스 저장소로 읽습니다. Jaeger 1.57에서만 시험했고 2.x는 확인하지 못했습니다. `features.traceStore.url`로 읽거나, `features.traceStore.jaeger.services`(`<namespace>/<service>:<port>[/path]` 최대 5개)를 쓰면 각 클러스터의 API 서버를 거쳐 그 사람으로 읽습니다(`services/proxy`의 `get`, [대상 클러스터 요구 사항](cluster-requirements.md)). `url`과 `jaeger.services`를 같이 쓰거나 tenant를 주면 거절합니다. `features.traceStore.enabled`는 켜기 전까지 끔이고 tool-server는 바뀌지 않습니다.
- URL로 읽으면 서비스 이름 목록(`service.name`의 `traces_tags`)은 제공하지 않습니다. Jaeger의 목록에는 클러스터가 없기 때문입니다. 검색과 ID로 읽는 트레이스는 이전처럼 클러스터 속성으로 한정됩니다.
- Jaeger일 때 anomaly 순위의 트레이스 검사는 돌지 않습니다. "Jaeger 저장소는 이 검사를 제공하지 않는다"는 글과 함께 돌지 않음으로 적히고, 그것을 위해 저장소를 읽지도 않습니다.
- `ai.traceSpanTable`은 바뀌지 않았고 기본은 끔입니다.
- 써 보려면 `--set ai.causeMode=true --set ai.causePathObjects=true --set ai.causeReadScope=true`, 그리고 다른 `features.traceStore` 값과 함께 `--set features.traceStore.backend=jaeger`. [설정](configuration.md)에 있습니다.

### 1.13 VictoriaLogs를 로그 저장소로, 끔

`features.logSearch.backend`는 이제 `victorialogs`도 받으며 기본은 `loki`이고, 0.8.3에서 이어 온 값에도 그렇습니다. Loki를 읽는 설치는 할 일이 없습니다. 화면 · 요청 · 답 · 테넌트 검사가 0.8.3과 같습니다.

VictoriaLogs(v1.55.0 이상, alpha)를 대신 읽으려면 값 셋을 함께 바꿉니다. 이 값들은 설치의 종류를 정하고, 자체 저장소 값에 앞머리가 없는 모든 클러스터가 그 종류를 읽습니다(클러스터가 자기 종류를 적을 수도 있습니다. 아래).

- `features.logSearch.backend: victorialogs`
- `features.logSearch.labels`를 수집기가 보내는 점 든 이름으로: `k8s.cluster.name`, `k8s.namespace.name`, `k8s.pod.name`, `k8s.container.name`, `service.name`(클러스터와 네임스페이스 칸은 스트림 칸이어야 합니다. [cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha))
- 테넌트(`features.logSearch.tenant`와 클러스터마다의 값)를 `AccountID` 또는 `AccountID:ProjectID`(숫자)로, 또는 비움. `features.logSearch.queryMaxBytes`는 0 그대로

그다음 `--reset-then-reuse-values`로 업그레이드합니다. 이주는 없습니다. 등록한 클러스터의 주소 · Service · 클러스터 레이블 값은 그대로입니다. Loki 이름으로 저장된 테넌트는 VictoriaLogs를 읽는 클러스터의 다음 저장 때 거절되므로 먼저 바꿉니다.

일부 클러스터만 다른 종류로 읽으려면 클러스터를 편집(관리 → 클러스터 → 편집)해 **저장소 종류**를 고르거나, 주소나 Service 값 앞머리를 직접 적습니다: `victorialogs+https://…`, `loki+loki/loki:3100`([cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha)). 앞머리 없는 값은 설치의 종류를 읽고, 이 버전 이전에 저장된 값에는 앞머리가 없으므로 이주는 없으며 앞머리를 쓰지 않는 설치는 전처럼 읽습니다. 테넌트 · 레이블 이름 · `queryMaxBytes`는 그 페이지대로 클러스터 저장소의 종류를 따릅니다.

### 1.14 클러스터마다 트레이스 저장소

이주 38(`00038_cluster_trace_store.sql`)은 `clusters`에 널 허용 `VARCHAR` 칸 다섯 개를 더합니다: `trace_store_url`, `trace_store_service`, `trace_store_auth_secret_name`, `trace_store_tenant`, `trace_store_cluster_value`. 기본값 · 제약 · 색인이 없고, 업그레이드 뒤 모든 행이 NULL입니다. 37을 적용하던 같은 `auth-service` 시작 또는 이주 Job이 적용하고, 다른 서비스는 38을 기다립니다.

- 다섯 칸이 빈 클러스터는 0.8.3처럼 설치의 `features.traceStore`를 읽습니다. 저장소로 가는 요청, k8s-service의 답, AI 도구의 글과 결과가 바이트 그대로입니다. Tempo 하나나 Jaeger 하나를 쓰는 설치는 할 일이 없습니다.
- 클러스터에 자기 저장소를 주려면 클러스터를 편집(Admin → Clusters → 편집 → 트레이스 저장소, `features.traceStore.enabled`가 켜져 있을 때 보임)하고 Tempo, Jaeger, VictoriaTraces 중 하나를 고릅니다. 값은 종류를 앞머리로 붙여 저장됩니다: `tempo+http://…`, `jaeger+<네임스페이스>/<서비스>:<포트>`, `victoriatraces+http://…`. 앞머리는 꼭 있어야 합니다. 클러스터 값도 꼭 필요합니다. 그 클러스터 자기 값이 들어가지 않은 검색은 만들지 않기 때문입니다([cluster-requirements.md §14](cluster-requirements.md)).
- 클러스터 자기 저장소가 설치 것보다 먼저입니다. 둘을 합치지 않으며, 설치 `features.traceStore.clusters`의 값이 아니라 그 클러스터의 `trace_store_cluster_value`를 씁니다.
- VictoriaTraces(v0.13.0에서 시험, 알파)는 Tempo API(`/select/tempo`)로 읽습니다. 테넌트는 `AccountID` 또는 `AccountID:ProjectID`(숫자, 4294967295 이하)이고 `AccountID` · `ProjectID` 머리글로 보냅니다. `||`가 든 TraceQL 질의는 이 저장소에 거절됩니다.
- 차트는 `features.traceStore.backend: victoriatraces`를 받고, `url` · `jaeger.services` · `clusters`가 모두 비어도 받습니다(클러스터마다 자기 저장소). `url`이나 `jaeger.services`만 있고 `clusters`가 비면 지금처럼 거절합니다.
- 클러스터 트레이스 저장소의 인증은 Kubeast 네임스페이스의 Secret `cluster-tracestore-<id>`(열쇠 `authorization`)입니다.

### 1.15 AI 트레이스 답의 GenAI 내용

트레이스 도구(`traces_search` · `traces_get` · `traces_tags` · `traces_metrics` · `traces_compare`와 트레이스 인사이트)는 스팬의 내용을 AI 컨텍스트에 넣지 않습니다.
GenAI · OpenInference · OpenLLMetry 속성 규약에서 모델에게 묻고 답한 글(예: `gen_ai.input.messages` · `gen_ai.output.messages` · `input.value` · `output.value` · `traceloop.entity.input`)은 속성 값 · 태그 값 · 시리즈 레이블에서 `[redacted: gen_ai content]`로 바뀝니다.
모델 이름 · 토큰 수 · 시간 · 역할은 그대로입니다. 정할 값은 없습니다.

- 그런 속성이 없는 답은 클러스터 전용 트레이스 저장소를 써도 0.8.3과 같은 바이트입니다([1.14](#114-클러스터마다-트레이스-저장소)).
- 이 속성에 거는 TraceQL 조건은 그대로 맞고, 그때 AI는 글이 아니라 트레이스가 맞았다는 사실만 봅니다.
- 업그레이드 전에 저장된 대화는 저장된 도구 결과를 그대로 갖습니다.

### 1.16 AI 값 기본 켬

**0.8.3 값을 그대로 두면 올린 뒤 AI 기능이 켜집니다.** 0.8.3에서 꺼 있었거나 없던 아래 `ai.*` 값은 0.8.4에서 기본이 `true`이고, `--reset-then-reuse-values`로 올리면 직접 정하지 않은 값은 모두 새 기본을 받습니다.

`refuseRepeatedReads`, `toolResultDetails`, `findNamespaces`, `pastHints`, `logReadWhole`, `yamlSpecFirst`, `timelineChanges`, `timelineChangesMore`, `quietChanges`, `faultOnset`, `causeBriefPath`, `causeDiscovery`, `causeMode`, `causeLeanNote`, `causeOneNote`, `causeMetricsFallback`, `causeReverted`, `causeShortTail`, `causeNoteKeepsForm`, `causeNoteDraftAtLimit`, `windowValues`, `windowValuesScoped`, `causeNoteTargetOnly`, `causeNoteKeepDraft`, `causeToolDiscovery`, `causeNoteTurns`, `causeTimeMatch`, `windowValuesGaugeAverage`, `causeDefectNamed`, `alertWhyOrder`, `issuesEndedByObject`, `silenceScopeAll`, `alertWhyTiming`, `endedAcrossTools`, `changeLimitEffect`, `metricsAbsentPrometheus`, `metricNameParts`, `causeNoNote`, `causeClosingObject`, `causeEvidenceVerbatim`, `causeClosingJson`, `causeJsonQuotes`, `causeJsonFirst`, `causeClosingLabel`, `anomalyWorkloadPeaks`, `causeAnswerShort`, `alertRouting`, `causeCurrentStateFirst`, `emptyResultWhy`, `storeWarnings`, `emptyResultWhyRead`, `emptyResultKube`, `traceInsights`.

- 보이는 것: 왜 실패하는지 묻는 AI Chat 질문과 모든 알림 조사가 원인 질문 모드(`ai.causeMode`)로 돕니다. 도구를 더 부르고 답 앞에 모델 호출이 한 번 더 있어 토큰이 늘고 답이 늦어집니다. 도구 답이 빈 까닭과 잘린 몫을 말하고, 파드 로그는 전체를 읽고, 타임라인의 변경 보기가 모델에게 열립니다. 값마다의 설명은 [설정](configuration.md)에 있습니다.
- 클러스터에서 값 목록 밖의 것을 새로 읽지는 않습니다. AI가 답하려면 여전히 모델과 키(또는 Claude 구독)가 필요하고, `ai.enabled: false`면 이 중 아무것도 돌지 않습니다.
- 0.8.3 동작을 지키려면 목록의 값을 모두 values에서 `false`로 둡니다. `--set ai.causeMode=false`만으로는 모자랍니다. 목록의 다른 값은 `ai.causeMode`를 보지 않고 자기 스위치만 보므로, 도구 답의 꼴, 로그 읽기 범위, 추가 읽기가 그대로 바뀝니다. 예:

  ```yaml
  ai:
    causeMode: false
    logReadWhole: false
    toolResultDetails: false
    findNamespaces: false
    pastHints: false
    yamlSpecFirst: false
    quietChanges: false
    emptyResultWhy: false
    emptyResultKube: false
    refuseRepeatedReads: false
    timelineChanges: false
    traceInsights: false
    alertRouting: false
    windowValues: false
  ```

  목록의 나머지 이름도 같게 둡니다.
- 0.8.3의 값 파일을 통째로 복사해 쓰면(`chartVersion`과 이미지 태그는 뺀 채), 0.8.3에 있던 값은 파일에 적힌 `false`가 그대로 남고 파일에 없는 값만 새 기본을 받습니다. 목록의 일부는 꺼진 채, 나머지는 켜집니다. 목록의 값을 직접 모두 정하세요.
- Docker Compose는 차트와 다릅니다. Compose 파일은 `AI_CAUSE_MODE`와 `AI_LOG_READ_WHOLE`만 이름으로 두고(직접 정하지 않으면 둘 다 `false`) 이 목록의 다른 스위치는 두지 않으므로, Compose 설치에서는 꺼진 채입니다. 목록을 켜는 쪽은 차트뿐입니다.
- 계속 기본 끔: `ai.causeNaming`, `ai.edgeGap`, `ai.askOnceMore`, `ai.causeQuestions`, `ai.causeReadScope`, `ai.causeNoiseGuard`, `ai.decisiveLines`, `ai.causePathObjects`, `ai.causeTraceFirst`, `ai.traceSpanTable`, `ai.latencySourceFind`, `ai.causeEndedNote`, `ai.causeEndedFirst`, `ai.causeEndedSaid`, `ai.causeQuestionWider`, `ai.causeCounterCheck`, `ai.causeValueLight`, `ai.toolResultsCompact`. 기본값 전체 표는 [설정](configuration.md)에 있습니다.

### 1.17 스위치 없이 동작하는 것

0.8.4의 몇 가지는 끄는 값이 없어, 파드가 0.8.4로 돌면 바로 동작합니다.

- 답 평가(AI Chat의 좋음·나쁨 단추): 로그인한 사람의 평가가 바로 `ai_answer_feedback`에 저장되고, auth-service의 AI Usage가 이를 읽습니다([기능](features.md)).
- 다음 모델 목록: 저장된 모델 설정을 고를 때마다 `model_fallbacks`를 읽습니다.
- 알림 받은편지함의 **Incidents** 탭은 고정 규칙으로 알림을 묶으며 모델을 부르지 않습니다([AI 알림](ai-alerts.md)).

### 1.18 /health 답

- k8s-service `/health`의 `audit` 블록에서 `last_error`가 없어집니다. `writer`·`fail_closed`·`ready`·`write_failures`·`last_error_at`는 그대로이고, 감사 쓰기 실패의 오류 글은 로그에 있습니다.
- auth-service와 session-service의 `/health`는 `database`를 `connected` 또는 `error`로만 답합니다. 이전에는 `error: `에 드라이버 메시지 앞부분이 붙었습니다.
- `last_error`나 `error: ` 뒤의 글을 읽는 감시 대본은 `last_error_at`이나 로그를 읽도록 바꾸세요.

### 1.19 리다이렉트하는 감사 sink 웹훅

- 감사 sink의 웹훅이 리다이렉트를 따라가지 않습니다. 301 · 302 · 303으로 답하는 주소는 감사 행을 받은 적이 없는데도, 넘어간 주소가 2xx로 답하면 보낸 것으로 셌습니다. 그 행은 다시 보내지 않습니다. 307 · 308로 답하는 주소는 행을 넘겨 주었지만 0.8.4부터는 넘기지 않습니다.
- 올리기 전에 웹훅 sink마다 주소를 확인하고, 리다이렉트하는 주소면 최종 주소로 바꾸세요(예: `http://`가 `https://`로 넘어가는 경우). 주소는 sink의 Secret이나 `webhook.url`에 있습니다.
- 바꾸기 전까지는 보내기가 실패해 다시 시도하고, sink의 `last_error`에 리다이렉트라고 나옵니다. 행은 감사 로그에서 기다렸다가 주소를 바꾸면 나갑니다. auth-service는 sink의 Secret을 시작할 때 읽으므로 Secret만 바꿨다면 다시 시작하세요: `kubectl -n kubeast rollout restart deployment/auth-service`. `webhook.url`을 `helm upgrade`로 바꾸면 저절로 다시 뜹니다.

## 2. 첫 행 켜기

`firstRows`를 켜면 목록 읽기를 나눠 쓰는 종류의 실시간 목록이, 화면이 목록을 직접 읽는 대신 `listReads`가 하는 `kubeast:cache` 목록 읽기 한 번에서 이미 열린 WebSocket으로 첫 행을 받습니다. 사람마다 먼저 공유 목록 읽기와 같은 확인을 거치고, 그 사람의 목록이 물은 뒤에 시작한 읽기만 그 사람에게 갑니다. 첫 행을 받을 수 없는 목록은 `ROWS_NONE`을 받고 화면은 전처럼 목록을 읽습니다([설정](configuration.md)). 화면은 `GET /api/v1/cluster/features`가 답한 뒤에만 첫 행을 묻습니다([3](#3-파드가-바뀌는-동안)). 그래서 페이지와 함께 열리는 목록(새로 고침, 또는 주소를 바로 열 때)은 직접 읽지만, 그 응답이 먼저 오면 첫 행을 받을 수도 있습니다. 어느 쪽이든 보이는 행은 같습니다. 그 뒤 콘솔 안에서 연 목록과 소켓이 다시 붙을 때 다시 묻는 목록은 첫 행을 받습니다.

1. `firstRows`는 `listReads`가 있어야 하고, `listReads`는 `enabled` · `nodes` · `clusterScoped`(네임스페이스 종류는 `namespaced`도)가 있어야 합니다. 차트는 `listReads` 없이 `firstRows`를 켠 렌더와 `firstRows` 없이 `firstRowsCheck`를 켠 렌더를 멈춥니다.

   ```yaml
   features:
     sharedWatch:
       enabled: true
       nodes: true
       clusterScoped: true
       namespaced: true
       listReads: true
       firstRows: true
       firstRowsCheck: true   # 처음 켜 볼 때: 목록마다 그 사람으로 한 번 더 읽음
   ```

2. `--reset-then-reuse-values`로 업그레이드합니다. k8s-service에 `SHARED_WATCH_FIRST_ROWS` · `SHARED_WATCH_FIRST_ROWS_CHECK`가 생겨 파드가 한 번 바뀝니다.
3. `firstRowsCheck`를 켜면 첫 행은 그 사람 자기 읽기가 같은 바이트를 줄 때만 갑니다. `kubeast_shared_first_rows_check_total{result="differ"}`는 0이어야 합니다. `differ`는 두 길이 · 행 수 · 두 읽기가 처음 다른 자리를 적은 로그 한 줄을 남기고 행은 적지 않습니다. 대조 모드는 목록마다 두 번 읽으므로, 자기 설치의 몰림에서 한동안 돌린 뒤 `firstRowsCheck`를 끄세요.
4. 사람들이 목록을 여는 동안 `kubeast_shared_first_rows_total{result="sent"}`가 늘어납니다. `none` · `dropped`의 까닭은 어느 목록이 왜 아직 전처럼 읽는지 알려 줍니다([메트릭](metrics.md)). 2 MiB보다 긴 목록은 늘 전처럼 읽고(`big`), 256 KiB보다 긴 목록은 프레임 여럿으로 옵니다. watch가 거절된 목록(한도, 권한)은 서버가 그 watch에 다르게 답할 때까지 읽을 때마다 바로 읽고, 열린 뒤 5초 안에 프레임이 하나도 오지 않은 소켓의 목록도 바로 읽습니다. 보이지 않는 탭에서 차례에 첫 행이 오지 않은 목록은 화면의 행을 그대로 두고 탭이 보일 때 한 번 읽습니다. 0.8.3에서 RESYNC 뒤 읽기와 같습니다. 그 뒤 탭이 아직 숨은 채로 뒤 차례에서 첫 행이 오면 그 행을 받고, 탭이 보일 때 읽지 않습니다. 그 사이 바로 읽은 목록(거절)도 탭이 보일 때 다시 읽지 않습니다.

## 3. 파드가 바뀌는 동안

- 화면은 `GET /api/v1/cluster/features`가 `firstRows`라고 한 뒤에만 첫 행을 묻습니다. 켠 파드와 끈 파드가 함께 도는 동안(켜거나 끌 때, 0.8.3으로 되돌릴 때) 첫 행을 보내지 않는 파드에 물은 화면은 목록을 직접 읽습니다. 공유 watch 목록은 그 파드가 첫 행 없는 RESYNC를 보내므로 바로, 아직 갱신이 없는 자기 watch 목록은 15초까지 기다린 뒤 읽습니다.
- 0.8.3 화면은 첫 행을 묻지 않으므로 어느 파드에서나 전처럼 목록을 읽습니다.
- 어느 경우든 화면이 보여 주는 행은 그 사람 자기 읽기이거나, 그 사람의 확인을 통과한 첫 행입니다.
- **실시간 목록 소켓**: 소켓마다 닿은 k8s-service의 첫 프레임에서 기다림을 정하므로, 다른 릴리스의 파드로 다시 붙은 소켓은 그 파드의 것을 씁니다.
  - 0.8.4 k8s-service 앞의 0.8.3 콘솔(업그레이드 전에 연 탭, 새로 고칠 때까지)은 ALIVE 프레임을 type으로 읽고 `everyMs`는 무시합니다. 60초 기다림과 첫 프레임 10초 기다림을 그대로 쓰고, 열기 20초 기다림은 없습니다. 업그레이드 응답이 끝내 오지 않는 소켓은 0.8.3처럼 게이트웨이의 75초를 기다립니다.
  - 0.8.3 k8s-service(아직 안 바뀐 파드, 또는 되돌린 뒤) 앞의 0.8.4 콘솔은 박자가 없는 프레임을 받으므로 그 소켓에는 60초를 씁니다. 열기 20초 기다림은 서버와 상관없이 적용됩니다.
- **Restart 키**: k8s-service, tool-server, ai-service 파드가 모두 0.8.4가 되기 전에는 키만으로 한 재시작이 0.8.3 파드에 닿을 수 있고, 그 파드는 해당 종류의 edit을 요구하며 403으로 거절합니다. 0.8.3 콘솔은 키만 가진 역할에 재시작을 보여 주지 않습니다.
- **차트에 든 PostgreSQL**: 새 이미지로 파드가 한 번 바뀌고, 새 파드가 시작하는 동안 데이터베이스가 필요한 요청은 실패합니다([1.6](#16-차트에-든-postgresql-이미지)).
- **쓰기 요청이 읽지 않는 필드**: 0.8.4 파드가 그런 필드로 거절하는 요청을 0.8.3 파드는 실행합니다. 그래서 그런 필드를 보내는 스크립트는 모든 파드가 0.8.4가 될 때까지 어떤 호출은 400을, 어떤 호출은 아닌 답을 받습니다([1.7](#17-쓰기-요청이-읽지-않는-필드)).

### 3.1 Deployment가 교체되는 동안의 로그인

권한이 로그인 쿠키에 브라우저가 담아 주는 3,800바이트에 들어가지 않는 사람은 권한을 하나도 담지 않은 토큰(claim `gl`)을 받고, 모든 서비스가 권한을 auth-service에서 읽습니다. 이 claim을 아직 모르는 서비스(업그레이드로 아직 교체되지 않은 파드)는 그 토큰을 권한이 없는 토큰으로 보고 403으로 답합니다.

- **누가.** 0.8.4 방식으로 쓴 권한이 차트의 4096비트 서명 키로 3,800바이트를 넘는 사람입니다. 몇 개 클러스터에 Write와 Read가 섞인 경우, 또는 ID가 UUID인 클러스터 네 개의 Read가 그렇습니다(ID가 짧으면 더 많은 클러스터에서). 이런 사람은 0.8.3에서 로그인이 되지 않았습니다. 토큰은 로그인하거나 갱신할 때 만들어지며 몇 분마다입니다. API 키를 교환해 받는 토큰과 OAuth(MCP) grant의 액세스 토큰도 같습니다. 같은 규칙(권한이 들어가지 않을 때)으로 표시가 붙으므로, 업그레이드 중에 만든 토큰은 아직 교체되지 않은 서비스에서 403을 받습니다. 업그레이드 전에 만든 토큰은 권한을 모두 담고 있어 그대로 동작합니다.
- **언제까지.** 릴리스의 모든 Deployment(auth-service 포함) 교체가 끝날 때까지입니다. Deployment마다 따로 교체되므로 그 서비스, 또는 권한을 물어보는 auth-service에 옛 파드가 남아 있는 동안 그 서비스가 403으로 답합니다. 다시 로그인해도 같습니다. 아직 교체되지 않은 auth-service 파드에 닿은 로그인은 토큰을 받지 못하고 0.8.3처럼 500 "Sign-in token too large"로 답합니다.
- **할 일.** 교체가 끝나기를 기다립니다(각 Deployment의 `kubectl rollout status`). 그 밖에 할 일은 없고, 끝난 뒤 다시 로그인할 필요도 없습니다.

## 4. 끄기

- 서버가 도는 중: `PUT /api/v1/sharedwatch/off`에 `{"off": {"firstRows": true}, "reason": "…"}`. k8s-service마다 약 6초 안에 읽고, 그때부터 목록마다 다음 차례는 `ROWS_NONE`을 받고 화면이 목록을 직접 읽습니다. 목록 읽기와 watch 공유는 그대로입니다([운영](operations.md)).
- 차트에서: `firstRows: false`로 업그레이드합니다. k8s-service 파드가 바뀌고, `GET /api/v1/cluster/features`가 더는 그렇게 말하지 않으면 화면이 묻지 않습니다.

## 5. 0.8.3으로 되돌리기

```bash
helm history kubeast -n kubeast                        # 0.8.3의 revision
helm rollback kubeast <revision> -n kubeast
```

- **로그인**: 권한이 3,800바이트를 넘는 사람은 0.8.4에서 권한 대신 `gl: 1` 표시가 있는 토큰으로 로그인합니다([3.1](#31-deployment가-교체되는-동안의-로그인)). 0.8.3은 이 표시를 모르고 토큰의 빈 권한을 그대로 읽으므로, 되돌린 뒤 이 사람은 403을 받고 다시 로그인해도 0.8.3의 쿠키 한도 때문에 소용이 없습니다. 되돌리기 전에 이런 사람의 역할을 줄여 권한이 3,800바이트 안에 들게 하세요.
- **데이터베이스**: 되돌릴 것이 없습니다. 이주 38의 다섯 칸은 `clusters`에 남고, 이주 39~43의 테이블과 칸도 남으며, 스키마는 43 그대로입니다. 0.8.3은 요구하는 판(37)보다 DB가 앞서 있으면 아무것도 적용하지 않고 시작하며, `clusters`를 칸 이름으로 읽으므로 새 칸을 무시합니다. 클러스터 목록과 표시 이름 고침은 0.8.3에서도 되고, 저장해 둔 트레이스 저장소 값은 칸에 그대로 남습니다. 다시 올리면 그 클러스터가 자기 저장소를 다시 읽습니다.
- **트레이스 저장소 인증 Secret**: 0.8.3이 도는 동안 지운 클러스터는 `cluster-tracestore-<id>` Secret을 남깁니다(0.8.3은 그 이름을 모릅니다). 손으로 지우세요(`kubectl -n kubeast delete secret cluster-tracestore-<id>`). 0.8.4에서 자기 트레이스 저장소를 받은 클러스터는 0.8.3에서 설치의 `features.traceStore`를 다시 읽고, 설치에 없으면 트레이스 조회가 없습니다.
- **차트에 든 PostgreSQL**은 `postgres:18-alpine`으로 돌아가므로 파드가 한 번 더 다시 뜹니다. 데이터는 볼륨에 그대로 있습니다.
- **공유 실시간 목록**: 0.8.3은 화면이 보내는 `rows` 칸을 없는 것으로 읽고, `firstRows`나 `checkFirstRows`가 든 끄기 목록은 그 칸 없이 읽습니다. 파드가 바뀌고 나면 화면은 0.8.3처럼 목록을 읽습니다([3](#3-파드가-바뀌는-동안)).
- **Restart 키**는 다시 아무것도 열지 않습니다. 키만으로 재시작하던 역할은 단추와 AI 모두에서 재시작을 잃습니다.
- **쓰기 요청이 읽지 않는 필드**는 다시 버려지고, 요청은 그 필드 없이 실행됩니다.
- **Secret 키**: `helm rollback`하면 ai-service · auth-service · session-service · tool-server · ModelConfig 컨트롤러 · 이주 Job이 다시 주 Secret 전체(ai-service는 `ai.apiKeysSecret`도)를 환경 변수로 받습니다.
- **권한 확인 답**: k8s-service가 RBAC 객체 watch를 멈추므로, 관리자가 지운 바인딩이나 롤이 덮던 권한이 다시 최대 1분 뒤에야 멈춥니다.
- **Claude 구독**: 0.8.3은 설정의 답변 길이를 쓰지 않고, 실행마다 임시 디렉터리에 세션 기록을 쓰고, 실패한 실행의 토큰을 세지 않으며, Claude Code가 이어 쓰기를 그만둔 답을 실패로 보여 줍니다. 원인 결론에 고른 Claude 구독은 그대로 골라져 있고, 0.8.3은 읽은 모델의 답을 남기며 기록에 `unusable`이라고 적습니다.
- **실시간 목록 소켓**: 0.8.3 콘솔은 다시 60초를 기다립니다([3](#3-파드가-바뀌는-동안)).
