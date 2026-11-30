[English](../security-audit.md) | **한국어**

# 보안·감사

## 로그인

비밀번호 로그인은 비밀번호 한 가지만 확인합니다.
Kubeast는 비밀번호 로그인에 두 번째 요소(일회용 코드, 패스키)를 제공하지 않습니다.
두 번째 요소가 필요하면 회사 ID 공급자([OIDC](oidc.md))로 로그인하게 하고 `auth.passwordLogin`을 `admin-only` 또는 `off`로 두세요([OIDC](oidc.md#2-공통-순서) 6단계).
공급자가 어떤 요소를 썼는지(`acr`, `amr`)는 Kubeast가 읽지 않으므로 공급자 정책이 정합니다.

로그인·토큰 갱신 응답 본문에는 토큰이 없습니다.
세션 토큰은 `HttpOnly` 쿠키로만 다닙니다.
스크립트와 CI는 API 키(아래)를 씁니다.
비밀번호로 로그인하는 스크립트는 그 대신 로그인 응답의 `Set-Cookie` 헤더에서 토큰을 읽을 수도 있습니다.
쿠키 이름은 `kubeast.token`이고, auth-service에 `AUTH_COOKIE_NAME`을 둔 설치에서는 그 값입니다.

## API 키 (자동화)

사람이 로그인하는 대신 스크립트나 CI가 쓰는 수명이 긴 자격 증명입니다.
Settings → API keys에서 이름, 만료(기본 30일, 상한은 차트 `auth.apiKeys.maxDays`), 클러스터, 역할 상한(기본 Read)을 정해 발급하면 키 값(`kbk_…`)이 한 번만 표시됩니다.
키로 API를 직접 부르지 않고, 짧은 액세스 토큰으로 교환해 씁니다.
토큰에는 발급자가 그 순간 가진 권한 중 키의 범위에 드는 권한만 담기므로 발급자보다 많은 일을 할 수 없습니다.
클러스터마다 토큰의 역할은 그 클러스터에서 발급자가 받은 역할입니다.
상한은 내장 역할을 낮추기만 하고 올리지 않습니다.
사용자 정의 역할은 이름을 그대로 두고 권한만 상한에 맞춰 줄입니다.
상한 이름을 그대로 받는 것은 모든 클러스터를 이미 가진 전역 관리자뿐입니다.
키로 받은 토큰으로는 계정을 관리할 수 없습니다.
키 발급·폐기, 비밀번호 변경, 접근 요청 취소는 로그인한 세션에서만 되며, 토큰으로 부르면 403을 받고 실패로 감사 로그에 남습니다.
접근 요청을 내는 것은 됩니다(MCP 도구 `request_access`). 결정은 관리자가 합니다.
AI 모델 관리도 안 됩니다. 전역 권한의 `admin.ai_models.*`가 필요한데, 키 토큰에는 소유자의 역할 이름과 상관없이 전역 권한이 담기지 않습니다.
키를 폐기하거나 키가 만료되면 다음 교환부터 거부되고, 그 키로 이미 받은 토큰도 서비스의 토큰 확인 주기(30초) 안에 거부됩니다.
관리자는 사용자 상세에서 다른 사람의 키를 폐기할 수 있지만, 발급은 본인만 할 수 있습니다.

```bash
TOKEN=$(curl -s -X POST https://console.example.com/api/v1/auth/token \
  -H "Authorization: Bearer $KUBEAST_API_KEY" | jq -r .access_token)     # expires_in 초 뒤 다시 교환
curl -s "https://console.example.com/api/v1/cluster/overview?cluster=prod" \
  -H "Authorization: Bearer $TOKEN" -H "X-Cluster-Name: prod"
```

`?cluster=`를 빼면 요청은 레지스트리의 기본 클러스터로 가고, 권한도 그 클러스터 기준으로 검사합니다.
기본 클러스터는 self 클러스터이며, 없으면 가장 먼저 등록한 클러스터입니다. 어느 클러스터인지는 `GET /api/v1/cluster/current`(`{"id": "…"}`)로 확인할 수 있습니다.

끄려면 `auth.apiKeys.enabled: false`로 설정하세요(컴포즈는 `API_KEYS_ENABLED`). 발급·폐기·교환은 감사 로그에 남습니다.

`GET /api/v1/auth/me`는 키 토큰에 그 키가 닿는 범위로 답합니다. 키의 클러스터·역할 상한·네임스페이스이며, 주인의 다른 권한은 말하지 않습니다.

## 로그인 제한과 세션

로그인에는 제한이 두 가지 있습니다. SSO 자체의 제한은 ID 공급자가 정합니다.

- 게이트웨이는 로그인 경로(`/api/v1/auth/` 아래 `login`, `register`, `oidc/login`, API 키 교환 `token`)에서 클라이언트 주소마다 초당 10번, 몰림 20번까지 받고, 넘으면 429로 답합니다. 게이트웨이 파드마다 따로 셉니다. Ingress나 로드 밸런서 뒤라면 그 주소를 `gateway.trustedProxies`에 적으세요. 적지 않으면 모든 클라이언트가 프록시의 주소 하나로 셈해집니다.
- 한 계정에 틀린 비밀번호가 다섯 번, 저마다 앞의 것에서 15분 안에 들어오면 그 계정의 비밀번호 로그인이 15분 동안 잠깁니다(auth-service의 `LOGIN_MAX_FAILURES`와 `LOGIN_LOCKOUT_MINUTES`, 차트에는 이 값이 없음). 잠긴 동안에는 맞는 비밀번호도 거절하고, 그동안의 시도는 잠금을 늘리지 않습니다. 잠긴 계정, 틀린 비밀번호, 없는 주소 모두 같은 401을 받고, 없는 주소도 같은 해시 시간을 씁니다. 감사 로그에는 까닭이 든 `user.login.failed`와 `user.login.locked`가 남습니다.
- 잠금은 15분이 지나면 저절로 풀립니다. 로그인에 성공하면 셈이 0이 되고, 관리자가 Admin → User Management에서 **잠금 해제**를 누르거나 비밀번호를 재설정하면 바로 풀립니다.

계정 주소를 아는 사람은 15분마다 틀린 비밀번호를 다섯 번 보내 그 계정의 비밀번호 로그인을 잠가 둘 수 있습니다. 그 사람은 잠겼는지 알 수 없고, 잠금은 그 계정의 SSO, API 키, 열린 세션에 닿지 않습니다. 이것이 문제라면 SSO가 동작한 뒤 `auth.passwordLogin`을 `"admin-only"`나 `"off"`로 두세요([SSO 설정](oidc.md)).

한 계정은 여러 브라우저에서 동시에 로그인할 수 있습니다. Kubeast는 그 수에 상한을 두지 않고, 새 로그인은 다른 로그인을 그대로 둡니다. 로그아웃은 그 로그인만 끝냅니다. 비밀번호를 바꾸거나 관리자가 그 계정의 역할이나 비밀번호를 바꾸면 그 계정의 로그인이 모두 끝납니다.

## 열린 연결

터미널, 실시간 로그, 실시간 목록은 열 때 인증합니다. 브라우저는 열린 연결에 새 토큰을 줄 수 없으므로 토큰 만료로 끝나지 않습니다.

- k8s-service가 30초마다 연결 뒤의 세션이 유효한지 묻습니다. 사용자의 `token_version`이 그대로인지, 사용자나 API 키가 있는지, 세션 절대 수명(`auth.sessionAbsoluteHours`)이 지나지 않았는지입니다.
- 유효하지 않으면 그 주기 안에 연결이 끝나고 까닭을 말합니다. 터미널은 까닭을 찍고 셸을 끊습니다. 실시간 로그는 까닭을 마지막 줄로 남깁니다. 실시간 목록은 브라우저에 더 새로운 세션이 없으면 로그인 화면으로 갑니다.
- 이렇게 끝난 터미널과 실시간 로그는 `k8s.session.end` 행을 남깁니다.
- 버전을 읽을 수 없으면(데이터베이스 장애) 연결은 5분 동안 유지된 뒤 끝나지만 로그인은 끝나지 않습니다. 실시간 목록은 스스로 다시 연결하고, 터미널은 다시 연결 단추를 보여 주고, 실시간 로그는 다시 열라고 알립니다.
- 버전을 읽을 수 없는 동안 들어온 새 요청(2초 안에 답이 오지 않은 읽기 포함, `docs/audit-log-plan.md` D4): auth-service는 그 2초 안에 503과 `Retry-After`로 거절합니다. 다른 서비스는 최근 5분 안에 읽은 버전으로 요청을 받고, 그보다 오래되면 503으로 거절합니다. 읽은 버전보다 오래된 토큰과 로그아웃한 것으로 본 로그인의 토큰은 계속 거절합니다. 확인하지 못한 토큰에 화면이 로그아웃으로 읽는 401로 답하는 서비스는 없습니다. 다만 ai-service의 MCP 끝점은 401로 답하므로, MCP 클라이언트는 데이터베이스 재시작을 잘못된 토큰으로 봅니다.
- 활동이 없는 세션도 위 조건이 맞는 동안 열린 연결을 유지합니다. 토큰 만료만으로 끝내면 실시간 로그가 `auth.tokenTTLMinutes`마다 끊기기 때문입니다.
- 사용자 정의 역할에서 권한을 빼면 그 역할을 가진 계정의 `token_version`이 바뀌어 열린 연결도 위 간격 안에 끝납니다. 권한을 더하거나 설명만 바꾸면 아무것도 끝나지 않습니다.

## 접근 권한 검토 (Access review)

"지금 누가 무엇을 할 수 있는가"를 한 장으로 뽑아 주기적으로 검토하고, 검토했다는 기록을 남기는 기능입니다(ISMS-P 2.5.6 접근권한 검토, NIST 800-53 AC-2(j)).
관리자 → Access review에서 섹션 5개를 표로 볼 수 있습니다.

| 섹션 | 내용 | 플래그 |
|---|---|---|
| 사용자 | 이메일·팀·전역 역할·인증 출처·생성일·**마지막 로그인**(`auth_users.last_login_at`, 로그인에 성공할 때마다 기록, 과거 값은 감사 로그에서 백필)·클러스터 역할/API 키/임시 권한 개수 | `global_admin`(전역 역할에 `*`나 `admin.*` 권한이 하나라도 있음 — 카드 "관리 권한 있는 계정", 이름은 저장된 서명 때문에 그대로) · `never_logged_in` · `dormant`(`dormantDays` 동안 로그인도 API 키 사용도 없음 — 휴면 잠금이 보는 활동: 마지막 로그인과 그 계정 키의 가장 최근 사용 중 늦은 것, 없으면 생성 시각) · `api_key_only`(`dormantDays` 안에 로그인은 없지만(또는 한 번도 없지만) 키를 쓴 계정 — 휴면 아님) · `lock_exempt`(휴면이지만 관리 권한이라 잠금이 건너뜀) · `locked` |
| 클러스터 역할 | 사용자별 클러스터·역할, 영구 부여인지 요청으로 받았는지, 만료와 만료 뒤 돌아갈 역할 | `temporary` · `admin_role` · `sensitive_access` |
| API 키 | 소유자·이름·접두어·클러스터·역할 상한·생성·만료·마지막 사용 시각 | `expired` · `expiring_30d` · `unused_30d` |
| 임시 권한 이력 | 마지막 검토 이후의 권한 요청: 신청자·클러스터·역할·기간·사유·승인자·결정·종료(최근 5,000건, 넘으면 탭이 전체 수를 알림) | — |
| 역할 | 이름·시스템 역할 여부·권한 목록·이 역할을 쓰는 사용자/바인딩 수 | `has_admin_permissions` · `sensitive_access` · `unused` |

- `sensitive_access`는 노드 셸·파드 exec·Secret 값에 닿는 역할을 표시합니다(`resource.node.shell`, `resource.pod.exec`, `resource.secret.reveal` 또는 이를 포함하는 와일드카드). 관리자 플래그는 이 권한을 세지 않습니다. 사용자 탭에는 없습니다. 전역 역할의 리소스 권한은 그 계정의 토큰에 담기지 않기 때문입니다.
- 탭마다 **CSV**로 내려받을 수 있습니다(UTF-8 BOM, 수식 주입 방지).
- 탭마다 다른 목록처럼 페이지를 나눕니다. 화면 높이에 맞춘 페이지에 들어가는 행만큼(또는 목록 아래 "페이지당 건수"에서 고른 25·50·100건) 보이고, 검색은 그 탭의 모든 행에서 찾습니다.
- 상단 카드에는 다음이 나옵니다.
  - 관리 권한 있는 계정(그중 전체 관리자 — 전역 역할에 `*`가 있어 모든 클러스터에 접근 — 수를 옆에), 휴면 계정, 한 번도 로그인 안 한 계정, 만료가 임박한 키, 활성 임시 권한의 수
  - API 키 탭의 수는 만료된 키까지 셉니다(만료 수를 옆에 표시). "활성 API 키" 카드는 만료 키를 뺍니다.
  - **마지막 검토·다음 기한**(`intervalDays` 뒤, 기한이 지나면 표시)
- 페이지 위쪽 **검토 완료** 버튼은 창을 열고, 그 창에서 그 시점의 보고서 전체를 메모와 함께 저장합니다(`access_reviews`, 보존 기간 `retention.reviewDays`, 기본 3년).
  지난 검토는 목록(탭과 같이 페이지를 나눔, 보관된 전체 수 표시)에서 열어 볼 수 있고, 당시의 CSV로 다시 내려받을 수 있습니다.
- 권한은 `admin.review.read` · `admin.review.export` · `admin.review.signoff`이고(시스템 Admin 역할에 포함), 감사 액션도 같은 이름입니다.
  이 기능의 쓰기 동작은 서명뿐이며, 권한 변경은 기존 화면에서 합니다.
- 끄려면 `auth.accessReview.enabled: false`로 설정하세요. 메뉴와 API가 사라집니다.
- 비용은 페이지를 열 때 조회 7번, 서명 1건당 스냅샷 수십 KB입니다.

## 휴면 계정 자동 잠금 (Dormant accounts)

위 보고서가 휴면 계정을 **보여 준다면**, 이 기능은 사람이 보지 않아도 휴면 계정을 **닫습니다**(ISMS-P 2.5.6 결함 사례 "6개월 이상 미접속 계정 활성", NIST 800-53 AC-2(3)).
`auth.dormantAccounts.enabled: true`이면 auth-service 안의 스위퍼가 `sweepHours`(24)마다 돌면서, `days`(90) 동안 **로그인도 API 키 교환도 없었던 계정**을 잠그고 그 계정의 세션을 회수합니다.
한 번도 쓰지 않은 계정은 생성일부터 셉니다.
잠긴 계정은 비밀번호 로그인, SSO, API 키 교환이 모두 거부됩니다. 응답은 일반 401이고, 사유는 감사 로그에 `reason: dormant`로 남습니다.
관리자가 Admin → User Management에서 **잠금 해제**를 눌러야 다시 들어올 수 있습니다.

- `exemptAdmins: true`(기본)이면 역할에 `*`나 `admin.*` 권한이 있는 계정은 잠그지 않습니다. 마지막 관리자까지 잠기면 아무도 잠금을 풀 수 없기 때문입니다.
  대신 이런 계정은 접근 권한 검토 보고서에 계속 `dormant`로 표시되고 `lock_exempt`가 붙습니다.
- Admin → User Management에서는 잠긴 계정에 "휴면 잠김"/"잠김" 배지와 **잠금 해제** 버튼이 붙습니다.
  관리자가 갖지 않은 전역 권한(`*`, `admin.*`)을 가진 계정의 잠금 해제는 거부됩니다. 클러스터별 부여는 보지 않습니다.
  상단에는 **휴면 계정 지금 점검** 버튼이 있습니다(스위퍼를 즉시 1회 실행, `admin.users.update`).
- 감사 액션은 `user.account.dormant_lock`(actor `system`) · `admin.dormant.sweep` · `admin.users.unlock`입니다.
- 끄면 스위퍼가 멈춰 더는 잠그지 않지만, 이미 잠긴 계정은 풀 때까지 잠긴 채로 남습니다.
  접근 권한 검토는 같은 활동(로그인·API 키 사용·생성)으로 휴면을 세지만 일수는 자기 `dormantDays`(표시 기준)를 써서 "60일부터 표시, 90일에 잠금"처럼 서로 다르게 둘 수 있습니다.

## 비밀번호 (Passwords)

비밀번호는 정할 때 검사합니다. 직접 가입(`auth.allowRegistration`), 관리자의 계정 만들기(창 · 파일), 자기 비밀번호 바꾸기입니다.
글자 종류 규칙은 없고, 아래는 거절합니다.

- `auth.passwordMinLength`(12, 8 아래로는 내려가지 않음)보다 짧거나 128자보다 긴 것. 글자는 Unicode code point로 셉니다. 한글 한 음절은 1, 이모지는 여럿일 수 있고(가족 이모지는 5), 따로 붙인 악센트 표시가 있는 글자는 2입니다.
  해시(PBKDF2-SHA256)에는 모든 바이트가 들어갑니다. bcrypt처럼 72바이트에서 자르지 않습니다.
- 계정 주소, 또는 주소의 `@` 앞부분.
- 흔한 비밀번호 목록에 있는 것(대소문자 무관). SecLists의 Pwdb 상위 100만 목록(MIT)에서 8~11자 상위 10,000개와 12자 이상 상위 10,000개입니다.
  출처 · 커밋 · 만드는 법은 `services/auth-service-go/internal/security/wordlists/README.md`에 있습니다.
  값 여섯은 비밀번호 전체가 그 값일 때 거절합니다: `123456789`, `1234567890`, `admin123`, `administrator`, `welcome1`, `kubernetes`.
- 아래 낱말을 어디에든 품은 것(대소문자 무관): `password`, `passw0rd`, `qwerty`, `12345678`, `letmein`, `iloveyou`, `changeme`.
- 이 제품의 낱말을 품은 것: `kubeast`, `auth-service`, `ai-service`, `k8s-service`, `session-service`, `tool-server`.
  대소문자, 글자 사이의 구분 기호, 글자 대신 쓰는 기호(`0` o, `1` · `!` i, `3` e, `4` · `@` a, `5` · `$` s, `7` t)도 같게 봅니다. 그래서 `Kube-4st`, `t00l $erver`도 거절합니다. `ai-service`는 바로 앞에 영문자가 없을 때만 거절하므로 `thai-service-9`는 쓸 수 있습니다.

거절 글은 어느 규칙인지 영어로 말합니다(`password is too common`, `password must not contain "kubeast"`). 관리자 창은 그 앞에 "비밀번호가 정책에 맞지 않습니다"를 붙입니다.
거절된 비밀번호는 `error` = `password_rule`인 실패 행 하나를 남깁니다. 비밀번호 · 길이 · 규칙 글은 남기지 않습니다. 관리자의 계정 만들기는 `reason: password`를 담은 `user.create`, 가입은 `user.register`, 자기 바꾸기는 `user.password.change`입니다.

검사하지 않는 것:

- 로그인. 규칙이 생기기 전에 정한 비밀번호는 그대로 로그인되고, 다음에 바꿀 때 규칙을 적용합니다.
- 관리자 재설정이 만드는 비밀번호(무작위 영문 · 숫자 16자).
- 첫 관리자 비밀번호 `DEFAULT_ADMIN_PASSWORD`는 거절하지 않습니다. 차트가 만들어 줍니다.
  `admin.password`로 직접 정한 값이 위 규칙에 걸리면 auth-service는 시작할 때, `reset-admin`은 돌 때 규칙에 맞지 않는다는 경고 한 줄을 남기고(어느 규칙이든 같은 줄) 그대로 진행합니다. 그 값으로 로그인한 뒤 바꾸세요. 첫 시작 뒤에는 관리자 계정이 아직 그 값으로 열릴 때만 남깁니다. 규칙 글은 값의 일부를 알려 줄 수 있어 값도 규칙도 로그에 남기지 않습니다.
- 공개된 침해 비밀번호 집합에 있는지(ASVS V6.2.12). 바깥 서비스나 큰 내려받기가 필요해 Kubeast는 하지 않습니다.

## 감사 싱크 (S3 · 웹훅 · 메일 · 파일)

감사 로그의 1차 저장소는 DB이고, 싱크는 그 행을 **밖으로 복사**합니다.
auth-service replica 하나가 싱크마다 "어디까지 보냈는지"(커서)를 DB에 기록하고 배치로 보냅니다.
그래서 싱크가 죽어도 요청은 막히지 않고, 싱크가 복구되면 이어서 보냅니다.
전달은 최소 1회 보장이므로 레코드의 `id`로 중복을 걸러 내세요. 싱크가 없으면 아무것도 달라지지 않습니다.

| 종류 | 용도 | 비밀(Secret 키) |
|---|---|---|
| `s3` | 장기 보관(S3·MinIO·GCS·R2). 시간별로 나눈 NDJSON gzip | `accessKeyId`·`secretAccessKey` — 없으면 IRSA(`serviceAccounts.authService.annotations`에 롤 지정) |
| `webhook` `json` | SIEM·n8n 같은 범용 수신처(HMAC 서명 `X-Kubeast-Signature` 선택) | `url`, `hmacSecret` |
| `webhook` `slack` · `teams` · `discord` | 채팅 알림. 칸의 글은 글자 그대로 채널에 갑니다. 대상 이름이나 오류 글이 링크·서식·멘션이 되지 않습니다 | `url` |
| `webhook` `telegram` | 채팅 알림(`chatId`) | `botToken` |
| `webhook` `pagerduty` | 온콜(Events v2, 이벤트당 1건) | `routingKey` |
| `email` | 메일(SMTP, STARTTLS/TLS) | `username`·`password` |
| `file` | PVC에 NDJSON으로 저장(`/var/lib/kubeast-audit`, `audit.fileSinkVolume`) | — |

`discord`는 2026-10-05에 실제 Discord 채널로 확인했습니다. 배치가 메시지로 도착했습니다. `teams`·`pagerduty`는 각 서비스가 공개한 페이로드 형식을 따르지만, 실제 서비스에서는 아직 시험하지 않았습니다.

`teams`의 `url`은 Teams Workflows 웹훅입니다. 템플릿 "Send webhook alerts to a channel"(또는 "Post to a channel when a webhook request is received")로 만든 흐름의 주소를 넣으세요. Microsoft는 2026-05에 Office 365 커넥터를 은퇴시켰으므로, 그것으로 만든 Incoming Webhook 주소는 더 이상 메시지를 받지 않습니다.

```yaml
audit:
  sinks:
    - name: archive                      # 장기 보관, 전체 이력
      type: s3
      s3: {bucket: kubeast-audit, prefix: audit/, region: ap-northeast-2}
    - name: slack-danger                 # 위험한 행동만 Slack으로
      type: webhook
      secret: kubeast-audit-slack        # kubectl create secret generic kubeast-audit-slack --from-literal=url=https://hooks.slack.com/...
      webhook: {format: slack}
      filter: {actions: ["k8s.*.delete", "k8s.pod.exec", "k8s.node.shell", "access.request.create", "admin.*"]}
retention:
  auditDays: 90                          # S3를 켰다면 DB는 화면·CSV에 필요한 기간만
```

- **필터**: 권한 패턴과 같은 와일드카드(`k8s.*.delete`, `admin.*`)와 `results: [failure]`를 쓸 수 있습니다. 필터가 없으면 전부 보냅니다.
- **시작점**: `s3`·`file`은 처음부터(기존 이력 전체), 나머지는 켠 시점부터 보냅니다. `startFrom`으로 바꿀 수 있습니다.
- **메시지 크기**: `teams` 카드는 24 KiB 아래로 보냅니다(Teams는 메시지 하나에 28 KB까지 받습니다). 카드가 그보다 커질 배치는 카드 여러 장으로 나눠 보내고, 그래도 긴 줄 하나는 1000자로 자릅니다. `pagerduty` 이벤트가 512000바이트(Events API v2 한도)를 넘으면 `custom_details`에서 그 행의 `before`·`after`를 빼고, 뺐다는 `note`를 붙여 보냅니다.
- **Teams**: `url`은 Teams 워크플로의 주소입니다(채널에서 Workflows → **Send webhook alerts to a channel**). 이 워크플로가 싱크가 보내는 Adaptive Card를 받습니다. Office 365 커넥터 주소(`*.webhook.office.com`)는 더 쓸 수 없습니다. Microsoft가 2026년 5월에 그 커넥터를 끝냈습니다.
- **PagerDuty**: 행 하나가 인시던트 하나입니다(`dedup_key` `kubeast-audit-<id>`, 그래서 다시 보낸 행은 같은 인시던트입니다). Kubeast는 인시던트를 닫지 않습니다. `filter`로 좁혀 쓰세요(예: `results: [failure]`, `actions: ["k8s.*.delete"]`).
- **서명**: `json`은 `hmacSecret`을 HMAC-SHA256 키로 배치마다 서명하며 32바이트보다 짧은 값으로도 서명하지만, 그때는 auth-service가 시작할 때 경고 로그(`audit sinks: the webhook hmacSecret is under 32 bytes`)를 남기므로 Secret과 받는 쪽에 32바이트 이상(`openssl rand -hex 32`)을 넣으세요.
- **Teams 보내는 간격**: `teams` 카드는 배치가 달라도 300 ms 이상 띄워 보냅니다. Teams는 1초에 요청이 네 번을 넘는 웹훅을 막고, 이 간격이면 카드 다섯 장이 1초 넘게 벌어져 도착합니다. `Retry-After`가 붙은 429를 받으면 싱크는 적어도 그 시간만큼 기다렸다가 다시 보냅니다(5분을 넘는 값은 5분으로 봅니다).
- **배치 중간의 거절**: `teams` 카드나 `slack`·`discord`·`telegram` 메시지 하나가 거절되면, 같은 배치에서 그 앞에 간 메시지는 다시 보내지 않고 다음 시도는 거절된 것부터 시작합니다. `pagerduty` 배치는 첫 이벤트부터 다시 보내며, dedup key가 PagerDuty의 사고를 두 번 열지 않게 합니다.
- **S3 Object Lock(WORM, ISMS-P 증적)**: 버킷을 Object Lock과 버전 관리를 켜서 만들고 **기본 보존**(compliance 또는 governance, 기간)을 거세요.
  - Kubeast는 객체마다 보존을 지정하지 않습니다.
  - IAM 권한은 싱크 prefix에 `s3:PutObject`와 `s3:GetObject`가 필요합니다. 앵커 **검증**은 `GetObject`로 digest를 다시 읽고(`<prefix>digests/*`), 잠긴 버킷이 다시 쓰기를 거절한 배치도 다시 읽어 봅니다(아래). `s3:GetObject`가 없으면 검증은 앵커마다 객체 확인을 실패로 표시하고 접근 오류를 보여 주며, 그런 배치는 계속 실패합니다.
  - compliance 모드에서는 보존 기간 동안 root도 지울 수 없습니다.
- **Google Cloud Storage·Cloudflare R2**는 S3 Object Lock을 받지 않습니다. 각자의 보존 기능을 쓰세요. GCS는 버킷 보존 정책(Bucket Lock으로 영구 고정), R2는 prefix에 거는 bucket lock 규칙입니다.
  - 이런 버킷은 객체 바꾸기를 거절합니다. GCS는 403(`retentionPolicyNotMet`), R2는 409로 답합니다. 쓰기가 됐는데 커서가 움직이지 않으면 배치를 다시 보내고, 그 배치는 같은 키로 갑니다. 그 두 번째 쓰기가 거절되면 Kubeast가 그 키를 다시 읽어, 객체가 같은 바이트면 보낸 것으로 칩니다. 다른 바이트이거나 읽지 못하면 그 전송은 실패로 남고 싱크는 멈춥니다.
  - `sse`는 비워 두세요. R2는 `x-amz-server-side-encryption` 머리를 거절하고, GCS는 그 머리 없이도 저장한 객체를 암호화합니다.
  - GCS: `endpoint: https://storage.googleapis.com`, 서비스 계정의 HMAC 키를 `accessKeyId`·`secretAccessKey`로 넣습니다. 이 주소에서만 Kubeast는 `Accept-Encoding`을 요청 서명에서 빼고 `x-id` 쿼리 파라미터를 지웁니다. GCS가 그래야 받습니다. 다른 주소로 가는 요청은 그대로입니다. `region`은 비워 두거나 `auto`로 둡니다.
  - R2: `endpoint: https://<계정 ID>.r2.cloudflarestorage.com`, `region: auto`(비워도 됩니다), R2 API 토큰의 S3 키를 넣습니다.
- **MinIO**: 커뮤니티판은 2025-10부터 소스로만 나오고(새 바이너리·컨테이너 이미지 없음) 저장소는 보관(archived)되었습니다. 마지막 릴리스 태그는 `RELEASE.2025-10-15T17-29-55Z`입니다. 릴리스 태그의 소스로 서버를 직접 빌드하거나(`go install github.com/minio/minio@<태그>`, 또는 저장소의 `Dockerfile`) 다른 S3 호환 저장소를 쓰세요. `endpoint`와 `forcePathStyle: true`를 넣습니다.
- **보존**: `retention.auditDays`가 지나도 **아직 싱크로 보내지 않은 행은 지우지 않습니다**.
  멈춘 싱크는 알람 `KubeastAuditSinkStalled`(메트릭 `kubeast_audit_sink_pending`·`_failures_total`·`_last_success_timestamp_seconds`)로 알 수 있습니다.
- **네트워크**: 443은 열려 있습니다. SMTP(587/465)나 클러스터 안 엔드포인트로 보내려면 `audit.sinkEgress`에 NetworkPolicy 규칙을 추가하세요.

로컬 kind에서는 `kind-deploy.sh`가 `deploy/kind/devtools.yaml`(S3 대용 versitygw + Object Lock 버킷, Mailpit, 웹훅 수신기)도 함께 올리고, dev 값이 싱크 3개를 그쪽으로 보냅니다.
메일 수신함은 `kubectl -n kubeast-devtools port-forward svc/mailpit 8025`로 엽니다.

## 감사 로그 무결성 (해시 체인 · S3 앵커)

감사 행을 나중에 고치거나 지웠는지 확인할 수 있게 합니다.
auth-service는 `audit.integrity.sealSeconds`(기본 10초)마다 새 행을 앞 행의 해시를 포함한 sha256으로 묶습니다(`chain_seq`·`prev_hash`·`row_hash`).
`audit.integrity.anchor.sink`에 S3 싱크 이름을 적으면 `anchor.hours`(정수 시간, 기본 24)마다 체인의 머리를 다이제스트 JSON으로 만들어 그 버킷의 `<prefix>digests/`에 씁니다.
Admin → 감사 로그 상단 띠에서 봉인 위치와 마지막 앵커를 보고, **검증**(기본은 마지막 앵커부터, 싱크 객체 대조 포함)과 **지금 앵커** 버튼을 누를 수 있습니다.
두 동작 모두 감사 행(`admin.audit.verify`·`admin.audit.anchor`)으로 남고, 주기 앵커는 `audit.chain.anchor`(actor `system`)로 남습니다.

```yaml
audit:
  sinks:
    - name: archive
      type: s3
      s3: {bucket: kubeast-audit, prefix: audit/, region: ap-northeast-2}
  integrity:
    enabled: true        # 기본값: 체인만(의존성 없음)
    sealSeconds: 10
    anchor:
      sink: archive      # 위 s3 싱크의 이름. 비우면 앵커 없음
      hours: 24
```

- **신뢰 근거는 버킷의 Object Lock**입니다. DB와 S3를 둘 다 고칠 수 있는 사람은 앵커도 다시 쓸 수 있으니, 다이제스트가 놓이는 버킷에 기본 보존을 거세요. 다이제스트에는 서명이 없습니다.
- **독립 검증**: Kubeast 없이 psql로 같은 식을 다시 계산할 수 있습니다(`services/auth-service-go/internal/auditchain`의 `CanonSQL`, [docs/ko/audit-log-plan.md](audit-log-plan.md) §7).
- **한계**: 체인만으로는 남아 있는 행이 서로 이어지는지만 알 수 있습니다.
  - 봉인되기 전 구간(≤ `sealSeconds`)에 지워진 행은 잡지 못합니다.
  - 마지막 앵커 뒤에 봉인된 행을 체인 끝에서 잘라 내면(최대 `anchor.hours`) 잡지 못합니다. 남은 것은 더 짧지만 온전한 체인이고, 잘라 낸 뒤에 만든 앵커도 이를 잡지 못합니다.
  - 앵커 싱크가 없는 설치(기본값)에서는 DB에 쓸 수 있는 사람이 체인 전체를 다시 계산할 수 있고, DB 밖에 대조할 것이 없습니다.
  - 줄이려면 앵커 싱크를 켜고 `anchor.hours`를 줄인 뒤, stdout 미러나 싱크 사본처럼 DB 밖으로 나간 행과 대조하세요.
  - 기능을 껐다가 다시 켠 구간은 검증 결과에 앵커 없음으로 나타납니다.
  - 보존(`retention.auditDays`)은 체인의 앞부분만 지웁니다.
- 메트릭 `kubeast_audit_chain_sealed_seq` · `kubeast_audit_chain_unsealed_rows` · `kubeast_audit_anchor_last_timestamp_seconds`.

로컬 kind에서는 dev 값에 따라 `dev-s3` 스탠드인에 앵커를 씁니다(`e2e/tests/audit-integrity.spec.ts`).

## 세션 기록 (exec · 노드 셸)

켜면(`sessionRecording.enabled`, 기본 off) Pod exec와 노드 셸 터미널에 **찍힌 출력**, 즉 사용자가 본 화면을 asciicast v2로 녹화합니다.
입력한 명령은 에코로 화면에 찍히므로 남고, 에코되지 않는 비밀번호 입력은 남지 않습니다.
세션을 열면 터미널에 "This session is recorded"(한국어 화면이면 "이 세션은 녹화됩니다") 한 줄이 먼저 찍히고, 이 줄은 녹화에도 그대로 남습니다.
감사 행(`k8s.pod.exec`·`k8s.node.shell`)에는 `recording_id`가 붙습니다.
AI 도구로 한 exec는 터미널이 아니라 명령 하나와 그 결과이므로 녹화가 없습니다. 가린 명령은 `k8s.pod.exec` 행과 `ai.tool.execute` 또는 `ai.mcp.call`에 남습니다. 터미널의 명령도 행에는 같은 규칙으로 가려 남습니다.

- **저장**: k8s-service가 로컬 볼륨에 쓰고, 세션 중에도 `chunkSeconds`(기본 30초)마다 조각을 올립니다.
  그래서 k8s-service 파드가 사라져도 마지막 조각 간격만큼만 잃습니다. 저장소는 다음 중에서 고릅니다.
  - `s3`(운영 권장, 감사 S3 싱크와 같은 필드)
    - S3 키는 파일로 마운트되므로 k8s-service의 IRSA 신원을 건드리지 않습니다.
    - Google Cloud Storage(`endpoint: https://storage.googleapis.com`)에는 감사 S3 싱크처럼 `Accept-Encoding`을 요청 서명에서 빼고 `x-id`를 지워 서명합니다. 다른 주소로 가는 요청은 그대로입니다.
  - `database`(세션당 1 MiB, S3가 없는 작은 설치)
  - `file`(PVC)
- **끊긴 세션**: k8s-service 쪽 사정으로 끊긴 세션은 `interrupted`로 남습니다.
  - 정상 종료(롤아웃·드레인)나 컨테이너 재시작 때는 남은 출력까지 모두 올립니다.
  - 파드가 통째로 사라지면 그 전에 올린 조각만 남습니다. 그 파드가 녹화를 쥐고 있다고 마지막으로 알린 뒤 1분~1분 30초 안에 다른 k8s-service가 그 녹화를 `interrupted`로 닫습니다.
  - 롤아웃 중에는 옛 파드가 녹화하는 동안 새 파드가 뜹니다. 새 파드는 그 녹화를 옛 파드에 맡겨 둡니다.
  - 목록에 보이는 크기는 실제로 올라간 크기이고, 올라간 조각이 없으면 재생 버튼이 꺼집니다.
- **터미널이 끊길 때**: 브라우저 탭을 닫거나 네트워크가 끊겨 터미널이 `exit` 없이 사라지면, k8s-service가 셸에 Ctrl-C·Ctrl-D를 보내 셸을 끝냅니다.
  컨테이너 런타임은 끊긴 exec의 프로세스를 정리하지 않기 때문입니다. 편집기처럼 이 입력을 무시하는 프로그램이 포그라운드에 떠 있으면 프로세스가 남을 수 있습니다.
- **실패**
  - 로컬 볼륨에 쓰지 못해 녹화를 시작할 수 없으면 세션을 거부합니다(`required: true`).
  - 저장소 업로드가 실패하거나 조각 하나가 30초 안에 끝나지 않아도 세션은 계속됩니다. 업로드는 재시도하고, 문제는 알람 `KubeastSessionRecordingUploadStalled`로 드러납니다.
  - 세션당 `maxBytes`(기본 64 MiB, `database` 저장소는 1 MiB)를 넘으면 녹화만 멈춥니다. 세션은 계속되고 터미널에 알리지 않으므로 그 뒤의 출력은 녹화되지 않습니다. 녹화 끝에 그렇다는 표시가 남고 목록에 ✂가 보입니다. 감사 로그의 시작·실패 행은 그대로입니다. `required`는 녹화 시작에만 해당합니다.
- **다시보기**: Admin → Session recordings(권한 `admin.sessions.read`)에서 재생하거나 `.cast`·텍스트 사본을 내려받을 수 있고, Audit Logs의 exec 행에서도 재생할 수 있습니다.
  녹화를 열 때마다 `admin.session.read`가 감사 로그에 남습니다.
  이 권한은 다른 관리 권한과 달리, 받은 권한이 없는 클러스터까지 모든 클러스터의 녹화에 닿습니다. 감사 담당의 일이 클러스터를 넘기 때문입니다. 녹화에는 터미널에 찍힌 내용이 그대로 있고 Secret 값도 있을 수 있으니, 그 클러스터들에 접근을 주듯 주세요.
  목록은 한 쪽씩 옵니다(`GET /api/v1/cluster/recordings`, `limit`·`offset`). 그 답의 `X-Kubeast-Total` 헤더가 거른 조건에 맞는 녹화 수이고, 목록 꼬리표와 AI 도구 `session_recordings`가 이 수를 보여 줍니다.
- **재생기와 CSP**: 재생기(asciinema-player)는 터미널을 WebAssembly로 돌립니다.
  그래서 게이트웨이가 보내는 CSP의 `script-src`에는 `'unsafe-eval'`이 아닌 `'wasm-unsafe-eval'`이 들어 있습니다(`helm/kubeast/files/nginx.conf`).
  앞단의 Ingress나 프록시가 CSP 헤더를 덮어쓴다면 같은 값을 허용해야 재생됩니다. 이 값이 빠지면 재생기가 ▶ 버튼과 `--:--`에서 멈춥니다.
- **보존**: 원격 객체는 버킷 수명주기와 Object Lock에 맡기고, 목록 행은 `retention.auditDays`를 따릅니다.

```yaml
sessionRecording:
  enabled: true
  s3: {bucket: kubeast-sessions, prefix: sessions/, region: ap-northeast-2}   # k8s-service 롤에 s3:PutObject·GetObject
```

## 가린 Helm values가 숨기지 못하는 것

`resource.secret.reveal`이 없으면 릴리스의 values는 가려져 보이고, 업그레이드 미리보기는 숨긴 값 자리에 쓴 값이 맞았는지 말하지 않습니다. 그래도 차트가 그 값으로 렌더한 것이 값을 내줄 수 있습니다.

- 숨긴 값의 체크섬을 렌더하는 차트(`checksum/secret: {{ .Values.adminPassword | sha256sum }}`, 값이 바뀌면 Deployment를 다시 띄우는 흔한 방법)는 그 해시를 Deployment에 남깁니다. Deployment나 릴리스 매니페스트를 읽는 사람이 해시를 보고 추측 값을 맞춰 볼 수 있습니다. 미리보기에서도 맞는 값과 틀린 값이 그 줄에서 다릅니다.
- 차트가 그 값으로 Secret이 아닌 것에 렌더하는 다른 값도 마찬가지입니다.

Kubeast는 이 줄을 숨기지 않습니다. 해시는 클러스터의 객체에도 그대로 있어 읽을 수 있는 사람이 볼 수 있고, 미리보기에서 숨기면 롤아웃이 일어난다는 것까지 가려집니다. 이런 값은 차트가 참조하는 Secret(`existingSecret`)에 두고 체크섬은 값이 아닌 것으로 만드세요. 그럴 수 없으면, 추측 값을 맞춰 보면 안 되는 사람에게 그 릴리스의 Helm 수정 권한을 주지 마세요.

## 클러스터 감사 로그에서 AI 도구 호출 찾기

AI 도구 호출마다 클러스터가 그 호출을 누구로 봤는지와 그 호출이 보낸 클러스터 요청이 남습니다. 채팅 도구 블록의 🔐 줄과 "🧾 Cluster requests", 그 호출 감사 행의 `after.access`와 `after.requests`입니다.

쓰기 도구의 인자는 호출에 필요한 동안만 원문입니다. 서버가 저장하는 답과, 화면이 멈춘 답을 저장할 때 쓰는 스트림에는 필드가 같은 가린 사본이 담기므로 도구 블록은 무엇을 시켰는지 그대로 보여 줍니다. 승인 행은 기다리는 카드를 위해 원문을 갖고, 호출이 실행·거절·만료되거나 실행 도중 ai-service가 멈춰 중단으로 끝나면(`ai.tool.interrupt`, 종료가 실행을 끊으면 그 ai-service가 바로 끝내고, 아니면 승인 10분이 지난 뒤 처음 들여다본 ai-service가 끝냄. 들여다보는 때는 새 승인 카드, 카드 열기, 프로세스의 첫 데이터베이스 사용이고, 그때까지 승인 행은 원문을 가짐) 같은 사본으로 바뀝니다. 안전하게 읽을 수 없는 값은 필드만 남고 값은 남지 않습니다.

- Kubeast는 도구 호출의 요청마다 자기만의 `Audit-ID` 헤더를 붙여 보냅니다. 값은 `kubeast-`와 16진수 32자입니다.
- API 서버는 그 값을 감사 이벤트의 `auditID`로 쓰고 응답에 돌려줍니다. 요청 옆 ✓는 돌려받았다는 뜻입니다.
- API 서버가 kubelet으로 넘기는 요청(exec·attach·port-forward)은 응답에 이 값이 없을 수 있습니다. 이런 요청은 "not echoed"로 표시되고, 클러스터 감사 로그에는 같은 ID로 남습니다.
- 클러스터 감사 로그에서 호출을 찾으려면 그 ID로 검색합니다.
  - `auditID`는 Kubeast가 보여 준 ID입니다.
  - `user`는 Kubeast 자체 자격 증명입니다.
  - `impersonatedUser`는 그 사람이고, 알림 조사면 `kubeast:investigator`입니다. 그 그룹은 Kubeast가 보여 준 그룹에 API 서버가 모든 impersonation 사용자에게 붙이는 `system:authenticated`가 더해진 것입니다.
  - `auth.impersonation.sharedReadChecks`를 켜도 도구 호출의 접근 확인은 그 사람으로 묻습니다. 그 설정이 나눠 쓰는 화면의 읽기 확인은 사람이 아니라 `kubeast:group-check:<시작마다 만든 꼬리>`와 그 사람의 그룹으로 로그에 남습니다([클러스터 요구 사항](cluster-requirements.md) §1).
- 이런 로그는 API 서버 감사가 켜져 있어야 남습니다.
  - kubeadm·직접 운영 클러스터: kube-apiserver의 `--audit-policy-file`과 `--audit-log-path`.
  - Amazon EKS: 컨트롤 플레인 로깅의 `audit` 로그 유형, CloudWatch Logs `/aws/eks/<cluster>/cluster`.
  - GKE·AKS: 각 서비스의 감사 로그 설정.
- Kubeast가 자기 캐시로 답한 경우는 "answered from Kubeast's own store"로 나옵니다. 클러스터에 보낸 요청이 없으므로 클러스터 로그에도 남지 않습니다.
- kubectl을 쓰는 도구는 클러스터에 직접 붙지 않습니다. kubectl은 실행 한 번짜리 kubeconfig를 받는데, 그 주소는 tool-server 안의 중계입니다(루프백 전용, 시작할 때 만든 인증서로 TLS, 그 실행에만 쓰는 토큰).
  - 중계는 kubectl이 보낸 신원(`Authorization`·`Impersonate-*`·`Audit-ID`)을 지웁니다.
  - 요청마다 클러스터 자격 증명, 그 사람의 impersonation, 새 `Audit-ID`를 붙여 보내고 목록에 남깁니다.
  - exec·attach·port-forward·로그 스트림도 같은 중계를 거칩니다. 업그레이드된 연결(exec)은 끝날 때 상태 101로 남습니다.
  - kubectl 자체의 탐색 요청(`/api`·`/apis`·`/openapi`)은 중계를 거치지만 목록에는 넣지 않습니다.
  - tool-server에 `TOOL_SERVER_KUBECTL_PROXY=false`를 주면 kubectl이 `--as`로 클러스터에 바로 붙고, 목록은 없습니다. 그러면 요청을 읽는 곳이 없으므로 [Kubeast 자체 Namespace와 노드 셸의 Namespace](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)는 kubectl 인자로 판단하고(`pods,secrets`처럼 쉼표로 적은 종류는 하나씩), Kubeast가 도는 클러스터에서 모든 Namespace의 Secret 목록은 전역 관리자가 아니면 거절합니다.
  - 변수를 그대로 두어 켜져야 할 중계가 시작에 실패하면, 직접 붙지 않고 tool-server를 다시 시작할 때까지 kubectl 도구가 그 까닭과 함께 거절됩니다. 다른 도구와 화면은 그대로입니다.
  - 두 길 모두 Namespace를 적지 않은 호출은 `default`에서 동작합니다. kubectl이 읽는 kubeconfig의 context에 `kubectl config set-context --namespace`처럼 적어 두고, 등록한 kubeconfig가 적은 Namespace는 쓰지 않습니다. 적지 않으면 tool-server 파드 안의 kubectl은 파드 자신의 Namespace를 씁니다.

## 게이트웨이 응답 헤더

게이트웨이(`helm/kubeast/files/nginx.conf`)는 콘솔 페이지, 콘솔 파일, API 답 모두에 다음 헤더를 보냅니다.

- `Content-Security-Policy`: 스크립트는 콘솔 자기 파일에서만 읽고(세션 기록 플레이어용 `'wasm-unsafe-eval'` 포함), 다른 사이트가 콘솔을 프레임에 넣지 못하며(`frame-ancestors 'none'`), `<base>` 요소(`base-uri 'none'`)와 플러그인(`object-src 'none'`)을 막습니다. 채팅 답의 HTML을 거르는 필터가 무언가를 놓쳐도 스크립트는 돌지 않습니다(ASVS 5.0 V3.4.3).
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`: 브라우저는 답을 그 답이 밝힌 type으로만 읽고, 콘솔을 다른 사이트의 프레임에 보이지 않습니다.
- `Referrer-Policy: same-origin`: 콘솔에서 연 다른 사이트(YAML 편집기의 링크, 로그인 때의 IdP)는 콘솔 주소를 받지 않습니다. 콘솔로 가는 요청은 전체 주소를 그대로 보냅니다. ASVS 5.0 V3.4.5는 내부 콘솔의 호스트 이름도 지킬 값으로 봅니다.
- `Strict-Transport-Security`(2년, 하위 도메인 포함): HTTPS로 콘솔에 한 번 닿은 브라우저는 그 뒤 HTTPS만 씁니다.
- `/api/` 아래 모든 답에 `Cache-Control: no-store`: 브라우저나 프록시가 API 답(Secret 값 포함)을 저장하지 않습니다(ASVS 5.0 V14.3.2). 콘솔 파일은 자기 캐시 설정을 그대로 씁니다. 이벤트 스트림은(MCP 클라이언트가 여는 것도) 서비스가 직접 `no-store`를 보냅니다.

게이트웨이는 서비스가 보내지 않은 답에만 `Cache-Control`과 `nosniff`를 붙이므로 둘 다 한 줄씩만 나갑니다. 서비스는 본문의 type도 밝힙니다. 이벤트 스트림은 `text/event-stream; charset=utf-8`, 거절 답은 `application/json`입니다(ASVS 5.0 V4.1.1).

이 값들은 차트 값이 아니라 `nginx.conf`에 고정돼 있습니다. Docker Compose가 같은 파일을 템플릿 없이 그대로 쓰므로, 차트 값으로 열면 두 설치 방식이 갈라집니다. 게이트웨이 앞의 Ingress나 프록시가 이 헤더를 바꾸거나 지우면 브라우저가 받는 값도 바뀌므로 그곳에서도 같은 값을 두세요(CSP는 위 "세션 기록" 절에도 있습니다).
