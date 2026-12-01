[English](../core-and-modules.md) | **한국어**

# 코어와 모듈

Kubeast는 코어 하나와 모듈 네 개로 구성됩니다. 서비스별 역할은 [아키텍처](architecture.md#서비스-구성)를 참고하세요.

## 부분

| 부분 | 들어 있는 것 | 지금 |
| --- | --- | --- |
| 코어 | `auth-service`(로그인, OIDC, 역할, 토큰, 감사 로그, 클러스터 레지스트리), `services/pkg`의 공용 Go 코드, 화면의 틀(레이아웃, 로그인, 설정, 모듈 레지스트리), `gateway`, PostgreSQL과 Redis | 다 있습니다. 모듈 레지스트리에는 console만 있습니다 |
| `console` 모듈 | `k8s-service`와 `k8s-service-stream`, `tool-server`, `ai-service`, `session-service`(채팅 기록), `model-config-controller`, `services/netpol-oracle`(시험 전용): 지금 Kubeast의 기능 전부 | 있으며 늘 켜져 있습니다. 기능 스위치(`ai.enabled`, `features.*`, `streams.enabled`)는 이름을 그대로 둡니다 |
| `dashboards` 모듈 | `dashboards-service`(대시보드, 그 뒤의 질의, 가져오기, AI 빌더)와 그 화면 | 코드는 `services/dashboards-service-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |
| `deploy` 모듈 | `deploy-service`(서비스 스펙, 렌더, 클러스터 동기화, 검사)와 그 화면 | 코드는 `services/deploy-service-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |
| `ci` 모듈 | `ci-controller`(git 웹훅, 파이프라인, 빌드 파드와 그 로그, 상태 회신)와 빌드 파드 | 코드는 `services/ci-controller-go`에 있고 CI에서 시험합니다. 이미지와 차트 템플릿은 아직 없습니다 |

## 규칙

1. 모듈별로 서비스와 이미지를 분리합니다. 차트에서는 `modules.<이름>.enabled` 하나로 활성화 여부를 정합니다. 현재 `ai.enabled`를 쓰는 방식과 같습니다.
2. 브라우저는 화면을 열 때 필요한 모듈의 청크만 받습니다. 비활성 모듈의 코드는 다운로드하지 않습니다. 메뉴와 라우트, 서랍 탭은 하나의 레지스트리에서 관리합니다.
3. 모듈 간 통신에는 코어의 API와 이벤트를 사용합니다. 모듈 서버끼리 직접 호출하지 않습니다. 로그인과 감사는 코어가 담당하고 클러스터별 연결 정보는 코어의 클러스터 레지스트리에 보관합니다.
4. 모든 모듈이 PostgreSQL 데이터베이스를 공유하되 테이블 이름에는 모듈별 접두사(`dash_`, `deploy_`, `ci_`)를 붙입니다. `services/pkg/dbmigrate/migrations`에서 전체 마이그레이션 번호를 관리합니다. 각 모듈의 마이그레이션은 소유한 테이블만 변경합니다.
5. 각 모듈은 사용할 AI 도구를 tool-server에 등록합니다. AI에는 활성 모듈의 도구만 노출합니다. 현재 ai-service가 클러스터에 없는 기능의 도구를 제외하는 방식과 같습니다(`services/ai-service/app/services/ai/features.py`).

화면에서 다른 모듈의 API가 필요하면 게이트웨이를 거쳐 호출합니다. 직접 호출 제한은 모듈 서버 사이에 적용됩니다.

## 아직 없는 것

차트의 `modules.<이름>.enabled` 설정은 네 모듈에 모두 있습니다. `console`은 필수라서 false로 지정하면 렌더링이 중단됩니다. `dashboards`, `deploy`, `ci`는 꺼져 있습니다. 모듈을 켜면 ConfigMap의 `MODULES_ON`에 그 이름이 들어가고, k8s-service는 이를 `/api/v1/cluster/features`의 `modules.enabled`로 알립니다. 그 밖에 차트가 이 모듈들을 위해 렌더링하는 리소스는 없습니다.

활성 모듈의 게이트웨이 location은 차트 계약 파일 `helm/kubeast/files/modules/<이름>.yaml`로 구성합니다. `api`에는 경로 접두사와 대상 Service, 포트를 지정합니다. 아직 이 항목을 정의한 모듈은 없습니다. console은 docker-compose와 동일하게 `helm/kubeast/files/nginx.conf`에 정의된 location을 사용합니다. tool-server의 도구 등록 기능은 아직 구현되지 않았습니다.

현재 화면 레지스트리(`frontend/src/modules/registry.ts`)에 등록된 계약은 console의 `frontend/src/modules/console/contract.ts` 하나입니다. 화면은 console을 늘 활성화하고, 다른 모듈은 `modules.enabled`에 이름이 있을 때만 활성화합니다(`frontend/src/modules/useModulesOn.ts`). 그 응답이 오기 전에는 해당 모듈의 주소에 로딩 표시가 나오며, 모듈이 켜져 있을 때만 브라우저가 그 모듈의 페이지를 받습니다(`frontend/src/modules/ModuleOn.tsx`). 사이드바의 메뉴 순서와 서랍 탭은 계약을 따르며 `frontend/src/App.tsx`도 이 계약에 정의된 라우트와 이전 주소를 처리합니다. 개별 기능 스위치는 `/cluster/features`에서 읽습니다(`frontend/src/utils/features.ts`).

코어와 console은 `services/auth-service-go/internal/handler/role.go`의 `permissionDeclarations`에 권한 분류와 각 분류의 위치를 선언합니다. auth-service는 이 선언을 읽어 권한 목록을 구성합니다. 감사 액션은 `docs/audit-log-plan.md` §5-2의 카탈로그를 먼저 작성한 다음 코어와 console이 `services/pkg/audit/catalog.go`의 `actionDeclarations`에 맞춰 선언합니다.

릴리스 이미지 목록은 `deploy/images.txt`에서만 관리합니다. 채팅, 조사, MCP 서버에서 모델이 사용할 수 있는 AI 도구는 활성 모듈에 따라 정합니다(`services/ai-service/app/services/ai/tools.py`의 `MODULE_TOOLS`). 현재는 `modules.*`를 읽지 않고 console 도구만 활성화합니다.

`services/pkg/events`에는 이벤트 형식과 송신·수신 모듈을 정의할 수 있지만 아직 선언된 이벤트는 없으며 모듈끼리 이벤트를 주고받지도 않습니다. 첫 이벤트는 `ci` 모듈이 이미지를 빌드하면 `deploy` 모듈이 수신하는 이벤트입니다. 전달 방식은 이 이벤트를 도입할 때 정합니다.

규칙 4의 테이블 소유 원칙은 아직 모든 정리 작업에 적용되지는 않습니다. AI 채팅은 session-service가 삭제합니다. 반면 콘솔 기능이 저장한 레코드(`session_recordings`, `alert_investigations`, `alert_inbox`)는 보존 기간이 지나면 auth-service가 삭제합니다. 공유 마이그레이션에는 테이블별 소유 모듈이나 코어가 아직 명시돼 있지 않습니다.

## 정할 것

| 정할 것 | 답 |
| --- | --- |
| 모듈이 코어에서 사용하는 기능과 제공하는 기능은 어디에 선언하나? | 각 모듈의 계약 파일 하나에 선언합니다 |
| 규칙 3과 5를 어떻게 함께 적용할까? tool-server는 `console`의 서버이므로 다른 모듈 서버가 도구를 등록하면 서버 간 직접 호출이 발생합니다 | |
| 차트는 자체 디렉터리만 읽고 화면 빌드는 `frontend/`만 읽으므로 계약 파일은 현재 두 개입니다. 화면 계약(`frontend/src/modules/<이름>/contract.ts`)과 차트 계약(`helm/kubeast/files/modules/<이름>.yaml`) 중 하나에서 다른 하나를 생성할까요? | |
