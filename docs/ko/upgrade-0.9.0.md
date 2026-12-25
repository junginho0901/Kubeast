[English](../upgrade-0.9.0.md) | **한국어**

# 0.8.5에서 0.9.0으로 업그레이드

**해야 할 일:**

- **클러스터 둘 이상이 지표·로그 저장소 하나를 읽으면**: 각 클러스터에 클러스터 라벨 값을 Admin → Clusters 화면에서, 설치의 로그 저장소라면 `features.logSearch.clusters`에서 넣으세요. 넣지 않으면 그 읽기는 409입니다([1.9](#19-여러-클러스터가-읽는-지표로그-저장소)).
- **클러스터 값이나 테넌트를 함께 적은 메트릭 Service 등록**: 저장소를 URL로 적거나, Service가 그 클러스터의 계열만 담고 있으면 두 값을 지우세요([1.10](#110-클러스터-값이나-테넌트를-함께-적은-메트릭-service-등록)).
- **값에 `modules.dashboards.enabled: true`가 있으면**: 이번 릴리스부터는 모듈을 실제로 돌립니다. 끈 채로 업그레이드하려면 값을 빼거나 `false`로 두세요([1.1](#11-모듈을-켜-둔-값-파일)).
- **`resource.pod.exec`를 가진 사용자 정의 역할**은 이제 떠 있는 프로그램의 터미널에 붙을 수도 있습니다. 붙으면 안 되는 역할에서는 이 권한을 빼세요([1.2](#12-역할)).
- **이미지 미러나 허용 목록을 쓰면**: `postgres:18.7-alpine3.25`를 더하세요([1.4](#14-차트에-든-postgresql-이미지)).
- **파드를 강제 삭제하는 스크립트가 있으면**: Terminating이 아닌 파드는 이제 409입니다([1.8](#18-값이-필요-없는-콘솔-변경)).

그 밖에는 바꿔야 하는 차트 값이 없습니다. 대시보드 모듈은 새로 생겼고 기본값에서 꺼져 있어서, 기본값이면 차트는 모듈에 속한 것을 아무것도 렌더링하지 않습니다. 0.8.5에서 이 스위치는 화면에 모듈 이름만 알렸지만, 이번 릴리스부터는 모듈을 실제로 돌립니다. 먼저 값을 확인하세요([1.1](#11-모듈을-켜-둔-값-파일)). 데이터베이스는 모든 설치에서 스키마 43에서 61로 올라가며, 이 모듈만 읽고 쓰는 새 표들, `messages` 색인, 표 `cluster_stores`, 그리고 팀 동기화를 위한 `organizations`의 칸 하나와 표 `auth_user_teams`가 생깁니다.

이 쪽은 0.8.5 설치와 0.8.4 설치를 위한 것입니다. [0.8.5](upgrade-0.8.5.md)는 차트 값과 데이터베이스 표를 바꾸지 않으므로, 여기서 0.8.5에 대해 말하는 내용은 그 쪽이 적은 변경(모델 목록, 키 변수 칸 등)을 빼면 0.8.4에도 맞습니다. 저절로 바뀌는 것, 모듈을 켜는 법과 켜면 더해지는 것, 업그레이드가 한 번 하는 일, 되돌리는 법을 적습니다. 모듈이 하는 일은 [대시보드](dashboards.md)에 있습니다. 0.8.3 이하에서 올리면 [0.8.3에서 0.8.4로 업그레이드](upgrade-0.8.4.md)도 읽으세요. 빈 `nodeShell.images` 목록에 대한 내용이 거기에 있습니다.
업그레이드 명령은 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 이번 릴리스의 `--version`을 쓴 것입니다.

아래 명령은 네임스페이스 `kubeast`의 릴리스 이름 `kubeast`를 씁니다. 자기 이름으로 바꿔 쓰세요.

## 요약

- `modules.dashboards.enabled`는 0.8.5에서 가져온 값(`--reset-then-reuse-values`)에서도 꺼져 있습니다. 끄면 차트는 이 모듈의 어떤 것도 렌더링하지 않습니다. Deployment, Service, NetworkPolicy, 게이트웨이 location이 없고, ConfigMap에 `MODULES_ON`·`MODULE_AI_TOOLS` 줄도 없습니다. 화면에 Observability 메뉴가 없고 AI에는 대시보드 도구가 없습니다.
- 데이터베이스는 모듈을 켜든 끄든 스키마 43에서 61로 올라갑니다. 이주 00044가 표 `dash_dashboards`·`dash_versions`를 더하고, 00045가 채팅을 막지 않고 `messages`에 색인을 만들며, 00046이 `cluster_stores`를 더하고, 00047~00058이 나머지 표와 칸을 더하고(00049의 `cluster_stores`, 00057·00058의 명령줄 등록 코드를 빼면 모듈의 것), 00059가 `clusters`의 칸 `label_names`(클러스터의 이름을 정하기 전에는 비어 있음)를 더하고, 00060이 가져온 대시보드의 uid에 색인을 더하고, 00061이 `clusters`의 칸 `display_mark`(클러스터에 색과 이름표를 주기 전에는 비어 있음)를 더합니다([3](#3-업그레이드)). 번호 00039~00043은 0.8.4의 것이며(00043은 팀 동기화로, 0.9.0도 같은 파일을 가집니다) 0.9.0은 그 번호를 하나도 다시 쓰지 않습니다.
- 역할 편집 화면에 키 열일곱 개의 Dashboards 범주가 생깁니다. 기본 역할 Read는 `ai.tool.dashboards_search`·`ai.tool.dashboards_get`·`ai.tool.dashboards_signal_links`·`ai.tool.dashboards_versions`·`ai.tool.dashboards_version_get`·`ai.tool.dashboards_panel_query`·`ai.tool.dashboards_profiles`·`ai.tool.dashboards_panel_state`·`ai.tool.dashboards_analysis`를, Write는 `resource.dashboard.write`를 얻습니다(나머지 키는 `ai.tool.*`로 갖습니다). 모듈을 끄면 이 키가 여는 것은 없습니다([1.2](#12-역할)).
- `GET /api/v1/cluster/prometheus/query`가 `time`을 받습니다([1.3](#13-k8s-service의-instant-질의)).
- 모듈을 켜는 법은 [2](#2-모듈-켜기)에 있습니다. 서비스 두 개, 게이트웨이 경로, NetworkPolicy, 데이터베이스 연결, 살펴볼 값입니다.
- Docker Compose는 이주들을 적용하고, 이 모듈은 돌리지 않습니다. `v0.9.0`을 checkout한 폴더에서 `./install-docker.sh --port <쓰는 포트>`로 올리세요. `docker compose up -d`를 직접 실행한다면 그 뒤에 `docker compose restart gateway`도 실행하세요. 게이트웨이가 옛 컨테이너의 주소를 기억하고 있어 콘솔이 502로 답합니다.
- 차트에 든 PostgreSQL 파드는 새 이미지 `postgres:18.7-alpine3.25` 때문에 한 번 다시 뜹니다. 미러나 허용 목록에는 그 이미지를 먼저 더하세요([1.4](#14-차트에-든-postgresql-이미지)).
- 세션 상세 답(`GET /sessions/{id}`)에 `cluster_id` 칸이 더해집니다. 대화를 시작한 클러스터이며 모듈이 켜져 있든 꺼져 있든 생깁니다. 패널로 저장이 이 칸을 읽고, 모르는 칸을 무시하는 클라이언트에는 달라지는 것이 없습니다(`session-service-go/internal/handler/session.go:231`).
- 0.8.5로 되돌려도 스키마 61 데이터베이스가 남으며, 0.8.5는 그 위에서 돕니다([5](#5-085로-되돌리기)).
- 기본 설치에서는 업그레이드할 때 auth-service가 한 번 다시 뜹니다. 차트가 ConfigMap `kubeast-target-rbac`(Register cluster가 보여 주는 RBAC와 credential 글)을 더하고 auth-service가 이를 마운트하기 때문입니다. 이미 등록한 클러스터에 다시 적용할 것은 없으며, 명령줄 등록은 `auth.clusterRegisterCodes.enabled`를 켜기 전까지 꺼져 있습니다. 새 등록 방법은 [Connect your cluster](getting-started.md#connect-your-cluster-세-가지-방법)에 있습니다.

## 1. 저절로 바뀌는 것

모듈을 끈 기본 상태에서 콘솔, AI, 차트는 아래 말고는 0.8.5와 같습니다. k8s-service의 `prometheus/query_exemplars`, `traces/trace?id=`, `profiles/*`, `namespaces/{namespace}/route-check` 경로는 모듈이 켜져 있을 때만 등록되고 `logsearch/status`도 그때만 `?link=`를 읽으므로, 끄면 0.8.5처럼 답합니다. 이 경로들은 없는 것이고 상태 경로는 자기 상태를 답합니다.

### 1.1 모듈을 켜 둔 값 파일

```bash
helm get values kubeast -n kubeast -o yaml    # 직접 지정한 값
```

- 0.8.5에서 `modules.dashboards.enabled: true`(alpha)는 ConfigMap의 `MODULES_ON`에 모듈 이름을 넣었을 뿐 그 밖의 것은 렌더링하지 않았습니다.
- 이번 릴리스부터 같은 값이 dashboards-service와 질의 풀을 돌리고 그 게이트웨이 경로를 열며, 화면에 이 모듈이 보입니다([2](#2-모듈-켜기)).
- 모듈을 끈 채 업그레이드하려면 업그레이드 전에 값 파일에서 이 값을 빼거나 `false`로 두세요.

### 1.2 역할

- auth-service는 시작할 때마다 기본 역할의 키를 다시 씁니다. 그래서 업그레이드 뒤 Read는 `resource.*.read`(대시보드를 읽음) 옆에 `ai.tool.dashboards_search`·`ai.tool.dashboards_get`·`ai.tool.dashboards_signal_links`·`ai.tool.dashboards_versions`·`ai.tool.dashboards_version_get`·`ai.tool.dashboards_panel_query`·`ai.tool.dashboards_profiles`·`ai.tool.dashboards_panel_state`·`ai.tool.dashboards_analysis`를, Write는 `ai.tool.*` 옆에 `resource.dashboard.write`를 가집니다. Admin은 전처럼 모든 키를 가집니다.
- 역할 편집 화면은 이 모듈의 키를 Dashboards 아래에 보입니다. `resource.dashboard.read`, `resource.dashboard.write`, 그리고 `ai.tool.dashboards_*` 열다섯 개(모듈의 도구 열세 개, `dashboards_assist`, `dashboards_guided`)입니다.
- 와일드카드를 가진 사용자 지정 역할은 그에 해당하는 새 키를 함께 얻습니다. `*`는 전부와 `resource.pod.debug`, `resource.*.*`는 `resource.dashboard.read`, `resource.dashboard.write`, `resource.pod.debug`, `resource.*.read`는 `resource.dashboard.read`, `ai.tool.*`는 `ai.tool.dashboards_*` 열다섯 개입니다. 모듈이나 `podDebug.enabled`를 켜기 전에 이 와일드카드를 가진 역할을 확인하세요. 이것이 없는 사용자 지정 역할은 새 키를 저절로 받지 않습니다.
- 모듈을 끄면 이 키를 읽는 경로도, 묻는 도구도 없습니다.
- `ai.causeMode`가 켜져 있으면(0.8.4부터 기본) AI Chat이 원인 질문으로 받은 질문에는 원인 모드의 읽기 도구만 나가므로 `dashboards_search` · `dashboards_get` · `dashboards_signal_links`는 나가지 않습니다. 이 도구가 필요하면 "왜"를 묻지 말고 대시보드를 물어보거나 `ai.causeMode`를 끄세요.
- **Attach**: 0.9.0부터 `resource.pod.exec`를 가진 사용자 정의 역할은 입력과 터미널을 둘 다 연 컨테이너에서 떠 있는 프로그램의 터미널에 붙을 수 있습니다(역할 화면에는 여전히 "Pod exec"로 보입니다). 클러스터 쪽에는 `pods/attach` create가 필요하며 기본 `edit` 역할에 있습니다. 붙으면 안 되는 역할에서는 이 권한을 빼세요.

### 1.3 k8s-service의 instant 질의

- `GET /api/v1/cluster/prometheus/query`가 Prometheus HTTP API가 받는 꼴(소수 포함 Unix 초, 또는 RFC 3339)의 `time`을 받아 그 시각에 질의를 계산합니다. 범위 벡터(`x[5m]`) 식은 표본을 `value` 키 없이 `points`로(0.8.5와 `time` 없는 요청은 `"value": null`도 붙음), scalar 식은 라벨 없는 시리즈 하나와 그 값으로, string 식은 라벨 없는 시리즈 하나와 null `value`, 그 `text`로 답합니다.
- `time`이 없는 요청은 전처럼 보내고 답합니다. 읽을 수 없는 `time`은 이제 400(`invalid parameter "time": cannot parse "…" to a valid timestamp`)입니다. 0.8.5는 이 값을 빼고 저장소의 지금 시각으로 답했습니다.
- 화면과 AI 도구는 이 경로에 `time`을 보내지 않습니다.

### 1.4 차트에 든 PostgreSQL 이미지

차트는 `images.postgres`를 `postgres:18.7-alpine3.25`로 두고, Docker Compose도 같은 이미지를 씁니다. 0.8.5는 `postgres:18.7-alpine3.24`였으므로 태그가 바뀝니다(PostgreSQL은 18.7 그대로, Alpine만 3.24에서 3.25로).

- 업그레이드 중 `postgres` 파드가 한 번 다시 뜹니다. 롤링이 아니라 교체(`Recreate`)라서 옛 파드가 멈춘 뒤 새 파드가 시작하고, 새 파드가 준비될 때까지 로그인이나 감사 행을 쓰는 모든 동작처럼 데이터베이스가 필요한 요청이 실패합니다.
- 데이터는 볼륨에 그대로 남습니다. 덤프도 이주도 없습니다.
- 노드가 이미지 미러나 허용 목록으로 이미지를 받는 설치는 업그레이드 전에 `postgres:18.7-alpine3.25`를 더하세요. 그러지 않으면 새 파드가 시작하지 못하고, 받을 수 있을 때까지 데이터베이스가 내려가 있습니다.
- `images.postgres`를 직접 정한 설치는 그 이미지를 그대로 쓰고 이 일로 파드가 다시 뜨지 않습니다. 외부 데이터베이스(`postgresql.enabled: false`)에는 이 파드가 없습니다.

### 1.5 클러스터별 Label names

- 이주 00059가 `clusters`에 칸 하나 `label_names`를 더합니다. 모든 클러스터에서 비어 있고, 비어 있으면 모든 읽기는 0.8.5가 하던 그대로입니다.
- 이주 00061이 `clusters`에 칸 하나 `display_mark`를 더합니다. 모든 클러스터에서 비어 있고, 클러스터를 고칠 수 있는 관리자가 클러스터에 색(red, amber, green, gray)과 이름표(1~16자)를 주면 채워집니다. 사람이 클러스터를 한눈에 구별하게 하려는 것이며, 비어 있으면 화면은 바뀌지 않습니다. 0.8.5로 되돌려도 칸은 남고 0.8.5는 그 칸을 읽지 않습니다. 이 릴리스의 역할 목록에는 새 권한 `resource.pod.debug`도 있으며 이주는 필요 없습니다. 기본 역할 중에서는 Admin만 가집니다. `*`나 `resource.*.*`를 가진 사용자 지정 역할도 가집니다.
- Admin → Clusters → Edit → Label names에서 클러스터 하나에 대해 그 수집기가 로그·트레이스·프로파일에 쓰는 이름과 지표의 클러스터 레이블을 정합니다. Admin → Clusters → Check는 찾은 이름을 **Use for this cluster**로 제안합니다. 둘 다 `admin.clusters.update`가 필요합니다.
- values는 바뀌지 않습니다. `features.logSearch.labels`, `features.traceStore.attributes`, `features.profileStore.labels`, `features.prometheus.clusterLabel`은 계속 설치의 이름이고, 클러스터 자신의 이름은 그 클러스터에서만 이를 대신합니다.

### 1.6 바뀐 High contrast와 선택으로 저장되는 Default

- 0.8.5에서 흰 바탕에 거의 검은 글자였던 **High contrast**(Account → Color mode)는 이제 검은 바탕에 글자 7:1(큰 글자 4.5:1, 컨트롤과 그래픽 3:1)입니다. 이 모드를 고른 브라우저에는 새 모습이 나옵니다. values도 모듈도 필요 없고 서버로 보내는 것도 없습니다. 고른 값은 다른 모드처럼 브라우저에 남습니다.
- 아무것도 고르지 않은 브라우저는 시스템이 더 높은 대비를 요청하면(`prefers-contrast: more`) High contrast로 시작하고, 콘솔을 열어 둔 동안 시스템 설정이 바뀌면 따라갑니다. 고른 값이 있으면 항상 그 값이 이깁니다.
- **Default도 이제 선택으로 저장됩니다**(`kubeast.colorMode` = `default`, 전에는 키를 지웠습니다). 이전 릴리스에서 Default를 고른 브라우저는 키가 없어 "고르지 않음"으로 읽히므로, 높은 대비를 요청하는 시스템에서는 Account 화면에서 Default를 다시 고를 때까지 High contrast로 보입니다. 색 선택 자체로는 그 밖에 달라지는 것이 없지만, 0.9.0에서는 모든 화면의 모양과 간격이 바뀌고 Light와 Dark에서 Carrot이나 Broccoli 포인트 색을 고를 수 있으며(Default와 High contrast는 파랑(Blueberry) 그대로) 로그인 화면은 고른 모드를 따릅니다.
- 정적 서버는 `color-mode.js`를 `Cache-Control: no-cache`로 답해서, 브라우저가 앞 릴리스의 스크립트를 붙들지 않습니다.

### 1.7 대시보드: 잠금, 값을 채운 가져오기, 이주 더 없음

- 문서에 `editable: false`가 든 대시보드(잠긴 Grafana 파일을 가져오면 그대로 남음)는 **이 버전부터 잠깁니다**. 설정이나 대시보드 화면에서 풀기 전에는 update, patch, 버전 복원, 삭제가 409 `dashboard_locked`로 거절됩니다. 그 밖에는 바뀌는 것이 없고, 쓸 수 있는 사람은 풀 수 있습니다. 권한이 아닙니다.
- 다른 Grafana용으로 공유한 파일을 가져올 때 이제 상수의 값을 묻고 채웁니다. 전에는 `${VAR_…}`가 대시보드에 남았습니다. 앞서 가져온 대시보드는 가진 그대로입니다.
- 00061 뒤에 이주를 더하지 않습니다.

### 1.8 값이 필요 없는 콘솔 변경

- **저장한 검색.** Advanced Search의 저장한 검색은 이제 로그인한 사람별로 남깁니다. 업그레이드 전에 브라우저에 저장한 것은 그 뒤 그 브라우저에서 처음 로그인한 사람에게 옮겨지고, 같은 브라우저를 쓰는 다른 사람에게는 보이지 않습니다.
- **메뉴 폭.** 1280px부터는 전체 사이드바, 768~1279px은 아이콘만 남는 좁은 막대(**메뉴 펴기**로 펴며 고른 값은 브라우저에 남습니다), 768px보다 좁으면 위쪽 막대의 단추로 메뉴를 엽니다. 화면 배치는 480, 768, 1280, 1440px에서 바뀝니다.
- **모양과 부품.** Windows와 Linux에서는 Pretendard를 씁니다(Apple 기기는 시스템 글꼴 그대로이고, 콘솔이 직접 내보내므로 폐쇄망에서도 됩니다). 아이콘도 바뀝니다. 확인 창은 X가 없는 alert dialog이며 답을 고르거나 Escape를 누릅니다. 읽는 중 표시는 1초 뒤에 나오고, 작업 결과는 스낵바로 알리며, 검색 칸의 role은 `searchbox`입니다. 열린 메뉴의 밖을 누르면 메뉴만 닫힙니다. 클러스터를 읽거나 셸을 열거나 편집 화면을 벗어나는 탭은 화살표로 옮긴 뒤 Enter를 눌러야 열립니다. 서랍의 Pod 표에서 준비되지 않은 Pod는 노란색이고, True가 나쁜 뜻인 조건은 True일 때 빨간색입니다. 둘 다 전에는 초록색이었습니다.
- **단추 이름.** 스크립트나 사내 안내서가 인용할 수 있는 이름입니다. **확인**(새 API 키, 비밀번호 초기화) → **닫기** 또는 **다시 로그인**, 로그인 확인의 **확인** → **다시 로그인**, 사용자 **생성** → **추가**, **확인** → **연결 확인**, **JSON 확인**, **가져오기 확인**.
- **Ctrl+K**(Mac은 ⌘K)가 모든 화면에서 새 [Go to 창](features.md#go-to-창)을 엽니다. 대시보드 보기에서도 마찬가지이며, 그곳에서 **F**는 대시보드 목록으로 갑니다.
- Pod의 **Force delete**는 Terminating이 아니면 호출자가 무엇을 보내든 서버가 거절(409)합니다. 전에는 어떤 Pod든 강제로 지울 수 있었습니다. Cluster View의 강제 체크 상자는 없어졌고, 창은 Delete, Evict, 종료 유예 시간이 지난 Terminating Pod의 Force delete를 보입니다. `DELETE …/pods/{name}?force=true`를 부르는 클라이언트는 409를 예상해야 합니다. `created=<unix seconds>`를 붙인 delete는 그 생성 시각의 Pod만 건드립니다.
- **Evict**(`POST /api/v1/namespaces/{namespace}/pods/{name}/evict`, 키 `resource.pod.delete`)는 클러스터가 그 사람에게 `pods/eviction`의 `create`를 허용해야 합니다. [클러스터 요구 사항](cluster-requirements.md#1-권한rbac--모든-대상-클러스터)을 보세요. 허용하지 않는 클러스터에서는 Evict 선택만 닫힙니다.
- 클러스터를 등록하거나 고치거나 목록으로 볼 권한이 없는 사람의 클러스터 목록(`GET /api/v1/clusters`)에는 더 이상 `prometheus_service`, `log_search_service`, `trace_store_service`가 없습니다.
- Pods 목록은 여러 네임스페이스(`namespaces=`, 최대 20개. 화면 주소는 `?namespace=a,b`)와 `state=`를 받고, 거절된 네임스페이스는 403이 이름으로 알립니다. App map의 영역은 노드 목록을 읽습니다([클러스터 요구 사항](cluster-requirements.md#22-app-map-영역과-노드)).
- 로그: Pod 로그 경로가 `since_seconds`와 `timestamps`를 받고, 워크로드 경로 `GET /api/v1/namespaces/{namespace}/workloads/{kind}/{name}/logs/stream`이 새로 생겼습니다. `streams.enabled`이면 게이트웨이가 다른 로그 스트림과 함께 스트림 서버로 보냅니다. 앞에 직접 둔 게이트웨이는 Pod의 `logs/stream`을 통과시키는 방식대로 이 경로도 통과시켜야 합니다.
- 게이트웨이가 콘솔의 파일과 대시보드 모듈의 `/api/v1/obs/` 읽기 답을 gzip으로 압축합니다. 1 KiB 이상의 HTML · JSON · JavaScript · CSS · SVG만 압축하며, 인증 · 세션 · AI의 답은 압축하지 않습니다. 0.8.5는 아무것도 압축하지 않았습니다. 켜고 끄는 값은 없습니다.

### 1.9 여러 클러스터가 읽는 지표·로그 저장소

0.9.0부터는 한 주소(와 tenant)의 지표·로그 저장소를 등록된 클러스터 둘 이상이 읽으면, 거기에 자기 클러스터 라벨 값이 있는 클러스터만 읽습니다. 0.8.5는 값 없이 읽었으므로 클러스터마다 모든 클러스터의 시리즈가 보였습니다. 이제 값이 없는 클러스터는 그 저장소의 모든 읽기에 409를 받고 Check의 Prometheus 또는 로그 저장소 줄이 빨갛게 됩니다. 대시보드 모듈이 켜져 있든 꺼져 있든 같습니다. 두 창은 예외로 200을 받습니다. Optimization은 사용량을 metrics-server에서 가져오고, Storage는 목록을 그대로 보이고 사용량만 비웁니다. 둘 다 메트릭 저장소를 읽지 않는다고 적습니다.

- **업그레이드 전에 확인하세요.** 클러스터마다 읽는 주소를 봅니다. 자기 주소이거나 설치의 `features.prometheus.url`, `features.logSearch.url`입니다. `features.logSearch.clusters`에 적힌 클러스터는 모두 설치의 로그 저장소를 읽는 것으로 셉니다. 둘이 한 주소를 읽으면 각자 값이 있어야 합니다.
- **지표.** 해당 클러스터마다 Admin → Clusters → Edit의 **Cluster label value**를 넣습니다. 클러스터별로 이 값을 정하는 차트 값은 없고, `features.prometheus.clusterLabel`은 라벨 이름입니다. 0.8.5에도 같은 칸이 있어 업그레이드 전에 넣을 수 있습니다.
- **로그.** 설치의 저장소는 `features.logSearch.clusters`에 모든 클러스터의 값을 적고 `features.logSearch.labels.cluster`에 라벨 이름을 둡니다. 클러스터 자체 저장소는 Admin → Clusters → Edit에서 로그 저장소의 클러스터 라벨 값을 넣습니다.
- 자격 증명으로 클러스터를 나누고 시리즈에 클러스터 라벨이 없는 저장소는 클러스터마다 따로 주소가 필요합니다([여러 클러스터가 읽는 지표·로그 저장소](operations.md#여러-클러스터가-읽는-지표로그-저장소)).

### 1.10 클러스터 값이나 테넌트를 함께 적은 메트릭 Service 등록

- 클러스터의 API 서버를 거치는 질의에는 둘 다 실리지 않습니다. 0.8.5는 말없이 뺐습니다. 이 판부터 Service를 직접 적고 클러스터 값이나 테넌트를 함께 저장하면 400입니다.
- 이미 저장된 등록은 전처럼 읽고, 두 값은 여전히 쓰이지 않습니다. 대시보드와 AI의 질의 답에는 그렇다는 경고가 붙고, Admin → Clusters → Check의 Prometheus 줄은 노란색입니다.
- 그 클러스터에서 권한이 네임스페이스로 제한된 사람에게는 이 메트릭을 주지 않습니다. 다른 클러스터에 있는 같은 이름의 네임스페이스 계열이 자기 것처럼 보일 수 있기 때문입니다. Optimization 표는 사용량을 metrics-server에서(한 순간의 표본) 가져오고, Storage 창의 PVC 사용량은 빕니다. 둘 다 까닭 한 줄이 보입니다. 대시보드 질의는 `modules.dashboards.queryPool.namespaceScope`를 켰으면 409이고, 끈 상태면 전처럼 403입니다.
- 해당 클러스터는 업그레이드 전후에 Kubeast 데이터베이스에서 `SELECT id FROM clusters WHERE COALESCE(prometheus_url,'') = '' AND COALESCE(prometheus_service,'') <> '' AND (COALESCE(prometheus_cluster_label,'') <> '' OR COALESCE(prometheus_tenant,'') <> '');`로 찾습니다. 업그레이드 뒤 이름을 붙여 더하는 저장소는 두 값과 함께 저장할 수 없습니다.
- 자기 저장소를 적지 않았고 클러스터 값이나 테넌트가 있으며 설치의 `features.prometheus.service`나 발견한 Service로 읽는 클러스터(`features.prometheus.url`이 없을 때)도 같습니다. 이런 등록은 저장이 거절되지 않습니다. 위 질의에는 나오지 않습니다. `prometheus_url`과 `prometheus_service`가 모두 비어 있고 두 값 가운데 하나가 있는 행입니다.
- 고치려면 값이 적용되는 URL로 저장소를 적거나, Service가 그 클러스터의 계열만 담고 있으면 클러스터 값과 테넌트를 지웁니다.

### 1.11 AI 모델 감사 행이 남기는 값

- 0.8.5부터 모델 설정의 행(만들기, 고치기, 지우기, 연결 시험, 모델 목록)은 `api_key_env`와 `api_key_secret_key`를 ai-service가 키 변수로 받는 이름일 때만 남기고, `api_key_secret_name`은 값이 있다는 것만 남깁니다. 0.9.0부터는 `base_url`도 사용자 부분·질의·조각 없이 남기고, 공개된 꼴의 키가 든 이름·모델·provider·헤더 이름은 남기지 않습니다. 컨트롤러의 `ai.model_config.sync` 행과 `ai.model.fallback` 행의 설정 이름도 같습니다([감사 로그 계획](audit-log-plan.md)).
- 업그레이드 전에 쓴 행과 그 행이 옮겨 간 곳(서비스 로그, 내보낸 파일)은 바뀌지 않습니다. 변수 이름이나 Secret 이름을 적는 칸, 또는 주소에 키 자체를 적은 적이 있으면 그 키를 새 것으로 바꾸세요.

## 2. 모듈 켜기

```yaml
modules:
  dashboards:
    enabled: true
```

이 값으로 `--reset-then-reuse-values` 업그레이드를 하세요. 다시 `false`로 두면 차트가 모듈의 객체를 걷어 냅니다. 대시보드는 데이터베이스에 남습니다([4](#4-모듈-끄기)).

### 2.1 차트가 더하는 것

| 객체 | 무엇 |
| --- | --- |
| Deployment·Service `dashboards-service` | 포트 8010의 파드 `modules.dashboards.replicas`개(1). 이미지 `images.dashboardsService`의 릴리스 태그, `resources.dashboardsService`(요청 50m·64Mi, 한도 256Mi). `pdb.enabled`면 2대부터 PodDisruptionBudget |
| Deployment·Service `k8s-service-query` | 질의 풀: k8s-service 이미지를 `SERVER_ROLE=query`로. 파드 `modules.dashboards.queryPool.replicas`개(1), `.resources`(요청 100m·128Mi, 한도 512Mi), `pdb.enabled`면 2대부터 PodDisruptionBudget, `.autoscaling.enabled`면 HPA. k8s-service의 서비스 계정과 Prometheus·로그 저장소 자격 증명을 가지며 서비스 토큰은 없습니다. `queryPool.enabled: false`면 빠지고, 그때 Service는 k8s-service 파드를 고릅니다 |
| 게이트웨이 location | `/api/v1/dashboards`는 dashboards-service로, `/api/v1/obs/` 아래 정확한 경로 스무 개(`prometheus/status`, `query`, `query_range`, `query_exemplars`, `labels`, `metrics`, `logsearch/status`, `query`, `logql`, `labels`, `estimate`, `traces/search`, `metrics`, `trace`, 그리고 `profiles/status`, `types`, `labels`, `render`, `series`, `top`)는 질의 풀의 `/api/v1/…`로 갑니다. `/api/v1/obs/` 아래 다른 경로는 게이트웨이의 JSON 404입니다 |
| ConfigMap | `MODULES_ON`에 `dashboards`가 들어가고, `ai.enabled`면 `MODULE_AI_TOOLS`에 이 모듈의 AI 도구 열세 개가 들어갑니다. 체크섬이 바뀌므로 이를 읽는 파드가 한 번 교체됩니다 |
| 메트릭 | 두 Service 모두 `kubeast.io/metrics: "true"`가 있어 차트의 ServiceMonitor가 수집합니다([메트릭](metrics.md)) |

화면 옆의 떠 있는 채팅과 MCP 서버에는 이 모듈의 읽기 도구(`dashboards_search`, `dashboards_get`, `dashboards_signal_links`, `dashboards_versions`, `dashboards_version_get`, `dashboards_panel_query`, `dashboards_panel_state`, `dashboards_analysis`, 그리고 클러스터에 프로파일 저장소가 있으면 `dashboards_profiles`)가 부른 사람의 토큰이 허락하는 만큼 주어집니다. 쓰기는 채팅에만 있고 알림 조사에는 하나도 주어지지 않습니다. 모듈의 화면은 패널의 질의를 떠 있는 채팅에 알리고, 편집기·이력·가져오기·읽지 못한 대시보드 화면도 자기가 보여 주는 것을 알립니다.

### 2.2 NetworkPolicy

`networkPolicy.enabled`면 차트가 0.8.5의 정책 옆에 정책을 더합니다. 0.8.5의 정책은 바뀌지 않습니다(정책은 더해집니다).

- **dashboards-service**: 게이트웨이에서 8010으로 들어옴. auth-service 8004와 차트의 PostgreSQL로 나감. 반대쪽 끝: 게이트웨이가 그리로 나가고, auth-service와 PostgreSQL이 그에게서 받습니다. `ai.enabled`면 ai-service가 게이트웨이 8000으로 나갑니다. 이 모듈의 AI 도구가 거기서 경로를 부르기 때문입니다.
- **k8s-service-query**: 게이트웨이에서 8002로 들어옴. 데이터베이스, Redis, auth-service 8004, dashboards-service 8010(`logReadsPerMinute`이나 `logAuditWindowMinutes`가 0보다 클 때, 기본은 둘 다), API 서버 443·6443(그리고 `networkPolicy.apiserverCIDR`), `features.prometheus.egressCIDRs`·`features.logSearch.egressCIDRs`의 지표·로그 저장소로 나감(k8s-service와 같음). 반대쪽 끝: 게이트웨이가 그리로 나가고, auth-service, PostgreSQL, Redis, dashboards-service가 그에게서 받습니다.
- `metrics.networkPolicy.from`이 있으면 그 수집기가 두 서비스의 포트로 들어옵니다.

### 2.3 데이터베이스 연결

이 모듈의 풀은 차트의 연결 검사(`kubeast.dbConnections`)에 들어가며, 파드마다 롤아웃 때 하나 더 셉니다.

| 풀 | 기본 | 세는 수 |
| --- | --- | --- |
| `postgresql.pool.dashboardsService.maxConns` | 5 | (`modules.dashboards.replicas` + 1) × 5, 1대면 10 |
| `postgresql.pool.k8sServiceQuery.maxConns` | 3 | (파드 + 1) × 3, 1대면 6. autoscaling이면 그 `maxReplicas` |

- 다른 서비스마다 1대와 이 모듈: 172. 기본 `postgresql.maxConnections` 300 안입니다.
- auth-service, session-service, k8s-service, ai-service 3대씩과 이 모듈: 306. 렌더링이 `Raise postgresql.maxConnections to 306 or more`로 멈춥니다. `modules.dashboards.replicas: 3`이면 316이고, 질의 풀도 3대면 322입니다. 값을 올리거나, 풀이나 파드 수를 줄이거나, 연결을 더 받는 데이터베이스를 쓰세요([여러 대로 띄우기](high-availability.md)).
- 외부 데이터베이스는 NOTES에 찍힌 합을 그 `max_connections`와 견주세요.

### 2.4 살펴볼 값

| 값 | 기본 | 정하는 것 |
| --- | --- | --- |
| `modules.dashboards.replicas` | 1 | dashboards-service 파드 수. 2 이상이면 `pdb.enabled`일 때 PodDisruptionBudget |
| `modules.dashboards.versions.keep`, `.maxAgeDays` | 50, 30 | 대시보드마다 남기는 버전 |
| `modules.dashboards.queryPool.enabled`, `.replicas`, `.resources`, `.autoscaling` | true, 1, 위와 같음, 끔 | 질의 풀의 파드 |
| `modules.dashboards.queryPool.perPersonPerMinute` | 240 | 질의 풀 파드마다 한 사람이 1분에 하는 Prometheus 읽기 |
| `modules.dashboards.queryPool.logReadsPerMinute`, `.logAuditWindowMinutes` | 60, 5 | 대시보드를 위한 로그 읽기의 1분 한도와, 한 사람의 같은 읽기를 창마다 감사 행 하나로 |
| `modules.dashboards.queryPool.namespaceScope`, `features.prometheus.namespaceLabel`, `features.prometheus.exportedNamespaceLabel` | false, namespace, "" | 네임스페이스로 한정된 권한이 질의 풀에서 자기 네임스페이스를 읽는지. 켜기 전에 [대상 클러스터 요구 사항](cluster-requirements.md#네임스페이스-라벨-대시보드-질의-풀의-namespacescope)을 읽으세요 |
| `modules.dashboards.signalLinks` | mode "off" | logs 패널 줄에서 그 트레이스와 파드로, 스팬에서 그 로그·지표·파드로, 파드에서 그 서비스의 트레이스로 가는 연결 |
| `modules.dashboards.trash.keepDays` | 30 | 삭제한 대시보드가 휴지통에 머무는 일수. 그 뒤 서비스가 영구히 지웁니다 |
| `modules.dashboards.grafanaCom.enabled`, `.egressCIDRs` | false, [] | grafana.com 번호로 가져오기: 고정 호스트 하나를 사람이 가져올 때 읽습니다. `networkPolicy.enabled`이고 스위치를 켜면 `egressCIDRs`(grafana.com 주소)가 없을 때 렌더가 멈춥니다 |
| `modules.dashboards.temporary.enabled`, `.maxHours` | false, 168 | 스스로 끝나는 대시보드와, 새 대시보드에 줄 수 있는 가장 긴 시간 |
| `modules.dashboards.aiFeedback.keepDays` | 90 | AI 도움 답에 남긴 Good·Not good 표시를 보관하는 일수 |
| `features.profileStore.*` | 꺼짐 | Profiles 화면과 `dashboards_profiles`를 위한 Pyroscope 프로파일 저장소. `url`과 `clusters`는 함께 정하거나 둘 다 비웁니다([설정](configuration.md#새-값의-단계)) |
| `auth.oidc.teamSync.enabled`, `.prefix`, `.mapping`, `.maxGroups` | false, "", [], 200 | 로그인이 그 사람의 그룹을 Team으로 만듭니다. 끄면 읽거나 쓰는 것이 없습니다. `googleGroups`와 함께면 `prefix`나 `mapping`을 정하세요. 비우면 직원이 만든 모든 그룹을 가져옵니다 |

값마다의 단계와 확인한 것은 [설정](configuration.md#새-값의-단계)에 있습니다.

### 2.5 켜기 전에

- **이미지**: 노드가 미러나 허용 목록으로 이미지를 받는 설치는 `ghcr.io/junginho0901/kubeast-dashboards-service`의 릴리스 태그를 더하세요. 질의 풀은 k8s-service 이미지를 씁니다.
- **역할**: 대시보드를 봐야 하는 사용자 지정 역할은 그 클러스터들의 `resource.dashboard.read`, 바꿔야 하면 `resource.dashboard.write`, AI 도구에는 `ai.tool.dashboards_*` 키가 필요합니다([대시보드](dashboards.md#권한)).
- **Docker Compose**는 이 모듈을 돌리지 않습니다.

## 3. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.0 \
  -n kubeast --reset-then-reuse-values
```

- auth-service가 시작할 때 이주 00044부터 00061까지 적용합니다(00043은 0.8.4에서 이미 적용되어 있고, 0.8.3에서 올라오면 함께 적용됩니다). `migrations.mode: job`이면 이주 Job이 합니다. 00044는 `dash_dashboards`·`dash_versions`를 더하고 다른 표는 바꾸지 않습니다. auth-service, session-service, k8s-service, ai-service는 스키마 61을 기다리고, 모듈을 켰으면 dashboards-service도 기다립니다.
- **00046 뒤의 이주.** 모두 Down이 있고, 더하는 것은 없을 때만 만듭니다. 00047 `dash_library_panels`·`dash_library_panel_uses`, 00048 `dash_annotations`, 00049 `cluster_stores`가 신호 `metrics`·`profiles`를 가질 수 있게 함, 00050 `dash_saved_views`, 00051 `dash_stars`·`dash_recent_views`, 00052 `dash_dashboards`의 공개 범위 `team`과 `dash_dashboard_teams`, 00053 `dash_playlists`·`dash_playlist_items`, 00054 칸 `dash_dashboards.expires_at`, 00055 `dash_ai_feedback`, 00056 `dash_ai_feedback`의 `task` 검사에 값 `write_transform`·`explain_transform`, 00057 `cluster_register_codes`(명령줄 클러스터 등록의 일회용 코드 표, `auth.clusterRegisterCodes.enabled`를 켜기 전에는 비어 있음), 00058 그 표의 칸 `receives`(코드 하나가 받은 kubeconfig 수), 00059 `clusters`의 칸 `label_names`(클러스터의 이름을 정하기 전에는 비어 있음), 00060 가져온 대시보드의 uid 색인, 00061 `clusters`의 칸 `display_mark`(클러스터에 색과 이름표를 주기 전에는 비어 있음). 팀 동기화는 0.8.4도 가진 00043으로, 칸 `organizations.external_id`와 `oidc_team` 종류에 대한 유일 색인, `auth_user_teams`입니다. 이 가운데 핵심 표를 바꾸는 것은 00043, 00049, 00059, 00061입니다. 00043은 `organizations`를 바꾸고, 00049는 `cluster_stores`의 검사를 바꾸고 Prometheus를 가리키는 클러스터마다 기본 `metrics` 행을 더하며, 00059와 00061은 `clusters`에 칸을 더합니다. 00043의 행과 칸은 `auth.oidc.teamSync.enabled`를 켜기 전에는 아무것도 읽지 않습니다.
- **번호.** 00039~00043은 0.8.4의 이주이고 0.9.0은 자기 이주를 00044부터 빈칸 없이, 다시 쓰는 번호 없이 매깁니다(00001~00061이 이어짐). 0.8.5가 스키마 43에 둔 데이터베이스는 00044부터 이어 가며, 00043 파일은 두 릴리스가 같습니다.
- **클러스터 저장소** (00046). 클러스터는 신호마다 저장소를 여러 개 가질 수 있고(00049가 `metrics`와 `profiles`를 더함), 신호마다 하나가 기본입니다(`cluster_stores`, 신호마다 최대 5개. `GET`·`POST` `/api/v1/clusters/{id}/stores`, `PATCH`·`DELETE` `…/stores/{signal}/{name}`). 클러스터가 지금 가리키는 로그 저장소와 트레이스 저장소는 같은 Secret을 가진 `default`라는 기본 저장소가 됩니다. `clusters`의 옛 칸은 그대로 남고, 기본 저장소가 바뀔 때마다 옛 칸에도 같이 쓰며(옛 `PATCH /api/v1/clusters/{id}`의 칸은 기본 저장소에 씁니다), 그 칸을 보내던 쪽은 바뀌는 것이 없습니다. 종류 접두어가 없거나, 접두어 뒤가 비었거나, 접두어가 둘인 트레이스 값은 0.8.5도 무시하므로 옮기지 않고, 이주가 어느 클러스터인지 경고로 남깁니다. k8s-service가 저장소를 읽고, Admin > Clusters > Stores가 고치며, 질의의 `source`가 하나를 고릅니다. 콘솔 자체의 그래프는 기본 저장소를 읽습니다.
- **messages 색인** (00045). 이주가 messages에 (session_id, created_at DESC, id DESC) 색인을 CREATE INDEX CONCURRENTLY로 만들므로 만드는 동안에도 채팅이 저장되고, 새 색인이 대신하는 idx_messages_session_id를 지웁니다. 그 뒤로 대화의 마지막 100개와 쪽 읽기는 대화의 모든 메시지를 읽어 정렬하지 않고 순서대로 읽습니다(시험에서 메시지 5,000개 대화에 5,000행 대신 100행). 메시지 105,000개에서 133 ms 걸렸습니다. 만들기가 중간에 끊기면(Job 기한 초과, 파드 재시작) 무효 색인이 남고, 다음 실행이 그것을 지우고 다시 만듭니다.
- messages 표가 아주 크면 job 모드(`migrations.mode: job`)로 이주하세요. [고가용성](high-availability.md#시작하기-전에)이 큰 데이터베이스에 그렇게 권합니다. startup 모드에서는 auth-service의 startup probe가 이주에 180초를 주고 그 뒤 파드를 다시 시작하며, Job의 `activeDeadlineSeconds`는 600입니다. 기한에 끊긴 만들기는 다음 업그레이드가 다시 만듭니다.
- `--wait` 없는 `helm upgrade`는 파드가 준비되기 전에 끝납니다. 이주가 실패하면 그것을 기다리는 서비스의 새 파드가 옛 파드 옆에 남고, 그 파드들과 auth-service 로그에 나옵니다. `migrations.mode: job`이면 Job이 실패하고 어느 서비스도 바뀌지 않습니다.
- 모듈을 끄면 Kubeast Deployment마다 새 이미지로 파드가 하나씩 교체됩니다. 켜면 dashboards-service와 k8s-service-query 파드가 뜨고, ConfigMap을 읽는 파드가 새 줄 때문에 한 번 더, 게이트웨이 파드가 새 location 때문에 교체됩니다.
- `--reuse-values`는 전처럼 안내와 함께 멈춥니다.
- 2026-12-24에 kind에서 0.8.5로부터 출시 전 0.9.0 코드의 빌드로 올리는 리허설을 했습니다(모듈을 끈 채 시작). 기본값, `secrets.existingSecret`(설치가 자기 키를 하나 더 넣은 경우 포함), PgBouncer를 거치는 외부 데이터베이스, `ai.enabled: false`, 복제본 3개가 통과했습니다. 기본값과 복제본 3개에서는 그 뒤 모듈을 켰다가 다시 껐습니다.
- Kubernetes 1.29.14에서는 그 버전에 필요한 값으로 올리기가 통과했고, 기본값으로 올리면 렌더에서 멈춥니다.

### 3.1 Deployment가 교체되는 동안의 로그인

권한이 로그인 쿠키에 브라우저가 담아 주는 3,800바이트에 들어가지 않는 사람은 권한을 하나도 담지 않은 토큰(claim `gl`)을 받고, 모든 서비스가 권한을 auth-service에서 읽습니다. 0.8.4와 0.8.5의 서비스는 이 claim을 이미 읽으므로 0.8.5에서 올릴 때는 이 때문에 거절되는 사람이 없고, 아래 내용은 0.8.3 이하에서 바로 올릴 때에만 해당합니다. 이때 이 claim을 아직 모르는 서비스(업그레이드로 아직 교체되지 않은 파드)는 그 토큰을 권한이 없는 토큰으로 보고 403으로 답합니다.

- **누가.** 0.9.0 방식으로 쓴 권한이 차트의 4096비트 서명 키와 UUID 클러스터 이름으로 3,800바이트를 넘는 사람입니다. 0.8.3에서 전체 토큰으로 로그인하던 사람도 들어갑니다. 그 뒤 Read 목록에 0.9.0의 `ai.tool.dashboards_*` 키 아홉 개를 포함한 키가 더해져서, 클러스터 두 개의 Read도 크기를 넘습니다. 토큰은 로그인하거나 갱신할 때 만들어지며 몇 분마다입니다. API 키를 교환해 받는 토큰과 OAuth(MCP) grant의 액세스 토큰도 같습니다. Read 상한이면 클러스터 첫 개부터 표시가 붙으므로, 업그레이드 중에 만든 토큰은 아직 교체되지 않은 서비스에서 403을 받습니다. 업그레이드 전에 만든 토큰은 권한을 모두 담고 있어 그대로 동작합니다.
- **언제까지.** 릴리스의 모든 Deployment 교체가 끝날 때까지입니다. Deployment마다 따로 교체되므로 그 서비스에 옛 파드가 남아 있는 동안만 그 서비스가 403으로 답합니다. 다시 로그인해도 같습니다.
- **할 일.** 교체가 끝나기를 기다립니다(각 Deployment의 `kubectl rollout status`). 그 밖에 할 일은 없고, 끝난 뒤 다시 로그인할 필요도 없습니다. 업그레이드 전에 만든, 권한을 모두 담은 토큰은 그대로 동작합니다.

## 4. 모듈 끄기

- `modules.dashboards.enabled: false`로 두고 업그레이드하세요. 차트가 dashboards-service, 질의 풀, 그 Service, NetworkPolicy, 게이트웨이 location, ConfigMap의 이 모듈 줄을 걷어 냅니다. ConfigMap을 읽는 파드와 게이트웨이 파드가 한 번 교체됩니다.
- 화면은 `GET /api/v1/cluster/features`가 이 모듈 이름을 더 알리지 않으면 이 모듈을 보이지 않고, AI에도 그 도구가 더 주어지지 않습니다.
- `dash_` 표들의 행과 이 모듈의 감사 행은 남습니다. 다시 켜면 모듈이 그대로 다시 다룹니다.

## 5. 0.8.5로 되돌리기

**먼저 사용자 정의 역할을 고치세요.** 0.8.5는 대시보드 키를 모르므로, 그 키를 가진 사용자 정의 역할을 저장하면 400 `Unknown permissions`가 됩니다. 역할 화면은 역할이 가진 키를 모두 다시 보내므로 설명만 바꿔도 같습니다. 되돌리기 전에 각 사용자 정의 역할에서 아래 키 17개를 빼세요(기본 역할은 0.8.5가 다시 씁니다). `resource.dashboard.read`, `resource.dashboard.write`, `ai.tool.dashboards_search`, `ai.tool.dashboards_get`, `ai.tool.dashboards_signal_links`, `ai.tool.dashboards_versions`, `ai.tool.dashboards_version_get`, `ai.tool.dashboards_panel_query`, `ai.tool.dashboards_create`, `ai.tool.dashboards_patch`, `ai.tool.dashboards_import_grafana`, `ai.tool.dashboards_restore`, `ai.tool.dashboards_assist`, `ai.tool.dashboards_analysis`, `ai.tool.dashboards_profiles`, `ai.tool.dashboards_panel_state`, `ai.tool.dashboards_guided`. 카탈로그는 모듈을 꺼도 이 키들을 보여 주므로 "모두 선택"에도 들어 있습니다. 키 `resource.pod.debug`도 0.8.5가 같은 식으로 모르므로, 되돌리기 전에 그 키를 가진 사용자 정의 역할에서 빼세요.

```bash
helm history kubeast -n kubeast                        # 0.8.5의 revision
helm rollback kubeast <revision> -n kubeast
```

- **데이터베이스**: `helm rollback`은 Down 이주를 돌리지 않으므로 표와 칸과 messages 색인이 남습니다. 0.8.5의 서비스는 스키마 43 이상을 기다리며 61은 이를 만족하고, 그 서비스 어느 것도 이 모듈의 표를 읽지 않습니다. 0.8.5는 클러스터마다 기본 지표·로그·트레이스 저장소를 옛 칸에서 읽는데 0.9.0이 그 칸을 기본 저장소와 같게 두므로 전처럼 읽힙니다. 기본이 아닌 저장소는 0.8.5에 보이지 않고, 0.8.5가 도는 동안 옛 칸을 바꾼 것은 0.9.0이 돌아오면 `cluster_stores`로 옮겨집니다. auth-service가 시작할 때, 그 5분 뒤에 한 번 더(교체 중에 0.8.5 파드가 답한 수정 몫), 그리고 클러스터의 저장소를 바꾸는 매 변경의 처음에 옛 칸을 읽어, 옛 칸과 다른 기본 저장소를 옛 칸의 값으로 맞춥니다(클러스터는 새 config 버전을 받고, 옛 칸이 기본 저장소보다 앞섭니다). 업그레이드 전에 받은 백업은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#복원-restoring)대로 되살립니다. 이주 00044는 표가 없는 곳에만 만듭니다. 00043의 칸 `organizations.external_id`와 그 색인, 팀 동기화가 만든 팀(종류 `oidc_team`), `auth_user_teams`는 남습니다. 0.8.5는 종류 `team`인 팀만 목록·생성·확인하므로 `oidc_team` 행과 새 칸을 읽지도 바꾸지도 않고, 0.8.5의 로그인은 소속을 바꾸지 않습니다. 0.9.0은 다음 OIDC 로그인 때 그 사람의 팀을 맞춥니다.
- **PostgreSQL**: 차트에 든 데이터베이스를 쓰면 되돌릴 때 이미지가 0.8.5의 것(`postgres:18.7-alpine3.24`)으로 바뀌어 파드가 한 번 다시 뜨고, 그동안 데이터베이스가 필요한 요청은 실패합니다. 외부 데이터베이스는 해당하지 않고, 0.8.5 때 이미 `images.postgres`를 직접 정했다면 그 이미지를 그대로 씁니다.
- **모듈**: 0.8.5 revision에는 그때의 값이 있습니다. 그 값이 모듈을 끄면 되돌리기가 dashboards-service와 질의 풀, 그 경로를 걷어 내고, 대시보드는 다시 올릴 때를 위해 데이터베이스에 남습니다. 그 값이 모듈을 켜면 0.8.5는 `MODULES_ON`에 이름만 넣고 아무것도 돌리지 않습니다.
- **역할**: 0.8.5의 auth-service가 시작할 때 0.8.5의 기본 역할 키를 다시 쓰므로 Read와 Write는 이 모듈의 키를 잃습니다.
- **Kubeast 네임스페이스에 남는 Secret**: 0.8.5는 등록 코드도, 둘 이상의 저장소도 모릅니다. 명령줄 도구가 보냈지만 아직 등록하지 않은 kubeconfig는 이름이 `cluster-register-code-<id>-<suffix>`인 Secret에 남습니다(`auth.clusterRegisterCodes.enabled`를 켠 경우만. 다시 업그레이드하면 0.9.0이 코드가 만료된 뒤 지우고, 직접 지워도 됩니다. `kubectl get secret -n <namespace> -o name | grep cluster-register-code-`로 찾습니다). 한 번 기본이었던 저장소는 `--<name>`이 없는 이름(`cluster-prometheus-<cluster>` 등)을 그대로 쓰며, 지울 때 다른 저장소가 기본이었다면 그것도 남습니다. 0.8.5에서 클러스터를 지우면 기본 지표·로그·트레이스 저장소의 Secret만 지워집니다. 그 밖의 저장소의 Secret(`cluster-prometheus-<cluster>--<name>`, `cluster-logsearch-<cluster>--<name>`, `cluster-tracestore-<cluster>--<name>`, `cluster-profilestore-<cluster>--<name>`)은 직접 지울 때까지 남습니다.
- **저장한 검색**: 0.9.0은 Advanced Search의 저장한 검색을 브라우저에 그 사람의 id로 두고 옛 항목을 지우므로, 0.8.5에서는 목록이 비어 보입니다. 다시 업그레이드하면 돌아옵니다.
- **instant 질의**: 0.8.5의 k8s-service는 다시 `time`을 빼고 읽습니다.
- **클러스터별 Label names**: 0.8.5는 이 칸을 모르므로 되돌리면 모든 클러스터가 설치의 이름으로 읽고 오류는 나지 않습니다. 수집기가 다른 이름을 쓰는 클러스터는 다시 업그레이드할 때까지 로그 줄·span·시리즈를 덜 읽습니다. 저장된 이름은 데이터베이스에 남습니다.
- kind에서 한 번 리허설했습니다(2026-12-24, 기본값, 0.9.0에서 모듈을 켠 상태): 0.8.5로 `helm rollback`한 뒤 다시 올렸습니다. 하나를 빼고 모든 확인이 통과했습니다. 0.8.5의 auth-service 파드 하나가 뜬 직후 한 번 재시작한 뒤 정상으로 돌았고, 까닭은 모릅니다. 2026-12-25에는 `streams.enabled: true`로 켠 설치와 `secrets.existingSecret`을 쓰는 다른 설치에서 같은 일을 했습니다. 데이터는 그대로 돌아왔고, 요청은 PostgreSQL이 재시작하는 11~13초 동안에만 실패했습니다. 2026-12-26에는 둘을 함께 쓰고 TLS로 붙는 외부 PostgreSQL과 여러 파드를 받는 서비스를 2개씩 둔 설치에서 했습니다. 모든 확인이 통과했고, 세 번 바꾸는 동안 1초마다 보낸 로그인된 요청은 하나도 실패하지 않았습니다.
