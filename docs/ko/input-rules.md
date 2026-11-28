[English](../input-rules.md) | **한국어**

# 입력 규칙

이 문서는 Kubeast 서비스가 받는 입력과, 입력마다 어떤 규칙으로 검사하는지, 그 검사가 코드 어디에 있는지를 적습니다.
차트가 설치하는 서비스(auth-service, k8s-service, session-service, ai-service, tool-server)와 그 앞의 게이트웨이를 다룹니다.

- 검사는 모두 브라우저가 아니라 서비스 안에서 돕니다. 화면을 거치지 않고 보낸 요청도 같은 규칙을 만납니다.
- 규칙을 어긴 값은 거절되고 아무것도 바뀌지 않습니다. 응답은 400이고, 다른 경우는 그 줄에 적습니다(FastAPI가 본문이나 쿼리 값을 검사하는 곳은 422).
- 규칙은 코드에서 읽어 적었습니다. 줄마다 붙인 파일과 줄 번호는 이 문서를 마지막으로 대조한 소스 기준이고, 규칙을 바꾸는 PR은 이 문서도 같이 고칩니다.
- 이 문서의 숫자와 코드의 숫자가 다르면 `TestInputRulesPageMatchesToolArgumentChecks`(tool-server)와 `TestInputRulesPageNumbers`(auth-service)가 실패합니다.
- Kubeast는 파일 올리기를 받지 않습니다. `multipart/form-data` 본문을 읽는 서비스가 없습니다.
- "인쇄 가능한 글자"는 U+0020 아래 글자와 U+007F가 없다는 뜻입니다. 바이트 길이는 UTF-8 바이트를, 글자 길이는 유니코드 코드 포인트를 셉니다(한글 한 음절이 한 글자).

## 1. 모든 요청

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 본문, auth-service | 1 MiB까지(`MAX_REQUEST_BODY_BYTES`). 넘는 만큼 읽으면 실패하고 상한을 적은 413으로 답하며, 응답 뒤 연결을 닫습니다 | `services/pkg/limits/body.go:27-42`, `services/auth-service-go/cmd/server/main.go:322`, `services/auth-service-go/internal/config/config.go:363` |
| 본문, k8s-service | 4 MiB까지(`MAX_REQUEST_BODY_BYTES`), 같은 방식 | `services/k8s-service-go/cmd/server/main.go:455`, `services/k8s-service-go/internal/config/config.go:305` |
| 본문, session-service | 1 MiB까지, 같은 방식 | `services/session-service-go/cmd/server/main.go:124`, `services/pkg/limits/body.go:19` |
| 본문, ai-service | 1 MiB(`MAX_REQUEST_BODY_BYTES`)를 넘으면 413: `Content-Length`가 넘으면 바로, 길이 없이 보낸 본문은 넘는 읽기에서 | `services/ai-service/main.py:144-146`, `services/ai-service/app/request_body_limit.py:15-53`, `services/ai-service/app/config.py:58` |
| 게이트웨이를 지나는 본문 | k8s-service 위치는 4 MiB, ai-service · auth-service · session-service 위치는 1 MiB까지(`client_max_body_size`). 넘는 본문은 JSON 413 | `helm/kubeast/files/nginx.conf:95-96`, `:138-145`, `:148-149` |
| 쿠키로 로그인한 상태를 바꾸는 요청(GET, HEAD, OPTIONS 밖의 메서드) | `X-Requested-With: XMLHttpRequest`를 실어야 합니다. Bearer 토큰 요청에는 필요 없습니다 | `services/pkg/auth/jwt.go:447-468` |
| WebSocket(파드 exec, 노드 셸, watch)의 `Origin` | 요청과 같은 호스트이거나 `ALLOWED_ORIGINS`에 그대로 적힌 출처. `*` 항목은 치지 않습니다. `Origin`이 없는 요청은 지나가지만 토큰은 여전히 필요합니다 | `services/k8s-service-go/internal/ws/origin.go:40-60` |
| 게이트웨이의 로그인 · 가입 · OIDC 로그인 · API 키 교환 빈도 | 클라이언트 주소마다 초당 10건, 한꺼번에 20건까지. 넘으면 429 | `helm/kubeast/files/nginx.conf:86`, `:509-511` |

## 2. 계정과 로그인 (auth-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 새 계정의 주소(가입, 관리자의 만들기 · 한꺼번에 넣기, OIDC 첫 로그인) | `@`가 있어야 합니다(가입, 만들기, 한꺼번에 넣기). 주소는 클러스터가 보는 사용자 이름이므로 콜론, 공백, 제어 문자는 어디에도 없어야 합니다. 이미 있는 계정은 주소를 그대로 씁니다 | `services/auth-service-go/internal/handler/account_name.go:18-28`, `auth_user.go:38-47`, `auth_admin_users.go:188-197`, `:316-323`, `oidc.go:596-598` |
| 비밀번호를 정하는 모든 곳(가입, 관리자의 만들기 · 한꺼번에 넣기, 바꾸기) | `auth.passwordMinLength` 글자 이상(기본 12, 8 밑으로는 안 내려감), 128 글자 이하(`PasswordMaxLength`). 흔한 값이거나 `qwerty` 같은 흔한 조각을 담으면 안 되고, 이 제품의 낱말을 담거나, 주소나 주소의 `@` 앞부분과 같거나, 들어 있는 흔한 비밀번호 목록 20,000개에 있어도 안 됩니다. 어떤 종류의 글자를 섞어야 한다는 규칙은 없습니다. 목록은 [보안·감사, 비밀번호](security-audit.md#비밀번호-passwords)에 있습니다 | `services/auth-service-go/internal/security/password.go:46`, `:52-56`, `:62-63`, `:76`, `:140-178`, `internal/config/config.go:384`, `helm/kubeast/values.yaml:69` |
| 비밀번호 로그인 | 주소가 있어야 합니다. 비밀번호는 저장된 해시와 견줍니다. 없는 주소도 틀린 비밀번호와 같은 해시 계산을 합니다 | `services/auth-service-go/internal/handler/auth_user.go:118-152` |
| OIDC 콜백 | `state`가 서명된 로그인 쿠키(만료 전)의 값과 같고, ID 토큰의 nonce가 맞아야 합니다. 공급자가 `email_verified: false`라고 하면 거절합니다 | `services/auth-service-go/internal/handler/oidc.go:428`, `:458-459`, `:472` |
| 사람 이름 | 255 글자까지(`userNameMax`). 바꿀 때 전에 저장된 이름은 다시 검사하지 않습니다 | `services/auth-service-go/internal/handler/names.go:12-32`, `auth_user.go:53`, `auth_admin_users.go:192`, `:312`, `:471` |

## 3. 역할, 팀, API 키, 접근 (auth-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 역할, 팀 · 조직, 클러스터의 이름 | 100 글자까지(`nameMax`) | `services/auth-service-go/internal/handler/names.go:13`, `role.go:315`, `:389`, `auth_admin_orgs.go:54`, `clusters.go:131`, `:278` |
| 역할의 권한 | Kubeast가 아는 권한이어야 하고, 역할을 만드는 사람이 그 권한을 모두 가져야 합니다(아니면 403) | `services/auth-service-go/internal/handler/role.go:319`, `:324` |
| API 키 이름 | 앞뒤 공백을 뺀 뒤 비어 있지 않고 64 글자까지(`apiKeyNameMax`) | `services/auth-service-go/internal/handler/api_keys.go:52`, `:119-123` |
| API 키 `expires_in_days` | 1부터 `auth.apiKeys.maxDays`(기본 90)까지 | `services/auth-service-go/internal/handler/api_keys.go:125-128`, `internal/config/config.go:340`, `helm/kubeast/values.yaml:248` |
| API 키 `role_ceiling` | `Read`, `Write`, `Admin`(대소문자 무관). 없으면 `Read` | `services/auth-service-go/internal/handler/api_keys.go:62`, `:129-137` |
| API 키 `cluster_ids` | 그 사람이 닿는 클러스터여야 합니다. 빈 값과 겹친 값은 뺍니다 | `services/auth-service-go/internal/handler/api_keys.go:147-169` |
| 접근 요청 | `cluster_id`와 `role`이 있어야 하고, 역할은 차트가 요청할 수 있다고 적은 것(`auth.accessRequests.roles`), `duration_minutes`는 1부터 `auth.accessRequests.maxHours` × 60까지, 이유는 앞뒤 공백을 뺀 뒤 500 글자까지(`accessRequestReasonMax`) | `services/auth-service-go/internal/handler/access_requests_policy.go:29`, `:36-61`, `names.go:25-32`, `helm/kubeast/values.yaml:230-233` |
| 접근 요청 승인 · 거절 메모 | 앞뒤 공백을 뺀 뒤 500 글자까지(`accessRequestReasonMax`) | `services/auth-service-go/internal/handler/access_requests.go:360-364` |
| 권한 부여 · 접근 요청의 네임스페이스 | 하나하나 앞뒤 공백을 빼고 DNS 레이블이어야 합니다(소문자, 숫자, `-` — 양 끝은 `-` 아님, 1~63 글자). 겹친 것은 빼고 50개까지(`maxGrantNamespaces`) | `services/auth-service-go/internal/handler/permission_ceiling.go:115-158` |
| 접근 권한 검토 확인 메모 | 앞뒤 공백을 뺀 뒤 2000 글자까지(`reviewNoteMax`) | `services/auth-service-go/internal/handler/access_review.go:32`, `:252-256` |

## 4. 클러스터 (auth-service, k8s-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| `display_name` | 있어야 하고 100 글자까지이며 글자나 숫자가 하나는 있어야 합니다. 클러스터 ID를 여기서 만듭니다(소문자로, 다른 글자가 이어진 곳은 `-` 하나로) | `services/auth-service-go/internal/handler/clusters.go:127-138`, `services/pkg/cluster/postgres.go:847-863` |
| `mode` | `external` 또는 `self` | `services/auth-service-go/internal/handler/clusters.go:151-196` |
| `kubeconfig` | `clusters`와 `users`가 있는 YAML이고 client-go가 읽을 수 있어야 합니다. 거절: `insecure-skip-tls-verify`, `proxy-url`, 파일 참조(`certificate-authority`, `client-certificate`, `client-key`, `tokenFile` — 안에 담는 `*-data` 칸을 씁니다), 기본 이름이 `multicluster.execCommands`(기본 `aws-iam-authenticator`, 빈 목록이면 하나도 안 됨)에 없는 `exec` 명령, `exec` 환경 변수 `AWS_ACCESS_KEY_ID` · `AWS_SECRET_ACCESS_KEY` · `AWS_SESSION_TOKEN`. 등록할 때, 연결을 시험할 때, k8s-service가 읽을 때 검사합니다 | `services/auth-service-go/internal/handler/clusters.go:157`, `:651-663`, `cluster_probe.go:22-27`, `services/pkg/cluster/exec.go:34-80`, `services/k8s-service-go/internal/k8s/client.go:307`, `:514`, `internal/k8s/probe.go:25`, `helm/kubeast/values.yaml:1803` |
| `api_server_url` | 비어 있거나, 호스트가 있는 `http` · `https` URL, 또는 `host:port`. 사용자 이름이나 비밀번호가 들어 있으면 안 됩니다 | `services/auth-service-go/internal/handler/clusters.go:98-113`, `:139`, `:283` |
| `prometheus_url`, `log_search_url` | 절대 `http` · `https` URL. 사용자 이름 · 비밀번호(`prometheus_auth`, `log_search_auth`에 넣음), 쿼리 문자열, 프래그먼트가 없어야 합니다. 클라우드 메타데이터 · 링크 로컬 주소는 절대 안 됩니다. `features.clusterStoreAllowedHosts`가 있으면 거기 적힌 호스트만, 비어 있으면 `localhost`와 서비스 자신의 머신은 안 됩니다. 이름이 가리키는 주소는 k8s-service가 연결할 때 다시 검사합니다 | `services/auth-service-go/internal/handler/clusters_prometheus.go:36-54`, `clusters.go:353`, `:375`, `services/pkg/storeurl/storeurl.go:168-192`, `:195` |
| `prometheus_service` | 비어 있거나, `namespace/service:port` 뒤에 API가 있는 경로를 붙일 수 있는 꼴(`monitoring/vmselect-main:8481/select/0/prometheus`). 두 이름은 소문자 · 숫자 · `-`이고 양 끝은 글자나 숫자이며 63 글자까지, 포트는 1~65535, 경로는 `/` 사이에 글자 · 숫자 · `. _ ~ -`로 200 글자까지이고 `.`이나 `..` 마디는 안 됩니다. 이 Service는 클러스터의 API 서버를 거쳐 읽고, `prometheus_url`도 있으면 그 URL을 읽습니다 | `services/auth-service-go/internal/handler/clusters.go:368-373`, `services/pkg/cluster/prometheus_service.go:10`, `:17-19`, `:49-64` |
| `log_search_service` | 비어 있거나 같은 꼴. 서비스 이름 앞에 `https:`를 붙이면 API 서버가 TLS로 Service에 닿습니다(`loki/https:loki-gateway:443`). `log_search_url`이나 `none`이 아닌 `log_search_auth`와 함께 보낸 요청은 거절합니다. API 서버가 `Authorization` 헤더를 넘기지 않기 때문입니다 | `services/auth-service-go/internal/handler/clusters_prometheus.go:61-77`, `clusters.go:348-351`, `services/pkg/cluster/prometheus_service.go:35-47` |
| `log_search_tenant` | 글자, 숫자, `! - _ . * ' ( )`로 1~150. `.`이나 `..`은 안 됩니다 | `services/auth-service-go/internal/handler/clusters_prometheus.go:21`, `:80-86`, `clusters.go:359` |
| `prometheus_cluster_label`, `log_search_cluster_label` | 글자, 숫자, `_ . : / -`로 1~128(값이 질의 안에 그대로 들어감) | `services/auth-service-go/internal/handler/clusters_prometheus.go:17`, `clusters.go:364`, `:380` |
| Cluster Hygiene 서명 메모 | 앞뒤 공백을 뺀 뒤 2000 글자까지(`hygieneNoteMax`) | `services/k8s-service-go/internal/handler/hygiene.go:46`, `:203-209` |

## 5. 쿠버네티스 오브젝트 (k8s-service)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 경로의 오브젝트 이름 · 네임스페이스 · 리소스 | client-go로 넘어가고, client-go가 안전한 경로 조각이 아닌 것(`.`, `..`, `/`나 `%`를 담은 것)을 요청 전에 거절합니다. 그 뒤 API 서버가 쿠버네티스 자체 이름 규칙으로 봅니다 | client-go v0.37.2 `rest/request.go`(`Name`, `Namespace`, `Resource`, `IsValidPathSegmentName`) |
| 파드 목록의 `label_selector` | 쿠버네티스 레이블 셀렉터로 읽힙니다 | `services/k8s-service-go/internal/handler/pods.go:64-70` |
| 파드 목록의 `group_top` | 0부터 1000까지 | `services/k8s-service-go/internal/handler/pods.go:60-63`, `internal/k8s/pods_page.go:86` |
| 적용 · 만들기 YAML | 쿠버네티스 오브젝트로 읽고, 오브젝트마다 그 클러스터에서 그 종류의 편집 · 만들기 권한이 있어야 하며, 오브젝트 검사는 API 서버가 합니다 | `services/k8s-service-go/internal/handler/resources.go:169-188`, `:228` |
| 컨테이너 안 로그 파일 | 절대 경로, 이미 정리된 꼴(`.`, `..` 조각 없음), 제어 문자 없음, `features.logFiles.paths`의 무늬 하나와 맞아야 합니다. `*`는 `/`를 넘지 않습니다. 무늬 자체도 절대 · 정리된 경로이고, `*` · `?`는 파일 이름에만, `[` · `]` · `\`는 없어야 합니다 | `services/k8s-service-go/internal/logfiles/paths.go:39-57`, `:80-90`, `internal/handler/logfiles.go:184` |

## 6. AI (ai-service, session-service, tool-server)

| 입력 | 규칙 | 코드 |
| --- | --- | --- |
| 채팅 메시지 | JSON 본문에, 비어 있지 않게(422). 본문 상한 밖의 길이 규칙은 없습니다 | `services/ai-service/app/api.py:269-271` |
| 채팅 세션 제목 | 100 글자까지. 비면 `New Chat` | `services/session-service-go/internal/handler/session.go:27`, `:157-164`, `:311` |
| Alerts 받은편지함 표시 | `assignee`는 `me`이거나 빈 값, `note`는 2000 글자까지(422) | `services/ai-service/app/api_alert_inbox.py:33`, `:200-201` |
| Alerts 받은편지함 목록 | `cluster` 1~128 글자, `status` 16까지, `severity` 50까지, `q` 200까지(422) | `services/ai-service/app/api_alert_inbox.py:160-166` |
| 모델 설정 | `name`과 `model`은 비어 있지 않아야 합니다. `api_key_env`는 `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`(공급자 `claude-code`만), 또는 대문자 · 숫자 · `_`로 된 `KUBEAST_AI_KEY_`로 시작하는 이름. `base_url`은 호스트가 있는 `http` · `https`이고 사용자 이름 · 비밀번호가 없으며, 클라우드 메타데이터 주소는 절대 안 되고, 호스트가 `ai.baseUrlAllowedHosts`에 없으면 그 호스트가 가리키는 주소가 모두 공인 주소여야 합니다. 주소는 연결할 때마다 다시 검사합니다. `extra_headers`에는 인증 헤더가 없어야 합니다. 공급자는 아는 것이거나 `base_url`이 있어야 하고, Azure OpenAI는 v1 엔드포인트만, `claude-code`는 `base_url`이 없어야 합니다 | `services/ai-service/app/models/model_config.py:49-51`, `app/services/model_config_policy.py:132-141`, `:162-173`, `:185-210`, `:274-301`, `:325-339`, `app/api.py:783-790` |
| 모델 쓰임 | `config_id`는 1부터 2147483647까지의 정수이거나 null | `services/ai-service/app/api_model_uses.py:24` |
| 도구 호출 | 있는 도구여야 하고(아니면 404) `cluster`를 적어야 합니다. 인자는 권한을 보기 전에 7절대로 검사합니다 | `services/tool-server/server.go:101-127` |
| 쓰기 도구 승인 | 쓰기 도구는 그 승인 · 사용자 · 클러스터 · 도구 · 인자의 SHA-256에 대해 서명된 승인 토큰(120초 유효)이 있어야만 돕니다(아니면 403). 요청한 사람만, 아직 대기 중인 승인만 정할 수 있습니다(아니면 409) | `services/tool-server/authz.go:43-63`, `services/ai-service/app/services/approval_token.py:35-43`, `app/api.py:361-366`, `:501` |

## 7. 도구 인자 (tool-server)

인자는 모델이 줍니다.
kubectl 명령 줄에 들어갈 수 있는 인자는 kubectl이 플래그로 읽지 않도록 쿠버네티스가 정한 꼴로 검사하고, 나머지는 길이가 정해진 인쇄 가능한 글자로만 받습니다.
kubectl이 표준 입력이나 플래그의 값으로 읽는 것(매니페스트, 패치, `--` 뒤 명령)은 클러스터에 맡깁니다.
이 표에 없는 인자는 여기서 검사하지 않습니다.

| 인자 | 받는 값 | 최대 길이(바이트) | 코드 |
| --- | --- | --- | --- |
| `resource_type`, `kinds`(각각) | 리소스 종류, `type.group`, `type.version.group`, 또는 쉼표로 이은 여럿. 대소문자 무관 글자, 숫자, `-`, `.` | 1012 | `services/tool-server/argcheck.go:43-44`, `:610-615` |
| `resource_name`, `pod_name`, `service_name`, `service`, `name`, `pod`, `workload_name`, `release`, `project`, `node`, `review_id` | 오브젝트 이름: `.` · `..` 아님, `-`로 시작 안 함, `/` · `%` · 공백 · 탭 · 다른 제어 문자 없음 | 253 | `services/tool-server/argcheck.go:620-626` |
| `namespace`, `container`, `destination_namespace` | DNS-1123 레이블: 소문자, 숫자, `-`, 양 끝은 글자나 숫자 | 63 | `services/tool-server/argcheck.go:628-633` |
| `labels`(키), `annotations`(키), `keys`(각각) | 한정 이름: 253 바이트까지의 DNS 서브도메인 접두와 `/`(없어도 됨), 그 뒤 글자 · 숫자 · `-` · `_` · `.`, 양 끝은 글자나 숫자 | 63 | `services/tool-server/argcheck.go:221-245`, `:635-648` |
| `labels`(값) | 비었거나 한정 이름의 이름 부분 | 63 | `services/tool-server/argcheck.go:226-230`, `:650-655` |
| `alert_labels`(키) | 글자나 `_`, 그 뒤 글자 · 숫자 · `_` | 128 | `services/tool-server/argcheck.go:233-236`, `:469` |
| `alert_labels`(값) | 인쇄 가능한 한 줄 | 200 | `services/tool-server/argcheck.go:237-239` |
| `output` | `json`, `yaml`, `wide`, `name`, 또는 `jsonpath=` · `jsonpath-as-json=` · `custom-columns=` · `go-template=` 뒤의 한 줄. 파일을 읽는 꼴은 거절 | — | `services/tool-server/argcheck.go:66-69`, `:657-667` |
| `action` | `restart`, `undo`, `pause`, `resume`, `status`, `history` 중 하나 | — | `services/tool-server/argcheck.go:64`, `:669-674` |
| `patch_type` | `json`, `merge`, `strategic` 중 하나 | — | `services/tool-server/argcheck.go:65`, `:676-681` |
| `timeout` | 숫자 뒤에 `ms`, `s`, `m`, `h` | — | `services/tool-server/argcheck.go:45`, `:683-688` |
| `since` | 숫자와 `s` · `m` · `h`로 된 상대 시간(`5s`, `1h30m`), 1초부터 7일까지 | 20 | `services/tool-server/argcheck.go:47`, `:254-263` |
| `field_selector` | 쉼표로 이은 `field=value`, `field==value`, `field!=value`. 필드는 점으로 이은 이름, 값은 공백 · 쉼표 없이 253 바이트까지. `k8s_get_events`에서는 이벤트 API가 고를 수 있는 필드만 | 512 | `services/tool-server/argcheck.go:361-390`, `:58-62`, `:691-702`, `handlers_read.go:281` |
| `kind`, `workload_kind` | 글자 하나, 그 뒤 글자와 숫자 | 63 | `services/tool-server/argcheck.go:51`, `:392-397` |
| `query` | 이름 조각, 또는 레이블의 `key=value`. 글자, 숫자, `. _ / -`. 2 바이트 이상 | 126 | `services/tool-server/argcheck.go:55`, `:399-404` |
| `resource` | 리소스 종류와, 있으면 점으로 이은 필드 경로 | 253 | `services/tool-server/argcheck.go:49`, `:406-411` |
| `api_version` | `v1` 또는 `group/v1`, 판 뒤에 `alpha` · `beta`와 숫자가 붙을 수 있음 | 253 | `services/tool-server/argcheck.go:50`, `:413-418` |
| `grep` | 인쇄 가능한 글자 | 200 | `services/tool-server/argcheck.go:422-427` |
| `promql`, `selector` | 인쇄 가능한 글자 | 2000 | `services/tool-server/argcheck.go:429-434` |
| `text`, `search` | 인쇄 가능한 글자 | 500 | `services/tool-server/argcheck.go:480-485` |
| `severity` | `critical`, `warning`, `info` 중 하나(대소문자 무관) | — | `services/tool-server/argcheck.go:487-493` |
| `what` | `list`, `get`, `values`, `manifest`, `notes`, `hooks`, `history`, `resources`, `images`, `diff`, `revision` 중 하나 | — | `services/tool-server/argcheck.go:104` |
| `view` | `summary` 또는 `results`. 타임라인 도구는 k8s-service가 그 보기를 내는 동안 `events`와 `changes`도 | — | `services/tool-server/argcheck.go:105`, `:189-200` |
| `section` | `manifest`, `values`, `notes`, `hooks` 중 하나 | — | `services/tool-server/argcheck.go:106` |
| `aggregate` | `namespace`, `controller` 중 하나 | — | `services/tool-server/argcheck.go:107` |
| `window` | `1h`, `6h`, `12h`, `24h`, `48h`, `7d`, `14d`, `30d` 중 하나 | — | `services/tool-server/argcheck.go:108` |
| `status`, `verb` | 소문자 낱말: 소문자 하나, 그 뒤 소문자 · 숫자 · `-` | 63 | `services/tool-server/argcheck.go:523-528` |
| `policy` | 글자, 숫자, `. _ / -`, 양 끝은 글자나 숫자 | 253 | `services/tool-server/argcheck.go:537-542` |
| `results`, `severities` | 쉼표로 이은 소문자 낱말 | 200 | `services/tool-server/argcheck.go:530-535` |
| `check` | 점으로 이은 소문자 낱말(`upgrade.removed-api.helm` 같은) | 63 | `services/tool-server/argcheck.go:516-521` |
| `group` | API 그룹: 소문자, 숫자, `-`, `.`, 양 끝은 글자나 숫자 | 253 | `services/tool-server/argcheck.go:544-549` |
| `jq` | 인쇄 가능한 글자, 줄바꿈과 탭은 됨 | 1000 | `services/tool-server/argcheck.go:560-565` |
| `columns` | 쉼표로 이은 `HEADER:.path` 짝 | 1000 | `services/tool-server/argcheck.go:554`, `:567-572` |
| `sort_by`, `group_by` | `.`로 시작하는 필드 경로(`.status.phase` 같은) | 200 | `services/tool-server/argcheck.go:555`, `:574-579` |
| `label_selector` | 인쇄 가능한 글자, `-`로 시작 안 함 | 500 | `services/tool-server/argcheck.go:583-588` |
| `audit_action` | 소문자 하나, 그 뒤 소문자 · 숫자 · `_ . * -` | 80 | `services/tool-server/argcheck.go:266`, `:313-318` |
| `actor_email`, `target_id`, `pattern`, `rule`, `job`, `alertname` | 인쇄 가능한 한 줄 | 200 | `services/tool-server/argcheck.go:321-333` |
| `cluster_id` | 인쇄 가능한 한 줄 | 128 | `services/tool-server/argcheck.go:321-333` |
| `alert_severity` | 인쇄 가능한 한 줄 | 50 | `services/tool-server/argcheck.go:321-333` |
| `policy_source` | 인쇄 가능한 한 줄 | 253 | `services/tool-server/argcheck.go:321-333` |
| `result` | `success`, `failure` 중 하나 | — | `services/tool-server/argcheck.go:130` |
| `since_time` | 숫자와 `m` · `h` · `d`로 된 1분~90일 구간, 또는 RFC 3339 시각 | 40 | `services/tool-server/argcheck.go:335-343`, `handlers_admin.go:40-59` |
| `until_time` | RFC 3339 시각 | — | `services/tool-server/argcheck.go:267`, `:345-350` |
| `rank_by` | `memory`, `cpu`, `ephemeral_storage` 중 하나 | — | `services/tool-server/argcheck.go:134` |
| `source` | `kubelet` 같은 서비스 이름, 또는 절대 파일 경로. 글자, 숫자, `_ . / -`, `..`은 절대 안 됨 | 120 | `services/tool-server/argcheck.go:268`, `:354-359` |
| `review_section` | `summary`, `users`, `cluster_roles`, `api_keys`, `access_requests`, `roles`, `history` 중 하나 | — | `services/tool-server/argcheck.go:138` |
| `usage_group` | `user`, `model`, `cluster` 중 하나 | — | `services/tool-server/argcheck.go:140` |
| `investigation_id`, `recording_id`, `alert_id` | 글자나 숫자 하나, 그 뒤 글자 · 숫자 · `. _ -` | 128 | `services/tool-server/argcheck.go:590-597` |
| `recording_kind` | `exec`, `node-shell` 중 하나 | — | `services/tool-server/argcheck.go:144` |
| `src`, `dst` | `<kind>/<namespace>/<name>`(kind는 pod, deployment, statefulset, daemonset, replicaset, job, cronjob, service 중 하나), 또는 IP 주소 | — | `services/tool-server/argcheck.go:269`, `:273-278` |
| `port` | 1부터 65535까지의 숫자, 또는 포트 이름(DNS-1123 레이블) | 63 | `services/tool-server/argcheck.go:270`, `:280-291` |
| `protocol` | `TCP`, `UDP`, `SCTP` 중 하나(대소문자 무관) | — | `services/tool-server/argcheck.go:305-311` |
| `verdict` | `FORWARDED`, `DROPPED`, `ERROR`, `AUDIT`, `REDIRECTED`, `TRACED`, `TRANSLATED` 가운데 하나 이상을 쉼표로(대소문자 무관) | — | `services/tool-server/argcheck.go:294-303` |
| `metric` | `data_transferred`, `retransmissions`, `timeouts` 중 하나 | — | `services/tool-server/argcheck.go:153` |
| `destination` | `cluster`, `aws`, `external` 중 하나 | — | `services/tool-server/argcheck.go:154` |
| `label` | Prometheus 레이블 이름: 글자나 `_`, 그 뒤 글자 · 숫자 · `_ . : -` | 128 | `services/tool-server/argcheck.go:471-478` |
| `rule_type` | `alert`, `record` 중 하나 | — | `services/tool-server/argcheck.go:159` |
| `health` | `up`, `down`, `unknown` 중 하나 | — | `services/tool-server/argcheck.go:160` |
| `logql` | 인쇄 가능한 글자 | 4096 | `services/tool-server/argcheck.go:436-441` |
| `traceql` | 인쇄 가능한 글자 | 4096 | `services/tool-server/argcheck.go:443-448` |
| `trace_id` | 16진 숫자 | 32 | `services/tool-server/argcheck.go:451`, `:455-460` |
| `scope` | `resource`, `span`, `intrinsic`, `event`, `link`, `instrumentation` 중 하나 | — | `services/tool-server/argcheck.go:167` |
| `tag` | 글자나 `_`, 그 뒤 글자 · 숫자 · `_ . : / -` | 200 | `services/tool-server/argcheck.go:452`, `:462-467` |
| `state` | `firing`, `silenced`, `inhibited`, `all` 중 하나 | — | `services/tool-server/argcheck.go:170` |
| `path` | 인쇄 가능한 글자로 된 절대 경로. 그 뒤 k8s-service가 로그 파일 무늬(5절)로 다시 봅니다 | 1024 | `services/tool-server/argcheck.go:599-604` |
| `event_type` | `Normal`, `Warning` 중 하나 | — | `services/tool-server/argcheck.go:179` |
| `sort` | `result`, `policy`, `namespace`, `name` 중 하나 | — | `services/tool-server/argcheck.go:182` |
| `dir` | `asc`, `desc` 중 하나 | — | `services/tool-server/argcheck.go:183` |
