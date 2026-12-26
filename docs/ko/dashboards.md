[English](../dashboards.md) | **한국어**

# 대시보드

대시보드 모듈은 대시보드를 Kubeast 데이터베이스에 보관합니다. Grafana 대시보드를 가져오고 내보내며, 각 클러스터의 Prometheus·로그 저장소·트레이스 저장소에서 패널을 그리고, Explore에서 질의 하나를 바로 돌리며, AI 채팅에 대시보드를 찾고 읽고 만들고 바꾸는 도구를 줍니다.

모듈은 기본값에서 꺼져 있습니다(`modules.dashboards.enabled: false`, alpha). 끄면 차트는 이 모듈의 어떤 것도 렌더링하지 않고, 화면에 Observability 메뉴가 없으며, AI에는 대시보드 도구가 없습니다. 켜는 법은 [0.8.5에서 업그레이드](upgrade-0.9.0.md#2-모듈-켜기)에 있습니다.

## 무엇이 도나

| 부분 | 하는 일 |
| --- | --- |
| dashboards-service | 게이트웨이 `/api/v1/dashboards` 뒤의 파드 기본 1개(`modules.dashboards.replicas`, 2 이상이면 PodDisruptionBudget이 생기며, 저장이 지우는 버전은 그 저장의 트랜잭션 안에서 행 잠금으로 지우므로 파드끼리 순번을 정할 필요가 없습니다), 포트 8010. 대시보드와 그 버전을 저장하고 Grafana 대시보드를 가져오고 내보냅니다. 지표 저장소나 로그 저장소는 읽지 않습니다. 대시보드에는 질의와 제목이 있을 뿐 시리즈는 없습니다 |
| 질의 풀 k8s-service-query | k8s-service 이미지를 `SERVER_ROLE=query`로 한 벌 더 띄운 것으로, 게이트웨이 `/api/v1/obs/` 뒤에 있습니다. 패널과 변수와 Explore와 트레이스 보기가 하는 Prometheus·로그 저장소·트레이스 저장소 읽기만 받으며, 여는 사람으로 읽습니다. `modules.dashboards.queryPool.enabled: false`면 같은 경로가 k8s-service 파드로 갑니다 |
| 표 | `dash_dashboards`(대시보드마다 한 행)와 `dash_versions`(저장마다 한 행), 이주 00044. 다른 `dash_` 표는 뒤의 이주가 만듭니다. 모듈을 켜든 끄든 모든 설치가 이 이주를 적용합니다([코어와 모듈](core-and-modules.md#테이블)) |
| 화면 | Observability > Dashboards와 Observability > Explore. 브라우저는 모듈이 켜져 있을 때만 이 화면들을 받습니다. Explore는 그 클러스터에 읽을 수 있는 데이터 원천이 있을 때만 보입니다. Prometheus가 있거나, 로그·트레이스 저장소가 있고 `resource.pod.read`가 있을 때입니다 |
| AI 도구 | `ai.enabled`가 켜져 있으면 AI 채팅에 도구 열세 개([AI 도구](#ai-도구)) |

Docker Compose는 dashboards-service를 돌리지 않고 `MODULES_ON`도 두지 않으므로 Compose 설치에는 이 모듈이 없습니다.

## 권한

대시보드는 범위의 클러스터(`metadata.scope.cluster`)에 속합니다. 대시보드를 읽고 쓸 때마다 그 클러스터의 키를 봅니다. 범위가 `*`인 대시보드는 보는 사람이 고르는 클러스터의 대시보드이며, 모든 클러스터의 키(`*` 항목)를 봅니다. 실제로는 설치 관리자만 대시보드 키에 그 항목을 가지므로, `*` 대시보드는 설치 관리자만 열고 저장합니다.

| 무엇 | `/api/v1/dashboards` 아래 경로 | 키 | 감사 행 |
| --- | --- | --- | --- |
| 목록과 검색 | `GET /`(`q`, `tag`, `folder`, `metric`, `after`, 페이지 크기까지의 `limit`) | 대시보드 클러스터의 `resource.dashboard.read` | 없음 |
| 대시보드 하나, 그 범위만, 그 버전 목록, 한 버전의 문서 읽기 | `GET /{id}`, `GET /{id}/scope`, `GET /{id}/versions`, `GET /{id}/versions/{v}` | 그 클러스터의 `resource.dashboard.read` | 없음 |
| 지표의 저장된 패널 | `GET /panels?cluster=&expr=` | 그 클러스터의 `resource.dashboard.read`. 호출자가 목록으로 볼 수 있는 그 클러스터의 대시보드만 | 없음 |
| 내보내기 | `GET /{id}/export?format=…` | 그 클러스터의 `resource.dashboard.read`. 네임스페이스로 한정된 권한은 거절 | 없음 |
| 문서 검사, 가져오기 미리 보기 | `POST /validate`, `POST /import/preview` | 어느 클러스터든 `resource.dashboard.read` | 없음 |
| 만들기 | `POST /` | 범위 클러스터의 `resource.dashboard.write` | `dashboard.dashboard.create` |
| 바꾸기 | `PUT /{id}`(문서 전체), `PATCH /{id}`(JSON Patch) | 그 클러스터의 `resource.dashboard.write`. 다른 클러스터로 옮기기(`PUT`만)는 주인만, 옮겨 가는 클러스터의 키도 있을 때 | `dashboard.dashboard.update` |
| 지우기 | `DELETE /{id}` | 그 클러스터의 `resource.dashboard.write` | `dashboard.dashboard.delete` |
| 버전 되돌리기 | `POST /{id}/versions/{v}/restore` | 그 클러스터의 `resource.dashboard.write`, 그리고 그 버전을 저장한 클러스터(자기 클러스터 포함)의 `resource.dashboard.read`. 다른 클러스터였을 때 저장한 버전은 대시보드를 그 클러스터로 다시 옮기므로 주인만, 그 클러스터의 `resource.dashboard.write`도 있을 때. 주인이 아닌 쓰는 사람의 되돌리기는 이름, 폴더, 공개 범위를 그대로 둠 | `dashboard.dashboard.restore` |
| Grafana 대시보드 가져오기 | `POST /import` | 범위 클러스터의 `resource.dashboard.write` | `dashboard.dashboard.import` |
| 시간축 메모 읽기 | `GET /{id}/annotations?from=&to=&limit=` | 대시보드 클러스터의 `resource.dashboard.read`, 대시보드 읽기와 같음 | 없음 |
| 메모 추가·삭제 | `POST /{id}/annotations`, `DELETE /{id}/annotations/{annotation}` | 대시보드 클러스터의 `resource.dashboard.write`, 대시보드 변경과 같음(네임스페이스로 한정된 권한은 거절) | `dashboard.annotation.create`, `dashboard.annotation.delete` |
| 프로파일 읽기(종류, 레이블, 플레임 그래프, 상위 함수) | `GET /api/v1/obs/profiles/{status,types,labels,render,series,top}`, `/api/v1/dashboards` 아래가 아님 | 클러스터의 `resource.pod.read`, 그리고 클러스터가 그 사람에게 요청한 네임스페이스의 파드 로그 읽기를 허용할 것. AI 도구는 `ai.tool.dashboards_profiles`도 필요 | `render`, `series`, `top`에 `k8s.profiles.query` |
| 저장 보기 읽기 | `GET /saved-views`, `GET /saved-views/{id}` | 그 보기 클러스터의 `resource.dashboard.read`(공유 보기와 본인 것) | 없음 |
| 저장 보기 추가·변경·삭제 | `POST /saved-views`, `PATCH`·`DELETE /saved-views/{id}` | 그 보기 클러스터의 `resource.dashboard.write`, 변경·삭제는 만든 사람만(네임스페이스로 좁힌 권한은 거절) | `dashboard.saved_view.create`, `.update`, `.delete` |
| 재생 목록 읽기·만들기·바꾸기·지우기 | `GET /playlists`, `GET /playlists/{id}`, `POST /playlists`, `PUT /playlists/{id}`, `DELETE /playlists/{id}` | 읽기는 재생 목록의 클러스터에서 `resource.dashboard.read`, 쓰기는 같은 곳에서 `resource.dashboard.write`이며 네임스페이스로 제한된 권한은 거절됩니다 | `dashboard.playlist.create`, `dashboard.playlist.update`, `dashboard.playlist.delete` |
| AI 답 평가 | `POST /ai-feedback` | 본문의 클러스터에서 `ai.tool.dashboards_assist`와 `resource.dashboard.read`(네임스페이스 없음으로 한정된 권한은 거절) | `dashboard.ai_feedback.create` |
| AI 답 평가 세기 | `GET /ai-feedback/summary?since=&until=` | `admin.audit.read`(Admin > AI usage가 묻는 것과 같음) | 없음 |

- **비공개와 공유**: 새 대시보드는 저장할 때 `shared`라고 하지 않으면 주인만 봅니다. 남의 비공개 대시보드는 모든 읽기와 쓰기에서 없는 것(404)으로 답합니다. 공유 대시보드는 그 클러스터의 `resource.dashboard.read`를 가진 사람이 읽고, 그 밖의 사람이 읽으면 클러스터 이름 없이 같은 404로 답합니다. `resource.dashboard.write`를 가진 사람이 바꿉니다.
- **주인만**: 대시보드의 공개 범위를 바꾸거나, 이름을 바꾸거나, 다른 폴더로 옮기거나, 저장 또는 다른 클러스터 시절 버전 되돌리기로 다른 클러스터로 옮기는 것은 주인만 합니다(403, `after.permission` = `owner`). 편집기는 다른 사람에게 클러스터를 글로만 보입니다. 주인이 아닌 쓰는 사람이 대시보드 자기 클러스터의 버전을 되돌리면 그 내용을 되살리고 이름, 폴더, 공개 범위는 지금 그대로 둡니다. 기록 화면의 되돌리기 창이 그 사람에게 그렇다고 알립니다. 대시보드가 지금 있는 버전이 아닌 버전에서 한 저장은 주인만 하는 확인과 대상 클러스터 확인보다 먼저 충돌(409. 감사 행의 `error` 값이 `version_conflict`)이 되므로, 주인이 이름을 바꾸기 전에 편집기를 연 쓰는 사람은 거절이 아니라 대시보드를 다시 읽으라는 안내를 받습니다.
- **쓰기 키는 늘 필요**: 그 클러스터에서 읽기 키만 가진 주인은 자기 대시보드도 바꾸지 못합니다.
- **다시 확인**: 저장, 되돌리기, 지우기는 자기 트랜잭션 안에서 행을 잠근 뒤 다시 확인합니다. 그사이 다른 쓰기가 바꾼 것이 판단을 정합니다.
- **공유·팀 저장이 가리킬 수 있는 것**: 공유 또는 팀 대시보드의 만들기, 바꾸기, 패치, 버전 되돌리기, 가져오기는 `cluster` 변수에 저장한 값이 그 사람에게 아무 권한도 없는 클러스터이거나, 질의나 변수가 적은 저장소 이름(`source`)이 범위의 클러스터에 없거나 그 사람이 읽을 수 없는 저장소이면 거절합니다(400, 그 칸을 알려 줍니다). 로그, 트레이스, 외부 지표 저장소는 그 클러스터의 `resource.pod.read`가 있어야 하며, `install`은 언제나 쓸 수 있는 이름입니다. 없는 클러스터나 저장소와 읽을 수 없는 것은 같은 문장으로 답합니다. 저장된 공유·팀 버전에 이미 있던 값은 다시 거절하지 않지만, 라이브러리 패널 연결을 푼 패널은 대시보드에 새로 생긴 값입니다. 보는 사람이 늘어나는 저장은 전부 봅니다. 비공개 대시보드를 공유나 팀으로 올릴 때, 팀 대시보드를 공유로 올리거나 다른 팀과도 공유할 때입니다. Grafana의 데이터 소스 변수나 cluster 질의 변수에 저장돼 온 값은 클러스터 이름이 아니므로 보지 않으며, 범위가 `*`이면 클러스터를 볼 때 고르므로 `source`를 보지 않습니다. 공유 라이브러리 패널의 `source`에도 같은 규칙을 씁니다.
- **네임스페이스로 한정된 권한**은 그 클러스터의 대시보드를 클러스터 전체 권한처럼 읽습니다. 목록, 대시보드, 그 버전이 해당합니다. 쓰기, 가져오기, 내보내기는 거절합니다(403). 대시보드와 버전을 읽을 때 가져온 대시보드의 원본 Grafana JSON(`source.raw`)은 빼고 줍니다. 내보내기가 줄 그 JSON입니다. 대시보드 자체의 글(질의, 제목, 변수 값)에는 다른 네임스페이스 이름이 있을 수 있습니다. 패널이 보이는 시리즈는 질의 풀을 거쳐서만 오며, 그 사람의 네임스페이스로 묶입니다([질의 풀과 네임스페이스](#질의-풀과-네임스페이스)).
- **기본 역할**: Read는 `resource.*.read`를 가지므로 대시보드를 읽고, `ai.tool.dashboards_search`, `ai.tool.dashboards_get`, `ai.tool.dashboards_signal_links`, `ai.tool.dashboards_versions`, `ai.tool.dashboards_version_get`, `ai.tool.dashboards_panel_query`, `ai.tool.dashboards_profiles`, `ai.tool.dashboards_panel_state`, `ai.tool.dashboards_analysis`도 가집니다. Write는 `resource.dashboard.write`와 `ai.tool.*`를 더 가집니다. Admin은 모든 키를 가집니다. 역할 편집 화면에서는 이 키들을 Dashboards 아래에 보입니다.
- **메뉴**: Observability는 `resource.dashboard.read`를 가진 사람에게 보입니다. New dashboard와 Import는 어느 클러스터든 `resource.dashboard.write`가 있을 때, 보기의 편집 단추와 편집기의 저장·지우기, 이력의 되돌리기는 대시보드 클러스터에서 그 키가 있고 그곳 권한이 네임스페이스로 한정되지 않았을 때 보입니다. Export는 권한이 네임스페이스로 한정되지 않았으면 보입니다. 요청마다 판단은 서비스가 합니다.
- **패널의 읽기**는 콘솔이 그 클러스터의 저장소를 읽는 것과 같습니다. API 서버 프록시를 거치는 Prometheus 읽기는 그 사람으로 가고, 외부 지표 저장소는 그 클러스터의 `resource.pod.read`가 필요하며, 로그 읽기는 로그 검색의 확인을 거칩니다. 대시보드를 열 수는 있지만 그 클러스터의 저장소를 읽을 수 없는 사람에게는 패널에 "Permission needed"가 보입니다.

## Grafana와 가져오기·내보내기

### 가져오기

`POST /api/v1/dashboards/import`(화면에서는 Dashboards > Import)는 1 MiB 이하의 JSON 본문을 받습니다.

| 칸 | 무엇 | 빼면 |
| --- | --- | --- |
| `grafana` | Grafana가 내보낸 그대로의 대시보드: classic JSON, Grafana HTTP API 봉투(`{dashboard, meta}`) 안의 같은 것, V1 리소스(`dashboard.grafana.app/v1`, 그리고 `v0alpha1`·`v1beta1`), schema v2 리소스(`v2`, `v2beta1`) | 필수 |
| `name` | 폴더 안 이름: 소문자, 숫자, 대시, 63자까지 | 제목으로 만듦 |
| `folder` | Kubeast 폴더, 100자까지 | 맨 위 |
| `cluster` | 범위 클러스터 | `*`(화면은 콘솔의 클러스터를 보냄) |
| `visibility` | `private` 또는 `shared` | `private` |
| `message` | 첫 버전의 메모, 255자까지 | `Imported from Grafana` |

- **거절(400)**: Grafana 대시보드가 아닌 본문, schemaVersion 16 미만이거나 옛 `rows` 배치인 classic 대시보드(Grafana에서 열어 한 번 저장한 뒤 다시 내보내세요), Grafana 12의 schema `v2alpha1`, 리소스 봉투가 없는 schema v2 spec, 모델 검사가 거절하는 결과. 100자가 넘는 Grafana 제목은 앞 100자로 자르고 보고서의 조정 목록(`title`)에 적습니다.
- **남기는 것**: 원본의 모든 키는 모델로 옮기거나, 그 옆(`ext`)에 보관하거나, 일부러 뺍니다. 빼는 것은 Grafana 데이터베이스 id와 리소스 봉투의 키(누가 바꿨는지, 리소스 버전)뿐입니다. 원본 전체도 대시보드의 `source.raw`에 남습니다.
- **보고**: 답의 보고에는 `panels`, `preserved`(보관했지만 쓰지 않음), `dropped`, `adjusted`(모델에 맞게 바꾼 것과 그 까닭), `unsupported`(보관했지만 그리거나 돌리지 않음)가 있습니다. 감사 행에는 그 수만 남습니다.
- **맞춰 바꾸는 것**: 데이터 소스 변수는 cluster 변수가 되고, 클러스터처럼 이름 지은 query 변수는 그 변수에 묶입니다. 그러면 질의는 그 변수가 고른 클러스터로 갑니다. 10초보다 짧은 새로고침은 10초로 올립니다. 라이브러리 패널은 그것을 놓은 패널마다 펼쳐 씁니다. cluster 변수는 질의에 빈 값으로 들어갑니다. 그래서 `cluster="$cluster"`는 `cluster` 라벨이 없는 시계열과 맞습니다. 시계열에 이 라벨을 붙이는 지표 저장소는 URL로 등록하고 Cluster label value를 적어야 합니다(Admin → Clusters → Edit). 그러면 그 값이 이 조건을 대신합니다. 이런 저장소를 Service로 읽으면 패널이 비어 보입니다.
- **다르게 읽는 것**: 정규식 매처(`=~"$search"`, `!~`, LogQL의 `|~`와 `regexp`) 안에 쓴 textbox 변수는 그 값을 글자 그대로 맞춥니다. Grafana는 패턴으로 읽습니다. 보고는 그렇게 쓴 곳마다 `adjusted`에 적습니다. 질의의 따옴표 문자열 밖에 놓인 textbox 값은 숫자(`0x1f`도), PromQL과 LogQL이 쓰는 기간(숫자와 단위 `ms`, `s`, `m`, `h`, `d`, `w`, `y`를 하나 이상 이은 것. `rate(x[$window])`의 `5m`, `1h30m`), 글자나 `_`로 시작하는 이름(`[a-zA-Z_][a-zA-Z0-9_:]*`. 기록 규칙의 `job:rate5m`도. `:5m`처럼 콜론으로 시작하는 값은 `[1h$step]`을 부분 질의로 만들므로 받지 않습니다)일 때만 받습니다. 다른 값이면 질의를 보내지 않고, 패널이 까닭을 알립니다. query 변수의 질의도 같은 규칙을 따릅니다.
- **버전 번호**: 이력은 대시보드가 읽을 수 없는 클러스터의 것이었을 때 저장한 버전을 빼므로, 번호에 틈이 보일 수 있습니다. 그 버전의 다른 내용은 보이지 않습니다.
- **이름**: 가져오기는 늘 새 대시보드를 만듭니다. 제목으로 만든 이름을 내 대시보드 중 같은 폴더의 것이 이미 쓰고 있으면 `-2`부터 `-10`까지 붙입니다(답의 `renamed_from`). 보낸 이름이 이미 쓰이고 있으면 409입니다. ASCII 글자나 숫자가 없는 제목은 `imported-`와 대시보드 id의 마지막 16진 8자리가 이름이 됩니다.
- **미리 보기**: `POST /api/v1/dashboards/import/preview`는 같은 본문을 가져오면 저장될 것과 그 보고를, 또는 거절할 문제를 답하며, 아무것도 저장하지 않습니다. 가져오기 화면의 Check가 이것을 씁니다.
- **모르는 필드**: `grafana` 객체는 사용자가 보낸 JSON 그대로 보관하며 모르는 필드를 검사하지 않습니다(키는 Grafana의 것이고 Kept에서처럼 그대로 실립니다). 위 표에 없는 가져오기 본문 필드는 거절합니다(400). `inputs`(다음 항목)와, grafana.com 가져오기를 켠 경우의 `gnet_id`는 받습니다.

- **공유 파일이 묻는 상수**: 다른 Grafana용으로 classic 꼴로 공유한 파일(`classic-shared`)은 상수를 `${VAR_…}` 입력(`__inputs`의 constant 종류)으로 적어 둡니다. 본문의 `inputs`(`{"NAME": "값"}`)가 `${NAME}` 자리에 값을 넣으며, 문자열 안에서만 바꿉니다. 안 보낸 값은 파일의 기본값을 쓰고, 파일에도 없으면 이름이 문서에 남고 보고서가 `empty`로 표시합니다. 파일이 묻지 않은 이름은 400(문제 경로 `inputs.NAME`), 값은 1,000자까지, 한 파일에서 읽는 입력은 50개까지입니다. 보고서의 `inputs`는 입력마다 쓴 값, `empty`, `used`를 적습니다. 가져오기 화면은 입력마다 칸을 하나 두고 파일의 기본값을 채우며, 칸을 바꾸면 아래의 확인이 앞의 값으로 한 것이라고 표시합니다.
- **Grafana와 다른 점**: 가져올 때 상수를 채워 `${VAR_…}`를 대시보드에 남기지 않고, 채운 입력은 `__inputs`에서 뺍니다. Kubeast에서 다시 공유용으로 내보내면 상수를 다시 묻고, 채운 값이 기본값이 됩니다. 처음 파일이 가졌던 기본값은 남지 않습니다.
- **잠긴 파일**: `editable`이 `false`인 파일(Grafana의 잠금)은 잠긴 채 들어오고, 보고서의 `locked`가 true입니다. [문서](#문서)를 보세요.

#### grafana.com 번호로

`modules.dashboards.grafanaCom.enabled`를 켜면(기본 꺼짐) 가져오기 화면이 grafana.com 대시보드 번호도 받고, 서비스가 그 대시보드를 직접 읽어 옵니다. 끄면 화면에 입력 칸이 없고, 라우트도 없고(404), `gnet_id` 필드도 없고(다른 모르는 필드처럼 400), AI 도구 `dashboards_import_grafana`에도 `gnet_id` 인자가 없으며, 서비스는 클러스터 밖을 읽지 않습니다.

`POST /api/v1/dashboards/import/grafana-com`은 가져오기 본문에서 `grafana` 대신 `gnet_id`(1~99999999 정수)를 받습니다. `POST /api/v1/dashboards/import`도 같은 필드를 받으며 AI 도구가 이 길로 보냅니다. `GET /api/v1/dashboards/import/grafana-com`은 읽는 호스트(`{host, max_bytes}`)를 답하고, 화면은 이것으로 스위치가 켜진 것을 압니다.

- **사람이 버튼을 누를 때 한 번 읽습니다**: 서비스가 `https://grafana.com/api/dashboards/<번호>/revisions/latest/download`를 가져오기 자체로서 한 번 읽고, 가져온 파일과 같게 보고서와 함께 저장합니다. 번호를 치는 동안은 읽지 않습니다. 확인 버튼은 번호에 쓰지 않습니다. 미리보기 라우트는 클러스터 밖을 읽지 않으므로 번호에는 405를 답합니다. AI 도구의 카드에는 번호가 보이고, 사용자가 승인할 때 읽습니다.
- **호스트는 하나로 고정**: 호스트 `grafana.com`은 코드에 있고 어떤 필드·값·답도 바꾸지 못합니다. 리다이렉트는 따라가지 않고(가져오기 실패), 프록시를 거치지 않으며, 루프백·사설·링크로컬·공유·멀티캐스트·예약 주소로는 연결하지 않습니다. 연결하는 주소를 확인하므로 그런 주소로 풀리는 이름도 거절됩니다. 답은 1 MiB, 읽기는 10초까지입니다.
- **읽기 전에 확인**: 가져오는 클러스터의 쓰기 권한을 먼저 보므로, 가져올 수 없는 사람은 읽기를 일으키지 못합니다.
- **감사**: `dashboard.dashboard.import` 행에 `after.gnet_id`가 남고, 읽기가 실패하면 번호와 사유(`not_found`, `redirect`, `blocked_address`, `too_large`, `failed`)가 있는 실패 행이 남습니다.
- **네트워크 정책**: `networkPolicy.enabled`이면 dashboards-service는 `modules.dashboards.grafanaCom.egressCIDRs`로만 443에 연결합니다(모델 공급자용 `networkPolicy.allowExternalEgressCIDRs`와는 별개). 정책이 호스트 이름을 쓸 수 없으므로, 주소 없이 스위치를 켜면 차트가 렌더를 거부합니다. grafana.com의 주소를 넣으세요.

### 내보내기

`GET /api/v1/dashboards/{id}/export?format=…`은 `{format, grafana, report}`를 답하며, `grafana`가 Grafana에 줄 JSON입니다.

| 꼴 | 쓰는 것 |
| --- | --- |
| `classic`(기본) | Grafana의 classic 대시보드 JSON. 모든 Grafana와 그 커뮤니티 카탈로그가 가져옵니다. 가져온 대시보드는 가져올 때 보관한 값을 모두 돌려받습니다 |
| `classic-shared` | Grafana의 "Export for sharing externally"처럼: 데이터 소스마다 가져오는 Grafana가 물어보는 `${DS_…}` 입력이 되고, query 변수는 선택지와 현재 값을 잃으며, datasource 변수에서 고른 데이터 소스는 빠지고, constant는 값을 기본값으로 가진 `${VAR_…}` 입력이 됩니다 |
| `v2` | schema v2 리소스(`dashboard.grafana.app/v2`, 또는 원본이 `v2beta1`이면 그 판) |
| `v2-shared` | Grafana의 다른 인스턴스 공유용 v2 내보내기 꼴의 v2 리소스. query 변수는 선택지와 현재 값을 잃고, datasource 변수에서 고른 데이터 소스는 빠지며, constant는 값이 남습니다(v2에는 입력 칸이 없습니다) |

- 두 공유 꼴 모두 textbox·custom 변수의 현재 값과 ad hoc 변수의 필터, 그 밖에 대시보드가 적은 것(제목, 질의, 링크)은 남습니다. Grafana에서 가져온 대시보드는 Grafana의 공유 내보내기처럼 데이터 소스 이름도 남고, `classic-shared`는 입력 설명에 데이터 소스의 uid를 적습니다. Kubeast에서 만든 대시보드에서 고른 클러스터는 파일에 들어가지 않습니다.
- Kubeast에서 만든 대시보드는 저장소마다 `${DS_…}` 입력 하나로 쓰며, 가져오는 Grafana가 그것을 물어봅니다. 보고의 `inputs`가 그 목록입니다.
- Kubeast에서 바꾼 것은 가져올 때 보관한 값 위에 씁니다. 편집한 색, 문턱, 변수 선택지는 편집한 대로, 손대지 않은 패널은 가져온 그대로 내보냅니다.
- 그 꼴로 쓸 수 없는 대시보드는 까닭과 함께 409입니다. classic 대시보드를 v2로 바꾸는 것은 schemaVersion 36부터 42까지만 됩니다.
- 잠긴 대시보드는 `editable: false`로 쓰여 Grafana에서도 잠깁니다. 잠금은 양쪽에서 한 키입니다(여기서는 `spec.ext.editable`).

### 그리지 않는 것

화면은 [패널](#패널)에 적은 종류를 그립니다. 그리지 않는 것도 대시보드와 모든 내보내기에 남으며, 패널이 그렇다고 알립니다.

- Grafana의 다른 패널 종류([패널](#패널)에 없는 것, 예를 들어 news): "panels are not drawn yet". 가져오기 보고는 이것을 `unsupported`에 셉니다.
- Grafana 플러그인 패널, 펼치지 못한 라이브러리 패널: 가져온 그대로 보관.
- 콘솔이 돌리지 않는 변환([데이터 처리](#데이터-처리))은 보관하고 패널에 개수를 알리며, 반복 패널은 한 번만 그립니다. 시계열은 쌓기를 그립니다.
- Alertmanager 저장소의 질의, 그 질의를 그리지 않는 패널 종류의 질의([패널 종류별 질의](#패널-종류별-질의)).
- 로그 저장소·트레이스 저장소의 변수. switch와 ad hoc 변수는 저장된 값을 씁니다.

## 패널

| 종류 | 그리는 것 |
| --- | --- |
| timeseries | 선, 막대, 점, 계단, 채움(uPlot), y 단위, 최소·최대, 범례, 패널끼리 같이 움직이는 커서, 대시보드 시간대 |
| stat | 범위 질의의 마지막 값을 칸 가운데에 패널 높이의 40 % 이상으로(너비가 모자랄 때만 더 작게) 크게, 단위는 작게 그리고 숫자를 임계값 색(임계값이 없으면 기본 임계값의 기준색인 초록)으로 칠하고(색 모드 Background는 칸 전체를 평평한 색으로 채우고 None은 칠하지 않습니다) 그 뒤에 칸 너비 픽셀당 최대 한 점의 흐린 면적 그래프를 놓습니다 |
| gauge | 호 위의 값과 최소·최대·문턱 |
| bargauge | 시리즈마다 막대 하나 |
| table | 시리즈마다 한 행, 라벨 열과 값 열, 정렬. TraceQL 검색이면 트레이스마다 한 행 |
| logs | LogQL 질의의 로그 줄, 최근 1,000줄 |
| text | raw HTML 없는 Markdown. 링크는 새 탭에서 열리고 호스트를 보이며, 그림은 링크로, `javascript:` 주소는 버립니다. HTML 모드는 글로 보입니다. 코드 모드는 패널의 `code.showLineNumbers`가 켜져 있으면 줄 번호를 보입니다(언어 색칠은 없음) |
| traces | 트레이스 하나를 스팬 폭포로([트레이스](#트레이스)) |
| heatmap | 시간에 따른 버킷([분포 패널](#분포-패널)) |
| histogram | 시리즈마다 값을 구간으로 센 것([분포 패널](#분포-패널)) |
| barchart | 시리즈마다 막대 하나, 세우거나 눕혀서([분포 패널](#분포-패널)) |
| piechart | 값이 양수인 시리즈마다 조각 하나, 파이나 도넛으로([분포 패널](#분포-패널)) |
| state-timeline | 시리즈마다 한 줄, 한 상태가 이어진 구간마다 그만큼 긴 덩어리([상태·추세·캔들](#상태추세캔들)) |
| status-history | 시리즈마다 한 줄을 범위의 같은 칸으로 나눠, 칸마다 그 안에서 마지막으로 읽은 상태 |
| trend | 시간 대신 다른 시리즈의 값(Grafana의 `xField`)을 따라 그린 선 |
| xychart | 시리즈마다, 다른 시리즈의 값에 맞댄 점 |
| candlestick | 구간마다 캔들 하나: 시작, 끝, 최대, 최소 |
| datagrid | 패널의 시리즈를 읽기 전용 격자로([목록, 서비스 맵, 그리드](#목록-서비스-맵-그리드)) |
| alertlist | 콘솔의 알림 인박스를 목록으로 |
| dashlist | 볼 수 있는 대시보드를 목록으로 |
| annolist | 클러스터의 이벤트와 롤아웃을 목록으로 |
| nodeGraph | 한 네임스페이스에서 누가 누구를 부르는지를 그래프로. 박스나 선을 누르면(또는 Enter) 메뉴가 열립니다: 그 이름이 가리키는 콘솔 리소스(네임스페이스, 서비스, 파드, 노드)와 나머지를 흐리게 그리는 "이 호출만 강조", 그리고 그 네임스페이스를 열 수 있는 사람에게는 진짜 링크(`/service-map?namespace=&cluster=`, 패널의 클러스터)인 "서비스 맵 열기"(가운데 클릭이나 Ctrl+클릭은 다른 탭에서 엽니다). 박스나 선 위에 포인터나 포커스를 두고 있는 동안에도 그것과 이웃을 같은 방식으로 밝히고, 포인터를 따라다니는 풍선이 박스는 이름 · 종류 · 네임스페이스 · 상태와 그 신호 · 호출, 선은 양 끝 · 요청 수 · 실패 비율 · p90을 보여 줍니다. Ctrl(Cmd)+휠은 확대·축소, 빈 곳을 끌면 그림이 움직이고, 격자 배치 단추는 박스를 가장 바쁜 것부터 격자에 놓습니다. 자기 자신만 부르는 박스는 다른 박스 아래에 따로 그립니다. 박스 한도를 넘은 박스는 세어서 알리고, "숨긴 박스 보기"가 되살립니다(저장되지 않음) |
| issues | 클러스터에 대한 콘솔의 점검 결과를 목록으로: 문제인 것부터 |
| boxplot | 패널의 질의로 읽은 시리즈마다 분포(사분위, 수염, 이상값)를 한 눈금에 |
| hostmap | 시리즈(노드, 파드)마다 색 칸 하나, 콘솔 노드 지도와 같은 배치로 패널의 질의에서 |
| slo | 범위에서 호출의 몇 %가 목표 대비 성공했고 오류 예산이 얼마 남았는지, 패널의 범위 질의 두 개(A 호출, B 실패)로 |
| nativehistogram | 패널의 PromQL 질의 응답에 든 Prometheus 네이티브 히스토그램(질의 추가 없음). 샘플 하나(즉시 읽기)는 버킷 폭만큼 넓고 값 단위당 개수만큼 높은 막대로 그려서, 선형 축에서 막대 면적이 개수입니다. 샘플 여럿(범위 읽기)은 시간 × 버킷 격자이고 칸은 개수만큼 진합니다(시간 폭이 같은 열 100개, 버킷 60개까지, 관측이 많은 버킷을 남김. 샘플이 없는 시각은 빈 열이고, 간격이 100개를 넘으면 한 열은 여러 샘플의 평균입니다). 열린 끝이 있는 버킷은 막대로 그리지 않고, 표 보기는 마지막 샘플의 버킷을 나열합니다 |
| flamegraph | 패널의 시리즈가 가진 스택의 플레임 그래프: `stack` 라벨(`a;b;c`) 또는 그렇게 쓴 시리즈 이름이며, 가중치는 시리즈를 줄인 값입니다. 사각형 하나가 프레임 하나이고 걸린 시간만큼 넓습니다. 누르면(또는 Enter) 그 프레임의 메뉴가 열리고, Shift+클릭은 그 프레임만 보여 주며, 위의 버튼으로 돌아가고, 검색은 이름으로 프레임을 표시합니다. 프레임을 보는 동안 전체 그래프의 작은 지도가 그 프레임의 자리를 표시하고, 지도를 누르면 누른 자리의 프레임을 봅니다. 메뉴에는 그 프레임만 보기, 이름 복사, 스택(`a;b;c`) 복사, 샌드위치(그 프레임을 부른 쪽은 위, 부른 쪽은 아래에, 그 프레임이 서 있는 모든 자리를 합쳐 그래프 아래에 그림), 그 프레임 패키지 접기·펼치기가 있습니다. 단추 한 줄이 같은 트리를 Flame graph, Top table(함수별 자체·전체 시간, 누른 머리글 기준으로 정렬, 이름을 누르면 샌드위치), Call tree(한 번에 한 단계씩 열림), 또는 플레임 그래프 아래에 표를 붙인 모습으로 바꿉니다. 한 단추는 패키지별로 색을 칠하고(자체 시간이 많은 패키지 열두 개의 범례가 따라오며, 하나를 누르면 그 패키지의 프레임만 색으로 남고 옆 단추는 그 프레임을 흐리게 둡니다. 나머지는 흐리게 그릴 뿐 지우지 않습니다), 한 단추는 모든 패키지를 프레임 하나씩으로 접습니다(패키지는 Profiles 화면이 프레임 이름에 쓰는 규칙입니다). 너무 좁아 하나씩 그리지 않은 프레임은 부모 아래 회색 블록 하나로 그립니다. 툴바 아래의 알약이 그래프가 지금 보여 주는 것(프레임, 샌드위치, 접은 패키지, 검색)을 알리고, 알약마다 해제 단추가 있습니다. 프레임을 보는 동안 단추 하나로 비율 기준을 전체 그래프와 보는 프레임 사이에서 바꿉니다. 패널 · 트레이스 · Profiles 세 플레임 그래프 모두 프레임에 같은 손짓을 받으며(누르기나 Enter = 그 프레임의 메뉴, Shift+클릭이나 Shift+Enter = 그 프레임만 보기) 화면에 이미 있는 데이터만 씁니다. 보기 전환 · 접기 · 범례 · 알약은 패널에만 있습니다. 스택을 가진 시리즈가 없으면 조용한 한 줄 |
| canvas | Grafana 캔버스의 요소를 옵션이 쓴 그대로(`options.root.elements`) 그립니다: rectangle, ellipse, text, metric-value(요소의 글 필드에 적은 시리즈의 값). `placement`대로 패널 자신의 SVG에 놓습니다. 다른 종류의 요소는 세어서 빼고, 그림이나 바깥 주소는 읽지 않습니다. 시리즈를 읽는 요소 위에 포인터를 두면 이름, 값, 데이터 링크가 가는 곳(바깥 링크는 호스트, 콘솔 링크는 경로)을 툴팁으로 보여 줍니다 |
| geomap | 라벨이 자기 장소를 알리는 시리즈(`lat`와 `lon`, 또는 `layers[0].location`의 이름)마다 표시 하나를 그립니다. 크기는 값, 색은 임계값을 따르고, 바탕은 콘솔 안에 든 땅 윤곽(Natural Earth, 퍼블릭 도메인)입니다. `options.view`(coords, lat, lon, zoom)를 읽습니다. 패널의 변환이 장소가 있는 행(장소 열, 또는 `layers[0].location`이 필요로 하는 필드)을 내면 시리즈 대신 행마다 표시를 그리고, 선 열은 날짜 변경선에서 끊은 선으로 그립니다. 같은 장소의 같은 라벨 행은 시각이 가장 늦은 행(여럿이면 마지막) 하나로 그리며, 다른 표시 아래에 가려진 행 수를 패널에 알립니다(한 행의 이전 시각들은 세지 않습니다). 레이어의 size·color 필드가 직접 가리키지 않는 한 위도·경도는 표시의 값이 되지 않습니다(단계나 레이어가 장소를 읽은 열, fieldLookup이 더한 좌표 열, 위도·경도 이름의 열). `location.mode`의 geohash와 lookup은 spatial 변환과 똑같이 읽습니다. 지도 타일은 바깥에서 받지 않으며, 윤곽은 첫 지오맵을 그릴 때 따로 읽는 파일입니다. 지도는 + · - 단추나 Ctrl(Cmd)+휠로 확대·축소하고, 빈 곳을 끌면 움직이며, "보기 되돌리기"로 패널 자체의 보기로 돌아가고, 축척 막대를 그리며, 아래 범례가 표식 색마다 표식 수와 시작 임계값을 보여 줍니다. 어느 것도 저장되지 않습니다 |

- **종류별 옵션**: 패널 편집기에는 이 종류들이 그리는 옵션마다 조작부가 있고, 제목별로(범례, 툴팁, 그리기 모양, 축, 그래프 위 임계값, 값 계산, 표시, 열과 행, 로그 줄) 모여 있으며 다른 옵션처럼 검색됩니다. 여기 있는 어떤 옵션도 저장소에서 더 읽지 않고, 패널이 이미 가진 값으로만 일합니다.
  - timeseries 그리기 설정 추가: "이 시리즈까지 채우기"(`custom.fillBelowTo`)는 모든 시리즈의 영역을 채울 대상 시리즈를 정합니다(재정의가 우선). 막대는 정렬(앞·가운데·뒤, `barAlignment`)을 고르고, `showValues`를 켜면 막대 위에 값을 적습니다(기본 꺼짐, 쌓은 막대는 안 적음, 막대 폭 28px 이상일 때만). "0을 축 가운데에"(`axisCenteredZero`)는 값 축을 0 위아래로 같은 길이로 그립니다.
  - table 배치 추가: 보일 열과 순서(`options.columns`, 이름으로, 비우면 모두), 칸 정렬(`custom.align`), 줄바꿈(`custom.cellOptions.wrapText`: 끄면 한 줄, 켜거나 안 쓰면 공백에서 줄바꿈), 높이(`options.cellHeight`), 열 최소 폭(`custom.minWidth`)과 고정 폭(`custom.width`, 표 배치도 고정), 행 번호(`options.showRowNumbers`), 줄무늬 행(`options.zebra`), 열 유형 아이콘(`options.showTypeIcons`), 긴 칸을 한 줄로 자르고 올리면 전체 글을 보이기(`custom.hoverOverflow`, 고정 폭이 있으면 표 폭이 열 폭의 합이 되고 넘치면 스크롤). `options.zebra`와 `custom.hoverOverflow`는 Grafana 것이 아닌 Kubeast 고유 옵션입니다. 비운 단위는 지표가 가리키는 단위를 따르고, 질의가 여러 개인 표는 값 열마다 따릅니다(편집기가 그 질의의 재정의로 쓰며, 질의를 바꿔도 거기 쓴 단위는 남습니다).
  - table 열별 설정: 열에 맞는 오버라이드(이름, 정규식, 이름 목록, 값)가 칸 종류(`custom.cellOptions`: auto, 글자색, 배경색과 `applyToRow`, 기본·그라데이션·LCD 게이지, pill, JSON), `wrapText`, `custom.width`, `custom.minWidth`, `custom.align`, `custom.hidden`, `displayName`, `links`(칸에서 첫 링크로 이동), `mappings`를 정한다. 값 매핑 색이 있는 글자 열은 칸 종류대로 칠한다. 숫자 열도 오버라이드 `mappings`의 글과 색을 따르고, 그 매핑은 그 열에 한해 패널의 매핑 목록 전체를 대신한다. 변환 없는 시리즈 표에서는 값 열 이름(`Value #A`, 질의가 하나면 `Value`)을 가리키는 오버라이드가 그 열의 단위·소수 자릿수·임계값을 정한다. 머리글 정렬은 세 단계(처음, 뒤집기, 원래 순서)이고 Ctrl·Shift·Meta를 누르면 열을 더한다. 중첩 표도 머리글로 정렬한다. 열 거르기는 `=x`, `!=x`, `>n`, `>=n`, `<n`, `<=n`, `/식/`, 글자를 받고 열 값 목록에서 고를 수 있다. 열 오른쪽 끝을 끌어 너비를 바꾸고(두 번 누르면 되돌리고 화살표 키로도 움직인다) 너비는 패널 제목과 열 기준으로 브라우저에 남는다. `options.footer.reducer`에 계산을 여럿 쓰면 한 줄씩, `footer.fields`는 열을 좁히고 `footer.countRows`는 행 수를 센다. `custom.wrapHeaderText`는 머리글을, `options.maxRowHeight`는 칸 높이를 제한한다. 칸 종류에 `sparkline`(패널이 이미 읽은 점으로 그린 선, `hideValue`는 숫자를 뺀다, 새 질의 없음)과 `markdown`(텍스트 패널의 안전한 마크다운: 원시 HTML·스크립트·`javascript:` 주소 막음)이 더해진다. `custom.cellOptions.tooltip.field`는 다른 열 값을 칸 툴팁으로 보이고, `custom.inspect`는 값 전체를 보는 버튼을 달고, `options.frozenColumns.left`는 옆으로 밀 때 앞 열을 붙들어 두고, `pageSize` 없이 쪽 나누기를 켜면 높이에 들어가는 만큼 한 쪽에 담는다. `wrapHeaderText`·`maxRowHeight`·`frozenColumns`·`tooltip.field` 이름은 Grafana 공개 table 문서에 없고(옵션을 이름표로만 부른다) Kubeast가 그렇게 읽는 것이라 Grafana 파일과는 확인하지 못했다. Grafana 표와 일부러 다른 점이 셋 있다: 글자 열의 첫 클릭은 오름차순(Grafana는 내림차순부터), 열 거르기는 글자·`=x`·`!=x`·`>n`·`>=n`·`<n`·`<=n`·`/식/`만 받고 Grafana의 범위 식(`$ >= 10 && $ <= 12`)은 없고, Markdown 칸은 HTML을 Grafana처럼 정리해 그리지 않고 글자로 보인다.
  - timeseries: 범례를 목록 또는 시리즈마다 계산값(마지막·최소·최대·평균·합계)을 붙인 표로, 아래나 오른쪽에 둡니다(커서가 그래프 위에 있는 동안 표의 마지막* 열(없으면 첫 열)은 커서 위치의 값을 보이고 머리글이 Cursor가 됩니다). 툴팁은 모든 시리즈, 하나(포인터에 가장 가까운 것), 없음 중에서 고르고 값 순서와 0 숨김을 정합니다. 선·막대·점으로 그리고, 직선·부드러운 선·계단 선, 채움, 점, 선 굵기(디자인 규칙대로 1.5~2px)를 고릅니다. 시리즈는 일반 쌓기 또는 100 % 비율 쌓기를 하며, Grafana에서 가져온 쌓은 패널은 쌓아서 그립니다. 빈 값은 안 잇기, 항상 잇기, 정한 간격(ms)보다 짧은 빈칸만 잇기 중에서 고르고(더 긴 빈칸은 끊긴 채로 두며, 범례와 툴팁은 읽은 값 그대로 말합니다), 임계값은 선·영역·둘 다로 그래프 위에 그립니다. 값 축은 선형 또는 로그이고 소프트 최솟값·최댓값(범위를 넓히기만 하고 좁히지 않습니다)이 있으며 왼쪽·오른쪽·숨김으로 둡니다. 로그 눈금은 0 이하 값을 그리지 않습니다. 그 밖에 점 크기, 실선·파선·점선, 축 이름, 시리즈 이름으로 정하는 색(같은 이름은 어느 패널에서나 같은 색이며, 두 이름이 열 가지 색 중 하나에서 만날 수 있습니다), 가장 최근의 아직 채워지는 간격 음영(`showPartialData`가 false가 아니면 켜짐)이 있습니다. 재정의의 `custom.fillBelowTo`는 그 표시 이름의 시리즈까지 영역을 채웁니다.
  - 재정의: 편집기에서 이름, 이름 여럿(넣기 또는 빼기), 정규식, 질의 문자, 값(계산한 값을 수와 견줌)으로 고른 시리즈에 단위, 소수 자리, 표시 이름, 최솟값, 최댓값, 고정 색, 영역을 채워 내릴 시리즈(`custom.fillBelowTo`), 숨길 곳(`custom.hideFrom`: time series, trend, candlestick, XY chart는 그래프·툴팁·범례, bar chart, histogram, pie chart는 그래프·범례), 값 변환(`custom.transform`. time series와 trend), 링크(`links`. time series와 표), 표의 값 매핑(`mappings`), 열 숨기기(`custom.hidden`), 값 전체를 보는 버튼(`custom.inspect`)을 따로 줍니다. 재정의의 다른 키와 행으로 말할 수 없는 고르기 방식은 가져온 그대로 둡니다.
  - 종류별로 편집기에 있는 이 옵션들의 칸(각 칸은 그리기 코드가 읽는 키입니다. 비운 칸은 그 키가 없을 때 그리기가 하는 일을 말하고, 기본값으로 되돌리면 패널에서 키가 빠집니다): 공용 범례를 그리는 모든 종류(time series, bar chart, histogram, trend, XY chart, candlestick, 그리고 값 열과 정렬이 없는 pie chart)의 범례 값, 정렬, 폭, 개수 한도, 긴 이름 처리와 막대 게이지의 범례. time series와 trend의 선 모양, 굵기, 채움, 점, 선 종류, 빈 값 잇기, 쌓기와 쌓기 묶음, 축 눈금(로그 밑 2 또는 10, 대칭 로그와 선형 구간 한계), 폭, 격자선, 테두리, 글자 색. XY chart의 점 모양과 크기, 테두리, 선 굵기, 채움. state timeline과 status history의 채움, 선 굵기, 빈 값 잇기, 한 쪽 줄 수. bar chart의 테두리, 채움, 값 변환, 소프트 끝, 0 가운데, 눈금 글자 길이와 간격, 전체 강조. histogram의 쌓기와 채움. heatmap의 Y 범위, 눈금(센 구간 포함), 숨길 칸, 범례, 툴팁. pie chart의 개수 한도와 도넛 합계. 모든 툴팁의 모드, time series 툴팁의 크기 한도, 합계, 공유 모드. stat의 값 옵션, 방향, 글자 정렬, 넓은 배치, 변화율, gauge의 막대 모양, 구간, 기준 값, 임계값 글자, 스파크라인, 크기, bar gauge의 이름 위치, 빈 부분, 값 보이기, 크기. logs의 시각 정밀도, 수준, 글자 크기, 레이블 열 규칙, 열로 보일 필드, 문법 강조, 상세. table의 바닥 줄 계산(여럿), 바닥 줄 열, 행 수, 쪽 나누기, 칸 종류와 그 모드, 값 보이기, 행 전체 색. text 패널의 코드 언어. 값을 따라 가는 색 방식(읽는 종류에만, time series는 `seriesBy` 포함). time series가 그리는 주석 표시(`kubeast.annotations`: 안 그리기, 일부 층만, 일부 층만 빼기). 대시보드 설정의 꺼진 채 시작하는 층(`hidden`). 대시보드 목록의 "지금 시간 범위"와 "지금 변수 값" 함께 열기, 주석 목록의 앞뒤 시간. 설명을 패널 부제로 보이기. candlestick은 모드가 그리는 칸만 보입니다. Volume 모드에는 High, Low, 캔들 모양이 없고 Candles 모드에는 Volume 칸이 없습니다.
  - timeseries, 가져온 대시보드의 시리즈별 재정의(그려집니다. 편집기에는 `custom.transform`, `custom.hideFrom`, `links` 행만 있습니다): `custom.stacking`(시리즈마다 모드와 묶음. 용량 선은 쌓기에서 빠지고 묶음은 따로 합쳐집니다), `custom.lineWidth`, `custom.lineStyle`, `custom.fillOpacity`, `custom.showPoints`, `custom.pointSize`, `custom.drawStyle`, `custom.lineInterpolation`, `custom.spanNulls`, `custom.transform`(negative-Y는 값을 0 아래로 그리고, constant는 첫 값을 선으로 그리고, negative-Y 시리즈는 위쪽 시리즈와 따로 0 아래로 쌓입니다(negative-Y가 아닌 시리즈의 음수 값은 다른 시리즈와 같이 쌓입니다). 범례·툴팁·표는 읽은 값 그대로입니다), `custom.hideFrom`(`viz`는 그림과 y 범위에서, `tooltip`은 툴팁 행에서, `legend`는 범례(행, 검색 칸, "N / M" 개수)에서 빼고 시리즈는 그대로 그립니다. 그림에서 뺀 시리즈는 범례 클릭으로 숨긴 것처럼 흐린 행으로 남고 그 행을 눌러도 아무 일이 없습니다. 이름을 눌러 한 시리즈만 남길 때는 범례에서 뺀 시리즈도 숨기고, 범례의 마지막 행을 어떤 클릭으로든 다시 켜면 그 시리즈도 다시 그립니다). 매처는 이름, 정규식, 질의 문자, `byNames`(이름 목록 포함·제외, Grafana가 범례 클릭 고립을 저장할 때 씁니다), `byValue`(줄인 값을 숫자와 비교)입니다. 재정의의 `links`는 그 시리즈에 데이터 링크를 줍니다. 선 굵기는 1.5~2px 안에 둡니다.
  - 값을 따라 가는 색 체계(`continuous-GrYlRd`, `continuous-RdYlGr`, `continuous-BlYlRd`, `continuous-YlRd`, `continuous-YlBl`, `continuous-BlPu`는 값이 min~max 어디에 있는지에 따라 테마의 색, `continuous-blues`·`-greens`·`-reds`·`-purples`는 한 색, `shades`는 시리즈 색)이 stat, gauge, bar gauge, bar chart의 값 색을 정하고, time series는 시리즈마다 마지막 값(`seriesBy`가 min·max면 그 값)을 모든 시리즈의 min~max 사이에 놓아 정합니다(재정의가 고정한 색은 그대로 둡니다). time series는 한 픽셀에 샘플이 둘을 넘으면 픽셀 칸마다 최솟값과 최댓값으로 그려 봉우리가 남고(점으로 그리는 시리즈는 줄이지 않습니다), 범례와 툴팁은 원본 샘플을 읽으며 툴팁은 그 점이 보여 주는 바로 그 샘플의 값을 말합니다.
  - stat, gauge, bargauge: 시리즈의 계산, 그리고 stat은 색(값·배경·없음), 값 뒤 그래프, 보이는 글자를, gauge는 임계값 띠 표시, 스타일(240° 호(Arc) 또는 12시부터 시계 방향으로 채우는 원(Circle)), 막대 두께를, 모든 패널의 색 모드는 Classic palette (by series name)로 정해 시리즈가 자리와 상관없이 이름의 색을 갖게 하고, bargauge는 기본 막대 또는 칸으로 자른 막대를 고릅니다(Grafana의 그라디언트는 기본 단색 막대로 그립니다).
  - stat, gauge, bargauge 옵션 중 대시보드 문서나 가져오기에 들어 있는 것은 Grafana처럼 그립니다: Value options(`reduceOptions.values`는 점마다 타일을 하나씩 그리고 `limit`까지(숫자를 안 주면 25), 패널당 200개를 넘지 않음, 다 못 보이면 패널 아래 줄에 몇 개 중 몇 개인지 적음. `reduceOptions.fields`는 이름이나 `/식/`이 맞는 시리즈만 남김), `orientation`(stat은 Horizontal이 한 줄, Vertical이 한 열. gauge는 gauge 문서대로 Horizontal이 위에서 아래로 쌓고 Vertical이 왼쪽에서 오른쪽으로 놓음. auto는 들어가는 만큼), stat의 `justifyMode`(center는 값을 가운데에, auto는 타일이 여럿이면 왼쪽에), `wideLayout`(글자 모드가 value_and_name일 때 넓고 낮은 타일은 이름을 값 옆에 놓음), `showPercentChange`와 `percentChangeColorMode`(범위 첫 값에서 마지막 값까지의 변화를 첫 값의 크기(절댓값)로 나눔, 첫 값이 0이면 +100 %나 -100 %, 마지막도 0이면 0, 색은 화살표에만 쓰고 숫자는 글자색 그대로), gauge의 `textMode`, `segmentCount`·`segmentSpacing`(값이 닿은 칸은 통째로 채움), `barShape` flat·rounded, `endpointMarker` point(둥근 호에서만, glow는 그리지 않음), `neutral`(호가 그 값에서 채워짐), `showThresholdLabels`(neutral 값에도 라벨), `sparkline`(false가 아니면 켬), `sizing` manual의 `minVizWidth`(Vertical)·`minVizHeight`(Horizontal), bargauge의 `orientation` vertical, `textMode`, `valueMode` hidden, `namePlacement` top·hidden, `showUnfilled`, `sizing` manual의 `minVizHeight`·`maxVizHeight`(줄의 높이, 막대가 세로가 아닐 때 읽음)와 `minVizWidth`(세로일 때 읽음), `legend.showLegend`와 위치(아래·오른쪽). 글자 모드·숨긴 값·숨긴 이름이 가린 내용은 마우스를 올리면 보입니다. bargauge의 값 색은 글자색 그대로이고 그라디언트·glow·글자 크기 옵션은 그리지 않습니다. field에 `min`·`max`가 없는 stat · gauge · bargauge는 표준 옵션 문서대로 모든 시리즈의 최솟값부터 최댓값까지를 범위로 씁니다(눈금을 그리고 비율 임계값을 읽는 기준, percent 필드는 0~100, percentunit 필드는 0~1, 값이 하나면 눈금이 한 점이 되지 않게 0에서 그 값까지(음수면 그 값에서 0까지)로 잡습니다. 이 둘은 Grafana 문서에 없는 우리 규칙입니다. field가 정한 `min`·`max`가 먼저). 이전에 gauge는 시리즈마다 0부터 따로 쟀습니다. 눈금이 0 이하에서 끝나면(값이 전부 0 이하) 0 쪽 끝에서 값 쪽으로 채웁니다. 그래서 -5 하나는 5 하나처럼 꽉 찬 막대가 되고, 화면에 안 보이는 요약 문구도 같은 채움으로 말합니다. 0을 가로지르는 눈금과 양수 눈금은 전처럼 시작 쪽에서 채웁니다.
  - table: 머리글 표시, 값 열마다 한 계산으로 낸 바닥 줄(필터가 남긴 행만 계산), 값 칸을 글자·색 배경·임계값 막대로, 열마다 거르기 칸, 한 페이지 행 수. `code`·`status_code`·`status`·`http_code`·`response_code` 라벨 열의 HTTP 상태 값은 등급(2xx~5xx)을 글자와 색으로 함께 그립니다.
  - logs: 시간, 라벨(`namespace/pod/container`), 줄 바꿈, JSON 줄 들여쓰기 정리, 같은 줄 접기(완전히 같은 줄·숫자 무시·글자 모양)와 횟수, 최신 먼저 또는 오래된 것 먼저. 줄의 레벨(오류·경고)은 AI 로그 요약이 읽는 규칙대로 줄에서 읽어 색 테두리와 글자로 보입니다. `J`와 `K`로 줄을 옮기고, `Home`·`End`(와 처음 줄·끝 줄 버튼)로 첫 줄과 끝 줄로 갑니다. 줄의 ANSI 색 코드는 색으로 그립니다(빨강·노랑·초록은 콘솔 알림 색, 굵게, 나머지 색은 보통 글자). 그 밖의 이스케이프 시퀀스는 버리고 줄을 마크업으로 넣지 않으며, 복사와 CSV에서는 코드를 뺍니다. `Shift`+클릭은 범위, `Ctrl`·`Cmd`+클릭은 하나 더, `Ctrl+A`는 전체를 고르고, `Ctrl+C`는 고른 줄(시각·라벨·줄)을 복사하며 `Esc`로 해제합니다. "줄에서 찾기"는 마지막 입력 300 ms 뒤에 그 글이 든 줄을 표시하고 개수를 세며 화살표나 `Enter`(`Shift`+`Enter`는 거꾸로)로 옮깁니다. 읽기는 하지 않습니다. 패싯 개수는 다른 필드에서 고른 것이 남기는 줄 기준입니다. 읽기가 한도에서 잘렸으면 "이전 줄 더 읽기"(와, 패널이 `enableInfiniteScrolling`을 켠 경우 목록 끝까지 스크롤. 줄 바꿈 목록은 마지막 쪽에서만, 오래된 것 먼저 목록은 맨 위까지 되돌아왔을 때만)가 들고 있는 가장 오래된 줄 앞의 줄을 읽습니다. 패널 자신의 읽기와 같은 경로·질의·시작·권한으로, 한 번에 한 읽기이며 줄은 최대 5,000줄까지 들고 있습니다. 로그 질의가 둘 이상인 패널에는 이 읽기가 없습니다. 읽는 패널 옵션은 `timestampResolution`(`ms`·`ns`), `showLogLevel`, `fontSize`(`small`), `showCommonLabels`(패널이 true나 false로 이름을 붙이고 라벨이 켜져 있으면 줄에는 모든 줄이 같지는 않은 라벨만 그리고, true면 같은 라벨은 목록 위에 한 번. 이름을 붙이지 않은 패널은 줄마다 라벨을 모두 그림), `displayedFields`(최대 6개, 라벨 이름·`level`·JSON 줄의 경로, 각각 한 열), `syntaxHighlighting`(줄 앞 4,096자만 색칠), `enableLogDetails`, `detailsMode`(`inline`은 목록이 윈도우 방식이 아닐 때 상세를 줄 아래에 그림)입니다. 상세의 Fields 탭은 보이는 줄에서 필드 값별 개수를 셉니다. 코드 모드 텍스트 패널은 `code.language`가 `plaintext`가 아니면 문자열·숫자·키·주석을 색으로 구분합니다. 줄의 링크는 그 패널을 크게 열어 줄 앞뒤 5분 범위에서 시각으로 줄을 찾아 표시하고 스크롤합니다. 링크에는 패널 이름과 시각만 있고 줄 글은 없으며, 여는 사람이 자기 권한으로 줄을 다시 읽습니다.
  - table 긴 쪽과 키: 한 쪽이 200행 이하면 전부 그립니다. 200행을 넘으면(쪽 크기가 없는 표는 최대 100 000행) 보이는 행과 그 위아래 몇 행만 그리므로, 브라우저의 페이지 찾기(Ctrl+F)와 끌어서 복사는 그린 행만 봅니다. 나머지 행은 열의 거르기 칸이나 200 이하의 쪽 크기로 찾으세요. CSV 내보내기는 그린 행이 아니라 패널 결과 전체를 씁니다. 화면 낭독기에는 그린 행마다 전체 중 몇째인지(`aria-rowcount`, `aria-rowindex`)를 알립니다. 표에서 행 하나가 Tab 순서에 듭니다. 행에 포커스가 있으면 위·아래는 한 행, PageUp·PageDown은 화면에 보이는 행 수만큼, Home·End(Ctrl과 함께도)는 첫·마지막 행으로 가고, 긴 쪽은 그 행으로 스크롤합니다. 행 안 단추의 키는 그 단추 몫이고, 행의 한 번 클릭 링크는 키가 아니라 `⋯` 메뉴로 따라갑니다. 화면 낭독기의 탐색 모드는 자기 표 키를 쓰므로 행 키는 포커스 모드에서 동작합니다.
- **질의**: 질의 풀을 거쳐 클러스터의 Prometheus에 PromQL을, 로그 저장소에 LogQL을, 트레이스 저장소(`features.traceStore`)에 TraceQL을 보냅니다. 클러스터의 로그 저장소가 VictoriaLogs이면 패널과 Explore는 LogsQL을 받습니다. 질의는 쓴 그대로 저장하고 LogQL로 바꾸지 않으며, `stats` 파이프는 숫자를, 그 밖은 줄을 그리고, 종류가 다른 로그 저장소에는 질의를 보내지 않습니다. 클러스터 하나의 대시보드는 그 클러스터를 읽고, `*` 대시보드는 cluster 변수가 고른 클러스터를 읽으며, 빈 cluster 변수는 콘솔의 클러스터를 읽습니다.
- **패널 하나에 여러 클러스터**: `*` 대시보드에서 `multi: true`인 cluster 변수는 클러스터를 여러 개 고를 수 있고, Prometheus 쿼리를 같은 경로로 클러스터마다 한 번씩 보냅니다. 권한은 클러스터 하나만 읽을 때와 같이 적용됩니다. 처음 값은 주소의 값, 없으면 저장된 기본값 중 있는 클러스터, 그것도 없으면 콘솔에서 고른 클러스터입니다. 이미 `multi: true`였던 `*` 대시보드(대부분 Grafana에서 가져온 것)는 여러 개를 고를 수 있게 되며, 저장 값이 클러스터를 적고 있으면 그것들로, 아니면 고른 클러스터로 열립니다. 시리즈마다 `cluster` 라벨에 클러스터 ID가 붙고(저장소의 다른 값은 `exported_cluster`로 옮김), 범례가 `{{cluster}}`를 쓰지 않으면 이름 뒤에 클러스터 이름이 붙습니다. 실패한 클러스터는 패널 아래에 적고 나머지는 그립니다. 앞서 읽은 값이 남아 있으면 그 나이를 함께 적고 AI는 그 값을 세지 않으며, 권한이 거절된 클러스터의 시리즈는 내립니다. 패널의 쿼리 중 하나라도 실패하고 앞서 읽은 값이 없는 클러스터는 일부만 그리지 않습니다. SLO, `combine`을 켠 히스토그램, 구간 heatmap은 클러스터의 값을 더하고 패널 아래에 그렇게 적으며, 클러스터마다 `le` 구간이 다르거나 시리즈 상한에 잘리면 heatmap은 더하지 않습니다. 변수 쿼리에 답하지 않은 클러스터는 뒤의 변수에서는 묻지 않습니다. 탭이 한 번에 보내는 읽기 6개 중 한 클러스터는 3개까지만 씁니다. 한 클러스터의 값을 다른 클러스터의 값과 함께 계산하지 않습니다. 식, Calculate field, Config from query results는 클러스터마다 따로 계산하고, 표의 조인과 묶기는 `cluster` 열을 나눠 두며, cluster 변수의 반복은 읽는 클러스터만 그리고, 값 메뉴는 첫 클러스터의 행에서만 콘솔을 열고, 시리즈 이름으로 저장한 설정은 그대로 맞습니다. 패널은 시리즈를 200개까지 클러스터에 고르게 나눠 그리고 클러스터를 `multicluster.maxClustersPerPanel`개(10)까지 읽습니다. 로그, 트레이스, 프로파일, 알림, Issues, 노드 그래프, canvas, candlestick 패널은 클러스터 하나를 골라야 합니다. Ad hoc 필터와 Group by 선택, 주석, 알림 줄, Explore, AI는 첫 클러스터만 쓰고, exemplar와 패널 분석은 꺼지고, 데이터 조건으로 보이는 패널과 행은 늘 보입니다. 클러스터가 하나 늘 때마다 새로 고침 때 쿼리당 읽기가 하나 늘어납니다. 자동 새로 고침은 아무리 빨라도 30초이고, 한 사람이 `queryPool.perPersonPerMinute`(콘솔이 읽지 못하면 240)의 4분의 3을 넘게 되면 더 늦춥니다. 조회 풀이 켜져 있으면 429와 Retry-After로 거절된 읽기는 그만큼 기다렸다가 한 번 더 보냅니다. `*` 대시보드의 저장과 열람은 위 규칙을 따르므로 사실상 관리자용입니다.
- **변수**: query(라벨 값, 라벨 이름, 지표, 질의 결과), custom, interval(auto 포함), cluster, textbox, constant, date(달력에서 고른 하루를 정한 형식과 시간대로 씁니다. Grafana로 내보내면 textbox가 되고 보고에 적습니다). 차례대로 읽으며 뒤 변수가 앞 변수를 씁니다. 값은 Grafana가 쓰는 방식대로 질의, 제목, 링크, text 패널에 들어갑니다. text 패널의 Markdown 링크에서 주소 전체가 변수 하나(`[board]($url)`)이면, 웹 주소(`http`, `https`)인 값은 그대로 주소가 되고 그 밖의 값은 퍼센트 인코딩한 한 부분으로 남아 `javascript:`나 상대 주소 링크가 되지 않습니다. 문자열 답의 글은 stat과 table 패널에서 필드의 값 매핑을 거칩니다.
- **시간과 새로고침**: 대시보드의 범위, 또는 5분부터 2년까지의 빠른 범위(6M·1y 포함), 보는 시간대(이름 있는 시간대 포함) 기준의 달력 범위(Today, Today so far, Yesterday, This week, This week so far, Previous week, This month, This month so far, Previous month, This year, This year so far, Previous year. 하루와 한 주는 벽시계 날짜로 세므로 시계가 바뀌는 날은 23시간 또는 25시간입니다. 회계 연도가 1월에 시작하지 않는 대시보드는 This fiscal year, This fiscal year so far, Previous fiscal year와 회계 분기의 같은 셋도 보입니다). 주소에 적힙니다(`from`, `to`, `refresh`, `var-<이름>`). 자동 새로고침은 10초 이상마다 돌며, 그보다 짧게 적힌 대시보드는 10초마다 새로고칩니다. Auto 선택(`refresh=auto`)은 범위의 약 120분의 1을 10초, 30초, 1분, 5분, 15분, 30분, 1시간 중 올림한 값을 씁니다. 브라우저와 오프셋이 다른 시간대는 범위 옆에 오프셋(UTC+9)을 보입니다. 시간 팝오버에 빠른 범위·달력 범위, 절대 시각 From·To, 최근 범위(브라우저에 보관), 시간대(주소의 `tz`, 대시보드 자체 설정보다 앞)가 있고, 새로고침 컨트롤에 주기와 일시정지가 있습니다. 일시정지는 보는 사람의 타이머만 멈추며 아무것도 저장하지 않습니다.
- **대시보드 링크와 화면의 세부**: 가져온 대시보드의 태그 대시보드 링크(Grafana `dashboards` 링크)는 그 태그를 가진 대시보드를 보여 줍니다. "as dropdown"이면 메뉴 하나에, 아니면 각각 링크로 나옵니다. 링크의 keepTime은 주소에 범위를, includeVars는 변수 값을 붙입니다. Grafana 대시보드 링크(`/d/<uid>`)는 대시보드 링크와 패널 데이터 링크 모두 `/dashboards/grafana/<uid>`로 가고, 그 페이지가 그 uid로 가져온 대시보드를 목록에 물어(`GET /api/v1/dashboards?uid=<uid>`, source uid 인덱스, 다른 목록과 같은 공개 범위 규칙이라 볼 수 없는 것은 없는 것과 똑같이 답함) 링크의 질의를 붙여 저장된 대시보드를 엽니다. 못 찾으면 그렇게 알려 줍니다. 태그를 여러 개 준 목록은 그 태그를 모두 가진 대시보드만 남깁니다. 주소는 `from`·`to` 대신 `time`(중심, 밀리초)과 `time.window`(폭, 밀리초 또는 `1h30m` 꼴)도 받습니다. 변수에서 고른 값은 브라우저 기록 한 칸이라 뒤로 가기로 되돌립니다. 변수에 포인터를 올리거나 포커스하면 그 변수가 닿지 않는 패널이 흐려집니다. 탭으로 돌아오면 서비스에 한 번 물어 다른 사람이 저장했는지 알리고, 화면을 바꾸지는 않습니다. 쿼리 변수의 정적 옵션(`staticOptions`, `staticOptionsOrder` before·after·sorted)과 `regexApplyTo`(value·text)는 가져오기가 보관한 값에서 읽습니다.
- **읽기**: 패널은 화면에 보일 때 읽으며, 한 번에 6개까지, 탭이 숨겨진 동안에는 읽지 않고, 같은 요청의 패널은 읽기 하나를 나눕니다. 접힌 행의 패널은 읽지 않습니다. 새로고침 동안에는 새 답이 올 때까지 그림을 그대로 두고, 실패하면 값이 얼마나 오래된 것인지 알립니다. 실패하거나 거부된 패널은 이유 한 줄과 다시 시도·질의 보기 두 버튼을 보입니다. 다시 시도는 이 화면 패널의 실패한 질의만 다시 묻고 `Retry-After`를 기다립니다. 질의를 보내지 않은 패널은 그 이유를 가운데에 보이고, "데이터 없음"은 읽었는데 비어 온 경우에만 쓰며(보낸 질의 수를 함께 말하고, 질의 보기가 그 질의를 보입니다), 시리즈는 왔는데 모든 값이 빈 경우는 그림 아래에 알립니다. 패널은 투명 배경으로 그릴 수 있습니다. 트레이스 저장소에 없는 트레이스 ID는 저장소 이름과 함께 그렇게 알립니다. 둘 이상의 패널이 같은 이유면 패널 위에 한 번만 말하고(자체 다시 시도 포함) 패널은 "위와 같음"이라고 합니다.
  - 패널은 화면에서 200px 안에 있을 때만 읽습니다. 화면 밖의 패널은 자동 새로고침이나 Refresh 때 읽지 않고, 돌아오면 한 번 읽습니다.
  - 화면 밖에 있으면서 범위가 넘어간 패널은 AI 채팅에 전에 그린 답이 아니라 "읽지 않음"으로 알립니다.
  - 자동 새로고침은 화면 안의 패널에 하나씩 차례로 닿으며, 새로고침 주기의 절반(최대 5초)에 나눕니다.
  - Refresh와 바꾼 변수·범위는 모든 패널에 바로 닿습니다.
  - 패널의 읽기는 폭이 250ms 동안 멈춘 뒤의 폭을 씁니다.
  - 질의를 공유하는 패널은 공유 원본 패널의 가장 넓은 그림의 폭으로 읽어 두 패널이 요청 하나를 보냅니다. stat은 그 원본이 되지 않습니다.
  - stat의 step은 간격이 1.5배 이하인 사다리의 다음 step으로 올려 폭이 몇 px 달라도 요청 하나를 보내고, instant 질의에는 그런 바닥이 없습니다.
  - 화면에서 두 화면 넘게 먼 패널은 그림을 내려놓고 답과 크기는 보관하며, 돌아오면 읽지 않고 다시 그립니다.
  - 보는 사람이 시리즈를 숨겼거나 정렬·필터·쪽을 고른 패널은 내려놓지 않습니다.
  - 값 메뉴의 보는 사람 필터와 패널의 ad hoc 필터 끔은 Refresh처럼 모든 패널에 바로 닿습니다.
- **시리즈**: 패널은 시리즈를 200개까지 그리고 몇 개가 더 있는지 알립니다.
- **Exemplar**: Prometheus 질의의 Exemplars(Grafana의 `exemplar: true`)를 켜면 time series 패널이 그 exemplar를 트레이스를 여는 점으로 그립니다([Exemplar](#exemplar)).
- **색**은 테마 토큰입니다. Grafana 색은 내보내기를 위해 보관하고 가장 가까운 토큰으로 그립니다.
- **패널 머리와 메뉴**: 정보 아이콘이 패널 설명을 보이고, 빨간 또는 노란 아이콘이 읽기가 실패했거나 거절되었거나 읽기 한도에 걸렸음을 이유와 함께 툴팁으로 보입니다. 메뉴에는 크게 보기(대시보드 위의 창, 주소에 `?viewPanel=<이름>`, 너비가 step을 바꿀 때만 다시 읽음), 편집, 질의 보기, 값을 표로 보기(시계열), Explore에서 열기(패널의 첫 질의와 범위, 패널이 콘솔에서 고른 클러스터와 다른 클러스터를 읽으면 트레이스 exemplar처럼 이유와 함께 꺼짐), 링크 복사(지금의 범위와 변수, `viewPanel` 포함), CSV 내려받기(패널이 읽은 값, 스프레드시트 수식으로 시작하는 칸은 따옴표로 막음)가 있습니다.
- **확대**: 시계열의 시간 축을 따라 끌면 그 구간이 대시보드의 범위가 됩니다(`from`·`to`는 밀리초, 모든 패널이 한 번 읽음). 시간 범위 옆 단추는 범위를 두 배로 넓히거나 길이의 절반만큼 앞뒤로 옮깁니다. 손으로 옮긴 범위는 지금을 가리키지 않으므로 새로고침하지 않습니다. 앞으로 옮기기와 축소는 지금을 넘는 구간을 만들지 않고, 넘으면 길이는 그대로 두고 끝이 지금이 되도록 뒤로 당깁니다. 시계열은 그래프를 더블클릭하면 범위가 두 배로 넓어지고(그래프 클릭은 두 번째 클릭을 300ms 기다리므로 열릴 메뉴나 링크가 잠깐 늦게 나오며, 클릭한 그 지점 기준입니다), 시간 축을 끌면 끈 만큼 범위가 움직입니다. 첫 클릭이 이미 동작한 느린 더블클릭은 축소하지 않습니다.
- **시계열의 축과 툴팁**: 단위가 같은 시리즈는 y축을 함께 쓰고, 첫 단위는 왼쪽 축, 나머지는 오른쪽 축입니다(Grafana의 Placement auto). 오버라이드의 `custom.axisPlacement`, 단위, 소프트 최소·최대, 라벨, 너비는 시리즈마다 읽습니다. 로그 밑 2와 symlog, 축 색과 테두리, 막대 너비 비율, 툴팁 최대 너비·높이는 Grafana가 저장한 대로 읽고, 소프트 범위는 그린 임계값까지 넓어집니다. 툴팁은 포인터가 툴팁의 Hover proximity(없으면 30px) 안에 있을 때 가장 가까운 표본을 읽고, 시리즈가 열 개를 넘으면 포인터 높이에 가까운 시리즈를 먼저 보이며, 시리즈 하나만 보이는 툴팁은 포인터가 놓인 시리즈(오버라이드가 음수로 그린 시리즈도 그린 자리 기준)를 보입니다. 메뉴가 열리지 않는 그래프 클릭은 툴팁을 고정합니다(`p` 키도 같음. 페이지에 하나, Ctrl·Cmd를 누르면 다른 것을 유지. 다시 클릭, Esc, 바깥 누름으로 풀림. 툴팁이 숨김이면 고정하지 않음). 패널의 시간대 목록(Grafana 축 옵션)은 첫 항목이 축의 시간대가 되고 그 뒤의 시간대마다 시간 라벨 줄을 더합니다. 빈 항목은 대시보드 시간대이고, 툴팁의 시각 머리글은 대시보드 시간대 그대로입니다.
- **툴팁의 Kubeast 확장**: 패널의 `ext` 키 `kubeast.tooltip`에 `showTotal`(합계 행), `showPercent`(행별 비율), `sharedMode`(`all`, 또는 `filtered`: 다른 그래프의 공유 커서를 읽는 그래프가 보내는 쪽과 단위가 같고 라벨이 맞는 시리즈만 보임)를 둡니다. Grafana 옵션이 아니라서 Grafana의 `tooltip`에는 쓰지 않으며, 합계와 비율은 그 표본에 값이 있고 숨기지 않은 모든 시리즈를 더하고, 단위가 섞이거나 음수가 있으면 내지 않습니다. uPlot 없이 공유 커서를 따라가는 패널(상태 타임라인, 상태 기록, 캔들, 히트맵)은 포인터를 누르고 있는(끌기) 다른 그래프의 움직임을 무시하므로, 확대하려고 끄는 동안 그 패널의 커서는 움직이지 않습니다.
- **마우스나 눈 없이**: 그림마다 숨은 요약(시리즈, 범위, 최근 값)이 있고, 메뉴에서 값을 표로 볼 수 있으며, 화살표 키로 커서를 옮깁니다. 폭포에는 숨은 요약(스팬, 서비스, 시간, 가장 긴 스팬)이 있고 스팬마다 단추입니다. 폭포에는 검색 칸이 있어 이름, 서비스, 파드, 상태, 속성(글자 또는 `key=value`)에서 모든 낱말을 찾은 스팬을 왼쪽 띠와 굵은 이름으로 표시하고 그 수를 셉니다. 흐리게 하는 스팬은 없습니다.
- **시계열 툴팁과 범례(v0.9.0)**: 툴팁은 창 위에서 포인터를 따라다니며(`position: fixed`) 최신 값을 덮지 않습니다. 고정한 툴팁은 모든 시리즈를 패널의 정렬대로 스크롤되는 상자에 보여 줍니다(화살표, Page 키, Home, End는 상자 안에서 움직입니다). 시리즈가 9개 이상인 범례에는 검색 칸과 "All"(모든 시리즈 보이기), "Invert"(보이는 것은 숨기고 숨긴 것은 보이기, 모두 보이는 동안은 꺼짐) 단추가 있습니다. 범례에 없는 행은 상태가 그대로입니다. 툴팁은 단위 시험으로만 확인했습니다. 터치 화면, 네 가지 색 모드, 크게 보기와 키오스크는 브라우저에서 돌려 보지 않았습니다.
- **표 찾기와 CSV(v0.9.0)**: 10줄 이상인 표에는 "Find in the table" 칸이 있습니다. 친 낱말을 모두 가진 줄만 남기고(순서 무관, 보이는 모든 열), "{shown} of {total} rows"를 적으며, 맞는 줄이 없으면 "No row matches"와 열 필터까지 지우는 Clear 단추를 보입니다. 순서는 열 필터, 찾기, 정렬입니다. 표 패널의 CSV(패널 메뉴)는 보이는 대로의 표입니다. 보이는 열을 그 순서대로, 찾기·필터·정렬을 거친 모든 쪽의 모든 줄, 숫자 열의 머리에 단위, 매핑이나 override가 보이는 글을 바꾸지 않았으면 숫자 칸은 원래 숫자, 수식처럼 시작하는 칸은 무력화해서 씁니다.
- **단위(v0.9.0)**: `locale`은 숫자를 천 단위 구분자로 쓰고(en-US, 패널의 소수 자릿수가 있으면 그것, 없으면 최대 3자리), `pps`는 초당 패킷, `eps`는 초당 이벤트로 둘 다 SI 접두사를 씁니다(`p/s`, `evt/s`). 이름은 Grafana의 것입니다. `string`은 뒤에 단위 없이 숫자만 쓰고, 콘솔이 바꾸지 않는 단위는 이름 그대로 숫자 뒤에 씁니다. `delta` 계산은 카운터용입니다. 앞보다 낮은 값은 다시 시작한 것으로 보고 새 값을 더하므로 Grafana보다 클 수 있습니다. `eps` 접미사 글과 양의 기울기 방향은 실제 Grafana와 비교하지 못했습니다.
- **Grafana와 다른 점, `$__interval`**: 질의가 도는 간격 그대로 씁니다. Min step이 `90s`면 `[90s]`와 간격 `90s`를 보내는데 Grafana는 `1m`으로 내립니다. 그래서 `increase(x[$__interval])` 같은 합은 Grafana의 1.5배로 나옵니다.
- **막대 그래프 이름 기울이기**: `xTickLabelRotation`(-90~90도, 양수는 시계 방향)이 범주 축의 세운 막대 아래 이름을 기울입니다. 가장 긴 기울인 이름에 맞게 축이 96 px까지 커지고, 그래도 안 들어가는 이름은 "…"로 끝나며, 간격도 기울기를 따릅니다. 눕힌 막대 그래프와 시간 축은 무시합니다.

### 상태·추세·캔들

state timeline, status history, trend, XY chart, candlestick 패널은 패널 질의의 답을 그대로 읽고 질의를 더하지 않습니다. 이 패널이 든 대시보드의 부하는 같은 질의를 time series 패널에 둘 때와 같고, 패널이 지키는 시리즈 200개 안에서 그립니다.

- **상태**: 값의 상태는 값 매핑의 글과 색, 없으면 임계값 단계의 색, 그것도 없으면 값을 적힌 그대로 쓰고 처음 나온 순서대로 시리즈 팔레트 색을 줍니다(초록·노랑·빨강 단계는 상태로 읽히므로 팔레트에서 뺍니다). 상태 색(`state-ok`, `state-warn`, `state-crit`, `state-info`)은 매핑이나 임계값이 지목한 값에만 쓰입니다. 표본은 자기 시리즈의 간격(그 시리즈 표본 사이의 가장 작은 간격, 그래서 60초 질의의 줄이 다른 질의의 15초로 잘리지 않습니다)만큼, 다음 표본이 그 1.5배 안에 오면 그 표본까지 상태를 지키므로, 표본이 없는 구간과 시리즈가 끝난 뒤는 마지막 상태를 끌고 가지 않고 빈 곳이 됩니다. `mergeValues`가 켜져 있으면 임계값으로 색을 내는 필드에서 매핑이 지목하지 않은 값은 Grafana처럼 임계값 단계로 묶습니다. 값 매핑과 임계값 표는 stat·gauge와 같은 편집기 표를 씁니다. 값 없는 표본은 빈 곳으로 두고, 덩어리는 본 색의 테두리에 글 밑에는 옅게 깐 색을 써서 어두운 모드·밝은 모드·강제 색 모드에서 글이 읽힙니다. 줄마다 구간이 몇 개인지, 몇 번 바뀌었는지, 지금 상태가 무엇인지를 글로 말합니다.
- **State timeline** 옵션(Grafana 이름): `mergeValues`(같은 상태가 이어지면 한 덩어리), `showValue`(auto는 범위의 6 % 이상인 덩어리에만 글, always, never), `alignValue`, `rowHeight`, 범례, 사용자 지정 `fillOpacity`(40 %까지, 글이 모든 상태 색 위에서 모든 색 모드에 4.5:1을 지키도록)·`lineWidth`, `perPage`(한 쪽 20줄, 최대 50줄, 줄 아래에 쪽 넘김). 한 줄은 400구간까지이며 더 길면 시간을 400등분해 구간마다 그 안의 가장 나쁜 상태로 접고, 바뀐 횟수는 접기 전 줄의 것입니다. **Status history** 옵션: `showValue`, `rowHeight`, `colWidth`, 범례, `perPage`. 한 줄은 120칸까지이며 모든 줄의 칸이 같고(범위를 패널의 간격으로 자름) 칸마다 그 안에서 읽은 가장 나쁜 상태를 보입니다.
- **Trend** 옵션: 가로로 쓸 시리즈 `xField`(이름이 없으면 첫 시리즈, 시리즈가 하나뿐이면 시간)와 시계열의 사용자 지정 옵션을 시계열이 읽는 대로 읽습니다: `drawStyle`(`line`, `bars`, `points`), `lineWidth`, `showPoints`, `fillOpacity`, `lineInterpolation`(`linear`, `smooth`, `stepBefore`, `stepAfter`), `lineStyle`(실선, 점선, 점), `pointSize`, `barWidthFactor`와 `barAlignment`(막대는 0에서 서고, 0이 범위 밖이면 가까운 끝에서 섭니다), `spanNulls`(시간 축에서 값 없는 표본은 선을 끊고, `true`이거나 그 밀리초 이하의 빈 곳이면 잇습니다), `stacking`(같은 x의 시리즈를 쌓고, 막대는 아래 시리즈 위에 서고 면은 띠로 채웁니다. `percent`는 0~100), `transform`(`negative-Y`, `constant`, 시계열처럼 재정의의 것만), `fillBelowTo`(두 시리즈 사이 면), `thresholdsStyle`(첫 시리즈의 임계값을 선·면·둘 다로), 그리고 y축: `scaleDistribution`(양수 값 위의 `log`: 0 이하 값에서 선을 끊고 min·max·소프트 한계는 읽지 않습니다. `symlog`), `axisSoftMin`·`axisSoftMax`(데이터 범위를 넓히기만 하고 필드의 min·max가 그보다 앞섭니다), `axisCenteredZero`, `axisPlacement`(`left`, `right`, `hidden`), `axisLabel`, `axisWidth`, `axisGridShow`, `axisBorderShow`, `axisColorMode`. 축마다 그 축 첫 시리즈의 축 옵션을 읽습니다. 퍼센트 임계값 단계는 필드의 min·max를 기준으로 읽고, 필드에 없으면 그려진 모든 시리즈의 min·max를 기준으로 읽습니다(시계열과 트렌드가 같습니다). `showValues`는 쌓지 않은 막대 위에(음수 막대는 아래에), 시계열의 한계(28 px) 이상 넓은 막대에만 값을 적습니다. 다른 단위의 시리즈는 자기 척도로 읽는 y축을 따로 얻습니다: 첫 단위는 왼쪽, 다음 단위는 오른쪽이고 재정의의 `axisPlacement`가 있으면 그 쪽이며, 축의 글은 처음 두 축만 그림 옆에 붙습니다. 그리지 않는 것: `gradientMode`, 시계열의 십자선과 주석입니다. 선은 그 축 순서로 이어집니다. 시리즈 하나에 건 재정의는 그 시리즈의 선 모양과 쌓기·변환·채움을 바꿉니다. **XY chart**는 Grafana가 적는 수동 매핑(`mapping: manual`, `series[0].x`: Grafana 11.1 이후의 매처 `{matcher: {id: byName, options}}` 또는 그냥 글)에서 x 시리즈를 읽고 시리즈가 둘 이상 있어야 하며, 점은 사용자 지정 `pointSize`(3~16 px)와 `show`를 따릅니다. 두 축은 표본의 시각으로 짝을 짓고 짝 없는 표본은 뺍니다. 시리즈 하나는 점 1,000개까지 그립니다.
- **Candlestick** 옵션: `mode`(캔들, 거래량, 캔들과 거래량), `candleStyle`(캔들 또는 막대), `colorStrategy`(자기 시작 값과 비교 또는 지난 끝 값과 비교), `open`·`high`·`low`·`close`·`volume` 시리즈(이름 또는 질의 글자, Grafana가 적는 대로 `options.fields` 아래). 지정하지 않으면 open/o, high/h/max, low/l/min, close/c, volume/v라는 이름의 시리즈를 쓰고, 없으면 첫 시리즈를 범위의 같은 구간으로, 구간마다 표본이 4개 이상이 되게 잘라(첫 값이 시작, 마지막 값이 끝, 가장 큰 값과 작은 값이 최대·최소) 씁니다. 캔들은 120개까지. 시작 값 이상으로 닫은 캔들은 속이 비고 낮게 닫은 캔들은 채워지며, 색은 시리즈 색이고 패널의 `colors`(up·down·flat)가 있으면 `colorStrategy`의 방향대로 그 색을 씁니다. 오름은 상태가 아니므로 상태 색이 아니라 그림으로 구분합니다. 캔들과 시리즈 하나짜리 trend의 아래 축에는 범위의 시각을 적습니다.
- **편집기**: 차트 옵션 묶음이 이것들을 스위치, 나란한 선택지, 미리보기가 읽은 시리즈 중 하나 고르기로 보이며, 선택마다 하는 일을 한 줄로 달고 비운 곳은 "자동"으로 둡니다. 선택은 Grafana 이름으로 옵션 글에 적히며 고급 칸에서 보입니다. 제안은 시간에 따라 0과 1뿐인 답에 state timeline(시리즈가 여럿이면 status history도), 표본 8개 이상인 시리즈 둘에 XY chart와 trend, 표본 24개 이상(표본 4개씩 캔들 6개)인 시리즈 하나에 candlestick을 냅니다.
- **Grafana**: `state-timeline`, `status-history`, `trend`, `xychart`, `candlestick` 패널은 Grafana가 적은 옵션과 사용자 지정 필드 설정 그대로 가져오고 Grafana가 읽는 자리에 다시 내보냅니다: 캔들의 시리즈는 `options.fields` 아래, XY chart의 x는 `series[0]`의 매처로. XY chart는 시리즈를 시각으로 짝짓는데 Grafana의 수동 매핑은 프레임 사이를 그렇게 짝짓지 않으므로, 여기서 만든 XY chart(자기 변환이 없는 것)는 내보낼 때 (시각 기준) `joinByField` 변환을 붙입니다. 질의 하나가 시리즈 여럿을 내면 Grafana는 그것을 각자의 프레임에 두기 때문입니다. 편집기는 `frame`·`x`·`y` 매처를 적는데 Grafana 13은 이 매처가 있어야 시리즈를 그리고, 수동 시리즈 설정 하나는 시리즈 하나만 만들므로, 내보낼 때 편집기의 기본값(첫 프레임, 숫자 필드 전부 y)은 같은 x를 가진 auto 매핑으로 적어 y 시리즈가 모두 여기처럼 그려집니다. 시리즈 이름은 Grafana가 보여 주는 이름과 같아야 합니다(범례, 또는 `{mode="idle"}` 같은 라벨). 범례도 라벨도 없는 시리즈는 거기서 식(expr)으로 불립니다.
- **포인터**: 상태 블록, 상태 기록 칸, 캔들은 마우스를 올리면 상태(또는 시가·고가·저가·종가)와 걸친 구간을 title로 보여 줍니다. 블록이 좁아 글자가 안 들어가는 곳도 같습니다. 상태 타임라인, 상태 기록, 캔들의 시간 축을 따라 끌면 시계열처럼 그 구간이 대시보드의 범위가 됩니다(4 px보다 적게 움직인 누름은 클릭이고, 끌기를 끝낸 클릭은 메뉴를 열지 않습니다). 대시보드의 공유 커서가 켜져 있으면 다른 그래프의 커서가 이 셋 위에 선으로 보이고, 이 셋 위에서 포인터를 움직이면 그래프들의 커서가 따라 움직입니다. 트렌드와 XY 차트는 포인터에서 가장 가까운 점(32 px 안)을 표시하고 툴팁에 시리즈·값·위치를 읽어 주며, 점을 클릭하면 시리즈가 여럿이어도 그 점 시리즈의 메뉴가 열립니다. 패널의 `tooltip.mode`를 읽습니다. 트렌드의 All은 그 자리의 모든 시리즈를 나열하고, Single은 점 하나만 읽으며, Hidden(Single과 Hidden만 있는 XY 차트도 같음)은 표시와 툴팁 없이 클릭 메뉴만 둡니다. 캔들은 시간 축에서 자기 시각 자리에 서고(잘라 만든 구간은 그 구간이 덮는 시간의 가운데), 그래서 캔들 위의 끌기나 공유 커서는 그 캔들의 시각입니다. x 값이 오르지 않는 트렌드는 차트 아래에 그렇다고 알려 줍니다.
- **XY 차트 그리기 옵션**(Grafana의 `fieldConfig.defaults.custom` 이름, 한 시리즈는 override의 `custom.<이름>`): `show`(points, lines, points+lines), `pointSize`(숫자 또는 `{fixed}`, 3~16 px), `pointShape`(circle, square), `pointStrokeWidth`(점마다 바깥 고리, 0~6 px), `fillOpacity`(점을 채우는 색의 퍼센트), `lineWidth`, `lineStyle`(`fill`이 solid, dash, dot이고 `dash` 목록도 받음), `hideFrom`(`viz`는 시리즈를 그리지 않고, `tooltip`은 그 점을 포인터 읽기에서 뺌, `legend`는 시리즈를 범례와 그 검색·개수에서 빼고 그림에는 남깁니다. Trend와 Candlestick 패널도 `viz`·`tooltip`·`legend`를 같게 읽습니다. 그리기에서 숨긴 시리즈는 범례 줄이 흐리게 남아 숨김으로 세고, 그 줄을 눌러도 아무 일도 없으며 툴팁이 패널 설정에서 숨겼다고 알립니다).
- **상태 타임라인과 상태 기록**: `fieldConfig.defaults.custom.spanNulls`(Connect null values)가 `true`이면 null 샘플이나 샘플이 없는 구간을 지나서도 상태를 이어 가고, 숫자(밀리초)이면 그 길이 이하인 구간만 이어 갑니다. 아니면 그 자리는 틈입니다. 대시보드의 주석(롤아웃, 경고 이벤트, 주석 쿼리)은 각 줄 위에 그 시각의 가는 선으로 그립니다.
- **AI**: state timeline 패널은 플로팅 채팅에 상태가 바뀐 줄이 몇 개인지, 바뀐 횟수가 얼마인지, 마지막으로 바뀐 때가 언제인지를 알립니다(`state_changes`: 개수와 시각뿐, 값과 이름은 없음). 다른 패널의 종류와 질의는 전과 같이 알리고, 편집기의 제안은 이미 읽은 답의 모양에서 나오며 여기서 모델을 부르는 일은 없습니다.

### 패널 종류별 질의

| 질의 | 그리는 패널 | 읽는 법 |
| --- | --- | --- |
| PromQL | timeseries, stat, gauge, bargauge, table, state-timeline, status-history, trend, xychart, candlestick, nativehistogram | 패널의 step으로 `query_range`, instant면 범위 끝에 `query`. 네이티브 히스토그램 지표는 응답의 `histogram`·`histograms` 샘플이 프레임까지 오고, 실수 응답은 그대로 |
| LogQL 지표 질의(`count_over_time` · `rate` · `sum by` …: `{…}` 셀렉터로 시작하지 않는 질의) | timeseries, stat, gauge, bargauge, table, state-timeline, status-history, trend, xychart, candlestick | Prometheus 패널의 step으로 Loki `query_range`(`$__auto`는 step, `$__range`는 범위), instant(`instant` 또는 Grafana의 `queryType: instant`)면 범위 끝에 Loki `query`. 시리즈 100개까지 |
| LogQL 로그 질의(`{…} \|= "…"`) | logs | 범위의 최근 1,000줄 |
| TraceQL 검색(`{ status = error }`) | table | 질의의 `limit`만큼 트레이스(기본 20, 최대 100과 트레이스 저장소의 `maxTraces`), 스팬셋마다 `spss`개 스팬(3, 최대 10) |
| TraceQL 지표 질의(`{…} \| rate()` · `count_over_time()` · `quantile_over_time()` …) | timeseries, stat, gauge, bargauge, table, state-timeline, status-history, trend, xychart, candlestick | Prometheus 패널의 step(15초 이상)으로 Tempo `query_range`. 시리즈 100개까지 |
| 트레이스 ID(`$traceId` 또는 `{ trace:id = "…" }`) | traces | 그 트레이스의 스팬, 300개까지 |

그 질의를 그리지 않는 종류의 질의는 보내지 않고, 패널이 대신 쓸 것을 알립니다. 숫자 패널의 LogQL 로그 질의, logs 패널의 지표 질의, table 밖의 TraceQL 검색이 그렇습니다.

### 분포 패널

히트맵, 히스토그램, 막대 차트, 파이 차트는 패널의 질의가 이미 읽은 시리즈를 그립니다. 질의를 따로 보내지 않고, 시계열이 그리는 질의 종류([패널 종류별 질의](#패널-종류별-질의))를 그대로 그립니다. 색은 시리즈 토큰(또는 패널의 고정 색)이라 모든 색 모드를 따릅니다. 옵션 이름은 Grafana의 것이라, 가져온 classic 패널은 저장된 선택 그대로 열리고 내보낼 때도 그대로 나갑니다.

| 종류 | 읽는 옵션 | 하는 일 |
| --- | --- | --- |
| heatmap | `rowsFrame.layout`(`auto`, `le`, `ge`, `unknown`), `calculate`, `yAxis.reverse`, `cellGap`, `legend.show`, `color`(`scale`은 기본 `exponential`, `exponent` 0.5, 또는 `linear`. `steps`, `min`, `max`, `reverse`), `yAxis.unit`, `cellValues.unit` | 시점마다 열, 버킷마다 행. 칸의 진하기는 색 척도 위의 개수. `le` 라벨이 있는 시리즈는 Prometheus 버킷이라 누적값을 버킷별 개수로 바꿉니다(그 시점에 빠진 버킷이 있으면 칸을 비우고, 경계가 커져도 안 늘어나는 값은 이미 개수로 읽습니다). `calculate`는 원시 값을 20개 구간으로 세거나 `calculation.yBuckets`·`calculation.xBuckets`(개수 또는 크기, 값은 숫자나 글자. `yBuckets.scale`은 linear · log · symlog이고 `log`가 밑, symlog의 가운데 행은 `linearThreshold`)대로 셉니다. Create heatmap 변환과 같은 방식입니다(X Count는 한 열에 드는 시점 수, log 척도는 밑의 거듭제곱마다 한 행이고 0 이하 값은 빼며, `xBuckets`가 없고 시점이 80개를 넘으면 80열로 묶어 세어 칸의 합이 점 수와 같습니다). 행 40개·열 80개까지만 그리고, 넘으면 행은 더해 합칩니다. 숨은 요약이 합쳤다고 알립니다 |
| histogram | `bucketCount`(30), `bucketSize`, `bucketOffset`, `combine` | 시리즈마다 값을 같은 폭의 구간으로 셉니다. 구간은 100개까지, 시리즈는 겹쳐 그립니다 |
| barchart | `orientation`(`auto`, `horizontal`, `vertical`), `showValue`, `barWidth`(0.97), `groupWidth`(0.7), `stacking`(`none`, `normal`, `percent`), `xField`, `reduceOptions.calcs` | `xField`가 가리키는 라벨이나 시리즈 이름마다 x 하나(`xField: time`이면 시점이 x, 막대 60개까지). 질의마다 값 시리즈 하나이고 나란히 또는 쌓아서 그립니다. `auto`는 패널 모양을 따릅니다(세로가 길면 눕힘). 못 그리는 옵션(`colorByField`, `barRadius`)은 막대 아래에 이름을 밝힙니다 |
| piechart | `pieType`(`pie`, `donut`), `displayLabels`, `sort`, `legend.showLegend`, `legend.values`, `reduceOptions.calcs` | 값이 양수인 시리즈마다 조각 하나. `displayLabels`(`name`, `value`, `percent`)는 0.3라디안 이상인 조각 위에 ink 색과 테두리로 쓰고, 범례를 끄고 고른 것이 없으면 이름과 비율을 씁니다. 범례에는 이름이, `legend.values`가 정하는 대로 값과 비율이 붙습니다 |

- **`le` 버킷은 질의에서 합칩니다.** 지연 히스토그램의 히트맵에는 `sum by (le) (rate(x_bucket[$__rate_interval]))`를 씁니다. 저장소가 파드를 합치므로 패널은 파드×버킷이 아니라 버킷마다 시리즈 하나를 읽습니다. 시리즈 200개 한도는 그대로이고, 넘는 행은 그리지 않고 셉니다. 그래도 `le`가 같은 시리즈는 버킷을 계산하기 전에 더합니다.
- **편집기**: 이 종류들은 JSON을 쓰는 대신 스위치와 고르기 묶음(행, 구간, 방향, 값, 모양, 범례)이 있습니다. 옵션 텍스트는 종류별 옵션(JSON)에 그대로 남습니다.
- **제안**: 편집기는 `le` 시리즈가 시간에 따라 있으면 히트맵을 맨 앞에, 한 시점의 값 몇 개면 막대 차트와 파이 차트(파이는 0 미만 값이 없을 때만)를, 점이 10개 이상인 범위면 히스토그램을 제안합니다. 그림은 이미 읽은 답에서 만듭니다.
- **플로팅 채팅**에는 종류와 그린 부분의 수(버킷 행, 구간, 막대, 조각, 행이 `le` 버킷인지)만 알리고 값이나 이름은 알리지 않습니다.
- **분포 패널 툴팁과 히트맵 y축**: 히트맵·히스토그램·막대 차트·파이 차트의 `tooltip.mode`는 `single`(기본, 그 자리의 한 줄), `multi`(그 자리의 모든 시리즈·조각), `none`(툴팁 없음)입니다. 기본(single) 모드의 히트맵에 `tooltip.yHistogram`이나 `tooltip.showColorScale`을 켜면 그 열의 행을 막대로, 셀이 색 눈금 어디인지를 그린 상자가 마우스 위에 뜹니다. `yAxis.min`·`yAxis.max`는 범위 밖 행을 빼고 걸친 행은 자릅니다. log 눈금은 Grafana가 두는 자리(패널이 계산하면 `calculation.yBuckets.scale`의 `{type: "log", log: 2|10}`, 아니면 필드의 `custom.scaleDistribution`)에서 읽어, 행 높이를 경계 값의 간격에 비례시키고 눈금을 밑의 거듭제곱, 모자라면 각 자리의 1·2·5, 그래도 모자라면 고르게 놓습니다(linear는 전처럼 행 높이가 같음). `filterValues.le`·`filterValues.ge`는 그 값 이하·이상인 셀을 그리지 않습니다. 다른 시간 패널처럼 히트맵에서 그냥 끌면 그 시간으로 대시보드를 확대하고, Shift를 누르고 끌면 영역을 고릅니다(갈 곳 막대에 "이 시간대로 확대" 버튼도 있음). 고른 영역은 주소에 `hm.<패널 이름>`(처음·끝 시각과 행)으로 남아, 새로 고치거나 링크를 공유해도 그 영역이 열립니다.
- **분포 패널 모양**: 막대 차트 `xTickLabelMaxLength`(더 긴 이름은 "…"으로 끝남), `xTickLabelSpacing`(이름마다 남기는 px, 세운 막대는 몇 개씩 건너뛰며 씀), `fullHighlight`(포인터 아래 그룹 전체를 밝힘, 쌓은 막대는 제외), 필드 custom 옵션의 `lineWidth`(테두리)·`fillOpacity`·`transform`(`negative-Y`는 값을 뒤집고 `constant`는 시리즈를 첫 값으로 고정)·`axisSoftMin`·`axisSoftMax`·`axisCenteredZero`. 파이 차트 `reduceOptions.limit`(`reduceOptions.values`가 true일 때만, Grafana의 All values처럼: 정렬 뒤 앞쪽 조각만, 비율은 남은 조각 기준)과 `showTotal`(도넛 가운데에 합계, Grafana에 없는 Kubeast 옵션). 히트맵 `legend.placement`(`bottom`·`right`)와 `legend.width`(px, Grafana는 오른쪽 범례에만 쓰고 여기서는 아래 범례의 길이로도 씀). 히스토그램 쌓기(`normal`·`percent`, 필드의 `custom.stacking.mode`에서 읽고 없으면 `options.stacking`, Grafana 히스토그램 JSON에서의 자리는 확인 못 함)와 custom `fillOpacity`.
- **영역에서 갈 곳**: 히트맵에서 영역을 끌면 그 영역이 갈 수 있는 곳의 막대가 열립니다. 그 지연 구간의 트레이스(Explore, Tempo, 행이 시간 단위일 때), 그 시간대의 로그(Loki, 시리즈가 네임스페이스 하나를 공유할 때), 패널의 지표를 그 시간대로(Explore, 대시보드 변수가 없는 질의). 원천이 꺼져 있거나 확인되지 않았거나 읽을 권한이 없는 곳은 나오지 않으며, 끌기 전에는 아무것도 읽지 않습니다. "관련 트레이스 요약"(AI 분석 권한도 필요)은 누를 때 한 번, 트레이스를 최대 20개 찾는 검색이며, 패널 시리즈가 공유하는 `service_name`(또는 `service`)과 `namespace`로 좁힙니다. 시리즈에 둘 다 없으면 단추가 "클러스터 전체 트레이스 요약"으로 바뀌고 막대가 클러스터 전체 스팬이라고 알려 줍니다. 요약은 코드가 세며 모델은 쓰지 않습니다.

### 트레이스

- **traces 패널**은 질의가 가리키는 트레이스 하나를 보입니다. 질의는 트레이스 ID(16진 1~32자리)이며 흔히 `$traceId` 같은 textbox 변수이고, `{ trace:id = "…" }`도 됩니다. Grafana처럼 검색의 트레이스는 table 패널에 트레이스마다 한 행으로 가고, 그 트레이스 ID는 트레이스 보기로 가는 링크입니다. 저장된 `spanFilters` 옵션(값은 글이거나 글 하나짜리 목록이며 대시보드 변수를 담을 수 있음)은 폭포수의 시작 상태를 정합니다. 서비스·스팬 이름·태그의 같음 조건은 검색 칸에 들어가고, "일치하는 스팬만"은 일치하는 행만 남기며, "크리티컬 패스만"은 크리티컬 패스 표시를 켭니다(같음이 아닌 조건과 값이 여럿인 목록은 읽지 않습니다). 폭포수는 접힌 스팬을 한 단계씩 펼 수 있고, 크리티컬 패스(근사)는 경로가 지나는 스팬별 구간으로 그립니다. 스팬 끝에서 거꾸로 가장 늦게 끝난 자식, 그 뒤 스팬 자신의 시간, 그 자식이 시작하기 전에 끝난 다음 자식 순이며, 부모 끝을 넘은 자식은 거기서 자르고 고른 자식과 겹치는 자식은 뺍니다. 패턴 화면의 "흔한 패턴 숨기기"는 센 줄의 5% 이상을 차지하는 패턴을 숨기되 오류·경고는 남깁니다.
- **폭포**: 스팬마다 부모 아래에 시작 순서로. 부모를 읽지 않은 스팬은 맨 위로 옵니다. 행마다 서비스, 스팬 이름, 트레이스 시간 위의 막대, 걸린 시간이 있고, 오류 스팬의 막대는 빨강입니다. 행을 누르면 그 스팬의 속성이 열립니다. 패널은 행을 200개까지 그리고, 그 뒤는 "n개 더"로 셉니다. 트레이스 보기는 읽은 스팬을 모두 그립니다. 처음에는 300개까지, "나머지 읽기" 뒤에는 2,000개까지입니다.
- **폭포 조작**: "색 기준"은 막대 색을 서비스(기본), 상태(OK 초록, 없음 중립), 종류, Namespace, Host, Node, Container(뒤 넷은 스팬의 `k8s.namespace.name`·`host.name`·`k8s.node.name`·`k8s.container.name` 속성, 없으면 중립) 중에서 정합니다. 어느 기준에서나 ERROR 스팬은 빨강입니다. 검색에 맞는 스팬이 있으면 "이전 일치"·"다음 일치"가 맞은 스팬을 차례로 열고(끝에서 처음으로 돌아가며, 접힌 행은 펼칩니다) 몇 번째가 열렸는지 알려 줍니다. 열린 스팬 창에는 앞뒤 행으로 가는 "위 스팬"·"아래 스팬"(폭포 보기에서만)과 "닫기"(화면 낭독기는 "스팬 <이름> 닫기"로 읽습니다)가 있으며, 닫으면 키보드 초점이 그 스팬의 버튼으로 돌아갑니다. 창의 속성마다 "필터"(`key=value`를 검색 칸에 넣고, 공백이 있으면 따옴표로 묶습니다)와 "복사"(`key=value`를 클립보드로)가 있습니다. 창의 백분위 줄은 이미 읽은 같은 서비스·이름 스팬 가운데 이 스팬의 걸린 시간이 어디쯤인지 알려 주며, 그런 스팬이 5개 이상일 때만 나오고 더 읽지 않습니다. **저장소와 비교**(파일로 연 트레이스와, 질의들이 서로 다른 저장소를 쓰는 패널에는 없고 그 이유를 적음, 트레이스 화면이 읽은 길 그대로 읽으므로 네임스페이스 링크는 그 네임스페이스 경로, 질의가 저장소를 지정한 패널은 그 저장소와 비교)는 누를 때 TraceQL metrics를 한 번 읽어, 스팬 시작 앞뒤 1시간 저장소의 같은 서비스·이름 스팬의 p50·p90·p95·p99와 비교해 어느 분위 사이인지 알려 주며, TraceQL metrics를 주지 않는 저장소는 그 이유를 그 자리에 적습니다.
- **트레이스 다시 읽기**: 트레이스 창에 "다시 읽기"가 있습니다. 다시 읽다 실패하면 먼저 읽은 트레이스를 그대로 두고 실패 이유와 읽은 시각을 알립니다. 한 번도 읽지 못한 트레이스는 실패를 보여 줍니다.
- **트레이스 보기**: 어느 주소에든 `?trace=<트레이스 ID>`를 붙이면, 모듈이 켜진 동안 그 화면 위에 같은 폭포가 콘솔에서 고른 클러스터로 열립니다. 닫으면 그 인자를 뺍니다.
- **검색의 한 행**은 그 트레이스에서 내 범위 안의 처음 맞은 스팬입니다. 서비스(질의가 `resource.service.name`을 쓰거나 고를 때), 이름, 시작, 걸린 시간을 보입니다. 트레이스의 루트 스팬이 아닙니다. 루트는 다른 클러스터나 네임스페이스에 있을 수 있어, 저장소의 루트 칸은 보내지 않습니다.
- **TraceQL 지표**는 Tempo 3.0 이상, 또는 metrics-generator의 local-blocks 프로세서를 켠 Tempo 2.4~2.x가 필요합니다. 지표를 내지 않는 Tempo면 패널에 "this Tempo does not serve TraceQL metrics"가 보입니다. Tempo는 기본으로 TraceQL 지표 질의를 24시간까지 답하며(`query_frontend.metrics.max_duration`), `features.traceStore.maxRange`가 트레이스 읽기에 허락하는 길이(24h)와 같습니다.

### 플레임 그래프, 캔버스, 지오맵

셋 모두 패널의 질의가 이미 읽은 것으로 그리며, 자기 질의는 보내지 않습니다.

- **플레임 그래프**: 스택은 시리즈에서 오므로 질의가 그것을 돌려줘야 합니다(`stack` 라벨, 또는 `main;handler;query` 같은 이름). 패널은 프로파일 저장소를 읽지 않으며, 저장소는 [프로파일 화면](#프로파일)이 읽습니다. 트리는 브라우저에서 만들고 넓은 프레임부터 그립니다.
- **캔버스**: 요소를 Grafana가 쓰는 옵션 그대로 읽으므로, 가져온 캔버스는 그려지고 내보낸 캔버스는 바뀌지 않습니다. 파일이 필요한 요소(아이콘, 이미지)는 그리지 않습니다.
- **지오맵**: 땅 윤곽이 콘솔에 들어 있어 페이지의 콘텐츠 보안 정책은 `'self'`로 남고 타일 서버를 부르지 않습니다. 표시는 시리즈 라벨에서 옵니다.

### 관련 패널 탭과 점검 패널

- **관련 패널 탭**: 콘솔 리소스 서랍에서 파드나 노드를 열면 정보와 YAML 사이에 "관련 패널" 탭이 있습니다. 파드는 컨테이너별 CPU와 메모리, 노드는 CPU, 메모리, 부하를 보입니다. 모듈이 켜져 있고, 클러스터에 지표 저장소(Prometheus 응답)가 있고, `resource.dashboard.read`와 그 객체의 서랍이 읽는 키(파드는 `resource.pod.read`, 노드는 `resource.objects.read`)를 가질 때만 탭이 줄에 나옵니다. 노드의 시리즈에는 네임스페이스가 없어서, 네임스페이스로 제한된 권한이면 노드 탭은 빠집니다. 이 답이 다 오기 전에는 탭을 그리지 않습니다.
- **탭의 부하**: 서랍이 닫혀 있거나 다른 탭이면 아무것도 읽지 않습니다. 탭을 열면 패널마다 최근 한 시간을 한 번 읽고(파드 2개, 노드 3개), "다시 읽기"를 누르면 한 번 더 읽습니다. 타이머는 없습니다. 읽기는 다른 패널과 같은 것이며 내 네임스페이스 범위에서만 읽힙니다.
- **탭에 대해 AI가 아는 것**: 탭이 열려 있는 동안 플로팅 채팅은 객체, 클러스터, 읽은 구간, 패널별 상태와 시리즈 수를 듣습니다. 값이나 질의는 듣지 않습니다.
- **점검 패널**(`issues`): 패널 클러스터에 대한 콘솔의 점검 결과를 문제인 것부터 목록으로 보입니다(실패하는 파드, 복제본이 모자란 워크로드, 이상 노드, 묶이지 않은 클레임, Warning 이벤트). `GET /cluster/issues`를 읽으며, `issues` AI 도구가 읽는 행과 같고 콘솔 점검 창과 같은 순서라 패널과 채팅의 말이 같습니다. 패널의 읽기(`shared=true`)는 점검이 읽는 모든 것을 클러스터가 나열하게 해 주는 사람들을 위해 한 번만 하고 30초 보관합니다. impersonation이 꺼져 있거나, 네임스페이스로 한정된 사람이거나, 목록 하나를 읽지 못한 점검이면 각자 자기 권한으로 읽습니다. 옵션은 `maxItems`(10, 최대 50), `severity`(비우면 전체), `namespace`입니다. 패널의 클러스터가 콘솔에서 고른 클러스터이면 행을 눌러 그 객체의 서랍을 엽니다. 읽는 주기는 [목록, 서비스 맵, 그리드](#목록-서비스-맵-그리드)에 있습니다.

## 데이터 처리

- **변환**은 패널이 이미 읽은 응답 위에서 브라우저가 돌리며, 패널에 적힌 순서대로 실행합니다. 질의를 보내지 않습니다. 실행하는 것: reduce, calculateField, organize, filterFieldsByName, filterByRefId, filterByValue, limit, sortBy, joinByField(`seriesToColumns`·`ensureColumns` 포함), seriesToRows, merge, concatenate, labelsToFields, groupBy, convertFieldType, extractFields, histogram, renameByRegex, transpose, partitionByValues, formatString, formatTime, order, rename, groupingToMatrix, rowsToFields, joinByLabels, regression, smoothing(`resolution` 1~1000, 낮을수록 더 매끄럽게: 그 점 수로 평균을 낸 뒤 ASAP 논문 방식으로 창을 고르고 원래 시각마다 선을 다시 읽습니다. 빈 값이 있는 필드와 글 필드는 그대로 두며, 한 번 실행에서 앞 50개 시리즈만 자기 창을 고르고 나머지는 그 중앙값을 쓰며(단계에 표시), `windowSize`는 창을 정하는 Kubeast 고유 옵션입니다), groupToNestedTable(묶음마다 한 행이고 그 묶음의 행은 아래로 펼쳐집니다), prepareTimeSeries(wide만), timeSeriesTable(추세 칸은 줄인 값을 보이고 스파크라인은 그리지 않습니다), heatmap(Create heatmap: X 버킷은 크기나 개수, Y 버킷은 linear · log · symlog. 표 하나에 버킷마다 개수 열이 있고 heatmap 패널이 행으로 그립니다. 버킷 값은 숫자나 글자 모두 읽고, X Count는 한 열에 드는 시점 수이며, 시간 필드가 없는 표에는 실행하지 않습니다. 패널의 `calculate`도 같은 방식으로 셉니다), configFromData(Config from query results, 전용 폼 있음: `configRefId` 쿼리(그 쿼리의 모든 표)의 Min · Max · Unit · Decimals · No value · Threshold를 다른 쿼리의 숫자 필드, 또는 "Apply to"의 `byType` · `byName` · `byFrameRefID`로 고른 필드에 적용합니다. Threshold 매핑 하나가 단계 하나이고 색은 `handlerArguments.threshold.color`이며 패널의 기본 단계는 그대로 둡니다. 설정은 패널 자체 설정보다 우선하고 표 패널의 칸 · 색 · footer에도 적용되며, 설정 표는 결과에서 빠집니다. 다른 방식의 "Apply to"이거나 설정 쿼리가 표 중에 없으면 그 단계를 "실행 안 함"으로 셉니다), noop. Filter data by values의 범위 조건은 Grafana의 `between`으로 쓰며 양 끝은 빠집니다. 걸러낸 행이 있던 자리에서 시리즈의 선은 끊깁니다. 변환의 옵션을 읽는 법과 계산은 Grafana 13.4와 같습니다(글자 그대로인 패턴은 이름 전체와 맞고 `/…/flags`는 정규식, 백분위는 정렬값에서 반올림한 자리의 값, 표 패널에서 Format이 Table인 질의만 표 형식(시리즈 하나가 한 행)이고 다른 질의는 시리즈로 읽음(Format은 가져온 Grafana target의 `format`이며, Kubeast에서 만든 패널의 질의는 시리즈로 읽으므로 라벨 표가 필요하면 Labels to fields를 씀), join한 표에서 이름이 같은 필드는 `name 1`, `name 2`로 번호를 붙임). formatTime은 흔한 moment.js 토큰(연·월·일·요일·시·분·초·소수 초·AM/PM·시간대·`[글자]`)을 쓰고, 쓰지 못하는 토큰(주·분기·로케일 형식)이 있거나 모르는 시간대가 있거나, 이름·값 열 말고 다른 열이 있는 표나 이름·값 말고 다른 매핑이 있는 rowsToFields, wide 말고 다른 배치(또는 글자 열이 있는 표)의 prepareTimeSeries는 그 단계를 "실행 안 함"으로 셉니다. 표 패널은 변환이 만든 표를 그리고, 다른 종류는 그 표에서 만든 프레임을 그립니다. 끈 변환은 건너뛰고, Grafana의 "apply to query"(ref ID `filter`)가 있으면 그 질의의 표만 바꿉니다. 표는 100 000행에서 자르고 패널이 그렇다고 알립니다. 500 000행을 넘는 응답은 읽은 그대로 그리고 변환은 "실행 안 함"으로 셉니다. fieldLookup은 코드 열 뒤에 `id`, `name`, `lng`, `lat`을 더합니다(공항은 `geo`, `name`, `abbrev`, `gps_code`, `iata_code`). 표는 콘솔에 함께 실린 퍼블릭 도메인 자료입니다(나라와 미국 주는 Natural Earth, 공항은 OurAirports). 나라는 2자리나 3자리 코드 또는 이름, 주는 `CA`, `US-CA` 또는 이름, 공항은 IATA나 ICAO를 받고, 표에 없는 코드는 더한 칸을 비우며 단계가 몇 행인지 알립니다. 표는 단계가 필요할 때만 읽고 콘솔 밖 주소는 읽지 않습니다. spatial은 장소 열을 만들거나(coords, geohash, lookup, auto), 지구를 공으로 본 distance(m), area(m²)나 Grafana와 같은 heading(좌표 값 그대로, 첫 행의 장소에서 다음 행의 장소를 향한 방향, 선은 범위의 가운데, 마지막 행은 앞 행의 값)을 계산하거나, 장소를 선 하나로 잇거나, 행마다 Source 장소에서 Target 장소까지 선을 그립니다(Line builder). 이 목록에 없는 Grafana id는 보관하고 "not run yet"으로 셉니다. 어느 것인지는 트랙 기록의 `S8-TRANSFORMS`에 있습니다.
- **변환 편집기**: 패널 편집기의 질의 뒤에 접힌 "Transformations" 칸이 있습니다(패널에 변환이 있으면 처음부터 열림). 단계마다 카드가 있고, 행 수(`rows 1,200 → 12`, 실행되지 않았으면 그 이유), 질의 하나를 고르는 "Apply to", Off 스위치, 그 단계가 받은 표와 낸 표를 나란히 보는 "Before/after"(앞 50행·20열), 위·아래·삭제가 있습니다. Reduce, Organize fields, Merge, Add field from calculation, Filter data by values, Sort by, Create heatmap, Config from query results는 폼이 있고, 콘솔이 실행하는 나머지 id는 옵션을 JSON으로 편집하며 어느 카드든 JSON으로 바꿀 수 있습니다. 폼은 자기 키만 쓰므로 가져온 대시보드의 다른 키는 그대로 남고, JSON 객체가 아닌 옵션은 Apply를 막습니다. 이 칸은 미리보기가 이미 읽은 응답 위에서만 일하며 질의를 보내지 않습니다. AI가 켜져 있으면 단계의 "Explain"이 그 단계가 하는 일을 말로 풀어 주고, 카드 아래 한 줄 입력은 설명으로 목록을 만듭니다(표의 이름과 형식만 보내고 셀 값은 보내지 않음). AI가 정한 것은 표시되고, 화면에 반영하기 전에 검사하며(최대 8단계, 콘솔이 실행하는 id, 단계당 옵션 4 KB 이하, 패널에 있는 질의 문자) 도움말의 되돌리기 한 번으로 되돌립니다.
- **질의 검사기**: 패널의 "질의 보기"가 패널이 가진 값으로 만든 탭 4개도 엽니다. 요청(보낸 질의와 범위·간격, 보내지 않았으면 그 이유), 응답(시리즈와 점 수, 시리즈마다 앞 50점의 JSON, 복사 단추), 통계(읽은 시각, 요청마다 걸린 시간(요청 앞뒤에서 잼), 보낸 질의, 시리즈, 점, 크기, 변환마다 들어온 행과 나간 행), 질의. 탭을 여는 것은 읽기를 만들지 않습니다.
- **패널 메뉴·검사·크게 보기 (v0.9.0)**: 메뉴의 값 표는 시리즈를 읽는 모든 종류에서 열립니다(플레임 그래프의 Top table, 네이티브 히스토그램 버킷 포함). 시리즈마다 한 줄입니다. 검사기에는 다섯째 탭 Panel JSON이 생겨, 대시보드가 보관한 패널을 보여 줍니다. 비밀처럼 이름 붙은 키 아래의 모든 값(token, secret, password, auth, API key, private key, access key, cookie, session 등, 대소문자와 `_`·`-` 무시), 비밀 헤더를 이름·값 짝으로 쓴 값, 주소 안의 비밀(그런 이름의 질의·조각 짝, `user:password@`), Authorization·Bearer·Basic 값은 `***`로 쓰고 읽기 결과는 절대 담지 않습니다. 글 안의 같은 이름(`이름: 값`, `이름=값`, JSON인 글은 JSON으로 읽어서)도 찾고, 이름이 비밀인 헤더의 값은 `name`·`value` 필드를 어떤 대소문자로 써도 가립니다. 이 콘솔의 색 토큰(`color.token`)은 그대로 둡니다. 그런 이름이나 낱말이 곁에 없는 비밀은 찾지 못합니다. 메뉴의 시간 설정은 보는 사람만을 위해 패널의 상대 시간과 이동을 바꿉니다(어디에도 저장하지 않음). 새 라이브러리 패널(편집 모드)은 패널 편집기의 라이브러리 칸을 엽니다. 한 번 클릭으로 표시한 링크는 화면이 이동을 허용하는 곳의 막대·캔들·상태·트렌드·XY·파이 등에서 메뉴 없이 따라갑니다. 대시보드 목록 행은 대시보드 설명의 앞부분(목록 응답의 `description`, 200자까지)을 정보 아이콘으로 보여 주고, 현재 시간 범위와 변수를 링크에 실을 수 있고(`keepTime`, `includeVars` 옵션), 주석 목록 행을 누르면 그 시각 앞뒤 구간으로 대시보드가 움직입니다(`navigateBefore`, `navigateAfter`, 기본 10분). 제목도 설명도 없는 패널은 머리 줄을 그리지 않고 포인터를 올리면 구석에 메뉴가 나타납니다. `ext.descriptionAsSubtitle`은 설명을 제목 아래에 씁니다. 크게 보기는 창을 가득 채우고 십자선 그룹을 따로 쓰며, 시계열은 시리즈별·라벨 값별로 쪼갤 수 있습니다(`?fanout=series`, `?fanout=label:<이름>`, 최대 12칸). 키: `V`, `I`, `F`, `P U`, `P D`, `P R`, `P V`(편집 모드에서만), `D E`, `D S`, `T C`, `T V`, `T +`. 같은 이름의 시리즈가 있는 CSV는 `이름 (2)`처럼 번호를 붙입니다.
- **빈·실패 패널의 설명**: 로그나 트레이스 검색이 빈 손이면 그 뒤에 있을 수 있는 까닭(범위, 필터, 서비스가 로그·스팬을 보내는지. 트레이스 ID로 물은 줄이면 서비스가 ID를 안 쓰거나 줄이 보관 기간을 지났거나 트레이스 시각이 범위 밖일 수 있음)과 검색한 범위를 알립니다. 범위의 모든 줄을 가진 로그 패널은 "결과의 끝"으로 끝납니다. 오류는 서버가 답한 상태와 보낸 질의를 "상태와 보낸 질의" 아래에 접어 둡니다. "꼭 고름"(`ext.required`)인 변수가 값이 없는데 그 변수를 쓰는 질의는 보내지 않고, 패널이 위에서 변수를 고르라고 알립니다. 시리즈는 왔는데 모든 값이 빈 경우에는 값을 표로 보는 버튼이 나오고, 시계열은 빈 차트를 그리는 대신 가운데에 모든 값이 비어(null) 있다고 말합니다. 숫자 종류(시계열·stat·게이지 등)인데 답이 글뿐이면 숫자 필드가 없다고 알리고, 표로 보기와 (편집할 수 있는 사람에게는) 편집기를 추천 차트 종류가 열린 채로 여는 "추천 차트 종류 열기"를 보입니다. 목록이 빈 "꼭 고름" 변수는 "위에서 고르세요" 대신 고를 값이 없다고 말합니다. 변환이 시간 필드 없는 표만 남긴 시계열(또는 state timeline, status history, heatmap, candlestick) 패널은 시간 축이 행 번호가 되므로 그렇게 알리고, 표로 보기가 있는 종류에는 표로 보기를 권합니다. 일부 질의만 시간 필드를 잃으면 그 질의 이름을 넣어 알립니다. 범위를 이어 읽는 질의는 경고를 받은 앞부분이 화면에 남아 있는 동안 그 경고도 계속 보입니다. 메트릭 저장소가 읽기에 경고하면(Prometheus의 warnings, 최대 5개, 서버가 각각 300자로 자르고 주소를 가림) 패널 머리에 노란 표시가 뜨고 마우스를 올리면 목록이 보입니다. 이를 위해 더 읽는 것은 없습니다. 쿼리 빌더와 변수 편집기의 이름 목록도 같은 경고를 목록 아래에 보이고, AI의 메트릭·레이블 이름 도구는 그 경고를 그대로 전하면서 목록에 없는 이름도 있을 수 있다고 말합니다.
- **왜 비었나요?**: Prometheus 질의가 있는 패널의 "No data" 아래 단추가 클러스터의 스크랩 타깃을 한 번 읽고(1분 보관), 질의가 가리키는 job의 타깃 중 down(up = 0)인 것과 마지막 스크랩 오류, job에 타깃이 없음, 또는 타깃이 모두 up이라 지표 이름이나 라벨이 맞는 것이 없음을 정해진 문장으로 알립니다. 누르기 전에는 읽지 않고 모델도 부르지 않습니다. 타깃을 알려 주지 않는 Prometheus(remote write)는 그렇다고 말합니다.
- **값 고정**: `ext.pins`가 `{ "variable": "pod", "values": ["a", "b"] }`인 패널(값은 최대 6개, 중복 없음)은 값마다 그 변수를 그 값으로 두고 범위 질의를 한 번 더 읽어, 고른 값의 시리즈 위에 `이름 [값]`으로 겹쳐 그립니다. 패널의 선택은 그대로입니다. 키가 있는 패널만, 화면에 있는 동안만 보내며, 같은 질의 풀·한도를 지나 자기 질의의 최대 1 + 6배입니다.
- **패널 시간**: 패널의 Grafana `timeFrom`(`6h` 같은 길이나 `now/d`)과 `timeShift`(`1d` 같은 길이)를 그 패널의 범위에 적용합니다. 옮긴 범위는 대시보드 끝을 넘겨 읽지 않습니다.
- **고카디널리티 이름**: 검사기의 통계 탭에 누르면 저장소의 가장 무거운 지표 이름, 레이블 이름, 레이블 메모리를 읽는 단추가 있습니다(`/api/v1/status/tsdb`, 누를 때 한 번, 5분 보관. 저장소가 일부만 답했다고 한 결과는 그렇게 알리고 보관하지 않음). 클러스터 전용 저장소이고(등록에 클러스터 값이나 테넌트가 있는데도 읽는 Service는 해당하지 않음) 권한이 클러스터 전체일 때만 보입니다.
- **기록 규칙 초안**: 검사기의 질의 탭이 변수가 남지 않은 Prometheus 질의에 대해 PrometheusRule 초안(이름은 level:metric:operations)을 복사할 수 있는 글로 만듭니다. 콘솔은 보내거나 설치하지 않습니다. 적용은 직접 합니다(콘솔의 쓰기 도구와 승인 카드, 또는 kubectl).
- **식(expression)**: 가져온 Grafana Math(`$A / $B * 100`. + - * / % **, 비교, && ||, abs, ceil, floor, round, log, is_nan, is_inf, is_number)나 Reduce(sum, mean, min, max, count, last. strict, null 버림, null 바꿈)는 이름 붙인 질의의 계열로 브라우저에서 계산합니다. 그 질의가 숨겨져 있어도 패널이 읽고, 읽은 뒤 그림에서는 뺍니다. 상수는 16진(`0x2A`)·8진(`072`), `${이름 있는 변수}`, `infn()`을 받고, `**`는 왼쪽부터 계산합니다(Grafana 13.4와 같음). 계열은 Grafana처럼 만납니다. 각각 하나뿐이면 짝이고, 라벨 없는 항목은 모두와, 라벨이 같거나 한쪽이 다른 쪽의 부분집합이면 만납니다. Reduce 결과와 instant 읽기는 수로 다뤄 계열의 모든 점에 적용합니다. 식은 의존 순서로 계산하고, 이전 기간 비교와 고정 값별로 따로 계산합니다(이름의 `(1d earlier)`·`[값]` 유지). 계산하지 못한 식은 세어서 패널에 알립니다. Resample, classic condition, threshold, SQL은 보존하고 실행하지 않습니다. 편집기에서 새 식을 만드는 기능은 아직 없습니다.
- **이전 기간 비교**: `ext.compare`가 `previous`나 길이(`1w`)이거나, 가져온 Grafana 13.4 패널이 갖는 `ext.timeCompare`가 `__previousPeriod`·`1d`·`1w`·`1M`인 패널은 Prometheus 범위 질의를 그 길이만큼 앞의 범위로 한 번 더 읽어 "<길이> 전"이라는 이름으로 겹쳐 그립니다. 키가 있는 패널만, 화면에 있는 동안만 두 번째 묶음을 보내고, 같은 질의 풀·한도·공유 읽기를 지나므로 패널은 질의를 최대 2배 보냅니다.

### SLO와 오류 예산

SLO 패널(종류 `slo`)은 대시보드 범위에서 호출의 몇 %가 성공했는지를 목표와 견주고, 오류 예산이 얼마 남았는지 보여 줍니다. 범위 질의 두 개를 가집니다. A는 호출, B는 실패한 호출이며 단계마다의 비율이나 건수입니다. B는 응답 코드(`code`, `status`, `status_code` 레이블)로 묶을 수 있고, 코드가 없는 B 시리즈는 모두 실패로 셉니다. 옵션은 `objective`(퍼센트, 기본 99.9), `service`, `expected`입니다. 패널은 이 두 질의 밖은 읽지 않습니다. 예산이 4분의 1 아래로 남으면 경고, 초과하면 위험이며 각각 표시와 글로도 알려 줍니다.

실패한 호출이 무엇인지는 한 가지 규칙입니다. 기본은 5xx(500~599)만 실패이고 4xx는 성공으로 셉니다. `expected`는 대상과 그 대상이 당연히 답하는 코드를 적으며, 그 코드는 5xx여도 실패로 세지 않습니다. 예: `{"api": ["503"], "*": ["5xx"]}`(코드 하나나 `4xx` 같은 묶음, `*`는 모든 대상). 이 규칙은 이 패널에 적용됩니다. 서비스 맵(노드 그래프 패널도 같은 옵션을 받음)은 원천이 호출을 코드별로 셀 때만 같은 규칙을 쓰고, 0.9.0의 원천은 실패 합계만 주므로 맵은 그 숫자를 그대로 두어 전과 똑같이 그립니다. 질의 A나 B가 없거나 숨겨졌거나 비어 있으면 패널은 정상이 아니라 판정할 수 없다고 알립니다.

## 편집과 이력

- **보기에서 편집**: 대시보드에서 편집을 한 번 누르면 패널을 그린 채로 윗줄을 잡아 끌어 옮기고 모서리를 끌어 크기를 바꿉니다. 패널을 들거나 끄는 동안에는 윤곽만 움직이므로, 내려놓기 전에는 패널의 크기가 바뀌지 않고 다시 읽지도 않습니다. 크기를 한 번 바꾸면 그 패널을 한 번 읽습니다(너비가 질의의 step을 정합니다). 같은 24칸 격자, 키보드(Space, 화살표, Shift+화살표, Escape), 나머지를 위로 당겨 채우기는 그대로입니다. 패널마다 줄 채우기(그 줄의 패널이 24칸을 고르게 나눠 씀), 높이 맞추기(줄이 가장 높은 패널과 같아짐), 편집, 복제, 삭제가 있습니다. 패널 추가는 빈 자리를 먼저 찾아 종류별 크기로 놓습니다. 스탯 6×4, 게이지 6×6, 시계열·표 12×8, 로그·트레이스·플레임 그래프 24×10, 텍스트 12×4, 바 게이지 12×6, 상태 타임라인·상태 이력 24×8, 파이 차트·대시보드 목록 8×8, 노드 그래프 12×10, SLO 8×6(그 밖의 종류 12×8)이므로 크기를 손으로 입력하지 않습니다. 저장을 누르기 전에는 아무것도 저장되지 않습니다. 저장은 편집기의 저장과 같아서, 문서를 먼저 검사하고 읽었을 때의 버전으로 쓰며 `dashboard.dashboard.update` 감사 행을 남깁니다. 변수와 설정은 변수와 설정(편집기 페이지)에서 바꿉니다. 접힌 행의 패널은 여기서도 그리지도 읽지도 않는 이름 상자로 남습니다. 머리에는 편집 버튼 하나만 두고, 편집기 페이지·이력·내보내기는 그 옆 메뉴에 있습니다.
- **편집**(편집기 페이지 또는 New dashboard): Grafana의 24칸 격자 위 배치를 포인터, 키보드(들기, 화살표, Shift+화살표, 내려놓기, Escape), 또는 패널 편집기의 숫자로 옮기고 크기를 바꿉니다. 패널 편집기(제목, 종류, 질의, 단위, 최소, 최대, 소수 자리, 색, 문턱, 그 밖의 옵션은 JSON), 변수, 설정(제목, 이름, 태그, 폴더, 클러스터, 공개 범위, 시간, 새로고침, 시간대)이 있습니다. 저장은 문서 전체를 읽었을 때의 버전과 함께 보냅니다. 그 뒤 다른 사람이 저장한 대시보드는 거절하고(409) 다시 읽기를 고르게 합니다.
- **Fit height to content**(패널 편집기, Panel frame, 대시보드가 저장한 모습 그대로이도록 기본 꺼짐, `ext.autoHeight`): table, datagrid, logs, text, alert list, dashboard list, annotation list, issues 패널이 내용에 필요한 칸(3~40칸, 칸당 30px)을 차지하고 그 아래 패널들이 같은 칸 수만큼 위아래로 움직이며 작성자가 둔 간격은 그대로입니다. 내용이 줄면 남는 자리를 돌려주고 늘면 다시 가져갑니다. 그 밖의 종류(차트, stat, gauge, 지도, 그래프, 트레이스 보기)는 저장된 높이를 유지하며, 페이지 나눔을 켜고 페이지 크기를 적지 않은 표도 페이지를 높이에 맞추므로 저장된 높이를 씁니다. 답을 기다리는 동안, 로그 tail이 따라가는 동안, 화면에서 멀리 있는 동안에는 마지막 높이를 두고, 첫 답 전에는 저장된 높이입니다. 반복 행의 사본은 각자 높이를 가집니다. 편집기, 크게 연 패널, auto grid는 잰 높이를 쓰지 않고, kiosk는 씁니다. 그림만 재며 질의는 늘지 않고 저장된 높이도 바뀌지 않습니다.
- **패널 편집기**는 페이지 위에 전체 화면으로 열리며, 왼쪽에 미리보기와 질의 카드, 오른쪽에 옵션이 있습니다. 바뀐 것이 있을 때 닫으면 먼저 묻고, 적용(Apply)을 누르고 페이지에서 저장(Save)하기 전에는 문서에 아무것도 닿지 않습니다.
- **질의 카드 상태**: 질의 카드 머리에 마지막 미리보기 읽기의 결과가 한 줄로 나옵니다. 시리즈 수(또는 줄 수), 걸린 시간, 보낸 step(또는 "Instant"), 실패했으면 오류의 첫 줄입니다. 머리의 화살표로 카드를 그 줄만 남기고 접습니다. Stop은 Run 옆에 읽는 동안에만 나타나며 미리보기의 읽기를 중단합니다(새로 보내는 것은 없고, 패널은 취소됐다고 말합니다). "읽는 방식"에 Auto가 있어 table과 gauge는 instant, 나머지는 범위로 읽습니다(질의가 문서에 `readAs: "auto"`를 남기므로 편집기를 다시 열어도 Auto로 보이고, 편집기를 연 채 종류를 바꾸면 `instant`가 따라갑니다). 미리보기 아래 Result table은 열려 있는 동안 응답의 점(질의, 시리즈, 시간, 값. 처음 200개)을 보여 주고, 질의 검사기의 Request 탭은 각 응답의 첫·끝 시간과 점 사이 간격을 보여 줍니다. 어느 것도 새 읽기를 보내지 않습니다.
- **질의 옵션과 크기 줄**: Prometheus 질의 카드의 옵션에는 "읽는 방식"이 있고, 카드들 아래의 패널 상자에 "최대 점 수"가 있습니다(숫자를 읽는 질의가 있을 때 보임: 지표 질의, 또는 숫자 종류 패널의 로그·트레이스 지표 질의). "최대 점 수"는 패널 자신의 값(`ext.maxDataPoints`, 가져오기가 쓰는 그 키)이며 패널의 모든 질의가 같이 써서 수식이 같은 시각에서 질의들을 만납니다. 문서에 무엇이 있든 패널 너비의 2배와 저장소 자신의 한도인 11,000점(대시보드 서비스도 지킴)을 넘지 않게 묶입니다. 질의에 가져온 `ext.format`(Grafana의 Format)은 온 그대로 보관하며 질의를 읽는 방식을 바꾸지 않습니다. 범위인지 즉시인지는 "읽는 방식"만 정합니다. 카드의 옵션 줄은 읽기가 얼마나 가져올지도 알립니다. 첫 읽기 전에는 한 시리즈가 가질 수 있는 최대 점 수를, 읽은 뒤에는 마지막 답의 시리즈·점 수와 저장소가 스스로 읽었다고 말한 샘플 수를 보이고(질의 풀은 범위 읽기에 이미 Prometheus에 `stats=all`을 붙여 `data.stats.samples.totalQueryableSamples`를 받으며, stats를 안 주는 저장소(옛 버전·호환 백엔드)면 시리즈×점 어림으로 남습니다), 시리즈당 11,000점이나 답의 샘플(시리즈×점으로 어림) 500,000개를 넘으면 무겁다고 표시하고, 저장소가 말한 수는 정보로만 보이며 판정에 쓰지 않고, 범위의 꼬리만 읽은 읽기는 어림을 보입니다. Explore도 지표 질의에 대해 Run 아래에 같은 줄을 보입니다. 모두 범위·step·이미 가진 답으로 계산하며 그것을 위한 읽기는 없습니다. Variables 탭은 어느 변수가 어느 변수를 읽는지(질의 기준, 깊이만큼 들여 씀. 정규식과 label은 쓴 그대로 쓰여 의존이 아니고, "all" 값은 읽기이지만 늦다고 표시하지 않음)를 "Dependencies" 목록으로 그리고, 질의가 자기보다 뒤에 정의된 변수를 읽는 변수에 표시를 합니다. "Why heavy"가 저장소의 가장 무거운 지표를 읽은 뒤에는 빌더의 지표 목록을 그 순서로("무거운 순") 놓을 수 있고 시리즈 수가 곁에 붙습니다. 더 읽지 않습니다.
- **질의**: Prometheus 질의는 지표(검색), 레이블 필터, 연산, 범위로 만들고 질의 문장이 따라옵니다. 지표와 레이블 목록은 고르는 창을 열 때만 읽고 1분 동안 두며 편집기에서는 14번까지만 읽으므로, 타이핑은 질의를 보내지 않습니다. 미리보기는 확정된 질의만 읽습니다. 카드를 벗어나거나 Ctrl+Enter 또는 Run을 누르면 확정되고, Run은 "지금"도 옮깁니다. 질의 옵션(범위 또는 즉시, 최소 간격, 범례, 예시)은 카드마다 아래에 있습니다. 로그와 트레이스 저장소는 완성을 돕는 입력 칸을 쓰며, 그 빌더는 뒤에 옵니다.
- **빈 칸은 저절로 채워집니다**: 새 패널의 빈 제목은 적용할 때 지표 이름이 되고, 빈 단위는 지표 이름이 알려 주는 단위가 됩니다(질의가 나누거나, 100이 아닌 수를 곱하거나, 두 질의를 합치거나, `_time_seconds`처럼 시각을 읽으면 아닙니다. 미리보기가 그 단위로 그리고 적용이 그 단위를 쓰며, 저장된 대시보드의 보기 화면은 빈 단위를 그대로 그립니다). 빈 최소·최대는 데이터에서 잡아 "Auto"로 보입니다. 시각화 제안은 이미 읽은 답으로 맞는 종류의 작은 미리보기를 그립니다.
- **옵션**: 옵션 묶음은 검색할 수 있습니다. 문턱과 값 매핑은 JSON 대신 행으로 된 표이고, 문턱은 절대값과 백분율을 바꾸는 스위치가 있습니다.
  - 검색하면 일치하는 묶음 수("14개 그룹 중 2개 일치")가 나오고 제목에서 맞은 부분이 표시됩니다. 기본값에서 바뀐 설정이 있는 묶음은 그 개수를 보여 주고, "바뀐 것만"은 그 묶음만 보여 주며, "모두 기본값으로"는 한 번 확인한 뒤 모든 설정을 되돌립니다(제목, 종류, 질의, 위치는 그대로).
  - 값 묶음에 표시 이름(Grafana의 `displayName`, `${__field.labels.x}`는 쓴 그대로), 최소, 최대, 0에서 15까지의 소수 자리가 있습니다. 값 매핑은 값, 범위, 값 없음에 더해 정규식 패턴과 특수값 NaN, "값 없음 또는 NaN", True, False, Empty를 받고, 그릴 때 정규식은 값의 글자에 견줍니다. 그냥 쓴 패턴은 값 전체와 맞고, 값의 일부는 `/…/`(`/health/`)로 쓰며, 매핑의 글은 맞은 부분을 바꿉니다(묶음은 `$1`). 표의 글자 칸(라벨 열, 변환한 표의 글자 필드)에도 매핑이 걸립니다(범위는 숫자만 봅니다). 질의 카드의 옵션에는 패널 자체 시간으로 상대 시간(`1h`, `now-6h`)과 시간 이동(`1d`)이 있고 적용 전에 확인합니다. 카드의 저장소를 바꾸면 질의 글은 그대로 두고 소스 이름과 exemplar를 지웠다고 알립니다. 읽기가 실패하면 오류 줄에 복사 버튼이 있고, 카드는 다른 카드가 남아 있을 때만 지울 수 있습니다.
  - Links 묶음에서 패널의 데이터 링크(제목, 주소, 새 탭)를 고칩니다. 링크는 값 메뉴(행 끝의 ⋯, 점을 누를 때, stat 타일을 누를 때)에 보이며 `${__value.text}`와 `${__field.labels.x}`가 그 행의 값으로 채워집니다. 주소는 http(s) 주소나 이 콘솔의 경로입니다. 주소 칸에서 `$`를 입력하거나 Ctrl+Space 또는 Alt+아래 화살표를 누르면 쓸 수 있는 이름(대시보드 변수와 위의 링크 이름)이 나오며, 목록을 위해 읽는 것은 없습니다.
  - 편집기에서 종류를 바꾸면, 새 종류에 조작부가 없는 옵션 키와 그리기 설정을 한 줄로 알려 줍니다. 그 설정은 패널에 그대로 남습니다.
- **변수**: 레이블을 고르면 그 이름으로 변수가 만들어지고 Multi와 All이 켜집니다. 값은 미리보기를 위해 한 번 읽습니다. 이름, 선택자와 나머지는 More 안에 있습니다.
- **변수 이름 바꾸기와 지우기**: 무언가 읽는 변수에서 Rename이나 Remove를 누르면 먼저 그 이름을 읽는 곳을 줄마다 보여 줍니다. 패널 질의의 식·범례·제목·설명·글, 그 변수로 반복하는 패널이나 행, 보이기 규칙, 누른 행이나 조각이 그 변수를 고르는 패널, 행 제목, 행의 변수, 대시보드 링크, 패널의 데이터 링크(필드 기본값과 오버라이드), 다른 변수의 선택자·패턴·All 값입니다.
  - Rename은 체크한 곳을 새 이름으로 같은 변경 안에서 고치므로 Undo 한 번으로 돌아갑니다.
  - 이 변수를 쓰는 반복이나 보이기 규칙은 늘 새 이름으로 고칩니다. 없는 변수를 쓰는 저장은 서비스가 거절하기 때문입니다.
  - Remove는 다른 곳을 바꾸지 않으므로 목록의 곳들은 지운 뒤 아무것도 읽지 못합니다.
  - 지운 변수를 쓰는 반복이나 보이기 규칙은 고치거나 떼기 전에는 대시보드를 저장할 수 없으며, 창이 그렇게 알려 줍니다.
  - 라이브러리 패널에 연결된 패널의 글은 라이브러리 패널의 것입니다. 창은 체크 없이 목록에만 보이고 고치지 않으므로 라이브러리에서 고치거나 패널의 연결을 풉니다.
  - 행이나 탭(Structure)의 변수도 같은 곳을 보여 주고, 이름 바꾸기는 그 행의 목록에 먼저 씁니다.
- **변수 이름**: 밑줄 두 개(`__`)로 시작하는 이름은 거절됩니다. 내장 변수(`__from`, `__interval`)가 쓰는 접두입니다. 서비스는 저장과 가져오기에서 거절합니다(`spec.variables[n].name`).
- **태그**: 태그는 20개까지, 각각 50자까지이며 빈 값이나 앞뒤 공백이 있는 값은 안 됩니다. 서비스는 이를 넘으면 새 대시보드와 가져오기에서 거절하고(`metadata.tags`), 공개 스키마도 같은 한도를 말합니다(`maxItems`, `maxLength`).
- **저장된 대시보드의 태그**: 이 한도 전에 저장된 대시보드는 한도를 넘었을 수 있고, 그 수정이나 패치는 더하는 것만 거절됩니다. 지금 저장본의 개수나 20을 넘는 태그 수, 저장본에 없던 태그 중 한도를 넘는 것, 저장본에 없던 `__` 변수입니다. 설정 탭은 태그가 한도를 넘으면 경고합니다.
- **저장 전 검사**: 편집기와 AI가 저장 전에 부르는 `POST /validate`는 문서가 저장된 대시보드(`metadata.id`)를 가리키고 그 사람이 읽을 수 있으면 그 저장처럼 검사하고, 그 밖의 문서는 통째로 검사합니다. 공유·팀 저장이 가리킬 수 있는 것([권한](#권한))은 검사하지 않으므로, 여기를 통과한 저장도 거절될 수 있습니다.
- **가져오기의 태그**: 가져오기는 태그 앞뒤 공백을 자르고 빈 태그를 뺍니다.
- **새로 고침 상태**: 새로 고침 선택 옆의 점은 마지막 읽기가 됐으면 초록(툴팁에 그 시각), 패널을 읽는 동안 파랑, 새로 고침이 한 번 실패하면 노랑, 연속 두 번 이상 실패하면 빨강입니다. 새로 고침이 꺼져 있거나 멈춘 동안, 패널의 첫 읽기가 끝나기 전에는 그리지 않습니다. 전체가 잘린 값 목록을 뜻하는 변수에 기대는 패널은 머리에 노란 표시를 보입니다.
- **변수 스위치와 그룹**: Kubernetes group 단추 줄(namespace, pod, node, container, service, deployment)은 레이블, 그 레이블이 있는 지표(`kube_pod_info` 등), 대시보드에 있는 윗 그룹 변수의 매처(`kube_pod_info{namespace=~"$namespace"}`)를 한 번에 채웁니다. 이 변수는 이름이 나온 변수보다 뒤에 있어야 합니다. query·custom 변수의 스위치 둘은 `ext`에 저장됩니다. `allowCustom`은 보는 사람이 목록에 없는 값을 직접 쓰게 하고(주소와 목록에 남아 다시 뺄 수 있습니다. 질의에서는 textbox 값처럼 문자열 안의 글로만 쓰여 매처나 연산자를 더하지 못합니다), `required`는 변수가 비지 않게 합니다(여러 값 고르기를 아무것도 안 고르고 닫으면 값이 그대로 남고, 막대는 이름 뒤에 `*`를 붙입니다).
- **주소 안의 변수**: 데이터 링크와 대시보드 링크에서 textbox 값, 또는 직접 쓰기를 허용한 변수에 쓴 값은 주소의 한 부분으로 퍼센트 인코딩되어 호스트, 경로, 파라미터, 조각을 더하지 못합니다. 선택자가 목록에서 자기보다 뒤에 있는 변수를 쓰면 목록을 읽지 못하며, 편집기가 그렇게 알려 줍니다.
- **변수 막대**: 여러 값 고르기는 체크할 때마다 적용하지 않고 목록을 닫을 때 한 번 적용합니다. 변수가 네 개 이상이면 막대를 단추 하나로 접는 단추와 세로로 세우는 단추가 생기며, 둘 다 컨트롤 줄 안에 있고 줄을 더하지 않습니다. 변수 옆에는 그 변수를 쓰는 패널 수(`$name`, `${name}`, `[[name]]`)가 보이고, 숫자 위에 마우스를 두면 그 패널 제목이 나옵니다.
- **설정**: 제목, 설명, 태그는 직접 씁니다. 시간 범위, 새로고침, 시간대, 공유 커서, 클러스터, 공개 범위는 고릅니다. 이름, 폴더, 직접 정한 시간 범위는 More 안에 있습니다. 주 시작일(`spec.weekStart`: saturday, sunday, monday), 회계 연도가 시작하는 달(`spec.fiscalYearStartMonth`, 0~11), 지금 지연(`spec.nowDelay`, 1h 이하: 지금을 가리키는 범위가 그만큼 앞서 끝남), 시간 선택기 숨기기(`spec.hideTimePicker`: 보기 화면에 범위·뒤로·축소·앞으로 컨트롤을 그리지 않으며 주소의 `from`·`to`는 그대로 적용)도 고르거나 쓰며, Grafana 대시보드의 `weekStart`, `fiscalYearStartMonth`, `timepicker.nowDelay`, `timepicker.hidden`에서 읽고 거기로 내보냅니다. 새로고침 선택에 Auto(`refresh=auto`, 간격을 범위 길이에서 정함)가 있습니다. 주 시작일과 회계 연도는 직접 쓰는 범위의 `now/w`, `now/fy`, `now/fQ`를 정합니다(`now/Q`는 달력 분기).
- **AI**는 다른 화면처럼 편집기의 상태를 읽습니다. 패널의 종류, 빌더가 든 질의, 답에 맞게 제안된 종류를 읽으며, 저장소에서 읽은 값은 읽지 않습니다. 이제 미리보기가 보여 준 상태와 오류, 초안의 단위와 임계값, AI가 바꾼 칸도 읽습니다.
- **AI 도움**(편집기 머리. `ai.enabled`, 권한 `ai.tool.dashboards_assist`와 대시보드 읽기, 바꾸려면 쓰기 권한이 필요합니다). 단추 하나가 요청 한 번이고 모델 호출 한 번이며, 누를 때만 하고 스스로는 하지 않습니다. "AI로 고치기"(미리보기가 오류나 빈 결과를 보일 때), 상자에 쓴 말로 "질의 쓰기"와 "패널 바꾸기", "이 패널 설명"이 있습니다. 모델에는 이름, 질의, 상태만 보내고 값은 보내지 않습니다. 설명은 서버 코드가 사람 권한으로 패널의 Prometheus 질의를 읽어(최대 4번, 답마다 256 KiB 이하) 숫자를 만들고 모델은 그 숫자를 말로 옮기기만 합니다. 답의 행동은 카드 없이 곧바로 초안에 들어갑니다. 질의, 종류, 단위, 임계값, 크기, 미리보기의 시간 범위입니다. 바뀐 칸마다 "AI" 표시가 붙고, "차이 보기"가 전과 후를 보여 주며, "AI 변경 되돌리기"가 AI가 바꾼 칸만 한 번에 되돌립니다. 답을 기다리는 동안이나 그 뒤에 직접 고친 칸은 덮어쓰거나 되돌리지 않고 표시도 사라집니다. "AI 전 모습 보기"는 초안을 바꾸지 않고 미리보기에 AI가 바꾸기 전 패널을 그립니다. 모델을 부르지 않고, AI가 질의나 시간 범위를 바꿨고 그 답이 아직 보관돼 있지 않을 때만 저장소를 한 번 읽습니다(질의와 범위가 같으면 읽기 0). "AI가 바꾼 모습 보기"로 돌아옵니다. AI 단추에는 아이콘이 없습니다. 답은 도착한 시점의 초안에 적용됩니다. AI가 바꾼 칸은 적용 뒤에도 남아 저장 대화상자에 전과 후로 나옵니다. 패널의 질의는 어느 단추로든 최대 3번까지 제안합니다. 설명은 미리보기처럼 대시보드 변수를 푼 질의를 읽습니다. 설명 위의 "서버가 질의 N개를 읽었습니다"(숫자가 말보다 먼저)가 서버가 읽은 것을 보여 줍니다. 질의별 숫자 앞 3줄은 펼쳐 있고, 나머지 줄, 실패한 읽기, 읽지 않은 질의와 그 이유(읽기 4번 초과, 다른 저장소이거나 숨김)는 "읽은 내용 더 보기" 아래에 접혀 있으며, 이미 받은 답을 쓰고 요청을 더 보내지 않습니다. SLO 패널은 서버가 패널과 같은 규칙으로 패널의 숫자(목표, 상태, 가용성, 남은 오류 예산, 소진 속도. 호출 수는 합이 step에 따라 달라 뺍니다)를 패널의 자릿수로(.5는 올림) 계산해 사실로 맨 위에 보여 주며, 모델은 그 숫자에서 출발하고 다시 계산하지 않도록 지시받습니다. 요청에는 패널의 SLO 설정(목표, 서비스, 기대 코드)만 들어가고 값은 들어가지 않습니다. 근거 줄은 저장소 종류(메트릭, 로그, 트레이스, 그 외)의 아이콘으로 시작합니다. 아무것도 저장되지 않으며 적용과 저장은 사람이 하고, 행동마다 `ai.screen_action` 감사 행(인자는 가림)이, 누를 때마다 `ai.chat.complete` 행(`phase` = `screen_assist`)이 하나 남아 관리자 AI 사용량 화면과 일일 토큰 예산(`ai.chat.budget.userDailyTokens`)이 셉니다. 네임스페이스, 지표, 범위처럼 모자란 것이 있으면 AI가 고를 목록으로 되묻습니다. 화면이 등록하지 않은 행동, 클러스터를 지목하는 행동, 모양이 틀린 행동은 버리며 클러스터는 늘 대시보드의 것입니다. 모듈이나 AI가 꺼지면 보이지 않습니다. 패널이 없는 대시보드에는 "AI로 만들기"(다음 항목)가 대시보드 전체를 만드는 칸이고, 패널 편집기의 도움은 패널을 하나씩 만듭니다. 대시보드 보기 화면에도 같은 AI 도움이 두 곳 더 있으며, 각각 AI가 켜져 있고 같은 권한이 있을 때만 보입니다(둘째는 쓰기 권한도 필요). 패널 메뉴의 "이 패널 설명"은 열릴 때 요청을 한 번 보내는 창을 열어 설명 위의 "서버가 질의 N개를 읽었습니다"(앞 3줄은 펼침)를 보여 줍니다. 패널의 오류 블록이나 빈 블록의 "AI로 고치기" 단추는 패널 편집기를 열고, 미리보기가 오류나 빈 결과를 보이는 즉시 편집기의 고치기를 한 번 실행합니다. 고친 내용은 다른 답과 마찬가지로 편집기 초안에만 들어가며 적용과 저장은 사람이 합니다. 보기 화면의 "AI에게 필터 맡기기"(제어 줄, 편집 중에는 없음)는 말 한 줄을 받아 "적용"을 누를 때 요청을 한 번 보냅니다. 보는 것만 바꾸므로 대시보드 읽기와 AI 도움 권한만 있으면 됩니다. 행동 둘, 곧 필터(`add_filter`: 라벨, `=` 또는 `!=`, 값)와 변수 값(`set_variable`)은 값 메뉴의 "Filter"·"Set" 항목과 같은 함수를 거쳐 바로 적용되므로 필터 한도(최대 8개, 대시보드의 기본 필터, 기본 필터의 반대는 거절)와 주소 항목이 같고, ad hoc 변수가 없는 대시보드에서는 필터가 주소의 보는 사람 자신의 `filter=`입니다. 값은 막대의 변수들이 나열한 선택지 안에 있을 때만 받고(요청에는 막대에 보이는 라벨 값인 그 선택지, 곧 지표 저장소에서 읽었을 수 있는 값이 필터의 라벨·연산자와 함께 실리며, 시리즈의 값이나 필터의 값이나 패널은 없음) 서버가 그 밖의 값을 거절합니다. 행동마다 `ai.screen_action` 감사 행이 하나 남고, 떠 있는 채팅에는 여전히 필터의 라벨과 연산자만 알려 줍니다. 모델의 문장은 입력 칸 아래에 보이고 토큰 수는 누르기 전과 뒤에 보입니다. 답은 주소에 한 번에 쓰이므로 필터와 변수가 함께 들어가고, 답을 기다리는 동안 직접 바꾼 변수는 그대로 둡니다. AI가 바꾼 것은 "AI" 표시와 함께 보이며, "AI 변경 되돌리기"는 AI가 둔 그대로인 필터와 변수만 한 번에 되돌립니다. 그 뒤 직접 바꾼 것은 그대로 남고 목록에서 빠지며 안내 문구에 개수로 나옵니다.
- **AI로 만들기**(새 대시보드의 편집기, 그리고 패널을 모두 지운 대시보드의 편집기(서비스는 패널이 없는 대시보드를 저장하지 않습니다). 탭 줄 위에 있으며, `ai.enabled`, 대시보드 모듈, 콘솔 클러스터의 `ai.tool.dashboards_create`와 `resource.dashboard.write`, 네임스페이스로 한정되지 않은 권한이 모두 있을 때만 보입니다). 필요한 것을 쓰거나 예시를 누르세요. 예시는 칸만 채우고 모델을 부르지 않습니다. "초안 만들기"가 모델을 부르는 유일한 단추입니다. AI Chat의 대시보드 빌더와 같은 턴(`POST /api/v1/ai/sessions/{id}/dashboard-draft`, 빌더 규칙, 모든 질의를 그 사람으로 확인, 승인 카드)이며, 도구는 떠 있는 채팅의 읽기 도구와 쓰기 `dashboards_create` 하나뿐입니다. 화면에는 진행 단계, AI의 문장, 계획(패널마다 질의와 확인 결과), 카드가 기다리는 10분 동안 새 탭에서 여는 읽기 전용 미리 보기, 그 턴의 토큰 · 호출 수 · 모델이 보이며 멈출 수 있습니다. "편집기에 넣기"는 그 카드를 거절하고(사유: 편집기로 가져감) 문서를 AI 변경 한 단계로 편집기에 넣습니다. 되돌리기 한 번에 빠지고, Settings에서 고른 것은 그대로이며, 제목 · 이름 · 태그는 비어 있을 때만 가져옵니다. **저장이 승인입니다**: 저장 대화상자의 저장 전에는 아무것도 저장되지 않으며, 대화상자는 AI 초안에서 시작했다고 알리고 버전 메시지를 카드 번호로 채워 감사 행과 이어 줍니다. 화면은 승인 경로를 부르지 않습니다. 경로는 모듈이 꺼지면 404, `X-Cluster-Name`이 없으면 400, 두 권한 중 하나가 없으면 403, `AI_WRITE_APPROVAL`이 꺼져 있으면 409(확인을 통과한 문서가 카드 없이 저장되기 때문), 모델이 없으면 503을 모델 호출 전에 답하며, 채팅의 감사 행(`ai.chat.send`, `ai.tool.call`, `ai.tool.approval_requested`, `ai.tool.reject`)을 그대로 남깁니다. "AI Chat에서 이어 하기"는 같은 대화를 거기서 엽니다. 보기 화면의 바로 고치기에서 패널을 모두 지우면 이 칸으로 가는 링크가 나타나고, 링크는 저장하지 않은 바로 고친 문서를 함께 가져갑니다(이 탭에 보관해 두었다가 편집기가 새로고침으로 남은 초안처럼 그 문서로 엽니다). 관측 범위 지도의 "AI로 패널 만들기"는 이 칸을 채웁니다.
- **되돌리기와 다시 하기**(편집기 머리, Ctrl+Z와 Ctrl+Shift+Z, 100단계까지): 직접 바꾼 것과 AI 도움이 적용한 것이 한 줄이어서, 끌기와 AI가 쓴 질의를 일어난 순서의 거꾸로 되돌립니다. 보기의 바로 편집에는 아직 이 단추가 없습니다. 편집기는 변경이 있는 동안 초안을 이 탭의 세션 저장소에 두므로, 새로 고치거나 멈춰도 안내 글과 함께 되살아나고 저장된 버전에서 다시 시작하는 단추가 있습니다. 저장, 나가기, 지우기, 로그아웃 때 지웁니다(탭에 내 편집본이 있으면 메뉴의 로그아웃이 먼저 묻습니다). 초안을 만든 버전보다 대시보드에 더 새로운 버전이 있어도 되살리며, 두 버전을 알리는 안내 글과 함께 내 변경을 둘지, 저장된 버전을 쓸지, 다른 점을 볼지 고릅니다. 이 변경의 저장은 충돌로 거절됩니다. 대시보드 화면에서 바로 편집한 저장 전 변경도 같은 방식으로 탭에 남습니다. 초안은 문서(질의와 옵션)이고 저장소에서 읽은 값은 없으며 브라우저 밖으로 나가지 않습니다.
- **보기에서**: 종 모양 단추(또는 `A`)는 경보만 보기입니다. 첫 임계값 단계를 넘은 시리즈가 없는 패널을 흐리게 합니다(시리즈의 마지막 값 또는 패널의 계산값을 패널 자신의 임계값에 대어 보며, 오버라이드는 읽지 않습니다). `?alarms=1`로 그 상태를 공유합니다. 읽기는 하지 않습니다. `R`은 패널을 다시 읽고 `E`는 편집, `?`는 키 목록이며 목록에서 `/`는 검색, `N`은 새로 만들기입니다. 입력 칸이나 창에 초점이 있으면 키는 듣지 않습니다. 좁은 화면에서는 패널이 한 열로 쌓이고 패널마다 6줄 이상이며 편집 단추는 뺍니다.
- **구간 비교**(`POST /api/v1/ai/screen-analysis`. `ai.enabled`, 대시보드 모듈 켜짐, `X-Cluster-Name` 클러스터의 권한 `ai.tool.dashboards_analysis`와 대시보드 읽기가 필요합니다). 패널의 고른 구간이 그 직전 구간(4배 길이)과 어떻게 다른지를 모델 호출 없이 코드로 계산합니다. 합친 수준, 그 수준을 움직인 시리즈와 몫, 고른 구간 안에서 수준이 바뀌는 자리입니다. Prometheus 질의 최대 3개를 각각 사람 권한으로 두 번 읽으므로 읽기는 최대 6번이고 답마다 256 KiB 이하입니다. 시리즈가 50개를 넘는 질의는 고카디널리티 라벨로 보아 뺍니다. 시리즈 이름은 모델 입력과 같은 가리기를 거칩니다. 누를 때마다 `ai.tool.call` 행 하나를 남깁니다(`tool` = `dashboards_analysis`, 읽기 수). 권한이 없거나 AI가 꺼졌거나 모듈이 꺼진 설치에는 보이지 않습니다.
- **시계열 패널 메뉴의 분석 묶음**(보기에서만 나옵니다. 편집 모드, 큰 창, 편집기 미리보기에는 없습니다. `ai.enabled`, 대시보드 모듈 켜짐, 대시보드 클러스터의 권한 `ai.tool.dashboards_analysis`와 대시보드 읽기, Prometheus 범위 질의와 시리즈가 있는 패널이 필요합니다). 항목은 셋이고 모두 모델 호출 없이 코드로 계산하며 저절로 하는 일은 없습니다. **직전 구간과 비교**는 위 구간 비교를 엽니다(누를 때 요청 한 번). **평소와 다른 구간 표시**는 패널의 첫 범위 질의로 패널 구간 바로 앞 구간을 한 번 읽고, 그 시리즈의 앞 구간 수준에서 편차 3배 이상 떨어진 구간을 칠합니다(앞 구간이 없거나 8점 미만이면 없습니다). 끄면 그리기를 멈추고 타이머로 다시 읽지 않습니다. **추세와 튀는 시리즈**는 읽기가 없습니다. 패널이 든 시리즈로 시간당 직선 추세(적합도 0.5 이상이면 패널의 가장 높은 절대 임계값 단계에 30일 안에 닿는 때도)와 패널의 다른 시리즈에서 크게 떨어진 시리즈(4개 이상일 때)를 보입니다. 각 창의 AI에게 묻기 단추는 떠 있는 채팅의 초안에 패널 이름만 채우며, 모델은 보낼 때 부릅니다. 묶음에는 **시리즈 하나를 나머지와 비교**(조건은 같음)도 있고 이것도 읽기가 없습니다. 패널의 시리즈를 하나 고르면(처음에는 중앙값에서 가장 먼 것) 그 평균을 나머지 시리즈 평균의 중앙값·사분위·범위와 견주고, 순위와 나머지 전부보다 높거나 낮았던 시각의 수를 보입니다. 같은 질의의 다른 시리즈에는 값이 있고 이 시리즈에는 없는 시각은 빼고 몇 개인지 말하며, 시리즈가 하나면 비교할 것이 없고, 50개를 넘으면 목록에는 중앙값에서 먼 50개만 두고 검색 칸을 줍니다. 패널이 그리는 시리즈를 비교하고(수식의 결과이며 수식이 읽는 숨긴 질의는 아님), 읽기 한도를 넘어 빠진 시리즈 수를 말하고, 숫자는 그 시리즈의 단위와 소수 자리(오버라이드 포함)로 쓰고, 단위가 같은 시리즈끼리만 비교하며, 새로고침해도 고른 시리즈가 유지됩니다. 구간 비교와 추세 카드도 오버라이드의 단위를 쓰고, 숨긴 질의에는 패널 기본 단위를 붙이지 않고, 변환이 있는 패널에는 단위를 붙이지 않습니다. 이 창의 AI에게 묻기 단추는 계산한 숫자를 초안에 적습니다.
- **시계열 패널의 건강 띠**(분석 묶음의 **건강 띠 표시** 항목입니다. 조건은 분석 묶음과 같고, 패널이 기준 단계를 그래프에 그리고 있어야 합니다). 패널이 이미 가진 시리즈를 패널 자체의 절대값 기준 단계로 판정해 시간 구간마다 한 칸씩 그리며, 칸의 색은 닿은 단계의 색을 따릅니다(빨강은 기준 초과, 주황·노랑은 경고, 초록은 기준 안이고, 이 밖의 색은 위치로 판정해 가장 높은 단계를 기준 초과로 봅니다). 칸은 기준 안, 기준 단계를 넘음, 가장 높은 기준을 넘음, 값 없음 넷이고, 기준 단계가 없거나 백분율 방식이거나 단계를 그리지 않으면 띠가 없습니다. 아무것도 읽지 않고 모델도 부르지 않으며, 구간은 이름과 두 시각만 가지고 값은 갖지 않습니다. 칸을 누르면 그 구간을 보이고, 기준을 넘은 구간에는 **AI로 조사** 버튼이 있는데 이 버튼은 떠 있는 채팅 초안만 채우고 모델은 보낼 때 부릅니다.
- **지우기**(설정 안): 대시보드는 지운 것으로 표시되고 모든 읽기에서 빠집니다. 그 버전은 남습니다.
- **이력**: 버전을 최근 것부터, 저장한 사람과 메모와 함께 보입니다. View는 그 버전의 문서와 지금 버전과의 차이를 보입니다. Restore는 그 버전의 문서를 새 버전으로 저장하며, 제목과 범위도 돌아옵니다.
- 대시보드는 최근 `modules.dashboards.versions.keep`개(50)와, 그 밖에는 `modules.dashboards.versions.maxAgeDays`(30일, 0이면 하나도 안 남김)보다 젊은 버전을 남깁니다. 오래된 것은 그 대시보드를 다음에 저장할 때 지웁니다. 다시 저장하지 않는 대시보드는 그대로 둡니다.

### 코드로 편집

- **문서 전체를 JSON으로**: 편집기의 설정 탭에 "문서 전체를 JSON으로 편집"이 있습니다. 초안을 콘솔의 코드 편집기로 엽니다. 확인은 서비스의 validate(`POST /api/v1/dashboards/validate`, 저장 없음, 감사 행 없음)를 누를 때만 부르고 타이핑 중에는 부르지 않습니다. 적용은 텍스트를 초안에 넣고, 저장은 다른 변경과 같이 읽었을 때의 버전으로 씁니다. id와 버전은 텍스트에 무엇이 적혀 있든 초안의 것 그대로입니다. 1 MiB를 넘거나 64단계보다 깊은 텍스트는 아무것도 보내기 전에 서비스와 같은 문구로 거절합니다. 버튼은 저장 버튼처럼 그 대시보드를 바꿀 수 있는 사람에게만 보입니다.
- **파일과 Git**: `sdk/go/dashboards/cmd/kubeast-dashboards`가 대시보드를 파일로 받고(pull), 검사하고(validate), 되돌려 보냅니다(push). API 키(`KUBEAST_API_KEY`, 환경 변수로만 읽음. 도구가 이 키를 `POST /api/v1/auth/token`에서 짧은 접근 토큰으로 바꿔 쓰고, 대시보드 경로는 이 토큰만 받습니다. 토큰이 만료되거나 거절되면 다시 바꿉니다)와 서버 주소(`KUBEAST_URL`)를 씁니다. `pull [-o dir] <id>...`는 `<name>.dashboard.json`을 쓰고, `validate <file>...`는 편집기처럼 서비스에 묻고, `push [-visibility v] [-m message] <file>...`는 파일이 가리키는 대시보드(`metadata.id`, `metadata.version` 기준)를 고치고(그 뒤 저장된 것은 409, 다시 pull) id가 없는 파일은 새로 만듭니다. 파일은 서비스가 쓴 문서 그대로 두 칸 들여쓰고 줄바꿈으로 끝나며, push는 같은 바이트를 한 줄로 줄여 보내므로 오가는 사이에 키·순서·숫자가 바뀌지 않습니다. 파일을 Git 저장소에 두면 변경이 리뷰할 수 있는 diff가 됩니다. 쓰기는 콘솔과 같이 그 대시보드 클러스터의 `resource.dashboard.write`가 필요하고 같은 감사 행을 남깁니다.
- **Go 패키지**: `github.com/junginho0901/kubeast/sdk/go/dashboards`가 명령이 쓰는 클라이언트(`Get`, `Validate`, `Save`, `FileForm`)이고 표준 라이브러리만 씁니다.
- **편집기용 스키마**: `services/dashboards-service-go/schema/dashboard.v1alpha1.cue`는 옆의 JSON Schema를 CUE로 쓴 것으로, 같은 모델에서 `go run ./cmd/schemagen`이 만들며 어느 쪽이든 모델과 다르면 시험이 실패합니다. 칸을 가로지르는 규칙은 `validate`가 맡습니다.

### PNG와 PDF

대시보드 보기 메뉴에는 **이 시간 범위로 링크 복사**도 있습니다. 지금을 가리키는 범위는 지금의 두 시각으로 적고, 변수는 유지하며, `viewPanel`과 `refresh`는 뺀 대시보드 주소입니다. 열면 같은 범위가 보입니다. 패널의 링크 복사를 대시보드 전체로 넓힌 것이고, 같은 로그인이 필요하며 아무것도 저장하지 않습니다.

대시보드나 패널 하나를 지금 화면에 보이는 그대로 PNG 그림이나 한 쪽짜리 PDF로 저장할 수 있다. 브라우저가 이미 그려진 요소를 복사하고, 캔버스 패널(캔버스, 불꽃 그래프)은 캔버스가 지금 가진 그림 그대로 가져와 내 컴퓨터에 파일로 쓴다. 서버에서 아무것도 읽지 않고 질의도 보내지 않으며 아무것도 저장하지 않는다. 그림은 화면에 이미 있는 데이터라서, 그 화면을 보는 데 쓰는 대시보드 읽기 권한 말고는 따로 권한이 없다. 그림에는 화면에 들어 있는 이미지(인라인)만 담기고, 다른 주소에서 오는 이미지는 빠진다. 크기는 화면의 픽셀 비율을 따르되, 한 변 8192 픽셀 · 전체 3천3백만 픽셀을 넘지 않게 줄인다. 파일 이름은 대시보드 제목에 시각을 붙인다(`<제목>-<yyyymmdd>-<hhmmss>.png`). PDF는 그림 크기의 한 쪽에 그림을 넣은 것이고 글자 층은 없다. 코드는 화면과 함께 불러오지 않고 그림을 요청할 때 불러온다. 보기 메뉴의 그림 줄(대시보드 모듈이 켜져 있을 때)이 시작한다.

## 임시 대시보드

새 대시보드를 저장하는 사람은 그것을 임시로 만들 수 있습니다. 고른 시간이 지나면 저절로 끝나서, 장애를 한 번 보거나 써 보는 용도로 만든 것이 모두의 목록에 남지 않게 합니다. 기본은 끔입니다(`modules.dashboards.temporary.enabled`). 끄면 아래의 필드와 라우트가 없고 서비스는 전과 같이 답하며, 정리 주기는 켜져 있을 때 만든 임시 대시보드가 아직 남아 있을 때만 돕니다(정리 주기 항목 참고). 아래 AI 초안 미리 보기는 이 스위치와 무관하며, 대시보드 모듈이 켜져 있고 읽기 권한이 있으면 보입니다.

- **만들기.** `POST /api/v1/dashboards`가 `expires_in_hours`를 받습니다. 1부터 `modules.dashboards.temporary.maxHours`(기본 168, 일주일)까지의 정수입니다. 답과 목록에 끝나는 시각 `expires_at`이 들어갑니다. `GET /api/v1/dashboards/temporary`는 대시보드를 쓸 수 있는 사람에게 `{"max_hours": …}`를 답하고, 새 대시보드 화면은 이것으로 고르는 칸을 보일지 압니다. 저장해도 끝나는 시각은 그대로이고, `expires_in_hours`가 든 수정은 거절됩니다. 임시를 영구로 바꾸는 길은 없습니다. 남기려면 새 대시보드로 복사해 저장하세요.
- **끝난 뒤.** 삭제된 것과 같이 모든 읽기에서 빠집니다. 대시보드, 범위, 버전, 목록, 내보내기, 그 위의 메모, 저장·삭제가 끝나는 시각이 지난 순간부터 모두 404입니다. 비공개면 만든 사람 것입니다.
- **정리 주기.** dashboards-service가 서비스 안에서 5분마다 한 번 돌며, CronJob은 없습니다. 파드가 여럿이어도 차례는 하나만 갖습니다(PostgreSQL 어드바이저리 락, 가져가는 행도 잠가서 같은 것을 둘이 가져가지 않습니다). 끝난 임시 대시보드를 한 번에 최대 100개 삭제 표시하고, 삭제와 같이 메모와 라이브러리 패널 연결을 지우며, 하나마다 시스템 이름으로 `dashboard.dashboard.expire` 감사 행을 씁니다. 임시로 만들어 끝나는 시각이 지난 것만 건드리고, 끝이 없는 다른 대시보드는 건드리지 않습니다. 감사 저장소가 행을 받지 못하는 동안은 아무것도 하지 않고 다음 차례를 기다립니다. 끝난 대시보드가 쓰던 이름은 그 차례가 지나면 다시 쓸 수 있습니다. 임시 대시보드를 만든 뒤 스위치를 끄면, 시작할 때 아직 지워지지 않은 임시 대시보드가 하나라도 있으면 정리 주기를 그대로 돌려 끝난 것의 이름이 풀리게 하고, 없으면 한 번 물어보고 더 하지 않습니다. 스위치가 켜져 있는 동안 `/api/v1/cluster/features`의 `modules.enabled`에 `dashboards-temporary`가 들어가며, 새 대시보드 설정 화면은 그때만 한도를 묻습니다.
- **AI 초안 미리 보기.** AI가 쓴 대시보드의 승인 카드에서 **미리 보기**를 누르면, 승인하기 전에 초안을 저장되지 않은 대시보드로 엽니다. 카드가 가진 것(그 사람 자신의 승인, 다른 사람 것은 아님)을 읽고, 패널은 그 사람의 권한으로 질의 풀에서 그립니다. 저장도 감사 행도 없고, 이 화면에는 저장·편집·이력·내보내기가 없습니다.

| 값 | 기본 | 뜻 |
|---|---|---|
| `modules.dashboards.temporary.enabled` | false | 켜면 필드·라우트·정리 주기가 생깁니다 |
| `modules.dashboards.temporary.maxHours` | 168 | 임시 대시보드가 이어지는 가장 긴 시간(시간 단위, 1 이상) |

## 파일로 만드는 대시보드

대시보드를 ConfigMap의 파일로 둘 수 있습니다(`modules.dashboards.provisioning`, 기본값 꺼짐, alpha, 설치에서 돌려 보지 않았습니다). dashboards-service가 읽어 파일마다 대시보드 하나를 유지하며, 사람은 바꿀 수 없습니다. 저장·patch·버전 복원은 거절되고(409 `dashboard_provisioned`), 파일이 있는 동안에는 삭제도 거절됩니다. 바꾸려면 복사해서 씁니다.

```yaml
modules:
  dashboards:
    provisioning:
      enabled: true
      reconcileMinutes: 60
      sources:
        - name: platform
          configMaps: [kubeast-dashboards-platform]
        - name: sre
          configMaps: [kubeast-dashboards-sre]
          visibility: team
          teams: [3]
```

- **파일.** 이름을 적은 ConfigMap의 키 가운데 `.dashboard.json`으로 끝나는 것이 대시보드 문서 하나입니다. `GET /api/v1/dashboards/{id}` 답 전체가 아니라 그 답의 `dashboard` 안쪽이며 `metadata.id`와 `metadata.version`은 무시합니다. 다른 키는 무시합니다. 파일은 최대 1 MiB, JSON 값 100 000개까지이고 64비트 float를 넘는 수는 받지 않으며, 소스마다 처음 200개(ConfigMap 순서, 그다음 이름 순)까지이고 나머지는 실패로 세며, 항목이 1 000개를 넘는 폴더는 읽지 않습니다. 차트는 ConfigMap마다 따로 마운트하고 없는 것은 빈 폴더가 됩니다.
- **누가 보는가.** `visibility`는 `shared`(기본) 또는 `teams`(Teams의 id)를 함께 적는 `team`입니다. 팀이 없는 소스는 읽지 않습니다. 이 ConfigMap을 쓸 수 있는 사람은 소스의 visibility가 가리키는 모두에게 대시보드를 낼 수 있습니다. 모든 클러스터(`*`) 파일은 `*` 대시보드를 읽는 모두가 보므로 글에 다른 클러스터 이름을 적지 마십시오.
- **같은 대시보드.** 소스·폴더·이름으로 정합니다. 한 소스에서 폴더와 이름이 같은 파일이 둘이면 앞의 것이 남고 뒤의 것은 실패합니다. 소스 이름을 바꾸면 새 대시보드가 생기고 옛것은 지워진 것으로 봅니다.
- **라이브러리 패널·변수 연결**은 `uid`(없으면 `id`)로 적고, `shared`이며 파일의 클러스터나 모든 클러스터의 것이어야 합니다.
- **언제 읽나.** 시작할 때, 5분 뒤 다시, 마운트한 폴더가 바뀔 때(kubelet이 ConfigMap 변경을 보이기까지 약 1분), 그리고 `reconcileMinutes`마다(0이면 주기 없음, 그 밖에는 10 이상). dashboards-service 파드마다 따로 읽고, 쓸 때는 행을 잠가 두 파드가 같은 파일을 읽어도 한 번만 씁니다. 파일 하나의 실패는 그 파일만 실패합니다. 데이터베이스가 3초 안에 받지 못한 파일은 "not done in time"으로 남고 뒤의 파일은 반영되며, 그 소스는 세 번까지 다시 읽은 뒤 다음 파일 변경 · `reconcileMinutes` · 다시 읽기를 기다립니다. 그런 파일이 셋 나올 때마다 데이터베이스에 가벼운 질의를 하나 보내고, 1초 안에 답이 없으면 그 소스는 거기서 멈춥니다. 사람의 큰 요청 뒤에서 30초를 기다린 파일이 있어도 멈춥니다. 멈춘 소스는 끝까지 읽을 때까지 30초에서 5분 간격으로 다시 읽습니다. 늦은 파일이나 어느 대시보드인지 알 수 없는 파일(문서 하나가 아니거나 이름·폴더가 규칙에 안 맞음)이 있거나, 파일이 200개를 넘거나, 읽지 못하는 파일·폴더가 있는 동안에는 그 소스의 어느 대시보드도 missing으로 표시하지 않습니다. 이때 소스 상태가 `"complete": false`이며, 그 파일이 반영되거나 고쳐지거나 넘치는 파일을 빼야 다시 표시합니다. 서비스의 env `DASHBOARD_PROVISIONING_WATCH=off`(차트는 정하지 않음)면 폴더를 감시하지 않습니다.
- **사라진 파일**은 대시보드에 missing 표시를 남기고(모든 파일을 읽은 훑기만), 사람이 지울 때까지 남습니다. 클러스터의 대시보드를 바꿀 수 있는 사람이 shared를 지우고, `admin.dashboards.provisioning`을 가진 사람은 자신이 속하지 않은 팀의 team 대시보드도 지울 수 있습니다(그 클러스터의 `resource.dashboard.write`도 필요하며, 목록에는 안 보이므로 id는 `dashboard.dashboard.provision_missing` 감사 행에서 봅니다). 이렇게 지운 대시보드는 파일이 돌아오면 다시 생깁니다. 지우지 않은 대시보드는 파일이 돌아오면 표시가 풀리고 감사에 `found`로 남습니다(파일이 바뀌어 돌아오면 `updated`).
- **화면**: 파일에서 온 대시보드는 "<source> 파일이 관리"(파일이 사라지면 "원본 파일이 없습니다")를 보입니다. 편집 · Unlock · 빠른 고치기 · 복원이 없고, 주석은 다른 대시보드처럼 쓰며, **사본으로 저장**이 본인의 private 대시보드를 만듭니다(잠금 없음, 이름이 있으면 `-2`). 삭제는 파일이 사라진 뒤 전체 편집 창에만 있습니다. "대시보드에 추가" · "대시보드로 복사" 목록에는 나오지 않습니다. `admin.dashboards.provisioning`이 있으면 Dashboards 화면에 **Provisioned files** 탭이 있어 소스마다 마지막 읽기를 보여 주고 **파일 다시 읽기**를 합니다(저절로 새로고침하지 않음). Export 창의 **Export as ConfigMap**은 파일로 관리할 ConfigMap을 내려받습니다. AI는 이런 대시보드를 바꾸는 승인 카드를 만들지 않고 파일을 고치거나 사본을 저장하라고 답합니다. 사본에서 본인이 읽을 수 없는 연결 변수는 사본 자체의 변수가 되고, 전에 탭에 남긴 변경도 사본에 담깁니다. **Export as ConfigMap**은 가져온 Grafana JSON(`source.raw`)을 빼며, 변수 값과 패널 글은 적힌 그대로 평문으로 들어갑니다.
- **상태와 다시 읽기.** `GET /api/v1/dashboards/provisioning/status`는 답하는 파드의 마지막 훑기를 소스마다 보여 주고(파일, unchanged, created, updated, restored, missing, ignored, 실패한 파일 수, 이유가 있는 처음 50개, 그리고 모든 파일을 확인하지 못해 missing을 표시하지 않았으면 false인 `complete`), `POST /api/v1/dashboards/provisioning/reload`는 지금 읽습니다(200, 20초를 넘기면 202). 둘 다 `admin.dashboards.provisioning`이 필요하고 꺼져 있으면 404입니다. 이유가 "not done in time, waits for the next change, timer or reload"인 파일은 그때까지 저절로 다시 읽지 않습니다. 데이터베이스가 나아지면 다시 읽기를 부르십시오. 파드 하나에서 부르면 충분하며, 다른 파드의 상태는 그 파드가 다음에 읽을 때 바뀝니다.
- **감사.** [감사 로그 계획](audit-log-plan.md) §5-2의 `dashboard.dashboard.provision`, `.provision_missing`.
- **이 판의 한계.** 대시보드가 쓰는 라이브러리 패널도 소유자가 private으로 낮출 수 있습니다. 그러면 파일 대시보드의 그 패널이 비어 보이고, 다시 공유하거나 파일에서 연결을 뺄 때까지 훑기가 그 파일을 실패로 셉니다. 롤아웃 중 소스 설정을 바꾸면 옛 파드와 새 파드가 다른 설정을 읽어, 그동안 지운 대시보드를 옛 파드의 뒤 훑기가 되살릴 수 있습니다. `reconcileMinutes: 0`이면 실패한 훑기는 다음 파일 변경이나 다시 읽기까지 남습니다. 설정은 차트에만 있습니다(Compose에는 없습니다).

## 라이브러리 패널

라이브러리 패널은 Grafana처럼 한 번 만들어 두고 여러 대시보드가 함께 쓰는 패널입니다. 하나를 고치면 쓰는 대시보드 모두에서 바뀌고, 사용 개수가 표시됩니다.

- **만들기**: 패널 편집기의 Library panel에서 Save as library panel을 눌러 이름, 폴더, 범위, 공개 범위를 정합니다. 대시보드의 그 패널은 라이브러리 패널로 이어진 링크가 됩니다. **쓰기**: 대시보드 편집기에서 Add library panel을 눌러 찾고 Use here를 누릅니다. 라이브러리 패널은 대시보드처럼 읽힙니다. 만든 사람만 보는 비공개나 공유, 클러스터 한정 여부가 있고, 이름·폴더·uid·클러스터·공개 범위는 만든 사람만 바꿉니다.
- **대시보드가 저장하는 것**은 링크 패널의 링크, 반복, 표시 규칙뿐입니다. 내용은 대시보드를 읽을 때 라이브러리 패널에서 채워지며, 한 대시보드의 연결된 패널 전부를 한 번에 읽으므로 몇 개를 연결했든 한 번만 읽습니다. 내보내기와 버전에는 읽은 그대로의 내용이 담깁니다.
- **고치기**: 연결된 패널을 고친 뒤 Save changes to the library panel을 누릅니다. 확인 창이 몇 개 대시보드가 바뀌는지 알려 줍니다. 연결된 패널의 내용이 다른 채로 대시보드를 저장하면 링크를 먼저 끊지 않는 한 400으로 거절되므로, 실수로 다른 대시보드까지 바뀌지 않습니다. 라이브러리 패널의 옛 읽기로 보낸 저장은 409로 거절됩니다. 편집기는 패널을 연 때의 버전으로 저장하고 409를 알리며, 다른 사람의 변경 위에 덮어쓰지 않습니다. 라이브러리 패널을 고치거나 지우려면 그 클러스터에서 읽을 수도 있어야 합니다. 쓰기만 되고 읽기가 안 되는 사람은 403을 받습니다.
- **내용을 보는 사람**: 연결된 패널의 내용은 그 라이브러리 패널을 읽을 수 있는 사람(공유 또는 본인 것, 그 클러스터의 읽기 권한)에게만 채우고, 다른 사람에게는 내용 없이 missing으로 보입니다. 대시보드는 자기 클러스터나 모든 클러스터의 라이브러리 패널만 링크합니다. 읽기는 라이브러리 패널 내용을 모두 합쳐 1 MiB에서 2 KiB를 뺀 크기까지만 채우며(패널마다 링크 수만큼 셉니다). 또 대시보드와 채운 내용을 합친 JSON 값이 100,000개 이하일 때만 채웁니다. 어느 쪽이든 넘는 패널은 링크만 남기고 `tooLarge`로 표시하며, 그 한도를 넘기는 링크를 더하는 저장은 400으로 거절됩니다(버전 되돌리기는 거절하지 않고, 넘는 패널은 `tooLarge`로 읽힙니다). `tooLarge` 패널의 링크만 끊는 JSON Patch도 패널이 비게 되므로 400으로 거절합니다. 연결된 라이브러리 패널을 읽을 수 없는 사람은 읽은 그대로의 링크만 저장하거나 연결을 끊습니다. 그 링크에 자기 내용을 담으면 라이브러리 패널에 대해 아무것도 알리지 않고 거절합니다. 편집기는 연결된 패널을 링크만으로 저장합니다. JSON Patch는 읽은 문서에 적용하므로 링크를 끊어도 내용이 남고, 크기는 저장될 꼴(링크만)로 잽니다. `tooLarge`이거나 missing인 패널은 대시보드에서 그 사실을 문장으로 알리며, 편집기에서 그 내용 위에 저장하지 않습니다. 대시보드를 다른 클러스터로 옮기는 저장과 가져오기도 같은 클러스터 규칙을 따릅니다. 가져오기에서 라이브러리 패널이 다른 클러스터 것이면 사본을 두고 보고서에 적습니다.
- **링크 끊기(Unlink)**는 패널 내용을 대시보드 자신의 패널로 남깁니다. 대시보드가 쓰고 있는 라이브러리 패널의 **삭제**는 409와 사용 개수로 거절되며, 먼저 링크를 끊거나 그 대시보드를 지워야 합니다. 라이브러리 패널을 더는 읽을 수 없으면(지워졌거나 더는 공유되지 않음) 연결된 패널은 missing으로 보이고, Unlink하면 패널이 그대로 남습니다.
- **목록**: Dashboards 화면에는 Library panels 탭(`?tab=library`)이 있으며, 읽을 수 있는 라이브러리 패널이 있거나 대시보드를 바꿀 수 있는 사람에게 보입니다. 라이브러리 패널마다 이름·종류·폴더·클러스터·공개 범위·사용 개수·마지막 변경을 이름 검색으로 보여 주고, "쓰는 곳"을 누르면 그 패널을 쓰는 대시보드(읽을 수 있는 것만, 나머지는 개수로)를 펼칩니다.
- **Grafana**: 가져온 패널이 uid로 라이브러리 패널을 가리키고 이 Kubeast에 같은 uid가 있으면 그 라이브러리 패널과 연결됩니다. 없으면 대시보드가 자기 복사본을 지니고, 가져오기 보고서가 그렇게 알립니다(경고이며 거절이 아닙니다). 내보내기는 연결된 패널을 일반 패널로 쓰고 더는 연결되지 않는다고 보고서에 적습니다.
- **AI**는 어느 패널이 라이브러리 패널이고 몇 개 대시보드가 쓰는지 알지만, 이를 위해 질의 값을 읽지 않습니다. 연결된 패널에 대한 AI의 변경은 다른 변경처럼 제안이며, 사람이 라이브러리 패널 변경으로 저장하거나 승인된 카드가 반영합니다.
- **감사**: 라이브러리 패널에는 `dashboard.library_panel.create`, `.update`, `.delete`, 대시보드의 링크에는 `.connect`, `.disconnect` 행이 남으며 후자는 대시보드의 생성, 저장, 가져오기, 삭제가 씁니다. 테이블은 `dash_library_panels`와 `dash_library_panel_uses`(마이그레이션 00047)입니다.

### 종류 갤러리와 다른 대시보드로 복사

- **종류 갤러리**: 패널 편집기의 추천 차트 종류 구역이 화면이 그리는 모든 종류도 보여 줍니다. 자주 쓰는 6개가 먼저 나오고, 전체 종류를 열면 검색과 구역별 종류가 나오며 카드마다 한 줄 설명과 작은 그림이 있습니다. 화살표 키로 카드 사이를 옮기고, Home · End는 처음과 끝으로, Enter나 Space는 고르기, Escape는 검색 지우기입니다. 목록은 콘솔이 그리는 종류에서 나오므로 나중에 더해진 종류도 저절로 보입니다.
- **클러스터가 채울 수 없는 종류**는 빠집니다. 클러스터에 없는 저장소나 원천을 읽는 종류(로그, 트레이스, 알림 목록)는 보이지 않고, 패널이 이미 가진 종류는 남습니다. 종류를 고르는 것은 그리는 모양만 바꾸며 아무것도 읽지 않고, 검색어를 치는 동안에도 읽지 않습니다.
- **다른 대시보드로 복사**: 패널 메뉴의 복사 줄이 창을 열어, 고칠 수 있는 대시보드(쓰기 권한이 있고 네임스페이스로 제한되지 않은 클러스터)를 지금 보는 것을 빼고 보여 줍니다. 목록은 서비스가 답하는 첫 1,000개 가운데 바꿀 수 있는 것을 제목순으로 200개까지 보여 주며 창을 열 때 읽습니다. 검색은 그 목록 안에서 합니다. 복사하고 열기를 누르면 패널이 이 브라우저에 담기고 고른 대시보드가 열립니다. 거기서 편집, 패널 붙여넣기를 누른 뒤 직접 저장하세요. 복사만으로는 아무것도 저장되지 않으며, 저장하면 평소처럼 감사 행이 남습니다. 패널이 쓰는 변수가 다른 대시보드에 없으면 알려 주고, 없는 변수에 거는 반복이나 보임 규칙은 뺍니다.

## Library variables

라이브러리 변수는 여러 대시보드가 함께 쓰도록 한 번만 보관하는 변수 정의입니다. 서비스가 보관하며(`/api/v1/dashboards/library-variables`) 대시보드는 아래 화면이나 JSON에서 연결합니다.

- **보관하는 것**: 이름, 폴더, 클러스터(또는 모든 클러스터 `*`), 공개 범위(private 또는 shared)와 정의입니다. 종류는 query, custom, interval, textbox, constant, switch, cluster, date, group by이며 16 KiB까지입니다. 정의에 담아 보낸 이름 · 값 · 숨김은 버립니다. 대시보드마다 따로 갖는 것입니다.
- **화면**: 대시보드 편집 창의 Variables 탭에서 Library variable 추가를 누르면 이 대시보드가 연결할 수 있는 것(그 클러스터와 모든 클러스터의 것)이 나오고 고른 것이 맨 끝에 붙습니다. 같은 이름이 있으면 새 이름을 묻고, 대시보드에 없는 변수를 읽는 정의는 넣지 않고 알려 줍니다. 변수 자체 양식의 Library variable로 저장은 만들고 바로 연결합니다. 연결된 변수의 종류는 고정이고, 이름과 숨김은 대시보드의 것이며, 정의를 바꾸면 Library variable에 변경 저장(바뀌는 대시보드 수를 알려 줌)으로만 저장되고 대시보드 저장에는 실리지 않습니다. Unlink는 정의를 대시보드의 것으로 남깁니다. 읽을 수 없는 것은 까닭을 보이고 값이 없으며(그 이름을 쓰는 패널은 질의를 보내지 않음) 지우기만 됩니다. Dashboards 화면의 Library variables 탭(`?tab=library-variables`)에 검색 · 쓰는 곳 수 · 쓰는 곳이 있습니다. AI 초안의 미리보기와 승인 카드는 연결된 변수를 표시하고 본인 권한으로 읽은 정의로 그립니다. Dashboards 화면의 Library variables 탭에는 그 변수의 클러스터에 쓰기 권한이 있는 사람에게 삭제가 있습니다(쓰는 대시보드가 있으면 남기고 몇 개인지 알려 줍니다).
- **권한**: 라이브러리 패널과 같습니다. 읽기와 쓰기는 변수의 클러스터에서 `resource.dashboard.read` · `write`를 요구하고, 네임스페이스로 한정한 권한은 바꾸지 못합니다. private은 소유자만 보며, 이름 · 폴더 · uid · 클러스터 · 공개 범위는 소유자만 바꿉니다. shared 변수의 `source`는 저장하는 사람이 읽을 수 있는 저장소여야 합니다. uid는 shared 라이브러리 변수끼리만 겹치지 않으면 됩니다. private끼리는 겹쳐도 되고, 어느 클러스터든 shared가 이미 쓰는 uid의 변수를 shared로 만들면 409 `name_taken`이며 상대 변수에 대해서는 아무것도 알려 주지 않습니다.
- **연결**: 대시보드의 변수를 `{"name", "kind", "libraryVariable": {"id"}}`와 그 대시보드의 `current` · `hide`로 씁니다. 대시보드는 그것만 저장하고, 읽을 때 정의를 채우며 `libraryVariable`에 라이브러리 변수의 `name` · `version` · `uses`가 실립니다. 구역 행의 변수는 연결하지 않고, 대시보드 하나는 20개까지 연결합니다.
- **연결할 수 있는 것**: 저장하는 사람이 읽을 수 있고 대시보드의 클러스터이거나 모든 클러스터인 변수입니다. 팀 · shared 대시보드는 shared 변수만, private 대시보드는 shared이거나 대시보드 소유자의 변수를 씁니다. 질의나 All 값이 읽는 변수는 대시보드에 있어야 합니다(질의가 읽는 것은 위에). 이미 있는 연결은 누가 저장해도 남습니다. 읽을 때 채워지는 것까지 저장 본문의 JSON 값 상한 안이어야 합니다.
- **연결된 변수 바꾸기**: 라이브러리와 다른 정의를 실어 보내는 저장은 거절합니다. 바꿈은 라이브러리 변수에 저장하거나, `libraryVariable`을 지워 사본으로 둡니다. 옛 `version`으로 보낸 저장은 연결만 남기고 보낸 정의는 쓰지 않습니다.
- **채울 수 없을 때**: 변수는 `missing`이고 정의를 갖지 않습니다. 모든 클러스터(`*`) 변수는 대시보드를 읽는 모든 사람에게 채워집니다. 모든 클러스터의 라이브러리 패널과 다른 점으로, 패널은 읽을 수 없는 사람에게 `missing`입니다. 대시보드의 옛 버전은 지금도 그 변수를 연결하고 있거나 읽을 수 있는 사람에게만 그런 변수를 채워 보여 줍니다.
- **쓰는 곳 · 변경 · 삭제**: `/{id}/uses`는 그 사람이 읽을 수 있는 대시보드만 이름을 주고 나머지는 셉니다. 라이브러리 변수를 바꾸면 연결한 모든 대시보드에 반영됩니다. 대시보드를 깨뜨리는 변경(남이 읽는데 private로, 다른 클러스터로, cluster 종류로 또는 그 종류에서, 대시보드에 없는 변수를 읽게)은 409 `in_use`이고, 쓰고 있는 변수의 삭제도 같습니다.
- **내보내기**: 연결된 변수는 보통 변수로 쓰이며 보고에 그렇게 적힙니다.
- **검색**: 지표 이름 검색은 연결된 변수의 질의를 보지 않습니다.
- **감사**: `dashboard.library_variable.create` · `.update` · `.delete` · `.connect` · `.disconnect`이며 질의 · 선택지 · 값은 남기지 않습니다.

## 시간축 메모

메모는 대시보드의 한 시각(또는 시간 범위)에 사람이 남기는 글 한 줄이며, Grafana의 주석처럼 그 대시보드를 읽는 모든 사람에게 보입니다. 메모는 대시보드 문서 안이 아니라 옆의 `dash_annotations` 표(마이그레이션 00048)에 저장되므로, 메모를 더해도 대시보드의 새 버전이 생기지 않습니다.

- **추가와 삭제**: 대시보드 화면의 컨트롤 줄 오른쪽(변수 옆) 메모 단추에 시간 범위 안의 메모 개수가 나옵니다. 누르면 목록이 열리고, 대시보드를 바꿀 수 있는 사람에게는 입력 칸(최대 500자의 글, 시각(기본은 지금), 그리고 시작보다 앞일 수 없는 선택 끝 시각. 끝 시각이 있으면 구간 메모가 되어 띠로 그려집니다)과 메모마다 지우기 단추가 더 보입니다. 지울 때는 확인을 받으며, 대시보드를 쓸 수 있는 사람은 그 대시보드의 어떤 메모든 지울 수 있습니다.
- **어디에 보이나**: 서비스가 메모를 내주지 않거나 읽기를 거절하면 어디에도 보이지 않고, 대시보드를 바꿀 수 없는 사람에게는 범위 안에 메모가 없을 때 보이지 않습니다. 읽기는 대시보드 읽기와 같은 권한을, 추가와 삭제는 대시보드 변경과 같은 권한(그 클러스터의 `resource.dashboard.write`, 네임스페이스로 한정된 권한은 안 됨)을 요구하며, 비공개 대시보드의 메모는 소유자만 봅니다.
- **API**: `GET /api/v1/dashboards/{id}/annotations?from=&to=&limit=`(RFC 3339 시각, 범위와 겹치는 메모를 오래된 것부터, 최대 500개, 빠진 것이 있으면 `more`), 같은 경로에 `POST` `{time, time_end?, text, tags?, panel?}`, `DELETE /api/v1/dashboards/{id}/annotations/{annotation}`. `panel`은 대시보드의 패널 이름이며 없으면 대시보드 전체의 메모입니다. 메모마다 `author_user_id`가 따라옵니다.
- **한도**: 글 500자, 태그 5개(각 30자), 대시보드당 메모 1,000개(넘으면 409 `annotation_limit`), 범위 최대 366일, 시각은 2000년부터 2099년 사이, U+0000 금지. `time_end`가 `time`보다 앞서면 거절합니다.
- **표식**: 프런트엔드는 범위 안의 메모를 롤아웃·이벤트 표식과 같은 모양(초 단위 시각, 종류, 글)의 표식으로 만들며 종류는 `note`입니다. 시계열 패널이 캔버스 층으로 그리고, 한 패널에 붙은 메모는 그 패널의 표식으로만 쓰입니다. 시계열 패널은 대시보드에 `kubeast.annotations`가 있든 없든 다른 주석과 같은 층에 메모를 그리며, 메모 줄과 같은 읽기(요청 한 번)를 씁니다. 그 읽기가 거절되거나 서비스가 메모를 내주지 않으면 아무것도 그리지 않습니다.
- **대시보드를 지우면** 같은 트랜잭션에서 메모도 지워지며, 지워진 대시보드의 메모를 주는 읽기는 없습니다.
- **감사**: `dashboard.annotation.create`, `dashboard.annotation.delete`가 성공과 실패 모두 남습니다. 행에는 메모의 위치, 글의 길이, 태그 개수만 담기고 글은 담기지 않습니다.

### 알림 레인

대시보드는 자기 클러스터의 알림 중 보이는 시간 범위에 열려 있던 것을 보여 줄 수 있습니다. 대시보드가 `ext`의 `kubeast.alertLane`을 `{ "enabled": true }`로 두지 않으면 꺼져 있습니다.

- **보여 주는 것**: 알림 인박스의 알림을 인박스가 주는 상태(발생 중 · 갱신 없음 · 해소)로만 보여 줍니다. 발생 중이 먼저이고, 최대 20행에 빠진 개수를 함께 적습니다. 컨트롤 줄의 알림 단추에 발생 중 개수(없으면 전체 개수)가 나오고, 누르기 전에는 목록이 접혀 있습니다. 각 행은 알림 화면의 그 알림을 열며 "지금 조사"는 거기에 있습니다. 레인이 직접 조사를 시작하지는 않습니다.
- **나오는 곳**: 설치에 알림 인박스가 있고(AI가 켜진 채 `features.alertInvestigation.enabled`) 사용자가 그 클러스터에 `resource.pod.read`를 네임스페이스 제한 없이 가진 경우에만 나옵니다. 처음 읽기가 실패하면 레인 자리에 이유가 담긴 한 줄을 보이고, 이후 읽기가 실패하면 레인은 그대로 두고 그 줄을 옆에 보입니다. 다만 거절(403)이면 처음 읽기가 실패했을 때처럼 레인을 내립니다.
- **읽기**: 대시보드와 클러스터당 인박스 읽기 1번이며, 대시보드를 볼 때 한 번, 그 뒤로는 탭이 보이고, 대시보드의 새로 고침이 일시 정지 없이 돌고, 범위가 아직 움직이거나 끝난 지 1분이 안 된 동안 60초마다 합니다. 어제처럼 지난 단위로 반올림한 상대 범위는 타이머로 읽지 않고, 다음 단위로 넘어갈 때 한 번 다시 읽습니다. Refresh를 누르면 다시 읽습니다. 시간 범위를 바꾸면 읽은 것을 거를 뿐 다시 읽지 않고, 설정이 없는 대시보드는 읽지 않습니다. 자체 감사 행은 없습니다(인박스 읽기는 일반 읽기입니다).

## 빠른 보기, 패널의 필터, 단축키

- 시계열 패널 메뉴에 "빠른 보기" 묶음이 있다: 범례 보이기·숨기기, 시리즈 쌓기, y축 숨기기, 툴팁 숨기기. 보는 사람 몫이라 어디에도(주소·대시보드) 저장되지 않고 화면을 떠나면 사라진다. 남기려면 패널 편집을 쓴다. `D L`은 모든 범례를 한 번에 보이거나 숨긴다.
- One click(시계열·표·막대·파이·상태·트렌드·XY·캔들·히트맵·히스토그램·지오맵·캔버스 패널의 Links 묶음, 문서와 Grafana 링크 JSON의 `oneClick`이며 가져오기가 읽고 내보내기가 되돌려 씁니다): 패널의 데이터 링크 하나에 표시할 수 있고, 둘째는 `/validate`가 그 경로를 이름 대며 문제로 냅니다. 그러면 그래프의 점이나 표의 행(칩, 변수 칸, 버튼, 링크 말고 어디든)을 누를 때 메뉴 없이 그 링크로 갑니다. 링크는 그 점이나 행의 값으로 쓰이고, 메뉴의 링크 항목이 열리는 방식 그대로 열립니다(바깥 주소는 새 탭, 콘솔 경로는 링크 설정대로 같은 탭 또는 새 탭). 범례 줄이나 표 행의 `⋯`와 그 키보드 조작은 모든 항목이 있는 메뉴를 그대로 엽니다. 메뉴가 그리지 않을 링크(dashboards 모듈 꺼짐, 그 클러스터의 Explore 권한 없음, 네임스페이스로 제한된 권한, 허용되지 않는 주소)는 따라가지 않고, 누르면 전처럼 메뉴가 열립니다. 대시보드를 편집하는 중의 클릭도 메뉴가 열리고, 행에서 글자를 선택하며 끝난 클릭은 아무 데도 가지 않습니다. 표 행의 클릭은 링크로 가기 전에 250ms를 기다리므로, 낱말을 고르려는 더블클릭은 아무 데도 가지 않습니다. 그 시간 안의 두 번째 클릭이나 끝났을 때 선택된 글자가 있으면 가지 않습니다. One click은 패널의 데이터 링크에만 있습니다. 대시보드 링크에 있으면 `spec.links[i].oneClick` 문제이고, 가져오기는 그것을 버리고 보고합니다. One click 링크가 여럿인 패널을 가져오면 첫 것만 켜 두고 나머지는 adjusted로 보고합니다. 저장은 다른 패널 수정과 같고(`resource.dashboard.write`, 감사 행 `dashboard.dashboard.update`) 대시보드를 볼 때 읽는 것이 늘지 않습니다.
- 시계열 패널의 범례(표 형태에서는 열 머리, 곧 시리즈 이름이나 값 열을 누르면 행 순서가 바뀐다: 첫 번째는 내림차순, 두 번째는 오름차순, 세 번째는 답의 순서이고, 다른 머리를 누르면 그 머리가 내림차순부터 시작한다. 그 열에 값이 없는 시리즈는 맨 뒤로 가며, 그림과 숨긴 시리즈는 바뀌지 않고 눌러서 바꾼 순서는 어디에도 저장하지 않는다. 패널 옵션에 `legend.sortBy`와 `legend.sortDesc`가 있으면(Grafana에서 가져오면 그대로 남는다) 처음부터 그 순서로 보인다): 시리즈 이름을 누르면 그 시리즈만 남고, 그것만 보일 때 다시 누르면 모두 돌아온다. Ctrl 또는 Cmd를 누른 채 누르거나 색 표시를 누르면 그 시리즈 하나만 보이기·숨기기가 바뀐다. 이름에 포커스를 두고 Enter·Space는 클릭과 같고 Ctrl 또는 Cmd와 Enter는 Ctrl 클릭과 같으며, 이름은 `aria-pressed`가 있는 버튼이다. 시리즈가 9개 이상이면 범례 위의 검색 칸이 이름으로 범례 줄만 걸러 내고(그림은 그대로) "N / M"(보이고 검색에 맞는 시리즈 수 / 전체)을 보여 준다. 이미 받은 답을 그리는 방식만 바꾸므로 읽기는 없고 어디에도 저장하지 않는다(새로 고치면 모두 보인다). 일부가 숨겨져 있는 동안 떠 있는 채팅에는 보이는 시리즈 수와 전체만 알리고 이름이나 값은 알리지 않는다.
- Trend·XY chart·Candlestick 패널의 범례도 같게 눌린다: 이름을 누르면 그 시리즈만 남고(다시 누르면 모두 돌아옴), Ctrl 또는 Cmd를 누른 채 누르거나 색 표시를 누르면 그 시리즈 하나가 보이기·숨기기로 바뀐다. 이름은 `aria-pressed`가 있는 버튼이고, 숨긴 시리즈는 그림에서 빠지며(축은 남은 시리즈에 맞춘다) 범례 줄은 흐리게 남는다. 항목의 `⋯` 값 메뉴는 그대로다. 시리즈가 9개 이상이면 같은 검색 칸과 "N / M"이 있다. 범례 항목에 마우스를 올리거나 키보드 포커스가 있으면 그 시리즈 말고 나머지가 흐리게 그려지고(이 패널들과 시계열 패널 모두), 벗어나면 되돌아온다. 범례는 시리즈 하나일 때도 그려지고, 읽기는 없고 어디에도 저장하지 않으며, 떠 있는 채팅에는 보이는 시리즈 수와 전체만 알린다.
- 막대 차트·파이·히스토그램 패널의 범례도 같게 눌리고, 범례에서 숨긴 시리즈(조각, 구간의 시리즈)는 그리기 입력에서 빠진다. 쌓기, 비율, 축은 남은 시리즈로 다시 계산하고(히스토그램은 구간 경계를 모든 시리즈로 두고 막대 높이만 남은 시리즈에 맞춘다) 그 항목은 `aria-pressed` false로 흐리게 남는다. 색 표시는 단추라서 키보드로도 닿는다. 떠 있는 채팅에는 시계열처럼 보이는 시리즈 수와 전체를 알린다. 재정의로 그림에서 숨긴 시리즈(`custom.hideFrom.viz`)는 흐리고 `aria-disabled`이며 눌러도 변하지 않고, "모두 보임" 판단은 범례 줄만으로 한다. 포인터나 키보드 포커스가 있는 항목은 나머지를 흐리게 그린다. 히스토그램·캔들스틱의 범례는 링크나 메뉴가 없어도 그려지고, 시리즈 하나짜리 범례도 그려진다(Grafana의 Visibility 스위치 하나로만 정해진다). `P L`과 `D L`은 범례가 있는 모든 종류(시계열·막대 차트·파이·히스토그램·트렌드·XY 차트·캔들스틱·state timeline·status history)의 범례를 보이거나 숨긴다(쌓기·축·툴팁 토글은 시계열만).
- 범례 옵션은 범례를 그리는 모든 패널에서 같게 읽는다: `legend.calcs`(계산마다 값 열, 열 머리를 누르면 행 정렬, 파이는 빼고 파이의 범례 값은 `legend.values`의 Value와 Percent), `legend.displayMode`(`table` 또는 목록), `legend.placement`(`bottom` 또는 `right`, 파이는 따로 정하지 않으면 오른쪽), `legend.sortBy`·`legend.sortDesc`(머리를 누르기 전의 순서), `legend.width`(오른쪽 범례의 px 숫자, 또는 `max(200px, 20%)` 같은 CSS 너비 — 숫자, 단위, `min`·`max`·`clamp`·`calc`로만 쓴 것), 그리고 Kubeast 고유의 `legend.limit`(보이는 행 수, 그 밖은 "모두 보기" 버튼, 검색 개수는 필터가 남긴 모든 행을 센다)와 `legend.overflow`(`wrap`이면 긴 이름을 줄바꿈하고 아니면 "…"로 끝낸다). 범례 필터 칸(시리즈 9개 이상)은 이름, 레이블 값, 레이블 이름에 맞고 `key=value`(값은 따옴표가 있어도 없어도)는 그 레이블을 가지고 값에 그 글이 든 항목, 또는 이름에 글 전체가 든 항목에 맞는다. 값은 답이 바뀔 때 계산하고 포인터가 칸을 옮길 때마다 다시 계산하지 않는다.
- 필터를 받는 패널은 머리에 개수가 나온다: 패널 글이 이름으로 부른 변수 + 그 패널에 보내는 ad hoc 필터. 올려 보면 무엇인지 나온다. 패널은 보는 사람 몫으로(메뉴) 또는 모두에게(패널 편집기 옵션의 "Ad hoc 필터" 칸, 패널 `ext`의 `adhoc.exclude: true`로 저장) ad hoc 필터에서 뺄 수 있다.
- 질의 변수의 선택지는 서버가 200개에서 자른다. 그러면 선택기가 "앞의 N개만 보입니다"라고 알리고 손으로 입력한 값을 받으며, 자른 목록 위에서 custom all value 없는 All을 고르면 그 변수를 쓰는 패널 이름과 함께 패널 위에 알린다(All은 앞의 값들만 뜻하니 나머지를 덮으려면 `.*` 같은 custom all value를 넣는다). 질의는 바꾸지 않는다.
- 선택지가 150개를 넘는 선택기는 보이는 행만 그리고, 다중 선택기에는 보이는(걸러진) 값의 "모두 선택"과 "선택 해제"가 있다. ad hoc 변수의 레이블·값 칸은 포커스할 때 클러스터의 기본 메트릭 저장소에서 이름과 값을 제안하고(레이블마다 한 번 읽음), 칩을 눌러 고쳐 그 자리에 저장한다.
- ad hoc 변수 옆에는 그 필터가 닿는 패널 수가 나온다. 어떤 패널도 부르지 않고 다른 변수의 바탕도 아닌 변수는 버튼 하나 밑으로 접힌다.
- 대시보드를 바꿀 수 있는 사람은 패널 메뉴에서 "Quick view"와 따로 "Quick edit (저장됨)" 묶음을 쓴다(저장하는 동작이라 나눔. 편집 모드·미리보기·크게 보기 창, 텍스트 패널과 자기 경로를 읽는 목록에서는 없음): 패널의 단위, min · max, 임계값 숫자, 패널 편집기의 범례·툴팁 칸, 프리셋(패널 편집기의 Style presets로 이 브라우저에 저장한 같은 종류의 모양)을 작은 창에서 바꾼다. 값은 패널 편집기와 같은 규칙으로 검사하고, 입력하는 대로 그 패널만 새 읽기 없이 다시 그리며, 저장은 패널 편집기와 같은 저장(같은 감사 행)으로 대시보드의 새 버전을 쓴다. 저장 뒤에는 편집 모드 저장처럼 대시보드를 다시 읽는다. 바꿀 수 없는 사람에게는 항목이 보이지 않는다. Library panel은 항목이 이유와 함께 꺼져 있다(한 대시보드의 변경이 다른 대시보드에 번지므로 라이브러리에서 편집). 그 사이 누가 대시보드를 저장했으면 덮어쓰지 않고, 다시 읽어 내 변경을 새 패널 위에 유지하거나 버리는 단추가 나온다. 유지한 변경은 설정 하나씩(범례 옵션, 툴팁 옵션, 임계값 단계 하나) 새 패널 위에 얹으므로 다른 사람이 다른 곳에 저장한 것은 그대로 남고, 둘 다 바꾼 설정은 그 사람의 값을 두고 창에 이름을 알린다. 프리셋은 패널 편집기의 Style presets로 이 브라우저에 저장한 것뿐이며, 저장한 것이 없으면 창이 그렇게 알린다.
- 보기 화면 키: `T ←` `T →` 시간 범위 옮기기, `T Z` 넓히기, `D R` 다시 읽기, `D L` 범례 토글, `D K` 키오스크 켜기·끄기, 포인터 아래 패널에 `P E` 편집 · `V` 크게 보기(`P V`는 편집 모드에서 들고 있는 패널 붙여넣기, Grafana의 패널 키와 같음) · `P I` 질의 보기·접기 · `P X` Explore에서 열기 · `P S` 링크 복사 · `P C` 패널 복사 · `P L` 범례 토글(포인터가 없으면 키보드 초점이 있는 패널), `G A` Alerts(메뉴에 Alerts가 있을 때만), `F` 대시보드 목록(`Ctrl+K`, Mac은 `⌘K`는 모든 화면과 같이 콘솔의 [Go to 창](features.md#go-to-창)을 엽니다. 전에는 이 목록의 키였습니다). 앞 키는 1.5초 기다리고 입력칸에서는 무시된다.
- **잘린 목록 찾기(v0.9.0)**: 레이블 값이나 지표를 읽는 질의 변수의 목록을 저장소가 잘랐으면 선택 창이 그렇게 말합니다. 두 글자 이상 치고 400 ms 쉬면 친 낱말로 저장소를 한 번 읽고(낱말 5개, 낱말마다 64자까지, 각각 일반 글자로 맞추며 모두 맞아야 하고 순서는 무관), 맞은 값을 최대 200개 "From the store" 아래에 보입니다. 새 글자를 치거나 창을 닫으면 읽기가 끝나고, 답은 1분 기억합니다. 거절이나 실패(429도)는 칸 안에 쓰며, "맞는 것 없음"으로 말하지 않습니다.
- **Group by와 레이블 이름**: group-by 선택은 저장소의 레이블 이름을 "Labels in the data"로 보입니다(창을 열 때 한 번 읽고 1분 기억하며, 닫으면 끝납니다). 아무것도 고르지 않으면 `by`, `without`, `on`, `ignoring`, `group_left`, `group_right` 목록은 빈 목록으로 쓰고 옆의 쉼표도 뺍니다(`sum by ($group) (up)`은 `sum by () (up)`, 전체를 한 묶음으로). 질의는 보냅니다. 그 자리에 쓰이는 값은 여전히 레이블 이름이어야 합니다.
- **한 ad hoc 필터에 값 여럿**: 연산자 `=|`("is one of")와 `!=|`("is none of")는 값을 20개까지(값마다 256자, 합쳐 4,096자, 넘으면 "At most 20 values in one filter"로 거절) 가집니다. 질의에는 값을 이스케이프해 정규식 하나로 보냅니다. 주소에는 `key|=__gfp__|a|b`로 쓰고, Grafana의 `values`도 그대로 남깁니다. 11보다 낮은 Grafana가 여러 값 필터를 읽는지는 확인하지 못했습니다.
- **변수와 필터 되돌리기**: 단추 하나가 고른 변수와 ad hoc 필터를 대시보드가 저장한 값으로 되돌리며, 브라우저 기록에는 한 단계로 남습니다.
- **시간대(v0.9.0)**: Account > Time zone이 시간대를 정하지 않은 대시보드의 시간대를 정하며, 이 브라우저에 저장하고(`kubeast.timeZone`) 서버로는 보내지 않습니다. 저장을 막는 브라우저는 탭을 닫을 때까지만 들고 그렇게 알립니다. 순서는 주소의 `?tz`, 대시보드가 이름 붙인 시간대(비었거나 `browser`면 보는 사람 것), 이 선택, 브라우저의 시간대입니다. 시간 선택기에는 "My time zone"으로 나옵니다. Grafana도 사용자 설정을 대시보드 설정 뒤에 두지만, 주소의 `?tz`를 맨 앞에 두는 것은 Kubeast의 방식입니다.
- **패널이 비는 이유**: 패널의 답이 이제 보는 사람의 필터를 먼저 봅니다. 레이블 키마다 한 번씩 읽어(키는 최대 8개이며, 첫 키가 아무것도 답하지 않으면 지표 자체를 한 번 더, 저장소가 값 목록을 자른 키 가운데 나열된 값 중 그 필터에 맞는 것이 없는 키는 그 필터만 붙여 한 번 더, 필터가 둘 이상이면 모두 붙여 마지막으로 한 번 더 읽어 셋째 답을 정합니다) 그 지표에 그 레이블이 없다, 그 값을 가진 시리즈가 없다(그 레이블의 값을 함께 보임), 필터는 하나씩은 맞지만 모두 맞는 시리즈는 없다 중 하나를 말합니다. 필터가 이유가 아닐 때만 전처럼 스크레이프 대상을 봅니다. 없는 레이블의 `!=`와 `!~`는 없는 레이블이 빈 값으로 읽히므로 탓하지 않습니다. 떠 있는 채팅에는 답의 이름과 필터의 키만 알립니다.

## 재생 목록과 키오스크

재생 목록은 화면이 대시보드를 차례로 보여 주는 순서 있는 목록입니다. 대시보드 문서 안이 아니라 옆의 `dash_playlists`와 `dash_playlist_items`(마이그레이션 00053)에 저장하므로, 재생 목록을 만들거나 바꿔도 대시보드의 새 버전이 생기지 않습니다.

- **보이는 곳**: Dashboards 화면의 Playlists 탭이며 Library panels 탭 옆에 있습니다. 목록을 읽었고 읽을 수 있는 재생 목록이 있거나, 어느 클러스터에서든 대시보드를 쓸 수 있는 사람에게만 보입니다. 서비스가 재생 목록을 제공하지 않거나 읽기가 실패하면 탭이 없습니다.
- **보는 사람과 바꾸는 사람**: 재생 목록은 라이브러리 패널처럼 클러스터를 가집니다. 읽기는 그 클러스터에서 `resource.dashboard.read`, 쓰기는 `resource.dashboard.write`(네임스페이스로 제한된 권한은 거절)이며, 비공개 재생 목록은 소유자만 봅니다. 이름, 클러스터, 공개 범위는 소유자만 바꾸고, 공유 재생 목록의 다른 작성자는 대시보드와 간격을 바꿉니다.
- **담기는 것**: 이름, 간격(최소 30초, 최대 하루, 기본 60초), 순서대로 최대 50개의 대시보드입니다. 쓰는 사람이 읽을 수 있는 대시보드만 담을 수 있으며, 없는 대시보드와 읽을 수 없는 대시보드는 같은 답을 받습니다. 읽기는 읽는 사람이 읽을 수 없는 대시보드를 빼고 그 수를 알려 주며(`hidden`), 그 뒤 삭제된 대시보드의 수도 알려 줍니다(`gone`). 재생 목록을 저장할 때 저장하는 사람이 읽을 수 없는 대시보드는 있던 자리에 그대로 남고 삭제된 것은 빠지므로, 대시보드를 빼는 것은 그것을 읽을 수 있는 사람만 할 수 있습니다.
- **API**: `GET /api/v1/dashboards/playlists?q=&limit=`, `GET /api/v1/dashboards/playlists/{id}`, `POST`, `PUT`(읽은 `version`을 함께 보내며 다른 버전에서의 저장은 409), `DELETE`입니다. 쓰기는 성공과 실패 모두 행을 남기고, 행에는 설정과 대시보드 id만 있고 제목은 없습니다.
- **재생**: 재생 목록은 `/dashboards/{id}?playlist={playlistId}&kiosk=1`에서 재생됩니다. 재생 목록은 재생을 시작할 때 한 번 읽고, 간격이 지나면 그 사람이 읽을 수 있는 다음 대시보드로 넘어가 끝에서 처음으로 돌아가며, 페이지가 가려져 있는 동안은 넘어가지 않습니다. 각 대시보드는 화면에 나올 때 그 대시보드 자신의 경로로, 그 경로의 검사를 거쳐 읽으므로 재생이 대시보드 사이에 따로 읽는 것은 없습니다.
- **키오스크**: 주소 값 `kiosk=1`(`kiosk`, `kiosk=true`, `kiosk=on`도 같음)은 대시보드 보기 화면을 사이드바, 뒤로 가기, 머리 오른쪽(시간 범위·새로 고침·메뉴) 없이 그립니다. 제목, 범위 줄, 변수 줄은 남습니다. 키오스크는 30초보다 빠르게 새로 고치지 않습니다(10초나 15초로 정한 대시보드, 더 빠를 Auto는 키오스크에서 30초로 돌고 화면이 그렇게 알립니다). 벽 화면은 몇 시간씩 열려 있기 때문이며, 일반 보기의 하한은 10초 그대로입니다. 대시보드 둘레에 그리는 것만 바꾸며, 모듈이 꺼져 있거나 선택한 클러스터에서 `resource.dashboard.read`가 없으면 주소는 값이 없을 때와 똑같이 그려지고, 대시보드 경로가 묻는 검사도 그대로입니다.
- **감사**: `dashboard.playlist.create`, `dashboard.playlist.update`, `dashboard.playlist.delete`.

## Explore

Observability > Explore는 콘솔의 클러스터에 PromQL·LogQL·TraceQL 질의 하나를 돌려 그 질의를 그리는 종류의 패널로 그립니다([패널 종류별 질의](#패널-종류별-질의)). PromQL 질의 · LogQL 지표 질의 · TraceQL 지표 질의는 timeseries, table, stat, gauge, bargauge로, LogQL 로그 질의는 logs로, TraceQL 검색은 트레이스 표로, 트레이스 ID는 traces 패널로 그립니다. 질의 상자는 PromQL과 LogQL의 지표 이름, 라벨 이름과 값, 함수, 키워드를 완성합니다. Enter는 질의를 돌리고 Shift+Enter는 줄을 더합니다. 상자는 콘솔이 필요할 때 불러오는 코드 편집기이고(여덟 줄까지 늘어나며 언어의 키워드·함수·문자열·숫자·연산자에 색을 입힙니다), 키는 도움말에 있습니다. 주소에 질의, 저장소, 종류, 범위가 담기므로 링크로 다시 돌릴 수 있습니다.

대시보드에 넣기는 패널을 기존 대시보드나 새 비공개 대시보드의 맨 위에 넣습니다. 편집기와 같은 만들기·바꾸기 경로로 저장하므로 `resource.dashboard.write`가 필요하고 그 감사 행이 남습니다. 기존 대시보드는 저장 직전에 다시 읽어 그 버전으로 저장합니다.

Explore는 클러스터에 있는 것만 보입니다. 저장소 고르기에는 Prometheus가 있으면 Prometheus가, 로그 저장소와 트레이스 저장소가 있고 사람이 그 클러스터의 `resource.pod.read`를 가졌으면 그 둘이 나오며, 저장소가 하나뿐이면 고르기 칸을 그리지 않습니다. 클러스터에 없거나 사람이 읽을 수 없는 저장소를 가리키는 주소는 아무것도 실행하지 않고 회색 한 줄과 있는 저장소 단추를 보이며, 하나도 없으면 없다고 말합니다. 시간 범위는 보기 화면과 같은 부품(빠른 범위, 직접 쓴 시각, 최근 범위, `tz`로 정하는 시간대)이고 앞으로·뒤로·축소 단추가 붙습니다. AI가 켜져 있고 사람이 `ai.tool.dashboards_assist`를 가졌으면 질의 상자 아래의 고정 질문 둘이 떠 있는 채팅을 질문이 입력칸에 담긴 채로 열고 아무것도 보내지 않으며, `resource.dashboard.write`도 있으면 문장 상자가 편집기의 AI 경로로 질의를 써 주고(실행이 실패하면 고치기도 나옵니다) 누를 때마다 요청 한 번만 보내 질의를 상자에 넣을 뿐 실행도 저장도 하지 않습니다.

### 질의 빌더와 기록

Explore 질의 카드 머리 줄의 이력과 저장한 질의는 누를 때만 열리고, 그 전에는 아무것도 읽지 않습니다. 오른쪽 끝의 Code | Builder 전환(로그 저장소와 트레이스 저장소)은 질의 칸 자리에 빌더가 만드는 질의의 읽기 전용 미리보기를 두고 그 아래에 빌더 줄을 보입니다. 로그 저장소의 빌더는 레이블 줄(레이블 이름, `=` `!=` `=~` `!~` 중 하나, 값)과 줄이 담아야 할 문구(선택), 줄 그대로 또는 줄 수(LogQL은 `count_over_time(… [5m])`, LogsQL은 `| stats count()`)로 스트림 선택자를 씁니다. 레이블 이름은 빌더가 열릴 때 한 번, 레이블 값은 값 칸에 초점이 갈 때 한 번 읽으며, 질의 칸의 자동완성과 같은 1분 캐시를 거치므로 글자를 치는 동안은 읽지 않습니다. 질의가 안 되는 조합은 거절합니다: 저장소가 받지 않는 레이블 이름, 컴파일되지 않는 정규식, 한 레이블이 두 값과 같다는 조건, Loki에서 빈 값을 배제하는 매처가 하나도 없는 선택자. 트레이스 저장소의 빌더는 서비스, 작업 이름, 최소·최대 지속시간, 상태, 속성 조건으로 TraceQL 필터 하나를 씁니다. 서비스·작업 이름·속성·값 목록은 해당 칸에 초점이 갈 때, 목록마다 1분에 최대 한 번, k8s-service의 트레이스 속성 경로로 읽습니다(질의 풀은 이 경로를 내지 않으므로 콘솔의 다른 읽기처럼 사람 권한으로 클러스터를 읽고, 주소에 네임스페이스가 있으면 그 네임스페이스의 경로를 씁니다). 빌더가 쓴 질의는 빌더를 열 때 다시 불러오고 다른 글은 첫 변경 전까지 건드리지 않으며, 첫 변경이 그 글을 대신합니다. 빌더는 바뀔 때마다 미리보기에 질의를 쓰고 실행하지 않으며, Run은 미리보기를 실행합니다. 트레이스 결과의 정렬은 빌더에 없습니다.

Prometheus 빌더는 지표를 고르기 전에 "시작 패턴 고르기"를 보여 줍니다(파드별 CPU·메모리, 요청 속도, 오류 비율, 응답 시간 p95, 컨테이너 재시작). 하나를 고르면 폼과 질의가 채워집니다. rate(`rate`, `irate`, `increase`), 집계(`sum`, `avg` 등), `_over_time` 계열 연산은 카드에서 같은 계열의 다른 연산으로 그 자리에서 바꿀 수 있고, 범위와 묶는 레이블은 그대로 둡니다. Explain을 켜면 문장마다 "미리 읽기" 버튼이 있어 그 단계까지의 질의를 즉시 질의로 한 번 읽고 시리즈 수와 첫 값을 보여 줍니다. 버튼을 누르기 전에는 아무것도 읽지 않으며, 읽을 때마다 패널의 읽기 횟수 한도에 들어갑니다. Explore의 "미리 만든 질의" 메뉴는 Metrics·Logs·Traces에서 예시 질의를 담고, Metrics와 Logs에서 하나를 고르면 실행하지 않고 질의 칸에 씁니다.

기록은 Enter 또는 Ctrl/Cmd+Enter로 돌린 질의와 별표 단 질의를 이 브라우저의 로컬 저장소에 클러스터·저장소·저장소 이름별로 남깁니다. 클러스터·저장소마다 최근 30개, 별표 50개, 질의당 4 000자까지입니다. 서버, 대시보드, AI 도움으로는 보내지 않으며, AI 도움은 버튼을 누를 때 질의 칸의 글만 읽습니다. 기록과 별표는 여기서 입력하거나 복사한 다른 것(최근 시간 범위, 복사한 스타일과 패널, 스타일 프리셋, 저장한 trace funnel, 저장한 프로파일 필터)과 마찬가지로 로그인한 사람별로 남깁니다. 로그아웃해도 브라우저 저장소에는 남고, 화면은 같은 사람에게만 보여 줍니다. 이 버전의 이전 빌드가 사람 표시 없이 남긴 값은 지웁니다.

질의 칸은 입력을 멈추고 300 ms 뒤 브라우저에서 질의를 확인하며, 이를 위해 서버로 보내는 것은 없습니다. PromQL·LogQL·TraceQL은 Apache-2.0 lezer 파서로 해석하고(처음 필요할 때 받으므로 첫 화면에는 들어 있지 않습니다), 해석되지 않는 곳에 밑줄을 긋고 첫 곳을 칸 아래에 말하며, 대시보드 변수는 확인에서 뺍니다. LogsQL은 여기서 쓸 파서가 없어 괄호와 따옴표 짝만 봅니다. 실행 단추는 확인 결과와 상관없이 눌리고, 기준은 서버 응답입니다. PromQL과 LogQL은 캐럿이 든 함수의 인자를 보여 주고, TraceQL은 고유 필드·범위·연산자와 status·kind·duration 값을 텍스트로 완성하고, 트레이스 저장소가 가진 속성 이름(`span.`·`resource.` 뒤, 또는 Alt+Down으로 목록을 열면 둘 다)과 값(연산자 뒤, `span.`·`resource.` 속성과 `name`)을 빌더 목록과 같은 1분 캐시로 더하며(기본 트레이스 저장소만, 읽기가 실패하면 텍스트 목록을 그대로 둠), 패널 질의에 대한 AI 제안이 해석되지 않으면 거절하고, 결과가 0행인데 질의가 해석되지 않으면 그렇게 말합니다. 도움말 팝오버가 저장소별 문법을 한 줄로 알려 줍니다. 비교 연산자·`offset`·`topk(` 뒤에 오는 대시보드 변수는 확인할 때 숫자나 기간으로 읽습니다.

### 저장한 질의

Explore 질의 칸 아래의 질의 저장과 저장한 질의는 검색을 서버에 보관합니다(API는 [저장 보기와 저장 검색](#저장-보기와-저장-검색) 참고). 저장한 질의는 누르기 전에는 아무것도 읽지 않고, 누르면 콘솔의 클러스터와 화면의 신호에 해당하는 질의를 한 쪽만 읽습니다. 질의 저장은 그 클러스터에서 `resource.dashboard.write`를 가지고 권한이 네임스페이스로 한정되지 않은 사람에게만, 칸에 질의가 있을 때만 나타납니다. 저장하는 것은 클러스터, 신호, 1자에서 100자의 이름, 볼 수 있는 사람(본인만, 또는 그 클러스터의 대시보드를 읽을 수 있는 모두), 그리고 화면이 주소에 쓰는 상태(저장소와 그 이름, 칸의 질의, 종류, 범위, 유효한 네임스페이스 하나)입니다. 그 클러스터의 대시보드를 읽을 수 없거나 권한이 네임스페이스 0개로 한정된 사람에게는 두 단추가 모두 보이지 않습니다. 저장은 쓰기 한 번이고 `dashboard.saved_view.create` 감사 행 하나를 남깁니다. 행에는 이름, 신호, 클러스터, 공개 범위, 상태의 크기가 담기고 상태는 담기지 않습니다. 질의를 열면 한 번 읽어 같은 화면의 주소에 상태를 쓰고, 화면은 링크처럼 그것을 실행합니다. 삭제(확인을 위해 두 번 누름)는 만든 사람에게만 보이며 `dashboard.saved_view.delete` 행을 남깁니다. 이 기능은 AI로 아무것도 보내지 않습니다.

### 로그 보기

로그 패널은 질의가 읽은 줄(최신 1 000줄까지)을 그리고, 그 줄들만 브라우저에서 다룹니다.

- **볼륨 막대**는 줄을 패널의 시간 범위 48구간으로 세어 수준(오류, 경고, 그 밖)별 색으로 칠합니다. 막대 위로 끌면 대시보드 시간 범위가 그 구간으로 좁혀지며, 이는 화면의 읽기 한 번입니다. 저장소가 범위 밖 시각으로 적은 줄은 그리지 않습니다. 저장소가 한도에서 목록을 잘랐으면 가진 가장 옛 줄보다 앞 구간은 읽지 않은 구간으로 빗금을 치고, 막대가 센 줄 수를 한 줄로 알립니다.
- **수준 밀도**는 오류, 경고, 그 밖의 줄 수를 보입니다. 누르면 그 수준만 남고, 한 번 더 누르면 풀립니다.
- **거르기**는 줄들이 서로 다른 네임스페이스, 파드, 컨테이너, 서비스, 수준을 값마다 개수와 함께 보입니다. 값을 골라 남기거나 뺍니다. 줄들이 서로 다르지 않은 필드는 나오지 않습니다.
- **줄 서랍**: 줄의 정보 버튼을 누르면 개요, 필드(레이블과 JSON 줄의 키), 들여쓴 JSON이 열립니다. 필드마다 그 값의 줄만 남기거나 빼거나 복사할 수 있습니다. Esc는 서랍을 닫고 위아래 키는 앞뒤 줄로 옮깁니다. 서랍을 여는 것은 읽지 않습니다.
- 서랍의 **앞뒤 줄**은 누를 때마다 한 번 읽습니다. 그 줄의 파드와 컨테이너만, 양쪽 30초, 최대 200줄을 읽고 양쪽 10줄씩 보입니다.
- **실시간 보기**는 그 파드의 콘솔 실시간 로그(파드 서랍 Logs 탭과 같은 스트림, 계정별·서버별 상한도 같음)를 열고 마지막 500줄만 둡니다. 누를 때만 열리고 멈춤, 패널 닫기, 페이지 이동 때 닫힙니다. 상한에 걸리면 그 이유를 말하고 열지 않습니다.
- **패턴**(패널에 클러스터가 있고, 첫 로그 질의가 Loki 스트림 선택자로 시작하거나(VictoriaLogs 클러스터면 그 질의의 첫 파이프 앞 필터 부분이 있으며), 이름 붙은 원천이 아닐 때)은 열 때 한 번 k8s-service의 `/logsearch/patterns`로 그 선택자의 로그 패턴을 읽습니다(줄이 모두 한 네임스페이스면 그 네임스페이스 경로. 네임스페이스로 한정된 권한은 그 경우에만 단추가 보입니다). Loki의 pattern ingester가 꺼져 있으면(`pattern_ingester.enabled`) 그렇다고 말하고 목록을 그리지 않습니다. 서버가 자른 목록은 전체 패턴 수를 함께 말합니다. 줄이 모두 한 네임스페이스에서 온 경우 패턴 아래 "Show lines"를 누르면 그 패턴의 줄을 누를 때마다 한 번 읽습니다(최신 100줄까지, 패널의 스트림 선택자에 패턴을 정규식 줄 필터로 붙여 로그 질의 길로 읽으므로 다른 로그 읽기처럼 권한 확인 · 분당 한도 · 감사 행이 적용됩니다. 맞춤은 Loki에서는 포함 검색이고(토큰화 패턴은 공백이 다를 수 있어서) VictoriaLogs에서는 줄 전체 일치이며, 저장소가 자른 패턴은 앞부분으로 찾고, 4096바이트를 넘는 질의는 보내지 않고 누르면 이유를 말합니다). 그 옆의 "View all in Explore"는 같은 질의(패널의 클러스터 · 네임스페이스 · 패널 범위)로 Explore를 열어 처음 100줄 너머까지 읽게 하는 링크입니다. 보일 때는 아무것도 읽지 않으며, 질의가 4096바이트를 넘으면 링크를 두지 않습니다. VictoriaLogs에서는 질의 상자와 로그 빌더의 로그 라벨 값 목록이, 잘리지 않은 전체 목록에서 저장소 답이 모든 값의 줄 수를 줄 때 값마다 줄 수를 보입니다. Loki의 라벨 값 답에는 줄 수가 없어 보이지 않습니다. Loki 로그 빌더에는 "Estimate size" 버튼이 있어 만든 질의의 크기를 범위 기준으로 인덱스에서 누를 때마다 한 번 읽고(줄은 읽지 않음), 저장소가 지원하지 않으면 버튼을 숨깁니다. 실시간 tail은 상자가 맨 끝에 있을 때만 새 줄을 따라가고, 사람이 위로 스크롤하거나 키·터치를 하면 멈추고(상자 스스로의 스크롤은 멈추지 않음), 그동안 보이는 줄은 그대로 두고 새 줄은 따로 쌓았다가 "최신 줄 따라가기"(또는 다시 맨 끝으로 스크롤)로 보여 주며 다시 시작합니다. 로그가 끝났거나 스트림이 닫힌 tail에는 "Follow again"이 나옵니다. 보이던 줄은 남고, 새 줄을 한 번의 요청으로 500줄까지 읽으며, 새 스트림이 보이던 줄을 다시 보내지 않으면 빠진 줄이 있을 수 있다고 알립니다.
- **필드 출처** (Loki 3.x 한정): 줄 서랍의 Fields 탭이 각 필드를 Loki가 어디서 얻었는지 Label(스트림 라벨) · Metadata(구조화 메타데이터) · Parsed(질의의 파서 단계가 뽑은 값)로 표시한다. 로그 패널의 로그 읽기(LogQL 질의 길, 구조 검색은 아님)가 `sources=true`로 요청하면 같은 읽기에 `X-Loki-Response-Encoding-Flags: categorize-labels` 헤더를 실어 보내며(추가 요청 없음, 값 없는 작은 출처 표 하나가 답에 실린다), 콘솔의 행(namespace · pod · container · service · 트레이스 ID)은 라벨 · 구조화 메타데이터 · parsed를 합쳐 읽으므로 배지 유무와 상관없이 같고, 답의 `encodingFlags`에 `categorize-labels`가 있을 때만 배지가 보인다. JSON 행은 질의의 파서가 그 키를 뽑았으면 Parsed로 표시하고, 두 출처에 있는 키는 표시하지 않는다. 옛 Loki · VictoriaLogs · AI의 읽기(요청하지 않음)는 지금처럼 배지 없이 줄만 준다. 배지 글은 번역하지 않는다.
- **긴 목록**: 높이가 같은 줄이 120개를 넘으면 보이는 줄만 그리고, 줄바꿈 줄은 100줄씩 페이지로 나눕니다. 둘 다 이미 가진 줄 중 무엇을 그릴지만 고릅니다.

스스로 읽는 것은 없습니다. 볼륨, 밀도, 거르기, 서랍, 창, 페이지는 이미 가진 줄을 쓰고, 앞뒤 줄, 실시간 보기, 패턴은 누를 때 한 번씩 읽습니다. J와 K는 그대로 줄을 옮기고 Enter는 표시된 줄의 서랍을 엽니다.

- **고정(v0.9.0)**: 패널의 값(레이블 `level`, `namespace`, `pod`, `container`, `service`)이나 레이블 전체를 "나만" 또는 "이 클러스터를 보는 모두에게" 고정할 수 있습니다. 필터 목록은 이 다섯 레이블에만 고정 단추를 두며, JSON 줄의 필드(`json.…`)에는 고정 단추가 없습니다. 고정한 것은 "Pinned" 묶음으로 맨 앞에 나옵니다. 고정 묶음은 그 클러스터의 저장 보기(제목 `log-pins:private` 또는 `log-pins:shared`, 신호 logs)라 마이그레이션이 없고, 필터 목록을 열 때 한 번 읽어 1분 기억합니다. 묶음마다 최대 50개, 필드는 128자, 값은 256자입니다. 공유 고정은 이 클러스터의 대시보드를 보는 모두에게 보이고 만든 사람만 풀 수 있습니다(다른 사람은 403 `owner_only`). 고정 목록을 못 읽으면 이유를 말합니다.

## 신호별 화면

Observability에는 클러스터에 원천이 있는 신호마다 줄이 하나씩 더 있습니다. Metrics(`/metrics`, Prometheus), Logs(`/logs`, 로그 저장소, `resource.pod.read` 필요), Traces(`/traces`, 트레이스 저장소, `resource.pod.read` 필요), Profiles(`/profiles`, 프로파일 저장소, `resource.pod.read` 필요)입니다. 클러스터의 원천을 아직 모르는 동안은 줄을 그리지 않고, 원천이 없는 신호의 주소를 직접 열면 회색 한 줄만 그립니다. Metrics·Logs·Traces는 그 신호의 저장소에 묶은 Explore라서 같은 경로와 한도로 읽고 떠 있는 채팅에도 같은 화면으로 알립니다. Metrics는 `?from=&to=&namespace=`(Monitoring에서 오는 링크)도 받습니다. 네임스페이스는 칩으로 보이고 그 네임스페이스의 시작 질의가 상자에 들어가며, 고쳐서 실행하면 됩니다. 트레이스 저장소가 TraceQL metrics를 답하면(Tempo, Jaeger 아님) Traces에 단추 여섯이 있어 묶음 질의 하나를 상자에 넣고 실행합니다. `event.exception.type`별 예외, `span.server.address`별 client 호출의 비율·오류율·p95, 목적지(OpenTelemetry `messaging.destination.name`)별 메시징 스팬의 비율·p95(Messaging, Messaging p95)입니다. 단추나 Run을 누르기 전에는 아무것도 읽지 않습니다.

### 드릴다운과 RED

각 신호 화면의 질의 아래에 "드릴다운" 한 줄이 닫힌 채 있고, 누르기 전에는 아무것도 읽지 않습니다. 지표 화면에서 열면 지표 하나(이름 또는 이름과 매처, 주소에서 가져오거나 직접 입력)를 라벨마다 나눠 보여 주고 이름이 비슷한 지표를 나열합니다. 로그 화면에서 열면 스트림 선택자를 라벨마다 줄 수로 나눕니다. 각각 작은 패널이며 화면에 보일 때만 읽습니다. 한 화면의 읽기는 이름 읽기를 포함해 24개 이하이고, 나눠 보기는 큰 시리즈 10개만 그립니다(VictoriaLogs는 저장소가 준 것 중 가장 큰 10개를 화면에서 고릅니다). 지표 이름이 아닌 질의, 라벨 없는 선택자, 클러스터에 없는 저장소는 패널 대신 회색 한 줄로 알립니다.

트레이스 화면에서 트레이스 저장소가 TraceQL 지표 질의에 답하면(다른 트레이스 저장소면 이 줄을 그리지 않습니다) 서버 스팬의 서비스·동작별 RED 표를 보여 줍니다. 읽기는 행 수와 관계없이 3번(요청률, 오류율, p95를 `resource.service.name`, `name`별로)입니다. 행은 영향순(요청률 × p95에 오류 비율을 더해 키움)이고 앞 20개만 둡니다. 저장소가 질의마다 시리즈를 잘라 냈으면 제목이 "읽은 시리즈 중" 순서임을 알리고, 오류나 p95 시리즈가 빠진 행은 값을 줄표로 보이며 값이 다 있는 행 뒤에 둡니다. 행을 누르면 같은 범위에서 그 서비스·동작의 서버 스팬 검색으로 갑니다. "이것을 AI에게 묻기" 버튼은 정해진 질문을 플로팅 채팅에 넣을 뿐이며, 채팅에 주는 맥락에는 이름만 있고 숫자는 없습니다. 모듈을 끄면 아무것도 그리지 않습니다. RED 읽기가 실패하면 표 자리에 이유와 함께 그 사실을 보이고(`drilldown-failed`), 플로팅 채팅에는 `DrilldownRed`라는 자체 source로 알립니다.

**Find outliers**(지표 화면의 "드릴다운" 안)는 누르기 전에는 아무것도 읽지 않습니다. 누르면 저장소의 TSDB 상태("Why heavy"가 하는 읽기, 5분 보관)를 읽고 즉시 질의를 한 번 한 뒤, 시리즈가 가장 많은 지표 10개를 범위 끝에서 가장 멀리 동떨어진 시리즈가 얼마나 떨어졌는지로 줄 세웁니다. 지표의 시리즈 대부분이 한 값이면 그 값과 다른(카운터의 rate는 0.1% 넘게, gauge는 10억분의 1 넘게) 시리즈를 세고 같은 거리 기준으로 줄 세웁니다. 지표마다 값이 가장 큰 20개 시리즈만 보므로 유난히 낮은 시리즈는 놓칠 수 있습니다. 네임스페이스로 제한된 권한이거나 클러스터 자체 저장소가 상태 읽기에 답하지 않으면 제공하지 않습니다.

**Trace funnel**(트레이스 화면의 "드릴다운" 안, Tempo 전용)은 단계를 2개에서 5개 받습니다. 단계는 서비스와 스팬 이름이며 TraceQL 조건을 더할 수 있습니다. Run은 트레이스 검색을 한 번 하고, 각 단계가 앞 단계의 자손인 순서로 단계마다 도달한 트레이스 수와 앞 단계부터의 시간 중앙값·p90을 셉니다. 이 수는 표본의 수이며 전체 트레이스의 수가 아닙니다. 검색은 트레이스 최대 50개(서버의 트레이스 한도가 더 낮으면 그만큼), 트레이스당 맞은 스팬 최대 10개를 돌려주고, 화면은 한도에 걸렸는지와 읽은 범위를 알립니다. 조상 단계보다 먼저 시작한 것으로 찍힌 단계(호스트마다 시계가 다른 경우)도 세되 둘 사이의 시간은 내지 않습니다. 일부 네임스페이스만 보는 사람에게는 다른 네임스페이스의 단계가 보이지 않는다고 알리고, 그런 단계는 이탈이 아니라 안 보임으로 표시합니다. 이름을 붙여 저장한 funnel은 이 브라우저에만 남습니다(클러스터당 20개).

### 프로파일

프로파일 화면(`/profiles`)은 클러스터의 프로파일 저장소(Pyroscope)를 읽습니다. 프로파일 종류 하나를 기간별로 표, 플레임 그래프 또는 둘 다로 보여 주고, 검색, 자체(self)와 전체(total) 시간 전환, 뒤집기(시간을 가장 많이 쓰는 함수를 맨 위에, 그 호출자를 아래에), 패키지별 프레임 묶기, 함수 하나의 샌드위치(그 함수가 나오는 모든 자리의 호출한 쪽을 위에, 호출된 쪽을 아래에)를 갖습니다. 두 번째 범위를 첫 범위와 비교할 수 있으며, 각 함수가 자기 범위에서 차지하는 비율을 비교하므로 더 긴 범위가 늘어난 것으로 읽히지 않습니다. 두 번째 범위에서 더 많이 차지하는 프레임은 빨강, 덜 차지하는 프레임은 파랑으로 칠하고 변화량을 글과 표에도 적습니다. 서비스, 파드, `이름=값` 레이블 조건으로 읽기를 좁히고, 레이블 이름과 값은 키를 누르지 않은 지 250ms 뒤에 완성 목록을 읽어 1분 동안 보관합니다. 주소에 `service=`나 `pod=`가 있으면 두 칸이 그 값으로 시작합니다. "Saved filters"는 서비스, Pod, 레이블을 이름을 붙여 이 브라우저에 보관합니다(최대 20개, 어디로도 보내지 않으며 데이터베이스 표도 없음). 이름 단추를 누르면 칸이 다시 채워지고 읽기는 Run이 하므로, 필터를 저장하거나 불러와도 아무것도 읽지 않습니다. 화면은 나머지 선택도 주소에 담습니다(`ptype`, `psrc`, `plabel`, `pview`, `pval`, `pinv`, `pgrp`, `pq`, 비교는 `pcmp`, `pbfrom`, `pbto`). 그래서 링크나 새로고침이 같은 입력을 다시 열며, Run을 누르기 전에는 아무것도 읽지 않습니다. 비교에는 색 안내(두 번째 범위에서 늘어남, 줄어듦, 거의 같음, 보이는 변화 중 가장 큰 값이며, 그 큰 쪽 4분의 1이 가장 진한 단계)가 보이고, 첫 범위 위의 막대를 끌면 그 일부가 두 번째 범위로 들어갑니다. `now-1h`처럼 지금을 가리키는 범위는 화면을 연 시각이 아니라 실행을 누른 시각부터 읽습니다. 화면을 열면 종류 목록을 한 번 읽고, 그 밖에는 실행을 누를 때까지 아무것도 읽지 않으며 실행 한 번에 읽기는 한 번(비교하면 두 번)입니다. 프로파일을 레이블 하나(파드, 서비스 버전 등)로 나누어 볼 수도 있습니다. 레이블 이름은 칸을 처음 쓸 때 읽고, 나누어 보기는 그 레이블로 묶은 프로파일을 한 번 읽되 저장소에 가장 큰 51개 값만 달라고 요청하고(SelectSeries `limit`), 값마다의 몫을 큰 순서로 최대 50개 보여 줍니다. 저장소가 51개를 모두 주면 답이 거기서 잘린 것이므로 몫의 분모를 얻으려고 프로파일 전체를 한 번 더 읽고, 화면은 값이 더 있다고 말합니다. 값 두 개를 골라 비교하면 같은 범위를 값마다 한 번씩, 두 번 읽습니다(값 비교와 기간 비교는 함께 하지 않으며, 주소에 `pby`, `pa`, `pb`가 담깁니다). 저장소가 나누기를 못 하면(404) 몫 없이 그 레이블의 값만 보여 주고, 저장소의 답이 이 코드가 읽는 모양이 아니면 자료 없음으로 그리지 않고 그렇다고 말합니다. 함수의 소스 줄 보기는 제공하지 않습니다. 묶기는 프레임 이름에 대한 규칙(Go 이름은 패키지 경로, Java 이름은 클래스, Python 이름은 모듈)이며 저장소에서 따로 읽지 않습니다.

### 저장소

클러스터가 한 신호(지표·로그·트레이스)의 저장소를 둘 이상 등록했으면(모듈이 켜져 있는 동안 `/cluster/features`가 `prometheus.stores`·`logSearch.stores`·`traceStore.stores`에 이름으로 나열합니다) 패널 편집기의 질의 카드와 Explore에 저장소 목록 옆에 "데이터 소스" 목록이 하나 더 보입니다. 기본 저장소는 고르지 않고 두면 됩니다. 기본을 고르면 `source` 없이 저장하므로 질의는 늘 읽던 그대로이고, 다른 저장소는 그 저장소의 등록 이름을 질의의 `source`(Explore 주소에서는 `source=`)로 저장합니다. 저장소가 하나이거나 클러스터가 아직 답하지 않았으면 목록을 그리지 않고 아무것도 달라지지 않습니다. 카드의 저장소를 바꾸면 그 소스는 비워집니다. 저장된 질의나 주소에 있는 이름을 클러스터가 나열하지 않으면 그대로 두고 다시 쓰지 않습니다. 편집기는 그 이름을 목록에 남기고, Explore는 아무것도 실행하지 않은 채 그런 이름의 데이터 소스가 이 클러스터에 없다고 말합니다. 질의의 모든 읽기(미리보기, exemplar, Explore 실행)는 그 이름을 `source`로 질의 풀에 보내고 캐시 키에도 넣으므로 두 저장소가 답을 나누지 않습니다. query, group-by, ad hoc 필터 변수도 변수의 `source`로 저장소를 같은 방식으로 지정하고 선택지를 그 저장소에서 읽습니다. 없으면 기본 저장소에서 읽습니다. 지표 저장소를 읽는 query·group-by 변수는 변수 편집기에 같은 목록이 보이고, ad hoc 필터 변수의 `source`는 대시보드 JSON에서 적습니다. 질의 상자와 빌더가 제안하는 이름(지표, 라벨, 라벨 값)도 질의가 가리킨 저장소에서 읽고 저장소마다 따로 보관합니다. 콘솔의 그래프와 AI의 원인 조사는 계속 기본 저장소를 읽습니다. 이름 붙은 저장소는 질의 풀만 읽습니다. `modules.dashboards.queryPool`이 꺼져 있으면 저장소 이름을 붙인 지표 읽기는 기본 저장소에서 읽지 않고 이유를 적은 400으로 거절합니다. 패널도 클러스터가 목록에 없는 이름을 붙인 로그·트레이스 질의에 같은 일을 합니다. 그 질의는 보내지 않고, 어느 저장소가 이 클러스터에 없는지 말하며, "기본 저장소로 읽기"를 누르면 그 화면에서만 기본 저장소로 읽습니다(저장되지 않고, 단추를 다시 누르면 꺼집니다). Explore에도 안내 곁에 같은 단추가 있습니다. AI 채팅의 지표·로그·트레이스 도구도 기본 저장소를 읽고, 대시보드 도구는 저장소를 지정한 질의에 그 이름을 알려 줍니다.

로그나 트레이스 저장소를 추가할 때(Admin → Clusters → Stores) Service 칸 옆에 **Find in the cluster**가 있습니다. 누르면 클러스터의 Service를 사람 자격으로 한 번 읽고, 그 신호에 맞게 이름과 포트가 Loki, Victoria Logs, Tempo, Jaeger, Victoria Traces처럼 보이는 것을 나열합니다. 하나를 고르면 종류와 Service 칸만 채우고 저장하지 않습니다. 이름과 포트로만 찾고 아무데도 연결하지 않으므로 저장한 뒤 Check connection을 쓰세요. 클러스터가 Service 목록을 허용하지 않는 사람은 그렇게 안내받고 Service를 직접 입력합니다.

### 나누기와 연결해서 보기

Explore는 두 창으로 나눠 나란히 볼 수 있습니다. 나누기 단추가 첫 질의 상자 옆에 두 번째 질의 상자를 엽니다. 두 번째 창은 저장소 · 질의 · 패널 종류를 따로 갖고, 같은 클러스터를 같은 질의 경로로 읽으므로 네임스페이스로 한정된 권한은 두 번째 창에서도 첫 창에서 읽는 만큼만 읽습니다. 두 창이 연동된 동안(기본)에는 두 번째 창이 첫 창의 시간 범위를 읽고, 그 범위가 바뀌면 다시 읽습니다. 연동을 풀면 두 번째 창이 자기 범위를 갖습니다. 두 번째 창은 주소(`split`, `split_store`, `split_expr`, `split_kind`, `split_unlinked`, `split_from`, `split_to`)에 담겨 링크로 두 창이 열립니다. 두 창은 질의를 많아야 두 개 읽고, 질의를 쓰지 않은 창은 아무것도 읽지 않습니다.

결과 아래에는 결과가 가진 필드(로그 줄의 네임스페이스 · 파드 · 컨테이너, 시리즈의 라벨, 트레이스의 서비스)가 단추로 나옵니다. 하나를 누르면 클러스터에 있고 그 사람이 읽을 수 있는 다른 저장소에서 같은 것을 읽는 질의가 나열되고, 질의를 누르면 두 번째 창에서 열립니다. 그 마지막 누름 전에는 아무것도 읽지 않습니다. 단순한 이름이 아닌 값은 내놓지 않아 로그 줄이 질의를 쓸 수 없습니다.

Prometheus 결과 아래의 "이 지표를 쓰는 대시보드"는 같은 지표를 읽는 클러스터의 저장된 패널을 대시보드 서비스에 묻습니다(`GET /api/v1/dashboards/panels`, 최대 세 개, 그 클러스터의 `resource.dashboard.read`를 가진 사람에게만 보임). 단추를 누를 때 한 번 묻고, 화면을 그리는 동안에는 묻지 않습니다. 그 곁의 "이 지표를 쓰는 알림 규칙"은 누를 때마다 한 번 클러스터의 알림 규칙을 읽어(`GET /api/v1/cluster/prometheus/rules?type=alert`, Alerts 화면이 읽는 그 목록) 질의가 읽는 지표를 규칙 자신의 쿼리가 읽는 규칙을 지표 이름 전체 기준으로 보입니다(라벨 값 안의 이름은 세지 않음). 네임스페이스로 제한된 권한에는 이 단추를 보이지 않습니다.

### 트레이스 보기

- **접기와 키**: 자식이 있는 행은 왼쪽·오른쪽 화살표나 행 뒤의 접기 단추로 접고 펼칩니다. "모두 접기"·"모두 펼치기"는 부모 전체에 적용됩니다. 위·아래 화살표와 Home·End로 행 사이를 옮깁니다. 막대 위에 시간 눈금이 있습니다.
- **보기**: 워터폴, 스팬 표(서비스·이름·시작·길이·상태), 서비스별 또는 스팬 이름별 통계 표(스팬 수·총 시간·자체 시간·가장 긴 것·실패)입니다. 검색 칸은 표에도 적용됩니다. 모두 이미 읽은 스팬으로 계산하며 더 읽지 않습니다.
- **크리티컬 패스(근사)**: 체크하면 각 최상위 스팬에서 가장 늦게 끝난 자식을 따라간 경로의 스팬을 표시합니다. 읽은 스팬(최대 300개, "나머지 읽기" 뒤에는 최대 2,000개)으로 한 추정이며 화면에도 그렇게 적습니다.
- **스팬 창**은 열고 닫는 구역입니다. 스팬, 속성, GenAI 스팬이면 입력·출력 글입니다.
- **GenAI 스팬**: `gen_ai.*` 속성이 있는 스팬에 아이콘이 붙고, 트레이스에 그런 스팬이 하나라도 있으면 입력·출력 토큰 열이 생깁니다. 없으면 GenAI 요소는 나오지 않습니다. AI 도구가 GenAI 스팬에서 읽는 것은 [AI와 알림](ai-alerts.md)에 있습니다.
- **내려받기**: 읽은 범위 안의 스팬을 Jaeger JSON이나 OTLP JSON으로 받습니다.
- **긴 트레이스(v0.9.0)**: 200줄까지는 전부 그리고, 그 위에서는 워터폴이 보이는 줄(줄 높이 25 px)과 위아래 8줄만 그리고 나머지는 빈 칸으로 둡니다. 줄마다 자리를 알립니다(`aria-posinset`, `aria-setsize`). 화살표, Home, End, Page 키와 "찾은 줄로 가기"는 안 그린 줄이어도 먼저 스크롤한 뒤 초점을 줍니다. 표는 앞 500개 스팬만 보이고 그렇다고 말합니다. ID로 읽는 트레이스는 스팬 300개이고, 서버가 잘랐으면 "나머지 읽기"가 누를 때 한 번 최대 2,000개(`spans=2000`)를 읽습니다. 서랍을 닫으면 읽기가 끝납니다.
- **값 링크**: 스팬 창에는 그 스팬이 가진 속성에 대한 [신호 연결](#신호-연결)의 `spanToAddress` 링크("Open Order" 같은)가 나옵니다. 새 탭(`rel="noopener noreferrer"`)에서 열리고, 누르기 전에는 아무것도 읽지 않습니다.

### 트레이스 파일과 비교

- **트레이스 파일**은 브라우저에서만 엽니다. `?traceFiles=1`(트레이스 검색 표 위의 "트레이스 파일 열기" 링크)이 여는 창에서 Jaeger JSON(`{"data":[…]}`)이나 OTLP JSON(문서 하나, 또는 한 줄에 문서 하나) 파일을 하나 이상 받습니다. 파일당 10 MiB, 트레이스 50개, 트레이스당 스팬 2000개까지입니다. 파일은 페이지가 읽고 어디로도 보내지 않으며, 떠 있는 채팅에도 이 창의 내용을 알리지 않으므로 "AI에게 묻기"가 없습니다. 올바르지 않거나 두 형식이 아닌 파일은 줄 번호와 함께 알려 줍니다.
- 연 트레이스는 저장소에서 읽은 트레이스와 같은 화면으로 그립니다: 워터폴, 아래의 비교, 호출 목록, 품질 표.
- 트레이스 검색 표 위의 **산점도**는 트레이스마다 시작 시각과 소요 시간에 점을 찍습니다. 실패한 트레이스(맞은 스팬의 `status`가 error, `otel.status_code`가 `ERROR`, `error`가 true)는 X 모양, 나머지는 원입니다. 500개가 넘으면 실패한 것과 가장 느린 것을 남기고 "트레이스 N개 중 M개"라고 적습니다. 점이나 표의 체크 칸을 누르면 고르고, 두 개를 고르면 **비교**가 열립니다.
- **비교**(`?compare=<트레이스 ID>,<트레이스 ID>`)는 열 때 두 트레이스를 한 번씩 읽고 스팬을 나란히 놓습니다. 스팬은 ID가 아니라 경로(스팬과 그 조상의 서비스 · 이름)로 맞춥니다. 행마다 A와 B의 시간, 변화, 말로 쓴 상태(5% 또는 1 ms 미만이면 거의 같음, 느림, 빠름, A에만, B에만)를 보여 주고 변화가 큰 것이 먼저입니다.
- **검색 표**는 돌아온 트레이스 수와 검색에 걸린 시간(페이지에서 잰 값)을 적습니다. 맞은 스팬 · 실패 열(실패했다고 말하는 맞은 스팬 수)도 다른 열처럼 정렬됩니다. **Columns**는 트레이스 ID 말고 각 열을 보이거나 숨깁니다(마지막 한 열은 남고, 읽기는 없음). **더 읽기**는 검색이 한도를 가득 채워 돌아왔고 100 미만일 때만 보이며, 누를 때마다 같은 검색을 한도 20 높여 한 번 더 읽고(한 번 누름에 읽기 한 번, 사람별 트레이스 읽기 한도 안) 그 답을 보여 줍니다. 패널이 다시 읽으면 그 답으로 바뀝니다.
- **왜 두 개만인가**(비교 화면의 한 줄): 검색 결과에는 맞은 스팬만 있어서 호출 경로는 전체를 읽은 트레이스(비교하는 두 개나 파일)에서만 그립니다. 누를 때 전체 트레이스를 최대 20개 읽으면 한 사람의 분당 트레이스 읽기를 다 씁니다. 한 트레이스에서 같은 경로가 되풀이되면 A · B의 시간 옆에 "×n"을 보여 줍니다.
- **빈 호출 표**: 두 서비스 사이 호출이 안 보이면, 스팬이 가장 많은 서비스 최대 3개의 "<서비스>의 트레이스 검색" 링크가 그 트레이스들의 시간(앞뒤 15분)으로 그 서비스의 TraceQL 검색을 Explore에서 엽니다. 누르기 전에는 읽지 않습니다. 호출이 있으면 **Focus service**가 한 서비스 위의 호출자와 아래의 피호출자만 남깁니다.
- **TraceQL 빌더의 Spans**: 다른 조건 앞에 All spans, Root spans(`nestedSetParent < 0`), Entrypoint spans(`kind = server`)를 둡니다.
- **서비스 사이 호출**은 부모가 같은 트레이스에 있고 다른 서비스에 속한 스팬으로 셉니다. 가장 긴 사슬도 함께 보입니다. 부모를 읽지 못한 스팬은 호출로 세지 않으므로 서비스 맵의 숫자가 아니라 "트레이스 N개 기준"의 근사값입니다.
- **호출 그래프**: 같은 호출을 목록 위에 그래프로도 그리며, 배치는 좁게·보통·넓게에서 고릅니다. 이미 가진 트레이스로 만들고 더 읽지 않으므로 그 트레이스에 있는 것만 보입니다. 불린 쪽 스팬이 실패한 호출과, 실패한 스팬이 하나라도 있는 서비스는 실패로 그립니다.
- **품질 표**는 트레이스를 얼마나 믿을지 알려 줍니다: 서비스가 없는 스팬, 읽지 못한 부모, 하나가 아닌 최상위 스팬, 부모보다 먼저 시작하거나 늦게 끝나는 스팬, 겹치는 스팬 ID, 시간 없는 스팬, 저장소가 자르거나 숨긴 트레이스.
- 비교가 읽는 두 트레이스 외에는 저장소를 읽지 않으며, 모듈이 꺼져 있으면 아무것도 돌지 않습니다.

### Observability 메뉴 줄

Observability에는 신호 줄 뒤에 세 줄이 더 있습니다. **Service map**(`/service-map`)은 설치의 호출 그래프(`features.callGraph`)가 켜져 있고 지표 저장소가 읽을 수 있을 때 그립니다. **Coverage**(`/coverage`)는 데이터 소스가 하나라도 있고 그 클러스터에서 사람의 권한에 네임스페이스 제한이 없을 때 그립니다. 화면 자체의 "limited" 안내와 같은 규칙이라 꺼진 화면으로 가는 줄은 없습니다. **Data sources**는 클러스터 목록을 볼 수 있는 사람(`admin.clusters.list`)에게만 그리고, 지금 고른 클러스터의 Stores 창을 연 채로 Admin > Clusters를 엽니다(`#stores`). 그 창에서 저장소, 기본 저장소, 연결 확인을 다룹니다. 고른 클러스터가 없거나 목록에 없으면 목록만 보입니다. 이 줄은 자기 화면이 없고, 창은 그 클러스터의 Stores 단추와 같게 저장소를 읽으며, 줄은 Admin 묶음의 강조를 가져가지 않습니다. 이름은 어느 언어에서도 영어입니다. 차트 값 `alerting.mode: b`에서는 이 줄이 대신 자기 화면인 **Admin > Data sources**(`/admin/data-sources`)를 열며, 줄은 Admin 묶음에 있습니다. 접근 권한이 있는 클러스터가 보입니다. **Cluster stores**는 클러스터마다 신호별 저장소를 보여 주고, Stores 단추는 고른 클러스터를 바꾸지 않고 그 클러스터의 Stores 창을 엽니다. **Alerting targets**는 Kubeast가 클러스터마다 알림 규칙과 받는 곳을 쓰는 위치를 보여 줍니다. 고치려면 `admin.clusters.update` 권한이 필요하고, 없으면 읽기만 할 수 있습니다. 화면에 보이는 줄만 읽고, 주기적으로 읽지 않습니다.

Observability 묶음이 열려 있는 동안 Dashboards 줄 아래에 사람이 별표한 대시보드를 최대 다섯 개와, `/dashboards?starred=1`(목록의 "Starred only"가 켜진 상태)을 여는 "All starred" 줄이 나옵니다. 읽기는 본인 별표 한 번(`GET /dashboards/?starred=1`)이고, 묶음이 열려 있을 때만 하며 15초 보관합니다. 목록에서 별표를 켜거나 끄면 다시 읽습니다. 별표를 지원하지 않는 서비스는 404를 답하고 아무것도 그리지 않습니다.

### Service map

`/service-map`은 한 네임스페이스에서 누가 누구를 호출하는지를 노드 그래프 패널의 그림(확대, 트래픽 점선, 다시 재생, 스크린 리더용 목록)으로 그립니다. 읽기도 같습니다. 고른 네임스페이스와, 지금까지 15분 · 1시간 · 6시간 · 24시간 중 하나인 구간(분 단위로 자름)으로 Resource Graph 경로를 `include=calls`로 읽습니다. 화면을 열 때 네임스페이스 목록을 한 번 읽고, 호출 그래프는 네임스페이스를 고르기 전에는 읽지 않습니다. 네임스페이스와 구간은 주소(`?namespace=&range=`)에 있고, 읽은 값은 1분 보관하며 "다시 읽기"는 바로 다시 읽습니다. 리소스와 관계를 그리는 콘솔의 Resource Graph와는 다릅니다. 호출 그래프가 꺼져 있거나 읽을 호출 출처가 없으면 이유를 회색 한 줄로 말합니다.


그림은 node graph 패널의 것과 같습니다. 상자가 8개 이상이면 찾기 칸(이름, 종류, 네임스페이스 낱말)이 생겨 맞는 상자는 표시와 테두리가 붙고 나머지는 흐려지며, Enter는 다음 상자로 가서 스크롤하고, Esc는 지우고, 상태 줄이 "{at} of {count}"와 한도 때문에 가려진 상자 수를 말합니다. "Numbers"(꺼짐, 저장 안 함)는 선마다 요청 수, 실패 몫, p90을 적되 숫자가 상자나 다른 숫자를 덮지 않게 놓고, 자리가 없는 숫자는 수를 셉니다. "Ranks"(같은 8개부터, 꺼짐, 저장 안 함)는 이미 그린 그래프에서 읽기 없이 계산해 상자를 필요한 순서로 최대 100개 나열합니다. 실패한 선이 많은 순, 그다음 요청 수, 그다음 이름 순이며 줄마다 순위, 요청 수, 실패한 선 수를 적고, 줄을 누르면 그 상자를 고르고 그 자리로 스크롤합니다. 떠 있는 채팅에는 고른 상자와 숫자가 켜졌다는 것을 알립니다.

### App map

`/app-map?namespace=&kind=&name=&range=`는 워크로드 하나를 가운데 두고 그것을 부르는 쪽, 그것이 부르는 쪽, 그 파드를 그립니다. 그 네임스페이스의 Resource Graph 라우트를 한 번 읽습니다(`include=calls`, `group_pods=1`, `group_by=node`). Service map의 상자 메뉴("App map")나 Deployment, StatefulSet, DaemonSet 서랍의 "App map" 탭에서 열며, 탭은 호출 그래프가 켜져 있고 지표 저장소가 읽으며 `resource.dashboard.read`와 `resource.objects.read`가 있을 때 나옵니다. 앱을 고르기 전에는 아무것도 읽지 않습니다. 한쪽에 상대를 10개까지 보이고("more", "fewer"로 바꿈), 이름 없는 상대는 표시합니다. 읽지 못한 출처가 있으면 목록이 읽은 것만의 것이라고 말합니다.

- **파드별 연결**: 누르면 앱의 연결을 Hubble(최근 15분)이나 Network Flow Monitor(최근 1시간)에서 보는 사람의 자격으로 읽고 감사 행을 남기며, 파드에 올리거나 초점을 주거나 누르면(Esc로 풂) 그 파드가 통신한 상대가 밝아집니다. Hubble을 먼저 쓰고, 없을 때의 이유(Calico, 출처 없음, 권한 없음)를 말하며, 429는 기다리라고, 403과 실패는 이유를 말합니다. Network Flow Monitor에는 방향이 없어 나가는 것과 들어오는 것으로 나누지 않습니다.
- **Zones and nodes**: 둘째 탭은 영역, 노드, 파드 상자를 그립니다(영역은 노드의 `topology.kubernetes.io/zone` 레이블이고 노드 목록은 60초 기억하며, 흐름 라우트는 `nodes=1`로 읽는 사람이 볼 수 있는 네임스페이스의 파드 끝마다 노드 이름을 붙입니다). 영역을 넘는 연결은 경고색 점선과 글로 표시하고, 영역을 모르는 연결은 점으로 그리고 "zone not known"이라고 씁니다. 영역마다 노드 12개, 노드마다 파드 10개를 보이고 나머지는 접습니다. 채팅에는 개수만 알리고 상대 이름은 알리지 않습니다. 진짜 Hubble이나 Network Flow Monitor에서는 돌려 보지 않았고, Go와 화면 코드는 가짜 서버로 시험했습니다.

### 관측 범위 지도

`/coverage`는 콘솔 클러스터의 Deployment를 요청, 오류, 지연, 포화, 로그, 의존 여섯 신호와 맞춰 보여 줍니다. 칸에는 그 워크로드의 그 신호를 보는 저장된 대시보드의 패널과 알림 규칙이 나오고, 아무것도 보지 않는 칸이 빈 칸입니다. 질의 글만 읽어 판단합니다. 질의가 워크로드를 이름으로 가리키거나(`deployment`, `app`, `container`, `pod` 매처이고 네임스페이스가 통과할 때) 그 자리에 대시보드 변수가 있을 때 그 워크로드를 보는 것으로 칩니다. 워크로드 레이블로 묶기만 한 질의(`sum by (service) (...)`)는 "묶음만 있음"으로 보이며 덮은 것이 아니라 빈 칸 쪽으로 셉니다. 워크로드 레이블이 없는 질의(노드 지표)는 아무것도 덮지 않습니다. 자리를 알 수 없는 질의는 아무것도 덮지 않으므로 빈 칸이 실제와 다를 수 있고, 반대로 변수를 쓰는 템플릿 대시보드는 덮는 것으로 셉니다. 대시보드 목록이나 알림 규칙을 읽지 못하면 그에 기대는 칸은 빈 칸이 아니라 알 수 없음으로 보입니다. 지도 아래 줄이 규칙을 읽지 못한 이유를 서버가 준 사유와 함께 알려 줍니다. 거절(403), Prometheus가 답하지 않음(응답 없음 또는 5xx), 이 클러스터의 Prometheus를 찾지 못함, 그 밖의 실패 중 하나입니다. Deployment를 읽지 못했을 때는 지도 자리에 서버가 준 사유를 보여 주며 거절(403)인지 그 밖의 실패인지만 가르고, 떠 있는 채팅에는 두 경우 모두 같은 이유를 알려 줍니다. 모든 클러스터(`*`) 대시보드도 읽습니다.

열 때 클러스터의 Deployment를 한 번(k8s-service의 캐시된 목록), 알림 규칙을 한 번(`GET /prometheus/rules`), 대시보드는 대시보드 저장소에서 목록 한 쪽과 문서 최대 60개(최근 것부터, 한 번에 넷)를 읽습니다. 타이머로 읽는 것은 없고 답은 1분 동안 둡니다. 열은 클러스터에 원천이 있는 신호만 그립니다. 네임스페이스로 한정된 권한에는 지도를 그리지 않고, 알림 규칙을 읽지 못하면 패널이 없는 칸을 빈 칸이 아니라 알 수 없음으로 표시합니다. 클러스터의 소스를 읽지 못하면 계속 기다리지 않고 이유와 함께 그 사실을 보이며(`coverage-sources-failed`), 채팅에도 같은 내용을 알립니다.

빈 칸에는 단추가 둘 있습니다. "AI로 패널 만들기"는 워크로드, 네임스페이스, 클러스터를 적은 문장을 담아 새 대시보드 화면으로 가서 "AI로 만들기" 칸에 그 문장을 넣습니다. 아무것도 보내지 않으며, 주소에는 워크로드 이름이 없습니다. 초안은 거기서 만듭니다(편집기의 "AI로 만들기" 참고). `resource.dashboard.write`와 `ai.tool.dashboards_create` 권한이 있고 AI가 켜진 사람에게만 그려집니다. "알림 만들기"는 그 칸을 알림 규칙 초안에 넘기며, 그 기능이 켜진 곳에서만 그려집니다. 지도는 쓰는 것이 없어 감사 행이 없습니다.

## AI 도구

모듈과 `ai.enabled`가 켜져 있으면 AI 채팅에 도구 열세 개(클러스터에 프로파일 저장소가 없으면 열두 개)가 주어집니다. API 키 길과 Claude 구독 길 모두 같습니다. 화면 옆의 떠 있는 채팅과 MCP 서버에는 읽기 도구 아홉(`dashboards_search`, `dashboards_get`, `dashboards_signal_links`, `dashboards_versions`, `dashboards_version_get`, `dashboards_panel_query`, `dashboards_panel_state`, `dashboards_analysis`, 클러스터에 프로파일 저장소가 있으면 `dashboards_profiles`)만 주고 쓰기 도구는 주지 않습니다. 알림 조사는 console의 도구만 줍니다.

| 도구 | 하는 일 | 경로 | 승인 |
| --- | --- | --- | --- |
| `dashboards_search` | 제목 글, 태그, 폴더, 지표 이름, 소유자(`author`)로 대시보드를 찾음. `starred`는 그 사람의 즐겨찾기만, `stars_first`는 그것을 먼저 답함. `library`를 주면 이름에 글이 든 라이브러리 패널과 라이브러리 변수도 나열함(태그 · 폴더 · 지표로 찾을 때는 제외) | `GET /api/v1/dashboards/` | — |
| `dashboards_get` | 대시보드 하나를 읽음. 가져온 Grafana 원본은 빼고. `view=summary`는 패널마다 제목·종류·단위·쿼리와 변수마다 이름·종류·현재 값만 답하고(레이아웃, 옵션, 변수의 옵션 목록은 뺌), `panels`는 이름 붙인 패널만 답함(`part`와 `panel_count`가 일부임을 알림) | `GET /api/v1/dashboards/{id}` | — |
| `dashboards_versions` | 대시보드의 보관된 버전을 최신부터 나열 | `GET /api/v1/dashboards/{id}/versions` | — |
| `dashboards_version_get` | 보관된 한 버전을 저장된 그대로 읽음 | `GET /api/v1/dashboards/{id}/versions/{version}` | — |
| `dashboards_restore` | 보관된 버전을 새 버전으로 되돌림. 되돌리기 단추와 같은 규칙(소유자가 아니면 이름·폴더·클러스터는 그대로)이고, 카드에 대시보드의 클러스터를 적음 | `POST /api/v1/dashboards/{id}/versions/{version}/restore` | 예 |
| `dashboards_panel_query` | 패널 하나의 Prometheus 쿼리를 사람 권한으로 대시보드의 시간(또는 `from`, 예 `now-1h`) 동안 변수의 현재 값으로 돌리고(`vars`로 일부 바꿈) 시리즈마다 라벨, 마지막·최소·최대·평균 값, 점 수를 답함. 쿼리마다 시리즈 12개까지. 로그·트레이스 쿼리는 돌리지 않음. 채팅의 클러스터가 아닌 대시보드는 거절 | `GET /api/v1/dashboards/{id}`, 이어서 `GET /api/v1/obs/prometheus/query_range` | — |
| `dashboards_profiles` | 서비스나 파드의 기간별 프로파일에서 가장 많이 쓰는 함수를(`type`, `service`, `pod`, `since`, `limit` 최대 50, 그리고 `1h`나 `1d` 같은 `compare_before`를 주면 그만큼 앞의 같은 길이를 한 번 더 읽어 함수마다 `before_self_pct`를 줍니다) self가 큰 순서로 코드로 계산해 읽습니다. 클러스터에 프로파일 저장소가 있을 때만 제공되고, MCP 서버에는 API 키로만 제공되며 OAuth 토큰에는 제공되지 않습니다 | `GET /api/v1/obs/profiles/top` | — |
| `dashboards_panel_state` | 대시보드의 패널마다 지금 무엇을 보이는지 모델 없이 코드로 알려 줌. 그려짐, 데이터 없음, 그 사람의 네임스페이스 밖, 거절, 읽기 한도 초과, 또는 안 그려지는 까닭을 말하고, 화면에 기준이 보이는 패널(기준선을 그리는 선 패널, last·mean·max·min으로 줄이고 값 매핑·기준 override가 없는 stat·gauge·bargauge)은 그 값으로 경고·위험인 시리즈를 알려 줌(개수는 질의 풀이 답한 모든 시리즈를 판정해 세고, 레이블과 값은 가장 나쁜 세 개. 풀이 잘라 낸 시리즈 수는 `series_more`이며 판정하지 않음). 그 밖의 기준 있는 패널은 `not_judged`와 이유를 답함. Prometheus 쿼리마다 사람 권한으로 대시보드의 시간(또는 `from`) 동안 한 번 읽음(순간값 쿼리는 화면처럼 그 시간의 끝에서 읽음). 한 번에 읽기 6개, 패널 12개까지(`panels`로 고름). 로그·트레이스 패널은 여기서 읽지 않는다고 알림. Math·Reduce 수식의 값도 읽지 않는다고 알리고, 수식을 보이는 패널은 기준을 판정하지 않음. 쿼리는 화면에서 고른 값이 아니라 변수의 저장된 값으로 쓰며 답에 그 값(`variables`)을 적음. `vars`로 `dashboards_panel_query`처럼 일부를 바꿀 수 있고 `dashboards_analysis`도 받음. 채팅의 클러스터와 다른 클러스터의 대시보드는 거절 | `GET /api/v1/dashboards/{id}`와 질의 풀 | — |
| `dashboards_analysis` | 패널 하나의 구간(대시보드의 시간 또는 `from`)을 그 앞 구간과 보기 화면의 구간 비교처럼 견줌. 쿼리마다 합친 수준의 앞뒤, 가장 크게 움직인 시리즈, 구간 안에서 움직인 자리를 답함. 쿼리마다 읽기 두 번, 한 번에 6개까지. 로그·트레이스 패널은 견줄 것이 없음 | `GET /api/v1/dashboards/{id}`와 질의 풀 | — |
| `dashboards_create` | 채팅의 클러스터에 새 대시보드를 저장 | `POST /api/v1/dashboards/` | 예 |
| `dashboards_patch` | 읽은 버전에서 JSON Patch로 대시보드를 바꿈. 대시보드의 클러스터는 바꾸지 않음(그런 패치는 누가 보내든 400) | `PATCH /api/v1/dashboards/{id}` | 예 |
| `dashboards_import_grafana` | Grafana 대시보드 JSON을 채팅의 클러스터로 가져옴 | `POST /api/v1/dashboards/import` | 예 |
| `dashboards_signal_links` | span이나 Pod의 [신호 연결](#신호-연결)을 따라가 실행할 질의를 답하거나 연결이 없는 까닭을 답함. 로그, 지표, 트레이스는 스스로 읽지 않음 | `GET /api/v1/obs/logsearch/status` | — |

- 도구는 채팅 클러스터의 `ai.tool.<이름>`과, 어느 클러스터든 그 경로의 키를 가진 사람에게 줍니다(만들기와 가져오기는 채팅의 클러스터). ai-service는 그 사람의 토큰으로 게이트웨이를 거쳐 경로를 부르므로, dashboards-service는 화면의 요청과 같은 방식으로 호출마다 판단합니다.
- 모델은 클러스터를 고르지 않습니다. 만들기와 가져오기의 본문에는 ai-service가 채팅의 클러스터를 씁니다.
- 경로 매개변수는 자기 꼴일 때만 받습니다(대시보드 id는 UUID, 버전은 숫자). 다른 값은 요청 전에 거절합니다.
- 화면이 읽는 그리기 키는 대시보드에 관한 턴(새 대시보드 화면, 대시보드·패널·차트·그래프·범례·툴팁·임계값을 말하는 요청, 축·단위·색·선·쌓기·배치·반복 중 둘을 함께 말하는 요청, 카드가 뜬 다음 턴. 배치 잡, 단위 테스트, 로그가 쌓이는 일은 그렇게 읽지 않습니다)에서만 빌더 프롬프트에 들어갑니다. 다른 질문에는 더 짧은 기본 글이 갑니다. 그 키로 만든 대시보드가 쌓기, 그림에서 시리즈 빼기, 임계값, 범례·툴팁(`hideFrom`, `options.legend`, `options.tooltip`), 축과 스케일, 표 열 오버라이드, 어노테이션, 링크(http·https 주소, `/dashboards/<id>`, `/explore?...&cluster=<이름>`: 화면은 다른 경로를 링크로 그리지 않고, 새 대시보드의 카드 전 검사가 그런 링크를 문제로 알려 줍니다)를 쓸 수 있습니다. 또 패널 크기를 종류별로 잡고, 지표 이름에서 단위를 써 넣고, 되풀이된 질의를 공유(`ext.sharedFrom`)하고, 반복과 자동 그리드를 씁니다. 가로로 반복하는 패널은 줄 전체를 쓰고, 그 옆에 있던 패널은 복사본 아래로 내려갑니다. 대시보드 서비스가 카드 전에 문서를 다른 문서처럼 검사합니다.
- 쓰기는 console의 쓰기처럼 승인 카드를 기다립니다. 카드에는 바꿀 대시보드의 클러스터가 적히며, 먼저 모듈을 거쳐 그 사람으로 읽습니다. 승인한 쓰기가 돌 때 `ai.tool.<이름>`을 다시 봅니다. 채팅에 남는 결과는 한 일(id, 제목, 버전, 클러스터, 바꾼 경로, 가져오기는 변환 보고의 개수)이며 문서도 보고의 경로와 까닭도 남기지 않습니다.
- `ai.writeApproval`을 끄면(로컬 개발 전용) 콘솔 쓰기처럼 이 쓰기도 카드 없이 모델 호출에서 바로 돕니다. 이때도 돌기 전에 `ai.tool.<이름>`을 다시 보고, dashboards-service가 그 사람 토큰으로 호출마다 판단하고, 빌더 확인에서 문제가 나온 대시보드는 저장하지 않습니다.
- 떠 있는 채팅과 MCP 서버는 읽기 도구 아홉 개를 채팅과 같은 방식으로 부릅니다. 게이트웨이를 거쳐 부른 사람의 토큰으로 보내므로 dashboards-service가 화면의 요청과 똑같이 판정합니다. 떠 있는 채팅은 모듈이 켜져 있고 부른 사람이 `ai.tool.<이름>`과 그 경로의 권한을 가졌을 때 읽기 도구를 줍니다. MCP 서버는 `ai.mcp.use`와 `ai.tool.<이름>`, 그 경로의 권한을 가진 사람에게만 목록에 올리고, 호출마다 `ai.mcp.call` 행을 남기며, 모듈이 꺼져 있으면 하나도 올리지 않습니다. OAuth로 로그인한 클라이언트(`mcp.oauth`)에는 대시보드 모듈 도구를 올리지 않습니다. 게이트웨이가 모듈 경로에서 그 토큰을 거절하기 때문이며, 이런 클라이언트는 console 도구만 받고 모듈 도구 호출은 없는 도구로 거절됩니다. 쓰기는 승인 카드와 빌더의 검사가 필요한데 이는 채팅에만 있으므로, 떠 있는 채팅과 MCP 서버에는 쓰기 도구가 없습니다.
- MCP에서 클러스터에 속한 대시보드는, 호출이 가리킨 클러스터만이 아니라 그 대시보드의 클러스터에서도 `ai.mcp.use`를 가진 사람만 읽습니다. 없으면 모든 읽기가 없는 것으로 답하고, 검색은 그 대시보드와 그 클러스터의 저장된 검색, 라이브러리 패널을 뺍니다. 한 클러스터에 속하지 않은 대시보드는 전처럼 읽습니다. 라이브러리 패널이 MCP로 읽을 수 없는 클러스터의 것이면(그런 대시보드 안이거나, 연결한 뒤 패널을 다른 클러스터로 옮긴 경우) id만 남깁니다. 이름과 쿼리를 주지 않고 그 쿼리는 돌리지 않습니다. 버전 목록은, 대시보드가 부른 사람이 MCP로 읽을 수 없는 클러스터에 속했을 때 저장한 버전을 메시지까지 통째로 뺍니다. `ai.mcp.use`를 일부 클러스터에만 가진 사람에게는 버전 읽기 두 개가 대시보드의 범위를 먼저 읽어 읽기가 하나 늘어납니다.
- 한 번 부를 때 질의 풀을 여러 번 읽는 세 호출(`dashboards_panel_query`, `dashboards_panel_state`, `dashboards_analysis`)은 MCP로 한 사람이 ai-service 파드마다 1분에 10번까지입니다(셈은 파드 안에 있어 설치 전체는 복제 수를 곱한 값). 열한 번째는 호출 한도 초과로 거절하고 아무것도 읽지 않습니다. 질의 풀의 사람당 분당 읽기 한도도 모든 읽기에 그대로 적용됩니다(429는 `limited`로 알림). OAuth 허가용으로 만든 토큰에는 이 모듈의 도구를 주지 않습니다.
- `dashboards_panel_query`, `dashboards_panel_state`, `dashboards_analysis`와 AI가 쓴 대시보드의 검사는 화면이 그리는 시간을 읽습니다. `spec.time`(절대 시각, `now-2d`부터 `now-1d`까지 같은 상대 시각, `now-1d/d` 같은 반올림, `nowDelay`, 주 시작 요일, 회계 연도, `spec.timezone`)과 패널의 `timeFrom`, `timeShift`입니다. 도구 셋은 읽은 `range`를 답합니다. 시간대를 정하지 않은 대시보드는 보는 사람의 시간대를 알 수 없어 UTC로 반올림하고 그렇게 적습니다. 지금보다 뒤에 끝나는 시간(`now/d`)은 도구 셋이 화면처럼 그 끝까지 묻고(31일보다 긴 시간이 앞날에 끝나면 지금까지만, 길어야 마지막 31일을 읽고, `$__range`를 쓰는 값과 한 시점을 읽는 패널은 화면과 다를 수 있다고 도구가 적습니다), 빌더의 검사는 지금까지 읽습니다. 이 서버가 모르는 시간대, 시간대 표시 없이 적은 시각, 31일보다 긴 시간 가운데 31일만 읽은 경우는 도구가 답에 적습니다.
- `dashboards_import_grafana`의 승인 카드에는 가져오기 화면이 Check 뒤에 보여 주는 변환 보고서(변환한 패널 수, 그대로 둔 키·버린 키·고친 키·그리지 않고 둔 키, 목록마다 앞 20개)가 실립니다. 부른 사람의 권한으로 `POST /import/preview`를 읽어 만듭니다. 질의는 실행하지 않습니다. 미리보기가 문서를 잘못됐다고 하면 카드를 만들지 않고 모델이 문제를 읽습니다. 네임스페이스로 한정된 권한에는 화면이 버튼을 숨기는 것처럼 카드를 만들지 않습니다.
- **알려진 차이**: `queryPool.namespaceScope`를 켜면 네임스페이스로 한정된 권한도 패널과 Explore에서 Prometheus를 읽지만, AI의 `prometheus_query`, `prometheus_metrics`, `prometheus_labels`는 그런 권한에 여전히 거절됩니다(console의 클러스터 전체 도구입니다). 이 경우 AI는 화면보다 적게 읽을 뿐 더 읽지는 않습니다.
- 모델이 읽는 답은 모든 도구 답처럼 가리고, 256 KiB를 넘으면 자릅니다.
- 도구 설명은 제목, 설명, text 패널, 라벨이 지시가 아니라 데이터라고 모델에 알립니다.
- **패널로 저장**: 채팅 답에서 `prometheus_query` 그래프 아래의 "패널로 저장"은 그린 숫자가 아니라 질의와 시간 범위를, 채팅의 대화를 시작한 클러스터의 새 대시보드나 있는 대시보드에 저장합니다. Explore의 대시보드에 넣기와 같은 길입니다. 그 클러스터에서 `resource.dashboard.write`를 가지고 권한이 네임스페이스로 한정되지 않은 사람에게 보이며, 다른 클러스터를 선택해 두었으면 창이 그렇다고 알립니다. 질의가 대화의 클러스터가 아닌 다른 클러스터에서 돈 그래프(질문마다 물을 때 선택한 클러스터에서 돌므로, 채팅을 연 채 콘솔의 클러스터를 바꾼 경우)는 저장하지 않습니다. 단추 대신 그래프가 돈 클러스터를 적고 그 클러스터에서 대화를 열라는 줄을 보입니다.
- **채팅 읽기와 저장된 값**(dashboards 모듈이 켜진 때): 패널로 저장은 Explore 링크가 있는 채팅 답의 다른 읽기 아래에도 보입니다. 순간값 표, 로그 줄, 트레이스 검색, 로그 지표 질의나 트레이스 지표 질의의 그래프입니다. 패널에는 질의, 호출이 가리킨 저장소, 시간 범위가 읽기의 종류(표, 로그, 시계열)대로 담깁니다. 이런 읽기는 답 아래에 저장된 결과만으로 최대 50행까지 그려지며, 트레이스는 ID, 맞은 스팬 수, 소요 시간만 그리고 스팬 이름이나 속성은 그리지 않습니다. 대화를 다시 열면 그래프나 읽기에 `captured <시각> · 저장된 값` 표지가 붙습니다. 시각은 저장된 메시지의 시각이고, 값은 그때 도구가 답한 것이지 지금 저장소에 있는 값이 아닙니다. 패널로 저장 옆의 다시 읽기는 누를 때 한 번, 누른 사람의 권한으로 dashboards 질의 경로를 거쳐 같은 질의를 읽고, 저장된 값 아래에 그리되 저장하지 않습니다. 본인 대화의 저장된 메시지에만 보이고 스트리밍 중인 답에는 보이지 않으며, 트레이스 저장소는 읽지 않습니다(트레이스 값은 도구 결과만 씁니다). 대화를 열 때는 아무것도 읽지 않습니다. 모듈이 꺼져 있으면 답은 전과 같고 표지, 카드, 버튼이 나타나지 않습니다.
- **Explore에서 열기**: AI 채팅과 플로팅 채팅의 답 아래, 그리고 알림 조사 보고서의 호출 옆에서 `prometheus_query`, `loki_query`, `traces_search`, `traces_metrics`, `traces_compare`, `traces_get` 호출마다 "Explore에서 열기" 링크가 새 창으로 열립니다. 주소는 ai-service가 그 호출의 질의, 시간 범위, 클러스터, 저장소로 만듭니다(Explore 자체 링크와 같은 주소로, `exploreHref.cases.json`을 프런트엔드와 `test_console_links.py`가 함께 돌려 같음을 고정). 모델은 주소를 쓰지도 읽지도 않습니다. range 읽기의 시간 범위는 tool-server가 읽었다고 답에 적은 구간(답의 `start`와 `end`)입니다. 답에 없으면 호출의 `since`(없으면 1시간, 최대 168시간)를 `until_time` 또는 호출한 시각부터 거슬러 올라간 구간, 또는 `since_time`부터 `until_time`까지입니다. `range`·`chart`·`since_time`이 없는 instant `prometheus_query`는 `since`를 무시했으므로 호출 직전 5분을 씁니다. 정확히 읽을 수 없거나 168시간보다 긴 범위는 링크를 만들지 않습니다. 링크는 모델이 쓴 질의 그대로이고, Explore는 여는 사람의 권한으로 읽습니다. `namespace`를 지정한 로그·트레이스 읽기는 주소에 `namespace`를 실은 링크를 받습니다. Explore는 그때 네임스페이스 콘솔 경로(`/cluster/namespaces/{ns}/…`)로 읽고, 이 경로는 사람의 권한 밖 네임스페이스를 403으로 거절합니다. `namespace`를 지정한 지표 읽기와, 그 클러스터의 권한이 네임스페이스로 한정된 사람의 지표 읽기는 링크를 만들지 않습니다. `queryPool.namespaceScope`가 꺼져 있으면 질의 풀이 그런 권한을 거절하기 때문입니다. 링크는 다음이 모두 맞을 때만 있습니다. 설치에서 대시보드 모듈이 켜져 있고(`/cluster/features`의 `modules.enabled`), 그 사람이 그 클러스터에서 `resource.dashboard.read`를 가졌고(로그·트레이스 링크는 `resource.pod.read`도), 네임스페이스로 한정된 권한은 자기 네임스페이스의 로그·트레이스 링크만 받고, 그 클러스터에 그 저장소가 등록되어 있고, 읽기가 답을 냈을 때(status도 error도 없음)입니다. Explore는 질의 상자 옆에 namespace를 칩으로 보여 주며(지우면 질의 풀로 namespace 없이 다시 읽습니다), namespace가 있는 동안에는 "대시보드에 추가"를 내놓지 않습니다. 화면은 답을 그릴 때 모듈, 권한, pod 읽기 권한, namespace를 한 번 더 확인하므로, 모듈을 끄기 전에 저장된 답이나 권한이 없는 사람이 연 답에는 링크가 보이지 않습니다. 알림 조사의 링크는 특정 사람을 염두에 두지 않고 만듭니다(조사기는 대시보드 권한이 없습니다). 보고서와 함께 보관하고, API는 모듈이 켜져 있는 동안 보고서 클러스터에서 그 권한을 가진 사람에게만 돌려줍니다. MCP 서버의 답은 그대로입니다.
- **지표 링크 옆의 저장된 패널**: 지표 링크가 있을 때(위 네 조건) 답에는 같은 지표를 읽는 저장된 패널로 가는 "대시보드 패널 열기" 링크도 붙습니다. ai-service는 답 하나에 `GET /api/v1/dashboards/panels?cluster=&expr=`을 한 번, 그 사람으로 부르고 답 전체에서 패널을 최대 3개 받습니다. 사람·클러스터·질의별로 1분 동안 답을 보관합니다. 이 경로는 질의의 지표 이름을 대시보드 지표 검색과 같이 Prometheus 자체 파서로 읽고, 그 이름을 모두 포함하는 대시보드 중 호출자가 목록으로 볼 수 있는 그 클러스터의 최신 20개를 봅니다. 패널은 Prometheus 질의 하나가 읽는 지표 이름이 정확히 같을 때만 일치합니다(라벨·함수·범위는 비교하지 않고, 평범한 이름의 `{__name__=~"a|b"}`는 a와 b로 읽고, 녹화 규칙은 그 이름 그대로이며, 이름을 읽지 못하거나 파싱되지 않는 질의는 일치하지 않습니다). 묻는 질의와 라벨 이름이 더 많이 겹치는 패널이 먼저이고, 그다음은 대시보드를 마지막에 고친 순입니다. ai-service에 대시보드를 보내지 않고, 질의를 실행하지 않고, 모델을 부르지 않으며, 모델은 주소를 쓰지 않습니다. 화면은 모듈과 권한을 한 번 더 확인하고, 네임스페이스로 한정된 권한은 받지 않습니다. 알림 조사의 링크에는 없습니다.
- **빌더**: 채팅이 `dashboards_create`나 `dashboards_patch`를 줄 때 모델은 빌더 규칙을 읽고, ai-service는 그 쓰기마다 카드 전에 확인합니다. 문서는 스키마로, 패널마다 질의(바꾸기는 더하거나 바꾼 패널만)는 그 사람 권한으로 질의 풀에서 실행해 봅니다. 보이는 Math·Reduce 수식이 읽는 숨긴 질의도 화면이 읽듯 실행합니다. 확인의 읽기 수에 다른 질의처럼 들어가고, 실행하지 못한 것은 계획에 확인 안 함으로 보입니다. 수식 자체는 계산하지 않습니다. Prometheus의 label_values·label_names를 읽는 query 변수도 한 번씩 읽고(대시보드 시간, 최대 하루까지; 초안 하나에 변수 8개까지이며 나머지는 확인 안 함으로 표시; 바꾸기는 더하거나 바꾼 변수만), 계획의 변수 줄이 저장소의 답을 말합니다. 그 답은 참고 표시일 뿐 카드를 막지 않습니다. 확인에서 문제가 나온 대시보드는 카드를 만들지 않습니다. 모델은 그 문제를 읽고, 사람은 호출 아래 계획 표에서 봅니다. 한 답에서 같은 패널의 확인이 세 번째로 실패하면 모델에게 그 패널을 빼라고 알리고, 같은 답에서 그 패널의 네 번째 확인은 거절합니다. 대시보드를 다른 클러스터로 옮기는 바꾸기는 확인에서 거절하며, 경로가 늘 거절하는 다른 쓰기도 거절합니다. 그때마다 모델에게 까닭을 알리고 대시보드 밖에는 아무것도 읽지 않습니다. 연산이 100개를 넘는 바꾸기, 대시보드가 이미 지난 버전에서 한 바꾸기, 대시보드의 클러스터에서 대시보드 쓰기 권한이 없는 사람의 쓰기, 그 클러스터에서 네임스페이스로 한정된 권한의 쓰기, 주인이 아닌 사람의 이름 바꾸기와 다른 폴더로 옮기기입니다. 확인은 호출 인자도 도구의 input에 견주어 읽습니다. 권한 확인 뒤, 버전과 연산 개수 확인 앞입니다. 꼭 있어야 하는 인자가 없을 때, 버전이 1 이상의 정수가 아닐 때, 바꾸기에 연산이 하나도 없을 때, 공개 범위가 `private`나 `shared`가 아닐 때, 메모가 255자를 넘을 때는 까닭만 알리고 카드를 만들지 않습니다. 확인을 통과하면 승인 카드 하나에 계획 표(패널마다 질의와 확인 결과, 변수, 클러스터, 그리고 공개 범위, 링크, 시간, 새로고침처럼 쓰기가 정하거나 바꾸는 다른 항목)가 나오고 문서는 그 아래에 접혀 있습니다. 계획은 채팅으로 고쳐 달라고 해서 바꿉니다. 새 카드는 같은 대시보드, 또는 같은 폴더에 같은 이름(이름이 없으면 같은 제목)으로 만드는 아직 기다리는 옛 카드를 대신하며, 옛 카드에는 "더 새 계획이 대신함"이 보이고 더 이상 승인할 수 없습니다. 다른 대시보드의 카드는 그대로 기다립니다. 모델이, 특히 작은 모델이, 자료만 읽고 초안과 카드 없이 글로만 답하거나 만들지 않았다고 답할 때도 있습니다. 이때는 아무것도 저장되지 않습니다. 대시보드를 원한다고 다시 물어보세요.

### 답 평가, 근거 줄, 토큰 예상

패널 편집기, 보기 화면 패널 메뉴(이 패널 설명)와 Explore의 AI 도움은 답 아래에 작은 부분 넷을 더합니다. 어느 것도 모델을 부르지 않습니다.

- **숫자를 읽은 곳**: 설명 아래에, 설명을 위해 서버가 읽은 질의마다 한 줄과 같은 구간의 "Explore에서 열기" 링크가 나옵니다. ai-service가 화면이 보낸 질의와 읽은 구간으로 주소를 만들며 채팅 링크와 같고, 모델은 주소를 쓰지 않습니다. Explore를 열 수 없는 사람에게는 링크 없이 줄만 보이고, 읽지 않은 질의는 줄이 없습니다.
- **토큰**: 화면이 요청을 보내기 전에 보낼 내용(이름 · 질의 · 입력한 글)의 바이트를 토큰 하나에 4바이트로 세어 "최소 약"이라고 알립니다. 서버가 붙이는 지시문은 빠져 있습니다. 답이 오면 제공자가 알려 준 숫자가 채팅 답과 같은 꼴로 옆에 나옵니다.
- **질문**: 패널 편집기의 AI 창의 "이 패널에 묻기" 아래에 고정 질문 셋이 있습니다. 누르면 질문을 내 말로 한 "이 패널 설명" 요청 한 번이 가며, 답은 같은 창에 그려지고 다른 곳은 열리지 않습니다.
- **평가**: 답 아래의 좋음 · 나쁨, 나쁨이면 이유(틀림, 불분명함, 쓸모없음, 너무 느림, 그 밖)입니다. `POST /api/v1/dashboards/ai-feedback`은 클러스터, 화면(`view`, `editor`, `explore`), 작업, 화면이 답마다 만든 id, 평가, 이유, 모델 이름을 받고, 그 클러스터의 `ai.tool.dashboards_assist`와 `resource.dashboard.read`를 요구합니다. 위 목록의 값만 저장하며 질문 · 답 · 질의 글은 저장하지 않습니다. 마음을 바꾸면 같은 행을 고치고, 한 사람이 24시간에 새 평가를 500개까지 남길 수 있으며(넘으면 429), `modules.dashboards.aiFeedback.keepDays`(90)가 지난 행은 dashboards-service가 지웁니다(평가가 들어올 때 시간당 한 번까지, 그리고 서비스가 시작할 때 한 번). 평가는 모델로 보내지 않습니다. 평가마다 `dashboard.ai_feedback.create` 행이 남고, 모듈을 끄면 라우트가 없습니다.
- **평가 집계**: 단추를 누르면 답 옆에 "Counted in Admin › AI usage"가 보이고, 저장하지 못했으면 서버가 말한 이유가 보입니다. `GET /api/v1/dashboards/ai-feedback/summary?since=&until=`(RFC3339, `[since, until)`, 기본은 지금까지 30일)은 화면 · 작업 · 모델별 좋음 · 나쁨 수와 작업별 나쁜 이유 수를 각각 최대 200행까지 셉니다(`truncated`). 정해진 값과 모델 이름뿐이며 질문 · 답 · 답 id · 사람은 없습니다. AI usage 읽기와 같은 `admin.audit.read`를 요구하고, 집계만 읽고 감사 기록은 읽지 않으므로 거절을 포함해 자기 감사 행을 남기지 않고, 기간은 평가의 `created_at` 기준입니다(옆의 AI usage 읽기가 `admin.audit.read` 행을 남깁니다). Admin > AI usage는 대시보드 모듈이 켜져 있을 때 표 아래에 "Dashboard AI marks"(작업별 +좋음 −나쁨과 앞선 이유)로 그리며, 화면을 열거나 기간을 바꿀 때 읽고 반복해서 읽지 않습니다.

### 화면의 AI 단추

`ai.enabled`와 권한 `ai.tool.dashboards_assist`, 대시보드 읽기가 있으면 아래 단추가 보이고, 없으면 그려지지 않습니다. 단추마다 누를 때 `POST /api/v1/ai/screen-assist`로 요청 한 번이 갑니다. 요청에는 화면이 코드로 만든 작은 쪽지(6 KiB 이하)만 담기고 시리즈의 표본값은 없습니다. 쪽지에는 이미 화면에 있는, 클러스터가 쓴 글이 들어갈 수 있습니다. 로그 줄은 줄과 필드, 패턴 화면은 패턴, 트레이스 비교는 서비스와 스팬 이름, 메모는 구간 안의 이벤트 · 롤아웃 · 메모의 글, 규칙 초안은 질의이고, Fix with AI에는 스크레이프 타깃의 오류 글이 갑니다. Prometheus는 그 글에 타깃 주소를 적습니다(`dial tcp 10.244.1.5:9100: connection refused`). 모델 가림(`REDACTION_*`)에는 주소 규칙이 없고 채팅과 조사의 도구 결과에도 파드 · 노드 주소가 있습니다. 스스로 묻는 단추는 없고, 저장하는 단추도 없으며, 쪽지는 모델이 읽는 다른 글처럼 가려지고 울타리 안에 들어갑니다. 누름의 사용량 행(`ai.chat.complete`)에는 어느 단추였는지와 쪽지 크기만 남고 내용은 남지 않습니다. 단추 이름은 어느 언어에서도 영어입니다.

- **Explain with AI**(작업 `explain_more`): 빌더의 질의 설명 아래에서 질의가 무엇을 계산하는지와 확인할 것 하나를, 질의 · 단계 · 연산 경고로 말합니다. 로그 줄 서랍의 **Explain with AI**(작업 `explain_log_line`, 로그 패널 · Explore · 로그 보기 공통)는 줄과 화면의 필드로 줄의 뜻을 말합니다. 패턴 화면의 **Summarize with AI**(작업 `summarize_patterns`)는 가장 잦은 패턴과 비율을, 트레이스 비교의 **Explain the difference with AI**(작업 `compare_traces`)는 표가 계산한 두 트레이스의 합계와 가장 많이 바뀐 줄을 말합니다.
- 패널 제목 아래의 **Suggest a title with AI**(작업 `suggest_title`)와 메모 양식의 **Suggest a note with AI**(작업 `suggest_annotation`, 구간 안의 이벤트 · 롤아웃 · 메모로): 글을 보여 주고 **Use this**를 누르면 칸에 넣습니다. 저장은 직접 합니다.
- 질의 옵션 아래와 "질의 보기"의 무거운 질의 아래에 있는 **Make it cheaper with AI**(작업 `suggest_cost`)는 읽기의 숫자로 더 큰 min interval, 더 적은 점, 녹화 규칙을 말합니다. 검사 창 질의 탭의 **Draft with AI**(작업 `draft_recording_rule`)는 규칙 파일과 복사 단추를 보여 줍니다. 여기서 적용하거나 설치하지 않습니다.
- **Fix with AI**는 질의가 말하는 job의 스크레이프 타깃을 한 번 읽어("왜 비었나" 점검과 같은 읽기) job별 개수와 내려간 첫 타깃의 오류를 모델에 알려, 새 질의를 내기 전에 타깃이 내려갔거나 없다는 말을 먼저 합니다.
- 변수 양식의 **Draft with AI**(작업 `draft_variable`, 대시보드 쓰기 권한 필요): 빌더가 나열하는 레이블(과 메트릭)의 질의 변수나 값 목록의 사용자 지정 변수를 만듭니다. 양식만 채우며 실행 취소가 양식을 되돌리고, 적용과 저장은 직접 합니다.
- 패널 편집기 AI 도움에 동작 셋이 더 있습니다. 한 시리즈를 오른쪽 축에(`set_series_axis`, 이름 기준 override), 그리기 옵션(`set_draw_options`: 그리기 방식 · 보간 · 선 굵기 1.5~2 · 채우기 0~100 · 점 · 쌓기), 패널 질의에 대한 Math 수식(`set_expression`, `$A / $B`, 패널 안의 수식만)입니다. 모두 화면에서 다시 검사하고, 자기 필드로 표시하며, 한 번에 되돌립니다.
- 떠 있는 채팅이 받는 패널 층에 `last_interval_partial`(대시보드 머리에, 범위가 now에서 끝나고 시계열이 그려질 때: 마지막 구간이 아직 안 끝나서 마지막 점이 낮아 보일 수 있음), `partial_interval`(시계열이 끝나지 않은 마지막 구간을 뺐을 때 `hidden`, 없으면 그리는 것), `inspect`(검사 창의 개수: 질의와 보낸 수 · 시리즈 · 점 · 줄 · 트레이스 · 가장 느린 읽기와 읽기 시간 합. 보내지 않은 질의가 있거나 읽기가 느리거나 클 때만), `pinned`(비교하려고 고정한 변수와 값)가 더해집니다. 채팅 그래프는 "시리즈 이름 기준" 패널처럼 패널이 시리즈에 붙이는 이름(`up{job="api", instance="a"}`, ai-service가 `panel_name`으로 보냄)으로 칠하므로, 자기 범례 형식이 없는 패널에서는 같은 시리즈가 둘에서 같은 색입니다. 패널처럼 두 이름이 한 색에 만날 수 있습니다. 규칙 초안은 녹화 규칙 하나가 든 PrometheusRule 하나이고 식이 내 질의일 때만 보이며, 아니면 보이지 않고 화면이 만든 초안만 남습니다. `dashboards_search`에 `library`를 주면 이름에 글이 든 라이브러리 패널(id · 이름 · 폴더 · 클러스터 · 종류 · 쓰는 곳 수)도 나열하고, 라이브러리 변수가 있으면 같은 방식으로 나열합니다. AI가 쓰는 대시보드는 라이브러리 변수를 연결할 수 있습니다(`{name, kind, libraryVariable: {id}}`, 자기 정의 없음). Kubeast는 카드를 내기 전에 그 정의를 사람의 권한으로 읽어 패널 질의를 확인하고, 저장이 거절할 것(읽을 수 없거나 다른 클러스터의 변수, 공유 대시보드의 private 변수, 위에 없는 변수를 읽는 정의, 연결 20개 초과, 지금 판과 다른 정의)을 먼저 거절합니다. 옛 `version`과 함께 보낸 정의는 버려지고 라이브러리의 정의를 확인합니다. AI는 라이브러리 변수를 바꾸지 않습니다.

## 알림

### 알림 규칙 초안

PromQL 질의가 있는 패널이나 span metrics가 있는 트레이스 탐색기의 서비스에서 알림 규칙 초안을 시작할 수 있습니다. 창은 질의와 기준값으로 `PrometheusRule`(Prometheus Operator) 하나를 씁니다. 기준값은 비교(`>`, `>=`, `<`, `<=`), 지속 시간(`for`), 심각도, 규칙을 둘 네임스페이스이고, Operator가 레이블로 규칙을 고르면 그 레이블 하나도 적을 수 있습니다. YAML은 모델이 아니라 코드가 쓰며, 화면에 보이는 YAML이 그대로 넘어갑니다.

- **과거에 시험**: 버튼을 한 번 누르면 최근 1시간, 6시간, 1일, 1주 중 고른 범위를 울림 조건으로 한 번 읽습니다(시리즈당 약 1000점, 15초보다 잘게 읽지 않음). 규칙이 몇 번 울렸을지를 간격 정밀도로 셉니다. 양식을 고치는 동안에는 읽지 않으며, 이전 양식이나 범위의 답에는 오래됨 표시가 붙고 넘어가지 않습니다.
- **적용**: "AI Chat에서 적용"은 AI Chat 화면을 열고 YAML과, 최신인 경우 과거 시험 결과를 그 입력 칸에 넣을 뿐 보내지 않습니다. 플로팅 채팅은 읽기만 하며 쓰기 도구가 없어 규칙을 적용할 수 없으므로 적용은 AI Chat에서 합니다. `alerting.mode: b`가 아니면 규칙이 클러스터에 닿는 곳은 거기 쓰기 도구의 승인 카드뿐입니다. 이 창은 아무것도 설치하지 않고, 그 모드가 아니면 쓰기 경로를 더하지 않습니다. 차트 값 `alerting.mode: b`에서는 창에 **Cluster에 저장** 칸(알림 이름, 만드는 까닭, **Check**, 쓰기 대상에 따라 **Save** 또는 **Download YAML**)도 있습니다. 클러스터 전체에 `resource.alertrule.write`가 있는 사람에게만 있고, 새 객체만 만듭니다.
- **버튼이 보이는 때**: 클러스터에 Prometheus가 있고, AI가 켜져 있으며 `ai.tool.dashboards_assist` 권한이 있고, 클러스터에 `PrometheusRule` 종류(`monitoring.coreos.com`)가 있을 때입니다. CRD 목록은 초안을 낼 수 있는 화면이 있을 때만 한 번 읽습니다. 이 중 하나라도 확인되지 않으면 버튼을 그리지 않습니다.
- **트레이스 탐색기에서**: 서비스는 Tempo의 `traces_spanmetrics_calls_total` 또는 Collector의 `traces_span_metrics_calls_total`로 오류 비율 초안을, Tempo의 `traces_spanmetrics_latency_bucket`(초 단위)으로 지연 p95 초안을 받습니다. Collector의 duration 단위는 배포마다 달라 지연 초안은 없습니다. 두 계열이 모두 없는 클러스터는 초안이 없습니다.
- 변수가 남은 질의, 가려진 값이 든 질의, 4000자를 넘는 질의는 초안을 만들지 않습니다.
- **데이터 없음(v0.9.0)**: "Also alert when the data stops"는 알림 이름 뒤에 `NoData`를 붙인 둘째 규칙(둘을 합쳐 64자까지)을 더합니다. 식은 `absent(<패널의 질의>)`이고 대기와 심각도는 같으며 요약은 `<제목>: no data`입니다. 여럿 중 하나가 아니라 모든 시리즈가 사라졌을 때만 울립니다. 비교가 든 질의와 이미 `absent`를 쓰는 질의는 평소에도 결과가 비므로 이유와 함께 거절합니다. 켜면 지난 기간 시험이 원래 질의를 한 번, `absent(<패널의 질의>)`를 한 번(모두 두 번) 읽어 조건을 화면에서 적용하고, 데이터가 없던 시간도 알려 줍니다.

### Rules 탭

대시보드 모듈이 켜져 있으면 알림 화면에 Incidents, Silences 옆으로 **Rules** 탭이 있습니다. 클러스터의 Prometheus에 올라온 알림 규칙을 보여 주며, 관측 범위 지도가 쓰는 읽기 전용 `GET /api/v1/cluster/prometheus/rules`를 그대로 읽습니다. 칸은 규칙, 그룹, 상태(firing·pending 알림 개수), 건강도, 마지막 평가 오류, 유지 시간, 질의입니다. 평가가 실패하는 규칙이 먼저이고 그 다음이 firing, pending입니다. 규칙·그룹·질의로 거를 수 있고 한 번에 최대 200행만 보입니다. 탭을 누를 때 한 번 읽고 새로고침을 누르면 다시 읽습니다. 탭을 보일지 정하려고 읽는 것은 없고 타이머도 없습니다. 다른 클러스터와 함께 쓰는 저장소에서는 규칙 자체의 클러스터 라벨이 이 클러스터 값인 규칙만 정의를 보이고, 라벨이 없는 규칙의 식과 주석은 나오지 않으며(탭이 그 수를 알리고, 이 클러스터에서 울리는 동안에는 이름과 상태를 보입니다. 규칙에 라벨을 붙이면 다시 보입니다), 상태는 이 클러스터의 알림만 세며, 탭이 그렇게 알립니다. 탭은 알림 메뉴 줄처럼 네임스페이스 제한이 없는 권한에만 보이고, 네임스페이스로 제한된 권한에는 탭이 없습니다. 각 행은 `/coverage?rule=<이름>`으로 이어집니다. 관측 범위 지도가 그 규칙이 덮는 워크로드 행만 남기고(그룹이 달라도 이름이 같은 규칙은 함께 잡음) 해당 칸을 표시하며, 거르기를 푸는 칩이 있습니다. 지도가 이미 읽은 것을 거르기만 하므로 더 읽는 것은 없습니다. 평가에 실패하는 행에는, AI가 켜져 있고 쓰기 권한이 있을 때 **AI 채팅에서 고치기** 단추가 있습니다. 규칙과 마지막 오류를 채팅 입력에 넣을 뿐 보내지 않으며, 모델은 사람이 보낼 때만 호출되고 변경은 채팅의 승인 카드로만 갑니다. 탭 자체가 쓰는 것은 없습니다. 규칙 초안은 초안을 내놓는 패널에 그대로 있습니다.

차트 값 `alerting.mode: b`에서는 이 탭이 클러스터의 `PrometheusRule` 객체를 대신 보여 줍니다(`GET /api/v1/alerting/rules`). 객체마다 어디에서 왔는지(Chart, GitOps, Kubeast, Other), 상태, Prometheus가 읽었는지를 보여 주며, 저장소가 답하지 않은 상태는 "상태 모름"으로 보입니다. 클러스터 전체에 `resource.alertrule.write`가 있는 사람에게는 **New rule**이, Kubeast가 쓸 수 있는 객체에는 **Edit**과 **Delete**가 있습니다. 나머지 줄은 안 되는 까닭(Helm 차트, Argo CD 또는 Flux, Kubeast가 만들지 않음, Kubeast가 다루지 않는 칸, 바로 쓰기가 아닌 대상)을 말합니다. 고치기 창은 객체를 통째로 씁니다. **Check**는 서버의 YAML과 경고를 보여 주고, Admin > Data sources의 쓰기 대상에 따라 **Save**(direct) 또는 **Download YAML**(export)이 있으며, 규칙마다 지난 하루에 시험할 수 있습니다. 그 사이에 바뀐 객체에 저장하면 쓰던 값을 지키고 다시 읽기를 청하며, 답이 없는 쓰기는 다시 읽기 전까지 결과를 모른다고 말합니다. 여기에서 지운 레이블은 객체에서 지워지지 않습니다. Argo CD는 차트 값 `gitops.argocd.enabled: true`일 때만 알아봅니다. 끄면 Argo CD가 올린 객체도 레이블이 말하는 곳에서 만든 것으로 보이고, 여기에서 저장한 값은 다음 sync가 되돌립니다. Prometheus가 읽지 않을 저장(레이블이나 Namespace가 안 맞음)은 Save를 한 번 더 누를 때까지 보내지 않습니다. 객체에 저장하거나 지우기 직전에 화면이 한 번 더 읽고, 그사이 쓸 수 없게 됐거나(예: Argo CD가 가져간 경우. 서버는 `block` 모드에서만 거절합니다) 바뀌었으면 멈춥니다.

### 알림 창 패널

대시보드 모듈을 켜면, 알림 창이 다섯 종류의 알림에 대해 처리 영역 위에 **상황** 패널을 보입니다.
알림 이름으로 가려냅니다: 크래시 루프(`…CrashLoop…`), OOM 종료(`…OOMKill…`), 준비되지 않았거나 닿지 않는 Node(`…NodeNotReady`, `…NodeUnreachable`), 실패한 Job(`…JobFailed`), 받지 못하는 이미지(`…ImagePull…`).
이름 표는 코드에 있고, 설정으로 바꿀 수 없습니다.

패널은 알림 이름의 뜻과 먼저 할 일을 늘 보입니다.
둘 다 카탈로그에 든 고정 문구이고, 모델은 부르지 않습니다.
알림의 `runbook_url` 주석은 http나 https 주소이면 링크로, 아니면 글로 보입니다.

나머지는 창을 열 때 본인 권한으로 읽고, 클러스터의 Pod를 읽을 수 있는 사람에게만 보입니다.
대상의 지금 상태 한 줄, 최근 이벤트, 재시작한 컨테이너의 마지막 재시작 전 로그, Pod의 요청·한도 대비 사용량, 그 Node의 할당입니다. 사용량은 같은 값으로 요청 위치와 한도 위치에 선이 있는 막대로도 그려지며(Pod에 없는 값은 선이 없고, 사용량이 없거나 요청·한도가 둘 다 없으면 막대가 없습니다), 이벤트와 로그는 최근 일부만 보일 때 그렇다고 알려 주고, 접기를 누르면 상태 줄 아래가 모두 접힙니다.
Pod 알림의 각 막대에는 Usage graph 버튼이 있으며, 누르면 Pod의 사용량을 "Open in dashboards" 링크와 같은 구간으로 클러스터의 Prometheus에서 한 번 읽어(최대 120점, 누른 사람 권한, 120초 보관, 그래프를 다시 접으면 읽지 않음) 요청(점선)·한도 선과 함께 그립니다. 창을 열 때 더 읽는 것은 없습니다. 경보가 시작한 때는 글자를 붙인 세로 점선으로 표시합니다. 시작이 그려진 표본 밖이면 선을 긋지 않고 표본보다 앞인지 뒤인지 글자로 말합니다.
Node 알림은 Node의 상태·이벤트·할당·사용량, Job 알림은 Job의 개수·이벤트·Pod입니다.

- Pod 알림은 Pod(이벤트가 그 답에 들어 있음)를 읽고, 이어서 이전 로그(한 컨테이너의 마지막 40줄), 네임스페이스의 Pod 사용량, Pod의 Node를 읽습니다. 많아야 네 번입니다. 이미지 알림은 Pod만 읽습니다. Node 알림은 Node, 그 이벤트, Node 사용량을 읽습니다. Job 알림은 Job과 그 Pod를 읽습니다.
- 같은 알림을 120초 안에 다시 열면 읽지 않습니다. 시간이 지나도, 창에 다시 초점이 와도 되풀이해 읽지 않으며, 창을 열기 전에는 아무것도 읽지 않습니다.
- 사용자의 키가 거절한 읽기는 아무것도 그리지 않습니다. 실패한 읽기는 한 줄로 알립니다.
- 이전 로그는 Pod 로그 경로에 `previous=1`을 붙여 읽으므로 다른 Pod 로그와 같은 키가 필요하고, 감사 기록에 `k8s.pod.logs.read`로 남으며 기록에 `previous`가 들어갑니다. 창 안에서만 보이고 창의 AI 문맥에는 넘기지 않습니다.
- 알림의 AI 조사는 이 패널을 그리지 않고, 이 패널을 위해 아무것도 읽지 않습니다.

창의 "대시보드에서 열기" 링크는 알림 시작 15분 전부터 해결 시각(불이 켜진 동안은 지금)까지, 최소 한 시간 폭으로 알림의 네임스페이스와 함께 Metrics 화면을 엽니다.
모듈을 끄면 창은 전과 같습니다: 패널도 읽기도 없습니다.

### 단계별 점검

대시보드 모듈이 켜져 있고 AI가 켜져 있으며 `ai.tool.dashboards_guided`(와 `resource.dashboard.read`) 권한이 있으면, 알림 창이 상황 패널 아래에 **단계별 점검**을 보입니다. 네임스페이스와 워크로드가 드러나는 알림(`deployment`·`workload`·`statefulset`·`daemonset` 레이블, 또는 접미사를 뗀 Pod 이름)에만 나옵니다.
증상은 넷입니다: 응답이 느림, 요청이 실패함, CPU·메모리 부족, 워크로드가 안 뜸.
증상마다 짧은 단계 목록이 있고 **단계는 직접 누릅니다.** 창을 열 때, 증상을 고를 때, 시간이 지나거나 한 단계가 끝날 때 저절로 도는 것은 없고, 다음 단계는 다음 누름을 기다립니다.
권한이 없어 볼 수 없는 단계는 빠지고, 나머지로 이어갑니다.

- 첫 단계는 창 자체의 것입니다. 알림 이름의 뜻, 먼저 할 일, 대상 상태 한 줄이며 상황 패널과 같은 읽기·같은 문구를 씁니다(같은 키로 읽으므로 상황 패널이 열려 있고 2분이 안 지났으면 더 읽지 않습니다). 모델은 부르지 않습니다. 상황 패널에 문구가 없는 알림은 증상별 고정 문구 세 줄을 보입니다.
- 이후 단계는 `POST /api/v1/ai/guided-step` 요청 하나입니다. 서버 코드가 고정된 Prometheus 질의를 최대 4개, 본인 권한으로, 알림의 대시보드 링크가 보이는 구간에서, 그 네임스페이스의 그 워크로드 Pod(워크로드 이름 뒤에 자동 생성 Pod 이름의 세 꼴 중 하나가 붙은 것만, 그래서 `api`가 `api-gateway`를 끌어오지 않음)에 대해 읽고, 그 뒤 모델을 한 번 불러 숫자를 말로 풀게 합니다. 글 밑의 숫자는 코드가 낸 것이고, 모델은 다른 것을 읽을 길이 없으며 클러스터나 주소를 지목할 수 없습니다.
- 요청이 실패함 증상의 마지막 단계는 **Routes**입니다(`resource.objects.read`가 필요하고 AI 도구 키는 필요 없습니다). 한 번 누르면 본인 권한으로 클러스터를 읽는 `GET /api/v1/namespaces/{namespace}/route-check?workload=` 한 번입니다. 그 네임스페이스의 Service·HTTPRoute·Ingress(IngressClass는 워크로드의 Ingress가 있을 때만), 워크로드(이름이 같은 Deployment, 없으면 StatefulSet, 없으면 DaemonSet), 그 네임스페이스의 Gateway 최대 3개와 GatewayClass 최대 3개를 이름으로 읽습니다. 워크로드 Pod 레이블이 selector를 채우는 Service(와 워크로드 이름과 같은 Service)를 고르고, 그 Service로 트래픽을 보내는 HTTPRoute와 Ingress를 찾습니다. 모델은 부르지 않고 감사 행도 쓰지 않습니다. 고정된 말로 알립니다: hostnames가 없는 HTTPRoute, 없는 백엔드 Service, 부모가 받아들이지 않았거나 참조를 해석하지 못한 라우트, 없거나 받아들여지지 않았거나 Programmed가 아닌 Gateway, 없거나 준비되지 않았거나 붙은 라우트가 없는 리스너, 없거나 받아들여지지 않은 GatewayClass, 백엔드 Service나 클래스가 없거나 클래스도 기본 클래스도 없는 Ingress, 주소가 없는 Ingress. 다른 네임스페이스의 Gateway는 이름만 알리고 읽지 않으며, 본인 역할이 읽을 수 없거나 클러스터가 제공하지 않는 종류는 알림으로 남기고 나머지를 답합니다. 읽는 목록은 [클러스터 요구사항](cluster-requirements.md)에 있습니다.
- 질의가 시계열을 하나도 못 찾은 단계는 모델을 부르지 않고 그렇다고 알립니다. 모델을 부르는 누름은 모델 호출 한 번이므로, 한 줄의 모델 호출 수는 서버 단계를 누른 수 이하이고 숫자를 찾았을 때는 같습니다.
- 질의는 지연·오류에 OpenTelemetry HTTP 서버 지표 `http_server_request_duration_seconds`를, 재시작·레플리카·CPU·메모리에 kube-state-metrics와 cAdvisor 시계열을 씁니다. 이것이 없는 저장소는 시계열 없음으로 답하고, 단계가 어떤 지표를 찾았는지 알립니다.
- 한 번 누르면 `ai.tool.call` 감사 행이 하나, 모델을 불렀으면 `ai.chat.complete` 행(`phase` = `guided_step`)도 하나 남고, 사용자 일일 토큰 예산이 셉니다. 저장하거나 바꾸는 것은 없습니다.

모듈을 끄거나 AI를 끄거나 권한이 없으면 창은 전과 같습니다: 구역도, 읽기도, 요청도 없습니다.

## 질의 풀과 네임스페이스

질의 풀은 `/api/v1/obs/` 아래 경로 스무 개를 받습니다. Prometheus `status`, `query`, `query_range`, `query_exemplars`(클러스터의 신호 연결이 켜져 있을 때만 읽음), `labels`, `metrics`, 로그 저장소 `status`, `query`, `logql`(`instant=true`면 지표 질의를 `end` 한 시각에), `labels`, `estimate`, 트레이스 저장소 `traces/search`, `traces/metrics`, `traces/trace`(`?id=`. k8s-service도 `traces/trace/{traceID}` 옆에서 같은 읽기를 받습니다), 프로파일 저장소 `profiles/status`, `types`, `labels`, `render`, `series`, `top`입니다. 게이트웨이는 이 경로만 저마다의 location으로 보내고, 그 아래 다른 경로는 JSON 404로 답합니다. k8s-service는 질의 풀이 꺼져 있을 때 게이트웨이가 자기 파드로 보내는 경로 가운데 `prometheus/query_exemplars`, `traces/trace?id=`, `profiles/*`를 모듈이 켜져 있을 때만 등록합니다. 모듈을 끄면 이 경로들은 없는 것이고, `logsearch/status`는 `?link=`를 읽지 않고 모듈이 생기기 전처럼 자기 상태를 답합니다.

- **Prometheus**: 범위 질의는 `start`, `end`, `step`이 정수 초여야 하고 11,000단계까지입니다. instant 질의는 `time`(Unix 초 또는 RFC 3339)을 받습니다. 답은 라벨 순으로 앞 시리즈 200개를 남기고 몇 개를 뺐는지 알립니다(`more`). 이 자르기는 서버 메모리도 묶습니다. 답을 오는 대로 읽으며 위 200개만 들고 있으므로, 시리즈가 수천 개인 저장소도 200개인 저장소와 메모리가 같습니다. 그 시리즈가 든 샘플 수(네이티브 히스토그램의 버킷은 하나씩 셉니다)도 500,000개로 묶습니다. 넘으면 "the answer holds more than 500,000 samples: take a longer step or a narrower query"라는 422를 줍니다(시리즈 200개 × 1,441단계, 곧 15초 간격 6시간 범위는 288,200개라 답을 받습니다). 네이티브 히스토그램도 이 한도에서 읽기를 멈추고, 나머지 답은 값으로 만들지 않습니다. 로그 저장소의 라벨 이름·값 목록은 메모리를 640 KiB 넘게 쓰면 풀의 다른 큰 답처럼 차례를 기다리고, 10초가 지나면 503이 됩니다. 그때는 기간을 줄입니다.
- **질의 한도**: 풀은 instant · range 읽기마다 저장소에 `timeout=<초>s`를 보내(`modules.dashboards.queryPool.storeTimeoutSeconds`, 13초, 저장소 클라이언트가 15초를 기다리므로 최대 13), 너무 무거운 질의를 저장소가 거기서 멈추게 합니다. 422가 되는 답은 말이 다른 두 가지이고, 패널은 둘 다 `too_heavy`("이 질의는 너무 무거워 읽을 수 없습니다: …")로 서버의 사유와 함께 보여 줍니다. 하나는 저장소가 질의를 멈춘 경우(503 `timeout`, 또는 샘플 · 시리즈가 너무 많다는 422. "the metrics store stopped this query at its limit … Take a shorter range, a longer step or a narrower selector")이고, 다른 하나는 풀이 샘플 500,000개를 넘는 답을 거절한 경우(위)입니다. 풀 읽기만 이 답을 받고, 콘솔의 Prometheus 경로는 저장소의 답을 502로 둡니다. `slowReadSeconds`(5초) 이상 걸린 저장소 읽기는 경로 · 시간 · `outcome`(`ok`, `limit`, `timeout`, `error`) · 저장소가 읽었다고 한 샘플 수(말하지 않았으면 `-1`) · 시리즈 수 · 범위와 step · 질의의 짧은 해시를 한 줄로 남기고, 질의 글이나 사람은 남기지 않습니다. 이런 패널에서 "Fix with AI"를 누르면 AI의 고치기가 그 사유와 함께 시작됩니다.
- **지표 저장소**: Prometheus 읽기는 `source=`로 클러스터의 지표 저장소 이름 하나를 받습니다(없으면 기본 저장소). 클러스터에 없는 이름이면 가진 이름을 알려 주는 404입니다. 화면이 보내는 값은 대시보드 문서의 질의 `source` 칸입니다. 콘솔의 Prometheus 경로는 `source`가 뭐든 기본 저장소를 읽고, AI 원인 조사와 콘솔 채팅도 같습니다. [지표 저장소 여러 개](cluster-requirements.md#지표-저장소-여러-개)를 보세요.
- **사람마다 1분**: 질의 풀 파드마다 사람당 1분에 Prometheus 읽기 240번(`perPersonPerMinute`), 넘으면 `Retry-After`와 함께 429입니다. 그 사람이 읽을 수 있는 대시보드를 위한 로그·트레이스 읽기는 로그 검색이나 트레이스 저장소의 20번 대신 같은 1분에 60번(`logReadsPerMinute`)을 쓰고, 질의 풀의 그 밖의 로그·트레이스 읽기는 그 저장소의 한도를 씁니다. 질의 풀은 그 사람의 토큰으로 dashboards-service에 대시보드의 범위만 묻고(`GET /api/v1/dashboards/{id}/scope`, 문서가 아니라 메타데이터만 읽음) 그 답을 1분, 답을 받지 못한 물음은 10초 둡니다.
- **로그·트레이스 읽기의 감사 행**: 한 사람이 대시보드를 위해 같은 결과로 같은 로그·트레이스 읽기를 하면 창마다 한 행(`logAuditWindowMinutes`, 5)과, 창 끝에 묶은 수를 적은 한 행이 남습니다([감사 로그 계획](audit-log-plan.md) §5-2, `k8s.pod.logs.logql`, `k8s.traces.query`).
- **트레이스 읽기**: 검색은 질의의 `limit`과 트레이스 저장소의 `maxTraces`까지 트레이스를 읽고, ID로 읽는 트레이스는 스팬 300개까지(`spans=`로 2000개까지 더 읽을 수 있고 1~2000 밖의 값은 400이며, 트레이스 화면의 "나머지 읽기"가 누를 때 한 번 보냅니다), 속성 이름과 값마다 1 KiB에서 자르고 한 트레이스의 속성 이름과 값을 합쳐 1 MiB로 묶습니다(넘게 되는 속성은 빼고, `attributesCut`). TraceQL 지표의 step은 15초 이상, 범위는 `features.traceStore.maxRange`까지이며, 모든 읽기는 `features.traceStore.timeout`에 끝납니다. 검색 표는 행마다 트레이스를 읽지 않고, 트레이스는 traces 패널이나 트레이스 보기가 보일 때만 읽습니다.
- **프로파일 읽기**: `features.profileStore`가 켜져 있으면(차트 값, 또는 클러스터가 자기 저장소를 지정한 경우) `profiles/status`, `profiles/types`, `profiles/labels`, `profiles/render`, `profiles/series`, `profiles/top`이 클러스터의 Pyroscope를 읽습니다. 로그 읽기와 같은 문을 지납니다. `resource.pod.read`, 사람 권한으로 확인하는 파드 로그, `namespaceScope`일 때 그 사람의 네임스페이스, 그리고 사람이 읽을 수 있는 대시보드를 위한 로그·트레이스 읽기와 같은 1분 한도·접힌 행입니다. 읽을 때마다 클러스터 레이블(과 네임스페이스 한정 권한의 네임스페이스)을 셀렉터에 넣고, 사람이 주는 조건(`service`, `pod`, `label=이름=값`)은 다른 레이블의 일치 조건뿐입니다. 클러스터·네임스페이스·서비스 레이블을 일치시키려 하면 400입니다. `render`는 플레임 그래프의 이름과 단계를 답하고, 답이 256 KiB를 넘을 곳에서는 가장 깊은 단계부터 잘라 `cut`을 켭니다. `top`은 self가 큰 함수를 모델 호출 없이 코드로 계산해 답합니다(최대 50개, 빠진 수는 `more`). 클러스터에 저장소가 없으면 모든 경로가 404이고 `/cluster/features`에 `profileStore`가 없으며 AI에 `dashboards_profiles`가 제공되지 않습니다. `render`와 `top`은 `k8s.profiles.query` 행(종류, 실제 셀렉터, 범위, 개수; 함수 이름은 없음)을 남기고, 목록은 이름뿐이라 행이 없습니다. 값은 [클러스터 요구 사항](cluster-requirements.md#21-프로파일-저장소-pyroscope)에 있습니다.
- **여러 사람이 대시보드 하나를 볼 때**: API 서버 프록시를 거치면 사람마다 읽기가 그 사람으로 저장소에 갑니다. 외부 저장소의 답은 같은 질의를 보낸 사람들이 `multicluster.queryCacheTTLSec` 동안 나눕니다. 레이블 이름 · 레이블 값 · 지표 이름 · 지표 메타데이터 목록도 같은 규칙으로 보관해 나누며, 읽는 범위의 끝은 다음 30초 경계입니다.
- **네임스페이스**(`namespaceScope`, 기본 끔): 끄면 네임스페이스로 한정된 권한은 콘솔의 Prometheus 경로처럼 질의 풀의 모든 읽기에서 거절되므로, 그 대시보드는 패널에 "Permission needed"를 보이며 열립니다. 켜면 질의 풀이 파싱한 질의의 모든 셀렉터에 네임스페이스 매처를 질의 자신의 매처 옆에 넣고, 라벨·지표 목록의 모든 `match[]`에도 넣습니다. LogQL 읽기는 지표 질의도 네임스페이스 하나면 `=`, 여럿이면 양끝을 고정한 `=~`를 받으며, 그 클러스터가 그 사람에게 파드 로그 읽기를 허락한 네임스페이스만 남깁니다. TraceQL 읽기는 같은 네임스페이스로(파드 로그를 읽을 수 있는 사람은 그 트레이스도 읽음) 모든 스팬셋 필터에서 질의 자신의 조건 뒤에 네임스페이스 하나면 `resource.<네임스페이스 속성> = "…"`, 여럿이면 괄호 안 `||`를 받습니다. 루트 스팬 · 부모 · 트레이스 전체를 읽는 질의(`rootServiceName` · `parent.` · `traceDuration` …)는 거절하고, ID로 읽는 트레이스는 그 네임스페이스의 스팬만 주며 나머지는 셉니다(`hidden`). 파싱되지 않는 질의는 거절합니다. 시리즈에 네임스페이스 라벨이 없는 지표의 패널은 그 사람의 네임스페이스 밖이라고 알립니다. 이 알림은 시리즈에 네임스페이스 라벨이 아예 없는 지표에만 뜹니다. 수집기가 노드 수준 시리즈에 자기 네임스페이스를 붙이면(kube-prometheus-stack은 `node_*`에 `namespace="monitoring"`을 붙임) 그 네임스페이스가 없는 사람의 노드 패널은 "데이터 없음"으로 읽히고, 가진 사람에게는 모든 노드가 보입니다. 네임스페이스로 한정된 사람의 패널이 데이터 없음을 그리면 "데이터 없음" 아래에 그 사람의 네임스페이스 레이블이 붙은 시리즈만 읽으므로 다른 네임스페이스의 값이 붙은 지표(예: 노드 지표)나 레이블이 없는 지표는 데이터 없음으로 그려진다고 말합니다. 이 문장은 모든 패널에서 같고 지표 이름도 네임스페이스 이름도 말하지 않습니다. 네임스페이스를 정한 대시보드(`metadata.scope.namespaces`)는 네임스페이스로 한정된 사람이 그 네임스페이스로 읽습니다. 그 사람의 Prometheus 읽기마다 `?namespaces=`가 붙고(풀이 권한을 이름 붙은 것으로 좁히며, 권한 밖의 이름은 403), 다른 사람의 읽기에는 붙지 않습니다. 이 범위는 네임스페이스 라벨이 객체의 것일 때만 섭니다. 자기 네임스페이스를 쓰는 수집기와 `features.prometheus.exportedNamespaceLabel`은 [대상 클러스터 요구 사항](cluster-requirements.md#네임스페이스-라벨-대시보드-질의-풀의-namespacescope)에 있습니다.

값은 [설정](configuration.md#새-값의-단계)에, 범위를 받치는 확인은 [위협 모델](../threat-model/README.md)의 이번 릴리스 쪽에 있습니다.

## 주석, 데이터 링크, 변수를 정하는 클릭

대시보드가 이미 읽는 것으로 하는 세 가지입니다. 어느 것도 패널마다 읽기를 늘리지 않으며, 원천이나 서랍이 없는 곳에서는 보이지 않습니다.

- **주석** (`spec.ext["kubeast.annotations"]`, 또는 편집기의 설정, 주석): 시계열 패널의 시간 축에 점선 세로선으로 그리는 표식이며, 한 캔버스 층에 한 패널당 최대 100개입니다(원천마다, 타임라인은 롤아웃과 이벤트를 각각 먼저 100개로 자르고, 패널은 자기 필터를 거친 뒤 가장 최근 100개만 남깁니다). 원천은 클러스터의 롤아웃(ReplicaSet이나 ControllerRevision의 생성), 쿠버네티스 이벤트(`warning`은 Warning 이벤트, `all`은 모든 이벤트. 서버가 롤아웃 목록을 읽지 못하면 표식이 없습니다), 그리고 Prometheus 질의 최대 3개입니다. 아무것도 정하지 않은 대시보드는 아무것도 읽지 않습니다. 읽기는 패널마다가 아니라 대시보드당 한 번입니다. 타임라인 읽기 한 번, 질의들을 묶은 읽기 한 번이며, 각각 대시보드의 클러스터가 선택한 클러스터인 동안 읽고, 대시보드를 편집하는 동안에는 읽지 않습니다. 한 번 읽은 뒤에는 탭이 보이고, 대시보드의 새로 고침이 일시 정지 없이 돌고, 범위가 아직 움직이거나 끝난 지 1분이 안 된 동안 60초마다 다시 읽습니다(메모 읽기도 같은 규칙이며, Refresh를 누르면 모두 다시 읽습니다. 어제처럼 지난 단위로 반올림한 상대 범위는 타이머로 읽지 않고, 다음 단위로 넘어갈 때 한 번 다시 읽습니다). 타임라인 읽기는 그 이벤트와 롤아웃을 클러스터가 나열하게 해 주는 사람들을 위해 한 번만 하고 30초 보관합니다. 그 밖에는 각자 자기 권한으로 읽습니다. 둘 다 보는 사람의 권한으로 읽으므로 표식은 그 사람이 읽을 수 있는 것입니다. `namespace`는 타임라인을 한 네임스페이스로 좁힙니다. 레이어(롤아웃, 경고, 이벤트, 쿼리, 메모)마다 패널 위에 켜고 끄는 스위치가 있고, `enable`(레이어 이름별 true/false, Grafana의 Enabled)이 `false`이면 그 레이어를 꺼 둔 채 시작하고, `hide`(레이어 이름 목록, Grafana의 Hidden)는 그 레이어의 스위치만 빼며 표식은 그대로 그립니다. 사람이 바꾼 스위치는 페이지가 열려 있는 동안만 유지됩니다. 예전 `hidden` 목록은 각 레이어의 `enable: false`로 읽고, 설정 창에서 저장해도 이 키들은 그대로 남습니다. 패널 자신의 `ext["kubeast.annotations"]`는 그 패널의 표식을 좁힙니다. `hidden: true`는 아무것도 그리지 않고, `layers`는 그릴 레이어만(빈 목록은 아무것도 그리지 않음), `exclude`는 그리지 않을 레이어를 적습니다. 한 패널을 위해 남긴 메모는 그 패널에만 그려지고, 끝 시각이 있는 메모는 시작부터 끝까지 띠로 그려집니다.
- **Prometheus 주석 질의** (`queries`, PromQL 식 하나씩, 최대 3개, `$변수` 없음): 대시보드의 범위를 그 1/240 정도(최소 15초) 간격의 범위 질의로 읽습니다. 샘플이 0 이하였다가 0을 넘는 지점마다 표식을 찍으므로, `up == 0`이나 `ALERTS` 시리즈는 지속되는 동안 매 샘플이 아니라 시작한 순간에 표시됩니다. 시리즈의 첫 샘플은 표식이 되지 않습니다. 질의당 최대 20개이며 가장 최근 것을 남깁니다. 저장소가 답하지 않은 질의는 표식이 없습니다. 표식의 글은 식과 시리즈의 레이블입니다.
- **데이터 링크** (`fieldConfig.defaults.links`, `{title, url, newTab}`): 표의 행, 통계 타일, 시계열 패널의 시리즈, 파이 조각, 게이지, 바 게이지 행, 막대, 상태 타임라인·상태 이력의 행, Trend·XY chart의 시리즈, 히트맵 칸이 링크를 `⋯` 메뉴로 보여줍니다. 메뉴는 표 행·범례 행·파이 범례 행·막대 차트 범례 행(x축이 시점일 때)·Trend와 XY chart 범례 항목의 끝, 상태 타임라인·상태 이력 행의 이름 뒤(마우스를 올리거나 키보드 포커스가 있을 때 보이고, 터치 화면에서는 항상 보임), 시계열·파이 차트(시리즈가 하나인 Trend·XY chart 포함) 그림 영역의 클릭, 통계 타일·게이지·바 게이지 행·막대의 클릭, 상태 타임라인·상태 이력 블록의 클릭, 시리즈 하나의 칸인 히트맵 칸의 클릭으로 엽니다(시리즈를 합치거나 원시 값을 센 칸은 메뉴가 없습니다). `${__value.text}`, `${__value.raw}`, `${__value.numeric}`, `${__value.time}`(점, 칸, 캔들스틱 봉의 시각, 밀리초, 시각이 없으면 비움), `${__series.name}`, `${__field.name}`, `${__field.displayName}`, `${__field.labels.<이름>}`과 대시보드의 변수가 제목과 주소에 들어가며, 값은 주소에 맞게 이스케이프됩니다. 표에서는 `${__data.fields[<n>]}`(n은 표의 열 순서, 0부터)와 `${__data.fields["<열>"]}`가 같은 행의 다른 칸 값을 주고, 다른 패널에서는 빈 값으로 쓰이며 편집기가 그렇게 알립니다. 히트맵 칸이나 상태 타임라인·상태 이력 블록을 누르면 `${__value.time}`은 그 칸의 시작 시각으로 채워집니다. `${__url_time_range}`는 대시보드의 범위가 상대일 때 설정 그대로(`from=now-6h&to=now`), 절대일 때 밀리초이고, `${__all_variables}`는 상수를 뺀 모든 변수의 고른 값마다 `var-<이름>=<값>`(필터 변수는 `key|op|value`)이고, 각 부분은 퍼센트 인코딩되어 저장된 대시보드로 가는 링크가 시간 범위와 변수를 실어 갈 수 있습니다(이 주소는 4 000자까지). `${__url_time_range}`와 `${__all_variables}`는 제목과 주소에만 쓰이고, 질의에서는 그대로 남습니다. 시계열의 점을 누르면 그 점의 값과 시각으로 누르는 때에 링크를 쓰고, 범례의 `⋯`는 시리즈의 마지막 값으로 씁니다. Grafana 링크 문법으로 쓴 이름은 가져오기와 내보내기를 거쳐도 쓴 그대로 남습니다. 주소는 콘솔 경로(`/explore?...&cluster=` 또는 그 클러스터의 대시보드) 또는 `http(s)` URL입니다. 콘솔 경로는 AI의 링크와 같은 규칙을 따릅니다. 그 클러스터의 Explore 권한이 있어야 하고 대시보드 모듈이 켜져 있어야 하며, 네임스페이스로 제한된 권한은 받지 못합니다. 그 밖의 것은 그리지 않습니다. histogram의 막대, candlestick의 봉, geomap의 점, 시리즈를 읽는 canvas 요소를 누르면 그 시리즈의 레이블과 필드의 링크로 같은 메뉴가 열립니다(canvas 요소는 필드가 시리즈를 가리킬 때만). histogram과 candlestick의 시리즈는 범례에도 `⋯`가 있고, 메뉴가 있는 geomap의 점과 canvas 요소는 패널에서 Tab 정류장 하나이고, 화살표 키·Home·End로 서로 옮겨 가며 Enter나 Space로 메뉴를 엽니다. 여러 시리즈를 합친(combine) histogram의 막대는 어느 한 시리즈의 것이 아니므로 메뉴가 열리지 않습니다.
- **Ask AI about this row**: AI가 켜져 있으면 표 행의 `⋯` 메뉴 맨 끝에, 구분선 뒤에 "Ask AI about this row"가 있습니다. 누르면 떠 있는 채팅이 질문이 채워진 채 열리고, 아무것도 보내지 않습니다. 질문에는 패널 제목과 행의 레이블만(최대 8개, 각 80자, `__`로 시작하는 것 제외) 들어가고 행의 값은 들어가지 않습니다. 레이블이 없는 행에는 항목이 없습니다.
- **콘솔 칩**: 시리즈나 행의 레이블이 Pod(`pod`), Node(`node`), Service(`service`), Namespace(`namespace`)를 가리키면, 그 종류를 대시보드의 클러스터에서 읽을 수 있는 사람에게 그 객체의 콘솔 서랍을 엽니다. 표에서는 그 열의 셀 링크로, 그 밖에서는 `⋯` 메뉴의 항목으로 나옵니다. Pod와 Service는 행의 `namespace` 레이블도 있어야 합니다. 대시보드의 클러스터가 선택한 클러스터가 아니거나 읽을 권한이 없으면 칩이 없습니다.
- **값 메뉴에서 거는 필터와 변수**: 시계열, 표, 막대 차트, 파이 차트, 상태 타임라인, 상태 이력, 시리즈 하나만의 히트맵 칸, 시리즈 하나의 histogram 막대에서는 `⋯` 메뉴에 행의 레이블마다(`__`로 시작하거나 빈 것은 뺍니다) "필터: key = value"와 "제외: key ≠ value"가 레이블 하나씩 나옵니다. 걸린 필터는 체크로 보이고 다시 누르면 풀립니다. 패널의 질의가 ad hoc 필터를 받지 않는 곳(보이는 Prometheus·Loki 질의가 없거나, 패널 메뉴나 편집기의 "Ad hoc 필터" 칸으로 필터를 뺀 경우), 변환이 있는 패널(레이블이 계산된 값), 대시보드를 편집하는 동안, 확대 창에서는 나오지 않습니다. ad hoc 검사에 걸리거나 대시보드가 보내는 8개를 넘는 필터는 회색으로 두고 이유를 적습니다. ad hoc 변수가 있는 대시보드는 그 변수에 넣고(`var-<이름>=key|op|value`), 없는 대시보드는 주소(`filter=key|op|value`)에만 두며 패널 위에 지울 수 있는 칩으로 보입니다. 대시보드에 저장하거나 내보내지 않습니다. 필터를 켜면 그 필터가 닿는 보이는 패널이 한 번씩만 다시 읽고, 닿지 않는 패널과 접힌 행은 읽지 않으며, 메뉴를 여는 것만으로는 읽지 않습니다. ad hoc 변수가 있는 대시보드는 주소가 바뀌므로 질의 변수의 선택지(60초 보관)도 다시 읽고, 주소에만 두는 필터는 그렇지 않습니다. 데이터를 읽는 보이기 규칙은 질의가 필터를 받는 곳에서 어느 쪽이든 필터를 건 채로 다시 읽습니다. 대시보드의 기본 필터는 켜진 채로 보이고 끌 수 없으며, 그 반대 필터는 이유와 함께 회색으로 두고, 기본 필터도 8개에 셉니다. 숨긴 ad hoc 변수(hide 2)에는 메뉴에서 필터를 넣지 않고 주소에 둡니다. 주소의 필터가 ad hoc 검사에 걸리거나 앞의 8개를 넘으면 패널 위 안내에 이유를 적습니다. 숨긴 선택 변수에는 고르기·되돌리기가 나오지 않습니다. AI에는 키와 연산자만 알리고 값은 알리지 않습니다. 레이블에 맞는 선택 변수(`label_values(…, k)` 질의 변수, 또는 이름이 `k`인 변수)가 있고 값이 그 선택지 안이면 "name 값을 value(으)로 고르기"가, 그 값 하나만 골라져 있으면 "name 되돌리기"(저장된 값, 또는 All로)가 함께 나옵니다.
- **값에서 가는 곳과 AI에게 묻기**: dashboards 모듈이 켜져 있고, 그 사람이 클러스터의 Explore를 열 수 있고, 권한이 이름공간으로 제한되지 않았고, 패널이 콘솔에서 고른 클러스터의 것이면 값 메뉴의 데이터 링크 뒤에 행의 레이블 `pod`, `container`, `service`, `namespace` 가운데 가장 좁은 것으로 만든 "Explore에서 로그 보기", "Explore에서 트레이스 보기", "Explore에서 CPU 보기"가 나옵니다. 가장 좁은 것이 namespace가 아니고 행에 `namespace`가 있으면 그것을 함께 겁니다(Traces의 `service` 질의는 그 이름만으로 충분해서 더하지 않습니다)(패널이 읽는 저장소는 뺍니다. 클러스터에 없거나 그 사람이 읽을 수 없는 저장소는 나오지 않습니다). 레이블 `trace_id`나 `traceID`가 트레이스 ID이고 클러스터에 트레이스 저장소가 있으면 "트레이스 열기"가, 보이는 Prometheus 질의가 지표 이름 하나뿐이고 Metrics 화면이 켜져 있으면 "Metrics에서 이 시리즈 나눠 보기"가 나옵니다. 나눠 보기는 지표 자신의 matcher를 두고 시리즈의 `namespace`, `pod`, `container`, `service`, `node`를 고정하며(다른 레이블은 나눌 수 있게 비워 둡니다) 대시보드 범위로 엽니다. 시계열 점이나 히트맵 칸에서는 그 시각에서 끝나는 버킷으로, 상태 타임라인 블록이나 상태 이력 칸에서는 그 블록·칸의 구간으로, 범례나 표 행에서는 대시보드 범위로 Explore를 엽니다. Prometheus가 필요한 항목은 콘솔이 이미 가진 Prometheus 상태를 쓰며, 보기만 하는 대시보드는 상태를 따로 읽지 않고 가진 것이 없으면 그 항목은 나오지 않습니다. 걸려 있는 ad hoc 필터는 Prometheus·Loki 질의에 같이 들어갑니다. AI가 켜져 있으면 다른 항목이 있는 모든 메뉴의 끝에 "AI에게 묻기"가 나오며, 떠 있는 채팅의 입력칸에 질문(패널 제목, 80자 이하 레이블 최대 8개, 점의 시각이며 값은 없음)만 넣고 보내지 않습니다. 표는 자기 "Ask AI about this row"를 그대로 둡니다. 메뉴를 여는 것만으로는 읽지 않고 모델도 부르지 않습니다.
- **변수를 정하는 클릭** (`panel.ext["kubeast.rowSelect"] = {column, variable}`, 또는 패널 편집기의 "클릭으로 변수 정하기"): 표에서는 그 열의 셀, 파이 차트에서는 범례 이름과 조각, 막대 차트에서는 범주 이름(열은 시리즈 이름이나 `xField` 레이블이어야 합니다)이 버튼이 됩니다. 누르면 대시보드의 변수가 그 값 하나로 바뀌고, 변수의 값을 가진 버튼이 눌린 상태로 보입니다. 대시보드에 있는 변수만 받습니다. 대시보드를 편집하는 동안이나 확대 창에서는 버튼이 아닙니다.

## 신호 연결

`modules.dashboards.signalLinks`(기본 끔)는 클러스터의 신호를 잇습니다. 연결은 질의 풀이 내주므로, 질의 풀을 끄면 연결도 모두 꺼집니다.

| 연결 | 어디서 | 어디로 | 필요한 것 |
|---|---|---|---|
| `logToTrace` | logs 패널의 줄 | 그 줄의 트레이스. 질의 풀이 그 클러스터의 트레이스를 읽고 패널의 클러스터가 지금 고른 클러스터면 Kubeast 트레이스 화면, 아니면 `traceUrl` 주소 | 줄의 trace ID |
| `logToPod` | logs 패널의 줄 | 지금 고른 클러스터의 Pod 서랍 | 줄의 Namespace와 Pod |
| `spanToLogs` | 트레이스 화면의 스팬 | LogQL 질의 하나를 연 Explore | 스팬의 Namespace, 그리고 Pod나 서비스 |
| `spanToMetrics` | 트레이스 화면의 스팬 | 목록에서 고른 질의 하나를 연 Explore | 스팬의 서비스, 또는 Namespace와 Pod |
| `spanToPod` | 트레이스 화면의 스팬 | Pod 서랍 | 스팬의 `k8s.namespace.name`과 `k8s.pod.name` |
| `podToTraces` | Pod 서랍의 Traces | 그 Pod 서비스의 Tempo 검색을 연 Explore | 그 클러스터의 트레이스 저장소(`features.traceStore`) |
| `exemplarToTrace` | 시계열 패널의 점 | 그 점의 트레이스 | exemplar 쪽이 이 스위치를 따릅니다 |
| `spanToAddress` | 트레이스 화면의 스팬 | `manual.valueLinks`에 적은 주소(`{attribute, title, url}`, 최대 20개. `url`은 http나 https이고 호스트 뒤에 `{{value}}`가 한 번, `user@` 없음)의 `{{value}}` 자리에 그 스팬 속성의 값을 넣은 것 | 그 속성이 있는 스팬. 누르면 그 값이 그 주소로 나갑니다. 목록은 설치 관리자만 적습니다 |

모드는 클러스터마다 하나입니다(`mode`, `clusters`).

- `off`: 연결이 없습니다. 콘솔 자체의 트레이스 연결(`features.tracing`)은 그대로입니다.
- `auto`: 콘솔이 이미 읽는 값으로 규칙을 만듭니다. 로그 라벨은 `features.logSearch.labels`, 스팬의 Namespace 속성은 `features.traceStore.attributes.namespace`, trace ID 라벨은 `features.tracing`입니다. 비워 둔 라벨은 Loki가 OTLP를 적는 이름입니다. `service.name`은 `service_name`이 됩니다. `manual`에 적은 규칙은 그 위에 덮습니다.
- `manual`: `manual`의 규칙만 씁니다. `logs`와 `metrics`는 Grafana의 trace to logs·trace to metrics 칸과 같습니다. 태그(`{key: 스팬 속성, value: 라벨}`), 스팬 시작·끝의 여유, trace ID·스팬 ID로 거르기, 직접 쓴 질의, 제목입니다. 직접 쓴 질의는 자리 표시 `${__tags}`, `${__trace.traceId}`, `${__span.spanId}`, `${__span.name}`, `${__span.duration}`, `${__span.tags.<속성>}`을 받습니다. 값은 `"…"` 문자열 안의 글로 적히므로, 자리 표시는 큰따옴표 안에 씁니다.

`kinds`는 한 종류를 모든 클러스터에서 끕니다.

연결마다 읽는 것은 이렇습니다.

- **스팬의 로그**: 스팬의 Namespace 라벨과 Pod나 서비스 라벨로 찾습니다. 컨테이너 라벨이 있으면 그것도 씁니다. 시간은 스팬의 시간과 앞뒤 2초입니다. 콘솔이 줄에서 trace ID를 읽으면, 질의는 그 스팬의 트레이스 줄만 남깁니다(`| trace_id="…"`). 아니면 그 시간의 Pod나 서비스 줄이며, 화면은 열기 전에 근사 결과라고 알립니다.
- **스팬의 지표**: 스팬 서비스와 라우트(`http.route`, 없으면 스팬 이름)의 TraceQL 지표입니다. 요청 비율, 오류 비율, p95 시간을 봅니다. 그다음 그 Pod의 cAdvisor CPU와 메모리를 봅니다. 지표 저장소에 Tempo나 OpenTelemetry Collector의 스팬 지표가 있으면 그것도 봅니다. 시간은 스팬의 시간과 앞뒤 2분이고, 질의는 하나씩 Explore에서 엽니다.
- **Pod의 트레이스**: 그 Namespace에서 그 서비스(`resource.service.name`, 콘솔이 Pod의 서비스를 정하는 규칙)를 TraceQL로 찾습니다. 시간은 트레이스 저장소의 기본 범위입니다.
- **콘솔의 로그 검색**: 모듈이 켜져 있고 클러스터에 트레이스 저장소가 있으면 줄의 트레이스는 같은 화면 위의 Kubeast 트레이스 화면으로 열립니다. 전에는 `features.tracing`의 주소로 열렸습니다. 모듈이 꺼져 있거나 트레이스 저장소가 없으면 그대로입니다.
- **대시보드 화면의 떠 있는 채팅**: 화면마다 자기가 보여 주는 것을 알립니다. 대시보드는 패널을 하나씩 알립니다. 제목과 종류, 읽기의 상태, 패널이 보내는 질의("Show queries"가 보여 주는 모양: 참조, 데이터 소스, 식. 패널을 읽기 전에는 문서에 적힌 식, 읽은 뒤에는 변수를 채운 식. 식은 300자에서 자르고 패널마다 넷까지, 나머지는 개수만)를 알리며 값은 알리지 않습니다. 시간 범위는 대시보드와 함께 알립니다. 대시보드가 크면 이 화면의 layer를 8 KiB 안에 두려고 뒤쪽 패널의 질의를 빼며, 뺀 패널은 `queries_omitted`에 개수를 남깁니다. 읽지 못한 대시보드(없음, 거절, 실패), 편집기의 초안(제목과 종류별 패널, 저장하지 않은 변경 여부, 마지막 저장의 답), 이력(버전, 열어 둔 버전, 마지막 복원의 답), 가져오기(Check와 Import의 답과 보고서의 숫자)도 같은 방식으로 알립니다. 페이지 아래의 탭이나 표(Alerts의 Rules·Incidents·Silences, RED 표, 기록에서 연 버전, 템플릿 탭)는 `part`로 등록되어 채팅에는 레이어의 `kind`(`part`, 안내는 `notice`, 창은 `window`)와 함께 창과 다른 절로 어느 창보다 앞에 알려지고(열린 창이 없으면 창 절도 "맨 위" 표시도 없습니다) "맨 위 창"으로 말해지지 않으며, 한 화면의 둘째 base 레이어도 같은 방식(source `PageBase`)으로 남깁니다. 기록의 버전을 읽지 못하면 `history-version-failed`로, 거절이면 `history-version-refused`로 보입니다.
- **패널 메뉴의 "이 패널을 AI에게 묻기"**(AI가 켜져 있을 때 보임)는 떠 있는 채팅을 열고 입력칸에 "이 패널: <제목>"을 채웁니다. 아무것도 보내지 않으며, 질문을 마저 쓰고 보내는 것은 사람입니다.
- **떠 있는 채팅**: 트레이스 화면은 채팅에 트레이스, 읽기가 끝난 모양, 열려 있는 스팬과 그 연결의 상태(묻는 중, 꺼짐, 실패, 근사, 질의 이름)를 알립니다. 속성 값, 질의, 주소는 알리지 않습니다.

안전 규칙은 셋입니다.

- 스팬 로그 연결 전에 질의 풀이 로그 저장소의 라벨 이름을 읽고, 저장소에 없는 라벨은 뺍니다.
- Namespace 조건과 Pod나 서비스 조건이 없으면 질의를 만들지 않습니다. 화면은 까닭을 보입니다. trace ID 없음, Namespace 속성 없음, 라벨 없음, 저장소 꺼짐, 권한 없음 가운데 하나입니다.
- 연결은 데이터를 들고 가지 않습니다. 간 곳에서 그 사람으로 같은 길과 같은 Namespace 규칙으로 다시 읽습니다. LogQL에는 Namespace 매처를 넣고, Prometheus에는 `queryPool.namespaceScope`의 Namespace 주입을 쓰며, Tempo에는 트레이스 읽기의 범위를 씁니다. Namespace로 한정된 권한은 자기 Namespace의 연결만 받습니다. `queryPool.namespaceScope`가 꺼져 있으면 질의 풀이 그 권한의 트레이스 읽기를 모두 거절하므로, 그 권한의 스팬 로그·지표 연결과 Pod의 트레이스 연결(`spanToLogs`, `spanToMetrics`, `podToTraces`)은 그 까닭과 함께 꺼지고, 콘솔 로그 검색의 Trace 링크와 Pod 서랍의 Traces는 `features.tracing`의 주소를 그대로 씁니다.

비용은 이렇습니다.

- 연결을 그릴 때는 아무것도 읽지 않습니다. 스팬의 연결은 누를 때 한 번에 한 종류만 묻습니다. logs 패널은 클러스터의 연결을 5분에 한 번 묻고, 이때 저장소는 읽지 않습니다.
- 라벨 이름은 클러스터와 Namespace 범위마다 1분에 한 번(클러스터 전체를 가진 사람끼리는 한 번의 읽기를 나누고, Namespace로 한정된 권한은 같은 Namespace 묶음끼리만 나눕니다), 스팬 지표 이름은 5분에 한 번 읽습니다. 같은 때 여럿이 물어도 한 번만 읽습니다.
- 누르면 질의 하나를 엽니다. 그 질의는 로그 검색의 한도와 한 사람의 1분 한도를 그대로 따릅니다. 연결을 묻는 것도 그 사람의 풀 읽기 하나(`perPersonPerMinute`)를 씁니다.
- 연결은 읽기라서 감사 행을 남기지 않습니다. 눌러서 연 질의는 다른 로그 읽기처럼 자기 행을 남깁니다.

저장소마다 갖출 것은 이렇습니다. 로그 저장소에는 Namespace 라벨과 Pod나 서비스 라벨이 있어야 합니다. Pod는 `features.logSearch.labels.podInMetadata`일 때 구조화 메타데이터여도 됩니다. 정확한 줄을 얻으려면 trace ID도 라벨이나 구조화 메타데이터로 있어야 합니다(Loki의 OTLP 수신이 적는 `trace_id`). 스팬에는 resource 속성 `k8s.namespace.name`, `k8s.pod.name`, `service.name`이 있어야 합니다. OpenTelemetry Collector의 `k8sattributes` 프로세서가 이 속성을 더합니다. Prometheus에는 cAdvisor의 `container_cpu_usage_seconds_total`과 `container_memory_working_set_bytes`가 `namespace`, `pod` 라벨과 함께 있어야 합니다.

AI는 `dashboards_signal_links`로 같은 길, 같은 함수, 같은 한도를 거쳐 같은 연결을 따라갑니다.

## Exemplar

exemplar는 측정 표본 가운데 그 값을 낸 트레이스를 적은 것입니다(신호 연결 ⑥, 지표의 점에서 그 트레이스로). 질의의 exemplar는 아래가 모두 맞을 때 그립니다.

- 질의가 **Exemplars**를 켠 Prometheus 범위 질의입니다(패널 편집기, 또는 문서의 `exemplar: true`. 가져온 Grafana 질의는 자기 값을 가져오며, instant 질의는 Grafana처럼 읽지 않습니다).
- 패널이 탭이 보이는 동안 화면 가까이 있는 time series 패널입니다. 다른 읽기와 같은 조건입니다.
- 클러스터의 신호 연결 모드(`modules.dashboards.signalLinks`)가 off가 아니고 `kinds.exemplarToTrace`가 false가 아닙니다. 아니면 질의 풀은 아무것도 읽지 않고 까닭을 알리며, 패널은 "질의 보기"에서 그 까닭을 보입니다.
- 클러스터의 Prometheus가 exemplar를 두고, 그것을 내는 것이 있습니다([대상 클러스터 요구 사항](cluster-requirements.md#exemplar-대시보드의-exemplar-점)).

읽는 방법: 질의 풀의 `prometheus/query_exemplars`를 패널의 시리즈 읽기와 같은 범위와 step으로 읽습니다. 그래서 같은 질의를 묻는 패널 둘은 읽기 하나를 나누고, 같은 범위의 새로고침은 다시 읽지 않습니다. 읽기 하나는 그 사람의 1분 Prometheus 읽기 하나를 쓰고(꺼져 있다는 답은 쓰지 않음), 다른 읽기처럼 한정된 권한의 네임스페이스에 묶이며, 10초에 끝나고, 8 MiB를 넘는 저장소 답은 너무 넓다고 거절합니다. 시리즈마다 step 하나에 exemplar 하나(가장 큰 값. 100단계를 넘으면 더 넓은 칸 100개)를, 모두 합쳐 500개를 남기고 몇 개를 뺐는지 알립니다. 꺼져 있다고 답한 클러스터에는 1분 동안 다시 묻지 않습니다. 다른 Prometheus 읽기처럼 감사 행을 남기지 않습니다.

그리는 방법: 패널마다 최근 것부터 점 1,000개까지를 시리즈 뒤에 그림의 캔버스에 마름모로 그립니다. 글자 색으로 칠하고 패널 색으로 테두리를 두르며, 강제 색 모드에서는 시스템 색을 씁니다. y축을 넘는 값은 축 끝에 그립니다. 점 위에 마우스를 올리거나 그림에서 `[`, `]` 키를 누르면 그 점의 시리즈, 값, 시각, trace ID, 다른 레이블이 보이고, 누르거나 Enter를 누르면 콘솔에서 고른 클러스터로 트레이스 보기(`?trace=<id>`)가 열립니다. 다른 클러스터를 읽는 패널은 그 클러스터에서 엽니다(`?trace=<id>&traceCluster=<cluster>`). 읽기는 본인 권한으로 가므로 거기서 읽을 수 없는 것은 그 클러스터의 거절이고, 이 보기에는 span 링크가 없습니다(링크는 콘솔에서 고른 클러스터의 화면으로 가기 때문입니다). 그림의 요약은 점이 몇 개인지와 키를 말하고, 표 보기는 점을 나열하며 trace ID마다 버튼을 둡니다. 한도를 넘어 빠진 점은 패널 아래 안내에서 세고, 읽기가 실패하면 그것도 거기서 알리며 시리즈는 그대로 그립니다.

## 덜 읽기

- 범위 질의를 새로 고치면 범위의 끝만 저장소에 묻습니다. 탭마다 읽은 범위를 들고 있다가(전체 40만 점까지, 로그아웃하면 지움) 같은 질의가 같은 간격으로 시간만 앞으로 가면, 들고 있는 범위의 끝에서 10분 전부터(짧은 범위는 더 짧게) 읽어 붙입니다. 질의 풀이 시리즈 200개에서 자른 답, 한 건만으로 40만 점을 넘는 답, 들고 있던 것과 다른 네임스페이스로 읽은 답, `@ start()`나 `@ end()`가 든 질의는 들고 있지 않고 전체를 읽습니다. 사람 사이에는 아무것도 나누지 않습니다.
- 읽기의 모든 캐시 키에 클러스터와 저장소 이름(`source`)이 들어갑니다. 이름이 비어 있으면 그 클러스터의 기본 저장소입니다.
- 범위가 1시간을 넘는 로그 패널은 가장 최근 15분을 먼저 읽고, 필요한 줄이 아직 모자랄 때만 6시간 전, 12시간 전, 24시간 전까지의 구간과 나머지를 차례로 읽습니다. 1시간 이하는 한 번에 읽습니다. 지난번에 패널을 채우지 못한 조용한 스트림은 한 번에 읽으므로 읽기 횟수가 전과 같습니다.
- 한 사람의 탭 여러 개가 같은 읽기를 동시에 하면 저장소는 두 번쯤 읽습니다. 그 읽기를 기다리던 마지막 사람이 화면을 떠나면 저장소에서도 취소됩니다(질의 풀의 질의 캐시가 읽기를 기다리는 사람의 컨텍스트로 돌립니다).
- 읽는 데 2초 이상 걸렸거나 5만 점 이상이 돌아온 패널은 머리말에 타이머 표시를 보이고, 질의 목록에 읽기마다 시간·점·시리즈 수를 적습니다. 범위 읽기는 저장소에 `stats=all`을 묻고, 그 줄에 저장소가 읽었다고 알려 준 샘플 수(`totalQueryableSamples`, 새로 고침이 읽은 횟수만큼 더함)도 적습니다. 저장소가 알려 주지 않으면 그렇다고 적고 숫자를 지어내지 않습니다.
- 읽기가 1초 넘게 진행 중이면 패널 머리에 취소 버튼이 나타나고, 대시보드의 새로고침 버튼은 진행 중인 읽기를 모두 취소하는 버튼으로 바뀌며, Explore는 질의 옆에 취소 버튼을 보입니다. 취소하면 브라우저의 요청이 끊깁니다. 저장소의 일도 함께 멈추지만, 같은 읽기를 기다리는 다른 사람이 있으면 그 사람을 위해 계속됩니다. 각 읽기는 이전에 가졌던 답으로 돌아가므로 패널은 마지막 값을 계속 그립니다(전에 보이던 "새로고침 실패" 줄은 취소 중에는 사라집니다). 이전 답이 없던 패널은 읽기를 취소했다고 알리고 다시 시도를 내놓습니다. 같은 질의를 보내는 패널들은 읽기 하나를 나눠 쓰므로 한 패널에서 취소하면 모두 멈춥니다. 1초 안에 끝나는 읽기에는 버튼이 보이지 않습니다.
- 답이 시리즈 200개나 점 20만 개를 넘는 시계열 패널은 "그래도 보기"를 누르기 전에는 그리지 않습니다.
- 두 패널에 같은 질의가 있으면 편집기의 Layout 탭이 알려 주고, 공유 버튼을 누르면 두 번째 질의가 첫 번째 질의를 읽습니다(`ext.sharedFrom`). 두 패널이 그 질의에 같은 간격을 주면 저장소를 한 번만 읽습니다.
- AI가 대시보드를 쓸 때 검사가 두 번 쓰인 질의와 각각 공유할 수 있는 패널을 알려 줍니다(계획의 `duplicate_queries`).
- `kubeast_query_origin_reads_total`은 질의 풀의 읽기를 화면, 패널 종류, 호출자별로 셉니다(`docs/ko/metrics.md`). AI가 tool-server로 읽는 메트릭·로그·트레이스(풀을 지나지 않으므로 k8s-service 자체 경로에서 셉니다)와 대시보드 검사(풀을 지남)는 호출자 `ai`로 셉니다.

## 목록, 서비스 맵, 그리드

다섯 종류는 질의 없이 콘솔 경로 하나를 스스로 읽고, 여섯째는 패널 자신의 질의를 보입니다.

| 종류 | 읽는 것 | 볼 수 있는 것 | 옵션(Grafana에 있으면 그 이름) |
| --- | --- | --- | --- |
| alertlist | 패널 클러스터의 알림 인박스(`/alerts`) 첫 페이지, 최신순 | 인박스가 보여 주는 것만: 그 클러스터에서 알림 조사가 켜져 있고 인박스의 권한이 있어야 하며, 거절은 패널이 말합니다 | `maxItems`(10, 최대 50), `status`(비우면 해소 안 된 것, 즉 firing 다음 stale로 Grafana 기본이 normal을 끄는 것과 같음; firing, stale, resolved, all; Grafana의 `stateFilter`는 normal만 켜면 resolved, normal과 다른 상태가 같이 켜지면 all로 읽음), `alertName`(서버가 이름·라벨·주석에서 찾음), `severity` |
| dashlist | 대시보드 목록의 첫 페이지만 | 볼 수 있는 대시보드: 공유됐거나 내 것, 읽을 수 있는 클러스터의 것 | `maxItems`, `query`, `tags`, `folder` |
| annolist | 클러스터 타임라인의 이벤트, `showRollouts`면 롤아웃도 | 그 클러스터에서 타임라인이 읽게 하는 것 | `limit`, `type`(Warning이나 Normal), `onlyInTimeRange`(아니면 최근 하루; 지난 범위는 그 시작부터 지금까지 읽어 범위로 자름), `showRollouts` |
| nodeGraph | 대시보드 범위로 `GET /namespaces/{namespace}/resource-graph?include=calls` | Resource Graph가 보여 주는 호출: `features.callGraph.enabled`가 꺼져 있으면 패널이 그렇다고 말하고 그리지 않습니다. 재생은 그래프의 호출 층을 한 층씩 차례로 보여 줄 뿐 시간에 따라 호출을 다시 재생하는 것이 아니며, 더 읽는 것도 없습니다 | `namespace`(이름이나 `$namespace` 같은 변수), `errorsOnly`, `unit`(`workload`, `service`, `namespace`: 상자 하나가 뜻하는 것), `colourBy`(`failure`나 `latency`), `failCritPercent`(5), `latencyCritMs`(1000), `maxNodes`(100, 바쁜 순) |
| issues | 패널 클러스터의 `GET /cluster/issues`: 콘솔의 점검 결과, 문제인 것부터 처음 `maxItems`개 | 점검이 보여 주는 것: 네임스페이스로 제한된 권한은 서버가 그 범위로 제한하고, 거절은 패널에 말해 줌 | `maxItems`(10, 최대 50), `severity`(`critical`, `warning`, `info`, 비우면 전체), `namespace` |
| datagrid | 패널의 질의, 표와 같음 | 질의가 있는 다른 패널과 같음 | 표의 필드 옵션 |

- **행과 링크**: 알림은 누르면 알림 인박스(지금 조사 버튼이 있는 곳)에서, 대시보드는 그 대시보드가 열립니다. 주석 목록은 아직 자체 주석 저장소가 없어, 클러스터 타임라인이 말하는 일어난 일을 보이고 그 출처를 목록 아래에 적으며, 가져온 패널의 주석 태그와 `onlyFromThisDashboard`는 쓰지 않습니다. 끝난 지 1분이 넘은 범위는 범위가 시작된 뒤의 최근 이벤트 500개를 읽고, 읽지 못한 이벤트가 있을 수 있으면, 목록이 담을 수 있는 행보다 적게 왔거나 하나도 남지 않았을 때도 그렇다고 말합니다. 새로 고침 버튼은 대시보드의 자동 새로 고침이 꺼져 있어도 알림·대시보드·주석 목록과 서비스 맵을 다시 읽습니다.
- **서비스 맵**: 워크로드, 서비스, 파드 밖 끝마다 상자, 호출마다 곡선이며 호출하는 쪽이 왼쪽입니다. 호출은 최대 100개(서버의 자르기이며 "n of m"으로 말함). 실패 중인 워크로드(호출 그래프의 의심 대상) 상자는 테두리가 굵고 이름 앞에 "!"가 붙으며, 실패한 호출은 점선으로 요청의 5% 이상이면 빨강, 첫 실패부터 노랑입니다. 호출마다 요청 수·실패 비율·p90이 툴팁과 화면 낭독용 목록에 있습니다. 호출 그래프가 읽지 못한 출처(`resource.networkflow.read` 없는 트래픽 선, Prometheus 없음)는 그림 아래에 적습니다. 답은 AI 도구 `resource_graph`가 `include=calls`로 읽는 것과 같아 그림과 AI의 답이 맞습니다.
- **데이터 그리드**: 시점마다 행(최신 200개), 시리즈마다 열(앞의 50개)이며 열은 스프레드시트처럼 글자로 부르고 칸은 읽은 값을 필드 단위로 보입니다. 열 머리를 누르면 그려진 행을 그 열로 정렬하고(다시 누르면 반대로, 또 누르면 원래 순서이며 저장하지 않음), 가져온 `selectedSeries`는 그 시리즈 하나만 보입니다. 고칠 수 없습니다. Grafana의 datagrid는 저장소에 없던 값을 쓰게 되고, 시리즈별 한 줄은 표 패널이 합니다. 답에 시리즈나 값이 많으면 편집기가 표 옆에 제안합니다.
- **색과 모드**: 모든 색은 테마 토큰이라 모든 색 모드(강제 색상 포함)가 그립니다. 상태는 글자로도 있습니다(알림 상태, 이벤트 종류, 서비스 맵의 표시와 점선).
- **부하**: 목록 패널은 화면 가까이 오면 한 번 읽고 그 뒤 대시보드의 새로 고침이 도는 동안 알림 목록은 30초, 대시보드·주석 목록·점검 패널은 60초마다 읽고(새로 고침이 꺼졌거나 멈추면 스스로 다시 읽지 않음), 탭이 숨겨졌거나 패널이 화면 밖이면 읽지 않고, 옵션이 같은 패널은 한 읽기를 나눕니다. 이 읽기는 패널 질의에 거는 동시 6개에 들지 않습니다. 서비스 맵은 대시보드 범위를 분 단위로 맞춘 경로 읽기 하나라 10초마다 새로 고치는 대시보드도 분에 한 번 읽습니다. 서버는 트레이스에 Prometheus 질의를 최대 1+4개, 트래픽 선에 최대 5개 보냅니다. 거절(403)된 읽기는 그 패널의 타이머를 멈춥니다.
- **AI가 아는 것**: 플로팅 채팅은 목록 패널의 상태와 행 수, 서비스 맵의 호출 수(호출 그래프가 꺼져 있으면 꺼져 있다는 것)만 받고 알림·대시보드·이벤트·서비스 이름은 받지 않습니다. AI는 자기 도구(`issues`, `resource_graph`, 타임라인)로 같은 데이터를 같은 권한으로 읽으며 서비스 맵 전용 채팅 도구는 없습니다. 차트 종류 제안은 데이터 그리드를 내놓고, 목록 넷은 질의가 없어 제안하지 않습니다.
- **서비스 맵 옵션**: 선은 호출의 `failCritPercent`% 이상이 실패하면(`colourBy: latency`면 p90이 `latencyCritMs` 이상이면) 위험 색이고, 그 절반이나 실패한 호출이 하나라도 있으면 경고 색이며, 실패한 호출이 있는 선은 어떤 색이든 점선입니다. `unit: service`는 이름이 같은 워크로드를, `unit: namespace`는 네임스페이스를 상자 하나로 묶고, 같은 두 상자 사이의 호출은 한 선이 되어 요청 수와 실패한 호출을 더합니다. 그래서 실패율은 전체 호출 중 실패한 호출의 비율(요청 수로 가중한 값이며 비율의 평균이 아님)이고 p90은 가장 높은 값입니다(p90은 평균하지 않습니다). 한 상자 안의 호출은 뺍니다. `maxNodes`는 바쁜 상자를 남깁니다. 확대·축소 단추는 최대 4배이고 그림은 스크롤됩니다. 경로가 주는 같은 호출 100개라 읽기는 늘지 않습니다. 찾기·숨기기·한 노드 따라가기는 Resource Graph의 몫이고 이 패널에는 없습니다.
- **박스 플롯과 호스트 맵**: 둘 다 패널 질의가 읽은 시리즈를 그리므로 읽기를 더하지 않습니다. 박스 플롯은 시리즈마다 사분위, 수염(박스 높이 1.5배 안의 가장 먼 값), 이상값 최대 20개를 보이고 박스는 최대 50개입니다. 호스트 맵은 칸을 최대 200개(시리즈 한도) 그리고, 패널의 임계값으로 칠하며 경고(`!`)와 위험(`×`)은 칸 안의 표시와 화면 낭독용 글로도 말합니다. 둘 다 Grafana에는 없는 종류라 내보내면 `type`을 Grafana가 모릅니다.
- **네이티브 히스토그램**: 아직 그리지 않습니다. k8s-service의 Prometheus 읽기는 샘플의 `value`나 `values`만 남겨 네이티브 히스토그램의 `histogram`·`histograms`가 패널에 닿지 않습니다.
- **Grafana 파일**: `alertlist`, `dashlist`, `annolist`, `nodeGraph`, `datagrid` 패널은 위 종류로 가져오며 옵션은 쓰인 대로 두고 같은 `type`으로 내보냅니다. 콘솔이 읽지 않는 옵션(예: 대시보드 목록의 `showStarred`)은 파일에 그대로 남습니다.

## 대시보드 목록

행이 화면에 있는 동안 새로고침이 실패하면 행을 그대로 두고 표 위에 새로고침 실패 줄(`refresh-failed`)을 보이며, 채팅에는 행과 새로고침 실패를 함께 알립니다.


두 낱말 이상의 검색어는 제목에 그 낱말을 모두(순서 무관, 8개까지) 가진 대시보드, 라이브러리 패널, 재생 목록, 저장 보기를 찾습니다. 낱말이 하나면 전과 같습니다.

### 저장 보기와 저장 검색

저장 보기는 Explore 화면에서 다시 열려고 남겨 두는 검색입니다(여는 신호와, 화면이 쓰는 대로의 질의·범위). 대시보드가 아니라 `dash_saved_views`(이주 00050)에 보관합니다.

- **누가 보나**: 보기는 만든 사람만 보거나(private) 공유합니다. 다른 사람의 private 보기는 모든 읽기·쓰기에서 없는 것(404)입니다. 공유 보기는 그 클러스터의 대시보드를 읽을 수 있는 사람이 공유 대시보드처럼 읽습니다. 네임스페이스로 좁힌 권한은 읽기만 하고 바꾸지 못하며, 네임스페이스가 하나도 없는 권한은 읽지 못합니다. 바꾸기·지우기는 만든 사람만 합니다(다른 쓰기 권한자는 403 `owner_only`). 만들려면 그 클러스터의 `resource.dashboard.write`가 필요합니다.
- **API**: `GET /api/v1/dashboards/saved-views?cluster=&signal=&q=&limit=&after=`(한 쪽 최대 200개, state 없음), `GET /saved-views/{id}`(state 포함), `POST /saved-views`(`{cluster, signal, title, visibility?, state}`), `PATCH /saved-views/{id}`(바꿀 칸만: `title`, `visibility`, `state`. 클러스터·신호는 그대로), `DELETE /saved-views/{id}`. `signal`은 `metrics`, `logs`, `traces`, `profiles`입니다. 저장소가 없는 서비스는 404로 답합니다.
- **한도**: 제목 1~100자(같은 사람의 같은 클러스터·신호 안에서 하나뿐, 409 `name_taken`), state는 JSON 객체 16 KiB 이하·20단계 이하, 한 사람당 200개(409 `saved_view_limit`), U+0000 없음.
- **검색**: `GET /api/v1/dashboards/?q=&saved=true`(`saved=1`도 됨)는 대시보드 검색 답에 `saved_views`(최대 20개: id, 제목, 신호, 클러스터, 공개 범위, 소유자. state 없음)를 더합니다. 제목에 `q`가 든 보기이며, 태그·폴더·지표로 찾으면 없습니다. AI 도구 `dashboards_search`가 `saved`로 이를 씁니다. `saved`가 없으면 답은 전과 같습니다.
- **감사**: `dashboard.saved_view.create`, `.update`, `.delete`를 성공·실패 모두 남깁니다. 행에는 제목·신호·클러스터·공개 범위·state 크기만 담고 state는 담지 않습니다.

대시보드 목록(과 옆의 탭)에는 개인 표시 셋과 좁히는 길 둘이 있습니다.

### 즐겨찾기, 최근 본 것, 중첩 폴더

- **즐겨찾기**: 행 맨 앞의 별은 그 대시보드를 나에게 표시합니다. 즐겨찾기한 것이 목록 맨 앞에 오고, 각 묶음 안에서는 바뀐 지 가장 가까운 것부터 보입니다. "즐겨찾기만" 스위치는 그것만 보여 줍니다. 즐겨찾기는 나만의 것입니다. 어느 화면이나 답에도 다른 사람의 즐겨찾기는 나오지 않고, 즐겨찾기에는 그 대시보드를 읽을 수 있다는 조건만 붙습니다. 한 사람이 1,000개까지 즐겨찾기합니다. 즐겨찾기를 빼는 데는 대시보드를 읽는 권한이 필요 없어서, 더 이상 볼 수 없게 된 대시보드의 별도 뺄 수 있습니다. 즐겨찾기는 화면 설정이라 감사 행을 남기지 않습니다. `PUT`과 `DELETE /api/v1/dashboards/{id}/star`가 켜고 끄며, 목록은 `?starred=1`(내 것만)과 `?stars_first=1`을 읽습니다.
- **최근 본 것**: 대시보드를 화면에서 열면(화면이 `?opened=1`로 읽음) 나에게 기록되고, Recent 탭에 마지막으로 연 20개가 가장 최근 것부터 나옵니다. 한 대시보드는 1분에 한 번만 기록하며, 이제 읽을 수 없거나 삭제된 것은 답에서 빠집니다(`GET /api/v1/dashboards/recent`). AI의 `dashboards_get`과 MCP 읽기는 일반 읽기라 기록하지 않습니다.
- **작성자**: "내 대시보드만" 칸은 로그인한 사람의 대시보드만 보여 줍니다(`?author=<내 사용자 id>`, 정확히 일치). 다른 필터와 함께 쓸 수 있습니다. 목록은 소유자 이름을 보여 주지 않고, API와 AI의 `author`는 어떤 사용자 id든 받습니다.
- **중첩 폴더**: `team/web`으로 쓴 폴더는 `team` 안의 `web` 폴더입니다. 목록은 그 경로를 링크로 보여 주고, 하나를 고르면 그 폴더와 그 안의 폴더의 대시보드가 나옵니다. 서비스의 `?folder=`는 전과 같이 정확히 일치합니다. 한 번에 읽는 대시보드는 전과 같이 1,000개까지입니다.

모듈이 꺼져 있으면 이 가운데 아무것도 없습니다. AI의 `dashboards_search`는 내 즐겨찾기를 위해 `starred`와 `stars_first`를 받습니다.

### 최근 삭제

지운 대시보드는 `modules.dashboards.trash.keepDays`일(기본 30일) 동안 행에 남고 되살릴 수 있습니다. Dashboards 화면의 **Recently deleted** 탭은 그 사람이 되살릴 수 있는 것만 보여 줍니다. 공유 중이거나 자기 것이고, `resource.dashboard.write`가 있는 클러스터의 것이며, 그 클러스터에 네임스페이스로 좁힌 권한이 없어야 합니다(대시보드를 바꿀 수 없는 사람은 탭이 보이지 않고 경로는 403으로 답합니다). `GET /api/v1/dashboards/trash`는 최근에 지운 것부터 목록을 주고 각각 `deleted_at`(언제 지웠는지)과 `purge_at`(언제 완전히 지워지는지)를 줍니다. `expires_at`은 임시 대시보드의 끝으로 그대로 남습니다. `POST /api/v1/dashboards/{id}/undelete`는 본문 없이 하나를 되살립니다.

- **돌아오는 것**: 지워진 시점의 버전으로, 같은 ID·소유자·공개 범위로 돌아오고 라이브러리 패널 연결도 다시 이어집니다. 메모는 지워진 동안 대시보드와 함께 남아 있다가(어떤 조회에도 보이지 않음) 되살리면 다시 보이고, 완전히 지워질 때 함께 지워집니다. 되살리면 `dashboard.dashboard.undelete` 감사 행이 하나 남고 실패해도 남습니다(`docs/audit-log-plan.md`).
- **거절되는 때**: 지워지지 않았거나 기간이 지난 것, 다른 사람의 비공개 대시보드는 404, 그 클러스터의 쓰기 권한이나 읽기 권한이 없거나(답이 대시보드 문서입니다) 네임스페이스로 좁힌 권한이면 403입니다. 같은 소유자의 같은 폴더에 지금 같은 이름의 대시보드가 있으면 409 `name_taken`(그쪽 이름을 바꾸거나 지운 뒤 다시), 쓰던 라이브러리 패널이 그 사이 지워졌으면 409 `library_missing`입니다. 거절된 되살리기는 아무것도 바꾸지 않습니다.
- **완전 삭제**: 타이머로 도는 것은 없습니다. 삭제와 성공한 되살리기가 각각 `keepDays`일보다 오래전에 지운 대시보드를 버전·메모와 함께 최대 50개까지 완전히 지우고, 지운 것이 있으면 개수를 담은 `dashboard.dashboard.purge` 행을 하나 남깁니다. 그때까지 기간이 지난 대시보드는 목록에도 되살리기에도 나오지 않고 행에만 남습니다. `keepDays`를 늘리면 아직 지워지지 않은 것이 다시 나옵니다.
- **부하**: 목록은 `keepDays` 안에 지운 행을 한 번 읽는 것이고(최대 500개, spec·source 없이) 탭이 열려 있을 때만 읽습니다. 모듈을 끄면 경로도 탭도 없습니다.

### 팀 공유

- **세 번째 공개 범위**: 대시보드의 공개 범위는 `private`, `shared`, `team` 중 하나입니다. `team` 대시보드는 작성자와, 그 대시보드가 지정한 팀(`teams`, 팀 id 최대 20개, 최소 1개)에 속한 사람 중 그 클러스터의 `resource.dashboard.read`를 가진 사람이 읽고, 그중 `resource.dashboard.write`를 가진 사람이 공유 대시보드처럼 씁니다. 그 밖의 사람은 다른 사람의 비공개 대시보드와 같은 404를 받습니다(모든 읽기·쓰기, 목록, `GET /{id}/scope`).
- **팀의 출처**: 사람의 팀은 관리의 Teams가 정한 값(`auth_users.team`)이고, `auth.oidc.teamSync.enabled`를 켜면 로그인 그룹에서 만든 팀(`auth_user_teams`, 종류 `oidc_team`인 organizations)도 더해집니다(dashboards-service는 이 스위치를 `TEAM_SYNC_ENABLED`로 받습니다). 끄면 dashboards-service는 그 팀을 읽지도 보여 주지도 않아, 손으로 만든 Teams만 있을 때와 같습니다. 고를 팀은 `GET /api/v1/dashboards/teams`가 알려 줍니다.
- **팀은 id로 묶임**: `dash_dashboard_teams`는 `organizations.id`(`team_id`, 외래 키 없음)를 보관합니다. 관리에서 지운 Team을 같은 이름으로 다시 만들면 id가 새로 생겨, 옛 팀에 공유된 것을 읽지 않습니다. 지운 팀은 답에서 빠지고, 작성자가 다음에 저장하면 그 행도 사라집니다.
- **팀은 누가 고르나**: `auth.allowRegistration`이 켜져 있으면 스스로 가입하는 사람이 자기 팀을 고르고, 승인되면 그 팀이 팀 대시보드에 대한 접근이 됩니다(0.9.0 전에는 이 칸이 표시일 뿐이었습니다). 가입을 닫아 두거나, 승인할 때 팀을 확인하세요.
- **기본은 거절**: 팀이 없거나 팀을 읽지 못한 사람에게 팀 대시보드는 보이지 않습니다(작성자 본인 것은 보입니다). 사람에게서 팀을 빼면 다음 요청부터 접근이 끝납니다. 캐시는 없습니다. 제공되지 않는 팀(Teams 목록에 없는 팀, 동기화가 꺼진 동안의 동기화 팀), `team`이 아닌 공개 범위에 붙은 `teams`, 팀 없는 `team`은 400입니다.
- **작성자만**: 팀을 바꾸거나 `team`으로 들어가고 나오는 일은 작성자만 합니다(403, `after.permission` = `owner`). 팀 구성원은 공유 대시보드처럼 내용을 저장하며, `teams`를 빼고 저장하면 팀은 그대로입니다. `team`을 나가면 팀 목록이 지워집니다.
- **감사**: 공개 범위나 팀을 바꾸면 `dashboard.dashboard.update` 행의 `before`·`after`에 `visibility`와, `team`이면 `teams`(팀 이름)가 남습니다. `team`으로 만든 생성도 `teams`가 붙은 일반 생성 행입니다.
- **요청 본문과 답**: 저장은 `teams`를 id 목록으로 보내고, 읽기 답은 `teams`를 `[{id, name, source}]`로 줍니다(`source`는 `manual` 또는 `oidc`). `GET /api/v1/dashboards/teams?q=&limit=`은 `teams`(고를 팀: 어느 클러스터에서든 `resource.dashboard.write`를 가진 사람에게만, 읽기만 가진 사람에게는 빈 목록), `more`, `mine`(호출한 사람의 팀 id, 읽는 사람 모두에게)을 답합니다. 고를 팀은 `q`로 이름 검색하고, 내 팀이 먼저 오며, `limit`(기본 50, 최대 200)에서 잘리고, 더 있으면 `more`가 참입니다. 사람이 가진 팀 수는 고를 팀을 제한하지 않습니다.
- **부하**: 사람이 팀을 몇 개 가져도 목록은 DB를 한 번만 부릅니다(보는 사람의 팀은 목록 질의 안의 하위 질의 하나이고 `team_id` 색인을 탑니다). 자기 것이 아닌 팀 대시보드를 만난 요청은 몇 줄을 확인하든 그 사람의 팀을 한 번만 읽고, 팀 행이 없는 요청은 더 읽지 않습니다. 가져오기는 `private`·`shared`만 받습니다.
- **화면**: 설정 탭은 비공개·공유 옆에 팀을 보이고(Teams 목록이 비지 않을 때만) 팀을 체크박스로 보입니다. 고른 팀이 위에 오고 그 아래에 고를 팀이 이어지며, 이름 검색 칸은 Enter를 누르거나 칸을 벗어날 때만 서비스에 묻고(입력하는 동안은 묻지 않음), 보이는 것보다 팀이 많으면 안내 줄을 보입니다. 동기화된 팀은 고르는 목록과 목록 열·보기 화면의 "팀: a, b"(`visibilityLabel`)에서 `(SSO)`로 표시되고, 내 팀에는 표시가 붙습니다. 팀 목록을 읽지 못하면 팀 선택지를 말없이 없애지 않고 헤더 아래에 이유와 함께 그 사실을 보이며(거절은 `dashboard-teams-refused`, 그 밖의 실패는 `dashboard-teams-failed`) 채팅에는 편집기 레이어로 알립니다. 임시 대시보드 한도도 같은 방식입니다. 404·501은 기능이 꺼진 것이라 아무것도 보이지 않고, 거절은 `dashboard-temporary-refused`, 그 밖의 실패는 `dashboard-temporary-failed`입니다. 앞서 읽은 목록이 있는 채 다시 읽기가 실패하면 선택지는 두고 다시 읽지 못했다는 줄을 보이며(`dashboard-teams-refresh-failed`, `dashboard-temporary-refresh-failed`), 거절이면 선택지를 내립니다.

### 템플릿

대시보드 목록에는 대시보드를 만들 수 있는 사람에게 Templates 탭이 있습니다. Kubeast가 싣는 시작점을 줍니다(워크로드와 파드 상태 템플릿의 파드별 패널은 `namespace` 변수로 고른 한 네임스페이스만 읽고, 서비스 개요는 서버 스팬만 세며 Tempo span metrics 형과 OpenTelemetry spanmetrics connector 형이 있어 탭은 클러스터에 지표가 있는 쪽을 보입니다. 지표 저장소가 없는 설치는 한 줄만 보이고 카드가 없습니다). 쿠버네티스 클러스터 개요, 노드, 워크로드, 파드 상태, 파드 네트워크, 그리고 서비스 개요(요청률, 오류율, p95, 오류율과 p95가 높은 서비스. Tempo의 span 지표 사용)입니다. 템플릿은 Kubeast를 위해 새로 썼고 다른 프로젝트의 대시보드를 복사한 것이 없습니다.

AWS 자원을 그리는 템플릿이 5개 더 있습니다. 클러스터 안의 CloudWatch exporter([YACE](https://github.com/prometheus-community/yet-another-cloudwatch-exporter))를 그 클러스터의 Prometheus가 긁은 지표를 읽습니다. Application Load Balancer, Network Load Balancer, NAT Gateway, RDS 인스턴스, 그리고 exporter 자체입니다. Kubeast는 AWS를 호출하지 않고 AWS 자격을 갖지 않습니다([exporter로 보는 AWS 지표](aws-metrics.md)). `deploy/examples/target-cluster/yace-values.yaml`의 exporter 값이 내는 지표와 라벨 이름을 읽으며, 그 exporter가 없으면 카드에 "데이터 없음"이 보입니다. CloudWatch 값은 5분마다 읽고 5~15분 지난 것이라 이 대시보드들은 5분마다 새로 고칩니다. 선택 지표는 Application Load Balancer의 5xx 수 · 응답 시간 · 활성 연결 수, NAT Gateway의 포트 할당 오류와 버린 패킷, RDS의 남은 저장 공간(Aurora는 내지 않음), exporter의 오류 수입니다. 예시 값은 일부 작업에 `nilToZero`를 걸어서, 이 설정이면 CloudWatch에 자료가 없을 때 '자료 없음'이 아니라 0으로 보일 수 있습니다. NAT Gateway 지표는 아직 확인하지 않았고 그 패널에도 같은 말이 있습니다.

- 탭을 열면 콘솔에서 고른 클러스터의 지표 이름을 한 번 읽어(질의 풀의 labels 경로, 레이블 `__name__`, 템플릿이 읽는 이름만 물음, 5분 보관) 각 템플릿의 질의가 읽는 이름과 맞춰 봅니다. 그 가운데 몇은 정상인 설치에도 시리즈가 없을 수 있어 선택 지표입니다(파드 상태의 컨테이너 대기 사유). 최근 1시간에 없던 선택 지표는 카드에 이름을 보여 주고, 데이터가 생길 때까지 그 패널은 비며, 템플릿 사용을 막지 않습니다. 카드에는 나머지 이름이 클러스터에 모두 있으면 "데이터 있음", 일부가 없으면 "데이터 없음"(없는 이름을 보여 주고 쓸 수 없음), 내가 볼 수 있는 대시보드가 그 템플릿으로 만들어졌으면 "쓰는 중", 이름을 읽지 못했거나 저장소가 목록을 잘랐으면 "확인 안 함"이 보입니다. 판정하려고 패널을 실행하지 않습니다.
- "이 템플릿 쓰기"는 모든 클러스터용(범위 `*`) 비공개 대시보드를 템플릿 이름으로 저장하며, 연 뒤에 `cluster` 변수로 읽을 클러스터를 고릅니다. 이름이 있으면 `-2`, `-3`을 붙이고 태그 `template:<id>`를 답니다. 보통의 만들기이며 감사 행이 남고, 이후 내 것으로 고쳐 저장합니다.
- 그 태그가 있는 대시보드의 기록 화면에는 "템플릿으로 되돌리기"가 보입니다. 확인하면 템플릿의 패널, 배치, 변수, 시간이 대시보드의 것을 바꿔 한 번의 저장으로 최신 버전이 됩니다. 이름, 제목, 폴더, 클러스터, 태그는 그대로이고 이전 버전은 목록에 남습니다.
- AI가 만드는 새 대시보드의 카드는 클러스터에 템플릿이 읽는 지표가 모두 있고 대시보드의 질의가 그 가운데 둘 이상을 공유하면 그 템플릿을 알려 주며, Templates 탭의 그 카드를 여는 링크를 붙입니다. 템플릿은 클러스터의 기본 메트릭 저장소를 읽으므로 그 저장소를 읽는 질의만 셉니다. 사람 권한으로 읽기 두 번(템플릿, 지표 이름)이 들고 모델 호출은 없습니다. 기존 대시보드를 바꾸는 카드는 둘 다 읽지 않습니다.

서비스 개요의 OpenTelemetry 형으로 만든 대시보드에는 **Service details** 단추가 있어 서비스 하나의 옆 창을 엽니다. p95가 가장 높은 엔드포인트와 데이터베이스 호출 10개씩(span 지표 즉시 질의 두 번. 데이터베이스 호출은 `db_system`이나 `db_system_name` 라벨이 있어야 함)과, 트레이스 저장소가 Tempo이면 트레이스 검색 한 번의 가장 느린 스팬을 보여 줍니다. 느린 스팬은 표본입니다. 검색은 트레이스 최대 50개, 트레이스당 스팬 3개를 돌려주며, 나열한 엔드포인트 p95의 중앙값보다 긴 스팬이 대상입니다. 이 창은 열 때의 범위를 읽고 대시보드의 새로 고침을 따라가지 않으며, "다시 읽기" 단추를 누르면 다시 읽습니다.

경로는 `GET /api/v1/dashboards/templates`이며 어느 클러스터에서든 `resource.dashboard.read`가 필요합니다.

## 한도

| 무엇 | 한도 |
| --- | --- |
| dashboards-service의 요청 본문(가져오기 포함) | 1 MiB(넘으면 한도를 적은 413. 게이트웨이를 거치면 게이트웨이가 답하고 감사 행이 없음) |
| 사람이나 AI가 쓰는 대시보드(만들기, 바꾸기, 패치가 만드는 문서) | JSON으로 1 MiB에서 2 KiB 뺀 값(1,046,528바이트) |
| 가져온 원본과 펼친 라이브러리 패널을 포함해 저장되는 대시보드 | 가져오기와 그 미리보기에서는 JSON으로 1 MiB − 2 KiB, 넘으면 413(가져오기의 감사 행에는 `limit_bytes`가 남음, 그런 대시보드는 다시 저장할 수 없으므로). 복원이 저장하는 것은 JSON으로 4 MiB |
| JSON Patch | 연산 100개 |
| 플레임 그래프, 캔버스, 지오맵 | 플레임 그래프는 스택 5,000개에서 사각형 1,500개(1픽셀보다 좁은 것은 뺌), 캔버스는 요소 300개, 지오맵은 표시 500개와 선의 점 5,000개. 나머지는 패널 밑에 개수로 알립니다 |
| 대시보드 JSON의 중첩 깊이(객체와 배열이 서로 안에 든 단계, 문서 자신의 객체가 첫 단계, 넘으면 400) | 64단계 |
| 요청 본문 하나의 JSON 값 수(grafana.com에서 읽은 파일 포함, 넘으면 413). 가져오기와 미리보기는 저장된 것을 다시 저장할 때 이보다 많아져도 413 | 100,000개 |
| 본문, 가져오기, 복원하는 버전의 숫자 | 64비트 부동소수 범위 안(넘으면 400). 지수로 적은 숫자는 위의 크기 한도에서 풀어 쓴 자릿수로 셉니다 |
| 스키마 v2 변환 보고에 담는 경로(넘으면 413) | 8 MiB |
| 파드 하나에서 동시에 다루는 큰 요청: 본문이 64 KiB 이상이거나 길이를 알리지 않은 요청, 내보내기, JSON Patch, 복원, grafana.com 가져오기 | 8개. 그 밖은 기다린 뒤 `Retry-After`와 함께 503. 한 요청이 차례를 기다리는 시간은 모두 합쳐 5초 |
| 파드 하나의 모든 요청이 동시에 다루는 JSON 값 | 요청 본문 100,000개, 저장된 대시보드 100,000개. 같은 대기와 503 |
| JSON Patch의 어느 연산 뒤든 만들어지는 문서의 JSON 값(넘으면 413) | 100,000개, 저장된 대시보드가 이미 더 가지면 그만큼 |
| 제목, 폴더 | 100자 |
| 이름 | 소문자, 숫자, 대시, 63자 |
| 버전 메모 | 255자 |
| 시간축 메모 | 글 500자, 태그 5개(각 30자), 대시보드당 1,000개, 범위 366일, 한 번 읽을 때 500개 |
| 목록 한 쪽 | 대시보드 1,000개, 다음 쪽은 `?after=` |
| 한 사람의 즐겨찾기, 한 사람의 최근 본 것 | 1,000개, 최근 20개 |
| 남기는 버전 | 최근 50개와 그 밖에 30일보다 젊은 것(`modules.dashboards.versions`) |
| 자동 새로고침 | 10초 이상 |
| 패널이 그리는 시리즈 | 200 |
| state timeline 한 줄의 구간, status history 한 줄의 칸 | 400, 120 |
| trend·XY chart 시리즈 하나의 점, candlestick의 캔들 | 1,000, 120 |
| logs 패널이 읽는 줄 | 1,000 |
| LogQL 지표 · TraceQL 지표 질의의 시리즈 | 100 |
| TraceQL 검색이 읽는 트레이스 | 질의의 `limit`(20), 최대 100과 `features.traceStore.maxTraces`(50) |
| ID로 읽는 트레이스의 스팬, 그리는 행 | 300 읽음("나머지 읽기"를 누르면 2,000), 200까지 전부 그림(그 위는 창), 표는 500 |
| 스팬 속성 이름과 값, 한 트레이스의 속성(질의 풀) | 1 KiB, 1 MiB |
| TraceQL 지표의 step | 15초 이상 |
| 한 화면에서 동시에 읽는 패널 | 6 |
| 알림·대시보드·주석 목록의 행 | `maxItems`나 `limit`(10), 최대 50 |
| 서비스 맵의 호출 | 100 |
| 데이터 그리드의 행과 열 | 최신 200행, 앞의 시리즈 50개 |
| 질의 풀의 범위 질의 | 11,000단계 |
| 질의 풀 파드에서 한 사람의 Prometheus 읽기 | 1분에 240번 |
| 질의 풀 파드에서 한 사람이 대시보드를 위해 하는 로그 읽기 | 1분에 60번 |
| AI 도구의 답 | 256 KiB |

대시보드가 저장하는 어느 글이든 U+0000이 든 글과, http·https·경로가 아닌 링크는 거절합니다(400).

## 감사

쓰기마다 성공과 실패 모두 그 액션의 행을 남깁니다. `dashboard.dashboard.create`, `.update`(저장과 JSON Patch), `.delete`, `.restore`, `.undelete`, `.import`, `.purge`(개수를 적은 행 하나), `.expire`(끝난 임시 대시보드)이고 메모에는 `dashboard.annotation.create`, `.delete`, 저장 보기에는 `dashboard.saved_view.create`, `.update`, `.delete`, 재생 목록에는 `dashboard.playlist.create`, `.update`, `.delete`, 라이브러리 패널에는 `dashboard.library_panel.create`, `.update`, `.delete`, `.connect`, `.disconnect`, AI 답 평가에는 `dashboard.ai_feedback.create`입니다. 대시보드 행에는 그 이름, 제목, 폴더, 범위, 공개 범위, 버전, 패널 수가 있으며 질의나 글은 없습니다. 감사 저장소가 행을 받지 못하는 동안 쓰기는 503으로 거절합니다. 읽기, 내보내기, 검사, 미리 보기는 행을 남기지 않습니다. 승인한 AI 쓰기는 AI의 `ai.tool.*` 행이 더해집니다. 칸과 실패 코드는 [감사 로그 계획](audit-log-plan.md) §5-2에 있습니다.

## 탭, 자동 격자, 표시 규칙, 반복, ad hoc 필터

Grafana 13.4의 배치·필터 기능을 문서의 선택 필드로 더한 것입니다(없는 대시보드는 전과 똑같이 열립니다). Grafana v2나 classic JSON을 가져오면 이 필드로 옮기고 내보내면 되돌려 쓰며, 고치지 않은 v2 파일은 바이트 그대로 내보냅니다.

| 기능 | 문서 | 화면 | AI |
| --- | --- | --- | --- |
| 탭 | `tab: true`인 행, 그 뒤 다음 탭까지의 행이 그 탭에 속함 | 탭 막대, 고른 탭만 그려 나머지는 올리지도 읽지도 않음 | 플로팅 채팅이 탭과 고른 탭을 앎 |
| 자동 격자 | 행이나 레이아웃의 `auto`: `maxColumns`(3), `columnWidthMode`, `rowHeightMode`(standard), `fillScreen`(끔) | 들어가는 만큼 열, 너비 모드보다 좁지 않게 | AI 쓰기도 `auto`를 받음(다른 쓰기처럼 검사), 빌더 프롬프트는 아직 가르치지 않음 |
| 표시 규칙 | 패널·행·탭의 `show`: 변수, 시간 범위 크기(미만), 데이터 조건, `match`, `visibility` | 숨기는 것은 그리지 않고 읽지 않음, Grafana처럼 판정: 아직 말할 수 없는 조건(읽지 않은 데이터 조건)은 빼고 나머지를 `match`로 합치며 `hide`는 그것을 뒤집고 남은 것이 없으면 보임. 중첩 수량자나 100 넘는 반복이 든 패턴은 거절(아래) | 채팅이 숨긴 것과 이유, 읽지 않고 남긴 데이터 확인 수를 앎 |
| 섹션 변수 | 행·탭의 `variables`(최대 8개, 이름은 대시보드 변수와 하나로 쓰므로 겹치지 않음) | 구역 머리에 선택기, 구역이 열려 있을 때만 읽음(고른 탭, 접히지 않은 행, 한 번에 12구역까지), 그 구역 패널이 읽고 반복·제목도 쓸 수 있음 | 채팅이 열린 구역과 변수 이름을 앎, 값은 모름 |
| Group by | 변수 종류 `groupby`와 `options`(레이블 이름), 변수 폼에서 편집(직접 쓰거나 클러스터의 레이블 이름을 한 번 읽어 쓰기) | 다중 선택, 질의에는 목록으로 들어감: `sum by ($group) (up)` | 채팅이 고른 것을 앎 |
| 패널 스타일 | 패널의 모양(단위·임계값·색·옵션, 제목·질의·이름·링크는 제외)을 복사해 다른 패널에 붙이거나 이름을 붙여 프리셋으로 저장(최대 20개) | 패널 메뉴의 스타일 복사·붙여넣기·프리셋(편집 모드), 클립보드와 프리셋은 브라우저(`localStorage`)에만 있고 대시보드에 들어가지 않음 | 없음: 모양은 값이 아니고 AI는 전처럼 `dashboards_patch`로 옵션을 정함 |
| 패널 복사 | 패널 메뉴의 "패널을 다른 대시보드로 복사", 다른 대시보드 편집 모드의 "패널 붙여넣기" | 질의와 함께 옴, 대상에 없는 변수를 쓰는 반복·표시 규칙은 빼고, 질의가 쓰는데 없는 변수는 알림 | 없음: `dashboards_patch`가 같은 일을 함 |
| 보는 사람에게 남기는 질문 | 대시보드·행·탭의 `questions`(각 5개까지, 200자, 한 줄). 구조 편집기에서 씀 | 그 부분에 칩으로 보임. AI가 켜져 있고 "Explain this panel"이 요구하는 권한이 있을 때만이고 편집 중에는 없음. 누르면 그 질문을 사람의 말로 담은 요청을 한 번 보내며, 그 부분의 Prometheus 질의 가운데 많아야 4개를 읽음(창에 몇 개 중 몇 개인지 적음). 누르기 전에는 아무것도 묻지 않음. 질의는 패널이 읽는 모양으로 씀(그 부분과 행의 변수, 반복 복사본의 값, 패널의 ad hoc 필터와 단위). 채워지지 않은 변수가 남은 질의는 세기만 하고 보내지 않으며, 자기 시간을 가진 패널은 빼고, 보낼 질의가 없으면 묻지 않고 그렇게 말함. classic 내보내기는 `kubeast:questions`로 보존하고, v2 파일에는 자리가 없어 내보내기가 그렇게 말함 | 누를 때 모델 호출 1번. 질문은 사람의 말 자리에 들어가고 지시문에는 들어가지 않음 |
| 구조 편집기 | 편집 모드의 "구조" 버튼 | 첫 행 위의 패널과 각 행·탭의 양식: 행을 탭으로, 자동 격자(열·너비·높이·화면 채우기), 표시 규칙(보이기·숨기기, 모두·하나, 조건), 변수. 패널 규칙은 목록에서 골라 정함. 검사는 서비스와 같아서 통과한 양식은 거부되지 않음. 초안을 바꾸고 저장해야 씀 | 없음: 탭·격자·규칙은 문서이고 AI 쓰기가 전처럼 받음 |
| 반복 | 패널의 `repeat`(방향, `maxPerRow`), 행·탭의 `repeat`(변수 이름) | 값마다 한 장, 최대 12장, 나머지는 "n개 더"로 셈, 각 장은 화면 근처에서만 읽고 동시 6개 | 채팅이 장 수와 빠진 수를 앎 |
| ad hoc 필터 | `adhoc` 종류 변수(`filters`, `baseFilters`) | 칩으로 보이고 주소에 `var-이름=키\|연산자\|값`, Prometheus·Loki 질의의 선택자에만 써 넣음 | 채팅이 적용된 필터를 앎 |
| Group by, switch | 변수 종류 `groupby`(형식이 없으면 쉼표 목록)와 `switch` | 다중 선택과 체크 상자 | 채팅이 값을 앎 |

필터는 라벨이 일반 이름이고, 연산자가 `=`, `!=`, `=~`, `!~`, `=|`, `!=|` 중 하나이고, 값마다 256자 이하이며 제어 문자가 없을 때만 보냅니다. 값은 큰따옴표 문자열 안에 `\`, `"`, 줄바꿈을 이스케이프해 써 넣으므로 문자열이나 선택자를 닫을 수 없습니다. 필터는 최대 8개이며 거부되거나 넘친 것은 변수 아래에 알립니다.

**데이터 조건.** 데이터를 묻는 규칙은 패널의 첫 Prometheus·LogQL 지표 질의를 범위 끝에서 즉시 질의 1회로 읽어 판정합니다(행·탭은 첫 패널 3개를 묻고 하나라도 값이 있으면 참). 열린 구역에 있는 패널·행·탭만, 편집 모드에서는 보내지 않습니다. 한 번 새로고침에 최대 12회, 같은 질의는 한 번이며, 넘친 대상은 알 수 없음으로 두고 그립니다. 채팅은 남긴 수를 압니다. 읽기가 오기 전에는 그리므로 저장소가 느려도 패널이 숨지 않습니다. 읽기는 패널과 같은 한도(대시보드 전체 동시 6개, 반복된 장 포함)를 지납니다.

**부하.** 새 읽기에는 상한이 있습니다. 확인 읽기 계획당 12회(새로고침·탭 바꿈·행 펼침이 계획을 다시 만듭니다), 섹션 변수는 열린 구역만(12구역까지, 변수 선택지는 변수 캐시에 1분), Group by의 레이블 이름은 변수 폼에서 버튼을 눌렀을 때만 1회(50개까지). 스타일·프리셋·패널 복사는 아무것도 읽지 않습니다.

**이 버전의 한계.** 자동 격자 열은 Grafana v13.4.0처럼 192(narrow)·448(standard)·768px(wide)입니다. 탭 안의 탭은 중첩으로 두지 않습니다: 가져올 때 그렇게 알리고 그 탭들은 바깥 탭의 막대에 들어갑니다. 행 안의 탭도 같고, 그 행 뒤의 행은 마지막 탭에 들어갑니다. 변수로 반복하는 행·탭 안에서 같은 변수로 반복하는 패널은 행 값마다 복사본 하나, 다른 변수면 쌍마다 하나입니다. 100을 넘는 반복(또는 3개를 넘는 유한 반복)이 든 ad hoc 정규식은 보내지 않습니다. Prometheus가 RE2로 돌리므로 중첩은 거절하지 않습니다. 화면이 되돌림 엔진으로 돌리는 표시 규칙의 패턴은 수량자가 붙은 그룹 안에 깊이와 상관없이 수량자(`*`, `+`, `?`, `{n}`)나 `|`가 있거나, `*`·`+`가 3개를 넘거나, 값이 128자를 넘으면 읽지 않습니다(규칙은 알 수 없음이 됩니다). `by`·`without`·`on`·`ignoring` 목록에 들어가는 자리가 질의에서 목록으로 읽히면 변수 값은 라벨 이름이어야 하며 아니면 질의를 보내지 않습니다(키워드와 `(` 사이에 주석이 끼면 작성자가 쓴 custom 값은 목록으로 읽지 않습니다). 쿼리 변수 값은 문자열 밖 다른 자리에서도 숫자·기간·이름이어야 합니다. 채팅은 ad hoc 필터의 키와 연산자만 알고 값은 모릅니다. 편집하는 동안 규칙이 숨긴 패널과 고르지 않은 탭의 패널은 읽지 않는 상자입니다.

**Grafana v2로 내보내기.** v2 파일에서 가져와 고친 대시보드는 탭·자동 격자·표시 규칙에서 고친 것을 그 파일에 되써 줍니다: 행·탭의 표시 규칙, 탭 제목, 자동 격자 설정, 패널의 표시 규칙이 파일 레이아웃의 같은 노드에 들어갑니다. 행을 탭으로(또는 반대로) 바꾸거나 행·탭 수를 바꾼 것은 파일 자체 레이아웃에 자리가 없어 내보내기 보고서에 알리고 파일 것을 둡니다. 섹션 변수는 classic JSON에 `kubeast:variables`로 쓰이고 v2 파일에는 자리가 없으며, 고친 대시보드의 내보내기가 그렇게 알립니다. 이번 판에서 하지 않은 것: 라이브러리 패널(S7 7-7, 따로 만듦).

## 문서

대시보드는 `apiVersion: kubeast.io/dashboards/v1alpha1`, `kind: Dashboard`인 JSON 문서입니다. 서버의 모델에서 만든 JSON Schema와 예시는 [`services/dashboards-service-go/schema`](../../services/dashboards-service-go/schema/README.md)에 있습니다.


**잠금.** `spec.ext.editable: false`(Grafana의 `editable`)는 실수로 고치는 것을 막습니다. 권한이 아니라서 쓸 수 있는 사람은 누구나 풀 수 있습니다. 설정에 "Lock this dashboard"가 있고, 잠긴 대시보드는 "Locked"를 보이며 확인 뒤 "Unlock"(`/spec/ext/editable`의 JSON patch 하나)이 됩니다. 고치기 단추는 대시보드 화면에서 숨습니다. 편집기에서는 설정에서 잠금을 끄는 유일한 길이므로 Save가 남고 Delete만 숨습니다. 잠긴 대시보드에 update(`PUT`: 이름, 이동, 공개 범위, 팀 포함), patch, 버전 복원, 삭제를 하면 `editable`만 바꾸는 것을 빼고 409 `dashboard_locked`로 답하며, AI의 patch와 버전 복원은 승인 카드를 만들지 않고 잠겼다고 말합니다. 막지 않는 것: 가져오기와 복사(새 행), 삭제 취소와 휴지통 비우기, 임시 대시보드의 만료, 주석·즐겨찾기·재생 목록·라이브러리 패널의 편집(문서는 같지만 잠긴 대시보드의 모양이 바뀝니다). 감사 행 `dashboard.dashboard.update`는 잠금이 바뀌면 `locked`를 적습니다. 앞서 `editable: false`로 가져온 대시보드는 이 버전부터 잠깁니다.
