[English](../security-audit.md) | **한국어**

# 보안·감사

## 로그인

비밀번호 로그인은 비밀번호 한 가지만 확인합니다.
Kubeast는 비밀번호 로그인에 두 번째 요소(일회용 코드, 패스키)를 제공하지 않습니다.
두 번째 요소가 필요하면 회사 ID 공급자([OIDC](oidc.md))로 로그인하게 하고 `auth.passwordLogin`을 `admin-only` 또는 `off`로 두세요([OIDC](oidc.md#2-공통-순서) 6단계).
인증 요소는 공급자 정책으로 정하세요. Kubeast는 `acr`, `amr`를 읽어 공급자가 사용한 요소를 확인하지 않습니다.

로그인하거나 토큰을 갱신할 때 응답 본문에는 토큰이 없습니다.
세션 토큰은 `HttpOnly` 쿠키로만 주고받습니다.
스크립트와 CI에서는 아래의 API 키를 사용하세요.
비밀번호로 로그인하는 스크립트라면 로그인 응답의 `Set-Cookie` 헤더에서 토큰을 읽어도 됩니다.
`auth.cookieSecure: true`(기본값)이면 쿠키 이름은 `__Host-kubeast.token`이고, `false`이면 `kubeast.token`입니다.

### 세션 쿠키 이름

브라우저는 `__Host-` 쿠키를 Secure이고 `Path=/`이며 `Domain`이 없을 때만 저장합니다. 그래서 같은 사이트의 다른 호스트 페이지가 이 쿠키를 만들거나 덮어쓸 수 없습니다. SSO 상태 쿠키에도 같은 앞말이 붙습니다(`__Host-kubeast.oidc`).

- 업그레이드 전에 로그인한 브라우저를 위해 `kubeast.token`도 읽지만, 업그레이드 전에 발급한 토큰만 받습니다. 그 뒤에 발급한 토큰은 이 이름으로 오면 거절합니다.
- API 키로 바꾼 토큰, 알림 조사관의 토큰, MCP OAuth 토큰은 `Authorization` 헤더로만 받고 쿠키로는 받지 않습니다.
- `auth.cookieSecure: false`(plain http)이면 앞말이 없고, 같은 사이트의 다른 호스트가 쿠키를 심는 것을 막지 못합니다.
- compose나 직접 만든 배포에서는 `AUTH_COOKIE_NAME`으로 이름을 바꿉니다. 쿠키를 읽는 auth, k8s, session, dashboards, ai 다섯 서비스에 같은 값을 넣으세요. `__Host-`나 `__Secure-`로 시작하는 이름은 Secure 쿠키에서만 되고, 아니면 auth-service가 시작하지 않습니다. `__Secure-`는 다른 호스트가 쿠키를 심는 것을 막지 못합니다. Helm 차트에는 이 이름을 바꾸는 값이 없습니다.

차트의 `admin` 계정은 `admin.enabled: false`로 끌 수 있습니다([설정](configuration.md#기본-admin-끄기)). 끄기 전에 다른 관리자를 만들어 그 계정으로 로그인해 보세요. 꺼진 동안 Kubeast는 로그인할 수 있고 모든 권한(`*`)을 가진 다른 관리자가 없어지는 변경을 거절합니다. 계정을 끄는 순간에는 확인하지 않으며, ID 공급자가 그 사람을 지웠거나 막았는지도 알 수 없습니다.

### 본인 다시 확인

API 키를 만들거나 MCP 클라이언트를 허락할 때, 그리고 남의 계정에 들어갈 길을 열거나 관리 권한이 옮겨 가는 관리자 일([설정](configuration.md#본인-다시-확인))을 할 때는 본인임을 최근에 증명했어야 합니다(`auth.recentSignInMinutes`, 기본 15분). 로그인, 비밀번호 확인(`POST /api/v1/auth/confirm`), ID 공급자 확인이 증명입니다. 사람이 답하지 않아도 나가는 요청을 막는 것이며, 다음은 막지 못합니다.

- 화면 안에서 도는 악성 스크립트는 사람이 넣는 확인 비밀번호를 읽을 수 있습니다.
- 비밀번호 확인은 ASVS 7.2.4를 채우지 않습니다. 앞의 토큰을 끝내지 않습니다. 그 토큰은 자기 수명까지 살고, 베껴 둔 쿠키는 절대 세션 시간까지 갱신됩니다. 끝내면 확인할 때마다 열린 터미널과 로그가 끊기고, 베낀 쿠키는 확인으로 얻는 것이 없습니다.
- 훔친 쿠키는 본인과 같은 로그인의 틀린 횟수를 씁니다. 본인이 맞게 확인할 때마다 처음부터 셉니다.
- 한 로그인에서 확인을 여러 개 동시에 보내면 비밀번호가 맞아도 그 로그인이 끝날 수 있습니다. 화면은 하나씩 보냅니다.
- `auth_time`을 안 주거나 `max_age`로 물을 때만 주는 공급자에서는, 공급자가 본인을 다시 확인했는지 살아 있는 세션으로 지나가게 했는지 Kubeast가 알 수 없습니다. 공급자가 늘 주게 하세요(Keycloak은 `basic` 스코프, Entra ID는 선택 클레임).
- Google에서는 계정을 고르면 지나갑니다. 비밀번호를 묻지 않습니다.
- http 설치에서는 다른 호스트가 쿠키를 심는 것을 막지 못합니다.
- Kubeast가 도는 클러스터를 Kubeast에 등록한 설치에서 전역 관리자는 서명 키가 있는 Secret을 읽을 수 있고, 그 키로 어떤 계정의 토큰이든 만들 수 있습니다. 읽은 것은 `k8s.secret.reveal`로 남습니다.

## API 키 (자동화)

스크립트나 CI가 사용자 로그인 없이 인증하려면 수명이 긴 API 키를 사용하세요.
Settings → API keys에서 이름, 만료 기간(기본 30일, 상한은 차트 `auth.apiKeys.maxDays`), 클러스터, 역할 상한(기본 Read)을 정해 키를 발급하세요. 키 값(`kbk_…`)은 발급할 때 한 번만 보입니다.
키로 API를 직접 부르지 않고, 짧은 액세스 토큰으로 교환해 씁니다.
토큰에 담기는 권한은 교환 시점에 발급자가 보유한 권한과 키에 허용한 범위의 교집합입니다.
클러스터별 역할은 발급자가 각 클러스터에서 받은 역할을 기준으로 정합니다.
키의 상한은 내장 역할을 낮출 수만 있습니다.
사용자 정의 역할은 이름을 유지하고 권한 범위만 상한에 맞춥니다.
이미 모든 클러스터에 접근할 수 있는 전역 관리자에게만 상한 이름을 역할 이름으로 그대로 부여합니다.
키로 받은 토큰으로는 계정을 관리할 수 없습니다.
키를 발급하거나 폐기할 때, 비밀번호를 바꾸거나 접근 요청을 취소할 때는 로그인한 세션이 필요합니다. 키 토큰으로 요청하면 403을 받고 감사 로그에 실패로 남습니다.
접근 요청은 MCP 도구 `request_access`로 제출할 수 있고 결정은 관리자가 합니다.
AI 모델 관리도 안 됩니다. 전역 권한의 `admin.ai_models.*`가 필요한데, 키 토큰에는 소유자의 역할 이름과 상관없이 전역 권한이 담기지 않습니다.

`admin.ai_models.*`는 ai-service의 API 키(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `KUBEAST_AI_KEY_*`)를 원하는 공개 주소로 보낼 수 있는 권한이기도 합니다. 연결 시험과 모델 목록은 요청에 담긴 키 변수 이름과 `base_url`을 저장 없이 사용합니다. 이 키를 맡겨도 되는 사람에게만 주세요.

키가 만료되거나 폐기되면 다음 교환 요청부터 거절합니다. 이미 교환한 토큰도 서비스의 토큰 확인 주기인 30초 안에 거절합니다.
관리자는 사용자 상세에서 다른 사람의 키를 폐기할 수 있지만, 발급은 본인만 할 수 있습니다.

```bash
TOKEN=$(curl -s -X POST https://console.example.com/api/v1/auth/token \
  -H "Authorization: Bearer $KUBEAST_API_KEY" | jq -r .access_token)     # expires_in 초 뒤 다시 교환
curl -s "https://console.example.com/api/v1/cluster/overview?cluster=prod" \
  -H "Authorization: Bearer $TOKEN" -H "X-Cluster-Name: prod"
```

`?cluster=`를 생략하면 레지스트리의 기본 클러스터에서 요청을 처리하고 권한을 확인합니다.
기본 클러스터는 self 클러스터이며, 없으면 가장 먼저 등록한 클러스터입니다. 어느 클러스터인지는 `GET /api/v1/cluster/current`(`{"id": "…"}`)로 확인할 수 있습니다.

API 키를 끄려면 `auth.apiKeys.enabled: false`로 설정하세요(컴포즈는 `API_KEYS_ENABLED`). 키 발급, 폐기, 교환은 감사 로그에 남습니다.

키 토큰으로 `GET /api/v1/auth/me`를 호출하면 키가 접근할 수 있는 클러스터와 네임스페이스, 역할 상한만 응답에 나옵니다. 키 소유자의 다른 권한은 표시하지 않습니다.

## 로그인 제한과 세션

로그인에는 제한이 두 가지 있습니다. SSO 자체의 제한은 ID 공급자가 정합니다.

- 게이트웨이의 로그인 경로(`/api/v1/auth/` 아래 `login`, `register`, `oidc/login`, API 키 교환 `token`)는 클라이언트 주소별로 초당 10건, 일시적으로 몰릴 때는 20건까지 허용합니다. 한도를 넘으면 429를 반환하며 게이트웨이 파드별로 집계합니다. Ingress나 로드 밸런서 뒤에 설치했다면 프록시 주소를 `gateway.trustedProxies`에 등록하세요. 생략하면 모든 클라이언트의 요청을 프록시 주소 하나로 집계합니다.
- 한 계정에서 비밀번호를 다섯 번 틀리고 각 실패 사이의 간격이 15분 이내이면 비밀번호 로그인을 15분간 잠급니다. auth-service의 `LOGIN_MAX_FAILURES`와 `LOGIN_LOCKOUT_MINUTES`가 기준이며 차트에서는 설정할 수 없습니다. 잠긴 동안 올바른 비밀번호를 입력해도 거절하며 재시도로 잠금 시간이 늘어나지는 않습니다. 잠긴 계정, 비밀번호 불일치, 존재하지 않는 주소에는 모두 401을 반환합니다. 주소가 없어도 같은 시간이 걸리도록 해시를 계산합니다. 사유는 감사 로그의 `user.login.failed`와 `user.login.locked`에 남습니다.
- 잠금은 15분 뒤 자동으로 풀리며 로그인에 성공하면 실패 횟수는 0으로 돌아갑니다. 관리자는 Admin → User Management에서 **잠금 해제**를 누르거나 비밀번호를 재설정해 바로 잠금을 풀 수 있습니다.
- 로그인한 사람에게 현재 비밀번호를 묻는 자리(비밀번호 변경)는 그 로그인에서 다섯 번까지 받습니다. 다섯 번째가 틀리면 그 로그인이 끝납니다. 한 계정에서는 로그인을 모두 합쳐 24시간에 20번까지 틀릴 수 있고, 넘으면 24시간이 끝날 때까지 로그인한 사람의 비밀번호를 확인하지 않습니다. 그 계정에 비밀번호 로그인이 열려 있으면, 비밀번호로 다시 로그인하면 바로 열립니다. 두 횟수는 비밀번호 로그인을 잠그지 않으며 설정으로 바꿀 수 없습니다.

계정 주소를 아는 사람은 15분마다 틀린 비밀번호를 다섯 번 보내 그 계정의 비밀번호 로그인을 잠가 둘 수 있습니다. 그 사람은 잠겼는지 알 수 없고, 잠금은 그 계정의 SSO, API 키, 열린 세션에 닿지 않습니다. 이것이 문제라면 SSO가 동작한 뒤 `auth.passwordLogin`을 `"admin-only"`나 `"off"`로 두세요([SSO 설정](oidc.md)).

한 계정으로 여러 브라우저에서 동시에 로그인할 수 있습니다. Kubeast는 동시 로그인 수를 제한하지 않으며 새로 로그인해도 기존 로그인은 유지됩니다. 로그아웃하면 해당 로그인만 끝납니다. 사용자가 비밀번호를 바꾸거나 관리자가 해당 계정의 역할이나 비밀번호를 바꾸면 그 계정의 모든 로그인이 끝납니다.

## 열린 연결

터미널, 실시간 로그, 실시간 목록은 연결을 열 때 인증합니다. 이미 연결된 브라우저는 새 토큰을 보낼 수 없으므로 토큰 만료만으로 연결을 종료하지 않습니다.

- k8s-service는 30초마다 열린 연결의 세션을 확인합니다. 사용자의 `token_version`이 바뀌었는지, 사용자 또는 API 키가 여전히 존재하는지, 세션 절대 수명(`auth.sessionAbsoluteHours`)이 지났는지 검사합니다.
- 세션이 유효하지 않으면 다음 확인 주기 안에 연결을 종료합니다. 터미널은 종료 사유를 출력하고 셸을 닫습니다. 실시간 로그는 마지막 줄에 사유를 표시합니다. 실시간 목록에서는 브라우저에 더 최근 세션이 없으면 로그인 화면으로 이동합니다.
- 세션이 유효하지 않아 터미널이나 실시간 로그 연결을 종료하면 `k8s.session.end`를 기록합니다.
- 데이터베이스 장애로 버전을 읽지 못하면 연결은 5분 후 종료하되 로그인 상태는 유지합니다. 실시간 목록은 자동으로 다시 연결합니다. 터미널은 다시 연결하는 버튼을 표시하고 실시간 로그는 다시 열도록 안내합니다.
- `docs/audit-log-plan.md` D4에 따라 토큰 버전 조회가 실패한 동안에는 새 요청을 다음과 같이 처리합니다. 2초 안에 응답을 받지 못한 조회도 실패에 포함합니다.
  - auth-service는 조회를 시작한 뒤 2초 안에 503과 `Retry-After`를 반환합니다.
  - 다른 서비스는 최근 5분 안에 읽은 버전으로 요청을 판단합니다. 보관한 결과가 더 오래됐으면 503을 반환합니다. 보관한 버전보다 오래된 토큰이나 이미 로그아웃을 확인한 세션의 토큰은 계속 거절합니다.
  - 화면에서 쓰는 서비스는 확인할 수 없는 토큰에 로그아웃을 뜻하는 401을 반환하지 않습니다. ai-service의 MCP 엔드포인트도 `Retry-After`와 함께 503을 반환합니다. 교환하지 못한 API 키만 401을 받습니다.
- 활동이 없는 세션도 위 조건이 맞는 동안 열린 연결을 유지합니다. 토큰 만료만으로 끝내면 실시간 로그가 `auth.tokenTTLMinutes`마다 끊기기 때문입니다.
- 사용자 정의 역할에서 권한을 제거하면 해당 역할을 보유한 계정의 `token_version`이 바뀌고 열린 연결도 다음 확인 주기 안에 끝납니다. 권한을 추가하거나 설명만 바꾸면 연결을 유지합니다.

## 접근 권한 검토 (Access review)

"지금 누가 무엇을 할 수 있는가"를 한 장으로 뽑아 주기적으로 검토하고, 검토했다는 기록을 남기는 기능입니다(ISMS-P 2.5.6 접근권한 검토, NIST 800-53 AC-2(j)).
관리자 → Access review에서 섹션 5개를 표로 볼 수 있습니다.

| 섹션 | 내용 | 플래그 |
|---|---|---|
| 사용자 | 이메일·팀·전역 역할·인증 출처·생성일·**마지막 로그인**(`auth_users.last_login_at`, 로그인에 성공할 때마다 기록, 과거 값은 감사 로그에서 백필)·클러스터 역할/API 키/임시 권한 개수 | `global_admin`(전역 역할에 `*`나 `admin.*` 권한이 하나라도 있음 — 카드 "관리 권한 있는 계정", 이름은 저장된 서명 때문에 그대로) · `never_logged_in` · `dormant`(`dormantDays` 동안 로그인도 API 키 사용도 없음 — 휴면 잠금이 보는 활동: 마지막 로그인과 그 계정 키의 가장 최근 사용 중 늦은 것, 없으면 생성 시각) · `api_key_only`(`dormantDays` 안에 로그인은 없지만(또는 한 번도 없지만) 키를 쓴 계정 — 휴면 아님) · `lock_exempt`(휴면이지만 관리 권한이라 잠금이 건너뜀) · `locked` |
| 클러스터 역할 | 사용자별 클러스터·역할, 영구 부여인지 요청으로 받았는지, 만료와 만료 뒤 돌아갈 역할, 역할 위에 얹은 묶음(`addons`, CSV의 마지막 열) | `temporary` · `admin_role` · `sensitive_access` |
| API 키 | 소유자·이름·접두어·클러스터·역할 상한·생성·만료·마지막 사용 시각 | `expired` · `expiring_30d` · `unused_30d` |
| 임시 권한 이력 | 마지막 검토 이후의 권한 요청: 신청자·클러스터·역할·기간·사유·승인자·결정·종료(최근 5,000건, 넘으면 탭이 전체 수를 알림) | — |
| 역할 | 이름·시스템 역할 여부·권한 목록·이 역할을 쓰는 사용자/바인딩 수 | `has_admin_permissions` · `sensitive_access` · `unused` |

- `sensitive_access`는 노드 셸·파드 exec·파드 디버그 컨테이너·Secret 값에 닿는 역할을 표시합니다(`resource.node.shell`, `resource.pod.exec`, `resource.pod.debug`, `resource.secret.reveal` 또는 이를 포함하는 와일드카드). 관리자 플래그는 이 권한을 세지 않습니다. 사용자 탭에는 없습니다. 전역 역할의 리소스 권한은 그 계정의 토큰에 담기지 않기 때문입니다.
- 탭마다 **CSV**로 내려받을 수 있습니다(UTF-8 BOM, 수식 주입 방지).
- 각 탭은 화면 높이에 맞춰 한 페이지에 표시할 행 수를 정합니다. 목록 아래 "페이지당 건수"에서 25·50·100건 중 하나를 골라도 됩니다. 검색은 현재 페이지뿐 아니라 탭의 모든 행을 대상으로 합니다.
- 상단 카드에는 다음이 나옵니다.
  - 관리 권한 있는 계정(그중 전체 관리자 — 전역 역할에 `*`가 있어 모든 클러스터에 접근 — 수를 옆에), 휴면 계정, 한 번도 로그인 안 한 계정, 만료가 임박한 키, 활성 임시 권한의 수
  - API 키 탭의 수는 만료된 키까지 셉니다(만료 수를 옆에 표시). "활성 API 키" 카드는 만료 키를 뺍니다.
  - **마지막 검토·다음 기한**(`intervalDays` 뒤, 기한이 지나면 표시)
- 페이지 위쪽의 **검토 완료** 버튼을 눌러 창을 열고 현재 보고서 전체를 메모와 함께 저장하세요(`access_reviews`, 보존 기간 `retention.reviewDays`, 기본 3년).
  지난 검토는 목록에서 열거나 검토 당시의 CSV로 다시 내려받을 수 있습니다. 목록은 탭처럼 페이지를 나눠 보여 주고 보관된 전체 건수도 표시합니다.
- 권한은 `admin.review.read` · `admin.review.export` · `admin.review.signoff`이고(시스템 Admin 역할에 포함), 감사 액션도 같은 이름입니다.
  이 기능의 쓰기 동작은 서명뿐이며, 권한 변경은 기존 화면에서 합니다.
- 끄려면 `auth.accessReview.enabled: false`로 설정하세요. 메뉴와 API가 사라집니다.
- 페이지를 한 번 열면 조회가 7번 발생하고, 서명 1건을 저장할 때마다 수십 KB 크기의 스냅샷이 생깁니다.

## 휴면 계정 자동 잠금 (Dormant accounts)

위 보고서가 휴면 계정을 **보여 준다면**, 이 기능은 사람이 보지 않아도 휴면 계정을 **닫습니다**(ISMS-P 2.5.6 결함 사례 "6개월 이상 미접속 계정 활성", NIST 800-53 AC-2(3)).
`auth.dormantAccounts.enabled: true`이면 auth-service의 스위퍼가 `sweepHours`(24) 간격으로 계정 활동을 확인합니다. `days`(90) 동안 로그인과 API 키 교환이 모두 없으면 계정을 잠그고 해당 계정의 세션을 회수합니다.
한 번도 쓰지 않은 계정은 생성일부터 셉니다.
잠긴 계정은 비밀번호 로그인, SSO, API 키 교환이 모두 거부됩니다. 응답은 일반 401이고, 사유는 감사 로그에 `reason: dormant`로 남습니다.
관리자가 Admin → User Management에서 **잠금 해제**를 눌러야 다시 들어올 수 있습니다.

- `exemptAdmins: true`(기본)이면 역할에 `*`나 `admin.*` 권한이 있는 계정은 잠그지 않습니다. 마지막 관리자까지 잠기면 아무도 잠금을 풀 수 없기 때문입니다.
  대신 이런 계정은 접근 권한 검토 보고서에 계속 `dormant`로 표시되고 `lock_exempt`가 붙습니다.
- Admin → User Management에서는 잠긴 계정에 "휴면 잠김"/"잠김" 배지와 **잠금 해제** 버튼이 붙습니다.
  잠금을 해제하는 관리자는 대상 계정에 부여된 전역 권한(`*`, `admin.*`)을 갖고 있어야 합니다. 클러스터별로 부여한 권한은 이 검사에 포함하지 않습니다.
  상단에는 **휴면 계정 지금 점검** 버튼이 있습니다(스위퍼를 즉시 1회 실행, `admin.users.update`).
- 감사 액션은 `user.account.dormant_lock`(actor `system`) · `admin.dormant.sweep` · `admin.users.unlock`입니다.
- 기능을 끄면 스위퍼가 멈춥니다. 이미 휴면으로 잠긴 계정은 관리자가 직접 풀어야 합니다.
  접근 권한 검토에서도 로그인·API 키 사용·생성을 기준으로 휴면 여부를 판단합니다. 보고서의 표시 일수는 `dormantDays`로 따로 정하므로 "60일부터 표시, 90일에 잠금"처럼 설정할 수 있습니다.

## 비밀번호 (Passwords)

비밀번호는 직접 가입할 때(`auth.allowRegistration`), 관리자가 창이나 파일로 계정을 만들 때, 사용자가 자기 비밀번호를 바꿀 때 검사합니다.
글자 종류에는 제한이 없습니다. 다음 조건에 해당하는 비밀번호는 거절합니다.

- `auth.passwordMinLength`(12, 8 아래로는 내려가지 않음)보다 짧거나 128자보다 긴 것. 글자는 Unicode code point로 셉니다. 한글 한 음절은 1, 이모지는 여럿일 수 있고(가족 이모지는 5), 따로 붙인 악센트 표시가 있는 글자는 2입니다.
  해시(PBKDF2-SHA256)에는 모든 바이트가 들어갑니다. bcrypt처럼 72바이트에서 자르지 않습니다.
- 계정 주소, 또는 주소의 `@` 앞부분.
- 흔한 비밀번호 목록에 있는 것(대소문자 무관). SecLists의 Pwdb 상위 100만 목록(MIT)에서 8~11자 상위 10,000개와 12자 이상 상위 10,000개입니다.
  출처 · 커밋 · 만드는 법은 `services/auth-service-go/internal/security/wordlists/README.md`에 있습니다.
  다음 여섯 값은 비밀번호 전체가 일치할 때 거절합니다. `123456789`, `1234567890`, `admin123`, `administrator`, `welcome1`, `kubernetes`.
- 다음 문자열이 어디든 포함된 비밀번호(대소문자 무관): `password`, `passw0rd`, `qwerty`, `12345678`, `letmein`, `iloveyou`, `changeme`.
- 제품 관련 단어가 포함된 비밀번호: `kubeast`, `auth-service`, `ai-service`, `k8s-service`, `session-service`, `tool-server`.
  대소문자, 글자 사이의 구분 기호, 글자 대신 쓰는 기호(`0` o, `1` · `!` i, `3` e, `4` · `@` a, `5` · `$` s, `7` t)도 같게 봅니다. 그래서 `Kube-4st`, `t00l $erver`도 거절합니다. `ai-service`는 바로 앞에 영문자가 없을 때만 거절하므로 `thai-service-9`는 쓸 수 있습니다.

비밀번호를 거절하면 응답에 해당 규칙이 영어로 나옵니다(`password is too common`, `password must not contain "kubeast"`). 관리자 창은 그 앞에 "비밀번호가 정책에 맞지 않습니다"를 붙입니다.
비밀번호를 거절할 때는 `error` = `password_rule`인 실패 행을 하나 남깁니다. 비밀번호와 길이, 규칙 문구는 기록하지 않습니다. 관리자가 계정을 만들 때는 `reason: password`를 담은 `user.create`, 직접 가입할 때는 `user.register`, 자기 비밀번호를 바꿀 때는 `user.password.change`로 남깁니다.

다른 사람이 정한 비밀번호(관리자의 재설정, 바꾸게 하는 계정 생성, 기본 admin의 첫 비밀번호)는 [임시 비밀번호](configuration.md#임시-비밀번호)입니다. 본인의 비밀번호로 바꾸기 전에는 세션이 생기지 않고, 새 비밀번호는 임시 비밀번호와 달라야 하며, `auth.tempPasswordHours`(72)가 지나면 로그인할 수 없습니다. 기본 admin의 것은 기한이 없습니다.

검사하지 않는 것:

- 로그인할 때는 검사하지 않습니다. 규칙 도입 전에 정한 비밀번호로도 로그인할 수 있고 다음에 비밀번호를 바꿀 때 새 규칙을 적용합니다.
- 관리자 재설정이 만드는 비밀번호(무작위 영문 · 숫자 16자).
- 첫 관리자 비밀번호 `DEFAULT_ADMIN_PASSWORD`는 거절하지 않습니다. 차트가 만들어 줍니다.
  `admin.password`로 지정한 비밀번호가 규칙에 맞지 않아도 auth-service는 시작하고 `reset-admin`도 계속 실행합니다. 이때 두 프로그램은 어떤 규칙에 해당하든 같은 경고 한 줄만 남깁니다. 최초 시작 이후에는 기존 비밀번호로 여전히 관리자 계정에 로그인할 수 있을 때만 경고합니다. 비밀번호의 일부를 짐작할 수 없도록 값과 규칙 모두 로그에서 제외합니다. 지정한 비밀번호로 로그인한 뒤 변경하세요.
- 공개된 침해 비밀번호 집합에 있는지(ASVS V6.2.12). 바깥 서비스나 큰 내려받기가 필요해 Kubeast는 하지 않습니다.

## 감사 싱크 (S3 · 웹훅 · 메일 · 파일)

감사 로그의 1차 저장소는 DB입니다. 싱크를 사용하면 DB에 저장한 기록을 외부에도 복사합니다.
auth-service replica 하나가 배치로 전송하고 싱크마다 어디까지 보냈는지 DB에 커서로 기록합니다.
싱크가 멈춰도 요청은 계속 처리하며, 복구되면 커서에서 이어서 보냅니다.
전송은 최소 1회 보장합니다. 같은 기록이 다시 도착할 수 있으므로 수신 측에서는 `id`로 중복을 제거하세요. 싱크를 설정하지 않은 설치에는 영향이 없습니다.

| 종류 | 용도 | 비밀(Secret 키) |
|---|---|---|
| `s3` | 장기 보관(S3·MinIO·GCS·R2). 시간별로 나눈 NDJSON gzip | `accessKeyId`·`secretAccessKey` — 없으면 IRSA(`serviceAccounts.authService.annotations`에 롤 지정) |
| `webhook` `json` | SIEM·n8n 같은 범용 수신처(HMAC 서명 `X-Kubeast-Signature` 선택) | `url`, `hmacSecret` |
| `webhook` `slack` · `teams` · `discord` | 채팅 알림. 칸의 글은 글자 그대로 채널에 갑니다. 대상 이름이나 오류 글이 링크·서식·멘션이 되지 않습니다 | `url` |
| `webhook` `telegram` | 채팅 알림(`chatId`) | `botToken` |
| `webhook` `pagerduty` | 온콜(Events v2, 이벤트당 1건) | `routingKey` |
| `email` | 메일(SMTP, STARTTLS/TLS) | `username`·`password` |
| `file` | PVC에 NDJSON으로 저장(`/var/lib/kubeast-audit`, `audit.fileSinkVolume`) | — |

2026-10-05에 `discord` 배치가 실제 Discord 채널에 메시지로 도착하는 것을 확인했습니다. `teams`와 `pagerduty`는 각 서비스가 공개한 페이로드 형식을 따르며 실제 서비스에서의 시험은 아직 하지 않았습니다.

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

- 필터: 권한 패턴과 같은 와일드카드(`k8s.*.delete`, `admin.*`)와 `results: [failure]`를 쓸 수 있습니다. 결과 값은 `success`, `failure`, `unknown`(결과를 잃은 경우. 예: 데이터베이스 응답이 오지 않은 클러스터 등록)입니다. `failure`는 `unknown`도 함께 받으므로 실패 알림에서 빠지지 않습니다. 예외는 Helm 쓰기가 실행 전에 남기는 행(`unknown`, `after.phase = started`)입니다. `failure`는 이 행을 받지 않고 PagerDuty 등급도 `error`로 올리지 않습니다. `results: [unknown]`과 필터 없는 싱크는 받습니다. 따라서 끝이 기록되지 않은 쓰기는 `failure` 싱크에 알림이 가지 않습니다. 필터가 없으면 전부 보냅니다.
- 시작점: `s3`·`file`은 기존 기록 전체를 보내고 나머지 싱크는 활성화한 시점부터 전송합니다. 시작점은 `startFrom`으로 변경할 수 있습니다.
- 메시지 크기: `teams` 카드는 24 KiB 아래로 보냅니다(Teams는 메시지 하나에 28 KB까지 받습니다). 카드가 그보다 커질 배치는 카드 여러 장으로 나눠 보내고, 그래도 긴 줄 하나는 1000자로 자릅니다. `pagerduty` 이벤트가 512000바이트(Events API v2 한도)를 넘으면 `custom_details`에서 그 행의 `before`·`after`를 빼고, 뺐다는 `note`를 붙여 보냅니다.
- Teams: `url`은 Teams 워크플로의 주소입니다(채널에서 Workflows → **Send webhook alerts to a channel**, 또는 템플릿 "Post to a channel when a webhook request is received"로 만든 흐름). 이 워크플로가 싱크가 보내는 Adaptive Card를 받습니다. Office 365 커넥터로 만든 Incoming Webhook 주소(`*.webhook.office.com`)는 더 이상 메시지를 받지 않습니다. Microsoft가 2026년 5월에 그 커넥터를 끝냈습니다.
- PagerDuty: 감사 기록 하나마다 인시던트를 엽니다. `dedup_key`가 `kubeast-audit-<id>`이므로 같은 기록을 다시 보내도 기존 인시던트에 연결됩니다. Kubeast는 인시던트를 닫지 않습니다. Helm 쓰기는 두 행이므로 필터가 없으면 인시던트가 두 개입니다. `filter`에 `results: [failure]`나 `actions: ["k8s.*.delete"]`처럼 필요한 조건을 지정하세요.
- 서명: `json`은 `hmacSecret`을 키로 써서 배치마다 HMAC-SHA256 서명을 붙입니다. 키가 32바이트보다 짧아도 서명하지만 auth-service가 시작할 때 경고 로그(`audit sinks: the webhook hmacSecret is under 32 bytes`)를 남깁니다. Secret과 받는 쪽에는 32바이트 이상의 키(`openssl rand -hex 32`)를 넣으세요.
- Teams 보내는 간격: `teams` 카드는 배치가 달라도 300 ms 이상 띄워 보냅니다. Teams는 1초에 요청이 네 번을 넘는 웹훅을 막고, 이 간격이면 카드 다섯 장이 1초 넘게 벌어져 도착합니다. `Retry-After`가 붙은 429를 받으면 싱크는 적어도 그 시간만큼 기다렸다가 다시 보냅니다(5분을 넘는 값은 5분으로 봅니다).
- 배치 중간의 거절: `teams` 카드나 `slack`·`discord`·`telegram` 메시지 하나가 거절되면, 같은 배치에서 그 앞에 간 메시지는 다시 보내지 않고 다음 시도는 거절된 것부터 시작합니다. `pagerduty` 배치는 첫 이벤트부터 다시 보내며, dedup key가 PagerDuty의 사고를 두 번 열지 않게 합니다.
- S3 Object Lock(WORM, ISMS-P 증적): 버킷을 Object Lock과 버전 관리를 켜서 만들고 **기본 보존**(compliance 또는 governance, 기간)을 거세요.
  - Kubeast는 객체마다 보존을 지정하지 않습니다.
  - 싱크 prefix에는 IAM 권한 `s3:PutObject`와 `s3:GetObject`가 필요합니다. 앵커를 검증할 때 `GetObject`로 digest(`<prefix>digests/*`)를 읽으며, 잠긴 버킷에서 덮어쓰기를 거절한 배치도 기존 객체와 대조해야 합니다. `s3:GetObject`가 없으면 앵커마다 객체 확인 실패와 접근 오류가 표시되고 덮어쓰기가 거절된 배치도 계속 실패합니다.
  - compliance 모드에서는 보존 기간 동안 root도 지울 수 없습니다.
- **Google Cloud Storage·Cloudflare R2**는 S3 Object Lock을 받지 않습니다. 각자의 보존 기능을 쓰세요. GCS는 버킷 보존 정책(Bucket Lock으로 영구 고정), R2는 prefix에 거는 bucket lock 규칙입니다.
  - 보존 중인 객체를 덮어쓰면 GCS는 403(`retentionPolicyNotMet`), R2는 409를 반환합니다. 배치를 저장한 뒤 커서가 이동하지 않으면 같은 키로 재전송합니다. 이때 덮어쓰기가 거절되면 Kubeast가 기존 객체를 다시 읽습니다. 바이트가 전부 일치하면 전송 성공으로 처리하고, 내용이 다르거나 읽지 못하면 실패로 남겨 싱크를 멈춥니다.
  - `sse`는 비워 두세요. R2는 `x-amz-server-side-encryption` 헤더를 거절합니다. GCS는 이 헤더 없이도 저장한 객체를 암호화합니다.
  - GCS: `endpoint: https://storage.googleapis.com`, 서비스 계정의 HMAC 키를 `accessKeyId`·`secretAccessKey`로 넣습니다. 이 주소에서만 Kubeast는 `Accept-Encoding`을 요청 서명에서 빼고 `x-id` 쿼리 파라미터를 지웁니다. GCS가 그래야 받습니다. 다른 주소로 가는 요청은 그대로입니다. `region`은 비워 두거나 `auto`로 둡니다.
  - R2: `endpoint: https://<계정 ID>.r2.cloudflarestorage.com`, `region: auto`(비워도 됩니다), R2 API 토큰의 S3 키를 넣습니다.
- MinIO: 커뮤니티판은 2025-10부터 소스로만 나오고(새 바이너리·컨테이너 이미지 없음) 저장소는 보관(archived)되었습니다. 마지막 릴리스 태그는 `RELEASE.2025-10-15T17-29-55Z`입니다. 릴리스 태그의 소스로 서버를 직접 빌드하거나(`go install github.com/minio/minio@<태그>`, 또는 저장소의 `Dockerfile`) 다른 S3 호환 저장소를 쓰세요. `endpoint`와 `forcePathStyle: true`를 넣습니다.
- 보존: `retention.auditDays`가 지나도 싱크로 전송하지 못한 행은 DB에 보관합니다.
  멈춘 싱크는 알람 `KubeastAuditSinkStalled`(메트릭 `kubeast_audit_sink_pending`·`_failures_total`·`_last_success_timestamp_seconds`)로 알 수 있습니다.
- 네트워크: 443은 열려 있습니다. SMTP(587/465)나 클러스터 안 엔드포인트로 보내려면 `audit.sinkEgress`에 NetworkPolicy 규칙을 추가하세요.

로컬 kind에서는 `kind-deploy.sh`가 `deploy/kind/devtools.yaml`(S3 대용 versitygw + Object Lock 버킷, Mailpit, 웹훅 수신기)도 함께 올리고, dev 값이 싱크 3개를 그쪽으로 보냅니다.
메일 수신함은 `kubectl -n kubeast-devtools port-forward svc/mailpit 8025`로 엽니다.

## 감사 로그 무결성 (해시 체인 · S3 앵커)

해시 체인을 검증하면 남아 있는 감사 기록이 서로 이어지는지 확인할 수 있습니다. S3 앵커를 설정하면 DB 밖에 보관한 다이제스트와도 대조할 수 있습니다.
auth-service는 `audit.integrity.sealSeconds`(기본 10초)마다 새 행을 앞 행의 해시를 포함한 sha256으로 묶습니다(`chain_seq`·`prev_hash`·`row_hash`).
`audit.integrity.anchor.sink`에 S3 싱크 이름을 적으면 `anchor.hours`(정수 시간, 기본 24)마다 체인의 머리를 다이제스트 JSON으로 만들어 그 버킷의 `<prefix>digests/`에 씁니다.
Admin → 감사 로그 상단 띠에서 봉인 위치와 마지막 앵커를 보고, **검증**(기본은 마지막 앵커부터, 싱크 객체 대조 포함)과 **지금 앵커** 버튼을 누를 수 있습니다.
두 동작은 각각 `admin.audit.verify`와 `admin.audit.anchor`로 감사 로그에 남습니다. 주기마다 만든 앵커는 `audit.chain.anchor`(actor `system`)로 기록합니다.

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

`sessionRecording.enabled`를 켜면(기본 off) Pod exec와 노드 셸의 터미널 출력과 창 크기의 변화를 asciicast v2로 녹화합니다. 사용자가 본 화면이 녹화에 남습니다.
터미널에 에코되는 명령은 녹화에 남습니다. 비밀번호처럼 에코되지 않는 입력은 녹화되지 않습니다.
세션을 열면 터미널에 "This session is recorded"(한국어 화면이면 "이 세션은 녹화됩니다") 한 줄이 먼저 찍히고, 이 줄은 녹화에도 그대로 남습니다.
`k8s.pod.exec`·`k8s.node.shell` 감사 기록에는 `recording_id`가 포함됩니다.
AI 도구의 exec는 단일 명령을 실행하고 결과를 받으므로 터미널 녹화가 없습니다. 명령은 마스킹한 뒤 `k8s.pod.exec`와 `ai.tool.execute` 또는 `ai.mcp.call`에 기록합니다. 터미널에서 실행한 명령도 감사 로그에는 같은 마스킹 규칙을 적용합니다.

- 저장: k8s-service가 로컬 볼륨에 쓰고, 세션 중에도 `chunkSeconds`(기본 30초)마다 조각을 올립니다.
  그래서 k8s-service 파드가 사라져도 마지막 조각 간격만큼만 잃습니다. 저장소는 다음 중에서 고릅니다.
  - `s3`(운영 권장, 감사 S3 싱크와 같은 필드)
    - S3 키는 파일로 마운트되므로 k8s-service의 IRSA 신원을 건드리지 않습니다.
    - Google Cloud Storage(`endpoint: https://storage.googleapis.com`)에는 감사 S3 싱크처럼 `Accept-Encoding`을 요청 서명에서 빼고 `x-id`를 지워 서명합니다. 다른 주소로 가는 요청은 그대로입니다.
  - `database`(세션당 1 MiB, S3가 없는 작은 설치)
  - `file`(PVC)
- 끊긴 세션: k8s-service 쪽 사정으로 끊긴 세션은 `interrupted`로 남습니다.
  - 정상 종료(롤아웃·드레인)나 컨테이너 재시작 때는 남은 출력까지 모두 올립니다.
  - 파드가 사라지면 그 전에 올린 조각만 남습니다. 다른 k8s-service는 해당 파드가 녹화 중이라고 마지막으로 알린 시점부터 1분~1분 30초 안에 그 녹화를 `interrupted`로 닫습니다.
  - 롤아웃 중에는 옛 파드가 녹화하는 동안 새 파드가 뜹니다. 새 파드는 그 녹화를 옛 파드에 맡겨 둡니다.
  - 목록에 보이는 크기는 실제로 올라간 크기이고, 올라간 조각이 없으면 재생 버튼이 꺼집니다.
- 터미널이 끊길 때: 브라우저 탭을 닫거나 네트워크가 끊겨 터미널이 `exit` 없이 사라지면, k8s-service가 셸에 Ctrl-C·Ctrl-D를 보내 셸을 끝냅니다.
  컨테이너 런타임은 끊긴 exec의 프로세스를 정리하지 않기 때문입니다. 편집기처럼 이 입력을 무시하는 프로그램이 포그라운드에 떠 있으면 프로세스가 남을 수 있습니다.
- 실패
  - 로컬 볼륨에 쓰지 못해 녹화를 시작할 수 없으면 세션을 거부합니다(`required: true`).
  - 저장소 업로드가 실패하거나 조각 하나가 30초 안에 끝나지 않아도 세션은 계속됩니다. 업로드는 재시도하고, 문제는 알람 `KubeastSessionRecordingUploadStalled`로 드러납니다.
  - 세션당 `maxBytes`(기본 64 MiB, `database` 저장소는 1 MiB)를 넘으면 녹화만 멈춥니다. 세션은 계속되고 터미널에 알리지 않으므로 그 뒤의 출력은 녹화되지 않습니다. 녹화 끝에 그렇다는 표시가 남고 목록에 ✂가 보입니다. 감사 로그의 시작·실패 행은 그대로입니다. `required`는 녹화 시작에만 해당합니다.
- 다시보기: Admin → Session recordings(권한 `admin.sessions.read`)에서 재생하거나 `.cast`·텍스트 사본을 내려받을 수 있고, Audit Logs의 exec 행에서도 재생할 수 있습니다.
  녹화를 열 때마다 `admin.session.read`가 감사 로그에 남습니다.
  감사 담당자는 여러 클러스터를 검토해야 하므로 이 권한으로 모든 클러스터의 녹화를 열 수 있습니다. 별도의 접근 권한이 없는 클러스터도 포함됩니다. 녹화에는 터미널에 출력된 Secret 값까지 남을 수 있으므로 모든 클러스터에 접근을 허용할 때와 같은 기준으로 권한을 부여하세요.
  목록은 한 페이지씩 가져옵니다(`GET /api/v1/cluster/recordings`, `limit`·`offset`). 응답의 `X-Kubeast-Total` 헤더는 필터 조건에 맞는 녹화 수입니다. 목록 꼬리표와 AI 도구 `session_recordings`에도 같은 수가 표시됩니다.
- 재생기와 CSP: 재생기(asciinema-player)는 터미널을 WebAssembly로 돌립니다.
  그래서 게이트웨이가 보내는 CSP의 `script-src`에는 `'unsafe-eval'`이 아닌 `'wasm-unsafe-eval'`이 들어 있습니다(`helm/kubeast/files/nginx.conf`).
  앞단의 Ingress나 프록시가 CSP 헤더를 덮어쓴다면 같은 값을 허용해야 재생됩니다. 이 값이 빠지면 재생기가 ▶ 버튼과 `--:--`에서 멈춥니다.
- 보존: 원격 객체는 버킷 수명주기와 Object Lock에 맡기고, 목록 행은 `retention.auditDays`를 따릅니다.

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

가림은 자격 증명을 키 이름이나 정해진 모양으로 찾습니다. 둘 다 아닌 값은 그대로 보입니다. 한 줄 글에서 `--password` 뒤에 적은 글자만으로 된 값, 문장 속의 값, 평범한 이름의 키에 든 값이 그렇습니다. AI로 보내는 글도 같은 규칙으로 가립니다. 자격 증명은 Secret에 두세요.

revision의 설명(description)과 되돌리기·시험·삭제의 오류에는 실패한 곳의 문장이 그대로 담깁니다. Kubeast는 그 안에서 해당 revision의 Values 탭이 가리는 값(4자 이상)과 형태로 인증 정보임을 알 수 있는 글을 가립니다. `resource.secret.reveal`이 있는 사람이 release 화면이나 revision을 열 때만 설명이 그대로 보입니다. `resource.secret.reveal` 없이 보낸 values 변경의 오류 답에서는 저장된 값과 아래의 객체 차이를 지우고, 보낸 사람이 직접 쓴 값은 남깁니다. 그 답에는 형태 규칙을 적용하지 않으므로, 저장한 적도 보낸 적도 없는 `password=…`(차트 기본값 등)는 보일 수 있습니다. Kubernetes API 서버가 일부 거절 메시지에 넣는 이전·새 객체의 차이는 이전 revision의 값이 들 수 있어, `Forbidden:` 문장 뒤부터 다음 객체의 오류 앞까지 지웁니다. 긴 글 값에서 어느 부분이 가려지는지 알 수 없으면 실패 이유 전체를 안내 문장으로 바꿉니다. release 이름이나 이름공간에 들어 있는 값은 찾지 않습니다. 이전 버전이 남긴 감사 행의 글은 그대로입니다. 다음은 찾지 못합니다.

- 차트의 기본값에 든 비밀(Values 탭에서도 가리지 않습니다)
- 템플릿이 바꾼 뒤 메시지에 담긴 값(base64, 해시 등)
- 4자보다 짧은 값
- release 이름이나 이름공간에 들어 있는 값(형태로 인증 정보임이 드러나는 자리는 가림)
- 위의 차이 밖에서 메시지가 인용한 이전 revision의 값(admission webhook의 문장 등)
- URL 인코딩처럼 다르게 적힌 값

## ConfigMap 값 가림이 다루지 않는 것

ConfigMap을 저장할 수도 Secret을 볼 수도 없는 사용자에게는 ConfigMap 값의 일부를 가립니다([기능](features.md)). 콘솔이 보여 주는 범위를 줄이는 것이며, 비밀은 Secret에 두어야 합니다.

- 거기 적은 꼴만 가립니다. 자기 이름의 키에 적은 비밀번호, `Authorization` 헤더, 개인 키, URL의 경로·쿼리에 든 토큰, 사용자 이름 자리의 짧은 토큰, `binaryData`의 내용은 보입니다.
- ConfigMap만 가립니다. 다른 종류(커스텀 리소스, Pod의 `env`, 다른 주석)에 있는 같은 값은 보입니다.
- 클러스터에서 ConfigMap을 읽을 수 있는 사람은 전부 읽습니다.
- 가린 화면에서 복사한 YAML에는 가림 표시가 들어 있습니다. Kubeast는 저장을 거절하지만 `kubectl apply`는 거절하지 않습니다.
- Advanced Search는 가린 글을 찾지 못합니다.
- AI가 읽는 내용은 `ai.redaction`이 가리며, 위 규칙과는 따로입니다.

## 클러스터 감사 로그에서 AI 도구 호출 찾기

AI 도구가 클러스터에 보낸 요청과 클러스터가 확인한 호출자 신원은 채팅 도구 블록의 🔐 줄과 "🧾 Cluster requests"에서 확인하세요. 감사 로그에서는 같은 호출의 `after.access`와 `after.requests`를 보면 됩니다.

쓰기 도구는 실행에 필요한 동안만 원래 인자를 보관합니다. 서버가 저장하는 응답과 화면에서 중단된 응답을 저장할 때 사용하는 스트림에는 필드 구조를 유지한 마스킹 사본을 넣습니다. 도구 블록에서 요청 내용을 확인할 수 있지만 안전하게 읽을 수 없는 값은 필드 이름만 남습니다.

승인 대기 중에는 카드에 필요한 원래 인자를 승인 레코드에 보관합니다. 다음 시점에 원래 인자를 마스킹 사본으로 교체합니다.

- 호출을 실행하거나 거절한 경우, 또는 승인이 만료된 경우에는 해당 처리가 끝날 때 교체합니다.
- ai-service가 종료되면서 실행을 중단하면 해당 서비스가 즉시 중단 처리합니다(`ai.tool.interrupt`).
- 즉시 처리하지 못하면 승인 후 10분이 지난 뒤 처음 확인한 ai-service가 중단 처리합니다. 새 승인 카드를 만들 때, 카드를 열 때, 프로세스가 데이터베이스를 처음 사용할 때 확인합니다. 이 중 하나가 일어나기 전까지는 원래 인자가 남습니다.

- Kubeast는 도구 호출의 요청마다 자기만의 `Audit-ID` 헤더를 붙여 보냅니다. 값은 `kubeast-`와 16진수 32자입니다.
- API 서버는 그 값을 감사 이벤트의 `auditID`로 쓰고 응답에 돌려줍니다. 요청 옆 ✓는 돌려받았다는 뜻입니다.
- API 서버가 kubelet으로 넘기는 요청(exec·attach·port-forward)은 응답에 이 값이 없을 수 있습니다. 이런 요청은 "not echoed"로 표시되고, 클러스터 감사 로그에는 같은 ID로 남습니다.
- 클러스터 감사 로그에서 호출을 찾으려면 그 ID로 검색합니다.
  - `auditID`는 Kubeast가 보여 준 ID입니다.
  - `user`는 Kubeast 자체 자격 증명입니다.
  - `impersonatedUser`에는 요청한 사용자가 기록되고 알림 조사에서는 `kubeast:investigator`가 기록됩니다. 그룹 목록에는 Kubeast가 표시한 그룹과 API 서버가 모든 impersonation 사용자에게 추가하는 `system:authenticated`가 들어갑니다.
  - `auth.impersonation.sharedReadChecks`를 켜도 도구 호출의 접근 확인은 그 사람으로 묻습니다. 그 설정이 나눠 쓰는 화면의 읽기 확인은 사람이 아니라 `kubeast:group-check:<시작마다 만든 꼬리>`와 그 사람의 그룹으로 로그에 남습니다([클러스터 요구 사항](cluster-requirements.md) §1).
- 이런 로그는 API 서버 감사가 켜져 있어야 남습니다.
  - kubeadm·직접 운영 클러스터: kube-apiserver의 `--audit-policy-file`과 `--audit-log-path`.
  - Amazon EKS: 컨트롤 플레인 로깅의 `audit` 로그 유형, CloudWatch Logs `/aws/eks/<cluster>/cluster`.
  - GKE·AKS: 각 서비스의 감사 로그 설정.
- "answered from Kubeast's own store"는 Kubeast가 캐시에서 결과를 반환했다는 표시입니다. 이 경우 클러스터에 요청을 보내지 않아 클러스터 감사 로그에도 기록이 없습니다.
- kubectl을 쓰는 도구는 클러스터에 직접 붙지 않습니다. kubectl은 실행 한 번짜리 kubeconfig를 받는데, 그 주소는 tool-server 안의 중계입니다(루프백 전용, 시작할 때 만든 인증서로 TLS, 그 실행에만 쓰는 토큰).
  - 중계는 kubectl이 보낸 신원(`Authorization`·`Impersonate-*`·`Audit-ID`)을 지웁니다.
  - 요청마다 클러스터 자격 증명, 그 사람의 impersonation, 새 `Audit-ID`를 붙여 보내고 목록에 남깁니다.
  - exec·attach·port-forward·로그 스트림도 같은 중계를 거칩니다. 업그레이드된 연결(exec)은 끝날 때 상태 101로 남습니다.
  - kubectl 자체의 탐색 요청(`/api`·`/apis`·`/openapi`)은 중계를 거치지만 목록에는 넣지 않습니다.
  - tool-server에 `TOOL_SERVER_KUBECTL_PROXY=false`를 주면 kubectl이 `--as`로 클러스터에 바로 붙고, 목록은 없습니다. 그러면 요청을 읽는 곳이 없으므로 AI 도구의 `custom-columns` · `jsonpath` · `go-template` 출력은 거절하고(kubectl이 계산하기 전에 값을 가릴 수 없습니다), [Kubeast 자체 Namespace와 노드 셸의 Namespace](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)는 kubectl 인자로 판단하고(`pods,secrets`처럼 쉼표로 적은 종류는 하나씩), Kubeast가 도는 클러스터에서 모든 Namespace의 Secret 목록은 전역 관리자가 아니면 거절합니다.
  - 네임스페이스에 한정된 권한으로는 AI와 MCP 도구가 그 네임스페이스와 그 Namespace 객체의 것을 답합니다. 네임스페이스에 속하지 않는 그 밖의 객체(다른 Namespace, Node, PersistentVolume, StorageClass, ClusterRole 등)는 "cannot be seen in this scope"(이 범위에서는 볼 수 없음)로 답합니다. 자기 객체에 매인 것은 그대로 말합니다. 파드가 놓인 노드, 클레임의 볼륨과 StorageClass, ServiceAccount에 걸린 ClusterRole이 그런 예입니다. `TOOL_SERVER_KUBECTL_PROXY=false`면 kubectl 도구가 이런 권한을 거절합니다.
  - 기본 설정에서 중계가 시작되지 않으면 kubectl 도구는 요청을 거절하고 사유를 표시합니다. tool-server를 재시작할 때까지 클러스터로 직접 연결하지 않습니다. 다른 도구와 화면에는 영향이 없습니다.
  - 두 길 모두 Namespace를 적지 않은 호출은 `default`에서 동작합니다. kubectl이 읽는 kubeconfig의 context에 `kubectl config set-context --namespace`처럼 적어 두고, 등록한 kubeconfig가 적은 Namespace는 쓰지 않습니다. 적지 않으면 tool-server 파드 안의 kubectl은 파드 자신의 Namespace를 씁니다.

## 게이트웨이 응답 헤더

게이트웨이(`helm/kubeast/files/nginx.conf`)는 콘솔 페이지와 파일, API 응답에 다음 헤더를 포함합니다.

- `Content-Security-Policy`: 스크립트는 콘솔 자기 파일에서만 읽고(세션 기록 플레이어용 `'wasm-unsafe-eval'` 포함), 다른 사이트가 콘솔을 프레임에 넣지 못하며(`frame-ancestors 'none'`), `<base>` 요소(`base-uri 'none'`)와 플러그인(`object-src 'none'`)을 막습니다. 채팅 답의 HTML을 거르는 필터가 무언가를 놓쳐도 스크립트는 돌지 않습니다(ASVS 5.0 V3.4.3).
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`: 브라우저는 응답을 명시된 type으로만 해석하며 다른 사이트의 프레임 안에 콘솔을 표시하지 않습니다.
- `Referrer-Policy: same-origin`: 콘솔에서 연 다른 사이트(YAML 편집기의 링크, 로그인 때의 IdP)는 콘솔 주소를 받지 않습니다. 콘솔로 가는 요청은 전체 주소를 그대로 보냅니다. ASVS 5.0 V3.4.5는 내부 콘솔의 호스트 이름도 지킬 값으로 봅니다.
- `Strict-Transport-Security`(2년, 하위 도메인 포함): HTTPS로 콘솔에 한 번 닿은 브라우저는 그 뒤 HTTPS만 씁니다.
- `/api/` 아래 모든 답에 `Cache-Control: no-store`: 브라우저나 프록시가 API 답(Secret 값 포함)을 저장하지 않습니다(ASVS 5.0 V14.3.2). 콘솔 파일은 자기 캐시 설정을 그대로 씁니다. 이벤트 스트림은(MCP 클라이언트가 여는 것도) 서비스가 직접 `no-store`를 보냅니다.

서비스가 `Cache-Control` 또는 `nosniff`를 보내지 않았을 때만 게이트웨이가 해당 헤더를 추가하므로 응답에는 각각 한 줄만 남습니다. 서비스는 본문의 type도 지정합니다. 이벤트 스트림에는 `text/event-stream; charset=utf-8`, 거절 응답에는 `application/json`을 사용합니다(ASVS 5.0 V4.1.1).

이 헤더 값은 `nginx.conf`에 고정돼 있습니다. Docker Compose에서도 템플릿 처리 없이 같은 파일을 사용하므로 차트에서만 값을 바꾸게 하면 두 설치 방식의 동작이 달라집니다. 앞단의 Ingress나 프록시에서 헤더를 덮어쓰거나 삭제하면 브라우저가 받는 값도 달라집니다. 앞단에서도 같은 값을 유지하세요(CSP는 위 "세션 기록" 절 참고).
