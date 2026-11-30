[English](../core-and-modules.md) | **한국어**

# 코어와 모듈

Kubeast는 코어 하나와 모듈 넷으로 이루어집니다. 이 문서는 각 부분에 무엇이 들어 있는지와 부분 사이의 규칙을 적습니다. 서비스 하나하나는 [아키텍처](architecture.md#서비스-구성)에 있습니다.

## 부분

| 부분 | 들어 있는 것 | 지금 |
| --- | --- | --- |
| 코어 | `auth-service`(로그인, OIDC, 역할, 토큰, 감사 로그, 클러스터 레지스트리), `services/pkg`의 공용 Go 코드, 화면의 틀(레이아웃, 로그인, 설정, 모듈 레지스트리), `gateway`, PostgreSQL과 Redis | 다 있습니다. 모듈 레지스트리에는 console만 있습니다 |
| `console` 모듈 | `k8s-service`와 `k8s-service-stream`, `tool-server`, `ai-service`, `session-service`(채팅 기록), `model-config-controller`, `services/netpol-oracle`(시험 전용): 지금 Kubeast의 기능 전부 | 있고 늘 켜져 있습니다. 기능 스위치(`ai.enabled`, `features.*`, `streams.enabled`)는 이름을 그대로 둡니다 |
| `dashboards` 모듈 | `dashboards-service`(대시보드, 그 뒤의 질의, 가져오기, AI 빌더)와 그 화면 | 코드는 `services/dashboards-service-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |
| `deploy` 모듈 | `deploy-service`(서비스 스펙, 렌더, 클러스터 동기화, 검사)와 그 화면 | 코드는 `services/deploy-service-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |
| `ci` 모듈 | `ci-controller`(git 웹훅, 파이프라인, 빌드 파드와 그 로그, 상태 회신)와 빌드 파드 | 코드는 `services/ci-controller-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |

## 규칙

1. 모듈은 자기 서비스와 이미지로 이루어집니다. 차트는 값 하나 `modules.<이름>.enabled`로 모듈을 켜고 끕니다. 지금 `ai.enabled`와 같은 방식입니다.
2. 모듈의 화면은 필요할 때 받는 청크입니다. 꺼진 모듈의 코드는 브라우저가 내려받지 않습니다. 메뉴, 라우트, 서랍 탭은 레지스트리 한 곳에서 나옵니다.
3. 모듈끼리 서로 부르지 않습니다. 코어의 API(로그인, 감사, 그리고 클러스터마다 연결 정보를 저장해 두는 클러스터 레지스트리)와 이벤트를 씁니다.
4. 모듈의 표는 같은 PostgreSQL 데이터베이스에 있고 이름이 모듈의 접두(`dash_`, `deploy_`, `ci_`)로 시작합니다. 모든 부분의 마이그레이션은 번호 한 줄 `services/pkg/dbmigrate/migrations`에 있고, 모듈의 마이그레이션은 자기 표만 바꿉니다.
5. 모듈은 자기 AI 도구를 tool-server에 등록하고, AI에게는 켜진 모듈의 도구만 보입니다. 지금 ai-service가 클러스터에 없는 기능의 도구를 빼는 것과 같은 방식입니다(`services/ai-service/app/services/ai/features.py`).

서버 사이: 화면은 게이트웨이를 거쳐 다른 모듈의 API를 불러도 됩니다. 모듈의 서버는 다른 모듈의 서버를 부르지 않습니다.

## 아직 없는 것

차트에는 네 모듈의 `modules.<이름>.enabled`가 있습니다. `console`은 늘 켜져 있고(false면 렌더가 멈춤), 꺼져 있는 `dashboards` · `deploy` · `ci`의 것은 차트가 아무것도 그리지 않습니다. 켜진 모듈의 게이트웨이 location은 그 모듈 계약의 차트 쪽 `helm/kubeast/files/modules/<이름>.yaml`의 `api`(접두 · Service · 포트)에서 만들어지고, 아직 채운 모듈은 없습니다. console의 location은 docker-compose도 쓰는 `helm/kubeast/files/nginx.conf`가 적은 그대로입니다. tool-server는 등록을 받지 않습니다. 화면의 모듈 레지스트리(`frontend/src/modules/registry.ts`)에는 console의 계약(`frontend/src/modules/console/contract.ts`)만 있고, `modules.*`를 읽지 않고 console만 켭니다. 사이드바는 그 계약의 메뉴를 계약이 매긴 순서대로 그리고, `frontend/src/App.tsx`는 그 계약의 라우트와 옛 주소를 열고, 서랍은 그 계약의 탭을 보여 줍니다. 기능 스위치는 `/cluster/features`에서 읽습니다(`frontend/src/utils/features.ts`).

auth-service의 권한 목록은 코어와 console이 자리와 함께 선언한 갈래로 이루어지고(`services/auth-service-go/internal/handler/role.go`의 `permissionDeclarations`), 감사 액션은 코어와 console이 선언한 것이며(`services/pkg/audit/catalog.go`의 `actionDeclarations`, 먼저 쓰는 `docs/audit-log-plan.md` §5-2 카탈로그에 맞춤), 릴리스 이미지는 `deploy/images.txt` 한 곳에 적혀 있습니다. 채팅, 조사, MCP 서버에서 모델에 내놓는 AI 도구는 켜진 모듈의 도구입니다(`services/ai-service/app/services/ai/tools.py`의 `MODULE_TOOLS`). 지금은 console의 도구뿐이고, `modules.*`를 읽지 않고 켭니다. 모듈 사이의 이벤트 통로는 자리만 있습니다. `services/pkg/events`가 이벤트의 꼴과 어느 부분이 무엇을 보내고 읽는지를 담고, 아직 선언한 것은 없습니다. 이벤트가 오가는 길은 첫 이벤트, 곧 `deploy` 모듈이 읽는 `ci` 모듈의 이미지 생김과 함께 정합니다.

규칙 4는 아직 모든 곳에서 지켜지지는 않습니다. AI 채팅은 session-service가 지우지만, auth-service의 보존 기간 정리는 콘솔 기능이 쓰는 행(`session_recordings`, `alert_investigations`, `alert_inbox`)을 아직 지우고, 공유 마이그레이션의 표마다 어느 부분에 속하는지도 아직 적혀 있지 않습니다.

## 정할 것

| 정할 것 | 답 |
| --- | --- |
| 모듈이 계약(코어에서 쓰는 것과 내놓는 것)을 어디에 적는지 | 모듈마다 파일 하나에 적습니다 |
| 규칙 3과 5: tool-server는 `console`의 서버라서, 모듈이 거기에 도구를 등록하면 한 모듈의 서버가 다른 모듈의 서버를 부르는 것이 됩니다 | |
| 차트는 제 폴더의 파일만, 화면 빌드는 `frontend/`만 읽어서 모듈의 계약은 지금 파일 둘입니다. 화면 쪽(`frontend/src/modules/<이름>/contract.ts`)과 차트 쪽(`helm/kubeast/files/modules/<이름>.yaml`)입니다. 둘 가운데 하나를 다른 하나에서 만들지 | |
