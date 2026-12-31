[English](../oidc.md) | **한국어**

# SSO(OIDC) 설정

Kubeast 로그인에는 OpenID Connect 공급자 하나를 연결할 수 있습니다. Keycloak, Google, Entra ID, Okta 등을 지원합니다.
공급자에 클라이언트를 등록하고 차트를 설정하세요. 첫 관리자에게 권한을 부여한 다음 공급자 그룹을 Kubeast 역할에 연결합니다.
설정값의 정의는 [`helm/kubeast/values.yaml`](../../helm/kubeast/values.yaml)의 `auth.oidc`에서 확인하세요.

## 1. 동작

- 로그인에는 authorization code + PKCE(S256) 흐름을 사용합니다. state, nonce, PKCE verifier는 서명된 쿠키에 보관합니다.
- ID 토큰을 받으면 discovery(`<issuerUrl>/.well-known/openid-configuration`)에서 가져온 키로 서명을 검증하고 issuer, audience(`clientId`), 만료, nonce를 확인합니다.
- 0.8.1부터 auth-service는 공급자의 RSA 키 중 2048비트 미만인 키를 검증에서 제외합니다. 해당 키의 `kid`와 크기는 로그에 남습니다(`OIDC: an RSA key of the provider under 2048 bits is not used …`). 제외된 키로 서명한 ID 토큰을 받으면 `oidc_token`으로 로그인을 거절합니다.
- `email_verified`가 `false`이면 로그인을 거절합니다. `allowedDomains`를 지정하면 목록에 있는 도메인의 이메일 주소만 허용합니다.
- 첫 로그인 때 같은 이메일 주소로 등록된 계정이 있으면 기존 계정을 사용하고, 없으면 비밀번호 없이 새 계정을 만듭니다.
- 관리자가 공급자 계정의 비밀번호를 재설정하면 요청이 400으로 거절됩니다. 직접 가입했다가 공급자 계정으로 전환된 경우(§5)에도 재설정으로 비밀번호를 부여할 수 없습니다. 예외로 차트의 `admin` 계정은 재설정할 수 있습니다.
- 공급자 계정은 비밀번호로 로그인할 수 없습니다. 이전 버전에서 관리자가 비밀번호를 재설정한 계정도 마찬가지입니다. 응답은 비밀번호가 틀렸을 때와 같은 `Invalid credentials`(401)이고, 감사 로그에는 `single_sign_on_account`를 남깁니다.
  - 차트의 `admin` 계정은 생성 방식과 관계없이 비밀번호 로그인을 지원합니다. 공급자가 중단됐을 때도 사용할 수 있습니다(`auth.passwordLogin: admin-only` 포함).
  - 이 예외는 저장된 주소가 `admin.email`과 대소문자까지 일치할 때만 적용됩니다. 공급자가 소문자로 변환한 클레임으로 계정을 만든 경우처럼 주소의 대소문자가 다르면 별도 계정입니다.
- `claims.email`에 사용자 이름 클레임을 지정했다면 이름의 형식에 따라 로그인 결과가 달라집니다. 이메일 주소 형식이 아닌 이름이 차트의 `admin`처럼 비밀번호로 만든 계정과 일치하면 `oidc_account_conflict`로 거절합니다. 공급자가 만든 계정은 계속 로그인할 수 있습니다. 클레임 값이 이메일 주소 형식일 때도 클레임 종류와 관계없이 기존 로그인 규칙을 따릅니다.
- 사용자가 공급자에서 직접 수정할 수 있는 클레임을 `claims.email`로 사용한다면 `allowedDomains`에 허용할 도메인을 지정하세요. Kubeast는 어느 클레임에서 읽었든 이메일 형식의 값을 공급자가 보증한 주소로 취급합니다.
- 로그인에 성공하면 감사 로그에 `user.login.success`를 기록하고 실패하면 `user.login.failed`와 사유 코드(§6)를 남깁니다.

## 2. 공통 순서

1. 공급자에 웹 애플리케이션(confidential) 클라이언트를 등록하세요. redirect URI는 `<Kubeast 공개 주소>/api/v1/auth/oidc/callback`, scope는 `openid email profile`입니다. 그룹을 사용한다면 ID 토큰에 그룹 클레임을 포함하도록 설정하세요(§4).
2. client secret을 담을 Secret을 만드세요.

   ```bash
   kubectl -n <ns> create secret generic kubeast-oidc --from-literal=client_secret='<secret>'
   ```

   Secret을 만든 뒤 `auth.oidc.existingSecret: kubeast-oidc`를 지정하세요.
   차트 값으로 직접 지정하려면 `clientSecret`을 사용하세요. 차트가 `kubeast-secrets`의 `OIDC_CLIENT_SECRET`에 저장합니다.
   `secrets.existingSecret`을 사용하는 설치에서는 지정한 Secret에 `OIDC_CLIENT_SECRET`을 추가하거나 `existingSecret`으로 별도 Secret을 지정하세요.
3. 차트 값

   ```yaml
   auth:
     cookieSecure: true          # HTTPS 뒤에서. 쿠키가 안 붙으면 로그인이 조용히 실패한다
     oidc:
       enabled: true
       displayName: Company SSO  # 로그인 버튼 글자
       issuerUrl: https://sso.example.com/realms/example
       clientId: kubeast
       existingSecret: kubeast-oidc
       redirectUrl: https://kubeast.example.com/api/v1/auth/oidc/callback
       allowedDomains: [example.com]
       defaultRole: Pending      # 매핑되는 그룹이 없는 사람
   ```

4. 사설 CA — 공급자 인증서에 사내 CA가 서명했다면 `customCAs`에 CA를 추가하세요([신뢰할 CA 추가](operations.md#신뢰할-ca-추가-사설-catls-가로채는-프록시)). 생략하면 discovery 단계에서 x509 오류가 발생하고 로그인 화면에 `oidc_provider`가 표시됩니다.
5. 첫 관리자 — `kubeast-secrets`의 `DEFAULT_ADMIN_PASSWORD`로 차트의 `admin` 계정에 로그인하세요. Admin → User Management에서 본인의 SSO 계정에 Admin 등급을 부여하세요. 그룹 매핑(§3)으로 Admin을 부여한다면 이 단계는 건너뛰세요.
6. 비밀번호 로그인 제한 — SSO 로그인을 확인한 뒤 `auth.passwordLogin: "admin-only"` 또는 `"off"`를 설정하세요. `admin-only`는 공급자 장애 시 `admin` 계정으로 비밀번호 로그인을 할 수 있도록 남겨 둡니다. 로그인 주소는 `admin.email`과 대소문자까지 일치해야 합니다. 대소문자가 다르면 `Password login is disabled`(403)를 반환합니다. 과거에 `admin.email`의 대소문자를 다르게 지정해 만든 계정에도 같은 제한이 적용됩니다. 정확히 일치하는 계정이 없으면 시작할 때 만들고 `reset-admin`으로 복구할 수 있습니다.
7. 확인 — 로그인 화면의 버튼을 눌러 공급자에서 인증하세요. Kubeast로 돌아와 앱이 열리면 설정이 끝났습니다. 실패하면 주소에 `/login?error=<코드>`가 표시되고 auth-service 로그에 `oidc: login failed`가 남습니다(§6).

## 3. 역할 연결

Kubeast는 계정 등급과 클러스터별 역할을 따로 관리합니다.

| 권한 범위 | 값 | 적용 방식 |
| --- | --- | --- |
| 계정 등급 | Admin · 커스텀 역할 · Member · Pending | Admin은 모든 권한을 가집니다. Member는 승인된 계정으로, 클러스터별로 권한을 부여받습니다. Pending은 관리자 승인 대기 상태입니다. 로그인은 가능하지만 API 요청은 403으로 거절됩니다 |
| 클러스터별 부여 | Read · Write · Admin(클러스터마다) | 대상 클러스터에서 수행할 수 있는 작업을 정합니다. 권한의 최종 상한은 클러스터 RBAC입니다([cluster-requirements §1](cluster-requirements.md)) |

공급자 그룹별로 계정 등급과 클러스터 역할을 지정하세요.

```yaml
auth:
  oidc:
    claims:
      groups: groups                       # ID 토큰의 그룹 클레임 이름
    roleMapping:                           # <그룹>=<Admin|Member|커스텀 역할>
      - kubeast-admins=Admin
      - engineering=Member
    clusterGroupPrefix: "kubeast:cluster:" # 그룹 이름이 <접두><클러스터 id>:<Read|Write|Admin>이면 그 부여
    clusterGroupMapping:                   # 이름을 그렇게 못 짓는 그룹(Google 그룹 메일, Entra 그룹 ID)
      - platform@example.com=prod:Read
    syncRoles: true
```

- 사용자가 여러 그룹에 속하면 범위별로 가장 높은 권한을 적용합니다. 계정 등급은 Admin > 커스텀 > Member > Pending 순이고, 각 클러스터의 역할은 Admin > Write > Read 순입니다.
- `syncRoles: true`이고 토큰에 그룹 클레임이 있으면 로그인할 때마다 그룹 매핑을 다시 적용합니다. 공급자에서 그룹을 제거하면 다음 로그인 때 해당 권한이 사라지고, 매핑과 일치하는 그룹이 없으면 `defaultRole`을 적용합니다. Google처럼 토큰에 그룹 클레임이 없으면 관리자가 화면에서 부여한 권한을 유지합니다.
- Namespace 단위로 권한을 제한하려면 커스텀 역할을 사용하고 `auth.impersonation.customRoles`의 `namespaces`에 범위를 지정하세요.
- 승인 대기 화면의 안내 문구는 설치에 따라 다릅니다.
  - 로그인할 때마다 그룹으로 역할을 다시 맞추는 설치: "관리자에게 그룹 추가를 요청하세요"
  - 그 밖의 설치: "관리자가 역할을 부여하면 다시 로그인하세요"
  - 그룹에 따라 역할을 정하는 설치인지는 `GET /api/v1/auth/oidc/config`의 `roles_from_groups`에서 확인할 수 있습니다. `syncRoles`를 켜고 그룹 클레임을 제공하는 공급자를 사용하거나 Google에서 `googleGroups`를 켠 경우에 해당합니다.

### 그룹에서 얹는 묶음 주기

얹는 묶음(addon)은 한 사람의 한 클러스터 역할 위에 더하며 역할은 그대로입니다([기능](features.md) "얹는 묶음"). 지금은 `dashboard-write` 하나입니다. 그룹으로 줄 수 있어서, 어떤 클러스터에서 Read인 사람이 그 클러스터의 대시보드를 고칠 수 있습니다. 설정 둘은 기본이 비어 있습니다.

이 설정에 적은 그룹에 들어갈 수 있는 사람은, 그 클러스터에 부여가 있으면 그 클러스터의 대시보드를 쓸 수 있습니다. 관리자만 만들고 채울 수 있는 그룹을 적고, 사람들이 스스로 만들거나 들어갈 수 있는 그룹은 적지 마세요.

```yaml
auth:
  oidc:
    clusterAddonGroupPrefix: "kubeast:addon:"  # 그룹 이름이 <접두><클러스터 id>:<묶음>이면 그 묶음
    clusterAddonGroupMapping:                  # 그 밖의 그룹 이름. 한 그룹을 클러스터마다 한 줄씩 쓸 수 있음
      - dev=alpha:dashboard-write
      - dev=beta:dashboard-write
```

- **둘 다 비어 있으면** SSO는 묶음을 건드리지 않습니다. 역할은 그룹에서 받고 묶음은 관리자가 손으로 줍니다. SSO가 부여를 없애면 그 위의 묶음도 같이 없어집니다.
- **하나라도 있고 `syncRoles: true`이면** 그룹이 정본입니다. 그룹이 온 로그인마다 역할을 맞춘 뒤 그 사람의 모든 부여의 묶음을 그룹대로 맞춥니다. 관리자가 손으로 준 것도 그룹에 없으면 다음 로그인 때 빠집니다.
- **그룹에서 빼면 그룹이 온 다음 로그인 때 반영됩니다.** 역할과 같습니다. 그 로그인이 그 사람의 다른 세션을 끝냅니다. 그때까지는 가진 것이 남으므로 급하면 관리자가 손으로 뺍니다.
- 부여가 없는 클러스터, 네임스페이스로 한정된 부여, 기한이 지난 임시 부여에는 그룹이 묶음을 주지 않습니다. auth-service가 경고를 남기고 로그인은 계속됩니다. 임시 부여는 역할은 그대로 두고 묶음은 그룹대로 맞춥니다.
- 항목이 `<그룹>=<클러스터 id>:<묶음>` 꼴이 아니거나, 모르는 묶음이거나, 접두가 `clusterGroupPrefix`나 `teamSync.prefix`와 겹치거나, `teamSync.mapping`의 그룹이 그 접두로 시작하면 차트는 렌더를, auth-service는 시작을 거절합니다. 등록되지 않은 클러스터 id는 거절하지 않습니다. auth-service가 시작할 때 경고하고 로그인 때 건너뜁니다.
- 묶음 접두의 그룹은 팀이 되지 않습니다. 매핑에 적은 그룹이 팀이 되는지는 매핑이 없을 때와 같습니다.
- 바뀔 때마다 감사 행 `user.cluster_addon.set`에 앞뒤 목록과 `via: oidc`가 남습니다. 그룹이 정본인지는 `GET /api/v1/auth/oidc/config`의 `addons_from_groups`에 나오고, `GET /api/v1/auth/admin/oidc/groups?email=`은 그 사람의 그룹이 주는 묶음도 보여 줍니다(부여가 있는지는 보지 않습니다).

### 그룹에서 팀 만들기

`auth.oidc.teamSync.enabled`(기본 꺼짐)를 켜면 로그인할 때마다 그 사람의 그룹이 그 사람의 팀이 됩니다. 이렇게 만든 팀은 SSO 팀이며 Teams 화면에 표시됩니다. 멤버는 공급자가 그 그룹에 넣은 사람이고, 대시보드를 팀과 공유할 때 쓰입니다([대시보드](dashboards.md)). 팀은 팀과 공유한 대시보드를 누가 보는지만 정합니다. 역할, 클러스터 권한, 토큰은 바뀌지 않습니다.

- **어떤 그룹이 팀이 되나.** `prefix`와 `mapping`이 둘 다 비어 있으면(기본) 그룹 클레임의 모든 그룹이 값 그대로의 이름으로 팀이 됩니다. 단 `roleMapping`의 그룹과 클러스터 권한 그룹(`clusterGroupPrefix`, `clusterGroupMapping`)은 뺍니다. 둘 중 하나라도 채우면 `prefix`로 시작하는 그룹(값에서 접두를 뗀 나머지가 팀 이름)이나 `mapping`(`"<그룹 값>=<팀 이름>"`)에 적은 그룹만 팀이 됩니다. 값이 이름이 아닐 때(Entra 그룹 ID, Google 그룹 메일은 소문자로 적음)는 `mapping`을 씁니다. `mapping`에 없는 값은 값 그대로가 팀 이름입니다. `mapping`의 항목은 모두 `<그룹 값>=<팀 이름>` 꼴이어야 하고 한 팀 이름은 한 번만 쓸 수 있습니다. 어기면 차트가 렌더를 거부하고, 그런 값(`OIDC_TEAM_GROUP_MAPPING`)으로 시작한 auth-service는 동기화를 끄고 까닭을 로그에 남깁니다. 버려진 항목 때문에 `mapping`이 비면 모든 그룹이 팀이 되기 때문입니다.
- **Google 그룹을 쓰면 필터를 정하세요.** `googleGroups`를 쓰면 `prefix`나 `mapping`을 꼭 정하세요. 비워 두면 직원이 만든 아무 그룹이나 팀이 되어 대시보드 공유 목록에 뜹니다.
- **필터가 비어 있으면 그룹 이름이 다 보입니다.** `prefix`와 `mapping`이 비어 있으면 회사 그룹 이름이 전부 팀으로 만들어지고, 대시보드 편집자는 공유할 때 그 이름 목록을 모두 봅니다.
- **그룹은 적을수록 좋습니다.** 공급자가 Kubeast용 그룹만 보내게 하세요. Keycloak은 클라이언트 스코프의 Group Membership 매퍼, Entra는 "Groups assigned to the application"입니다. Keycloak의 "Full group path"를 켜면 값이 `/a/b` 꼴이 됩니다. 이 설정을 바꾸면 모든 값이 바뀌어 팀이 새로 만들어지고 옛 팀의 공유는 쓸 수 없게 됩니다.
- **한도.** 한 번의 로그인에서 팀이 되는 그룹이 `maxGroups`(기본 200, Entra 토큰 한도와 같음)보다 많으면 그 로그인은 새 팀을 만들지 않고 새 소속도 더하지 않지만, 공급자가 더는 보내지 않는 소속은 지우며 감사 행에 `over_max_groups`가 남습니다. 로그인은 그대로 됩니다. 팀 이름은 100자까지이고, 두 그룹이 같은 이름이면 하나만 씁니다. SSO 팀은 모두 1000개까지입니다.
- **언제.** OIDC 로그인 때만입니다. 그룹에서 빠진 사람은 다음 로그인에 그 팀에서 빠집니다. API 키는 마지막 로그인 때의 팀을 그대로 씁니다. 그룹을 모르면(그룹 클레임이 없거나 Google 조회 실패) 아무것도 바꾸지 않습니다. 동기화가 실패하면 팀은 그대로이고 로그인은 계속되며, 감사 로그에 들어가고 나온 팀 이름이 적힌 `user.team.sync` 행(실패나 한도를 넘은 로그인은 `failure`)이 남습니다.
- **공급자가 사람을 정하는 그룹만.** 누구나 들어갈 수 있는 그룹은 누구나 들어갈 수 있는 팀이 됩니다. 관리자가 멤버를 정하는 그룹만 쓰세요.
- **손으로는.** SSO 팀에는 사람을 손으로 넣을 수 없고 이름도 못 바꿉니다. 관리자는 Teams 화면에서 지울 수 있고(먼저 묻습니다) 그 팀과 공유한 대시보드의 공유도 같이 없어집니다. 멤버가 다시 로그인하면 새 팀이 만들어지고 옛 공유는 돌아오지 않습니다.
- **Google과 Entra.** Google은 `googleGroups`, Entra의 그룹 초과는 `entraGroups`가 필요합니다. 둘 다 로그인 때 그룹을 읽고 같은 규칙이 적용됩니다. `GET /api/v1/auth/admin/oidc/groups?email=`은 그 사람이 얻을 팀도 보여 줍니다.

```yaml
auth:
  oidc:
    teamSync:
      enabled: true
      prefix: ""                    # mapping도 비어 있으면 역할·클러스터 그룹 빼고 모든 그룹
      mapping: ["3f1c0a52-0000-0000-0000-000000000000=platform"]
      maxGroups: 200
```

## 4. 공급자별

### 본인 다시 확인

API 키를 만들거나 MCP 클라이언트를 허락하기 전에, 본인임을 증명한 지 `auth.recentSignInMinutes`([설정](configuration.md))보다 오래된 사람에게 다시 확인합니다. SSO에서는 `max_age=60`과 `auth.oidc.reauthPrompt`의 `prompt`를 붙여 공급자에 한 번 다녀옵니다. 공급자가 `auth_time`을 `basic` 스코프로 보낸다면 그 스코프를 두세요.

| 공급자 | `auth.oidc.reauthPrompt` | 알아 둘 것 |
|---|---|---|
| Keycloak | `auto`(기본, `login`을 보냄) | 클라이언트의 `basic` 스코프를 두세요. `auth_time`이 여기서 나옵니다. Keycloak 뒤에 다른 공급자를 두었으면 그 ID 공급자 설정의 **Prompt**를 `select_account`로 두세요. **Pass max_age**를 켰는데 위쪽 공급자가 `auth_time`을 안 주면 로그인이 실패합니다. |
| Microsoft Entra ID | `auto`(기본, `login`을 보냄) | `auth_time`은 선택 클레임입니다. Token configuration에서 더하세요. |
| Google | `auto`(기본, `select_account`를 보냄) | Google은 `prompt=login`을 받지 않고 `auth_time`도 보내지 않습니다. 계정을 고르는 것이 확인의 전부입니다. |

마지막 수단으로 `auth.recentSignInMinutes: 0`이면 아무것도 묻지 않습니다.

### Keycloak

- 클라이언트:
  - Client authentication 켬(confidential)
  - Standard flow
  - Valid redirect URIs = 위 callback
  - (고급) PKCE method S256
- 그룹: 클라이언트 전용 scope(또는 기본 scope)에 **Group Membership** 매퍼를 추가합니다.
  - Token Claim Name `groups`
  - **Full group path**를 끄세요. 켜면 `/kubeast-admins`처럼 그룹 이름 앞에 `/`가 붙어 `roleMapping`과 일치하지 않습니다.
  - Add to ID token 켬
- `issuerUrl`: `https://<keycloak>/realms/<realm>`.
- Keycloak이 8443처럼 443 이외의 포트에서만 요청을 받는다면 `auth.oidc.egress`에 Keycloak 주소와 포트로 나가는 NetworkPolicy 규칙을 추가하세요. auth-service가 기본으로 연결할 수 있는 포트는 443과 6443입니다.
- 확인함(2026-11-29, Keycloak 26.8.2): 렐름을 위와 같이 설정하고 다음 동작을 확인했습니다(e2e `oidc-keycloak.spec.ts`, `e2e/scripts/oidc-keycloak.sh up`).
  - 렐름: [`deploy/kind/keycloak-realm.json`](../../deploy/kind/keycloak-realm.json) — 그룹 `sre`·`dev`·`viewer`, PKCE S256 필수
  - 그룹이 계정 등급과 클러스터 역할로 연결됩니다.
  - 그룹이 없는 사람은 Pending이 됩니다.
  - Keycloak에서 그룹을 옮기면 다음 로그인 때 클러스터 역할이 바뀌고 `user.cluster_role.set`(`via: oidc`)이 남습니다.
  - Kubeast에서 로그아웃하면 Kubeast 세션만 끝나고 Keycloak 세션은 남습니다. 그래서 같은 브라우저에서 다시 로그인하면 비밀번호를 묻지 않습니다.

### Google

- Google Auth Platform → Branding(User type **Internal**) → Clients → Web application, Authorized redirect URI = 위 callback.
- `issuerUrl: https://accounts.google.com`을 설정하고 `allowedDomains: [<Workspace 도메인>]`으로 도메인을 제한하세요. 도메인을 지정하지 않으면 어떤 Google 계정으로 로그인해도 Pending 계정이 생깁니다.
- Google ID 토큰에는 그룹이 없습니다. 다음 두 방법 중 하나로 역할을 연결하세요.
  - 관리자가 User Management에서 역할을 부여합니다(기본 `defaultRole: Pending` → 승인). 그룹 클레임이 없으므로 `syncRoles`가 이 역할을 덮어쓰지 않습니다.
  - `auth.oidc.googleGroups.enabled: true` — 로그인할 때 Admin SDK Directory API로 사용자의 Workspace 그룹을 읽고, 매핑에 해당하는 그룹만 적용합니다.
    - 서비스 계정에 Workspace 관리자 역할인 **Groups Reader**를 부여하세요. 도메인 전체 위임은 사용하지 않습니다.
    - 자격 증명은 Secret의 `credentials.json`에 둡니다. Workload Identity Federation이면 키 없이 `tokenAudience`를 설정합니다.
    - `domain`에는 Workspace 도메인을 넣습니다.
    - 미리 보기: `GET /api/v1/auth/admin/oidc/groups?email=<메일>`
    - Google 그룹 이름은 이메일 주소이므로 `clusterGroupMapping`으로 매핑하세요.

### Microsoft Entra ID

- 앱 등록에서 Web redirect URI를 위 callback으로 지정하고 client secret을 발급하세요. 발급자 주소는 `issuerUrl: https://login.microsoftonline.com/<tenant-id>/v2.0`입니다.
- 그룹 클레임(Token configuration → groups claim)에는 기본적으로 그룹 객체 ID가 들어갑니다. `clusterGroupMapping`·`roleMapping`에도 그룹 이름 대신 ID를 지정하세요.
- Entra ID 토큰에는 그룹을 최대 200개까지 담을 수 있습니다. 사용자가 더 많은 그룹에 속하면 그룹 목록 대신 `_claim_names`와 `_claim_sources`가 들어갑니다(groups overage). 그룹 정보 없이 로그인하면 새 계정에는 `defaultRole`이 적용되고 기존 계정에는 이전 그룹에서 받은 역할과 클러스터 권한이 남게 됩니다. 이를 방지하기 위해 Kubeast는 `syncRoles` 값과 관계없이 `oidc_groups_overage`로 로그인을 거절합니다(§6).
  - `auth.oidc.entraGroups.enabled`를 켜면(기본 꺼짐) Microsoft Graph에서 그룹을 조회해 로그인을 진행할 수 있습니다. 이 기능을 사용하지 않을 때는 다음 두 방법 중 하나로 설정하세요.
  - 애플리케이션에 할당한 그룹만 전송하려면 groups claim에서 **Groups assigned to the application**을 선택하세요(매니페스트의 `groupMembershipClaims: ApplicationGroup`). 매핑할 그룹을 엔터프라이즈 애플리케이션에 할당하세요. 중첩 그룹은 포함되지 않습니다.
  - 앱 역할을 사용하려면 앱 등록에서 역할을 만들어 사용자나 그룹에 할당하세요. `auth.oidc.claims.groups: roles`를 설정하고 `roleMapping`·`clusterGroupMapping`에는 그룹 대신 앱 역할 값을 지정하세요.
- Microsoft Graph에서 그룹 읽기(`auth.oidc.entraGroups`): ID 토큰에 그룹 목록 없이 `_claim_names`에 클레임 이름만 있으면 auth-service가 로그인 시 받은 액세스 토큰으로 사용자 그룹을 조회합니다(`POST https://graph.microsoft.com/v1.0/me/getMemberGroups`). 조회한 그룹 중 `roleMapping`·`clusterGroupMapping`·`clusterGroupPrefix`·`clusterAddonGroupMapping`·`clusterAddonGroupPrefix`에서 사용하는 그룹을 역할 매핑에 반영한 뒤 로그인을 계속합니다. 토큰에 그룹 목록이 들어 있으면 Graph를 조회하지 않습니다.
  - Microsoft Graph에서 그룹을 조회하려면 액세스 토큰에 위임 권한 `User.Read`가 필요합니다. scope에 이 권한을 추가하세요(`auth.oidc.scopes: [openid, email, profile, User.Read]`).
  - `securityGroupsOnly: true`(기본)이면 groups claim의 **Security groups**와 같이 보안 그룹만 조회합니다. `false`이면 사용자가 속한 모든 그룹을 조회합니다.
  - `graphUrl`에는 Microsoft Graph 주소를 지정하세요. 국가별 클라우드를 사용하면 해당 클라우드의 주소를 지정합니다. auth-service는 리다이렉트를 따라가지 않으므로 토큰을 지정한 주소에만 전송합니다.
- Graph 조회가 실패하거나 5초 안에 응답을 받지 못하면 그룹 조회를 껐을 때와 마찬가지로 `oidc_groups_overage`로 로그인을 거절합니다. 로그인 감사 기록의 `after.groups_lookup`에서 성공 결과(`microsoft graph ok: <읽은 수>, <매핑된 수>`) 또는 `failed:`와 실패 사유를 확인할 수 있습니다.
- 메일함이 없는 계정의 ID 토큰에는 `email` 클레임이 없어 로그인이 `oidc_no_email`로 거절됩니다. 해당 계정을 허용하려면 `auth.oidc.claims.email: preferred_username`으로 설정해 사용자 계정 이름(`이름@<테넌트 도메인>`)을 읽고 `allowedDomains`에 테넌트 도메인을 지정하세요.
  - 이 설정은 모든 로그인에 적용됩니다. 메일 주소와 사용자 계정 이름이 다른 사용자는 변경 전과 다른 계정으로 로그인합니다.
  - Microsoft는 이 클레임의 값이 바뀔 수 있다고 명시합니다. Entra ID에서 사용자 계정 이름을 변경하면 Kubeast는 새 계정으로 인식합니다.

### Okta

- OIDC Web Application을 등록하고 Sign-in redirect URI를 위 callback으로 지정하세요. `issuerUrl`에는 사용할 authorization server의 주소를 입력하세요(예: `https://<org>.okta.com/oauth2/default`).
- 그룹을 사용한다면 authorization server에 groups claim을 만들고 **ID Token**에 **Always**로 포함하세요. **Always**를 선택하지 않으면 해당 claim을 요청한 토큰에만 그룹이 포함됩니다. 그룹이 없는 토큰으로 로그인하면 `defaultRole`을 적용합니다.
- org authorization server(`issuerUrl: https://<org>.okta.com`)를 쓰거나 claim을 `groups` scope에 묶었다면 `auth.oidc.scopes`에 `groups`를 더하세요.
- claim의 filter로 필요한 그룹만 선택하세요(예: **Starts with** `kubeast-`). 토큰에 넣을 수 있는 그룹은 최대 100개입니다. 한도를 넘으면 Okta가 로그인을 거절하고 Kubeast에 `oidc_denied`가 표시됩니다.

## 5. Kubernetes 쪽

Kubeast는 impersonation으로 로그인한 사용자의 요청을 대상 클러스터에 전달합니다. 클러스터가 받는 신원은 사용자 이메일과 역할에 해당하는 그룹 `kubeast:viewer`/`operator`/`admin`입니다.
공급자 그룹이 클러스터 RBAC으로 직접 전달되지는 않습니다.
직접 가입한 계정이 승인 대기 중일 때 공급자로 로그인하면 Kubeast가 기존 비밀번호를 삭제하고 토큰을 만료시킵니다. 가입 양식만으로는 이메일 소유자를 확인할 수 없기 때문입니다. 이때부터 공급자 계정(`auth_source` `oidc`)으로 관리하므로 나중에 승인되더라도 비밀번호로 로그인하거나 관리자 재설정으로 비밀번호를 부여할 수 없습니다.

이전 버전에서 직접 가입한 뒤 공급자로 인계된 계정은 업그레이드 시 마이그레이션 32에서 공급자 계정으로 전환합니다. 인계 후 관리자가 비밀번호를 재설정한 계정도 포함하며 비밀번호가 남아 있으면 토큰도 만료시킵니다. 직접 가입했는지는 감사 로그의 `user.register` 기록으로 판단합니다. 보존 기간이 지나 기록을 삭제했다면 비밀번호 계정으로 남습니다.

롤링 업그레이드 중이나 롤백 후에 이전 버전이 직접 가입 계정을 공급자로 인계했다면 다음 공급자 로그인 때 전환합니다. 단, 로그인 전에 관리자가 승인하고 비밀번호까지 설정했다면 전환하지 않습니다. 마이그레이션이 끝난 뒤 이전 버전에서 새로 가입한 계정에는 직접 가입 표시가 없습니다. 롤링 업그레이드 중에 가입했든 롤백 후에 가입했든 이런 계정은 비밀번호 계정으로 남습니다.

관리자가 직접 만든 계정은 등급이 `Pending`이어도 비밀번호 계정으로 유지합니다. 관리자가 등급을 선택했는지, 역할 동기화에서 `defaultRole`을 적용했는지는 영향을 주지 않습니다. 직접 가입한 계정도 첫 공급자 로그인 전에 관리자가 승인했고 현재 등급이 `Pending`보다 높으면 비밀번호 계정으로 유지합니다. 기존에 두 방식으로 로그인할 수 있었다면 둘 다 계속 사용할 수 있습니다.
클러스터 쪽 바인딩은 [cluster-requirements §1](cluster-requirements.md)을 참고하세요.

## 6. 로그인 실패 코드

| `/login?error=` | 뜻 | 볼 곳 |
| --- | --- | --- |
| `oidc_provider` | discovery 실패(주소·네트워크·TLS) | `issuerUrl`, NetworkPolicy egress, 사설 CA(`customCAs`) |
| `oidc_state` | state 쿠키 없음 또는 불일치 | `cookieSecure`와 접속 스킴(HTTP에서는 Secure 쿠키가 버려짐), 다른 탭, 만료 |
| `oidc_denied` | 공급자가 로그인을 거절하고 `error=`를 반환했습니다 | 공급자의 사용자 할당·동의 상태 |
| `oidc_exchange` | code를 토큰으로 교환하지 못했습니다 | client secret과 redirect URI가 등록값과 일치하는지 확인 |
| `oidc_token` | ID 토큰 없음 또는 검증 실패(서명·audience·만료·nonce) | `clientId`, 시계, 2048비트 미만 공급자 키를 알리는 auth-service 로그(§1) |
| `oidc_account_conflict` | 공급자가 보낸 사용자 이름이 이메일 주소 형식이 아니며 기존 비밀번호 계정의 이름과 일치합니다 | 공급자에서 사용자 이름을 바꾸거나 `claims.email`에 이메일 주소가 들어 있는 클레임을 지정하세요. 기존 계정은 계속 비밀번호로 로그인할 수 있습니다 |
| `oidc_account_off` | 꺼 둔(`admin.enabled: false`) 기본 admin(`admin.email`)의 주소입니다. 계정을 만들거나 고치지 않습니다 | 다른 사람으로 로그인하거나 계정을 다시 켜세요([설정](configuration.md#기본-admin-끄기)) |
| `oidc_no_email` | 이메일 클레임 없음 | scope `email`, `claims.email` |
| `oidc_email_unverified` | `email_verified=false` | 공급자의 메일 확인 |
| `oidc_domain` | 이메일 도메인이 `allowedDomains` 목록에 없습니다 | 허용 도메인 설정 |
| `oidc_email_invalid` | 첫 로그인에 사용한 이름에 콜론·공백·제어 문자가 있어 쿠버네티스 사용자 이름으로 사용할 수 없습니다. `system:`, `eks:`, `kubeast:` 같은 이름은 클러스터 자체 사용자용입니다. 이미 등록된 계정에는 이 검사를 적용해 로그인을 거절하지 않습니다 | `claims.email` |
| `oidc_groups_overage` | ID 토큰의 `_claim_names`에는 그룹 클레임(`claims.groups`) 이름만 있고 실제 목록은 없어 사용자 그룹을 확인할 수 없습니다. Entra ID에서는 소속 그룹이 200개를 넘을 때 이 형식을 사용합니다. Kubeast는 계정을 만들거나 수정하지 않으며 기존 세션도 종료될 때까지 유지됩니다. 클레임 이름은 서버 로그와 실패 기록의 `after.claim`에 남습니다. `auth.oidc.entraGroups`를 켰다면 Microsoft Graph에서 그룹을 받지 못한 경우입니다(`after.groups_lookup`) | Entra ID에서 애플리케이션에 할당한 그룹만 보내거나 `claims.groups: roles`로 앱 역할을 매핑하세요. `auth.oidc.entraGroups`로 그룹을 조회할 수도 있습니다(§4) |
| `oidc_role_missing` | 사용자 그룹의 `roleMapping` 또는 `defaultRole`에 지정한 이름과 정확히 일치하는 역할이 없습니다. 설정에 오타가 있거나 업그레이드에서 역할 이름이 바뀐 경우입니다(0.7.8, [기능](features.md)의 "역할 이름"). 서버 로그와 실패 기록에서 역할 이름(`after.role`)과 설정(`after.setting`)을 확인할 수 있습니다 | 설정값을 Admin → Roles의 역할 이름과 대조하세요. auth-service는 시작할 때 일치하는 역할이 없는 이름마다 해당 설정과 함께 경고를 남깁니다 |
| `oidc_provision` | 계정 생성 또는 역할 반영 실패 | DB |
