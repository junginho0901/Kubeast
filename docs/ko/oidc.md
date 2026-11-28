[English](../oidc.md) | **한국어**

# SSO(OIDC) 설정

Kubeast는 OpenID Connect 공급자(Keycloak, Google, Entra ID, Okta 등) 하나로 로그인할 수 있습니다.
이 문서는 공급자에 클라이언트를 만들고, 차트 값을 넣고, 첫 관리자를 정하고, 그룹을 역할에 연결하는 순서를 안내합니다.
각 값의 정식 설명은 [`helm/kubeast/values.yaml`](../../helm/kubeast/values.yaml)의 `auth.oidc`에 있습니다.

## 1. 동작

- authorization code + PKCE(S256) 흐름을 씁니다. state, nonce, PKCE verifier는 서명한 쿠키에 담습니다.
- ID 토큰은 discovery(`<issuerUrl>/.well-known/openid-configuration`)에서 받은 키로 서명, issuer, audience(`clientId`), 만료, nonce를 확인합니다.
- 공급자의 키 묶음에 있는 2048비트 미만 RSA 키는 쓰지 않습니다(0.8.1부터). auth-service가 그 키를 로그에 남기고(`OIDC: an RSA key of the provider under 2048 bits is not used …`, `kid`와 크기 함께), 그 키로 서명한 ID 토큰은 `oidc_token`으로 거절합니다.
- `email_verified`가 `false`면 로그인을 거부합니다. `allowedDomains`를 설정하면 그 도메인의 메일 주소만 받습니다.
- 계정은 첫 로그인 때 비밀번호 없이 만듭니다. 같은 이메일의 계정이 이미 있으면 그 계정으로 로그인합니다.
- 공급자가 만든 계정은 관리자의 비밀번호 재설정을 거부합니다(400). 재설정으로 비밀번호를 받지 않습니다. 공급자가 넘겨받은 자기 가입 계정(§5)도 같고, 차트의 `admin` 계정(아래)은 거부하지 않습니다.
- 공급자가 만든 계정은 비밀번호로 로그인하지 않습니다. 이전 버전에서 관리자 재설정으로 받은 비밀번호도 같습니다. 답은 틀린 비밀번호와 같은 `Invalid credentials`(401)이고, 감사 행에는 `single_sign_on_account`가 남습니다. 차트의 `admin` 계정(`admin.email`)은 무엇이 만들었든 비밀번호로 로그인하므로, 공급자가 멈췄을 때 들어오는 길로 그대로 남습니다(`auth.passwordLogin: admin-only` 포함). 그 주소 그대로 저장된 계정이 차트의 `admin` 계정이고, 대소문자만 다른 주소의 계정(공급자가 소문자로 바꾼 클레임으로 만든 계정 등)은 다른 계정입니다.
- 주소 꼴이 아닌 이름(`claims.email`을 사용자 이름 클레임으로 둔 경우)은 차트의 `admin`처럼 비밀번호로 만든 계정에 닿지 않습니다. 로그인을 `oidc_account_conflict`로 거부합니다. 공급자가 만든 계정과, 어느 클레임이든 주소 꼴인 값은 전과 같이 로그인합니다.
- `claims.email`을 사용자가 공급자에서 직접 고칠 수 있는 클레임으로 두면 `allowedDomains`를 설정하세요. 주소 꼴 값은 어느 클레임에 있든 공급자가 보증한 값으로 받으므로, 받을 주소를 좁히는 것은 이 목록입니다.
- 성공과 실패 모두 감사 로그에 남습니다. 성공은 `user.login.success`, 실패는 `user.login.failed`와 사유 코드(§6)로 남습니다.

## 2. 공통 순서

1. **공급자에 클라이언트 등록** — 웹 애플리케이션(confidential), redirect URI = `<Kubeast 공개 주소>/api/v1/auth/oidc/callback`, scope `openid email profile`. 그룹을 쓰려면 그룹 클레임이 ID 토큰에 들어오도록 설정하세요(§4).
2. **client secret을 Secret으로**

   ```bash
   kubectl -n <ns> create secret generic kubeast-oidc --from-literal=client_secret='<secret>'
   ```

   그리고 `auth.oidc.existingSecret: kubeast-oidc`를 지정합니다.
   값으로 직접 넣으려면 `clientSecret`을 쓰세요. 그러면 `kubeast-secrets`의 `OIDC_CLIENT_SECRET`에 들어갑니다.
   `secrets.existingSecret`을 쓰는 설치는 그 Secret에 `OIDC_CLIENT_SECRET`을 넣거나 `existingSecret`을 씁니다.
3. **차트 값**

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

4. **사설 CA** — 공급자 인증서를 사내 CA가 서명했다면 `customCAs`에 그 CA를 넣으세요([신뢰할 CA 추가](operations.md#신뢰할-ca-추가-사설-catls-가로채는-프록시)). 넣지 않으면 discovery가 x509 오류로 실패하고, 로그인은 `oidc_provider` 오류로 돌아옵니다.
5. **첫 관리자** — 차트의 `admin` 계정으로 로그인한 뒤(비밀번호는 `kubeast-secrets`의 `DEFAULT_ADMIN_PASSWORD`) Admin → User Management에서 본인 SSO 계정을 Admin으로 바꾸세요. 그룹 매핑(§3)으로 Admin을 준다면 이 단계는 필요 없습니다.
6. **비밀번호 로그인 줄이기** — SSO가 동작하면 `auth.passwordLogin: "admin-only"` 또는 `"off"`로 설정하세요. 앞의 값은 공급자 장애에 대비해 `admin` 계정만 비상 경로로 남깁니다. `admin-only`는 `admin.email`을 적힌 그대로만 엽니다. 대소문자만 다른 주소는 `Password login is disabled`(403)를 받고, 예전에 `admin.email`을 다른 대소문자로 적었을 때 남은 계정도 같으므로 `admin.email`을 적힌 그대로 써서 로그인하세요(그렇게 저장된 계정이 없으면 부팅이 만들고, `reset-admin`이 되살립니다).
7. **확인** — 로그인 화면의 버튼을 눌러 공급자를 거쳐 돌아온 뒤 앱이 열리면 끝입니다. 실패하면 주소가 `/login?error=<코드>`로 바뀌고 auth-service 로그에 `oidc: login failed`가 남습니다(§6).

## 3. 역할 연결

Kubeast 권한은 두 층으로 나뉩니다.

| 층 | 값 | 무엇 |
| --- | --- | --- |
| 계정 등급 | Admin · 커스텀 역할 · Member · Pending | Admin = 모든 권한, Member = 승인된 계정(권한은 클러스터별 부여로 받음), Pending = 로그인은 되지만 API는 403(관리자 승인 대기) |
| 클러스터별 부여 | Read · Write · Admin(클러스터마다) | 그 클러스터에서 할 수 있는 일. 최종 상한은 클러스터 RBAC입니다([cluster-requirements §1](cluster-requirements.md)) |

공급자 그룹을 이 두 층에 연결합니다.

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

- 여러 그룹이 걸리면 넓은 권한을 줍니다. 계정 등급은 Admin > 커스텀 > Member > Pending, 클러스터별로는 Admin > Write > Read 순입니다.
- `syncRoles: true`이고 **토큰에 그룹 클레임이 있으면** 로그인할 때마다 역할을 다시 맞춥니다. 공급자에서 그룹을 빼면 다음 로그인 때 권한도 빠지고, 매핑되는 그룹이 없으면 `defaultRole`이 됩니다. Google처럼 **그룹 클레임이 없으면** 관리자가 화면에서 준 권한을 덮어쓰지 않습니다.
- Namespace 범위 권한은 커스텀 역할(`auth.impersonation.customRoles`의 `namespaces`)로 줍니다.
- 승인 대기 화면의 안내 문구는 설치에 따라 다릅니다.
  - 로그인할 때마다 그룹으로 역할을 다시 맞추는 설치: "관리자에게 그룹 추가를 요청하세요"
  - 그 밖의 설치: "관리자가 역할을 부여하면 다시 로그인하세요"
  - 그룹으로 역할을 맞추는 설치는 `syncRoles`를 켜고 그룹 클레임을 받는 공급자를 쓰거나, Google에서 `googleGroups`를 켠 설치입니다. `GET /api/v1/auth/oidc/config`의 `roles_from_groups`가 이를 알려 줍니다.

## 4. 공급자별

### Keycloak

- 클라이언트:
  - Client authentication 켬(confidential)
  - Standard flow
  - Valid redirect URIs = 위 callback
  - (고급) PKCE method S256
- 그룹: 클라이언트 전용 scope(또는 기본 scope)에 **Group Membership** 매퍼를 추가합니다.
  - Token Claim Name `groups`
  - **Full group path 끔**. 켜면 `/kubeast-admins`처럼 앞에 `/`가 붙어 `roleMapping`과 맞지 않습니다.
  - Add to ID token 켬
- `issuerUrl`: `https://<keycloak>/realms/<realm>`.
- Keycloak이 443이 아닌 포트(8443 등)로만 열려 있으면 `auth.oidc.egress`에 그 주소와 포트로 나가는 NetworkPolicy 규칙을 넣으세요. auth-service는 기본으로 443과 6443으로만 나갑니다.
- 확인함(2026-10-21, Keycloak 26.8.1): 위처럼 설정한 렐름에서 아래 동작을 확인했습니다(e2e `oidc-keycloak.spec.ts`, `e2e/scripts/oidc-keycloak.sh up`).
  - 렐름: [`deploy/kind/keycloak-realm.json`](../../deploy/kind/keycloak-realm.json) — 그룹 `sre`·`dev`·`viewer`, PKCE S256 필수
  - 그룹이 계정 등급과 클러스터 역할로 연결됩니다.
  - 그룹이 없는 사람은 Pending이 됩니다.
  - Keycloak에서 그룹을 옮기면 다음 로그인 때 클러스터 역할이 바뀌고 `user.cluster_role.set`(`via: oidc`)이 남습니다.
  - Kubeast에서 로그아웃하면 Kubeast 세션만 끝나고 Keycloak 세션은 남습니다. 그래서 같은 브라우저에서 다시 로그인하면 비밀번호를 묻지 않습니다.
- 2026-11-28부터 `e2e/scripts/oidc-keycloak.sh`는 Keycloak 26.8.2를 띄웁니다. 이 판으로는 `oidc-keycloak.spec.ts`를 아직 돌리지 않았습니다.

### Google

- Google Auth Platform → Branding(User type **Internal**) → Clients → Web application, Authorized redirect URI = 위 callback.
- `issuerUrl: https://accounts.google.com`, `allowedDomains: [<Workspace 도메인>]`을 설정합니다. 도메인을 지정하지 않으면 어떤 Google 계정이든 Pending 계정이 생깁니다.
- **Google ID 토큰에는 그룹이 없습니다.** 다음 둘 중 하나를 고르세요:
  - 관리자가 User Management에서 역할을 부여합니다(기본 `defaultRole: Pending` → 승인). 이 역할은 `syncRoles`가 덮어쓰지 않습니다.
  - `auth.oidc.googleGroups.enabled: true` — 로그인할 때 Admin SDK Directory API로 그 사람의 Workspace 그룹을 읽어 매핑에 걸리는 그룹만 씁니다.
    - 서비스 계정에는 Workspace 관리자 역할 **Groups Reader**를 주고, 도메인 전체 위임은 쓰지 않습니다.
    - 자격 증명은 Secret의 `credentials.json`에 둡니다. Workload Identity Federation이면 키 없이 `tokenAudience`를 설정합니다.
    - `domain`에는 Workspace 도메인을 넣습니다.
    - 미리 보기: `GET /api/v1/auth/admin/oidc/groups?email=<메일>`
    - Google 그룹은 이름이 메일 주소이므로 `clusterGroupMapping`을 쓰세요.

### Microsoft Entra ID

- 앱 등록 → Web redirect URI = 위 callback, client secret 발급. `issuerUrl: https://login.microsoftonline.com/<tenant-id>/v2.0`.
- 그룹 클레임(Token configuration → groups claim)은 기본으로 **그룹 객체 ID**를 담으므로 `clusterGroupMapping`·`roleMapping`에 ID를 적으세요.
- 토큰에는 그룹이 200개까지 들어갑니다. 그보다 많은 그룹에 든 사람이면 Entra ID는 그룹을 빼고 그 자리에 `_claim_names`와 `_claim_sources`를 보냅니다(groups overage). 이때 Kubeast는 `syncRoles` 값과 상관없이 로그인을 `oidc_groups_overage`로 거부합니다(§6). 그룹 없이 진행하면 첫 로그인은 `defaultRole`을 받고, 이미 있는 계정은 전에 그룹이 준 역할과 클러스터 권한을 그대로 갖기 때문입니다. `auth.oidc.entraGroups.enabled`를 켜면(기본 꺼짐) Kubeast가 대신 Microsoft Graph에서 그룹을 읽습니다(아래). 켜지 않았다면 그룹이 많은 조직은 다음 중 하나를 쓰세요.
  - 애플리케이션에 할당된 그룹만 보내기: groups claim에서 **Groups assigned to the application**(매니페스트의 `groupMembershipClaims: ApplicationGroup`)을 고르고, 매핑할 그룹을 엔터프라이즈 애플리케이션에 할당합니다. 중첩 그룹은 세지 않습니다.
  - 그룹 대신 앱 역할 쓰기: 앱 등록에 앱 역할을 만들어 사용자나 그룹에 할당하고 `auth.oidc.claims.groups: roles`로 둡니다. 그러면 `roleMapping`·`clusterGroupMapping`에는 앱 역할의 값을 적습니다.
- **Microsoft Graph에서 그룹 읽기**(`auth.oidc.entraGroups`): ID 토큰이 그룹을 `_claim_names`에 이름만 적은 로그인이면, auth-service가 그 로그인의 액세스 토큰으로 Microsoft Graph에 그 사람의 그룹을 묻고(`POST https://graph.microsoft.com/v1.0/me/getMemberGroups`) `roleMapping`·`clusterGroupMapping`·`clusterGroupPrefix`가 쓰는 그룹으로 로그인을 이어 갑니다. 그룹을 담은 토큰은 Graph에 아무것도 묻지 않습니다.
  - 액세스 토큰에 Microsoft Graph의 위임 권한 `User.Read`가 있어야 합니다. scope에 더하세요(`auth.oidc.scopes: [openid, email, profile, User.Read]`).
  - `securityGroupsOnly: true`(기본)는 groups claim의 **Security groups**처럼 보안 그룹만 묻고, `false`는 그 사람이 든 그룹을 모두 묻습니다.
  - `graphUrl`은 Microsoft Graph 주소이며, 국가별 클라우드는 그 주소를 넣습니다. auth-service는 그 주소의 리다이렉트를 따라가지 않으므로 토큰은 그 주소로만 갑니다.
  - Graph가 그룹을 주지 않으면(오류, 또는 5초 안에 답이 없음) 읽기를 끈 때처럼 로그인을 `oidc_groups_overage`로 거부합니다. 로그인 행의 `after.groups_lookup`에 읽기 결과가 남습니다(`microsoft graph ok: <읽은 수>, <매핑된 수>`, 또는 `failed:`와 이유).
- 메일함이 없는 계정은 `email` 클레임이 없어 `oidc_no_email`로 로그인이 거부됩니다. 이런 계정으로 로그인하려면 `auth.oidc.claims.email: preferred_username`(사용자 계정 이름, `이름@<테넌트 도메인>`)으로 두고 `allowedDomains`에 테넌트의 도메인을 적으세요. 그러면 모든 로그인이 이 클레임을 읽으므로, 메일 주소와 사용자 계정 이름이 다른 사람은 전과 다른 계정으로 로그인합니다. Microsoft는 이 클레임이 바뀔 수 있다고 하므로, Entra ID에서 이름이 바뀐 사람은 Kubeast에서 새 계정이 됩니다.

### Okta

- OIDC Web Application, Sign-in redirect URI = 위 callback. `issuerUrl`에는 사용하는 authorization server 주소를 넣습니다(`https://<org>.okta.com/oauth2/default` 등).
- 그룹을 쓰려면 authorization server에 groups claim을 만들고 **ID Token**에 넣되 **Always**로 두세요. **Always**가 아니면 그 claim을 요청한 토큰에만 들어가므로 그룹 없이 로그인합니다(`defaultRole`).
- org authorization server(`issuerUrl: https://<org>.okta.com`)를 쓰거나 claim을 `groups` scope에 묶었다면 `auth.oidc.scopes`에 `groups`를 더하세요.
- claim의 filter는 좁게 두세요(예: **Starts with** `kubeast-`). 토큰에는 그룹이 100개까지 들어가고, 그보다 많으면 Okta가 로그인을 거부해 `oidc_denied`로 돌아옵니다.

## 5. Kubernetes 쪽

로그인한 사람의 요청은 대상 클러스터에 **그 사람 이메일 + 그룹 `kubeast:viewer`/`operator`/`admin`**으로 전달됩니다(impersonation).
공급자 그룹이 클러스터 RBAC으로 직접 넘어가지는 않습니다.
승인을 기다리는 자기 가입 계정(가입 화면이 만든 계정)에 로그인이 닿으면 그 계정의 비밀번호를 지우고 토큰을 끝냅니다. 가입은 주소의 주인임을 증명하지 않기 때문입니다. 그리고 그 계정은 공급자가 만든 계정(`auth_source` `oidc`)이 됩니다. 승인된 뒤에도 비밀번호 로그인은 그 계정을 거부하고, 관리자 재설정은 비밀번호를 주지 않습니다. 이전 버전이 이렇게 넘겨받은 자기 가입 계정은 업그레이드 때(마이그레이션 32) 그렇게 되고, 그 뒤 관리자 재설정으로 받은 비밀번호가 있어도 같으며, 비밀번호가 있으면 토큰이 끝납니다. 업그레이드는 `user.register` 행으로 자기 가입 계정을 알아보므로, 감사 보관 기간 정리가 그 행을 이미 지운 계정은 비밀번호 계정으로 남습니다. 롤링 업그레이드 중이나 되돌린 뒤에 이전 버전이 넘겨받은 자기 가입 계정은 다음 공급자 로그인 때 그렇게 됩니다. 그 전에 관리자가 승인하고 비밀번호를 주었으면 그렇지 않습니다. 업그레이드의 마이그레이션이 돈 뒤에 이전 버전이 만든 자기 가입 계정(롤링 업그레이드 중이나 되돌린 뒤)은 자기 가입 표시가 없어 비밀번호 계정으로 남습니다. 관리자가 만든 계정은 계정 등급이 무엇이든(`Pending` 포함, 관리자가 고른 것이든 역할 동기화의 `defaultRole`이든) 비밀번호 계정으로 남고, 공급자가 닿기 전에 관리자가 승인한 자기 가입 계정도 `Pending`보다 높은 등급인 동안은 같으므로, 두 길로 로그인하던 사람은 둘 다 그대로 씁니다.
클러스터 쪽 바인딩은 [cluster-requirements §1](cluster-requirements.md)을 참고하세요.

## 6. 로그인 실패 코드

| `/login?error=` | 뜻 | 볼 곳 |
| --- | --- | --- |
| `oidc_provider` | discovery 실패(주소·네트워크·TLS) | `issuerUrl`, NetworkPolicy egress, 사설 CA(`customCAs`) |
| `oidc_state` | state 쿠키 없음 또는 불일치 | `cookieSecure`와 접속 스킴(HTTP에서는 Secure 쿠키가 버려짐), 다른 탭, 만료 |
| `oidc_denied` | 공급자가 거부(`error=` 응답) | 공급자 쪽 사용자 할당·동의 |
| `oidc_exchange` | code → 토큰 교환 실패 | client secret, redirect URI 일치 |
| `oidc_token` | ID 토큰 없음 또는 검증 실패(서명·audience·만료·nonce) | `clientId`, 시계, 2048비트 미만 공급자 키를 알리는 auth-service 로그(§1) |
| `oidc_account_conflict` | 공급자의 이름이 주소 꼴이 아니고 비밀번호로 만든 계정과 같음 | 공급자에서 이름을 바꾸거나 `claims.email`을 주소가 든 클레임으로 지정. 그 계정의 비밀번호 로그인은 그대로입니다 |
| `oidc_no_email` | 이메일 클레임 없음 | scope `email`, `claims.email` |
| `oidc_email_unverified` | `email_verified=false` | 공급자의 메일 확인 |
| `oidc_domain` | `allowedDomains` 밖 | 값 |
| `oidc_email_invalid` | 첫 로그인의 이름이 쿠버네티스 사용자 이름이 될 수 없음: 콜론(`system:`, `eks:`, `kubeast:` 등은 클러스터 자체 사용자의 몫입니다)·공백·제어 문자가 있습니다. 이미 있는 계정은 거절하지 않습니다 | `claims.email` |
| `oidc_groups_overage` | ID 토큰이 그룹 클레임(`claims.groups`)을 담지 않고 `_claim_names`에 이름만 적음. Entra ID는 200개보다 많은 그룹에 든 사람에게 이렇게 보내므로 그 사람의 그룹을 알 수 없습니다. 계정을 만들거나 바꾸지 않고, 그 사람이 이미 가진 세션은 끝날 때까지 그대로입니다. 서버 로그와 실패 행(`after.claim`)에 그 클레임 이름이 남습니다. `auth.oidc.entraGroups`를 켰다면 Microsoft Graph가 그룹을 주지 않을 때 이 코드입니다(`after.groups_lookup`) | Entra ID: 애플리케이션에 할당된 그룹, `claims.groups: roles`로 앱 역할, 또는 `auth.oidc.entraGroups`(§4) |
| `oidc_role_missing` | `roleMapping`(그 사람의 그룹)이나 `defaultRole`이 주는 이름 그대로인 역할이 없음: 설정의 오타이거나 업그레이드로 역할 이름이 바뀜(0.7.8, [기능](features.md)의 "역할 이름"). 서버 로그와 실패 행(`after.role`, `after.setting`)에 둘 다 남습니다 | 그 값을 Admin → Roles와 비교. auth-service는 시작할 때 그런 이름마다 설정과 함께 경고를 남깁니다 |
| `oidc_provision` | 계정 생성 또는 역할 반영 실패 | DB |
