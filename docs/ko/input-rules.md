[English](../input-rules.md) | **한국어**

# 입력 규칙

Kubeast가 허용하는 입력과 검사 코드의 위치를 아래 표에서 확인하세요.
차트가 설치하는 auth-service, k8s-service, session-service, ai-service, tool-server와 게이트웨이, 그리고 대시보드 모듈을 켠 경우 dashboards-service에 적용되는 규칙입니다.

- 서비스가 입력을 직접 검사하므로 브라우저 화면을 거치지 않고 요청을 보내도 같은 규칙을 적용합니다.
- 서비스는 입력이 규칙에 맞지 않으면 변경을 실행하지 않고 400을 반환합니다. 다른 상태 코드를 사용하는 경우는 표에 따로 표시했습니다. FastAPI가 본문이나 쿼리 값의 형식을 거절하면 422입니다.
- 각 규칙은 코드에서 확인했고, 파일과 줄 번호는 마지막으로 대조한 소스를 가리킵니다. 규칙을 바꾸는 PR에서는 이 문서도 함께 고칩니다.
- 이 문서의 숫자와 코드의 숫자가 다르면 `TestInputRulesPageMatchesToolArgumentChecks`(tool-server)와 `TestInputRulesPageNumbers`(auth-service)가 실패합니다.
- Kubeast 서비스는 `multipart/form-data` 본문을 처리하지 않습니다. AI 채팅 질문에 붙인 파일(`ai.attachments`, 기본 꺼짐)은 두 채팅 경로에서 JSON 본문에 base64로 인코딩해 전송합니다. 요청 크기 한도는 다음 절을 참고하세요.
- "인쇄 가능한 글자"에는 U+0020 아래 글자와 U+007F가 없습니다. 바이트 길이는 UTF-8 바이트로 재고, 글자 길이는 유니코드 코드 포인트로 셉니다. 한글 한 음절은 한 글자입니다.

## 1. 모든 요청

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 본문, auth-service | `MAX_REQUEST_BODY_BYTES`로 정한 1 MiB까지 받습니다. 읽은 본문이 한도를 넘으면 상한을 담은 413을 반환한 뒤 연결을 닫습니다 | `services/pkg/limits/body.go:27-42`, `services/auth-service-go/cmd/server/main.go:389`, `services/auth-service-go/internal/config/config.go:459` |
| 본문, k8s-service | 4 MiB까지(`MAX_REQUEST_BODY_BYTES`), 같은 방식 | `services/k8s-service-go/cmd/server/main.go:573`, `services/k8s-service-go/internal/config/config.go:381` |
| 본문, session-service | 1 MiB까지, 같은 방식 | `services/session-service-go/cmd/server/main.go:141`, `services/pkg/limits/body.go:19` |
| 본문, ai-service | 1 MiB(`MAX_REQUEST_BODY_BYTES`)를 넘으면 413을 반환합니다. `ai.attachments.enabled`를 켜면 두 채팅 경로(`/api/v1/ai/sessions/{id}/chat`, `/api/v1/ai/sessions/{id}/floating-chat`)는 대신 `ai.attachments.maxRequestMB`(기본 25 MiB)까지 받습니다. `Content-Length`가 한도를 넘으면 즉시 거절하고, 길이가 없으면 본문을 읽다가 한도를 넘는 시점에 거절합니다 | `services/ai-service/main.py:167-174`, `services/ai-service/app/request_body_limit.py:17-63`, `services/ai-service/app/config.py:58`, `services/ai-service/app/services/ai/attachments.py:25` |
| 게이트웨이를 지나는 본문 | k8s-service 위치는 4 MiB, ai-service · auth-service · session-service 위치는 1 MiB까지(`client_max_body_size`). 대시보드 모듈을 켜면 `/api/v1/dashboards`도 1 MiB까지입니다. `ai.attachments.enabled`를 켜면 두 채팅 경로는 `ai.attachments.maxRequestMB`(기본 25 MiB)까지 받습니다. 넘는 본문은 JSON 413 | `helm/kubeast/files/nginx.conf:104-105`, `:148-157`, `:158-159`, `helm/kubeast/templates/_helpers.tpl:1002-1031`, `helm/kubeast/files/modules/dashboards.yaml:13` |
| auth-service, k8s-service, session-service, tool-server 쓰기 경로(`POST`, `PUT`, `PATCH`, `DELETE`)의 JSON 본문 | JSON 값 하나이고, 그 안의 객체에는 경로가 읽는 필드만 있어야 합니다. 내용이 자유로운 필드(네임스페이스의 `labels`, 메시지의 `tool_calls`, 도구 호출의 `arguments`)는 어떤 키든 받습니다. 경로가 읽지 않는 필드는 경로가 읽지 못한 본문에 쓰던 글 뒤에 그 필드를 적은 400입니다(`unknown field "<name>"`). 첫 값 뒤에 값이 더 있어도 400입니다. 본문을 읽지 않는 경로는 필드가 든 JSON 객체를 거절하고, 빈 본문이나 `{}`는 받습니다 | `services/pkg/jsonbody/jsonbody.go:45-74`, `:104-165`, `services/k8s-service-go/internal/routes/write_bodies.go`, `services/auth-service-go/cmd/server/routes.go:19-50` |
| 쿠키로 로그인한 상태를 바꾸는 요청(GET, HEAD, OPTIONS 밖의 메서드) | `X-Requested-With: XMLHttpRequest`를 실어야 합니다. Bearer 토큰 요청에는 필요 없습니다 | `services/pkg/auth/jwt.go:466-487`, `:538` |
| WebSocket(파드 exec, 노드 셸, watch)의 `Origin` | 요청 호스트와 일치하거나 `ALLOWED_ORIGINS`에 정확히 일치하는 출처가 있어야 합니다. `*`는 무시합니다. `Origin`이 없으면 출처 검사를 통과하지만 토큰은 필요합니다 | `services/k8s-service-go/internal/ws/origin.go:40-60` |
| 게이트웨이의 로그인 · 가입 · OIDC 로그인 · API 키 교환 빈도 | 클라이언트 주소마다 초당 10건, 한꺼번에 20건까지. 넘으면 429 | `helm/kubeast/files/nginx.conf:95`, `:557-559` |

## 2. 계정과 로그인 (auth-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 새 계정의 주소(가입, 관리자의 만들기 · 한꺼번에 넣기, OIDC 첫 로그인) | `@`가 있어야 합니다(가입, 만들기, 한꺼번에 넣기). 주소는 클러스터가 보는 사용자 이름이므로 콜론, 공백, 제어 문자는 어디에도 없어야 합니다. 이미 있는 계정은 주소를 그대로 씁니다 | `services/auth-service-go/internal/handler/account_name.go:22-33`, `auth_user.go:38-47`, `auth_admin_users.go:188-197`, `:316-323`, `oidc.go:586-588` |
| 비밀번호를 정하는 모든 곳(가입, 관리자의 만들기 · 한꺼번에 넣기, 바꾸기) | 길이는 `auth.passwordMinLength`(기본 12, 최솟값 8) 이상, 128글자(`PasswordMaxLength`) 이하여야 합니다. 글자 종류를 조합할 의무는 없습니다. 거절 조건은 표 아래 목록을 참고하세요. | `services/auth-service-go/internal/security/password.go:46`, `:52-56`, `:62-63`, `:76`, `:140-178`, `services/auth-service-go/internal/config/config.go:484`, `helm/kubeast/values.yaml:74` |
| 비밀번호 로그인 | 주소가 있어야 합니다. 비밀번호는 저장된 해시와 견줍니다. 없는 주소도 틀린 비밀번호와 같은 해시 계산을 합니다 | `services/auth-service-go/internal/handler/auth_user.go:118-204` |
| OIDC 콜백 | `state`가 서명된 로그인 쿠키(만료 전)의 값과 같고, ID 토큰의 nonce가 맞아야 합니다. 공급자가 `email_verified: false`라고 하면 거절합니다 | `services/auth-service-go/internal/handler/oidc.go:431`, `:461`, `:475` |
| 사람 이름 | 255 글자까지(`userNameMax`). 바꿀 때 전에 저장된 이름은 다시 검사하지 않습니다 | `services/auth-service-go/internal/handler/names.go:12-32`, `auth_user.go:53`, `auth_admin_users.go:192`, `:312`, `:471` |

비밀번호 거절 조건

- 흔한 비밀번호이거나 `qwerty`처럼 흔한 문자열이 들어 있으면 거절합니다.
- 제품 관련 단어가 들어 있어도 거절합니다.
- 계정 주소 전체나 `@` 앞부분은 비밀번호로 쓸 수 없습니다.
- [보안·감사, 비밀번호](security-audit.md#비밀번호-passwords)에 설명한 흔한 비밀번호 20,000개도 사용할 수 없습니다.

## 3. 역할, 팀, API 키, 접근 (auth-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 역할, 팀 · 조직, 클러스터의 이름 | 100 글자까지(`nameMax`) | `services/auth-service-go/internal/handler/names.go:13`, `services/auth-service-go/internal/handler/role.go:315`, `auth_admin_orgs.go:54`, `clusters.go:171`, `:358` |
| 역할의 권한 | 역할을 만들 때는 Kubeast에 등록된 권한만 지정할 수 있습니다. 생성자가 지정한 권한을 모두 보유하지 않으면 403을 반환합니다 | `services/auth-service-go/internal/handler/role.go:319`, `:324` |
| API 키 이름 | 앞뒤 공백을 뺀 뒤 비어 있지 않고 64 글자까지(`apiKeyNameMax`) | `services/auth-service-go/internal/handler/api_keys.go:52`, `:119-123` |
| API 키 `expires_in_days` | 1부터 `auth.apiKeys.maxDays`(기본 90)까지 | `services/auth-service-go/internal/handler/api_keys.go:125-128`, `services/auth-service-go/internal/config/config.go:433`, `helm/kubeast/values.yaml:282` |
| API 키 `role_ceiling` | `Read`, `Write`, `Admin`(대소문자 무관). 없으면 `Read` | `services/auth-service-go/internal/handler/api_keys.go:62`, `:129-137` |
| API 키 `cluster_ids` | 키를 발급하는 사용자가 접근할 수 있는 클러스터만 지정할 수 있습니다. 빈 값과 중복은 제외합니다 | `services/auth-service-go/internal/handler/api_keys.go:147-169` |
| 접근 요청 | `cluster_id`와 `role`은 필수입니다. 요청할 역할은 `auth.accessRequests.roles`에서 허용해야 합니다. `duration_minutes`는 1부터 `auth.accessRequests.maxHours` × 60까지이며, 사유는 앞뒤 공백을 제외하고 최대 500 글자입니다(`accessRequestReasonMax`) | `services/auth-service-go/internal/handler/access_requests_policy.go:29`, `:36-61`, `names.go:25-32`, `helm/kubeast/values.yaml:264-267` |
| 접근 요청 승인 · 거절 메모 | 앞뒤 공백을 뺀 뒤 500 글자까지(`accessRequestReasonMax`) | `services/auth-service-go/internal/handler/access_requests.go:360-364` |
| 권한 부여 · 접근 요청의 네임스페이스 | 하나하나 앞뒤 공백을 빼고 DNS 레이블이어야 합니다(소문자, 숫자, `-` — 양 끝은 `-` 아님, 1~63 글자). 겹친 것은 빼고 50개까지(`maxGrantNamespaces`) | `services/auth-service-go/internal/handler/permission_ceiling.go:115-158` |
| 접근 권한 검토 확인 메모 | 앞뒤 공백을 뺀 뒤 2000 글자까지(`reviewNoteMax`) | `services/auth-service-go/internal/handler/access_review.go:33`, `:253-256` |

## 4. 클러스터 (auth-service, k8s-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| `display_name` | 있어야 하고 100 글자까지이며 글자나 숫자가 하나는 있어야 합니다. 클러스터 ID를 여기서 만듭니다(소문자로, 다른 글자가 이어진 곳은 `-` 하나로) | `services/auth-service-go/internal/handler/clusters.go:167-177`, `services/pkg/cluster/postgres.go:1149-1165` |
| `mode` | `external` 또는 `self` | `services/auth-service-go/internal/handler/clusters.go:214-258` |
| `kubeconfig` | client-go가 읽을 수 있는 YAML에 `clusters`와 `users`가 있어야 합니다. 등록 시점, 연결 시험, k8s-service에서 불러오는 시점에 표 아래 항목을 검사해 거절합니다. | `services/auth-service-go/internal/handler/clusters.go:220`, `:887-899`, `cluster_probe.go:24-27`, `services/pkg/cluster/exec.go:34-80`, `services/k8s-service-go/internal/k8s/client.go:380`, `:609`, `internal/k8s/probe.go:28`, `helm/kubeast/values.yaml:2783` |
| `api_server_url` | 비어 있거나, 호스트가 있는 `http` · `https` URL, 또는 `host:port`. 사용자 이름이나 비밀번호가 들어 있으면 안 됩니다 | `services/auth-service-go/internal/handler/clusters.go:129-145`, `:183`, `:363` |
| `prometheus_url`, `log_search_url` | 절대 `http` · `https` URL. 사용자 이름 · 비밀번호(`prometheus_auth`, `log_search_auth`에 넣음), 쿼리 문자열, 프래그먼트가 없어야 합니다. 클라우드 메타데이터 · 링크 로컬 주소는 절대 안 됩니다. `features.clusterStoreAllowedHosts`가 있으면 거기 적힌 호스트만, 비어 있으면 `localhost`와 서비스 자신의 머신은 안 됩니다. 이름이 가리키는 주소는 k8s-service가 연결할 때 다시 검사합니다. 인증 정보가 저장되어 있을 때 scheme, host, port가 다른 주소는 요청에 인증 정보나 `{"type":"none"}`이 없으면 거절합니다(`trace_store_url`도 같음) | `services/auth-service-go/internal/handler/clusters_prometheus.go:124-147`, `clusters.go:473`, `:494`, `services/pkg/storeurl/storeurl.go:209-241`, `:248` |
| `prometheus_service` | 비워 두거나 `namespace/service:port`를 지정합니다. 뒤에 API 경로를 붙일 수도 있습니다(`monitoring/vmselect-main:8481/select/0/prometheus`). 두 이름은 소문자 · 숫자 · `-`이고 양 끝은 글자나 숫자이며 63 글자까지, 포트는 1~65535, 경로는 `/` 사이에 글자 · 숫자 · `. _ ~ -`로 200 글자까지이고 `.`이나 `..` 마디는 안 됩니다. 이 Service는 클러스터의 API 서버를 거쳐 읽고, `prometheus_url`도 지정하면 URL이 우선합니다 | `services/auth-service-go/internal/handler/clusters.go:487-492`, `services/pkg/cluster/prometheus_service.go:10`, `:17-19`, `:49-64` |
| `log_search_service` | 비워 두거나 위와 같은 형식으로 지정합니다. 서비스 이름 앞에 `https:`를 붙이면 API 서버가 TLS로 Service에 닿습니다(`loki/https:loki-gateway:443`). `log_search_url`이나 `none`이 아닌 `log_search_auth`와 함께 보낸 요청은 거절합니다. API 서버가 `Authorization` 헤더를 넘기지 않기 때문입니다 | `services/auth-service-go/internal/handler/clusters_prometheus.go:149-178`, `clusters.go:468`, `services/pkg/cluster/prometheus_service.go:35-47` |
| `log_search_tenant` | 글자, 숫자, `! - _ . * ' ( )`로 1~150. `.`이나 `..`은 안 됩니다 | `services/auth-service-go/internal/handler/clusters_prometheus.go:24`, `:196-215`, `clusters.go:479` |
| `prometheus_tenant` | `log_search_tenant`와 같은 테넌트 하나, 또는 그런 테넌트 여럿을 `\|`로 이은 것(Grafana Mimir는 테넌트 페더레이션을 켜면 함께 읽습니다). 클러스터 자신의 `prometheus_url`이 있어야 합니다 | `services/auth-service-go/internal/handler/clusters_prometheus.go:24`, `:218-227`, `clusters.go:504` |
| `prometheus_cluster_label`, `log_search_cluster_label` | 글자, 숫자, `_ . : / -`로 1~128(값이 질의 안에 그대로 들어감) | `services/auth-service-go/internal/handler/clusters_prometheus.go:20`, `clusters.go:483`, `:499` |
| 저장소(`POST /api/v1/clusters/{id}/stores`)의 `signal`, `name`, `kind` | `signal`은 `logs`, `traces`, `metrics`, `profiles` 중 하나입니다. `name`은 소문자·숫자·`-` 1~32자로 글자나 숫자로 시작하고 끝나며 `--`가 없고 `install`이 아니어야 하고, 만든 뒤 바꾸지 않습니다. `kind`는 로그면 `loki` 또는 `victorialogs`, 트레이스면 `tempo`·`jaeger`·`victoriatraces`, 지표면 `prometheus`, 프로파일이면 `pyroscope` 또는 `parca`이고 `parca` 저장소는 `tenant`를 받지 않습니다. 신호마다 최대 5개 | `services/auth-service-go/internal/handler/clusters_stores.go`, `services/pkg/cluster/stores.go` |
| 저장소 `url`, `service`, `tenant`, `cluster_value`, `auth` | `url`과 `service` 중 정확히 하나이며 종류 접두어를 붙이지 않습니다(종류는 따로 있는 칸). 주소 · Service · 테넌트 · 클러스터 값 규칙은 `log_search_url` · `log_search_service` · `log_search_tenant` · `log_search_cluster_label`과 같습니다(트레이스 저장소의 테넌트는 종류에 따라, `cluster_value`는 필수). Service에는 `auth`를 붙일 수 없고, 지표 Service에는 `tenant`와 `cluster_value`도 둘 수 없습니다(URL 없는 `prometheus_service` 옆의 `prometheus_tenant`·`prometheus_cluster_label`도 같습니다). 인증이 저장된 저장소의 `url`을 scheme, host, port가 다른 주소로 바꾸려면 `auth`를 다시 보냅니다 | `services/auth-service-go/internal/handler/clusters_stores.go` |
| 저장소 `scrape_interval` | 지표 저장소만. `s`·`m`·`h`를 붙인 정수이며 `1h`까지. 비우면 지워집니다 | `services/pkg/cluster/scrape_interval.go`, `services/auth-service-go/internal/handler/clusters_stores.go` |
| Cluster Hygiene 서명 메모 | 앞뒤 공백을 뺀 뒤 2000 글자까지(`hygieneNoteMax`) | `services/k8s-service-go/internal/handler/hygiene.go:47`, `:208-209` |
| 일회용 코드로 하는 명령줄 등록 (`auth.clusterRegisterCodes.enabled`) | 도구가 보내는 kubeconfig는 768 KiB까지(413). 코드 하나가 받는 것은 3번까지(그 뒤는 410). 코드 모양의 헤더를 단 요청은 파드마다 출발지 주소 하나에 분당 30건까지(429) | `services/auth-service-go/internal/handler/cluster_register_codes.go:47`, `:434-435`, `services/auth-service-go/internal/registercode/code.go:40`, `services/auth-service-go/internal/registercode/limiter.go:20`, `services/auth-service-go/internal/handler/cluster_register_codes.go:242-245`, `:425-426` |

kubeconfig 거절 조건

- `insecure-skip-tls-verify`와 `proxy-url`은 각각 거절 사유입니다.
- 파일 참조(`certificate-authority`, `client-certificate`, `client-key`, `tokenFile`)는 허용하지 않습니다. 대신 `*-data` 필드에 직접 넣으세요.
- `exec` 명령은 실행 파일 이름이 `multicluster.execCommands`에 있어야 합니다. 기본값은 `aws-iam-authenticator`이고 목록이 비어 있으면 모두 거절합니다.
- `exec` 환경 변수에 `AWS_ACCESS_KEY_ID` · `AWS_SECRET_ACCESS_KEY` · `AWS_SESSION_TOKEN` 중 하나라도 있으면 거절합니다.

## 5. 쿠버네티스 오브젝트 (k8s-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 경로의 오브젝트 이름 · 네임스페이스 · 리소스 | client-go는 요청을 보내기 전에 안전하지 않은 경로 조각(`.`, `..`, `/`나 `%`를 담은 것)을 거절합니다. 통과한 이름은 API 서버가 쿠버네티스 이름 규칙에 따라 검사합니다 | client-go v0.37.2 `rest/request.go`(`Name`, `Namespace`, `Resource`, `IsValidPathSegmentName`) |
| 파드 목록의 `label_selector` | 쿠버네티스 레이블 셀렉터로 읽힙니다 | `services/k8s-service-go/internal/handler/pods.go:87-91` |
| 파드 목록의 `group_top` | 0부터 1000까지 | `services/k8s-service-go/internal/handler/pods.go:83-86`, `internal/k8s/pods_page.go:100` |
| 파드 레이블 목록의 `key`, `q` | `key`는 쿠버네티스가 받는 레이블 이름이어야 합니다. `q`는 아무 글자나 되고 대소문자를 가리지 않고 찾습니다 | `services/k8s-service-go/internal/handler/pods.go:197-220` |
| 적용 · 만들기 YAML | YAML을 쿠버네티스 오브젝트로 읽습니다. 요청자는 대상 클러스터에서 각 오브젝트 종류에 맞는 편집 · 만들기 권한이 필요합니다. 오브젝트 자체는 API 서버가 검사합니다 | `services/k8s-service-go/internal/handler/resources.go:169-188`, `:228` |
| 컨테이너 안 로그 파일 | 제어 문자나 `.`, `..` 조각이 없는 정규화된 절대 경로여야 하며 `features.logFiles.paths`의 패턴 중 하나와 일치해야 합니다. `*`는 `/`를 넘지 않습니다. 패턴도 절대 · 정규화된 경로여야 하며, `*` · `?`는 파일 이름에만, `[` · `]` · `\`는 없어야 합니다 | `services/k8s-service-go/internal/logfiles/paths.go:39-57`, `:80-90`, `internal/handler/logfiles.go:184` |
| 공유 실시간 목록의 비활성화 목록(`PUT /api/v1/sharedwatch/off`) | 전역 관리자만 변경할 수 있습니다. 권한이 없으면 403을 반환합니다. `reason`은 필수이며 앞뒤 공백을 제거한 뒤 최대 500자까지 허용합니다(`sharedSwitchReasonMax`). `off.groups`에는 `nodes`, `clusterScoped`, `namespaced`만, `off.kinds`에는 공유 그룹에 속한 리소스 종류만 지정할 수 있습니다. 허용되지 않는 그룹이나 종류를 지정하면 400을 반환합니다. 요청 본문은 최대 64 KiB입니다. | `services/k8s-service-go/internal/handler/shared_watch.go:48-70`, `internal/sharedwatch/switch.go:125-137` |
| 워크로드 스케일의 `replicas`(`PATCH …/{deployments\|statefulsets}/{name}/scale`) | 0부터 2147483647까지의 정수. DaemonSet에는 스케일 경로가 없습니다(404). 재시작 · 스케일 · 이미지 바꾸기는 모두 그 워크로드 종류의 `resource.<kind>.edit`이 필요하고(403), 본문은 64 KiB까지입니다(413) | `services/k8s-service-go/internal/handler/workload_actions.go:27`, `:36-41`, `:64-72`, `:121`, `internal/routes/workloads.go:21`, `:34` |
| 워크로드 이미지 바꾸기의 `image`(`PATCH …/{deployments\|statefulsets\|daemonsets}/{name}/image`) | 꼭 있어야 하고 1024바이트까지(`imageMaxLen`), 공백이나 제어 문자는 안 됩니다. 이미지 참조 자체는 그다음에 API 서버가 검사합니다 | `services/k8s-service-go/internal/handler/workload_actions.go:30`, `:165`, `:187` |
| 워크로드 이미지 바꾸기의 `container` | 꼭 있어야 합니다. `kubectl set image`처럼 그 워크로드 pod template의 컨테이너나 init 컨테이너 이름이어야 합니다 | `services/k8s-service-go/internal/handler/workload_actions.go:162-163`, `internal/k8s/workloads_actions.go:102-115` |

## 6. AI (ai-service, session-service, tool-server)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 채팅 메시지 | JSON 본문에, 비어 있지 않게(422). 본문 상한 밖의 길이 규칙은 없습니다 | `services/ai-service/app/api.py:317-319` |
| 채팅 세션 제목 | 100 글자까지. 비면 `New Chat` | `services/session-service-go/internal/handler/session.go:28`, `:162-169`, `:317-319` |
| Alerts 받은편지함 표시 | `assignee`는 `me`이거나 빈 값, `note`는 2000 글자까지(422) | `services/ai-service/app/api_alert_inbox.py:33`, `:224-225` |
| Alerts 받은편지함 인시던트 | `cluster` 1~128 글자, `state`는 `open` 또는 `resolved`, `op`는 `accept`·`reject`·`remove`, `into` 1~128 글자(422) | `services/ai-service/app/api_alert_inbox.py` |
| Alerts 받은편지함 목록 | `cluster` 1~128 글자, `status` 16까지, `severity` 50까지, `q` 200까지(422) | `services/ai-service/app/api_alert_inbox.py:173-182` |
| 모델 설정 | `name`과 `model`은 비어 있지 않아야 합니다. `api_key_env`는 `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`(공급자 `claude-code`만), 또는 대문자 · 숫자 · `_`로 된 `KUBEAST_AI_KEY_`로 시작하는 이름. `base_url`은 호스트가 있는 `http` · `https`이고 사용자 이름 · 비밀번호가 없으며, 클라우드 메타데이터 주소는 절대 안 되고, 호스트가 `ai.baseUrlAllowedHosts`에 없으면 그 호스트가 가리키는 주소가 모두 공인 주소여야 합니다. 주소는 연결할 때마다 다시 검사합니다. `extra_headers`에는 인증 헤더가 없어야 합니다. 공급자는 아는 것이거나 `base_url`이 있어야 하고, Azure OpenAI는 v1 엔드포인트만, `claude-code`는 `base_url`이 없어야 합니다. 추가 헤더가 저장된 모델의 provider나 `base_url`의 scheme, host, port를 바꾸려면 헤더 값을 다시 보내거나(`***` 제외) `{}`를 보냅니다 | `services/ai-service/app/models/model_config.py:51-53`, `app/services/model_config_policy.py:132-141`, `:162-173`, `:185-207`, `:276-304`, `:327-341`, `app/api.py:945-975` |
| 모델 쓰임 | `config_id`는 1부터 2147483647까지의 정수이거나 null | `services/ai-service/app/api_model_uses.py:24` |
| 도구 호출 | 등록되지 않은 도구면 404를 반환합니다. `cluster`는 필수입니다. 권한 확인에 앞서 7절 규칙으로 인자를 검사합니다 | `services/tool-server/server.go:98-125` |
| 쓰기 도구 승인 | 승인 토큰은 승인 · 사용자 · 클러스터 · 도구 · 인자 해시를 묶어 서명합니다. 인자는 SHA-256으로 해시합니다. 쓰기 도구를 실행하려면 이 조건에 맞는 유효한 토큰이 필요합니다(유효 기간 120초). 유효한 토큰이 없으면 403을 반환합니다. 요청자만 대기 중인 승인을 결정할 수 있으며 이 조건을 충족하지 못하면 409를 반환합니다 | `services/tool-server/authz.go:48-69`, `services/ai-service/app/services/approval_token.py:35-43`, `app/api.py:413-423`, `:577` |

## 7. 도구 인자 (tool-server)

도구 인자는 모델이 전달합니다.
kubectl 명령 줄에 들어가는 값은 쿠버네티스가 정한 형식으로 제한합니다. kubectl이 값을 플래그로 해석하지 않도록 하기 위해서입니다. 나머지 인자는 길이를 제한하고 인쇄 가능한 글자만 허용합니다.
매니페스트, 패치, `--` 뒤 명령처럼 kubectl이 표준 입력이나 플래그 값으로 읽는 인자는 클러스터가 검사합니다.
이 표에 없는 인자는 여기서 검사하지 않습니다.

| 인자 | 받는 값 | 최대 길이(바이트) | 코드 |
| --- | --- | --- | --- |
| `resource_type`, `kinds`(각각) | 리소스 종류, `type.group`, `type.version.group`, 또는 쉼표로 이은 여럿. 대소문자 무관 글자, 숫자, `-`, `.` | 1012 | `services/tool-server/argcheck.go:43-44`, `:613-618` |
| `resource_name`, `pod_name`, `service_name`, `service`, `name`, `pod`, `workload_name`, `release`, `project`, `node`, `review_id` | 오브젝트 이름: `.` · `..` 아님, `-`로 시작 안 함, `/` · `%` · 공백 · 탭 · 다른 제어 문자 없음 | 253 | `services/tool-server/argcheck.go:623-629` |
| `namespace`, `container`, `destination_namespace` | DNS-1123 레이블: 소문자, 숫자, `-`, 양 끝은 글자나 숫자 | 63 | `services/tool-server/argcheck.go:631-636` |
| `labels`(키), `annotations`(키), `keys`(각각) | 한정 이름: 253 바이트까지의 DNS 서브도메인 접두와 `/`(없어도 됨), 그 뒤 글자 · 숫자 · `-` · `_` · `.`, 양 끝은 글자나 숫자 | 63 | `services/tool-server/argcheck.go:224-248`, `:638-651` |
| `labels`(값) | 비었거나 한정 이름의 이름 부분 | 63 | `services/tool-server/argcheck.go:229-233`, `:653-658` |
| `alert_labels`(키) | 글자나 `_`, 그 뒤 글자 · 숫자 · `_` | 128 | `services/tool-server/argcheck.go:236-239`, `:472` |
| `alert_labels`(값) | 인쇄 가능한 한 줄 | 200 | `services/tool-server/argcheck.go:240-242` |
| `output` | `json`, `yaml`, `wide`, `name`, 또는 `jsonpath=` · `jsonpath-as-json=` · `custom-columns=` · `go-template=` 뒤의 한 줄. 파일에서 값을 읽는 형식은 거절 | — | `services/tool-server/argcheck.go:66-69`, `:660-670` |
| `action` | `restart`, `undo`, `pause`, `resume`, `status`, `history` 중 하나 | — | `services/tool-server/argcheck.go:64`, `:672-677` |
| `patch_type` | `json`, `merge`, `strategic` 중 하나 | — | `services/tool-server/argcheck.go:65`, `:679-684` |
| `timeout` | 숫자 뒤에 `ms`, `s`, `m`, `h` | — | `services/tool-server/argcheck.go:45`, `:686-691` |
| `since` | 숫자와 `s` · `m` · `h`로 된 상대 시간(`5s`, `1h30m`), 1초부터 7일까지 | 20 | `services/tool-server/argcheck.go:47`, `:257-266` |
| `field_selector` | 쉼표로 이은 `field=value`, `field==value`, `field!=value`. 필드는 점으로 이은 이름, 값은 공백 · 쉼표 없이 253 바이트까지. `k8s_get_events`에서는 이벤트 API가 고를 수 있는 필드만 | 512 | `services/tool-server/argcheck.go:364-393`, `:58-62`, `:694-705`, `handlers_read.go:321` |
| `kind`, `workload_kind` | 글자 하나, 그 뒤 글자와 숫자 | 63 | `services/tool-server/argcheck.go:51`, `:395-400` |
| `query` | 이름 조각, 또는 레이블의 `key=value`. 글자, 숫자, `. _ / -`. 2 바이트 이상 | 126 | `services/tool-server/argcheck.go:55`, `:402-407` |
| `resource` | 리소스 종류와, 있으면 점으로 이은 필드 경로 | 253 | `services/tool-server/argcheck.go:49`, `:409-414` |
| `api_version` | `v1` 또는 `group/v1`, 버전 뒤에 `alpha` · `beta`와 숫자가 붙을 수 있음 | 253 | `services/tool-server/argcheck.go:50`, `:416-421` |
| `grep` | 인쇄 가능한 글자 | 200 | `services/tool-server/argcheck.go:425-430` |
| `promql`, `selector` | 인쇄 가능한 글자 | 2000 | `services/tool-server/argcheck.go:432-437` |
| `text`, `search` | 인쇄 가능한 글자 | 500 | `services/tool-server/argcheck.go:483-488` |
| `severity` | `critical`, `warning`, `info` 중 하나(대소문자 무관) | — | `services/tool-server/argcheck.go:490-496` |
| `what` | `list`, `get`, `values`, `manifest`, `notes`, `hooks`, `history`, `resources`, `images`, `diff`, `revision` 중 하나 | — | `services/tool-server/argcheck.go:104` |
| `view` | `summary` 또는 `results`. 타임라인 도구는 k8s-service가 그 보기를 내는 동안 `events`와 `changes`도 | — | `services/tool-server/argcheck.go:105`, `:189-200` |
| `section` | `manifest`, `values`, `notes`, `hooks` 중 하나 | — | `services/tool-server/argcheck.go:106` |
| `aggregate` | `namespace`, `controller` 중 하나 | — | `services/tool-server/argcheck.go:107` |
| `window` | `1h`, `6h`, `12h`, `24h`, `48h`, `7d`, `14d`, `30d` 중 하나 | — | `services/tool-server/argcheck.go:108` |
| `status`, `verb` | 소문자 단어: 소문자 하나, 그 뒤 소문자 · 숫자 · `-` | 63 | `services/tool-server/argcheck.go:526-531` |
| `policy` | 글자, 숫자, `. _ / -`, 양 끝은 글자나 숫자 | 253 | `services/tool-server/argcheck.go:540-545` |
| `results`, `severities` | 쉼표로 이은 소문자 단어 | 200 | `services/tool-server/argcheck.go:533-538` |
| `check` | 점으로 이은 소문자 단어(`upgrade.removed-api.helm` 같은) | 63 | `services/tool-server/argcheck.go:519-524` |
| `group` | API 그룹: 소문자, 숫자, `-`, `.`, 양 끝은 글자나 숫자 | 253 | `services/tool-server/argcheck.go:547-552` |
| `jq` | 인쇄 가능한 글자, 줄바꿈과 탭은 됨 | 1000 | `services/tool-server/argcheck.go:563-568` |
| `columns` | 쉼표로 이은 `HEADER:.path` 짝 | 1000 | `services/tool-server/argcheck.go:557`, `:570-575` |
| `sort_by`, `group_by` | `.`로 시작하는 필드 경로(`.status.phase` 같은) | 200 | `services/tool-server/argcheck.go:558`, `:577-582` |
| `label_selector` | 인쇄 가능한 글자, `-`로 시작 안 함 | 500 | `services/tool-server/argcheck.go:586-591` |
| `audit_action` | 소문자 하나, 그 뒤 소문자 · 숫자 · `_ . * -` | 80 | `services/tool-server/argcheck.go:269`, `:316-321` |
| `actor_email`, `target_id`, `pattern`, `rule`, `job`, `alertname` | 인쇄 가능한 한 줄 | 200 | `services/tool-server/argcheck.go:324-336` |
| `cluster_id` | 인쇄 가능한 한 줄 | 128 | `services/tool-server/argcheck.go:324-336` |
| `alert_severity` | 인쇄 가능한 한 줄 | 50 | `services/tool-server/argcheck.go:324-336` |
| `policy_source` | 인쇄 가능한 한 줄 | 253 | `services/tool-server/argcheck.go:324-336` |
| `result` | `success`, `failure`, `unknown` 중 하나 | — | `services/tool-server/argcheck.go:130` |
| `since_time` | 숫자와 `m` · `h` · `d`로 된 1분~90일 구간, 또는 RFC 3339 시각 | 40 | `services/tool-server/argcheck.go:338-346`, `handlers_admin.go:42-61` |
| `until_time` | RFC 3339 시각 | — | `services/tool-server/argcheck.go:270`, `:348-353` |
| `rank_by` | `memory`, `cpu`, `ephemeral_storage` 중 하나 | — | `services/tool-server/argcheck.go:134` |
| `source` | `kubelet` 같은 서비스 이름, 또는 절대 파일 경로. 글자, 숫자, `_ . / -`, `..`은 절대 안 됨 | 120 | `services/tool-server/argcheck.go:271`, `:357-362` |
| `review_section` | `summary`, `users`, `cluster_roles`, `api_keys`, `access_requests`, `roles`, `history` 중 하나 | — | `services/tool-server/argcheck.go:138` |
| `usage_group` | `user`, `model`, `cluster` 중 하나 | — | `services/tool-server/argcheck.go:140` |
| `investigation_id`, `recording_id`, `alert_id` | 글자나 숫자 하나, 그 뒤 글자 · 숫자 · `. _ -` | 128 | `services/tool-server/argcheck.go:593-600` |
| `recording_kind` | `exec`, `node-shell` 중 하나 | — | `services/tool-server/argcheck.go:144` |
| `src`, `dst` | `<kind>/<namespace>/<name>`(kind는 pod, deployment, statefulset, daemonset, replicaset, job, cronjob, service 중 하나), 또는 IP 주소 | — | `services/tool-server/argcheck.go:272`, `:276-281` |
| `port` | 1부터 65535까지의 숫자, 또는 포트 이름(DNS-1123 레이블) | 63 | `services/tool-server/argcheck.go:273`, `:283-294` |
| `protocol` | `TCP`, `UDP`, `SCTP` 중 하나(대소문자 무관) | — | `services/tool-server/argcheck.go:308-314` |
| `verdict` | `FORWARDED`, `DROPPED`, `ERROR`, `AUDIT`, `REDIRECTED`, `TRACED`, `TRANSLATED` 가운데 하나 이상을 쉼표로(대소문자 무관) | — | `services/tool-server/argcheck.go:297-306` |
| `metric` | `data_transferred`, `retransmissions`, `timeouts` 중 하나 | — | `services/tool-server/argcheck.go:153` |
| `destination` | `cluster`, `aws`, `external` 중 하나 | — | `services/tool-server/argcheck.go:154` |
| `label` | Prometheus 레이블 이름: 글자나 `_`, 그 뒤 글자 · 숫자 · `_ . : -` | 128 | `services/tool-server/argcheck.go:474-481` |
| `rule_type` | `alert`, `record` 중 하나 | — | `services/tool-server/argcheck.go:159` |
| `health` | `up`, `down`, `unknown` 중 하나 | — | `services/tool-server/argcheck.go:160` |
| `logql` | 인쇄 가능한 글자 | 4096 | `services/tool-server/argcheck.go:439-444` |
| `traceql` | 인쇄 가능한 글자 | 4096 | `services/tool-server/argcheck.go:446-451` |
| `trace_id` | 16진 숫자 | 32 | `services/tool-server/argcheck.go:454`, `:458-463` |
| `scope` | `resource`, `span`, `intrinsic`, `event`, `link`, `instrumentation` 중 하나 | — | `services/tool-server/argcheck.go:167` |
| `tag` | 글자나 `_`, 그 뒤 글자 · 숫자 · `_ . : / -` | 200 | `services/tool-server/argcheck.go:455`, `:465-470` |
| `state` | `firing`, `silenced`, `inhibited`, `all` 중 하나 | — | `services/tool-server/argcheck.go:170` |
| `path` | 인쇄 가능한 글자로 된 절대 경로. k8s-service에서 5절의 로그 파일 패턴과 다시 대조합니다 | 1024 | `services/tool-server/argcheck.go:602-607` |
| `event_type` | `Normal`, `Warning` 중 하나 | — | `services/tool-server/argcheck.go:179` |
| `sort` | `result`, `policy`, `namespace`, `name` 중 하나 | — | `services/tool-server/argcheck.go:182` |
| `dir` | `asc`, `desc` 중 하나 | — | `services/tool-server/argcheck.go:183` |

## 8. 대시보드 (dashboards-service)

대시보드 모듈은 기본 꺼짐입니다(`modules.dashboards.enabled`). 켜면 dashboards-service가 모든 요청을 직접 검사하고, 게이트웨이는 `/api/v1/dashboards`를 넘기기만 합니다. 본문의 모르는 필드나 두 번째 JSON 값은 400이고, 삭제 요청 본문에 필드가 있어도 400입니다. 가져오기 안쪽의 `grafana` 객체만 예외로, 보낸 그대로 보관하며 모르는 필드를 검사하지 않습니다. 모듈의 다른 한도와 함께 보려면 [대시보드](dashboards.md#한도)를 보세요.

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 요청 본문, 가져오기 포함 (`MaxImportBytes`) | 1,048,576바이트(1 MiB)까지, 경로에서 한 번, 가져오기와 미리보기 경로에서 다시 검사합니다. 더 큰 본문은 413입니다(답은 한도를 알려 주고, 가져오기의 감사 행에 `limit_bytes`가 남습니다) | `services/dashboards-service-go/internal/api/transfer.go:24`, `services/pkg/limits/body.go:19` |
| 사람이나 AI가 쓰는 대시보드 (`MaxSpecBytes`) | JSON으로 1,046,528바이트(1 MiB에서 2 KiB를 뺀 값)까지, 만들기·바꾸기와 JSON Patch가 만든 문서에 적용합니다. 더 크면 413입니다 | `services/dashboards-service-go/internal/model/size.go:22` |
| 저장된 대시보드 (`MaxStoredBytes`) | 가져오기와 미리보기는 가져온 원본과 풀어 쓴 라이브러리 패널을 합친 대시보드를, 저장 뒤 보낼 꼴(id·version과 가져오기가 붙일 수 있는 가장 긴 이름 포함)로 쟀을 때 1,046,528바이트(`MaxSpecBytes`)를 넘으면 413입니다. 그런 대시보드는 다시 저장할 수 없기 때문입니다. 복원이 다시 저장하는 것은 JSON으로 4,194,304바이트(4 MiB)까지이고, 더 크면 413입니다 | `services/dashboards-service-go/internal/model/size.go:16`, `services/dashboards-service-go/internal/api/transfer.go:348` |
| JSON Patch (`MaxOperations`) | 연산 100개까지 | `services/dashboards-service-go/internal/jsonpatch/jsonpatch.go:20` |
| 제목 (`maxTitle`) | 100자까지 | `services/dashboards-service-go/internal/api/api.go:69` |
| 폴더 (`maxFolder`) | 100자까지 | `services/dashboards-service-go/internal/api/api.go:70` |
| 버전 메모 (`maxMessage`) | 255자까지 | `services/dashboards-service-go/internal/api/api.go:71` |
| 문서의 중첩 깊이 (`MaxJSONDepth`) | 객체와 배열이 서로 안에 든 단계가 64단계까지이고, 문서 자신의 객체가 첫 단계입니다. 패널의 options, `ext`, 변수의 `current`, 원본 문서처럼 들어온 그대로 두는 값도 포함합니다. 더 깊으면 `document`에서 400입니다 | `services/dashboards-service-go/internal/model/validate.go:246` |
| U+0000이 든 글, http·https·경로가 아닌 링크 | 그 글의 경로에서 400 | `services/dashboards-service-go/internal/model/validate.go` |

이 절의 숫자와 상수가 다르면 `TestInputRulesPageHoldsTheDashboardsLimits`(dashboards-service)가 실패합니다.
