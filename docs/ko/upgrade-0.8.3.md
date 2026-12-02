[English](../upgrade-0.8.3.md) | **한국어**

# 0.8.2에서 0.8.3으로 업그레이드

**손 써야 하는 변경: 차트 값에는 없음.** 새 스위치 `features.sharedWatch.listReads`와 `ai.attachments`는 기본으로 꺼져 있고, `ai.causeMode`와 `ai.logReadWhole`도 계속 꺼져 있습니다. Deployment · StatefulSet · DaemonSet의 `resource.<kind>.edit`를 가진 역할은 업그레이드가 끝나는 대로 Restart · Scale · Set image 단추를 봅니다([1.4](#14-워크로드-단추를-누가-보나)). Kubeast로 Helm 작업을 한꺼번에 여럿 돌리거나 그 감사 행을 읽는 스크립트는 503이나 새 칸을 만날 수 있습니다([1.5](#15-kubeast로-helm-작업을-하는-스크립트)).

이 문서는 0.8.2 설치를 0.8.3으로 올릴 때 먼저 확인할 것, 저절로 바뀌는 것, 새로 생긴 값, 새 스위치를 켜고 끄는 방법, 업그레이드가 한 번 하는 일, 되돌리는 방법을 다룹니다.
업그레이드 명령은 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 `--version 0.8.3`을 쓴 것입니다.

아래 명령은 네임스페이스 `kubeast`의 릴리스 `kubeast`를 기준으로 합니다. 자기 이름으로 바꿔 씁니다.

## 요약

- 먼저 [1.2](#12-드라이런으로-미리-해-보기)의 드라이런을 돌립니다. 업그레이드를 멈출 수 있는 검사는 모두 거기서 멈추고, 아무것도 바뀌지 않습니다.
- 0.8.1 이하에서 올린다면 먼저 0.8.2로 올립니다([1.1](#11-지금-버전)).
- `features.sharedWatch.listReads`가 새로 생겼고 꺼져 있습니다. 켜면, 실시간 목록이 watch를 나누는 종류의 목록 화면 읽기를 같은 때 묻는 사람 가운데 그 목록을 볼 수 있는 사람 모두를 위해 한 번만 읽습니다([5](#5-새-스위치-켜고-끄기)).
- `ai.attachments`가 새로 생겼고 꺼져 있습니다. 켜면 AI 채팅과 떠 있는 채팅이 질문에 붙인 이미지와 글 파일을 받습니다. Claude 구독에서도 받습니다([5](#5-새-스위치-켜고-끄기)).
- `ai.causeMode`와 `ai.logReadWhole`은 0.8.2처럼 기본으로 꺼져 있습니다([3](#3-바꿔야-하는-값)).
- Deployment · StatefulSet · DaemonSet의 목록 줄 메뉴와 서랍에 Restart · Scale · Set image가 생기고, 편집할 수 있는 역할에만 보입니다. 끄는 스위치는 없습니다([1.4](#14-워크로드-단추를-누가-보나)).
- 클러스터에 따로 넣은 Prometheus 주소에 Grafana Mimir 테넌트를 Admin → Clusters → Edit에서 적을 수 있습니다. 비워 두면 0.8.2처럼 보내지 않습니다([4](#4-저절로-바뀌는-것)).
- 데이터베이스가 스키마 36에서 37이 됩니다. 마이그레이션 00037이 열 `clusters.prometheus_tenant`를 더하고 다른 것은 바꾸지 않습니다([2](#2-업그레이드)).
- k8s-service에 변수 하나 `SHARED_WATCH_LIST_READS: "false"`가 더해져, 모든 Kubeast 파드가 새 이미지로 바뀔 때 함께 한 번 바뀝니다([3](#3-바꿔야-하는-값)).
- 바깥 데이터베이스와 `networkPolicy.enabled`를 쓰면 ai-service의 NetworkPolicy가 데이터베이스 포트도 적습니다([1.6](#16-networkpolicy를-쓰는-바깥-데이터베이스)).
- 먼저 데이터베이스를 백업합니다([1.3](#13-데이터베이스-백업)). 0.8.2로 되돌려도 0.8.3 데이터베이스가 그대로 남고 0.8.2는 그 위에서 돕니다. 그 전 자료로 돌아가는 길은 백업입니다([8](#8-082로-되돌리기)).

## 1. 업그레이드 전에

### 1.1 지금 버전

```bash
helm list -n kubeast                          # CHART kubeast-0.8.2
helm get values kubeast -n kubeast -o yaml    # 직접 정한 값
```

0.8.1 이하에서 올린다면 먼저 [0.8.1에서 0.8.2로 업그레이드](upgrade-0.8.2.md)로 0.8.2에 올리고 자리 잡게 둡니다.

### 1.2 드라이런으로 미리 해 보기

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

내 값으로 0.8.3을 렌더하고 아무것도 바꾸지 않습니다. 검사가 멈추면 Helm이 무엇을 바꿀지 적은 오류를 냅니다. 0.8.3이 더한 검사는 다음과 같고, 차트 기본값에서 멈추는 것은 없습니다.

- `enabled`와 `clusterScoped` 없는 `features.sharedWatch.listReads`는 렌더가 멈춥니다.
- `ai.attachments.enabled`를 켰을 때 `maxRequestMB`가 1~100 밖이거나, `maxImageMB` · `maxTextFileMB`가 1보다 작거나, `imageMaxEdge`가 200~8000 밖이거나, `maxTextChars`가 1000보다 작거나, `maxImages`와 `maxTextFiles`가 둘 다 0이면 멈춥니다.

### 1.3 데이터베이스 백업

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
```

외부 데이터베이스는 그 데이터베이스의 백업을 씁니다. 두 방법과 복원은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#클러스터-안-데이터베이스-백업-backing-up-the-in-cluster-database)에 있습니다.

### 1.4 워크로드 단추를 누가 보나

Deployment · StatefulSet · DaemonSet은 목록 줄 메뉴와 서랍 머리에 Restart · Scale · Set image가 있습니다(DaemonSet에는 Scale이 없음). 단추마다 그 클러스터의 `resource.<kind>.edit`를 묻습니다. AI의 `k8s_rollout` restart · `k8s_scale` · `k8s_patch_resource`가 이미 묻는 권한과 같고, 클러스터에는 그 사람으로 보냅니다.

- Write와 Admin은 이 권한이 있어 단추를 보고, Read는 보지 못합니다. 사용자 정의 역할은 그 종류의 edit가 있으면 봅니다. 역할 편집기의 Restart 키(`resource.workload.restart`)로는 열리지 않습니다.
- 단추를 끄는 스위치는 없습니다. 콘솔에서 재시작 · 크기 조절 · 이미지 바꾸기를 하면 안 되는 역할이라면 `resource.<kind>.edit`도 없어야 합니다. AI와 YAML 편집기가 이미 이 권한으로 같은 일을 합니다.
- Argo CD Application이 관리하는 워크로드는 창이 다음 sync가 바뀐 것을 되돌린다고 알립니다(`gitops.argocd.mode: warn`). `block` 모드에서는 서랍에 단추가 없고, 서버는 그곳의 다른 쓰기처럼 409로 거절합니다.
- 바꿀 때마다 감사 행이 남습니다: `k8s.<kind>.restart` · `k8s.<kind>.scale` · `k8s.<kind>.set_image`([기능](features.md#워크로드-단추), [감사 로그 계획](audit-log-plan.md)).

### 1.5 Kubeast로 Helm 작업을 하는 스크립트

- Kubeast로 하는 Helm 업그레이드와 그 미리 보기, 롤백, 삭제는 Helm이 릴리스의 모든 리비전을 읽기 때문에 k8s-service마다 자리 2개 중 하나를 기다립니다. 10초 안에 빈자리가 없으면 다시 해 보라는 까닭과 함께 503으로 답합니다. 리비전 157개인 릴리스는 이런 작업 하나에 110~175 MiB를 썼고, 셋이 한꺼번에 돌면 k8s-service가 메모리 한도를 넘었습니다. 여럿을 한꺼번에 돌리는 스크립트는 이 503을 받을 수 있고, 다시 해 보면 됩니다.
- Kubeast로 한 Helm 업그레이드 · 롤백의 감사 행은 `features.helmReleases.maxHistory`만큼 남기려고 Helm이 지운 리비전을 `after.deletedRevisions`에 적습니다. 실패한 작업이라도 실패 전에 지웠으면 적습니다. 지운 것이 없으면 행은 전과 같습니다. 이 행을 읽는 스크립트에는 칸이 하나 늘어납니다.

### 1.6 NetworkPolicy를 쓰는 바깥 데이터베이스

바깥 데이터베이스(`postgresql.enabled: false`)와 `networkPolicy.enabled`를 쓰면, ai-service의 NetworkPolicy는 443 규칙이 뺀 사설 대역과 `networkPolicy.allowExternalEgressCIDRs`의 블록마다 데이터베이스 포트도 적습니다. VPC CNI 네트워크 정책을 쓰는 EKS는 주소를 그 주소가 든 가장 긴 블록으로 읽는 것으로 보였고, 그래서 다른 네임스페이스의 PostgreSQL Service에 ai-service만 닿지 못해 503 `audit unavailable`로 답했습니다. 업그레이드는 그 정책만 바꿉니다. 차트의 PostgreSQL을 쓰면 정책은 그대로입니다([클러스터 요구 사항](cluster-requirements.md)).

### 1.7 차트에 든 PostgreSQL 이미지

차트의 PostgreSQL 이미지 `images.postgres`는 `postgres:18-alpine` 그대로입니다. 그 안의 `gosu`가 CVE-2025-68121(치명, Go `crypto/tls`)로 잡히지만 Kubeast에는 닿지 않습니다. `gosu`에는 `crypto/tls` 코드가 없고, 차트는 PostgreSQL을 uid 70으로 돌려 이미지의 시작 대본이 `gosu`를 띄우지 않습니다. Alpine의 libxml2와 `gosu`를 빌드한 Go 표준 라이브러리의 높음(high) 항목은 위쪽에서 이 이미지를 다시 빌드할 때까지 남습니다. Kubeast 자체 이미지에는 없습니다. 운영에서는 바깥 PostgreSQL을 쓰세요(`postgresql.enabled: false`, [여러 대로 띄우기](high-availability.md#어느-서비스를-여러-대로-띄울-수-있나), [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#데이터베이스-tls-tls-to-the-database)).

## 2. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values
```

- 마이그레이션 00037은 auth-service가 시작할 때 적용하고, `migrations.mode: job`이면 마이그레이션 Job이 적용합니다. 모든 클러스터에 빈 값인 열 `clusters.prometheus_tenant`를 더하고 다른 표는 바꾸지 않습니다. auth-service, session-service, k8s-service, ai-service는 스키마 37을 기다립니다. 아래 리허설에서는 거의 빈 데이터베이스에서 3~207 ms 걸렸습니다.
- `--wait` 없는 `helm upgrade`는 파드가 준비되기 전에 끝납니다. 끝난 뒤 파드를 봅니다([7](#7-업그레이드한-뒤)). 마이그레이션이 실패하면 다른 서비스의 새 파드가 그것을 기다리는 네 서비스의 옛 파드 곁에 남고, 실패는 그 파드들과 auth-service 로그에만 보입니다. `migrations.mode: job`이면 Job이 실패하고 서비스는 하나도 바뀌지 않습니다.
- Kubeast의 Deployment는 모두 새 이미지를 받아 파드를 하나씩 바꿉니다. 멈추는 파드에 열려 있던 터미널과 따라가던 로그는 0.8.2처럼 끝납니다. 바뀌는 중인 k8s-service에 닿은 터미널의 Reconnect는 1.5초 뒤 저절로 한 번 더 엽니다.
- 차트에 든 PostgreSQL · Redis 파드와 게이트웨이 파드는 0.8.3의 어떤 변경도 건드리지 않습니다.
- `--reuse-values`는 0.8.2처럼 안내와 함께 멈춥니다.
- kind에서 0.8.2에서 올리는 리허설을 여섯 번 했습니다(Kubernetes 1.37.0, Helm 4.2.4: 차트 기본값, 다른 키가 있거나 없는 `secrets.existingSecret`, 바깥 데이터베이스, 세 대, AI 끔). `helm upgrade`는 30~33초 걸렸고, 0.8.2 파드는 첫 파드가 지워진 뒤 13~16초 만에 모두 사라졌습니다. 그동안 1초마다 물은 여섯 경로(게이트웨이, 로그인 키, 콘솔 페이지, 클러스터의 목록, 채팅 세션, 로그인한 계정)는 모두 200으로 답했고 멈춘 것은 없었습니다. 가장 느린 답은 0.47초였습니다. 차트에 든 PostgreSQL 파드는 그대로였고, 마이그레이션 00037은 한 번 돌았습니다. Kubernetes 1.29.14에서 `podShutdown.preStopSeconds: 0`으로 깐 0.8.2도 올라갔고 모든 Deployment가 준비됐습니다.

## 3. 바꿔야 하는 값

없음.

다음 값이 새로 생겼고, 0.8.2의 값을 그대로 써도(`--reset-then-reuse-values`) 기본으로 **꺼져** 있습니다.

- `features.sharedWatch.listReads`(alpha). `features.sharedWatch.enabled` · `nodes` · `clusterScoped`가 켜져 있어야 하고, 네임스페이스 종류에는 `namespaced`도 필요합니다. 꺼져 있으면 모든 목록 화면이 0.8.2처럼 그 사람으로 읽습니다.
- `ai.attachments.enabled`와 `maxImages`(8) · `maxImageMB`(20) · `imageMaxEdge`(2576) · `maxTextFiles`(10) · `maxTextFileMB`(2) · `maxTextChars`(200000) · `maxRequestMB`(25) · `resendTurns`(0)(alpha). 꺼져 있으면 이 값은 아무것도 렌더하지 않고, 채팅에 파일 단추가 없으며, 파일이 든 요청은 400입니다.

`ai.causeMode`와 `ai.logReadWhole`은 기본으로 꺼져 있습니다. 0.8.3 AI 관문에서 둘을 켠 결과를 둘 다 끈 0.8.2와 견줘 보니, 원인 질문과 원인이 컨테이너 로그에 드러나는 질문에서는 원인을 더 자주 찾았지만, 다른 묶음의 고장 상황에서는 끈 때와 거의 같은 수를 풀어 기본으로 켜려면 넘어야 할 차이에 못 미쳤습니다. 둘 다 여전히 설치에서 켜야 쓰는 기능입니다([5](#5-새-스위치-켜고-끄기)).

차트 기본값으로는 이미지 판 말고 렌더가 한 줄 바뀝니다. k8s-service에 `SHARED_WATCH_LIST_READS: "false"`가 더해져, 새 이미지로 바뀔 때 함께 한 번 바뀝니다. ConfigMap은 0.8.2와 같습니다. `modules.dashboards` · `modules.deploy` · `modules.ci`를 켜면 ConfigMap의 `MODULES_ON`에 그 이름이 적힙니다. 그 화면은 아직 없어 콘솔은 같게 보입니다. 0.8.3은 차트 개체 · ClusterRole · Role을 더하지 않습니다.

## 4. 저절로 바뀌는 것

**워크로드**

- 편집할 수 있는 역할에게 Deployment · StatefulSet · DaemonSet의 Restart · Scale · Set image가 생깁니다([1.4](#14-워크로드-단추를-누가-보나)). Scale 창은 그 워크로드를 겨누는 HorizontalPodAutoscaler를 적고, 그것이 곧 레플리카 수를 되돌릴 수 있다고 알립니다.
- 리비전과 롤백은 워크로드 종류를 경로에서 읽으므로, 이름이 `deployments`나 `daemonsets`인 네임스페이스에서도 물은 워크로드에 닿습니다.

**클러스터와 지표**

- Admin → Clusters → Edit에 클러스터에 따로 넣은 Prometheus 주소의 "Tenant (X-Scope-OrgID)" 칸이 생깁니다(`PATCH /api/v1/clusters/{id}`의 `prometheus_tenant`: 테넌트 ID 하나, 또는 Mimir 테넌트 연합이면 `|`로 이은 여럿). k8s-service는 그 주소로 보내는 모든 요청에 이것을 `X-Scope-OrgID`로 보냅니다. 비워 두면 0.8.2처럼 보내지 않고, 설치 전체 저장소는 `features.prometheus.tenant`를 그대로 씁니다. `admin.cluster.update`의 `after`에 남습니다([운영](operations.md)).

**Helm 릴리스**

- 모든 리비전을 읽는 Helm 작업은 k8s-service마다 자리 2개 중 하나를 쓰고, 없으면 503입니다([1.5](#15-kubeast로-helm-작업을-하는-스크립트)).
- 업그레이드 · 롤백의 감사 행이 Helm이 지운 리비전을 적습니다(`after.deletedRevisions`).

**서버**

- SIGTERM 뒤 20초에 ai-service의 종료가 답 전에 끊은 요청은, 트레이스백이 남던 500 대신 까닭("ai-service stopped before it answered this request; reload the page to see what it did")을 담은 503과 파드 로그 한 줄이 됩니다. 실행이 끊긴 승인은 여전히 interrupted로 실패해 끝납니다([여러 대로 띄우기](high-availability.md)).
- k8s-service는 실시간 목록의 watch 흐름을 client-go의 이벤트 버퍼로 바로 읽습니다. 파드 이벤트 1 000개를 푸는 데 49 ms · 10.5 MB 들던 것이 21 ms · 6.8 MB가 됩니다. 프레임은 같습니다([아키텍처](architecture.md#많은-사람이-큰-클러스터를-쓸-때)).
- `GET /api/v1/cluster/features`가 켜진 모듈을 `modules.enabled`에 적습니다. 기본값이면 `["console"]`입니다([코어와 모듈](core-and-modules.md)).

**화면**

- 그리다가 오류로 멈춘 화면, 상세 서랍, 떠 있는 채팅은 콘솔 전체가 비던 대신 그 자리에 오류와 Retry를 보입니다.
- 서버가 HTTP 오류(503, 한도를 넘은 413)로 거절한 채팅 질문은, 그 사이 입력창에 다른 글을 쓰지 않았다면 까닭 아래 입력창으로 돌아옵니다.
- AI 채팅의 그래프는 새 색 토큰에서 색을 읽고, 토큰 값이 그 전 색과 같아 보이는 것은 같습니다.

**0.8.2의 AI 스위치를 켰을 때**

- `ai.causeMode`를 켜면 Claude 구독의 원인 질문도 API 키처럼 사건 요약, 알림, 원인 결론을 받습니다. 알림은 `ai.providers.claudeCode.maxTurns`가 남긴 만큼 Claude Code를 한 번 더 돌려 반영하고, 그 실행이 실패하면 앞서 쓴 답이 남습니다([기능](features.md), [AI 알림](ai-alerts.md)).
- `ai.logReadWhole`을 켜면 다시 시작한 컨테이너의 지금 실행을 읽을 때 이전 실행의 마지막 줄들과 첫 오류 · 경고 모양도 줍니다. 레벨을 스스로 적는 줄은 공백으로 시작해도 그 뒤 스택 줄의 머리가 됩니다([기능](features.md)).

## 5. 새 스위치 켜고 끄기

**공유 목록 읽기** (`features.sharedWatch.listReads`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values \
  --set features.sharedWatch.enabled=true --set features.sharedWatch.nodes=true \
  --set features.sharedWatch.clusterScoped=true --set features.sharedWatch.namespaced=true \
  --set features.sharedWatch.listReads=true
```

- 실시간 목록이 watch를 나누는 종류의 목록 화면 읽기를, 같은 때 같은 클러스터의 같은 목록을 묻는 사람 모두를 위해 `kubeast:cache`로 한 번 읽습니다. 사람마다 먼저 그 사람으로 그곳에서 그 종류를 list할 수 있는지 묻고(답은 1분까지 기억), 그 사람 자신의 읽기가 403을 받으면 그 답을 버립니다.
- 셀렉터나 `cluster` · `force_refresh` 말고 다른 매개변수가 있는 읽기, 네임스페이스 한정 권한의 모든 네임스페이스 목록, 기록되는 AI 도구 호출, dynamic client로 읽는 종류는 꺼져 있을 때처럼 그 사람으로 읽습니다. `kubeast_shared_list_reads_total`이 읽기마다 어느 길로 갔는지 셉니다([지표](metrics.md)).
- 줄어드는 것: 노드 1,000개의 흉내 클러스터에서 100명과 700명이 동시에 목록을 열었을 때, 사람마다 그 사람으로 보내는 요청은 watch 공유만 켰을 때보다 22~61 % 적었고, 모든 목록이 열리기까지의 시간은 늘지 않았습니다. k8s-service의 최고 메모리는 700명에서 watch 공유만 켰을 때보다 3~8 MiB 낮았습니다. 메모리보다 API 서버로 가는 요청을 줄이는 기능입니다([설정](configuration.md#새-값의-단계)).
- 서버가 도는 중에 목록 읽기만 끄려면 전체 관리자가 `PUT /api/v1/sharedwatch/off`에 `{"off": {"listReads": true}, "reason": "…"}`를 보냅니다. 다음 읽기부터 목록 화면은 다시 그 사람으로 읽고, watch 공유는 그대로입니다([운영](operations.md#공유-실시간-목록-서버가-도는-중-끄기)). 또는 `helm upgrade`로 `features.sharedWatch.listReads=false`를 두면 k8s-service가 바뀝니다.

**채팅 질문에 파일 붙이기** (`ai.attachments`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --set ai.attachments.enabled=true
```

- AI 채팅과 떠 있는 채팅이 이미지(PNG, JPEG, WebP, GIF 첫 장)와 글 파일(`.log`, `.txt`, `.yaml`, `.yml`, `.json`, `.csv`, `.md`)을 단추, 붙여넣기, 끌어놓기로 받습니다. 글 파일은 도구 결과처럼 가리고 `maxTextChars`에서 자릅니다. **이미지는 가리지 않습니다.** 비밀이 보이는 화면을 붙이면 그 비밀이 모델로 가고, 이미지를 붙인 동안 입력창이 그렇게 알립니다.
- Claude 구독 모델도 받습니다. 글 파일은 같은 블록으로, 이미지는 Claude Code가 시작하는 요청의 이미지 블록으로 갑니다. Claude Code는 실행마다 질문의 파일이 든 실행 기록을 ai-service `/tmp` 볼륨의 그 실행 임시 폴더에 쓰고, 실행이 끝나면 폴더째 지워집니다.
- 서버는 파일을 남기지 않습니다. 질문은 파일마다 한 줄로 저장되고, 파일을 보낸 브라우저 탭이 그 대화의 다음 질문에 다시 보냅니다. `ai.chat.send` 감사 행은 파일마다 종류, 이름, 크기, sha256 앞부분을 적고 내용은 적지 않습니다.
- 채팅 경로 둘 `/api/v1/ai/sessions/{id}/chat`과 `/floating-chat`은 게이트웨이와 ai-service에서 `maxRequestMB`(25)까지의 본문을 받고, 다른 경로는 제 한도 그대로입니다. 25 MB 질문 하나를 보낸 잰 턴에서 ai-service 메모리는 1 GiB 중 최고 351 MiB, 게이트웨이는 256 MiB 중 41 MiB였습니다. 한꺼번에 많이 오면 `resources.aiService.limits.memory`를 늘리거나 `maxRequestMB`를 줄입니다([기능](features.md)).
- ConfigMap에 `AI_ATTACHMENTS_*` 줄이, 게이트웨이에 채팅 경로의 location이 더해져, 그것을 읽는 파드가 한 번 바뀝니다. 끄려면 `helm upgrade`로 `ai.attachments.enabled=false`를 둡니다. 다시 아무것도 렌더하지 않고, 저장된 질문은 파일마다 한 줄을 그대로 둡니다.

**0.8.2의 AI 스위치** (`ai.causeMode`, `ai.logReadWhole`)

[0.8.1에서 0.8.2로 업그레이드](upgrade-0.8.2.md#5-ai-변경-켜기)대로 켜고, `false`로 되돌려 끕니다.

## 6. 이번 업그레이드에서 한 번 일어나는 일

- Kubeast 파드는 새 이미지 때문에 하나씩 바뀌고, k8s-service는 새 변수 때문에도 바뀝니다.
- 업그레이드 동안 열어 둔 0.8.2 콘솔 페이지는 다시 불러오기 전까지 단추 없는 0.8.2 화면을 그립니다.
- 마이그레이션 00037이 빈 `clusters.prometheus_tenant`를 더합니다.
- 차트에 든 PostgreSQL, Redis, 게이트웨이는 파드를 그대로 둡니다.

## 7. 업그레이드한 뒤

```bash
helm list -n kubeast                 # CHART kubeast-0.8.3
kubectl -n kubeast get pods          # 모든 파드가 Running이고 준비됨
helm get notes kubeast -n kubeast    # 설치 안내
```

준비되지 않는 파드가 있으면 `kubectl -n kubeast logs deploy/<service>`가 까닭을 말하고, `kubectl -n kubeast logs deploy/auth-service`가 마이그레이션이 실패했는지 말합니다.

## 8. 0.8.2로 되돌리기

```bash
helm history kubeast -n kubeast                        # 0.8.2의 리비전
helm rollback kubeast <revision> -n kubeast
```

- **데이터베이스**: `helm rollback`은 Down 마이그레이션을 돌리지 않으므로 `clusters.prometheus_tenant`가 남습니다. 0.8.2 서비스는 스키마 36 이상을 기다리므로 스키마 37에서도 시작하고, 다른 열을 이름으로 읽습니다. 0.8.3 전에 뜬 백업은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#복원-restoring)대로 되살립니다. 마이그레이션 00037은 열이 없는 곳에만 더합니다. 리허설 세 번에서 `helm rollback`은 17~39초 걸렸고, 0.8.2는 스키마 37 데이터베이스에서 마이그레이션 오류 없이 시작했으며, 주요 화면의 자기 종단 간 시험이 그곳에서 통과했습니다. 그 열과 공유 실시간 목록의 끄기 목록은 롤백과 다시 올림 내내 남았고, 0.8.3으로 다시 올릴 때는 할 마이그레이션이 없었습니다.
- **테넌트**: 0.8.2는 `prometheus_tenant`를 읽지 않으므로, 클러스터에 따로 넣은 Mimir 주소에 다시 테넌트 없이 묻습니다. 테넌트는 데이터베이스에 남고, 0.8.3으로 올리면 다시 읽습니다.
- **워크로드 단추**: 0.8.2 화면에는 없고, 0.8.2 k8s-service에도 그 경로가 없습니다. 단추가 남긴 감사 행은 남습니다.
- **공유 목록 읽기와 파일**: 0.8.2는 두 스위치를 읽지 않습니다. 모든 목록 화면은 그 사람으로 읽고, 파일을 붙여 저장한 질문은 파일마다 한 줄을 글로 보입니다.
- **Helm**: 0.8.2는 Helm 작업에 자리를 쓰지 않고, 감사 행에 지운 리비전을 적지 않습니다.
- **서버**: ai-service의 종료가 끊은 요청은 다시 500입니다.

## 9. Docker Compose

체크아웃한 곳에서 올립니다. 대본은 `.env`의 비밀번호와 키를 지키지만 직접 더한 줄은 지우므로, 대본 뒤에 다시 더하거나 `--skip-env`로 대본을 돌립니다. 쓰는 게이트웨이 포트를 줍니다.

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
git fetch --tags && git checkout v0.8.3
./install-docker.sh --port <your port>
```

`KUBEAST_TAG`를 정했다면 `v0.8.3`으로 두거나 지웁니다.

- **공유 목록 읽기**: Compose는 차트처럼 `SHARED_WATCH_LIST_READS`를 `false`로 둡니다.
- **채팅 질문에 파일 붙이기**: Compose는 `AI_ATTACHMENTS_*` 변수를 하나도 두지 않아 꺼져 있고, 게이트웨이는 채팅 경로에 1 MiB를 그대로 둡니다.
- **차트와 같은 것**: 마이그레이션, 워크로드 단추, 테넌트 칸, Helm 자리와 감사 칸, 화면, AI 변경.
- **되돌리기**: `git checkout v0.8.2 && ./install-docker.sh --port <your port>`.
