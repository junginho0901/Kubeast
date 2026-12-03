[English](../upgrade-0.8.3.md) | **한국어**

# 0.8.2에서 0.8.3으로 업그레이드

**업그레이드할 때 바꿔야 할 차트 값은 없습니다.** 새 스위치 `features.sharedWatch.listReads`와 `ai.attachments`는 기본으로 꺼져 있습니다. `ai.causeMode`와 `ai.logReadWhole`도 계속 꺼져 있습니다. Claude 구독에서 Claude Code의 턴 한도와 시간 한도는 기본값이 20턴, 600초로 바뀝니다([3](#3-바꿔야-하는-값)). 업그레이드가 끝나면 `resource.<kind>.edit` 권한이 있는 역할에 해당 종류의 워크로드 단추가 보입니다. Deployment와 StatefulSet에는 Restart, Scale, Set image가 있고 DaemonSet에는 Restart와 Set image만 있습니다([1.4](#14-워크로드-단추를-누가-보나)). Kubeast로 여러 Helm 작업을 동시에 실행하는 스크립트는 503 응답을 받을 수 있습니다. 이 작업의 감사 로그를 읽는 스크립트에는 새 필드가 보일 수 있습니다([1.5](#15-kubeast로-helm-작업을-하는-스크립트)).

0.8.2에서 0.8.3으로 업그레이드하기 전에 확인할 사항, 자동으로 바뀌는 부분, 새 설정과 스위치를 켜고 끄는 방법, 업그레이드 때 한 번만 실행하는 작업과 롤백 방법을 설명합니다.
업그레이드할 때는 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 `--version 0.8.3`을 지정하세요.

아래 명령은 `kubeast` 네임스페이스의 `kubeast` 릴리스를 기준으로 합니다. 설치 환경에 맞게 두 이름을 바꾸세요.

## 요약

- 먼저 [1.2](#12-드라이런으로-미리-해-보기)의 드라이런을 실행하세요. 업그레이드를 막는 조건에 걸리면 드라이런도 그 검사에서 멈춥니다. 드라이런은 아무것도 바꾸지 않습니다.
- 0.8.1 이하를 사용 중이면 먼저 0.8.2로 업그레이드하세요([1.1](#11-지금-버전)).
- 새 스위치 `features.sharedWatch.listReads`는 기본으로 꺼져 있습니다. 켜면 실시간 목록이 watch를 공유하는 리소스 종류에서 목록 화면의 조회 요청도 공유합니다. 여러 사용자가 동시에 같은 목록을 요청하면 조회 권한이 있는 사용자들의 요청을 모아 한 번만 읽습니다([5](#5-새-스위치-켜고-끄기)).
- 새 스위치 `ai.attachments`는 기본으로 꺼져 있습니다. 켜면 AI 채팅과 떠 있는 채팅에서 질문에 이미지와 텍스트 파일을 첨부할 수 있습니다. Claude 구독에서도 사용할 수 있습니다([5](#5-새-스위치-켜고-끄기)).
- `ai.causeMode`와 `ai.logReadWhole`은 0.8.2처럼 기본으로 꺼져 있습니다([3](#3-바꿔야-하는-값)).
- Claude 구독에서 Claude Code는 기본으로 20턴, 실행당 600초까지 씁니다. 0.8.2까지는 10턴, 300초였습니다. 직접 지정한 값은 그대로 유지됩니다([3](#3-바꿔야-하는-값)).
- 워크로드 단추는 목록의 행 메뉴와 상세 패널에 표시됩니다. 해당 종류를 편집할 수 있는 역할에만 보입니다. Deployment와 StatefulSet에는 Restart, Scale, Set image가 있고 DaemonSet에는 Restart와 Set image만 있습니다. 단추를 끄는 스위치는 없습니다([1.4](#14-워크로드-단추를-누가-보나)).
- 클러스터별 Prometheus 주소를 쓴다면 Admin → Clusters → Edit에서 Grafana Mimir 테넌트를 지정할 수 있습니다. 비워 두면 0.8.2처럼 테넌트 정보를 보내지 않습니다([4](#4-저절로-바뀌는-것)).
- 데이터베이스 스키마가 36에서 37로 올라갑니다. 마이그레이션 00037은 `clusters.prometheus_tenant` 열만 추가합니다([2](#2-업그레이드)).
- k8s-service에 `SHARED_WATCH_LIST_READS: "false"` 변수 하나가 추가되고, 새 Claude Code 한도에 맞춰 ConfigMap 두 줄이 바뀝니다. 파드는 새 이미지로 한 번 교체될 때 이 값을 반영합니다. 게이트웨이의 실시간 목록 location은 이제 75초 뒤 시간 초과로 닫히므로 게이트웨이 파드도 한 번 교체됩니다([3](#3-바꿔야-하는-값)).
- 외부 데이터베이스와 `networkPolicy.enabled`를 함께 쓰면 ai-service의 NetworkPolicy에 데이터베이스 포트도 포함됩니다([1.6](#16-networkpolicy를-쓰는-바깥-데이터베이스)).
- 먼저 데이터베이스를 백업하세요([1.3](#13-데이터베이스-백업)). 0.8.2로 되돌려도 데이터베이스는 0.8.3 상태로 남고 0.8.2는 이 데이터베이스를 그대로 사용합니다. 업그레이드 전 데이터로 돌아가려면 백업을 복원하세요([8](#8-082로-되돌리기)).

## 1. 업그레이드 전에

### 1.1 지금 버전

```bash
helm list -n kubeast                          # CHART kubeast-0.8.2
helm get values kubeast -n kubeast -o yaml    # 직접 정한 값
```

0.8.1 이하를 사용 중이면 먼저 [0.8.1에서 0.8.2로 업그레이드](upgrade-0.8.2.md) 안내에 따라 0.8.2로 올리고 안정될 때까지 기다리세요.

### 1.2 드라이런으로 미리 해 보기

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

현재 설정으로 0.8.3 차트를 렌더링합니다. 드라이런은 아무것도 바꾸지 않습니다. 검사를 통과하지 못하면 Helm 오류 메시지에서 바꿔야 할 값을 확인할 수 있습니다. 차트 기본값은 0.8.3에서 추가한 다음 검사를 모두 통과합니다.

- `enabled`와 `clusterScoped` 중 하나라도 꺼진 상태에서 `features.sharedWatch.listReads`를 사용하면 렌더링이 중단됩니다.
- `ai.attachments.enabled`를 켰을 때 `maxRequestMB`가 1~100 범위를 벗어나거나, `maxImageMB` · `maxTextFileMB`가 1보다 작거나, `imageMaxEdge`가 200~8000 범위를 벗어나거나, `maxTextChars`가 1000보다 작거나, `maxImages`와 `maxTextFiles`가 둘 다 0이면 렌더링이 중단됩니다.

### 1.3 데이터베이스 백업

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
```

외부 데이터베이스는 해당 데이터베이스의 백업 기능을 사용하세요. 두 환경의 백업과 복원 절차는 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#클러스터-안-데이터베이스-백업-backing-up-the-in-cluster-database)에서 확인할 수 있습니다.

### 1.4 워크로드 단추를 누가 보나

Deployment와 StatefulSet의 목록 행 메뉴와 상세 패널 상단에는 Restart, Scale, Set image가 있습니다. DaemonSet의 같은 위치에는 Restart와 Set image만 있습니다. 단추를 쓰려면 해당 클러스터의 `resource.<kind>.edit` 권한이 필요합니다. AI의 `k8s_rollout` restart, `k8s_scale`, `k8s_patch_resource`도 같은 권한을 요구합니다. 요청은 사용자 신원으로 클러스터에 전달됩니다.

- Write와 Admin 역할에는 이 권한이 있어 단추가 보입니다. Read 역할에는 보이지 않습니다. 사용자 지정 역할에는 해당 종류의 edit 권한이 있어야 합니다. 역할 편집기의 Restart 키(`resource.workload.restart`)만으로는 단추가 보이지 않습니다.
- 단추를 끄는 스위치는 없습니다. 콘솔에서 재시작, 크기 조절 또는 이미지 변경을 허용하지 않을 역할이라면 `resource.<kind>.edit`도 없어야 합니다. AI와 YAML 편집기가 이미 이 권한으로 같은 일을 합니다.
- Argo CD Application이 관리하는 워크로드에서는 다음 sync 때 변경 사항이 되돌아간다는 안내가 창에 표시됩니다(`gitops.argocd.mode: warn`). `block` 모드에서는 상세 패널에 단추가 보이지 않고 서버도 다른 쓰기 요청과 마찬가지로 409를 반환합니다.
- 변경한 작업에 따라 감사 로그에 `k8s.<kind>.restart`, `k8s.<kind>.scale` 또는 `k8s.<kind>.set_image`가 기록됩니다([기능](features.md#워크로드-단추), [감사 로그 계획](audit-log-plan.md)).

### 1.5 Kubeast로 Helm 작업을 하는 스크립트

- Kubeast에서 Helm 업그레이드, 미리 보기, 롤백, 삭제를 실행하면 Helm이 릴리스의 모든 리비전을 읽습니다. k8s-service는 이런 작업을 동시에 2개까지 처리합니다. 10초 안에 자리가 나지 않으면 다시 시도하라는 메시지와 함께 503을 반환합니다. 리비전이 157개인 릴리스에서는 작업당 110~175 MiB를 사용했고 세 작업을 동시에 실행하자 k8s-service의 메모리 한도를 넘었습니다. 여러 작업을 동시에 실행하는 스크립트에서 503 응답을 받으면 다시 시도하세요.
- Kubeast에서 업그레이드하거나 롤백할 때 Helm은 최근 리비전을 `features.helmReleases.maxHistory`만큼 남깁니다. Helm이 이때 실제로 삭제한 리비전 번호는 감사 로그의 `after.deletedRevisions`에 기록됩니다. 작업이 실패해도 그전에 삭제한 리비전이 있으면 기록합니다. 삭제한 리비전이 없으면 이 필드는 추가되지 않습니다. 감사 로그를 읽는 스크립트에서는 이 새 필드를 볼 수 있습니다.

### 1.6 NetworkPolicy를 쓰는 바깥 데이터베이스

외부 데이터베이스(`postgresql.enabled: false`)와 `networkPolicy.enabled`를 함께 쓰면 ai-service의 NetworkPolicy는 443 규칙에서 제외한 사설 대역과 `networkPolicy.allowExternalEgressCIDRs`의 블록마다 데이터베이스 포트도 포함합니다. VPC CNI 네트워크 정책을 쓰는 EKS는 주소와 일치하는 가장 긴 접두사의 블록을 적용하는 것으로 보였습니다. 이 환경에서는 다른 네임스페이스의 PostgreSQL Service에 ai-service만 연결하지 못해 503 `audit unavailable`로 답했습니다. 업그레이드는 이 정책만 변경합니다. 차트의 PostgreSQL을 쓰면 정책은 그대로입니다([클러스터 요구 사항](cluster-requirements.md)).

### 1.7 차트에 든 PostgreSQL 이미지

차트의 PostgreSQL 이미지 `images.postgres`는 `postgres:18-alpine` 그대로입니다. 이미지에 포함된 `gosu`가 CVE-2025-68121(치명, Go `crypto/tls`)로 보고됐지만 Kubeast에는 영향을 주지 않습니다. `gosu`에는 `crypto/tls` 코드가 없고, 차트는 PostgreSQL을 uid 70으로 실행하므로 이미지의 시작 스크립트가 `gosu`를 실행하지 않습니다. Alpine의 libxml2와 `gosu`를 빌드한 Go 표준 라이브러리의 높음(high) 항목은 원본 이미지 배포처에서 이 이미지를 다시 빌드할 때까지 남습니다. Kubeast 자체 이미지에는 없습니다. 운영에서는 외부 PostgreSQL을 쓰세요(`postgresql.enabled: false`, [여러 대로 띄우기](high-availability.md#어느-서비스를-여러-대로-띄울-수-있나), [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#데이터베이스-tls-tls-to-the-database)).

## 2. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values
```

- 마이그레이션 00037은 auth-service가 시작할 때 적용하고, `migrations.mode: job`이면 마이그레이션 Job이 적용합니다. 모든 클러스터에서 값이 비어 있는 열 `clusters.prometheus_tenant`를 추가하며 다른 테이블은 변경하지 않습니다. auth-service, session-service, k8s-service, ai-service는 스키마 37을 기다립니다. 아래 리허설에서는 거의 빈 데이터베이스에서 3~207 ms 걸렸습니다.
- `--wait` 없이 `helm upgrade`를 실행하면 파드가 준비되기 전에 명령이 끝납니다. 실행 후 파드 상태를 확인하세요([7](#7-업그레이드한-뒤)). 마이그레이션이 실패하면 다른 서비스에서는 새 파드가 뜨고, 마이그레이션을 기다리는 네 서비스에서는 기존 파드가 남습니다. 실패 여부는 파드 상태와 auth-service 로그에서만 확인할 수 있습니다. `migrations.mode: job`이면 Job이 실패하고 모든 서비스는 기존 상태를 유지합니다.
- 각 Kubeast Deployment는 새 이미지로 파드를 하나씩 교체합니다. 종료되는 파드에서 열어 둔 터미널과 실시간 로그 연결은 0.8.2처럼 끊깁니다. 터미널의 Reconnect 요청이 교체 중인 k8s-service에 도착하면 1.5초 뒤 자동으로 한 번 더 연결을 시도합니다.
- 0.8.3으로 업그레이드해도 차트에 포함된 PostgreSQL, Redis, 게이트웨이 파드는 교체되지 않습니다.
- `--reuse-values`는 0.8.2처럼 안내와 함께 멈춥니다.
- kind에서 0.8.2에서 새 버전으로 올리는 과정을 여섯 가지 조건으로 시험했습니다(Kubernetes 1.37.0, Helm 4.2.4: 차트 기본값, 다른 키가 있거나 없는 `secrets.existingSecret`, 외부 데이터베이스, 레플리카 세 개, AI 끔). `helm upgrade`는 30~33초 걸렸고, 0.8.2 파드는 첫 파드를 삭제한 뒤 13~16초 만에 모두 사라졌습니다. 업그레이드 중 1초마다 조회한 여섯 경로(게이트웨이, 로그인 키, 콘솔 페이지, 클러스터의 목록, 채팅 세션, 로그인한 계정)는 모두 200으로 답했고 멈춘 것은 없었습니다. 가장 느린 응답은 0.47초였습니다. 차트에 든 PostgreSQL 파드는 그대로였고, 마이그레이션 00037은 한 번 실행됐습니다. Kubernetes 1.29.14에서 `podShutdown.preStopSeconds: 0`으로 설치한 0.8.2도 업그레이드에 성공했고 모든 Deployment가 준비됐습니다.

## 3. 바꿔야 하는 값

없습니다.

다음 설정이 추가됐습니다. 0.8.2의 값을 그대로 써도(`--reset-then-reuse-values`) 기본으로 **꺼져** 있습니다.

- `features.sharedWatch.listReads`(alpha). `features.sharedWatch.enabled`, `nodes`, `clusterScoped`가 켜져 있어야 하고, 네임스페이스 종류에는 `namespaced`도 필요합니다. 꺼져 있으면 모든 목록 화면이 0.8.2처럼 사용자 신원으로 목록을 읽습니다.
- `ai.attachments.enabled`와 `maxImages`(8) · `maxImageMB`(20) · `imageMaxEdge`(2576) · `maxTextFiles`(10) · `maxTextFileMB`(2) · `maxTextChars`(200000) · `maxRequestMB`(25) · `resendTurns`(0)(alpha). 꺼져 있으면 차트는 첨부 관련 설정을 렌더링하지 않습니다. 채팅에 파일 단추가 보이지 않고 파일을 첨부한 요청에는 400을 반환합니다.

`ai.causeMode`와 `ai.logReadWhole`은 기본으로 꺼져 있습니다. AI 평가에서 두 기능을 켠 0.8.3을 둘 다 끈 0.8.2와 비교했습니다. 원인을 묻는 질문과 컨테이너 로그에 원인이 드러나는 질문에서는 원인을 더 자주 찾았습니다. 다른 고장 시나리오 묶음에서는 해결한 수가 두 기능을 껐을 때와 거의 같아 기본값을 바꿀 기준에 미치지 못했습니다. 두 기능을 쓰려면 설치 환경에서 직접 켜세요([5](#5-새-스위치-켜고-끄기)).

Claude Code 한도 두 개의 기본값이 바뀝니다. `ai.providers.claudeCode.maxTurns`는 10에서 `ai.chat.maxSteps`와 같은 20으로, `ai.providers.claudeCode.turnTimeoutSeconds`는 300에서 600으로 바뀝니다. Claude 구독의 채팅 답변은 마무리 호출 전에 모델 호출을 최대 두 배까지 쓸 수 있고, 실행 하나는 최대 10분까지 걸릴 수 있습니다. 끝나지 않는 실행은 그동안 실행 슬롯을 잡고 있으므로, `maxConcurrent`가 2이면 다른 질문이 `queueWaitSeconds`(60초) 뒤 사용 중으로 끝날 수 있습니다. 직접 지정한 값은 그대로 유지됩니다. 0.8.2의 한도를 유지하려면 `maxTurns: 10`과 `turnTimeoutSeconds: 300`을 지정하세요.

차트 기본값으로 렌더링하면 이미지 버전 외에 k8s-service 한 줄, ConfigMap 두 줄, 게이트웨이의 실시간 목록 시간 제한이 달라집니다. k8s-service에 `SHARED_WATCH_LIST_READS: "false"`가 추가되고, ConfigMap은 `AI_CLAUDE_CODE_MAX_TURNS: "20"`과 `AI_CLAUDE_CODE_TURN_TIMEOUT: "600"`으로 바뀌어 체크섬도 바뀝니다. 파드는 새 이미지로 한 번 교체될 때 이 값을 반영합니다. 게이트웨이의 nginx.conf는 실시간 목록 location의 읽기와 쓰기 시간 제한을 600초에서 75초로 바꾸므로 체크섬이 바뀌고 게이트웨이 파드가 한 번 교체됩니다. `modules.dashboards` · `modules.deploy` · `modules.ci`를 켜면 ConfigMap의 `MODULES_ON`에 해당 모듈 이름이 들어갑니다. 아직 이 모듈의 화면이 없어 콘솔에는 변화가 없습니다. 0.8.3은 차트 객체, ClusterRole, Role을 추가하지 않습니다.

## 4. 저절로 바뀌는 것

**워크로드**

- 해당 종류를 편집할 수 있는 역할에는 Deployment와 StatefulSet의 Restart, Scale, Set image 단추가 보입니다. DaemonSet에는 Restart와 Set image만 있습니다([1.4](#14-워크로드-단추를-누가-보나)). 워크로드를 대상으로 하는 HorizontalPodAutoscaler가 있으면 Scale 창에 이름이 표시되고 레플리카 수가 곧 되돌아갈 수 있다고 안내합니다.
- 리비전과 롤백은 워크로드 종류를 경로에서 읽으므로, 이름이 `deployments`나 `daemonsets`인 네임스페이스에서도 요청한 워크로드를 찾습니다.

**클러스터와 지표**

- Admin → Clusters → Edit에 클러스터별로 지정한 Prometheus 주소의 "Tenant (X-Scope-OrgID)" 필드가 추가됩니다(`PATCH /api/v1/clusters/{id}`의 `prometheus_tenant`: 테넌트 ID 하나, 또는 Mimir 테넌트 연합이면 `|`로 연결한 여러 ID). k8s-service는 그 주소로 보내는 모든 요청에 테넌트를 `X-Scope-OrgID`로 보냅니다. 비워 두면 0.8.2처럼 보내지 않고, 설치 전체의 저장소는 `features.prometheus.tenant`를 그대로 씁니다. `admin.cluster.update`의 `after`에 남습니다([운영](operations.md)).

**Helm 릴리스**

- 모든 리비전을 읽는 Helm 작업은 k8s-service마다 동시에 2개까지 실행됩니다. 자리를 확보하지 못하면 503 응답을 받습니다([1.5](#15-kubeast로-helm-작업을-하는-스크립트)).
- 업그레이드나 롤백 중에 Helm이 실제로 삭제한 리비전 번호를 감사 로그에 기록합니다(`after.deletedRevisions`). 삭제한 리비전이 없으면 이 필드를 추가하지 않습니다.

**서버**

- SIGTERM을 받고 20초 뒤 ai-service가 응답 전에 요청을 중단하면, 트레이스백을 남기던 기존 500 응답 대신 종료 사유("ai-service stopped before it answered this request; reload the page to see what it did")를 담은 503을 반환하고 파드 로그에 한 줄을 남깁니다. 중단된 승인 작업은 기존과 같이 interrupted로 실패 처리합니다([여러 대로 띄우기](high-availability.md)).
- k8s-service 파드가 종료될 때 게이트웨이가 열어 둔 연결을 닫습니다. 실시간 로그의 다시 연결과 터미널의 Reconnect는 Service를 거쳐 남아 있는 파드로 갑니다. 이전에는 종료되는 스트림 서버가 최대 60초 동안 이 요청을 거절할 수 있었습니다.
- 게이트웨이는 실시간 목록 소켓에 k8s-service로부터 75초(핑 세 번) 동안 아무것도 오지 않으면 소켓을 닫습니다. 이전에는 600초를 기다렸습니다. 오래 열려 있는 다른 location은 600~3 600초를 그대로 씁니다([클러스터 요구 사항](cluster-requirements.md)).
- 콘솔이 요청하면 k8s-service는 실시간 목록 소켓에 처음과 핑마다 프레임을 보냅니다. 콘솔은 60초 동안(연 뒤 첫 프레임은 10초 안) 아무 프레임도 오지 않으면 새 소켓을 엽니다. 연결이 멈춘 목록은 1분 안에 스스로 다시 연결됩니다. 이 프레임을 보내지 않는 k8s-service 앞의 콘솔(업그레이드 중이나 롤백 뒤)은 소켓을 예전처럼 유지합니다.
- k8s-service는 실시간 목록의 watch 스트림을 client-go의 이벤트 버퍼로 바로 읽습니다. 파드 이벤트 1 000개를 디코딩할 때 걸린 시간과 사용 메모리는 49 ms와 10.5 MB에서 21 ms와 6.8 MB로 줄었습니다. 프레임은 같습니다([아키텍처](architecture.md#많은-사람이-큰-클러스터를-쓸-때)).
- `GET /api/v1/cluster/features`는 활성 모듈 목록을 `modules.enabled`에 반환합니다. 기본값은 `["console"]`입니다([코어와 모듈](core-and-modules.md)).

**화면**

- 화면, 상세 패널 또는 떠 있는 채팅을 그리다가 오류가 나면 해당 위치에 오류 메시지와 Retry가 표시됩니다. 콘솔 전체가 비어 보이던 동작이 바뀝니다.
- 서버가 채팅 질문을 HTTP 오류(503 또는 한도를 넘었을 때의 413)로 거절하면 사유를 표시합니다. 그사이 다른 글을 쓰지 않았다면 질문이 입력창으로 돌아옵니다.
- AI 채팅의 그래프는 새 색상 토큰을 사용합니다. 토큰 값이 기존 색상과 같아 그래프의 색상도 그대로입니다.

**0.8.2의 AI 스위치를 켰을 때**

- `ai.causeMode`를 켜면 Claude 구독의 원인 질문도 API 키처럼 사건 요약, 알림, 원인 결론을 받습니다. 알림은 `ai.providers.claudeCode.maxTurns`의 남은 턴 안에서 Claude Code를 한 번 더 실행해 반영합니다. 이 실행이 실패하면 앞서 쓴 답이 남습니다([기능](features.md), [AI 알림](ai-alerts.md)).
- `ai.causeMode`를 켜면 Claude 구독의 알림 조사도 알림과 원인 결론을 받습니다. 알림은 조사의 `maxSteps`에서 마무리 호출을 뺀 남은 턴 안에서 Claude Code를 한 번 더 실행해 반영합니다. 이 실행이 실패하면 앞서 쓴 보고서가 남고 `result.cause_checks.note_run_failed`에 실패 이유를 기록합니다([AI 알림](ai-alerts.md)).
- `ai.askOnceMore`를 켜면 Claude 구독의 AI Chat도 도구를 부르지 않고 무엇을 읽겠다고만 한 답변에 API 키 방식과 같은 안내를 받습니다. 안내는 Claude Code를 한 번 더 실행해 전달합니다. 이 실행이 실패하면 턴이 오류로 끝납니다([기능](features.md)).
- `ai.logReadWhole`을 켜면 재시작한 컨테이너의 현재 실행 로그를 읽을 때 이전 실행의 마지막 줄과 처음 나타난 오류 및 경고 패턴도 반환합니다. 자체 로그 레벨이 있는 줄은 공백으로 시작해도 뒤따르는 스택의 첫 줄로 처리합니다([기능](features.md)).

## 5. 새 스위치 켜고 끄기

**공유 목록 읽기** (`features.sharedWatch.listReads`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values \
  --set features.sharedWatch.enabled=true --set features.sharedWatch.nodes=true \
  --set features.sharedWatch.clusterScoped=true --set features.sharedWatch.namespaced=true \
  --set features.sharedWatch.listReads=true
```

- 실시간 목록에서 watch를 공유하는 종류는 같은 클러스터의 같은 목록을 여러 사용자가 동시에 열어도 `kubeast:cache`로 한 번만 읽습니다. 먼저 각 사용자 신원으로 해당 위치에서 그 종류를 list할 권한이 있는지 확인하고 결과를 최대 1분간 보관합니다. 사용자가 직접 조회하다가 403을 받으면 보관한 확인 결과를 지웁니다.
- 셀렉터나 `cluster` · `force_refresh` 이외의 매개변수가 있는 요청, 네임스페이스 한정 권한의 모든 네임스페이스 목록, 기록되는 AI 도구 호출, dynamic client로 읽는 종류는 꺼져 있을 때처럼 사용자 신원으로 읽습니다. `kubeast_shared_list_reads_total`은 조회 경로별 요청 수를 집계합니다([지표](metrics.md)).
- 노드 1,000개를 모의한 클러스터에서 100명과 700명이 동시에 목록을 열었을 때, 각 사용자 신원으로 보내는 요청 수는 watch 공유만 켰을 때보다 22~61 % 적었습니다. 모든 목록이 열리기까지 걸린 시간은 늘지 않았습니다. k8s-service의 최고 메모리는 700명에서 watch 공유만 켰을 때보다 3~8 MiB 낮았습니다. 주된 효과는 API 서버로 보내는 요청 수의 감소입니다([설정](configuration.md#새-값의-단계)).
- 서버 실행 중에 목록 읽기만 끄려면 전역 관리자가 `PUT /api/v1/sharedwatch/off`에 `{"off": {"listReads": true}, "reason": "…"}`를 보냅니다. 다음 읽기부터 목록 화면은 다시 사용자 신원으로 읽고 watch 공유는 그대로입니다([운영](operations.md#공유-실시간-목록-서버가-도는-중-끄기)). 또는 `helm upgrade`로 `features.sharedWatch.listReads=false`를 지정하면 k8s-service 파드가 교체됩니다.

**채팅 질문에 파일 붙이기** (`ai.attachments`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --set ai.attachments.enabled=true
```

- AI 채팅과 떠 있는 채팅이 이미지(PNG, JPEG, WebP, GIF 첫 장)와 텍스트 파일(`.log`, `.txt`, `.yaml`, `.yml`, `.json`, `.csv`, `.md`)을 지원합니다. 단추를 누르거나 붙여넣거나 끌어다 놓아 첨부하세요. 텍스트 파일은 도구 결과처럼 가리고 `maxTextChars`에서 자릅니다. **이미지는 가리지 않습니다.** 비밀값이 보이는 화면을 첨부하면 모델에도 그 값이 전달됩니다. 이미지가 첨부된 동안 입력창에 이 안내가 표시됩니다.
- Claude 구독 모델도 첨부 파일을 받습니다. Claude Code가 실행을 시작할 때 보내는 요청에는 텍스트 파일이 같은 블록에 담기고 이미지는 이미지 블록에 담깁니다. Claude Code는 질문에 첨부한 파일이 포함된 실행 기록을 ai-service `/tmp` 볼륨의 실행별 임시 폴더에 씁니다. 실행이 끝나면 이 폴더와 그 안의 기록이 함께 삭제됩니다.
- 서버는 파일을 보관하지 않습니다. 저장된 질문에는 파일마다 한 줄만 남습니다. 파일을 보낸 브라우저 탭은 같은 대화의 다음 질문에 파일을 다시 보냅니다. `ai.chat.send` 감사 로그에는 파일별로 종류, 이름, 크기, sha256 앞부분만 기록하며 내용은 기록하지 않습니다.
- 두 채팅 경로 `/api/v1/ai/sessions/{id}/chat`과 `/floating-chat`은 게이트웨이와 ai-service에서 `maxRequestMB`(25)까지의 본문을 받습니다. 다른 경로에는 기존 한도가 적용됩니다. 25 MB 질문 하나를 보낸 턴에서 측정한 ai-service 메모리는 1 GiB 중 최고 351 MiB, 게이트웨이는 256 MiB 중 41 MiB였습니다. 이런 요청이 동시에 많이 들어오면 `resources.aiService.limits.memory`를 늘리거나 `maxRequestMB`를 줄입니다([기능](features.md)).
- ConfigMap에 `AI_ATTACHMENTS_*` 설정이 추가되고 게이트웨이에는 채팅 경로의 location이 추가됩니다. 이 설정을 읽는 파드는 한 번 교체됩니다. 끄려면 `helm upgrade`로 `ai.attachments.enabled=false`를 지정하세요. 첨부 관련 설정은 렌더링 대상에서 빠지며 저장된 질문의 파일별 한 줄 기록은 남습니다.

**0.8.2의 AI 스위치** (`ai.causeMode`, `ai.logReadWhole`)

[0.8.1에서 0.8.2로 업그레이드](upgrade-0.8.2.md#5-ai-변경-켜기)대로 켜고, `false`로 되돌려 끕니다.

## 6. 이번 업그레이드에서 한 번 일어나는 일

- Kubeast 파드는 새 이미지로 하나씩 교체됩니다. k8s-service 파드에는 이때 새 변수도 반영되고, ConfigMap을 읽는 파드에는 새 Claude Code 한도가 반영됩니다.
- 업그레이드 동안 열어 둔 0.8.2 콘솔 페이지는 다시 불러오기 전까지 단추가 없는 0.8.2 화면을 표시합니다.
- 마이그레이션 00037이 값이 비어 있는 `clusters.prometheus_tenant` 열을 추가합니다.
- 차트에 든 PostgreSQL과 Redis는 파드를 그대로 둡니다. 게이트웨이 파드는 바뀐 nginx.conf 때문에 한 번 교체됩니다.

## 7. 업그레이드한 뒤

```bash
helm list -n kubeast                 # CHART kubeast-0.8.3
kubectl -n kubeast get pods          # 모든 파드가 Running이고 준비됨
helm get notes kubeast -n kubeast    # 설치 안내
```

준비 상태가 되지 않는 파드는 `kubectl -n kubeast logs deploy/<service>`로 원인을 확인하세요. 마이그레이션 실패 여부는 `kubectl -n kubeast logs deploy/auth-service`로 확인할 수 있습니다.

## 8. 0.8.2로 되돌리기

```bash
helm history kubeast -n kubeast                        # 0.8.2의 리비전
helm rollback kubeast <revision> -n kubeast
```

- **데이터베이스**: `helm rollback`은 Down 마이그레이션을 실행하지 않으므로 `clusters.prometheus_tenant`가 남습니다. 0.8.2 서비스는 스키마 36 이상을 기다리므로 스키마 37에서도 시작하고, 다른 열은 이름으로 읽습니다. 0.8.3 전에 만든 백업은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#복원-restoring) 절차에 따라 복원하세요. 마이그레이션 00037은 열이 없는 곳에만 더합니다. 세 차례의 롤백 시험에서 `helm rollback`은 17~39초 걸렸고, 0.8.2는 스키마 37 데이터베이스에서 마이그레이션 오류 없이 시작했으며, 주요 화면의 종단 간 시험도 이 환경에서 통과했습니다. 추가한 열과 공유 실시간 목록의 비활성화 목록은 롤백 후 다시 업그레이드할 때까지 유지됐습니다. 0.8.3으로 다시 올릴 때 실행할 마이그레이션은 없었습니다.
- **테넌트**: 0.8.2는 `prometheus_tenant`를 읽지 않으므로, 클러스터별 Mimir 주소에 다시 테넌트 없이 요청을 보냅니다. 테넌트는 데이터베이스에 남고, 0.8.3으로 올리면 다시 읽습니다.
- **워크로드 단추**: 0.8.2 화면에는 없고, 0.8.2 k8s-service에도 그 경로가 없습니다. 단추로 실행한 작업의 감사 로그는 유지됩니다.
- **공유 목록 읽기와 파일**: 0.8.2는 두 스위치를 읽지 않습니다. 모든 목록 화면은 사용자 신원으로 읽습니다. 파일을 첨부했던 질문에는 파일마다 한 줄씩 텍스트가 표시됩니다.
- **Helm**: 0.8.2는 Helm 작업의 동시 실행 수를 이 방식으로 제한하지 않으며 감사 로그에 삭제한 리비전 번호를 기록하지 않습니다.
- **서버**: ai-service 종료로 중단된 요청에는 다시 500을 반환합니다.

## 9. Docker Compose

체크아웃한 디렉터리에서 업그레이드하세요. 설치 스크립트는 `.env`의 비밀번호와 키를 보존하지만 직접 추가한 줄은 삭제합니다. 그 줄은 실행 후 다시 추가하거나, 스크립트를 실행할 때 `--skip-env`를 지정하세요. 포트에는 사용 중인 게이트웨이 포트를 입력하세요.

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
git fetch --tags && git checkout v0.8.3
./install-docker.sh --port <your port>
```

`KUBEAST_TAG`를 지정했다면 `v0.8.3`으로 바꾸거나 설정을 지우세요.

- **공유 목록 읽기**: Compose는 차트처럼 `SHARED_WATCH_LIST_READS`를 `false`로 둡니다.
- **채팅 질문에 파일 붙이기**: Compose는 `AI_ATTACHMENTS_*` 변수를 설정하지 않으므로 첨부 기능은 꺼져 있습니다. 게이트웨이의 채팅 경로에는 기존 1 MiB 한도가 적용됩니다.
- **차트와 같은 것**: 마이그레이션, 워크로드 단추, 테넌트 필드, Helm 동시 실행 제한과 감사 로그 필드, 화면과 AI 변경 사항은 차트와 같습니다.
- **되돌리기**: `git checkout v0.8.2 && ./install-docker.sh --port <your port>`.
