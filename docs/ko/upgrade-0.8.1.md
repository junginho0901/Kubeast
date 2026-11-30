[English](../upgrade-0.8.1.md) | **한국어**

# 0.8.0에서 0.8.1로 업그레이드

**손 써야 하는 변경: 차트가 만든 값에는 없음.** 서명 키, 공유 비밀값, OIDC 공급자 키를 직접 넣은 설치는 업그레이드 전에 확인할 것이 있습니다([1.4](#14-직접-넣은-키와-공유-비밀값)). 비밀번호로 로그인하는 스크립트, 자기 키 변수를 적지 않은 `openai`가 아닌 공급자의 AI 모델 설정, `base_url`이 OpenAI API가 아닌 `openai` 설정은 바꿔야 할 수 있습니다([1.5](#15-스크립트와-모델-설정)). [0.7.9에서 0.8.0으로 업그레이드](upgrade-0.8.0.md#4-저절로-바뀌는-것)가 AI 승인 카드로 승인한 쓰기에 대해 적은 한계는 0.8.1에서 없어졌습니다([4](#4-저절로-바뀌는-것)).

이 문서는 0.8.0 설치를 0.8.1로 올릴 때 먼저 확인할 것, 저절로 바뀌는 것, 바꿔야 하는 값, 업그레이드가 한 번 하는 일, 되돌리는 방법을 다룹니다.
업그레이드 명령은 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 `--version 0.8.1`을 쓴 것입니다.
항목마다 그 변경을 만든 풀 리퀘스트 번호를 붙였습니다.

아래 명령은 네임스페이스 `kubeast`의 릴리스 `kubeast`를 기준으로 합니다. 자기 이름으로 바꿔 씁니다.

## 요약

- 먼저 [1.2](#12-드라이런으로-미리-해-보기)의 드라이런을 돌립니다. 업그레이드를 멈출 수 있는 검사는 모두 거기서 멈추고, 아무것도 바뀌지 않습니다.
- 0.7.9 이하에서 올린다면 먼저 0.8.0으로 올립니다([1.1](#11-지금-버전)).
- auth-service는 2048비트보다 작은 RSA 서명 키에서, 서비스들은 32바이트보다 짧은 공유 비밀값에서 시작하다 멈춥니다. 그렇게 작은 값은 직접 넣은 값뿐입니다. 먼저 크기를 읽어 보세요([1.4](#14-직접-넣은-키와-공유-비밀값), #1194).
- 2048비트보다 작은 OIDC 공급자의 RSA 키로는 토큰을 확인하지 않으므로 그 SSO 로그인은 거부됩니다([1.4](#14-직접-넣은-키와-공유-비밀값), #1194).
- 로그인과 토큰 갱신 응답 본문에 토큰이 없습니다. 콘솔은 할 일이 없고, 그 본문에서 토큰을 읽던 스크립트는 쿠키를 읽거나 API 키를 써야 합니다([1.5](#15-스크립트와-모델-설정), #1195).
- 키 변수를 적지 않았거나 적은 변수가 비어 있는 `openai`가 아닌 공급자의 AI 모델 설정은 더는 `OPENAI_API_KEY`를 받지 않고, `base_url`이 OpenAI API가 아닌 `openai` 설정도 받지 않습니다([1.5](#15-스크립트와-모델-설정), #1197, #1201).
- 차트가 값을 `values.schema.json`으로 검사합니다. 타입이 다른 값은 아무것도 렌더하기 전에 업그레이드를 멈춥니다([1.2](#12-드라이런으로-미리-해-보기), #1199).
- 새 비밀번호는 흔한 비밀번호와 이 제품의 낱말로 검사합니다. 전에 정한 비밀번호로는 그대로 로그인합니다([4](#4-저절로-바뀌는-것), #1189).
- 게이트웨이는 모든 API 응답에 `Cache-Control: no-store`를, `Referrer-Policy: same-origin`과 `base-uri 'none'`인 CSP를 보내고, 서비스의 상한을 넘은 요청 본문에는 JSON으로 413을 답합니다([4](#4-저절로-바뀌는-것), #1188, #1199).
- 어떤 서비스에도 없는 `/api/` 아래 경로는 JSON 404로, 제때 답하지 않은 URL의 Prometheus는 504 "server did not answer in time"으로 답합니다. 그 답을 읽던 스크립트는 바꿔야 할 수 있습니다([1.5](#15-스크립트와-모델-설정), #1203).
- 채팅 보존 기간 정리는 session-service가 하고 감사 행도 따로 남깁니다([4](#4-저절로-바뀌는-것), #1199).
- Deployment는 서비스마다 템플릿 파일 하나입니다. 차트가 렌더하는 것은 같습니다([4](#4-저절로-바뀌는-것), #1199).
- 데이터베이스가 스키마 34에서 35가 됩니다. 마이그레이션 00035가 열 `clusters.log_search_service` 하나를 더하고 다른 표는 바꾸지 않습니다(#1199).
- 바꿔야 하는 값은 없습니다. 새 값은 정하기 전에는 아무것도 바꾸지 않습니다([3](#3-바꿔야-하는-값)).
- AI 승인 카드로 승인한 쓰기는 대화가 그 전 읽기에서 남겨 둔 답을 버립니다. 0.8.0은 버리지 않았고, 그 업그레이드 문서도 그렇게 적었습니다([4](#4-저절로-바뀌는-것), #1199).
- 먼저 데이터베이스를 백업합니다([1.3](#13-데이터베이스-백업)). 0.8.0으로 되돌려도 0.8.1 데이터베이스가 그대로 남고 0.8.0은 그 위에서 돕니다. 그 전 자료로 돌아가는 길은 백업입니다([7](#7-080으로-되돌리기)).

## 1. 업그레이드 전에

### 1.1 지금 버전

```bash
helm list -n kubeast                          # CHART kubeast-0.8.0
helm get values kubeast -n kubeast -o yaml    # 직접 넣은 값
```

0.7.9 이하에서 올린다면 먼저 [0.7.9에서 0.8.0으로 업그레이드](upgrade-0.8.0.md)대로 0.8.0으로 올리고 자리 잡게 둡니다.

### 1.2 드라이런으로 미리 해 보기

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

지금 값으로 0.8.1을 렌더하고 아무것도 바꾸지 않습니다. 검사가 멈추면 Helm이 무엇을 바꿔야 하는지 담은 오류를 출력합니다. 0.8.1이 더하는 검사는 다음과 같습니다.

- `values.schema.json`: `values.yaml`이 정한 타입과 다른 값은 키와 타입을 말하며 멈춥니다. 예를 들어 따옴표로 쓴 스위치 `ai.askOnceMore: "false"`는 템플릿이 켬으로 읽던 값입니다. 따옴표 없이 쓰세요. 스키마에 없는 키는 지나갑니다([설정 — 값 스키마](configuration.md#값-스키마)).
- `retention.chatDays`를 정했으면 session-service 파드마다(롤아웃 때 하나 더 뜨는 파드 포함) 데이터베이스 연결을 하나 더 셉니다. 합이 `postgresql.maxConnections`에 몇 개 차이로 가까웠던 설치는 올려야 할 수를 말하며 멈춥니다.
- `multicluster.clusterHeaderWaitSec`의 1~4와 `modules.console.enabled: false`는 무엇을 정할지 말하며 멈춥니다. 두 값 모두 0.8.0에는 없습니다.

### 1.3 데이터베이스 백업

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.1.dump
```

외부 데이터베이스라면 그 데이터베이스의 백업을 씁니다. [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#클러스터-안-데이터베이스-백업-backing-up-the-in-cluster-database)에 두 방법과 복원이 있습니다.

### 1.4 직접 넣은 키와 공유 비밀값

차트가 만든 값과 `install-docker.sh`가 쓰는 값은 이 검사를 통과합니다. 걸릴 수 있는 것은 직접 넣은 값뿐입니다. 키나 값을 출력하지 않고 크기만 읽는 명령과 바꾸는 방법은 [설치와 첫 설정 — 업그레이드](getting-started.md#업그레이드)에 있습니다.

- **auth-service의 서명 키**(`jwt_private.pem`): 2048비트보다 작으면 auth-service가 데이터베이스를 열기 전에 시작하다 멈추고, 로그에 키 파일과 그 크기를 남깁니다. 차트는 4096비트 키를, auth-service는 2048비트 키를 만듭니다. 직접 넣은 키는 `auth.signingKey.existingSecret`에 적은 Secret, 차트의 키 대신 `kubeast-auth-keys`에 넣은 키, 또는 Docker Compose 볼륨 `auth_keys`에 둔 파일입니다. 새 키로 바꾸면 옛 키로 서명한 세션은 모두 끝나므로 모두 다시 로그인합니다(#1194).
- **공유 비밀값** `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN`, 그리고 `features.alertInvestigation`이 켜져 있으면 `ALERT_WEBHOOK_TOKEN`: 32바이트보다 짧으면 그것을 읽는 서비스마다 시작하다 멈추고, 로그에 변수 이름과 길이만 남기며 값은 남기지 않습니다. 차트는 모두 40자로 만듭니다. 직접 넣은 값은 `secrets.existingSecret`에 적은 Secret에 있거나, 차트의 값 대신 `kubeast-secrets`에 넣었거나, Compose `.env`에 있습니다. `ALERT_WEBHOOK_TOKEN`을 새로 만들면 그것으로 만드는 클러스터마다의 토큰도 바뀝니다(#1194).
- **OIDC 공급자의 키**(`auth.oidc.enabled`): 2048비트보다 작은 RSA 키로는 ID 토큰을 확인하지 않으므로 그 로그인은 `oidc_token`으로 거부되고, auth-service 로그가 키의 `kid`와 크기를 남깁니다. 공급자가 2048비트 이상의 키로 ID 토큰에 서명하게 하세요. `auth.passwordLogin`이 허락하면 비밀번호 로그인은 그대로 됩니다(#1194).

먼저 올렸다면: Kubernetes에서는 멈춘 새 파드 대신 옛 파드가 계속 답하므로, 키나 값을 바꿀 때까지 롤아웃이 끝나지 않습니다. 서명 키가 2048비트보다 작으면 다른 서비스의 새 파드는 옛 auth-service 파드가 그 키로 계속 서명하는 토큰을 거절하므로, 그 파드들이 답하기 시작하면 아무도 콘솔을 쓸 수 없습니다. `migrations.mode: job`이고 `INTERNAL_API_TOKEN`이 짧으면 마이그레이션 Job이 먼저 멈추고, 데이터베이스나 워크로드가 바뀌기 전에 업그레이드가 거기서 실패합니다.

### 1.5 스크립트와 모델 설정

- **비밀번호로 로그인하는 스크립트**(`POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`): 응답은 `{"user": …}`이고 `access_token`과 `token_type`이 없습니다. 스크립트가 응답의 `Set-Cookie` 헤더에서 `kubeast.token` 쿠키(또는 `AUTH_COOKIE_NAME`이 정한 쿠키)를 읽게 하거나 API 키를 쓰게 하세요([보안·감사 — 로그인](security-audit.md#로그인)). 본문에서 읽은 것을 보내는 스크립트는 401을 받습니다(#1195).
- **API 응답을 읽는 스크립트**: 어떤 서비스에도 없는 `/api/` 아래 경로(예: `/api/v1/cluster/prometheus/…` 대신 쓴 `/api/v1/prometheus/…`)는 `application/json`인 `{"detail": "Not found: no API has this path"}`와 함께 404로 답합니다. 전에는 게이트웨이가 콘솔 페이지를 200으로 보냈고, 스크립트는 그것을 자료가 없는 답으로 읽었습니다. URL로 읽는 Prometheus가 15초 안에 답하지 않으면 502 "server unreachable" 대신 504 "server did not answer in time"으로 답합니다. 연결 거절이나 풀리지 않는 이름은 그대로 502 "server unreachable"입니다. 502를 찾던 스크립트는 제때 답하지 않은 저장소에 504를 받습니다(#1203).
- **`openai`가 아닌 공급자의 AI 모델 설정**: 키 변수를 적지 않았거나 적은 변수가 ai-service에서 비어 있으면 더는 `OPENAI_API_KEY`를 받지 않습니다. `anthropic`, `gemini`, `google`, `azure`, `azureopenai` 설정은 보내기 전에 거절하고("API key is missing"), `custom`이나 `ollama` 설정, `base_url`이 있는 다른 이름의 설정은 키 없이 부르거나, 적은 키 변수가 비어 있으면 그 변수 이름을 말하며 거절합니다. Admin → AI Models에서 그런 설정에 자기 키를 담은 변수(`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `ai.apiKeysSecret`의 `KUBEAST_AI_KEY_<NAME>`, 또는 그 엔드포인트가 받아야 할 때만 `OPENAI_API_KEY` 그대로)를 적으세요. 엔드포인트가 키를 받지 않는 `custom`이나 `ollama` 설정은 할 일이 없습니다(#1197, #1201).
- **`base_url`이 OpenAI API가 아닌 `openai` 설정**(API나 ModelConfig의 `spec.baseURL`로 정한 것, 화면은 `openai` 설정에 `base_url`을 주지 않음): 키 변수를 적지 않았으면 자기 키 대신 `OPENAI_API_KEY`를 받지 않는다고 말하며 보내기 전에 거절하고, 적은 변수가 비어 있으면 그 변수 이름을 말하며 거절합니다. Admin → AI Models나 ModelConfig의 `spec.apiKeyEnv`에 그 엔드포인트의 키를 담은 변수(그 엔드포인트가 받아야 할 때만 `OPENAI_API_KEY` 그대로)를 적으세요. `base_url`이 없거나 `https://api.openai.com` 또는 그 아래 호스트인 `openai` 설정은 전처럼 `OPENAI_API_KEY`를 받습니다([설치와 첫 설정 — AI 활성화](getting-started.md#4-ai-활성화), #1197, #1201).

## 2. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  -n kubeast --reset-then-reuse-values
```

- 마이그레이션 00035는 auth-service가 시작할 때 적용하고, `migrations.mode: job`이면 마이그레이션 Job이 적용합니다. `clusters`에 열 하나를 더합니다. auth-service, session-service, k8s-service, ai-service는 스키마 35를 기다립니다. 아래 리허설에서는 거의 빈 데이터베이스에서 3~93 ms 걸렸습니다.
- `--wait` 없는 `helm upgrade`는 파드가 준비되기 전에 끝납니다. 끝난 뒤 파드를 봅니다([6](#6-업그레이드한-뒤)). 마이그레이션이 실패하면 다른 서비스의 새 파드가 그것을 기다리는 네 서비스의 옛 파드 곁에 남고, 실패는 그 파드들과 auth-service 로그에만 보입니다. `migrations.mode: job`이면 Job이 실패하고 서비스는 하나도 바뀌지 않습니다.
- Kubeast의 Deployment는 모두 새 이미지를 받아 파드를 하나씩 바꿉니다. 게이트웨이 파드는 새 설정 때문에 한 번 바뀝니다. 멈추는 파드에 열려 있던 터미널과 따라가던 로그는 0.8.0처럼 끝납니다.
- 0.8.1의 변경은 번들 PostgreSQL과 Redis 파드를 건드리지 않습니다.
- `--reuse-values`는 0.8.0처럼 안내와 함께 멈춥니다.
- 0.8.0에서 올리는 이 업그레이드를 kind(Kubernetes 1.37.0, Helm 4.2.4)에서 여섯 번 리허설했습니다(차트 기본값, 다른 키가 있거나 없는 `secrets.existingSecret`, 외부 데이터베이스, 복제본 셋, AI 끔). `helm upgrade`는 30~34초 걸렸고, 0.8.0 파드는 첫 파드를 지운 뒤 13~15초 안에 모두 없어졌습니다. 그동안 1초마다 물은 여섯 경로(게이트웨이, 로그인 키, 콘솔 페이지, 클러스터 목록 하나, 채팅 세션, 로그인한 계정)는 200 말고 다른 답을 받지 않았고 멈춘 것도 없었으며, 가장 느린 답은 0.55초였습니다. 번들 PostgreSQL 파드는 그대로였고, 계정의 비밀번호, API 키, 역할은 그 뒤에도 전처럼 됐습니다. Kubernetes 1.29.14에서는 `podShutdown.preStopSeconds: 0`인 0.8.0 설치가 올라가고 모든 Deployment가 준비됐습니다.

## 3. 바꿔야 하는 값

없습니다.

다음 값은 새로 생겼고 기본으로 꺼져 있으므로, 0.8.0의 값을 그대로 쓴 업그레이드는 전과 같게 렌더하고 이 설정을 꺼진 채로 더합니다. `ai.quietChanges`, `ai.edgeGap`, `ai.findNamespaces`, `ai.askOnceMore`, `ai.causeDiscovery`, `features.alertInvestigation.networkPolicy`입니다(#1198, #1201). ConfigMap에 여섯 값의 줄이 하나씩 더해져 체크섬이 바뀌므로, 그것을 읽는 Kubeast 파드는 새 이미지 때처럼 한 번 바뀝니다.

다음 값도 새로 생겼고, 정하기 전에는 아무것도 렌더하지 않습니다. `auth.oidc.entraGroups.enabled`(`graphUrl`, `securityGroupsOnly`와 함께), `features.prometheus.tenant`, `features.logSearch.labels.podInMetadata`, `features.logSearch.service`, `features.logSearch.proxy.concurrency`, `features.logSearch.proxy.queueSeconds`, `features.logSearch.urlConcurrency`입니다(#1197, #1199).

`multicluster.clusterHeaderWaitSec`도 새로 생겼고, k8s-service가 클러스터의 응답 헤더를 기다리던 20초가 기본값입니다. 전에는 코드에 박힌 숫자였습니다. k8s-service는 이것을 `MC_CLUSTER_HEADER_WAIT_SEC`로 받습니다(#1184).

`modules.console.enabled`(true)와 `modules.dashboards.enabled`, `modules.deploy.enabled`, `modules.ci.enabled`(false)도 새로 생겼습니다. 뒤의 셋은 계약에 게이트웨이 location이 아직 없으므로 하나씩 켜도 기본값과 같은 것을 렌더합니다(#1199).

`ai.causeNaming`과 `ai.faultOnset`은 0.8.0처럼 기본으로 꺼져 있고, 켜면 하는 일이 늘었습니다. 무엇인지는 [기능](features.md)에 있습니다(#1198, #1199).

스위치는 이 업그레이드가 자리 잡은 뒤 `helm upgrade`를 한 번 더 해서 켭니다. 모두 alpha라 키나 동작이 바뀌거나 없어질 수 있습니다. 값마다 무엇을 돌려 보았는지는 [설정](configuration.md#새-값의-단계)의 "새 값의 단계"에 있습니다. `ai.edgeGap`은 `features.callGraph.enabled` 없이는 아무것도 바꾸지 않고, `ai.quietChanges`의 채팅 줄과 `near_time` 인자는 `ai.timelineChanges`와 함께일 때만 옵니다.

## 4. 저절로 바뀌는 것

**로그인과 비밀번호**

- `POST /api/v1/auth/login`과 `POST /api/v1/auth/refresh`는 `{"user": …}`로 답합니다. 세션 토큰은 전처럼 HttpOnly 쿠키로만 다닙니다. API 키 교환(`POST /api/v1/auth/token`)은 여전히 본문으로 토큰을 답합니다(#1195).
- 새 비밀번호가 흔한 비밀번호 2만 개 목록에 있거나(대소문자 무관), 이 제품의 낱말(`kubeast`와 서비스 이름)을 구분 기호나 흔한 대체 글자와 함께라도 담고 있으면 가입, 관리자의 창과 파일, 자기 비밀번호 바꾸기에서 거절합니다. 길이는 바이트가 아닌 글자로 셉니다. 로그인에서는 규칙을 읽지 않으므로 전에 정한 비밀번호로는 다음에 바꿀 때까지 그대로 로그인합니다([보안·감사 — 비밀번호](security-audit.md#비밀번호-passwords), #1189).
- 거절된 비밀번호는 가입과 자기 비밀번호 바꾸기에서도 `error`가 `password_rule`인 실패 행을 남기고, 관리자의 계정 만들기 행은 더는 규칙 문장을 담지 않습니다. 자기 비밀번호 바꾸기는 새 비밀번호의 규칙보다 지금 비밀번호를 먼저 확인합니다.
- 규칙이 거절하는 `admin.password`는 관리자 계정이 아직 그 값으로 열리는 동안 시작할 때 경고 한 줄을 남기고, 값도 규칙도 말하지 않습니다.

**키**

- auth-service는 서명 키를 설정 확인 바로 뒤, 데이터베이스보다 먼저 읽으므로 로그에서 "JWT keys loaded"가 데이터베이스 줄보다 앞에 옵니다(#1194).
- `hmacSecret`이 32바이트보다 짧은 `json` 감사 웹훅은 시작할 때 싱크마다 경고 한 줄을 남기고, 전처럼 그 값으로 서명합니다.

**게이트웨이와 요청 본문**

- `/api/` 아래 모든 응답이 `Cache-Control: no-store`를 달고, `Referrer-Policy`는 `same-origin`, CSP의 `base-uri`는 `'none'`입니다. `Cache-Control`과 `X-Content-Type-Options`는 한 번만 나갑니다. 이벤트 스트림은 `Cache-Control: no-store`를 보내고 문자셋을 밝히며, 토큰 검사의 거절은 같은 본문을 `application/json`으로 보냅니다. 앞에 둔 Ingress나 프록시는 이 헤더를 그대로 넘겨야 합니다([보안·감사 — 게이트웨이 응답 헤더](security-audit.md#게이트웨이-응답-헤더), #1188).
- 게이트웨이의 location은 그 서비스가 받는 만큼 요청 본문을 받습니다. k8s-service는 4 MiB, ai-service, auth-service, session-service는 1 MiB입니다. 더 큰 본문은 상한을 말하는 JSON 413이고, 전에는 모든 location이 1 MiB를 넘는 본문을 nginx의 HTML 페이지로 거절했습니다. auth-service, k8s-service, session-service는 상한을 넘겨 읽은 본문에 413을 답하고(전에는 핸들러가 400이나 500을 답함), ai-service는 길이를 밝히지 않은 본문도 그 상한으로 셉니다(#1199).
- 어떤 게이트웨이 location도 받지 않는 `/api/` 아래 경로는 게이트웨이의 헤더와 `Cache-Control: no-store`를 단 JSON 404(`{"detail": "Not found: no API has this path"}`)입니다. 전에는 콘솔 페이지로 가서 200을 받았습니다. 더 긴 접두, 정규식, 모듈의 `^~` location은 그대로 자기 경로를 받고, 끝 슬래시 없는 `/api`와 `/api/` 밖 경로는 모두 그대로 콘솔로 갑니다(#1203).
- k8s-service, auth-service, session-service는 손님이 Go와 다르게 이스케이프한 경로의 경로 매개변수를 한 번 풉니다. k8s-service는 client-go가 거절할 네임스페이스나 객체 이름에 클러스터를 읽기 전에 400을 답합니다(#1199).
- 접근 요청의 사유와 결정 메모, 서명 메모는 글자로 셉니다(#1199).

**차트 설정 없이 돌리는 서비스**

- auth-service, session-service, ai-service는 `DEBUG`를 정하지 않으면 k8s-service처럼 끈 채로 돕니다. 차트와 `install-docker.sh`는 이미 `DEBUG=false`를 두므로 그 설치는 전과 같습니다. ai-service는 게이트웨이가 넘기지 않던 자기 주소의 `/docs`, `/redoc`, `/openapi.json`을 더는 내주지 않습니다(#1191).

**로그 검색**

- 로그 검색에 쓰는 사람의 `get pods/log` 답은 다른 권한 확인처럼 k8s-service 파드마다 1분까지 기억하므로, 바인딩을 지우면 그 사람의 검색은 1분 안에 멈춥니다. 답을 읽는 동안 시간이 다 된 읽기는 502가 아닌 504입니다(#1199).
- AI의 로그 도구는 바쁜 로그 저장소를 `{"status": "busy"}`로 답하고, `ai.tool.call` 행에서는 실패한 호출입니다. 저장소가 바쁠 수 있는 것은 `features.logSearch.service`, 클러스터의 저장소 Service, `features.logSearch.urlConcurrency` 중 하나를 정했을 때뿐입니다.

**AI 모델 설정**

- `openai`가 아닌 공급자의 설정과 `base_url`이 OpenAI API가 아닌 `openai` 설정은 자기 키 대신 `OPENAI_API_KEY`를 받지 않습니다([1.5](#15-스크립트와-모델-설정), #1197, #1201). 창의 Custom / Other는 키 변수를 채우지 않고, 키가 필요한 공급자에 변수를 적을 때까지 **Test**와 **Create**는 기다립니다.
- Gemini 연결 시험은 키를 `x-goog-api-key` 헤더로 보냅니다(#1191).
- 공급자 자신의 API가 아닌 OpenAI 호환 엔드포인트에서는 DeepSeek의 thinking 모드, Mistral의 422와 조각난 답, 글로 쓴 도구 호출, 거절된 `tool_choice`를 [설치와 첫 설정](getting-started.md#4-ai-활성화)이 말하는 대로 다룹니다. 공급자 자신의 API로 가는 요청은 바이트가 그대로입니다(#1198).
- `drop_params`를 끈 LiteLLM 프록시 뒤에서 뒤의 모델이 받지 않는 값("does not support temperature=0.7", `temperature=1`만 받는 Claude 모델에 LiteLLM이 그렇게 답함)은 빼고 다시 보냅니다. 0.8.0에서 LiteLLM이 목록으로 말한 매개변수를 뺀 것과 같습니다. 0.8.0에서는 그런 모델의 채팅과 알림 조사가 모두 그 400으로 실패했습니다. 0.8.0 때문에 프록시에 둔 `drop_params: true`는 그대로 두어도 됩니다([설치와 첫 설정](getting-started.md#4-ai-활성화), #1201).

**AI 채팅**

- 카드로 승인한 쓰기는, 중간에 실패했거나 종료가 끊은 것도, 대화가 그 전 읽기에서 남겨 둔 답을 데이터베이스와 그것을 실행한 ai-service 파드에서 버립니다. 다른 파드는 실행이 대화에 남기는 메시지 뒤에 시작한 답부터 클러스터를 다시 읽습니다. 거절한 쓰기는 아무것도 버리지 않습니다. 같은 읽기에 5분 동안 쓰기 전의 답을 주지 않습니다. [0.7.9에서 0.8.0으로 업그레이드](upgrade-0.8.0.md#4-저절로-바뀌는-것)가 0.8.0의 한계로 적은 것입니다([여러 대로 띄우기](high-availability.md#2대-이상이면-달라지는-것), #1199).
- 승인 카드(승인이 끝난 뒤 돌아온 실행의 글도)와 비밀번호 거절은 서버의 문장을 읽는 사람의 언어로 보여 줍니다. 응답은 그대로 둔 영어 문장 옆에 `result_key`, `code`와 `values`를 답니다(#1199).
- 네임스페이스 순위(`anomaly_rank`, `GET /api/v1/namespaces/{namespace}/anomalies`)는 검사가 견준 값이 셋 이상일 때만 `no_baseline`을 답합니다. 값이 하나나 둘일 때 그 키를 읽던 스크립트는 더는 키를 찾지 못합니다. 다른 답은 바이트까지 그대로입니다(#1199).
- 알림 화면에서 수신함 읽기가 거절되면 떠 있는 채팅에 서버가 준 까닭과 함께 그것을 알립니다. 전에는 그 화면에 대해 아무것도 보내지 않았습니다(#1201).

**보존 기간**

- `retention.chatDays`를 정했으면 그보다 지난 채팅은 session-service가 파드 하나씩 돌아가며 지우고, `chat_days`, `chat_cutoff`, `sessions`, `tool_approvals`, `failed_windows`, 있으면 `open_approvals`를 담은 자기 `admin.retention.purge` 행을 남깁니다. 다른 기간에 대한 auth-service의 행은 `chatDays`가 0일 때도 더는 이 칸을 담지 않습니다. 그 칸을 읽는 보고서나 알림 규칙은 session-service의 행을 읽습니다(#1199).
- 데이터베이스가 문장 시간 상한에서 끊은 정리 묶음은 행을 절반으로 줄여 다시 하고, 파드가 멈추며 끊은 실행도 자기 행을 남깁니다(#1196).

**감사 저장소, 데이터베이스, 클러스터**

- 마지막 감사 저장소 확인이 실패한 동안 감사 대상 동작은 바로 거절되고 확인은 뒤에서 다시 돕니다. 전에는 동작마다 2초 ping을 기다린 뒤 503을 받았습니다. 데이터베이스가 글 때문에 거절한 행이나 호출자의 기한이 지난 뒤 시작한 행은 아무도 거절하게 하지 않습니다. 데이터베이스가 돌아온 뒤에도 30초 안에 마지막 확인이 실패한 파드는 그 뒤 시작한 확인이 통과할 때까지 자기에게 온 요청을 거절합니다. 길어야 답을 두는 2초와 그 확인만큼이고, 레플리카가 둘 이상이면 다시 보낸 요청은 지나갑니다([감사 로그 계획](audit-log-plan.md), #1187, #1195).
- 토큰 버전은 2초까지만 읽습니다. 그 안에 auth-service가 읽지 못하면 auth-service 자신의 경로는 503을 답하고, 다른 서비스는 5분이 지나지 않은 마지막 답으로 요청을 판단합니다([보안·감사 — 열린 연결](security-audit.md#열린-연결), #1185).
- auth-service, session-service, k8s-service 풀의 데이터베이스 연결 시도는 주소마다 5초입니다. 전에는 pgxpool이 2분을 줬습니다. `DATABASE_URL`의 0보다 큰 `connect_timeout`, 또는 URL에 그것이 없을 때 `PGCONNECT_TIMEOUT`이 다른 상한을 정합니다(#1186).
- 열린 차단기의 시험 요청이 클러스터에 보낸 호출이 시작됐으면 그 기간을 지키므로, 끊긴 클러스터로 가는 요청은 시험 사이에 바로 503을 받습니다(#1184).
- Prometheus 질의 캐시는 k8s-service 파드마다 답 8,192개와 16 MiB까지만 둡니다(#1193).
- 시간이 다 된 저장소나 클러스터 호출은 화면과 API가 말할 때 "server unreachable" 대신 "server did not answer in time"으로 읽힙니다. "server unreachable"은 연결 거절이나 풀리지 않는 이름에 그대로 남습니다. URL로 읽는 Prometheus가 15초 안에 답하지 않으면(예: 사라진 저장소를 기다리는 Thanos Query) 502 대신 504이고, 로그, 트레이스, 흐름, 알림 저장소가 시간 초과에 답하는 것과 같습니다. API 서버를 거쳐 읽는 Prometheus와 OpenCost는 전의 상태 코드를 그대로 답합니다(#1203).
- Helm 릴리스 페이지, Helm Releases 목록, Cluster Hygiene의 제거된 API 검사는 릴리스마다 가장 새 리비전을 그 Secret 하나에서 읽습니다. 릴리스 Secret(`owner=helm`)을 메타데이터만 `list`한 뒤 그 Secret 하나를 이름으로 `get`합니다. 전에는 Helm이 모든 리비전을 데이터째 목록으로 받아 하나하나 풀었습니다. History 탭은 Secret을 열 개씩 받고 보여 주는 칸만 풉니다. 답은 Helm의 답과 같고, 이 읽기에 드는 k8s-service의 메모리는 릴리스가 남긴 리비전 수에 따라 늘지 않습니다. 클러스터에서 Secret에 `list`는 되고 `get`은 안 되는 역할의 사람은 전처럼 Helm을 거쳐 같은 답을 읽습니다. Kubeast의 Write와 Admin 그룹(`edit`, `cluster-admin`)은 둘 다 있고, Read 그룹은 전처럼 둘 다 없습니다(#1203).
- `GET /api/v1/cluster/issues`는 0.8.0이 읽지 않던 `namespace`를 읽습니다. 주면 그 네임스페이스의 파드, 워크로드, PVC, Warning 이벤트와, 주지 않을 때처럼 노드를 읽고, 네임스페이스로 한정된 부여는 그 목록 밖 네임스페이스에 403을 받습니다. 주지 않으면 전처럼 읽습니다([운영 — 대시보드 빠른 작업](operations.md#대시보드-빠른-작업-이슈--최적화--스토리지), #1201).

**화면**

- Helm diff는 diff2html이 쓰는 것으로만 줄인 요소로 그리고, 다른 호스트로 가는 링크는 글 뒤에 그 호스트를 보여 줍니다(#1190). 라이트 색 모드의 상태 점, 경고 막대, 탭과 필터의 테두리, 서명 메모는 대비를 맞춘 색을 쓰고, 채운 상태 버튼은 마우스를 올리면 음영이 집니다(#1199). 주소와 브라우저가 기억하는 설정은 0.8.0과 같습니다.
- 사이드바, 라우트, 서랍 탭은 콘솔 모듈의 계약에서 옵니다. 주소, 메뉴, 그 차례, 누가 열 수 있는지는 0.8.0과 같습니다. 권한 목록과 감사 액션은 코어와 콘솔이 선언한 것으로 만들고, AI에 내미는 도구는 켜진 모듈의 도구(콘솔은 전부)입니다. 키, 액션, 도구는 같습니다(#1199).
- 목록이나 패널을 여는 단추는 열렸는지를 말하고, 화면 낭독기는 YAML Apply의 결과와 노드 지도의 끝을 듣고, 공용 확인 창과 서랍 및 Cluster View의 Delete 창은 Cancel에서 열리고, 서랍 YAML 편집기에서 누른 Tab은 서랍 안에 머물고, 링크는 콘솔의 초점 테두리를 쓰고, 고르기 다섯은 긴 글에 맞춰 넓어지고, Cluster View 검색칸은 안내 글을 다 보여 줍니다(#1201).

**차트**

- 차트 기본값으로는 0.8.1이 차트 객체, ClusterRole, Role을 더하지 않습니다. 렌더하는 것 가운데 게이트웨이 설정(위의 헤더, 본문 상한, JSON 404)이 바뀌고, ConfigMap에 [3](#3-바꿔야-하는-값)의 여섯 줄이 더해지고, k8s-service에 `MC_CLUSTER_HEADER_WAIT_SEC`가 더해집니다. ConfigMap이 바뀌어 Deployment 여섯의 `checksum/config` 주석이, 게이트웨이 설정이 바뀌어 게이트웨이의 `checksum/nginx-config`가 움직이므로 그 파드들이 바뀝니다.
- `migrations.mode: job`이고 `networkPolicy.enabled`(기본값)이면 훅 NetworkPolicy `<release>-migrate-hook`도 `<release>-allow-dns`처럼 DNS(`networkPolicy.dnsNamespace`로 가는 UDP, TCP 53)를 엽니다. 그래서 새로 설치할 때 마이그레이션 Job이 릴리스 자원이 생기기 전에 바깥 데이터베이스의 호스트 이름을 찾을 수 있습니다. 전에는 NetworkPolicy를 막는 네트워크 플러그인에서 `failed to ping database … context deadline exceeded`로 pre-install에서 멈췄습니다. job 모드의 업그레이드는 `allow-dns`가 이미 있었습니다. 훅 정책은 훅마다 새로 만들고 훅 뒤에 지웁니다. 기본 `migrations.mode: startup`에는 훅이 없어 이것이 렌더되지 않습니다(#1203).
- Deployment는 `templates/deployments.yaml` 대신 서비스마다 `templates/deployment-<name>.yaml`에서 렌더합니다. `helm template --show-only`와 `# Source:` 줄을 읽는 post-renderer는 새 이름을 씁니다. ConfigMap이 거절하는 값은 이제 다른 파일 이름으로 렌더를 멈춥니다.
- 패키지한 차트는 단위 시험을 뺍니다(#1192). 이름이 바뀌거나 없어진 값은 없습니다.

## 5. 이번 업그레이드에서 한 번 일어나는 일

- Kubeast 파드는 새 이미지 때문에, 게이트웨이 파드는 새 설정 때문에 하나씩 바뀝니다.
- 업그레이드 동안 열어 둔 0.8.0 콘솔 페이지는 다시 불러오기 전까지 0.8.0 화면을 그립니다. 0.8.1 프런트엔드가 더 내주지 않는 화면 코드를 열면 페이지를 저절로 다시 불러옵니다.
- 마이그레이션 00035가 `clusters.log_search_service`를 더합니다(#1199).
- `retention.chatDays`를 정했으면 session-service의 첫 정리가 시작할 때 돕니다.
- 번들 PostgreSQL은 파드를 그대로 둡니다.

## 6. 업그레이드한 뒤

```bash
helm list -n kubeast                 # CHART kubeast-0.8.1
kubectl -n kubeast get pods          # 모든 파드가 Running이고 준비됨
helm get notes kubeast -n kubeast    # 설치 안내
```

준비되지 않는 파드가 있으면 `kubectl -n kubeast logs deploy/<서비스>`가 까닭을 말합니다. 너무 작은 키나 공유 비밀값은 첫 줄들에 있고([1.4](#14-직접-넣은-키와-공유-비밀값)), 마이그레이션 실패는 `kubectl -n kubeast logs deploy/auth-service`가 말합니다.

## 7. 0.8.0으로 되돌리기

```bash
helm history kubeast -n kubeast                        # 0.8.0의 리비전
helm rollback kubeast <revision> -n kubeast
```

- **데이터베이스**: `helm rollback`은 Down 마이그레이션을 돌리지 않으므로 `clusters.log_search_service`가 남습니다. 0.8.0 서비스는 스키마 34 이상을 기다리고 스키마 35는 그것을 채우며, 그 열은 읽지 않으므로 로그 저장소를 Service로 정한 클러스터는 0.8.0에서 로그 검색이 없습니다. 0.8.1 전에 받은 백업은 [데이터베이스: TLS, 백업과 복원](database-backup-restore.md#복원-restoring)대로 되살립니다. 마이그레이션 00035는 그 열이 없을 때만 더합니다. 리허설에서 0.8.0에서 받은 백업을 `pg_restore --clean --if-exists --no-owner`로 새 0.8.0 설치에 복원하니 계정, 감사 행, 클러스터가 같았고, 관리자와 다른 계정이 전의 비밀번호로 로그인했으며, 그 뒤 0.8.1로 올릴 때 마이그레이션 00035가 한 번 적용됐습니다. 리허설에서 `helm rollback`은 13~33초 걸렸고, 0.8.0은 스키마 35 데이터베이스에서 마이그레이션 오류 없이 시작했으며, 주요 화면의 자기 end-to-end 시험이 거기서 통과했고, 다시 0.8.1로 올릴 때는 마이그레이션할 것이 없었습니다.
- **로그인**: 0.8.0의 로그인과 토큰 갱신 응답은 다시 본문에 토큰을 담습니다. 0.8.0은 새 규칙이 거절하는 비밀번호를 받고, 길이도 다시 바이트로 셉니다.
- **키와 공유 비밀값**: 0.8.0은 크기와 상관없이 서명 키, 공유 비밀값, OIDC 공급자 키를 받습니다.
- **게이트웨이**: 0.8.0의 헤더와 모든 location의 1 MiB 상한이 돌아오고, 어떤 서비스에도 없는 `/api/` 아래 경로는 다시 콘솔 페이지로 가서 200을 받습니다.
- **Helm 읽기와 시간 초과**: 0.8.0은 상세와 History, Helm Releases 목록, Cluster Hygiene에서 다시 릴리스의 모든 리비전을 풀므로, 리비전을 많이 남긴 릴리스는 읽을 때마다 다시 k8s-service의 메모리를 올립니다. 제때 답하지 않은 URL의 Prometheus는 다시 502 "server unreachable"입니다.
- **보존 기간**: `retention.chatDays`를 정했으면 0.8.0의 auth-service가 다시 채팅을 지우고 자기 행 하나에 담습니다. session-service가 쓴 행은 쓴 대로 남습니다.
- **AI 모델 설정**: 0.8.0은 키 변수를 적지 않았거나 적은 변수가 비어 있는 `openai`, `claude-code` 밖 공급자의 설정과 다른 `base_url`의 `openai` 설정에 다시 `OPENAI_API_KEY`를 줍니다. `drop_params`를 끈 LiteLLM 프록시 뒤에서는 값을 받지 않는 모델의 채팅과 조사가 다시 그 400으로 실패합니다.
- **AI 채팅**: 0.8.0은 카드로 승인한 쓰기 뒤에도 같은 읽기에 5분 동안 쓰기 전의 답을 다시 줍니다.
- **화면**: 0.8.0 프런트엔드가 0.8.0 화면을 그리고, 브라우저가 기억하는 설정은 0.8.0이 쓴 대로 읽습니다. 0.8.1은 같은 키에 같은 값을 씁니다.
- **AI 스위치와 새 값**: 0.8.0은 하나도 읽지 않습니다.
- **API 응답과 감사 행**: `GET /api/v1/cluster/issues`는 다시 `namespace`를 읽지 않습니다. 0.8.1이 쓴 감사 행은 쓴 대로 남습니다.

## 8. Docker Compose

체크아웃에서 올립니다. 스크립트는 `.env`의 비밀번호와 키를 그대로 두지만 직접 더한 줄은 없어지므로, 스크립트 뒤에 다시 더하거나 `--skip-env`로 돌립니다. 쓰는 게이트웨이 포트를 줍니다.

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.1.dump
git fetch --tags && git checkout v0.8.1
./install-docker.sh --port <your port>
```

`KUBEAST_TAG`를 정했다면 `v0.8.1`로 바꾸거나 지웁니다.

- **키와 공유 비밀값**: [1.4](#14-직접-넣은-키와-공유-비밀값)는 Compose에도 해당합니다. `auth_keys` 볼륨에 직접 둔 키 파일과 `.env`의 `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN`입니다. `install-docker.sh`는 새 `INTERNAL_API_TOKEN`을 64자로 쓰고, `.env`에 이미 있는 값은 그대로 둡니다.
- **새 스위치**: Compose는 하나도 정하지 않으므로 모두 꺼져 있습니다. 켜려면 `.env`에서 그 변수를 `true`로 둡니다. `AI_QUIET_CHANGES`, `AI_EDGE_GAP`, `AI_FIND_NAMESPACES`, `AI_ASK_ONCE_MORE`, `AI_CAUSE_DISCOVERY`, `ALERT_INVESTIGATION_NETWORK_POLICY`입니다.
- **차트와 같은 것**: 마이그레이션, 로그인 응답, 비밀번호 규칙, 게이트웨이의 헤더, 상한, JSON 404, 모델 설정의 키, session-service의 채팅 보존 기간 정리, Helm 읽기, 시간이 다 된 호출의 답.
- **되돌리기**: `git checkout v0.8.0 && ./install-docker.sh --port <your port>`.
