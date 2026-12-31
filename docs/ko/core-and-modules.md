[English](../core-and-modules.md) | **한국어**

# 코어와 모듈

Kubeast는 코어 하나와 모듈 네 개로 구성됩니다. 서비스별 역할은 [아키텍처](architecture.md#서비스-구성)를 참고하세요.

## 부분

| 부분 | 들어 있는 것 | 지금 |
| --- | --- | --- |
| 코어 | `auth-service`(로그인, OIDC, 역할, 토큰, 감사 로그, 클러스터 레지스트리), `services/pkg`의 공용 Go 코드, 화면의 틀(레이아웃, 로그인, 설정, 모듈 레지스트리), `gateway`, PostgreSQL과 Redis | 다 있습니다. 모듈 레지스트리에는 console과 dashboards가 있습니다 |
| `console` 모듈 | `k8s-service`와 `k8s-service-stream`, `tool-server`, `ai-service`, `session-service`(채팅 기록), `model-config-controller`, `services/netpol-oracle`·`services/k8s-service-go/internal/promscope/oracle`(시험 전용): 지금 Kubeast의 기능 전부 | 있으며 늘 켜져 있습니다. 기능 스위치(`ai.enabled`, `features.*`, `streams.enabled`)는 이름을 그대로 둡니다 |
| `dashboards` 모듈 | `dashboards-service`(대시보드, 그 뒤의 질의, 가져오기, AI 빌더)와 그 화면 | 코드는 `services/dashboards-service-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿이 있고 기본값에서는 꺼져 있습니다. 켜면 서비스가 `/api/v1/dashboards`에서 대시보드와 그 버전, Grafana 가져오기와 내보내기를 다루고, 화면이 대시보드를 목록으로 보이고 열고 편집하고 가져오고 내보내며 Explore를 돌리고(Observability > Dashboards · Explore), 채팅이 AI 도구 열 개를 주며, 그 가운데 대시보드 쓰기 넷은 AI 빌더가 카드 전에 확인합니다([대시보드](dashboards.md)) |
| `deploy` 모듈 | `deploy-service`(서비스 스펙, 렌더, 클러스터 동기화, 검사)와 그 화면 | 코드는 `services/deploy-service-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |
| `ci` 모듈 | `ci-controller`(git 웹훅, 파이프라인, 빌드 파드와 그 로그, 상태 회신)와 빌드 파드 | 코드는 `services/ci-controller-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |

## 규칙

1. 모듈별로 서비스와 이미지를 분리합니다. 차트에서는 `modules.<이름>.enabled` 하나로 활성화 여부를 정합니다. 현재 `ai.enabled`를 쓰는 방식과 같습니다.
2. 브라우저는 화면을 열 때 필요한 모듈의 청크만 받습니다. 비활성 모듈의 코드는 다운로드하지 않습니다. 메뉴와 라우트, 서랍 탭, 채팅 답의 그래프 아래 동작은 하나의 레지스트리에서 관리합니다.
3. 모듈 간 통신에는 코어의 API와 이벤트를 사용합니다. 모듈 서버끼리 직접 호출하지 않습니다. 로그인과 감사는 코어가 담당하고 클러스터별 연결 정보는 코어의 클러스터 레지스트리에 보관합니다.
4. 모든 모듈이 PostgreSQL 데이터베이스를 공유하되 테이블 이름에는 모듈별 접두사(`dash_`, `deploy_`, `ci_`)를 붙입니다. `services/pkg/dbmigrate/migrations`에서 전체 마이그레이션 번호를 관리합니다. 각 모듈의 마이그레이션은 소유한 테이블만 변경합니다.
5. 각 모듈은 자기 AI 도구를 계약에 적습니다. AI에는 활성 모듈의 도구만 노출합니다. 현재 ai-service가 클러스터에 없는 기능의 도구를 제외하는 방식과 같습니다(`services/ai-service/app/services/ai/features.py`).

화면에서 다른 모듈의 API가 필요하면 게이트웨이를 거쳐 호출합니다. AI가 다른 모듈의 도구를 실행할 때(규칙 5) ai-service도 게이트웨이를 거칩니다. ai-service는 해당 채팅, MCP 호출 또는 조사의 토큰으로 게이트웨이를 거쳐 도구의 경로를 호출하고, 모듈은 화면의 호출과 같은 방식으로 이 호출을 검사합니다. 그 밖의 서버는 다른 모듈의 서버를 호출하지 않습니다.

## 아직 없는 것

차트의 `modules.<이름>.enabled` 설정은 네 모듈에 모두 있습니다. `console`은 필수라서 false로 지정하면 렌더링이 중단됩니다. `dashboards`, `deploy`, `ci`는 꺼져 있습니다. 모듈을 켜면 ConfigMap의 `MODULES_ON`에 그 이름이 들어가고, k8s-service는 이를 `/api/v1/cluster/features`의 `modules.enabled`로 알립니다. `dashboards`를 켜면 차트가 `helm/kubeast/templates/modules/dashboards.yaml`의 dashboards-service(기본 파드 1개, `modules.dashboards.replicas`)와 그 Service, NetworkPolicy도 렌더링하고, `helm/kubeast/templates/modules/dashboards-query.yaml`의 질의 풀(`modules.dashboards.queryPool`)도 렌더링합니다. 질의 풀 k8s-service-query는 console의 k8s-service 이미지를 `SERVER_ROLE=query`로 돌리며 metrics, 로그, 트레이스, 프로파일 저장소 읽기만 받습니다. 그 읽기와 권한 확인이 console의 코드라서 console 이미지를 쓰고, 켜는 쪽은 dashboards 모듈이며 console의 서버는 바뀌지 않습니다. `deploy`와 `ci`를 위해 렌더링하는 리소스는 그 밖에 없습니다.

활성 모듈의 게이트웨이 location은 차트 계약 파일 `helm/kubeast/files/modules/<이름>.yaml`로 구성합니다. `api`에는 경로 접두사와 대상 Service, 포트를 지정하고, 항목에 `path`를 더하면 접두사 대신 그 경로로 보냅니다(둘 다 `/`로 끝남). 거기에 `routes`를 더하면 게이트웨이는 접두사 아래 그 경로들만 각각 정확히 맞는 location으로 보내고, 접두사 아래 다른 경로는 게이트웨이의 JSON 404입니다. `routes`가 없는 항목은 `maxBody: 1m`을 더할 수 있으며, 그 location이 서버 블록의 4m 대신 받는 본문 크기로 서비스 자신의 상한입니다. 지금 이 항목을 정의한 모듈은 `dashboards`뿐이며, `/api/v1/dashboards`를 `maxBody: 1m`으로 dashboards-service로, `/api/v1/obs/` 아래 질의 풀의 경로 열여덟 개를 `/api/v1/`로 바꿔 질의 풀로 보내므로 질의 풀은 k8s-service와 같은 경로를 받고, 풀을 끄면 그 접두사로는 k8s-service의 다른 경로에 닿지 않습니다. console은 docker-compose와 동일하게 `helm/kubeast/files/nginx.conf`에 정의된 location을 사용합니다. 계약의 `aiTools`에는 모듈의 AI 도구를 적습니다. 지금 이 항목을 채운 모듈은 `dashboards`뿐이며 도구는 열세 개입니다. `dashboards_search`, `dashboards_get`, `dashboards_signal_links`, `dashboards_versions`, `dashboards_version_get`, `dashboards_panel_query`, `dashboards_profiles`, `dashboards_panel_state`, `dashboards_analysis`는 읽기 도구이고, `dashboards_create`, `dashboards_patch`, `dashboards_import_grafana`, `dashboards_restore`는 쓰기 도구입니다. `dashboards_signal_links`는 트레이스 화면처럼 질의 풀의 `/api/v1/obs/logsearch/status`로 신호 연결을 따라갑니다. 도구의 `cluster`는 ai-service가 채팅의 클러스터를 적는 자리입니다. 본문의 JSON Pointer이거나, GET·DELETE면 질의 매개변수 `?<이름>`입니다. 도구가 있는 모듈을 켜면 차트가 그 도구를 ConfigMap의 `MODULE_AI_TOOLS`에 적고, ai-service가 게이트웨이에 연결할 수 있게 합니다.

현재 화면 레지스트리(`frontend/src/modules/registry.ts`)에 등록된 계약은 console의 `frontend/src/modules/console/contract.ts`와 dashboards의 `frontend/src/modules/dashboards/contract.ts`입니다. 화면은 console을 늘 활성화하고, 다른 모듈은 `modules.enabled`에 이름이 있을 때만 활성화합니다(`frontend/src/modules/useModulesOn.ts`). 그 응답이 오기 전에는 해당 모듈의 주소에 로딩 표시가 나오며, 모듈이 켜져 있을 때만 브라우저가 그 모듈의 페이지를 받습니다(`frontend/src/modules/ModuleOn.tsx`). 사이드바의 메뉴 순서와 서랍 탭은 계약을 따르며 `frontend/src/App.tsx`도 이 계약에 정의된 라우트와 이전 주소를 처리합니다. 두 채팅은 질의를 아는 그래프 아래에 계약의 `chatChartActions`를 보여 줍니다. 질의를 아는 그래프는 `metrics_query`가 실행한 PromQL 질의와 그 실행 구간이 있는 그래프입니다(`frontend/src/utils/chatChart.ts`). `dashboards`가 켜져 있으면 그 동작은 "패널로 저장"이며, 채팅의 대화를 시작한 클러스터(그것을 모를 때는 선택한 클러스터)에서 `resource.dashboard.write`를 가지고 권한이 네임스페이스로 한정되지 않은 사람에게만 보입니다. 이 동작은 그린 숫자가 아니라 질의와 시간 범위를 대시보드 API로 그 클러스터의 새 대시보드나 있는 대시보드에 저장하며, Explore의 "대시보드에 넣기"와 같은 길을 씁니다. 다른 클러스터를 선택해 두었으면 창이 대화의 클러스터를 보이고 그렇다고 알립니다. 레이아웃은 계약의 `overlays`를 모든 화면 위에 그리되, 저마다 `when`이 주소가 그것을 묻는다고 할 때만 그리고 그때 코드를 받습니다. `dashboards`가 켜져 있으면 `?trace=<트레이스 ID>`가 선택한 클러스터로 트레이스 보기를 엽니다. 개별 기능 스위치는 `/cluster/features`에서 읽습니다(`frontend/src/utils/features.ts`).

코어와 console은 `services/auth-service-go/internal/handler/role.go`의 `permissionDeclarations`에 권한 분류와 각 분류의 위치를 선언합니다. auth-service는 이 선언을 읽어 권한 목록을 구성합니다. 감사 액션은 `docs/audit-log-plan.md` §5-2의 카탈로그를 먼저 작성한 다음 코어와 console이 `services/pkg/audit/catalog.go`의 `actionDeclarations`에 맞춰 선언합니다.

릴리스 이미지 목록은 `deploy/images.txt`에서만 관리합니다. 채팅, 떠 있는 채팅, 조사, MCP 서버에서 모델이 사용할 수 있는 AI 도구는 활성 모듈에 따라 정합니다(`services/ai-service/app/services/ai/tools.py`의 `module_tools`). console 도구는 항상 켜져 있습니다. 다른 모듈의 도구는 `MODULE_AI_TOOLS`에서 읽으며, `MODULES_ON`에 그 모듈이 있을 때만 제공합니다(`app/services/ai/module_ai_tools.py`). 채팅은 모듈의 도구를 모두 제공하며, API 키 경로와 Claude 구독 경로 모두에서 제공합니다. 떠 있는 채팅과 MCP 서버는 모듈의 읽기 도구만 제공합니다. 쓰기에는 채팅의 승인 카드와 검사가 필요하기 때문입니다. 조사는 console 도구만 제공합니다. 모듈의 도구는 화면 권한 표에 줄을 두지 않습니다. 그 모듈의 경로를 게이트웨이를 거쳐 부른 사람의 토큰으로 부르고, 모듈이 화면의 요청과 똑같이 검사합니다. 쓰기 도구는 console의 쓰기 도구와 같이 승인 카드를 기다립니다. 도구의 경로 매개변수는 정해진 꼴만 받습니다. 대시보드 id는 UUID이고 버전은 숫자입니다. 게이트웨이는 location을 고르기 전에 `%2F`를 풀고 `..`를 해소하므로, 이스케이프한 값도 다른 서비스로 갈 수 있습니다. ai-service는 다른 꼴의 값을 요청을 보내기 전에 거절하고, dashboards-service는 그런 값에 400으로 답합니다. 대시보드의 JSON Patch에는 연산을 최대 100개까지 담을 수 있습니다. 대시보드의 JSON Patch는 클러스터를 바꾸지 않습니다. 패치가 만든 문서가 다른 클러스터를 가리키면 dashboards-service가 400으로 답하고, 다른 클러스터로 옮기려면 대시보드 주인이 설정 화면처럼 문서 전체를 저장합니다. dashboards-service는 문서를 저장 요청이 보낼 수 있는 크기(1 MiB에서 저장 요청의 다른 필드 몫 2 KiB를 뺀 크기)보다 크게 만드는 연산을, 그 연산을 실행하기 전에 거절합니다. 만들기와 고치기도 같은 크기까지 받고, 가져오기를 포함해 저장되는 것은 4 MiB까지 받습니다. 두 크기 모두 HTML 이스케이프 없는 JSON 길이로 잽니다. 쓰기의 승인 카드는 바꿀 대시보드의 클러스터를 적습니다. 저장된 대시보드를 바꾸는 쓰기라면 ai-service가 먼저 그 사람으로 대시보드를 읽고, 읽기가 거절되면 카드를 만들지 않습니다. 승인한 쓰기를 실행할 때 ai-service는 `ai.tool.<이름>`을 다시 확인합니다. 새 대시보드와 가져오기는 채팅의 클러스터에서 이 권한이 필요합니다. 바꾸기는 어느 클러스터에서든 이 권한이 있으면 됩니다. 이 권한이 있는 클러스터의 채팅이라면 어디서든 같은 바꾸기를 요청할 수 있기 때문입니다. 채팅이 `dashboards_create`나 `dashboards_patch`를 제공하는 동안 모델은 대시보드 빌더 규칙도 읽습니다. 이 규칙은 글이 고정된 시스템 메시지 하나입니다. ai-service는 이 두 쓰기를 카드 전에 확인합니다(`app/services/ai/dashboard_builder.py`). dashboards-service의 `/validate`가 문서를 읽고, 질의 풀이 패널마다 질의를 그 사람 권한으로 게이트웨이를 거쳐 실행합니다. 바꾸기는 더하거나 바꾼 패널의 질의만 실행하고, 그대로 둔 패널의 질의가 바꾸기에서 지우는 변수를 쓰면 오류입니다. 바꾼 문서가 다른 클러스터를 가리키면 아무것도 읽기 전에 거절하고 카드도 계획도 만들지 않습니다. 지금 값이 없는 Prometheus 질의는 대시보드 시간만큼 최대 30일을 다시 읽고, 로그 질의는 로그 검색의 가장 긴 범위(`features.logSearch.maxRange`. 클러스터 기능 정보가 `logSearch.maxRangeMinutes`로 알려 줍니다. 알려 주지 않으면 하루)까지 읽습니다. 대시보드 시간보다 짧게 읽었으면 계획이 그렇다고 알립니다. 확인에서 스키마 문제, 화면이 그리지 않는 패널, 실패하거나 아무것도 답하지 않는 질의가 나오면 카드를 만들지 않습니다. 질의 풀이 그 사람의 분당 한도로 거절한(429) 읽기는 알려 준 시간만큼 기다린 뒤 한 번 더 읽고, 한 번의 확인은 최대 60초입니다. 두 까닭으로 읽지 못한 질의는 확인 못 함으로 보이고 문제가 아닙니다. 모델은 그 문제를 도구 답으로 읽고, 사람은 그 문제가 표시된 계획을 호출 아래에서 봅니다. 한 답에서 같은 패널의 확인이 세 번째로 실패하면 그 문제는 모델에게 그 패널을 빼라고 알립니다. 같은 답에서 그 패널의 네 번째 확인은 읽지 않고 거절하며, 같은 답에서 이미 답한 질의는 다시 읽지 않습니다. 확인을 통과하면 계획이 카드에 나옵니다. 계획에는 패널마다 질의와 확인 결과, 변수, 클러스터, 그리고 쓰기가 정하거나 바꾸는 다른 항목(공개 범위, 제목, 폴더, 태그, 시간, 새로고침, 링크 등)이 있고, 긴 값은 줄이고 뺀 만큼을 수로 적습니다. 같은 채팅에서 같은 대시보드의 새 카드나, 같은 폴더에 같은 이름(이름이 없으면 같은 제목)으로 만드는 새 카드가 나오면 아직 기다리는 옛 카드는 "더 새 계획이 대신함"으로 만료되어 더 이상 승인할 수 없습니다. 다른 대시보드의 카드는 그대로 기다립니다. logs 패널의 질의는 그 사람 권한으로 읽으므로 로그 검색이 그 읽기의 감사 행을 남깁니다. 모듈이 꺼져 있거나 `aiTools`가 없으면 프롬프트, 도구, 모델 요청은 바이트까지 그대로입니다.

`services/pkg/events`에는 이벤트 형식과 송신·수신 모듈을 정의할 수 있지만 아직 선언된 이벤트는 없으며 모듈끼리 이벤트를 주고받지도 않습니다. 첫 이벤트는 `ci` 모듈이 이미지를 빌드하면 `deploy` 모듈이 수신하는 이벤트입니다. 전달 방식은 이 이벤트를 도입할 때 정합니다.

규칙 3에는 읽기 예외가 둘 있습니다. 첫째, dashboards-service는 팀 공유를 위해 코어 테이블 `auth_users`(`team`), `auth_user_teams`, `organizations`(팀, `oidc_team` 포함)를 목록 질의 안에서 직접 읽고, 사람에게 대시보드를 주기 위해(사람 검색과 받은 사람 목록, 관리자의 대시보드 목록에서 만든 사람 이름과 계정이 없어졌는지) `auth_users`(`id`, `name`, `email`)도 읽으며, 어느 것도 쓰지 않습니다. 둘째 예외로, 공유·팀 저장이 저장소 이름을 적으면 `cluster_stores`의 신호, 이름, 주소 종류를 읽으며 쓰지는 않습니다. `modules.dashboards.provisioning`을 켜면 셋째가 있습니다. 파일의 대시보드가 등록된 클러스터를 가리키는지 보려고 dashboards-service가 `clusters`의 id를 읽습니다(`services/pkg/clusterids`). 규칙 4의 테이블 소유 원칙은 아직 모든 정리 작업에 적용되지는 않습니다. AI 채팅은 session-service가 삭제합니다. 반면 콘솔 기능이 저장한 레코드(`session_recordings`, `hygiene_reviews`, `alert_investigations`, `alert_inbox`)는 보존 기간이 지나면 auth-service가 삭제합니다. 테이블마다 속한 부분과 쓰는 서비스는 [테이블](#테이블)에 있습니다.

## 테이블

공유 마이그레이션이 만드는 테이블(`services/pkg/dbmigrate/dbmigrate_postgres_test.go`의 `expectedTables`)은 각각 코어나 모듈 하나에 속합니다. 각 테이블에는 담당 서비스가 쓰고 구조는 해당 부분의 마이그레이션으로 바꿉니다. 이후 모듈의 테이블에는 그 모듈의 접두사를 붙입니다(규칙 4). "오래된 행"은 보존 기간이 지난 행을 누가 지우는지 나타내며, "—"는 기간에 따라 지우는 작업이 없다는 뜻입니다.

| 테이블 | 부분 | 쓰는 서비스 | 오래된 행 |
| --- | --- | --- | --- |
| `access_requests` | 코어 | auth-service | — |
| `access_reviews` | 코어 | auth-service | auth-service(`retention.reviewDays`) |
| `api_keys` | 코어 | auth-service | — |
| `audit_anchors` | 코어 | auth-service | — |
| `audit_sink_cursors` | 코어 | auth-service | — |
| `auth_audit_logs` | 코어 | 모든 서비스(`services/pkg/audit`) | auth-service(`retention.auditDays`) |
| `auth_user_teams` | 코어 | auth-service가 로그인이 가져온 팀 소속을 씀(`source = 'oidc'`). dashboards-service가 읽음. | — |
| `auth_users` | 코어 | auth-service. dashboards-service가 읽음(`team`, `id`, `name`, `email`). | — |
| `cluster_register_codes` | 코어 | auth-service | auth-service, 만료된 코드 |
| `cluster_setup` | 코어 | auth-service | — |
| `cluster_alerting` | 코어 | auth-service(`services/pkg/cluster`)가 기록합니다. k8s-service는 읽기만 합니다 | — |
| `cluster_stores` | 코어 | auth-service(레지스트리, `services/pkg/cluster`)가 `clusters`의 옛 저장소 칸과 함께 기록합니다. k8s-service는 읽기만 합니다 | — |
| `clusters` | 코어 | auth-service(레지스트리, `services/pkg/cluster`). k8s-service가 `health_status`와 해당 클러스터의 UID를 기록합니다. dashboards-service는 대시보드 파일을 켠 때 id를 읽습니다 | — |
| `ended_sign_ins` | 코어 | auth-service | auth-service(토큰 수명과 10분이 지나면) |
| `oauth_clients` | 코어 | auth-service | — |
| `oauth_codes` | 코어 | auth-service | — |
| `oauth_grants` | 코어 | auth-service | — |
| `oauth_refresh_tokens` | 코어 | auth-service | — |
| `organizations` | 코어 | auth-service. dashboards-service가 읽음(팀, `type = 'team'` 또는 `'oidc_team'`). | — |
| `password_confirm_failures` | 코어 | auth-service | auth-service(로그인 줄은 세션 수명이 지나면, 계정 줄은 24시간 뒤) |
| `role_permissions` | 코어 | auth-service | — |
| `roles` | 코어 | auth-service | — |
| `user_cluster_roles` | 코어 | auth-service | — |
| `ai_answer_feedback` | console | ai-service | 해당 메시지(`messages`)와 함께 |
| `alert_inbox` | console | ai-service | auth-service(`retention.investigationDays`) |
| `alert_rules` | console | k8s-service | — |
| `alert_instances` | console | k8s-service | — |
| `alert_rule_health` | console | k8s-service | — |
| `alert_state_history` | console | k8s-service | — |
| `alert_contact_points` | console | k8s-service | — |
| `alert_policies` | console | k8s-service | — |
| `alert_notify_log` | console | k8s-service | — |
| `alert_engine_silences` | console | k8s-service | — |
| `alert_engine_status` | console | k8s-service | — |
| `alert_incidents` | console | ai-service | — |
| `alert_investigations` | console | ai-service | auth-service(`retention.investigationDays`) |
| `claude_code_slots` | console | ai-service | — |
| `hygiene_reviews` | console | k8s-service | auth-service(`retention.reviewDays`) |
| `messages` | console | session-service, ai-service | session-service(`retention.chatDays`) |
| `model_configs` | console | ai-service, ModelConfig 컨트롤러 | — |
| `model_fallbacks` | console | ai-service | 해당 설정(`model_configs`)과 함께 |
| `model_uses` | console | ai-service | — |
| `node_drains` | console | k8s-service | k8s-service(드레인이 끝난 뒤) |
| `node_shells` | console | k8s-service | — |
| `session_contexts` | console | session-service, ai-service | session-service(`retention.chatDays`) |
| `session_recording_parts` | console | k8s-service | 녹화 행과 함께 |
| `session_recordings` | console | k8s-service | auth-service(`retention.auditDays`) |
| `sessions` | console | session-service, ai-service | session-service(`retention.chatDays`) |
| `shared_watch_switch` | console | k8s-service | — |
| `tool_approvals` | console | session-service, ai-service | session-service(`retention.chatDays`) |
| `dash_dashboards` | dashboards | dashboards-service | dashboards-service(`modules.dashboards.trash.keepDays`, 30일. 삭제는 행에 표시만 하고, 뒤의 삭제나 복원 때 지움) |
| `dash_library_panels` | dashboards | dashboards-service | — (삭제는 행에 표시만 하고 행은 남음, 쓰는 곳이 있는 패널은 지우지 않음) |
| `dash_library_panel_uses` | dashboards | dashboards-service | dashboards-service, 패널을 쓰는 대시보드를 저장하거나 지울 때마다 |
| `dash_library_variables` | dashboards | dashboards-service | — (삭제는 행에 표시만 하고 행은 남음, 쓰는 곳이 있는 변수는 지우지 않음) |
| `dash_library_variable_uses` | dashboards | dashboards-service | — (대시보드 저장이 행을 쓰며 대시보드와 함께 사라짐) |
| `dash_annotations` | dashboards | dashboards-service | dashboards-service, 메모가 붙은 대시보드를 지울 때 함께 |
| `dash_saved_views` | dashboards | dashboards-service | dashboards-service, 보기를 지울 때(만든 사람이 지움) |
| `dash_stars` | dashboards | dashboards-service | — (사람마다 자기 표시이고, 대시보드 삭제는 행에 표시만 하므로 함께 남음) |
| `dash_recent_views` | dashboards | dashboards-service | dashboards-service, 사람마다 최근 20개만 둠 |
| `dash_dashboard_teams` | dashboards | dashboards-service | dashboards-service, 대시보드가 팀 공유에서 나갈 때(팀 id를 지움) |
| `dash_dashboard_grants` | dashboards | dashboards-service | dashboards-service, 사람·팀의 행을 거둘 때. 모든 행은 대시보드와 함께 사라짐 |
| `dash_folders` | dashboards | dashboards-service | dashboards-service, 목록을 지울 때(줄도 함께). 대시보드는 지워지지 않음 |
| `dash_folder_grants` | dashboards | dashboards-service | dashboards-service, 줄을 지울 때와 목록이 지워질 때 |
| `dash_playlists` | dashboards | dashboards-service | — (삭제는 행을 지움) |
| `dash_playlist_items` | dashboards | dashboards-service | dashboards-service, 재생 목록을 지울 때 함께 |
| `dash_ai_feedback` | dashboards | dashboards-service | dashboards-service, `modules.dashboards.aiFeedback.keepDays`가 지난 행은 이 서비스가 지움. 대시보드가 지워지면 대시보드 칸만 비움 |
| `dash_versions` | dashboards | dashboards-service | dashboards-service, 그 대시보드를 저장할 때마다(`modules.dashboards.versions`) |

## 정할 것

| 정할 것 | 답 |
| --- | --- |
| 모듈이 코어에서 사용하는 기능과 제공하는 기능은 어디에 선언하나? | 모듈의 파일에 선언합니다. 파일을 읽는 Kubeast 구성 요소마다 따로 둡니다(표의 마지막 행 참고) |
| 규칙 3과 5를 어떻게 함께 적용할까? tool-server는 `console`의 서버이므로 다른 모듈 서버가 도구를 등록하면 서버 간 직접 호출이 발생합니다 | 모듈은 tool-server에 아무것도 등록하지 않습니다. 차트 계약 파일에서 `api` 옆의 `aiTools`로 AI 도구를 적습니다. 도구마다 이름, 설명, 입력, 도구가 호출하는 모듈 자체의 API 경로, 그 경로가 요구하는 권한 키, 쓰기 도구인지를 적습니다(쓰기 도구는 console의 도구처럼 채팅에서 승인을 기다립니다). 차트는 켜진 모듈의 도구를 ai-service에 넘기고, ai-service는 앞서 설명한 방식으로 게이트웨이를 거쳐 각 도구의 경로를 호출합니다. tool-server는 console의 서버로 남아 console의 도구만 실행합니다 |
| 차트는 자체 디렉터리만 읽고 화면 빌드는 `frontend/`만 읽으므로 계약 파일은 현재 두 개입니다. 화면 계약(`frontend/src/modules/<이름>/contract.ts`)과 차트 계약(`helm/kubeast/files/modules/<이름>.yaml`) 중 하나에서 다른 하나를 생성할까요? | 어느 쪽도 다른 쪽에서 생성하지 않습니다. 화면 계약에는 화면이 읽는 것(메뉴, 페이지를 가진 라우트, 서랍 탭, 채팅 그래프 동작)이 코드로 들어가고, 차트 계약에는 차트가 읽는 것(이름, `api`, `aiTools`)이 데이터로 들어갑니다. 두 계약이 공유하는 값은 모듈 이름뿐이며 `frontend/src/modules/contractFiles.test.ts`가 이름의 일치 여부를 검사합니다. 차트 계약마다 `modules.<이름>` 값이 있고, 늘 켜져 있지 않은 모듈의 화면 계약마다 같은 이름의 차트 계약이 있어야 합니다 |
