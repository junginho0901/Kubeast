[English](../upgrade-0.8.2.md) | **한국어**

# 0.8.1에서 0.8.2로 업그레이드

**손 써야 하는 변경: 차트 값에는 없음.** AI 스위치 둘이 새로 생겼고 기본으로 꺼져 있어, AI는 0.8.1처럼 답합니다. 켜는 방법과 켜면 바뀌는 것은 [5](#5-ai-변경-켜기)에 있습니다. Kubeast로 Helm 릴리스를 올릴 수는 있지만 그 릴리스의 Secret을 지울 수는 없는 역할은, 릴리스가 리비전 10개를 넘으면 그 업그레이드가 실패합니다([1.4](#14-kubeast로-올리는-helm-릴리스)). 콘솔의 요소를 영어 글로 찾는 스크립트나 시험은 바꿔야 할 수 있습니다([1.5](#15-화면의-영어-글을-읽는-스크립트와-시험)). 게이트웨이가 새 이미지를 쓰므로, 노드가 미러나 허용 목록으로 이미지를 받는 설치는 그 이미지를 먼저 더합니다([1.6](#16-게이트웨이의-새-이미지)).

이 문서는 0.8.1 설치를 0.8.2로 올릴 때 먼저 확인할 것, 저절로 바뀌는 것, 새로 생긴 값, AI 변경을 끄는 방법, 업그레이드가 한 번 하는 일, 되돌리는 방법을 다룹니다.
업그레이드 명령은 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 `--version 0.8.2`를 쓴 것입니다.
항목마다 그 변경을 만든 풀 리퀘스트 번호를 붙였습니다.

아래 명령은 네임스페이스 `kubeast`의 릴리스 `kubeast`를 기준으로 합니다. 자기 이름으로 바꿔 씁니다.

## 요약

- 먼저 [1.2](#12-드라이런으로-미리-해-보기)의 드라이런을 돌립니다. 업그레이드를 멈출 수 있는 검사는 모두 거기서 멈추고, 아무것도 바뀌지 않습니다.
- 0.8.0 이하에서 올린다면 먼저 0.8.1로 올립니다([1.1](#11-지금-버전)).
- `ai.logReadWhole`과 `ai.causeMode`가 새로 생겼고, 0.8.1의 값을 그대로 써도 꺼져 있으므로 AI의 도구, 지시문, 답은 0.8.1 그대로입니다([3](#3-바꿔야-하는-값), #1218, #1220, #1221, #1222).
- 둘 중 하나를 `true`로 두면 그 몫이 켜집니다. AI는 파드 로그를 끝까지 읽고, 무엇이 왜 실패하는지 묻는 질문과 모든 알림 조사는 더 많이 읽고 답을 호출 결과와 대조하는 원인 질문 모드로 답합니다([5](#5-ai-변경-켜기), #1218, #1220).
- 이 모드에서 API 키로 쓰는 AI 채팅의 원인 질문은 첫 모델 호출 전에 묻는 사람으로 읽은 사건 요약을 받고, 코드가 호출과 대조하는 가설을 따지며, Admin → AI Models에서 원인 결론용으로 고른 모델이 답을 쓸 수 있습니다([5](#5-ai-변경-켜기), #1219).
- `ai.causeMode`가 켜져 있으면 k8s-service는 사건 요약을 위해 `ai.timelineChanges`가 꺼져 있어도 타임라인의 changes 경로에 답합니다. 이 경로는 언제 무엇이 바뀌었는지만 답하고 값은 답하지 않으며, 물은 사람으로 읽습니다([5](#5-ai-변경-켜기), #1219).
- ConfigMap에 줄 셋이 더해져, 그것을 읽는 파드는 새 이미지 때처럼 한 번 바뀝니다([3](#3-바꿔야-하는-값)).
- k8s-service의 메모리 한도가 `512Mi`에서 `768Mi`가 됩니다. 0.8.1의 값을 그대로 써도, 그 값에 한도를 따로 정하지 않았다면 바뀝니다([3](#3-바꿔야-하는-값), #1221).
- Kubeast가 하는 Helm 업그레이드와 롤백은 릴리스의 리비전을 10개 남기고 오래된 것을 지웁니다([1.4](#14-kubeast로-올리는-helm-릴리스), #1215).
- 화면의 영어 글은 문장 첫 글자만 대문자로 씁니다([1.5](#15-화면의-영어-글을-읽는-스크립트와-시험), #1215).
- 데이터베이스가 스키마 35에서 36이 됩니다. 마이그레이션 00036이 표 `shared_watch_switch` 하나를 더하고 다른 표는 바꾸지 않습니다(#1214).
- 공유 실시간 목록 `features.sharedWatch`가 새로 생겼고 꺼져 있습니다. 꺼져 있으면 실시간 목록은 0.8.1처럼 watch합니다([3](#3-바꿔야-하는-값), #1214).
- 게이트웨이는 새 이미지의 NGINX 1.31.10(Alpine 3.24)으로 돌고, 콘솔 이미지도 그 위에 빌드합니다([1.6](#16-게이트웨이의-새-이미지), #1219).
- 먼저 데이터베이스를 백업합니다([1.3](#13-데이터베이스-백업)). 0.8.1로 되돌려도 0.8.2 데이터베이스가 그대로 남고 0.8.1은 그 위에서 돕니다. 그 전 자료로 돌아가는 길은 백업입니다([8](#8-081로-되돌리기)).

## 1. 업그레이드 전에

### 1.1 지금 버전

```bash
helm list -n kubeast                          # CHART kubeast-0.8.1
helm get values kubeast -n kubeast -o yaml    # 직접 정한 값
```

0.8.0 이하에서 올린다면 먼저 [0.8.0에서 0.8.1로 업그레이드](upgrade-0.8.1.md)로 0.8.1에 올리고 자리 잡게 둡니다.

### 1.2 드라이런으로 미리 해 보기

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

내 값으로 0.8.2를 렌더하고 아무것도 바꾸지 않습니다. 검사가 멈추면 Helm이 무엇을 바꿀지 적은 오류를 냅니다. 0.8.2가 더한 검사는 다음과 같고, 차트 기본값에서 멈추는 것은 없습니다.

- `features.helmReleases.maxHistory`가 0보다 작거나 정수가 아니면 렌더가 멈춥니다.
- `nodes` 없는 `features.sharedWatch.clusterScoped`, `clusterScoped` 없는 `namespaced`가 멈추고, `excludeKinds`에 `secrets`나 공유하는 종류가 아닌 이름이 있어도 멈춥니다.
- `features.sharedWatch.enabled`와 `nodes`는 클러스터를 사람마다 그 사람으로 읽지 않거나 `multicluster.reviewQPS`가 0이면 멈추고, 오류가 정할 값을 말합니다.

### 1.3 데이터베이스 백업

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.2.dump
```

외부 데이터베이스는 그 데이터베이스의 백업을 씁니다. 두 방법과 복원은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#클러스터-안-데이터베이스-백업-backing-up-the-in-cluster-database)에 있습니다.

### 1.4 Kubeast로 올리는 Helm 릴리스

릴리스의 Values 탭에서 하는 업그레이드와 History 탭에서 하는 롤백은 릴리스의 리비전을 10개 남깁니다. Helm이 새 리비전을 쓰기 전에, 배포된 리비전은 두고 가장 오래된 것부터 지웁니다. `helm upgrade --history-max 10`과 같습니다. 0.8.1에서는 리비전마다 Secret 하나씩 모두 남겼으므로, 리비전이 10개를 넘은 릴리스의 첫 업그레이드가 한도를 넘은 리비전을 지웁니다(#1215).

- 지우려면 그 릴리스 Secret의 `delete` 권한이 필요합니다. 릴리스를 올릴 수는 있지만 그 Secret을 지울 수는 없는 역할은, 릴리스가 한도를 넘으면 업그레이드가 실패합니다. 그 역할에 Secret의 `delete`를 주거나, 아무것도 지우지 않는 `features.helmReleases.maxHistory: 0`을 둡니다.
- `helm`이나 GitOps 도구로 올린 릴리스는 그 도구의 한도를 따릅니다. Kubeast가 올리거나 롤백한 릴리스만 해당합니다.
- 업그레이드 미리 보기는 아무것도 지우지 않습니다.

### 1.5 화면의 영어 글을 읽는 스크립트와 시험

버튼, 메뉴 항목, 탭, 라벨, 열 머리, 제목은 첫 낱말과 이름만 대문자로 씁니다("New chat", "Add model", "Load logs", "Run now", "Last seen"). 몇몇 라벨은 가리키는 종류의 이름을 씁니다("ServiceAccount", "PriorityClass", "Create LimitRange"). 화면 이름(사이드바 항목과 그 페이지 제목), 쿠버네티스 종류, 제품 이름, 약어는 대문자를 그대로 두고, 한국어 화면은 영어 라벨을 보이던 곳만 바뀝니다. 콘솔의 요소를 영어 글로 찾는 스크립트, 시험, 브라우저 확장은 새 글로 찾아야 합니다. 역할, 테스트 ID, 주소로 찾는 것은 할 일이 없습니다(#1215).

### 1.6 게이트웨이의 새 이미지

차트의 게이트웨이 이미지 `images.gateway`는 `nginx/nginx-unprivileged:1.31.10-alpine3.24`(NGINX 1.31.10, Alpine 3.24)입니다. 0.8.1은 `nginxinc/nginx-unprivileged:1.31-alpine`을 썼습니다. NGINX는 1.31.7부터 이 이미지를 `nginx/nginx-unprivileged`로 게시하고, `nginxinc` 저장소는 보관(archived)되어 1.31.7에 머뭅니다(#1219).

- `images.gateway`를 직접 정한 설치는 자기 이미지를 그대로 씁니다. 업그레이드 전에 차트의 것과 견주어 봅니다.
- 노드가 미러나 허용 목록으로 이미지를 받는 설치는 업그레이드 전에 `nginx/nginx-unprivileged:1.31.10-alpine3.24`를 더합니다. 그러지 않으면 게이트웨이의 새 파드가 시작하지 못합니다.
- 콘솔 이미지 `kubeast-frontend`도 같은 이미지 위에 빌드합니다. 사용자(101), 포트, 경로는 같고, 값 파일에서 할 일은 없습니다.

### 1.7 차트에 든 PostgreSQL 이미지

차트의 PostgreSQL 이미지 `images.postgres`는 `postgres:18-alpine` 그대로입니다. 위쪽에서 이 이미지를 다시 빌드하기 전까지, Alpine의 libxml2와 `gosu`를 빌드한 Go 표준 라이브러리에 고친 판이 나온 높음(high) 항목이 남아 있습니다. Kubeast 자체 이미지에는 없습니다. 운영에서는 바깥 PostgreSQL을 쓰세요(`postgresql.enabled: false`, [여러 대로 띄우기](high-availability.md#어느-서비스를-여러-대로-띄울-수-있나), [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#데이터베이스-tls-tls-to-the-database)). 0.8.2 다음 릴리스는 `images.postgres`를 고친 판으로 고정합니다.

## 2. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values
```

- 마이그레이션 00036은 auth-service가 시작할 때 적용하고, `migrations.mode: job`이면 마이그레이션 Job이 적용합니다. 표 `shared_watch_switch`를 더하며, 그 표는 `features.sharedWatch`를 켰을 때 k8s-service만 읽고 씁니다. auth-service, session-service, k8s-service, ai-service는 스키마 36을 기다립니다. 아래 리허설에서는 거의 빈 데이터베이스에서 6~229 ms 걸렸습니다.
- `--wait` 없는 `helm upgrade`는 파드가 준비되기 전에 끝납니다. 끝난 뒤 파드를 봅니다([7](#7-업그레이드한-뒤)). 마이그레이션이 실패하면 다른 서비스의 새 파드가 그것을 기다리는 네 서비스의 옛 파드 곁에 남고, 실패는 그 파드들과 auth-service 로그에만 보입니다. `migrations.mode: job`이면 Job이 실패하고 서비스는 하나도 바뀌지 않습니다.
- Kubeast의 Deployment는 모두 새 이미지를 받아 파드를 하나씩 바꿉니다. 게이트웨이 파드는 새 이미지와 location 때문에 한 번 바뀝니다. 멈추는 파드에 열려 있던 터미널과 따라가던 로그는 0.8.1처럼 끝납니다.
- 0.8.2의 변경은 번들 PostgreSQL과 Redis 파드를 건드리지 않습니다.
- `--reuse-values`는 0.8.1처럼 안내와 함께 멈춥니다.
- 0.8.1에서 올리는 이 업그레이드를 kind(Kubernetes 1.37.0, Helm 4.2.4)에서 여섯 번 리허설했습니다(차트 기본값, 다른 키가 있거나 없는 `secrets.existingSecret`, 외부 데이터베이스, 복제본 셋, AI 끔). `helm upgrade`는 33~34초 걸렸고, 0.8.1 파드는 첫 파드를 지운 뒤 16~18초 안에 모두 없어졌습니다. 그동안 1초마다 물은 여섯 경로(게이트웨이, 로그인 키, 콘솔 페이지, 클러스터 목록 하나, 채팅 세션, 로그인한 계정)는 200 말고 다른 답을 받지 않았고 멈춘 것도 없었으며, 가장 느린 답은 1.04초였습니다. 번들 PostgreSQL 파드는 그대로였고, 계정의 비밀번호, API 키, 역할은 그 뒤에도 전처럼 됐습니다. Kubernetes 1.29.14에서는 `podShutdown.preStopSeconds: 0`인 0.8.1 설치가 올라가고 모든 Deployment가 준비됐습니다.

## 3. 바꿔야 하는 값

없습니다.

다음 값은 새로 생겼고 기본으로 **꺼져** 있으며, 0.8.1의 값을 그대로 쓴 업그레이드에서도 꺼져 있습니다. `ai.logReadWhole`과 `ai.causeMode`입니다(alpha, #1218, #1220, #1221, #1222). 0.8.2 AI 관문에서 원인이 컨테이너 로그에 드러나는 질문에 원인 질문 모드가 기준에 못 미쳐, 둘 다 설치에서 켜야 쓰는 기능으로 두었습니다. 켜는 방법과 바뀌는 것은 [5](#5-ai-변경-켜기)에 있습니다.

`features.helmReleases.maxHistory`가 새로 생겼고 기본값은 10입니다. Kubeast가 하는 Helm 업그레이드와 롤백이 릴리스에 남기는 리비전 수이고, `0`이면 모든 리비전을 남깁니다(beta, #1215).

다음 값도 새로 생겼고 꺼져 있습니다. `features.sharedWatch.enabled`, `nodes`, `clusterScoped`, `namespaced`, 그리고 빈 목록 `excludeKinds`, `excludeClusters`입니다(alpha, #1214). 꺼져 있으면 실시간 목록을 공유하지 않고, `PUT /api/v1/sharedwatch/off`는 404로 답하며, 어떤 k8s-service 파드도 새 표를 읽지 않습니다. 값마다 하는 일은 [설정](configuration.md)에, 무엇을 돌려 보았는지는 그 문서의 "[새 값의 단계](configuration.md#새-값의-단계)"에 있습니다. 공유 watch를 켠 채 700명이 접속한 상태에서 k8s-service를 재시작하자 690개 화면은 다시 연결됐고, 10개는 새로 고칠 때까지 첫 업데이트를 받지 못했습니다.

사건 요약, 가설, 원인 결론은 값을 더하지 않고 `ai.causeMode`를 따릅니다. 원인 결론 모델은 Admin → AI Models의 "어느 모델이 답하는지"에서 고르거나 `PUT /api/v1/ai/model-configs/uses/cause_conclusion`으로 정하며, 업그레이드 뒤에는 고른 모델이 없습니다(#1219).

`images.gateway`가 새 이미지로 바뀝니다([1.6](#16-게이트웨이의-새-이미지), #1219).

`resources.k8sService.limits.memory`가 `512Mi`에서 `768Mi`가 됩니다. 노트북 kind 클러스터에서 500명이 한꺼번에 쓸 때 k8s-service가 512Mi 가운데 502~506 MiB까지 올라갔고 재시작은 없었습니다. `--reset-then-reuse-values`로 올리면 값에 한도를 따로 정하지 않은 한 새 한도를 받고, k8s-service의 Go 수집기 한도도 따라 바뀝니다(85 %, 653 MiB). `resources.k8sServiceStream`은 `512Mi` 그대로입니다. 많은 사람이 큰 클러스터를 쓴다면 여전히 `1Gi`로 올립니다([아키텍처](architecture.md#많은-사람이-큰-클러스터를-쓸-때), #1221).

차트의 ConfigMap에 `AI_LOG_READ_WHOLE: "false"`, `AI_CAUSE_MODE: "false"`, `HELM_MAX_HISTORY: "10"` 세 줄이 더해집니다. 체크섬이 바뀌므로, 그것을 읽는 Kubeast 파드는 새 이미지 때처럼 한 번 바뀝니다. k8s-service에는 변수 여섯이 더해집니다. `SHARED_WATCH_ENABLED`, `SHARED_WATCH_NODES`, `SHARED_WATCH_CLUSTER_SCOPED`, `SHARED_WATCH_NAMESPACED`는 각각 `"false"`, `SHARED_WATCH_EXCLUDE_KINDS`, `SHARED_WATCH_EXCLUDE_CLUSTERS`는 빈 값입니다. 게이트웨이에는 `/api/v1/sharedwatch` location이 더해집니다. 차트 기본값에서 0.8.2는 차트 객체, ClusterRole, Role을 더하지 않습니다.

## 4. 저절로 바뀌는 것

**Helm 릴리스**

- Kubeast가 하는 업그레이드와 롤백은 리비전을 10개 남깁니다([1.4](#14-kubeast로-올리는-helm-릴리스), #1215).
- Helm 릴리스의 실시간 갱신은 요약에 쓰는 필드만 풉니다. 전에는 이벤트마다 릴리스의 차트, 값, 매니페스트를 풀었습니다. 화면에 보이는 것은 같습니다(#1214, #1215).

**목록**

- Deployment, ConfigMap, PersistentVolumeClaim, 파드 목록 GET과 CRD 목록은 API 서버의 JSON을 항목 하나씩 읽고 행이 읽는 것만 풉니다. 그래서 목록을 읽는 동안 k8s-service 메모리를 훨씬 덜 씁니다. 행은 통째로 풀었을 때의 행과 같고, 요청은 전과 같은 클라이언트와 속도 제한을 거칩니다(#1214, #1215).
- ConfigMap의 실시간 갱신은 데이터의 키만 풀고 값은 풀지 않습니다(#1214, #1215).

**화면**

- 영어 글은 문장 첫 글자만 대문자로 씁니다([1.5](#15-화면의-영어-글을-읽는-스크립트와-시험), #1215).
- 서랍 태그의 구분자(라벨이나 어노테이션의 키와 값 사이 콜론)는 흐린 글색으로 모든 색 모드에서 대비를 지키고, 화면 읽기 프로그램은 그것을 빼고 키와 값을 읽습니다(#1215).
- 플로팅 채팅 버튼은 마우스 휠로 페이지나 서랍을 내려 읽는 동안 숨습니다. 스크롤 막대와 키보드로 내릴 때처럼 됩니다(#1215).

**GPU**

- `nvidia.com/mig.capable=false` 라벨이 붙은 노드(GPU Operator가 T4에 붙이는 라벨)는 MIG 전략과 상관없이 GPU 대시보드와 AI 도구 `gpu`에서 MIG 꺼짐으로 읽습니다(#1215).
- dcgm-exporter 4.8.4가 메모리 온도를 알리지 않는 GPU에 쓰는 0은 4.9.0에서처럼 알리지 않음으로 읽습니다(#1215).

## 5. AI 변경 켜기

`ai.logReadWhole`과 `ai.causeMode`는 기본으로 꺼져 있습니다. 꺼져 있으면 도구, 지시문, 답이 0.8.1과 바이트까지 같습니다. 0.8.2 AI 관문에서 원인이 컨테이너 로그에 드러나는 질문에 원인 질문 모드가 기준에 못 미쳐, 둘 다 설치에서 켜야 쓰는 기능으로 두었습니다. 이 업그레이드가 자리 잡은 뒤 `helm upgrade`를 한 번 더 해서 켭니다.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values --set ai.logReadWhole=true --set ai.causeMode=true
```

- `ai.logReadWhole: true`: `k8s_get_pod_logs`가 컨테이너 로그 전체를 읽습니다(아래). 꺼져 있으면 전처럼 마지막 2,000줄까지만 읽습니다.
- `ai.causeMode: true`: 원인을 묻는 질문과 모든 알림 조사가 원인 질문 모드로, 도구 결과를 12,000자까지 읽으며 돕니다(아래). 꺼져 있으면 모든 질문과 알림 조사가 0.8.1처럼 돕니다.
- 다음 업그레이드도 `--reset-then-reuse-values`로 하면 켜진 채로 남고, 따로 값 파일을 쓰는 업그레이드는 그 파일에 이 값이 있어야 합니다. ConfigMap의 줄이 바뀌므로 AI 파드는 한 번 바뀝니다.
- 사건 요약, 가설, 원인 결론은 따로 스위치가 없고 `ai.causeMode`를 따릅니다. 다시 `false`로 두면 모드의 나머지와 함께 꺼지며, 그러면 k8s-service는 `ai.timelineChanges`나 알림 조사의 `changesFirst`가 열지 않는 한 changes 경로에 다시 404로 답합니다. 원인 결론 모델만 멈추려면 Admin → AI Models에서 그 선택을 비우거나 `PUT /api/v1/ai/model-configs/uses/cause_conclusion`에 `{"config_id": null}`을 보냅니다.
- Docker Compose: `.env`에 `AI_LOG_READ_WHOLE=true`, `AI_CAUSE_MODE=true`를 더하고 `docker compose up -d`를 돌립니다. `install-docker.sh`는 `.env`를 다시 쓰면서 직접 더한 줄을 없애므로, 그 뒤에 다시 더하거나 `--skip-env`로 돌립니다([9](#9-docker-compose)).

켜면 다음이 바뀝니다.

**AI: 파드 로그 도구** (`ai.logReadWhole`, #1218, #1220, #1221)

- `k8s_get_pod_logs`는 컨테이너 로그의 마지막 2,000줄 대신 로그 전체를 한 줄씩 읽습니다. 64 MiB, 1,000,000줄, 20초까지 읽고, 그 뒤에는 최신 줄을 다시 읽으며, 답에 필요한 것만 들고 있습니다.
- 답은 무엇을 읽었는지와, 끝난 컨테이너 실행이 어떻게 끝났는지(kubelet이 남긴 종료 코드, 이유, 메시지)로 시작합니다. 기본으로 로그의 줄 모양을 흐름으로 줍니다. 오류, 그다음 경고를 각각 처음 나온 순서로, 그다음 3줄 이하인 모양을 로그 순서로, 그다음 나머지를 줄이 많은 순으로 두고, 모양마다 횟수, 첫 줄과 마지막 줄 번호와 시각, 컨테이너가 시작한 뒤 몇 초인지, 지금도 나는지, 첫 줄과 마지막 줄이 다른 숫자 최대 셋을 적습니다. 그 뒤에 가장 이른 오류와 그 앞뒤 줄, 최신 줄을 줍니다. `grep`은 로그 전체에서 세고, 처음과 마지막으로 맞은 줄을 줄 번호와 함께 줍니다. `head_lines`, `summary`, `since_time`, `until_time`, `around_line` 인자가 새로 생겼습니다.
- 스택 트레이스의 프레임처럼, 공백이나 탭으로 시작하지 않는 줄 뒤에 공백이나 탭으로 시작하는 줄은 앞 줄의 스택으로 보고 자기 모양을 따로 만들지 않습니다. 2줄 이상인 오류·경고 모양은 앞 `<_>`가 각각 서로 다른 값을 몇 개 가졌는지만 적고 값은 적지 않으며, 읽은 첫 줄이 그 실행 시작보다 5분 넘게 늦으면 앞 줄이 회전으로 빠졌을 수 있다고 적습니다.
- 긴 로그는 tool-server가 읽는 시간이 20초까지 늘지만 메모리는 늘지 않습니다([기능](features.md)).

**AI: 원인을 묻는 질문** (`ai.causeMode`, #1218, #1220, #1221)

- 무엇이 왜 실패하거나 느린지, 근본 원인이나 무엇이 잘못됐는지, 클러스터나 네임스페이스의 문제를 묻는 채팅 질문(영어나 한국어, 재시작, 삭제, 스케일, 롤백, 패치, 수정도 함께 청하는 질문은 아님)과 모든 알림 조사는 원인 질문 모드로 돕니다. 다른 질문, 플로팅 채팅, MCP 서버는 전과 같습니다.
- 지시문에서 호출 몇 번이나 한 출처에서 읽기를 끝내라는 줄이 빠지고, 읽기 도구는 20개까지만 내주며, 호출마다 무엇을 읽었는지를 코드가 셉니다. 답하기 전에 한 번, 내준 도구로 읽을 수 있었지만 어느 호출도 읽지 않은 곳을 모델에게 알리고, 답을 남기기 전에 코드가 주 원인을 호출 결과와 대조해 걸린 것을 한 번 알립니다. 알림은 많아야 둘이고, 그 차례에는 답이 써지는 동안이 아니라 다 쓴 뒤에 보입니다.
- 지시문은 물은 워크로드의 로그를 어떻게 읽고 따질지(이전 실행, 컨테이너마다, 오류·경고 줄은 설명할 증상)도 말하고, 검사는 답의 로그 읽기를 그에 대어 봅니다. `logs_not_read`, `previous_not_read`, AI 채팅에서는 `log_errors_unweighed`, `log_read_once`, `ruled_out_against_log`이며, 같은 두 번의 알림 안에 듭니다. 이름공간으로 제한된 권한 범위에 `kube-system`이 없으면 모델에게 읽지 않았다고 알리는 곳에서 클러스터 DNS를 빼고, 이름이나 연결이 실패할 때 답이 DNS를 확인하지 못했다고 한 줄로 적습니다.
- 이런 질문은 알림과 그 뒤 읽기 때문에 모델 호출이 한두 번 늘 수 있고, 모델의 `tool_result_chars`를 따로 정하지 않았으면 도구 결과를 6,000자 대신 12,000자까지 읽으므로 0.8.1보다 토큰을 더 쓸 수 있습니다. `issues`는 그 길이 안에서 요약, 근원 후보, 증상 차례로 답합니다.
- 이름을 찾지 못한 `k8s_find_resource`의 답은 모든 질문에서 그 이름 찾기가 끝났다고 말하고, 일이 끝났다고 말하지 않습니다.
- 저장한 답은 사용량에 `cause_axes`와 `cause_checks`를 남기고, 조사는 결과에 남깁니다([기능](features.md), [AI 알림](ai-alerts.md)).

**AI: 사건 요약, 가설, 원인 결론** (`ai.causeMode`, #1219)

- API 키를 쓰는 AI 채팅의 원인 질문은 첫 모델 호출 전에 서버가 질문에 맞춰 읽습니다. `issues`, 타임라인의 changes 보기와 그 Warning 이벤트·롤아웃, 이름을 정한 네임스페이스 하나의 changes 보기, 네임스페이스 최대 셋의 리소스 그래프이며, 15초 안에 많아야 일곱 번 읽습니다. 읽기마다 묻는 사람으로, 같은 권한 표를 거쳐 돌고, 저마다 `ai.tool.call` 행(iteration 0)과 화면의 도구 블록을 남깁니다. 모델은 찾은 것을 도구 결과 하나(호출 0)로 도구 결과 길이 안에서 받습니다. Claude 구독에는 요약이 없습니다.
- 요약은 `ai.causeMode`가 켜져 있으면 changes 보기를 읽으므로, k8s-service는 `ai.timelineChanges`가 꺼져 있어도 타임라인의 changes 경로(`/api/v1/timeline/changes`, `/api/v1/namespaces/{namespace}/timeline/changes`)에 답합니다. 이 경로는 언제 무엇이 바뀌었는지(시각, 관리자, 이름, 이미지, 필드·키 이름)만 답하고 값은 답하지 않으며, ConfigMap과 Secret은 메타데이터로만 읽고, 물은 사람으로 같은 `list` 권한을 써서 읽습니다([클러스터 요구 사항](cluster-requirements.md)). 요약이 이름을 정한 네임스페이스 하나를 읽을 때는 `ai.timelineChangesMore`가 꺼져 있어도 그 목록(Job, NetworkPolicy, Service, Deployment, StatefulSet을 메타데이터로)을 함께 청합니다. 모델에게는 여전히 `ai.timelineChanges`일 때만 그 보기를 내주고, 모델이 직접 부른 호출은 `ai.timelineChangesMore`일 때만 그 목록을 받습니다. `ai.causeMode`가 꺼져 있으면 경로는 0.8.1 그대로입니다.
- 모델은 가설 2~4개를 따지고, 답을 남기기 전에 코드가 그 가설을 같은 답의 호출과 대조합니다. 알림은 같은 두 번 안에 듭니다. 답에는 "제외한 가설" 아래에 아님으로 판정한 가설을 한 줄씩, 그것을 반박한 호출과 함께 보여 줍니다. 저장한 답은 사용량에 `cause_brief`와 `cause_ledger`를 남깁니다.
- Admin → AI Models의 "어느 모델이 답하는지"에 원인 결론이라는 사용처가 새로 생겼습니다. 거기서 모델을 고르면 채팅이나 조사의 모델이 읽고, 고른 모델이 원인 질문의 답과 모든 알림 조사의 보고서를 같은 메시지로 한 번에, 도구 없이 씁니다. 고른 모델이 꺼져 있거나 돌 수 없거나, 호출이 실패하거나 빈 답을 내면 읽은 모델의 답을 남깁니다. 고르지 않으면 아무것도 바뀌지 않습니다. Claude 구독은 고를 수 없습니다.
- 원인 질문은 0.8.1보다 토큰을 더 쓸 수 있습니다. 요약이 도구 결과 하나를 더하고, 고른 결론 모델이 호출 하나를 더합니다. 채팅 한도는 두 모델을 모두 셉니다([기능](features.md), [AI 알림](ai-alerts.md)).

## 6. 이번 업그레이드에서 한 번 일어나는 일

- Kubeast 파드는 새 이미지와 ConfigMap의 새 줄 때문에, 게이트웨이 파드는 새 이미지와 location 때문에 하나씩 바뀝니다. k8s-service의 새 파드는 `768Mi` 한도로 뜹니다.
- 업그레이드 동안 열어 둔 0.8.1 콘솔 페이지는 다시 불러오기 전까지 0.8.1 화면을 그립니다.
- 마이그레이션 00036이 `shared_watch_switch`를 더합니다(#1214).
- 리비전이 10개를 넘은 릴리스를 Kubeast로 처음 올리거나 롤백하면 가장 오래된 리비전을 지웁니다([1.4](#14-kubeast로-올리는-helm-릴리스)).
- 번들 PostgreSQL은 파드를 그대로 둡니다.

## 7. 업그레이드한 뒤

```bash
helm list -n kubeast                 # CHART kubeast-0.8.2
kubectl -n kubeast get pods          # 모든 파드가 Running이고 준비됨
helm get notes kubeast -n kubeast    # 설치 안내
```

준비되지 않는 파드가 있으면 `kubectl -n kubeast logs deploy/<서비스>`가 까닭을 말하고, 마이그레이션 실패는 `kubectl -n kubeast logs deploy/auth-service`가 말합니다.

## 8. 0.8.1로 되돌리기

```bash
helm history kubeast -n kubeast                        # 0.8.1의 리비전
helm rollback kubeast <revision> -n kubeast
```

- **데이터베이스**: `helm rollback`은 Down 마이그레이션을 돌리지 않으므로 `shared_watch_switch`가 남습니다. 0.8.1 서비스는 스키마 35 이상을 기다리고 스키마 36은 그것을 채우며, 그 표는 어느 서비스도 읽지 않습니다. 0.8.2 전에 받은 백업은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#복원-restoring)대로 되살립니다. 마이그레이션 00036은 그 표가 없을 때만 만듭니다. 리허설에서 `helm rollback`은 16~38초 걸렸고, 0.8.1은 스키마 36 데이터베이스에서 마이그레이션 오류 없이 시작했으며, 주요 화면의 자기 end-to-end 시험이 거기서 통과했고, 0.8.2에서 저장한 공유 실시간 목록의 끔 목록은 되돌린 뒤와 다시 올린 뒤에도 남았으며, 다시 0.8.2로 올릴 때는 마이그레이션할 것이 없었습니다.
- **AI**: 0.8.1은 두 스위치를 읽지 않습니다. 로그 도구는 마지막 2,000줄을 읽고 모든 질문이 전처럼 돕니다. 0.8.2가 저장한 답의 사용량에 든 `cause_axes`, `cause_checks`는 쓴 대로 남습니다.
- **Helm 릴리스**: 0.8.1의 업그레이드와 롤백은 다시 모든 리비전을 남깁니다. 0.8.2가 지운 리비전은 돌아오지 않습니다.
- **화면**: 0.8.1 프런트엔드가 0.8.1 화면을 그 대문자대로 그립니다.
- **공유 실시간 목록**: 0.8.1은 `features.sharedWatch`를 하나도 읽지 않고, 전체 관리자가 저장한 끔 목록은 표에 읽히지 않은 채 남습니다.
- **원인 결론**: 0.8.1은 원인 결론 선택을 읽지 않으므로, 읽은 모델이 다시 답을 씁니다. 선택은 데이터베이스에 남고 0.8.2로 다시 올리면 다시 읽힙니다. 0.8.2가 저장한 답의 사용량에 든 `cause_brief`, `cause_ledger`, `cause_conclusion`은 쓴 대로 남습니다.
- **changes 경로**: 0.8.1의 k8s-service는 전처럼 `ai.timelineChanges`나 알림 조사의 `changesFirst`일 때만 답합니다.
- **게이트웨이**: 되돌리면 0.8.1의 게이트웨이 이미지로 돌아갑니다.
- **메모리**: 되돌리면 k8s-service의 한도가 0.8.1의 `512Mi`로 돌아갑니다.

## 9. Docker Compose

체크아웃에서 올립니다. 스크립트는 `.env`의 비밀번호와 키를 그대로 두지만 직접 더한 줄은 없어지므로, 스크립트 뒤에 다시 더하거나 `--skip-env`로 돌립니다. 쓰는 게이트웨이 포트를 줍니다.

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.2.dump
git fetch --tags && git checkout v0.8.2
./install-docker.sh --port <your port>
```

`KUBEAST_TAG`를 정했다면 `v0.8.2`로 바꾸거나 지웁니다.

- **AI 스위치**: Compose는 차트처럼 `AI_LOG_READ_WHOLE`과 `AI_CAUSE_MODE`를 `false`로 둡니다. 켜려면 스크립트 뒤에 `.env`에 켤 것을 `true`로 더하고 `docker compose up -d`를 돌립니다([5](#5-ai-변경-켜기)).
- **공유 실시간 목록**: Compose는 `SHARED_WATCH_*` 변수를 꺼 둡니다.
- **changes 경로**: Compose는 k8s-service에도 `AI_CAUSE_MODE`를 주므로, 켜져 있으면 차트처럼 사건 요약을 위해 그 경로에 답합니다.
- **차트와 같은 것**: 마이그레이션, Kubeast의 업그레이드와 롤백이 남기는 Helm 리비전, 목록 읽기, 화면, 콘솔 이미지, GPU 읽기. Compose의 게이트웨이는 차트의 게이트웨이 이미지가 아니라서 바뀌지 않고, Compose는 메모리 한도를 두지 않으므로 k8s-service의 새 한도는 차트에만 해당합니다.
- **되돌리기**: `git checkout v0.8.1 && ./install-docker.sh --port <your port>`.
