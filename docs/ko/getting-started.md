[English](../getting-started.md) | **한국어**

# 설치와 첫 설정

## 빠른 시작

모든 컴포넌트 이미지와 Helm 차트는 **GitHub Container Registry(ghcr.io)에 공개 패키지**로 게시되어
있으므로 따로 빌드하지 않고 바로 설치할 수 있습니다. 공개 패키지라 익명 pull에도 rate limit이 없습니다.
설치에는 릴리스된 차트(`oci://ghcr.io/junginho0901/charts/kubeast`)를 쓰세요. 이 차트에 해당 릴리스의 이미지 버전이 들어 있습니다.
저장소에서 받은 소스의 `helm/kubeast`는 개발용이므로 이미지 버전이 릴리스와 맞지 않습니다.

### 옵션 1. 설치 스크립트 (이미 동작 중인 K8s 클러스터)

태그가 붙은 스크립트를 내려받아 내용을 확인한 뒤 실행하세요. 검토하지 않은 스크립트를 `curl | bash`로 바로 실행하지 마세요.

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/junginho0901/Kubeast/v0.8.1/install.sh
less install.sh
bash install.sh
```

옵션:

```bash
# NodePort 변경 (기본 30333)
bash install.sh --node-port 30333

# LoadBalancer (클라우드 환경)
bash install.sh --load-balancer

# 네임스페이스 지정
bash install.sh --namespace my-ns

# 차트 버전 지정
bash install.sh --version 0.8.1
```

> 필요한 것: `kubectl`, `helm`, 접근할 수 있는 Kubernetes 클러스터

### 옵션 2. Helm 직접 사용

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  --namespace kubeast --create-namespace \
  --set ai.openaiApiKey=$OPENAI_API_KEY     # 선택: 나중에 UI에서도 등록 가능

# 가장 가볍게: AI·캐시 없이 콘솔·관리·감사만 (파드 6개, docs/ko/architecture.md "자원 사용량")
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 -n kubeast --create-namespace \
  -f https://raw.githubusercontent.com/junginho0901/Kubeast/v0.8.1/helm/kubeast/values-minimal.yaml
```

### 옵션 3. Docker Compose (클러스터 없이 단일 호스트)

```bash
git clone --branch v0.8.1 --depth 1 https://github.com/junginho0901/Kubeast.git
cd Kubeast

./install-docker.sh
#   --port 9000                             # Gateway 포트 (기본 8000)
#   --uninstall                             # 컨테이너 + 볼륨 모두 제거
```

로그인이 응답하면 스크립트가 주소와 관리자 비밀번호를 출력합니다.

- 로그인하면 Setup 화면이 관리할 클러스터의 kubeconfig를 묻습니다.
  - 그 server 주소는 컨테이너 안에서 닿아야 합니다. `127.0.0.1`이나 `localhost`(kind, minikube)는 컨테이너 자신을 가리킵니다.
  - kind 클러스터라면 `kind get kubeconfig --internal --name <클러스터>`를 붙여 넣고, 클러스터와 통신하는 컨테이너를 kind 네트워크에 연결하세요: `docker network connect kind <폴더>-auth-service-1`, `k8s-service`와 `tool-server`도 같은 방식입니다(`<폴더>`는 내려받은 폴더 이름, 곧 Compose 프로젝트 이름).
- 밖으로 여는 포트는 Gateway 하나뿐입니다. 다른 서비스에는 `docker compose exec`로 들어가세요.
- 스크립트를 다시 실행해도(예: `--port`를 바꿔서) `.env`의 비밀번호와 키는 그대로 둡니다. 데이터베이스 볼륨이 처음 만들 때의 비밀번호를 기억하기 때문입니다.
- 컨테이너를 멈추거나 바꿀 때(`docker compose stop`, 새 이미지로 `up`) Kubeast 서비스마다 마무리할 시간 35초를 줍니다(`stop_grace_period`). 기본 `podShutdown.preStopSeconds: 5`일 때, 터미널 드레인을 하지 않는 파드에 차트가 주는 종료 유예와 같습니다. 여기서는 k8s-service도 드레인하지 않습니다. Compose는 컨테이너를 멈춘 뒤에 다음 컨테이너를 띄우므로 터미널을 넘겨받을 다른 서버가 없습니다. PostgreSQL과 Redis에는 Kubernetes 기본 종료 유예인 30초를 줍니다. Docker 기본값 10초면 서비스가 마무리 도중에 멈추고, PostgreSQL의 종료도 끊길 수 있습니다.

`docker-compose`는 게시된 이미지를 pull합니다. 기본은 내려받은 태그의 버전이며 `KUBEAST_TAG`로 바꿀 수 있습니다. 소스에서 빌드하려면 다음을 실행하세요.

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### 업그레이드

0.8.0에서 0.8.1로 올릴 때는 먼저 [0.8.0에서 0.8.1로 업그레이드](upgrade-0.8.1.md)를, 0.7.9에서 0.8.0으로 올릴 때는 [0.7.9에서 0.8.0으로 업그레이드](upgrade-0.8.0.md)를, 0.7.8에서 0.7.9로 올릴 때는 [0.7.8에서 0.7.9로 업그레이드](upgrade-0.7.9.md)를, 0.7.7에서 0.7.8로 올릴 때는 [0.7.7에서 0.7.8로 업그레이드](upgrade-0.7.8.md)를 읽습니다. 업그레이드 전에 확인할 것, 바뀌는 것, 되돌리는 방법이 있습니다.
[지원 정책](support-policy.md#업그레이드)에 적힌 대로 한 릴리스씩 올리세요. 고침을 받는 릴리스도 거기에 있습니다.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  -n kubeast --reset-then-reuse-values
```

`--reset-then-reuse-values`는 직접 넣은 값을 그대로 두고 새 버전에 생긴 값을 더합니다. `--reuse-values`는 처음 설치한 버전의 기본값을 그대로 써서 뒤 버전에 생긴 값이 빠지고, 이미지도 그 버전에 머뭅니다. 차트는 그런 업그레이드를 이 안내와 함께 멈추고, 릴리스는 그대로 둡니다. `helm show values`에서 복사한 값 파일도 0.7.7부터는 같은 식으로 멈춥니다. 0.7.6 이하에서 복사한 파일은 `chartVersion`이 없지만, 0.7.8부터는 그 안의 `global.imageTag`(그 버전의 태그)로 멈춥니다. 직접 쓰는 값 파일에는 `chartVersion`과 `global.imageTag`를 넣지 마세요. 직접 빌드한 이미지의 `global.imageTag`처럼 릴리스의 `vX.Y.Z`가 아닌 태그는 멈추지 않습니다. 직접 넣은 값을 새 버전이 더는 읽지 않을 때도 업그레이드가 멈추고 대신 넣을 값을 알려 줍니다. 그 값은 값 파일에서 빼세요.

0.7.8로 업그레이드하면 이름이 다른 역할이나 기본 역할과 같은 그룹이 되는 사용자 정의 역할(`Admin` 옆의 `ADMIN`)의 이름을 `<이름>-renamed-<id>`로 바꾸고 그 역할의 클러스터 부여를 지우며, 바뀐 것마다 감사 행을 남깁니다. 무엇이 바뀌는지와 그 뒤에 할 일은 [기능](features.md)의 "역할 이름"에 있습니다. 업그레이드 전에 Kubeast 데이터베이스에서 아래 쿼리(읽기만 함)를 실행하면 이름이 바뀔 역할, 각 역할이 그룹을 함께 쓰는 역할(`same_group_as`), 각 역할의 부여·임시 부여의 복원·대기 중이거나 승인된 접근 요청·계정 등급 수를 볼 수 있습니다. `same_group_as`가 `Pending`인 역할의 계정 등급은 기본 `Pending`으로 옮겨지고, 나머지는 바뀐 이름의 역할에 남습니다.

```sql
WITH b(name, slug) AS (VALUES ('Pending', 'pending'), ('Member', 'member'), ('Read', 'read'), ('Write', 'write'), ('Admin', 'admin')),
s AS (
  SELECT ro.id, ro.name, ro.is_system,
         (SELECT coalesce(string_agg(CASE WHEN p BETWEEN 97 AND 122 OR p BETWEEN 48 AND 57 OR p IN (45, 46, 95) THEN c
                                          WHEN p < 128 THEN '-'
                                          WHEN p < 65536 THEN '~' || lpad(to_hex(p), 4, '0')
                                          ELSE '~~' || lpad(to_hex(p), 6, '0') END, '' ORDER BY i), '')
            FROM unnest(string_to_array(translate(btrim(ro.name, E' \t\n\u000b\f\r\u0085                 　'),
                                                  E'ABCDEFGHIJKLMNOPQRSTUVWXYZİK', 'abcdefghijklmnopqrstuvwxyzik'), NULL))
                 WITH ORDINALITY AS t(c, i),
                 LATERAL ascii(c) AS p) AS slug
    FROM roles ro),
g AS (
  SELECT s.*, b.name AS builtin_name, coalesce(s.name = b.name, false) AS is_builtin,
         coalesce(b.name, first_value(s.name) OVER w) AS keeper, row_number() OVER w AS place
    FROM s LEFT JOIN b ON b.slug = s.slug
  WINDOW w AS (PARTITION BY s.slug ORDER BY coalesce(s.name = b.name, false) DESC, s.is_system DESC, s.id))
SELECT g.id, g.name, g.keeper AS same_group_as,
       (SELECT count(*) FROM user_cluster_roles u WHERE u.role_id = g.id) AS grants,
       (SELECT count(*) FROM user_cluster_roles u WHERE u.restore_role_id = g.id) AS restores,
       (SELECT count(*) FROM access_requests a WHERE a.role_id = g.id AND a.status IN ('pending', 'approved')) AS open_requests,
       (SELECT count(*) FROM auth_users a WHERE a.role_id = g.id) AS account_levels
  FROM g
 WHERE NOT g.is_builtin AND (g.place > 1 OR g.builtin_name IS NOT NULL)
 ORDER BY g.id;
```

마이그레이션이 도는 동안에도 이전 버전의 파드가 요청을 받습니다. 마이그레이션이 커밋하기 직전에 그 파드가 쓴 부여는 바뀐 이름의 역할에 남습니다. 업그레이드 직후, 누군가 바뀐 역할을 다시 부여하기 전에 아래 쿼리로 그런 부여를 볼 수 있습니다. 보통은 아무것도 나오지 않습니다. 나온 부여는 그 역할이 필요하지 않으면 Cluster access에서 지우세요.

```sql
SELECT g.user_id, g.cluster_id, r.name
  FROM user_cluster_roles g JOIN roles r ON r.id = g.role_id
 WHERE r.id IN (SELECT target_id::int FROM auth_audit_logs
                 WHERE actor_user_id = 'system' AND actor_email = 'migration' AND action = 'admin.roles.update');
```

0.7.8로 업그레이드하면 이름에 ASCII가 아닌 글자가 든 역할도 새 그룹을 받습니다. 0.7.7은 그런 글자를 하나마다 `-`로 적었고(`운영팀`은 `kubeast:role:---`), 0.7.8은 `~`와 코드 포인트로 적습니다(`kubeast:role:~c6b4~c601~d300`, [기능](features.md)의 "역할 이름"). 옛 그룹만 허용하고 바인딩한 클러스터는 새 그룹을 허용하고 바인딩할 때까지 그 사람들의 요청을 거부합니다(403). Kubeast가 설치된 클러스터 말고 등록한 모든 클러스터에 사용자 정의 역할 템플릿을 다시 적용하고(`scripts/render-target-rbac.sh`, [클러스터 요구 사항](cluster-requirements.md) §1), 템플릿이 옛 그룹에 만든 바인딩 `kubeast-role-<옛 슬러그>-<ClusterRole>`(`운영팀`을 `view`에 묶었으면 `kubeast-role-----view`)을 지우세요. `kubectl apply`는 그 바인딩을 지우지 않습니다. Kubeast가 설치된 클러스터에서는 `helm upgrade`가 바꿉니다. 모든 클러스터에서 직접 쓴 `kubeast:role:<옛 슬러그>`(impersonation 규칙이나 바인딩)는 새 그룹으로 바꾸세요. 업그레이드 전에 아래 쿼리(읽기만 함)를 실행하면 그런 역할과 각 역할의 0.7.7 그룹·0.7.8 그룹을 볼 수 있습니다. 역할 이름이 모두 ASCII면 아무것도 나오지 않습니다.

```sql
WITH s AS (
  SELECT ro.name,
         string_agg(CASE WHEN p BETWEEN 97 AND 122 OR p BETWEEN 48 AND 57 OR p IN (45, 46, 95) THEN c ELSE '-' END, '' ORDER BY i) AS slug_0_7_7,
         string_agg(CASE WHEN p BETWEEN 97 AND 122 OR p BETWEEN 48 AND 57 OR p IN (45, 46, 95) THEN c
                         WHEN p < 128 THEN '-'
                         WHEN p < 65536 THEN '~' || lpad(to_hex(p), 4, '0')
                         ELSE '~~' || lpad(to_hex(p), 6, '0') END, '' ORDER BY i) AS slug_0_7_8
    FROM roles ro,
         unnest(string_to_array(translate(btrim(ro.name, E' \t\n\u000b\f\r\u0085                 　'),
                                          E'ABCDEFGHIJKLMNOPQRSTUVWXYZİK', 'abcdefghijklmnopqrstuvwxyzik'), NULL))
           WITH ORDINALITY AS t(c, i),
         LATERAL ascii(c) AS p
   GROUP BY ro.id, ro.name)
SELECT name, 'kubeast:role:' || slug_0_7_7 AS group_0_7_7, 'kubeast:role:' || slug_0_7_8 AS group_0_7_8
  FROM s
 WHERE slug_0_7_7 <> slug_0_7_8
 ORDER BY name;
```

0.7.8부터 k8s-service와 tool-server는 자기 사용자로 차트의 Redis에 로그인합니다. `secrets.existingSecret`을 쓰면 그 Secret에 `REDIS_K8S_SERVICE_PASSWORD`, `REDIS_PROBE_PASSWORD`, AI를 켰다면 `REDIS_TOOL_SERVER_PASSWORD`까지 넣고 `redis.acl.existingSecretHasKeys: true`로 둘 때까지 비밀번호 하나를 그대로 씁니다([Redis 사용자](configuration.md#redis-사용자)).

0.7.8부터 `pdb.minAvailable`은 없습니다. 레플리카를 2개 이상으로 두거나 autoscaling의 `minReplicas`가 2 이상인 서비스만 PodDisruptionBudget을 받고, 노드 drain이 그중 한 번에 몇 개를 내보낼 수 있는지는 `pdb.maxUnavailable`(1)이 정합니다. 값에 `pdb.minAvailable`이 남아 있으면 업그레이드가 그렇다고 말하고 멈춥니다. 그 줄을 지우고, 다른 수를 원하면 `pdb.maxUnavailable`을 넣으세요.

0.8.1부터 `POST /api/v1/auth/login`과 `POST /api/v1/auth/refresh`의 응답은 `{"user": …}`이고 토큰이 없습니다. 콘솔에는 할 일이 없습니다. 본문에서 `access_token`을 읽던 스크립트는 토큰을 받지 못하고 다음 요청에서 401을 받습니다. 응답의 `Set-Cookie` 헤더에서 세션 쿠키를 읽게 하거나 API 키를 쓰세요([보안·감사](security-audit.md#로그인)).

**0.7.8부터 기본 모델은 `gpt-4o-mini` 대신 `gpt-6-luna`입니다.** OpenAI는 2027-01-14에 `gpt-4o-mini-2024-07-18`을 종료하고 대체 모델로 `gpt-6-luna`를 안내합니다([deprecations](https://developers.openai.com/api/docs/deprecations)).

- 업그레이드는 저장된 모델 설정의 모델을 바꾸지 않습니다. ai-service가 처음 시작할 때 `ai.model`로 만든 `default-openai` 설정도 그대로입니다. 2027-01-14 전에 **Admin > AI Models**에서 바꾸세요.
- 게이트웨이(LiteLLM 등)는 등록한 모델 이름에만 답합니다. 설정에서 쓰기 전에 게이트웨이에 `gpt-6-luna`를 추가하세요.
- `gpt-6-luna`는 Chat Completions에서 `reasoning_effort: "none"`일 때만 도구를 받습니다. Kubeast는 OpenAI · Azure OpenAI 공급자의 `gpt-6-sol` · `gpt-6-luna`라는 이름에는 모든 호출에 이 값을 보냅니다. 다른 이름으로 `gpt-6-luna`에 닿는 설정(게이트웨이 별칭, 공급자 `custom`, Azure 배포)은 도구 호출이 OpenAI의 400 "Function tools with reasoning_effort are not supported"로 거절되면 그 호출을 `none`으로 다시 보내고, 그 뒤로는 처음부터 `none`을 보냅니다(ai-service 파드마다, 재시작 전까지. [기능](features.md)의 "AI 어시스턴트"). 다른 문구의 거절은 `none`으로 다시 보내지 않습니다. Azure OpenAI와 게이트웨이가 OpenAI와 같은 문구를 쓰는지는 확인하지 않았습니다. 첫 호출부터 보내려면 그 설정의 옵션에 `"reasoning_effort": "none"`을 넣으세요.
- 저장된 설정이 없고 `ai.model`도 직접 넣지 않은 설치(키 없이 `ai.baseUrl`의 게이트웨이를 쓰는 설치)는 업그레이드 뒤 `gpt-6-luna`를 보냅니다. 게이트웨이에 먼저 등록하거나, `ai.model`을 게이트웨이에 있는 이름으로 넣으세요.
- 직접 쓰는 값 파일에 `ai.model: gpt-4o-mini`가 있으면(예: 0.7.7의 `helm show values`에서 복사한 파일) 그대로 남습니다. 2027-01-14 전에 바꾸세요.
- Docker Compose는 `.env`의 `OPENAI_MODEL`을 읽습니다. `install-docker.sh`를 다시 돌려도 이미 있는 `OPENAI_MODEL`과 `OPENAI_BASE_URL`은 그대로 둡니다. 0.7.7 이하가 쓴 `.env`에는 `gpt-4o-mini`가 있으니 2027-01-14 전에 바꾸세요. `ai.model`처럼 저장된 설정이 없을 때만 모델을 정합니다.
- `KUBEAST_TAG`를 v0.7.7 이하로 두면 `OPENAI_MODEL`도 그 이미지가 쓸 수 있는 모델로 두세요. 그 이미지는 `reasoning_effort`를 보내지 않아 `gpt-6-luna`로 가는 도구 호출이 모두 거절됩니다.
- 1M 토큰당 가격: `gpt-6-luna` 입력 $0.10 · 출력 $0.50, `gpt-4o-mini` 입력 $0.15 · 출력 $0.60. `gpt-6-luna`에 입력이 272K 토큰을 넘는 요청은 그 요청 전체가 입력 · 캐시 입력 2배, 출력 1.5배로 청구됩니다. 추론 토큰은 출력으로 청구됩니다([pricing](https://developers.openai.com/api/docs/pricing), [모델](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning](https://developers.openai.com/api/docs/guides/reasoning), 2026-11-15 확인).

**0.8.1부터 auth-service는 2048비트 이상의 RSA 키로만 토큰에 서명합니다.** 키가 더 작으면 시작하지 않고 멈추며, 로그에 키 파일과 그 크기를 남깁니다(`… jwt_private.pem is a 1024-bit RSA key; auth-service signs tokens only with RSA keys of 2048 bits or more …`).

- 차트가 만드는 키(`kubeast-auth-keys`)는 4096비트이고, Docker Compose 볼륨 `auth_keys`에 auth-service가 만드는 키는 2048비트입니다. 이런 설치는 할 일이 없습니다.
- 너무 작을 수 있는 것은 직접 넣은 키뿐입니다. `auth.signingKey.existingSecret`에 지정한 Secret, `kubeast-auth-keys`에 차트가 만든 키 대신 넣은 키, 또는 `auth_keys` 볼륨에 직접 둔 파일입니다.
- 업그레이드 전에 크기를 확인하세요. 아래 명령은 `Public-Key: (2048 bit)` 같은 한 줄만 찍고 키 내용은 찍지 않습니다.

```bash
# K8s / Helm — auth.signingKey.existingSecret에 지정한 Secret, 또는 kubeast-auth-keys
kubectl -n kubeast get secret <your-secret> -o go-template='{{index .data "jwt_private.pem" | base64decode}}' \
  | openssl pkey -pubout | openssl pkey -pubin -noout -text | head -1

# 직접 가진 키 파일
openssl pkey -in jwt_private.pem -pubout | openssl pkey -pubin -noout -text | head -1
```

- 2048비트보다 작으면 새 키를 만들어(`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt_private.pem`) 옛 키가 있던 곳(그 Secret, 또는 Secret을 만드는 곳)에 넣고 auth-service를 다시 시작하세요(`kubectl -n kubeast rollout restart deploy/auth-service`, 또는 `docker compose up -d auth-service`). 옛 키로 서명한 토큰은 모두 쓸 수 없게 되어 모든 사람이 다시 로그인합니다.
- 먼저 업그레이드했다면: Kubernetes에서는 새 auth-service 파드가 데이터베이스를 열기 전에 멈추고 옛 파드가 계속 응답합니다. 키를 바꿀 때까지 auth-service 롤아웃이 끝나지 않습니다. 다른 서비스의 새 파드는 옛 파드가 그 키로 서명한 토큰을 거절하므로(아래), 그 파드들이 응답하기 시작하면 아무도 콘솔을 쓸 수 없습니다. Docker Compose에서는 auth-service가 멈췄다 다시 시작하기를 되풀이하고, 키를 바꾸거나 `KUBEAST_TAG`를 되돌릴 때까지 아무도 로그인할 수 없습니다.

**0.8.1부터 서비스끼리 나눠 쓰는 비밀 값은 32바이트 이상이어야 합니다.** `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN`, 그리고 `features.alertInvestigation`을 켰다면 `ALERT_WEBHOOK_TOKEN`입니다. 이보다 짧은 값을 읽는 서비스는 시작하지 않고 멈추며, 로그에 변수 이름과 길이만 남기고 값은 남기지 않습니다(`… INTERNAL_API_TOKEN is 20 bytes; Kubeast services start only with shared secrets of 32 bytes or more …`).

- 차트가 만드는 값(`kubeast-secrets`)은 40자입니다. `install-docker.sh`는 `AI_APPROVAL_SECRET`을 64자, `INTERNAL_API_TOKEN`을 40자(0.8.1부터 새로 설치하면 64자)로 씁니다. 이런 설치는 할 일이 없습니다.
- 너무 짧을 수 있는 것은 직접 넣은 값뿐입니다. `secrets.existingSecret`에 지정한 Secret에 넣은 값, `kubeast-secrets`에 차트가 만든 값 대신 넣은 값, 또는 Docker Compose `.env`에 직접 쓴 값입니다.
- 업그레이드 전에 길이를 확인하세요. 아래 명령은 키마다 숫자 하나를, Secret에 없는 키는 `not set`을 찍고 값은 찍지 않습니다. `.env`의 따옴표와 값 앞뒤의 공백 · 줄바꿈은 여기서는 세지만 서비스는 세지 않습니다.

```bash
# K8s / Helm — secrets.existingSecret에 지정한 Secret, 또는 kubeast-secrets
for k in AI_APPROVAL_SECRET INTERNAL_API_TOKEN ALERT_WEBHOOK_TOKEN; do
  printf '%s ' "$k"; kubectl -n kubeast get secret <your-secret> -o go-template="{{with index .data \"$k\"}}{{. | base64decode | len}}{{else}}not set{{end}}"; echo
done

# Docker Compose — docker-compose.yml 옆의 .env
for k in AI_APPROVAL_SECRET INTERNAL_API_TOKEN; do
  printf '%s ' "$k"; grep "^$k=" .env | cut -d= -f2- | tr -d '\n' | wc -c
done
```

- 32보다 작으면 새 값을 만들어(`openssl rand -hex 32`) 옛 값이 있던 곳(그 Secret, 또는 Secret을 만드는 곳, 또는 `.env`)에 넣으세요. 그다음 그 값을 읽는 서비스를 다시 시작하세요: `kubectl -n kubeast rollout restart deploy/auth-service deploy/k8s-service deploy/tool-server deploy/ai-service`(`streams.enabled`면 `deploy/k8s-service-stream`도), 또는 `docker compose up -d`. 모두 다시 시작할 때까지는 옛 값을 가진 파드와 새 값을 가진 파드 사이의 호출이 거절되고, 그때 한 승인은 다시 해야 할 수 있습니다.
- `ALERT_WEBHOOK_TOKEN`을 바꾸면 그 값으로 만드는 클러스터마다의 토큰도 바뀝니다. 새 토큰을 각 Alertmanager의 `http_config`에 넣으세요([클러스터 요구 사항](cluster-requirements.md) §13).
- 먼저 업그레이드했다면: Kubernetes에서는 그 서비스들의 새 파드가 시작하지 않고 멈추고 옛 파드가 계속 응답합니다. 값을 바꿀 때까지 그 롤아웃이 끝나지 않습니다. `migrations.mode: job`이고 `INTERNAL_API_TOKEN`이 짧으면 마이그레이션 Job이 먼저 멈추고(`kubectl -n kubeast logs job/kubeast-migrate`), 업그레이드는 데이터베이스와 워크로드를 바꾸기 전에 거기서 실패합니다. Docker Compose에서는 그 서비스들이 값을 바꾸거나 `KUBEAST_TAG`를 되돌릴 때까지 멈췄다 다시 시작하기를 되풀이합니다.

**0.8.1부터 2048비트 미만 RSA 키로는 토큰을 확인하지 않습니다.** `auth.oidc.enabled`를 켜고, 공급자가 그런 키로 ID 토큰에 서명하는 설치가 해당됩니다. 그 SSO 로그인은 `oidc_token`으로 거절되고, auth-service 로그에 그 키가 남습니다(`OIDC: an RSA key of the provider under 2048 bits is not used …`, `kid`와 크기 함께). `auth.passwordLogin`이 허용하는 비밀번호 로그인은 그대로입니다. 다른 서비스가 Kubeast 자신의 토큰을 확인할 때도 같은 규칙을 씁니다. 서명 키가 2048비트 미만인 설치에서만 바뀌는 것이 있습니다(위).

- 업그레이드 전에 공급자 RSA 키의 크기를 확인하세요(공개 키입니다. 아래 명령은 `kid`마다 비트 크기를 바이트 단위로 찍습니다).

```bash
curl -s "$(curl -s <issuerUrl>/.well-known/openid-configuration | jq -r .jwks_uri)" \
  | jq -r '.keys[] | select(.kty == "RSA") | "\(.kid) \((.n | length) * 6 / 8 | floor * 8)"'
```

- 2048보다 작으면 공급자에 2048비트 이상의 서명 키를 두고, ID 토큰을 그 키로 서명하게 하세요.

### 제거

```bash
helm uninstall kubeast -n kubeast      # K8s
./install-docker.sh --uninstall        # Docker
```

`helm uninstall`은 데이터가 든 것을 남깁니다. 그래서 같은 네임스페이스에 릴리스를 다시 설치하면 이어서 씁니다.

| 남는 것 | 담긴 것 |
|---|---|
| PersistentVolumeClaim `kubeast-postgres-data` | 데이터베이스(`postgresql.persistence.resourcePolicy: keep`) |
| Secret `kubeast-secrets` | 데이터베이스·관리자 비밀번호, values에 넣은 AI 키, 웹훅·내부 토큰 |
| Secret `kubeast-auth-keys` | 로그인 토큰에 서명하는 키 |
| Secret `kubeast-redis-users` | Redis 사용자의 비밀번호([Redis 사용자](configuration.md#redis-사용자)) |
| 레이블 `app.kubernetes.io/managed-by=kubeast`가 붙은 Secret | Kubeast가 등록한 클러스터마다 쓴 것: 그 kubeconfig, 저장소의 인증 헤더 |
| CustomResourceDefinition `modelconfigs.ai.kubeast.io` | 리소스로 쓰는 AI 모델의 종류와 그 리소스 |
| Namespace `kubeast` | Helm은 네임스페이스를 지우지 않습니다 |

`helm uninstall` 뒤에 전부 지우려면:

```bash
kubectl delete namespace kubeast                  # 클레임과 Secret이 같이 지워짐
kubectl delete crd modelconfigs.ai.kubeast.io     # ModelConfig가 전부 같이 지워짐
```

- 데이터베이스 볼륨은 클레임과 같이 지워집니다. StorageClass가 볼륨을 남기면(`reclaimPolicy: Retain`) PersistentVolume도 지우세요.
- 직접 만든 Secret(`secrets.existingSecret`, `auth.signingKey.existingSecret`)과 외부 데이터베이스는 건드리지 않습니다.
- 노드 셸을 켰다면, 노드 셸을 쓴 클러스터마다 네임스페이스 `kubeast-node-shell`이 남습니다([클러스터 요구 사항 §9](cluster-requirements.md#9-노드-셸)).
- Docker: `--uninstall`은 컨테이너와 데이터베이스 볼륨을 지웁니다. 체크아웃 폴더의 `.env`(비밀번호·키가 든 파일)는 직접 지울 때까지 남습니다.

---

## 설치 후 첫 설정

### 1. 접속

- **NodePort**: `http://<노드IP>:30333`
- **포트포워드**: `kubectl -n kubeast port-forward svc/gateway 8000:8000` → `http://localhost:8000`
- **Docker**: `http://localhost:8000`

### 2. 관리자 비밀번호 확인

`admin.password`를 비워 두면 초기 admin 비밀번호는 **설치할 때 무작위로 생성**되고,
**설치 스크립트가 끝날 때 화면에 출력**됩니다.

```text
  Sign in
    ID            admin
    Password      KhHAm7GGGvXiT9ysnOiV     ← 설치 출력에서 바로 확인
```

출력을 놓쳤다면 언제든 다시 조회할 수 있습니다.

```bash
# K8s / Helm — 비밀번호를 그대로 출력합니다(bash, zsh, PowerShell 모두)
kubectl -n kubeast get secret kubeast-secrets -o go-template='{{.data.DEFAULT_ADMIN_PASSWORD | base64decode | println}}'

# Docker — .env 파일의 DEFAULT_ADMIN_PASSWORD
grep DEFAULT_ADMIN_PASSWORD .env
```

비밀번호를 직접 정하려면 설치할 때 `--set admin.password=<원하는비번>`을 넘기세요.

#### admin 계정에 못 들어갈 때

admin 비밀번호를 바꾼 뒤 잊었거나, 로그인 실패로 잠겼거나, Admin 역할을 잃었으면 auth-service가 도는 곳에서 `reset-admin`을 실행하세요. 계정을 위의 비밀번호(Secret의 `DEFAULT_ADMIN_PASSWORD`, Docker는 `.env`)로 되돌리고, Admin 역할을 주고, 잠금을 풀고, 기존 세션을 끊습니다. 지워진 admin 계정은 다시 만듭니다. 비밀번호는 출력하지 않고, 감사 로그(`user.account.recover`)를 남깁니다.

```bash
# K8s / Helm
kubectl -n kubeast exec deploy/auth-service -- /app/server reset-admin

# Docker
docker compose exec auth-service /app/server reset-admin
```

`admin`이 아닌 계정은 `--email <계정>`으로 지정합니다. 공급자가 만든 계정은 Admin 역할과 잠금 해제는 받지만 비밀번호는 받지 않고, 비밀번호 로그인이 거부되므로 계속 공급자로 로그인합니다(무엇이 만들었든 비밀번호로 로그인하는 것은 `admin.email` 계정뿐입니다). 이때 명령의 마지막 줄도 비밀번호 안내 대신 이것을 알려 줍니다. `admin.email` 계정을 공급자가 만들었으면 Account 화면에 Change password가 없으므로, 마지막 줄이 비밀번호를 바꾸는 길로 `POST /api/v1/auth/change-password`를 알려 줍니다. 만들어진 비밀번호 대신 새 비밀번호를 쓰려면 먼저 바꾸고(`helm upgrade … --reset-then-reuse-values --set admin.password=<새 비번>`, Docker는 `.env`의 `DEFAULT_ADMIN_PASSWORD`), auth-service를 다시 띄운 뒤(`kubectl -n kubeast rollout restart deploy/auth-service`, Docker는 `docker compose up -d auth-service`) `reset-admin`을 실행하세요.

### 3. 로그인 후 클러스터 연결 (Connect your cluster)

먼저 `admin` 계정으로 로그인하세요. 등록된 클러스터가 없으면 로그인하자마자 `/setup` 마법사로 이동합니다.
마법사와 그 API에는 관리자 권한이 필요합니다. **로그인한 뒤 바로 비밀번호를 바꾸세요.**

- **In-cluster** — Kubeast가 실행 중인 클러스터에 ServiceAccount 권한으로 자동 연결합니다. 그 클러스터는 이렇게 연결하세요. 그러면 Kubeast가 자기가 도는 클러스터임을 알고 [자기 Namespace를 전역 관리자로 제한](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)합니다. 같은 클러스터를 kubeconfig로 연결해도 `kube-system` UID로 알아봅니다. 한 클러스터는 한 번만 등록됩니다. 같은 클러스터를 In-cluster로든 kubeconfig로든 다시 등록하면 이미 등록된 이름을 알려 주며 거절합니다. kubeconfig의 UID는 그 kubeconfig 자신의 자격 증명으로 읽으므로 `kube-system` Namespace `get` 권한이 필요합니다. 이 권한은 ClusterRole `kubeast-impersonator`에 있습니다([클러스터 요구 사항](cluster-requirements.md) §1). UID를 읽지 못하면 검사를 건너뜁니다. 그 kubeconfig는 UID 없이 등록되고, 그 클러스터를 다시 등록해도 거절하지 않으며, 등록된 클러스터의 새 kubeconfig가 다른 클러스터를 가리켜도 두 UID를 다 읽었을 때만 거절합니다.
- **External** — 다른 클러스터의 kubeconfig를 등록합니다(멀티클러스터). API 서버 주소를 비워 두면 연결을 확인할 때 실제로 접속한 주소가 채워지고, 주소 없이 등록된 클러스터는 **Admin > Clusters**에서 연결 테스트를 하면 채워집니다.

**Kubeast가 도는 클러스터의 역할은 그 클러스터 전체에 대한 쿠버네티스 권한입니다**. Write는 모든 Namespace에서 `edit`으로, Admin은 `cluster-admin`으로 동작합니다.
Kubeast 앱은 로그인 키와 다른 클러스터의 자격 증명이 있는 자기 Namespace를 전역 관리자로 제한하지만, 쿠버네티스를 직접 쓰는 사람은 RBAC으로 따로 막아야 합니다([자세히](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)).

**클러스터 준비물**: Kubeast는 등록한 클러스터에 아무것도 설치하지 않습니다.
권한(RBAC)은 클러스터마다 갖춰야 하고, 그래프, 비용, 정책 보고서 같은 기능은 그 클러스터의 metrics-server, Prometheus, OpenCost, Kyverno 등을 읽습니다.

- [docs/ko/cluster-requirements.md](cluster-requirements.md): 기능마다 무엇이 필요한지, 그것을 찾는 방법, 확인 명령과 예시
- `deploy/examples/target-cluster/`: 예시 값
- `scripts/render-target-rbac.sh`: 등록 클러스터에 줄 권한을 렌더링하는 스크립트

**EKS 클러스터**는 IAM으로 인증합니다.

- Kubeast 파드의 IRSA 롤(`values.yaml`의 `aws.irsaRoleArn`)이 `-r`로 지정한 대상 롤을 AssumeRole합니다.
- 대상 클러스터의 access entry가 그 롤을 Kubernetes 그룹에 매핑합니다.
- 그룹 권한은 `helm/kubeast/files/impersonation-rbac.yaml`에 있습니다.

k8s-service와 tool-server 이미지에 `aws-iam-authenticator`가 들어 있으므로, kubeconfig에는 정적 자격증명 대신 exec 플러그인을 적으세요.

```yaml
users:
- name: kubeast
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: aws-iam-authenticator
      args: ["token", "-i", "<cluster-name>", "-r", "arn:aws:iam::<account>:role/kubeast-target"]
      interactiveMode: Never
```

등록하는 kubeconfig의 exec 명령은 허용 목록(`multicluster.execCommands`, 기본값 `aws-iam-authenticator`)에 있어야 하며, `AWS_ACCESS_KEY_ID` 같은 정적 키를 env에 넣으면 거부됩니다.

### 4. AI 활성화

**Admin > AI Models**에서 OpenAI / Anthropic / Gemini 등의 API 키를 등록하면
AI 어시스턴트가 활성화됩니다.

모델 드롭다운에는 공급자가 그 키와 주소로 알려 주는 모델 목록이 나옵니다.

- ai-service가 Anthropic은 `GET /v1/models`를, 그 밖의 공급자(OpenAI, Gemini, Ollama, OpenAI 호환 게이트웨이)는 `GET {base_url}/models`를 호출합니다.
- 임베딩·음성·이미지 모델은 목록에서 뺍니다.
- 이 조회는 `POST /api/v1/ai/model-configs/models`(관리자 전용)이며, 키와 주소 규칙은 연결 테스트와 같습니다.
- 키가 없거나 목록을 받지 못하면 내장 목록과 그 이유가 표시되고, "모델 이름 직접 입력"도 할 수 있습니다.
- 브라우저는 Kubeast 밖으로 요청을 보내지 않으므로, 내부망에서도 그 설정의 주소(사내 게이트웨이, Ollama)에서 받은 목록이 나옵니다.

모델 주소에는 규칙이 하나 있습니다.

- 공개 주소여야 합니다. 사설 주소로 풀리는 호스트는 `ai.baseUrlAllowedHosts`에 넣으세요. 클라우드 메타데이터 주소는 목록에 있는 호스트여도 거절합니다.
- 설정을 저장·테스트·사용할 때 검사하고, 연결을 열 때마다 그 연결이 쓸 주소로 다시 검사합니다. 그래서 그사이 다른 주소로 풀리는 이름에는 아무것도 보내지 않습니다.
- 그때 채팅은 주소를 밝히지 않고 주소가 거절되었다고만 알립니다. **연결 테스트**와 모델 드롭다운 아래 안내는 어떤 주소인지, 목록으로 풀 수 있는지 알려 줍니다.
- 공급자 내장 주소(`base_url`이 없는 설정)와, 저장된 설정이 없을 때의 차트 `ai.baseUrl`에는 이 규칙이 적용되지 않습니다.
- ai-service 환경에 프록시(`HTTP_PROXY`, `HTTPS_PROXY`)가 있으면 모델 이름은 프록시가 풀므로 연결을 열 때의 검사는 돌지 않습니다. `NO_PROXY`에 있는 호스트는 직접 연결하므로 검사합니다.

AI 없이 콘솔만 쓰려면 `ai.enabled: false`로 설치하세요. 그러면 다음과 같이 동작합니다.

- ai-service, tool-server, ModelConfig 컨트롤러가 배포되지 않습니다.
  - 새 설치에는 CRD도 없습니다.
  - 켰다가 끈 설치에는 CRD와 ModelConfig가 남습니다.
- 게이트웨이의 `/api/v1/ai`는 JSON으로 503을 돌려줍니다.
- 화면은 `/api/v1/cluster/features`의 `ai.enabled`를 보고 AI 채팅, 플로팅 어시스턴트, AI 관리 페이지, MCP 안내를 숨깁니다.

AI를 켠 설치에서도 ai-service는 모델 클라이언트를 처음 만들 때 provider SDK를 불러오고, MCP SDK는 `mcp.enabled`일 때만 불러와 유휴 메모리를 줄입니다.

Anthropic(provider `anthropic`)은 OpenAI 호환 주소가 아니라 Messages API(`/v1/messages`)로 호출합니다.
구현은 `app/services/anthropic_messages.py`에 있고, 응답은 다른 공급자와 같은 모양으로 바꿔 돌려줍니다.

- **샘플링 값**: Claude 4.7 이후 모델과 이름에서 버전을 읽지 못하는 모델에는 `temperature`·`top_p`·`top_k`를 보내지 않습니다. 이 모델들은 기본값이 아닌 값을 받으면 400을 돌려줍니다.
- **thinking**: 모델 기본값을 따르며, Claude 5 계열은 기본으로 켜져 있습니다.
  - API 요건에 따라 도구 호출 사이에는 그 턴의 thinking 블록을 그대로 돌려보냅니다.
  - thinking 토큰도 `max_tokens`에 들어가므로, Claude 5 계열과 이름에 버전이 없는 모델에는 호출부의 `max_tokens`에 4,096을 더해 보냅니다. 이 값은 상한일 뿐이고 실제로 쓴 만큼만 과금됩니다.
- **프롬프트 캐시**: 자동 캐시(`cache_control`)가 기본으로 켜져 있으며, 모델 설정 옵션 `prompt_cache: false`로 끌 수 있습니다. 사용량의 입력 토큰은 캐시에서 읽은 토큰까지 포함한 전체 입력입니다.
- 키는 지금처럼 `ANTHROPIC_API_KEY`(또는 `KUBEAST_AI_KEY_*`)에 두세요. base_url에 예전 호환 주소(`https://api.anthropic.com/v1/`)가 들어 있어도 그대로 동작합니다.

**Azure OpenAI (provider `azure`, CRD `azureopenai`)** — Azure의 **v1 API**만 씁니다. v1 API는 2025-08부터 제공되며, OpenAI 호환이고 날짜 형식의 `api-version`이 없습니다.
**실계정 검증 전**: 연결과 채팅은 같은 호출 코드를 쓰며, 가짜 서버와 OpenAI 호환 서버로만 확인했습니다.

- **주소**: `https://<리소스>.openai.azure.com/openai/v1/`입니다. `…services.ai.azure.com/openai/v1/`나 API Management 같은 게이트웨이 주소도 쓸 수 있습니다. 키가 다른 곳으로 가지 않도록 비워 둘 수 없습니다.
- **모델 칸**: 모델 이름이 아니라 **배포 이름**을 넣습니다(Azure AI Foundry → 배포). 공급자 모델 목록이 없으므로 이름을 직접 입력하세요.
- **키**: `KUBEAST_AI_KEY_*` 변수에 두면 `Authorization: Bearer` 헤더와 `api-key` 헤더에 모두 실어 보냅니다.
- **안 되는 것**: 예전 배포별 주소(`…/openai/deployments/<배포>`)와 날짜 형식의 `api-version`은 저장이나 연결 테스트 때 v1 주소를 안내하며 거절합니다. Entra ID 토큰 인증도 아직 지원하지 않습니다.
- Private Link로 사설 주소가 나오는 리소스는 그 호스트를 `ai.baseUrlAllowedHosts`에 넣으세요.
- CRD로 만들 때는 `spec.baseURL`에 v1 주소를, `spec.model`에 배포 이름을 넣습니다. CRD에는 `azureOpenAI` 블록이 없어 API 서버가 그 값을 받지 않습니다.

**ModelConfig의 provider**(`spec.provider`)는 `openai`, `anthropic`, `azureopenai`, `gemini`, `ollama`, `claude-code` 중 하나입니다.

- `bedrock`, `geminivertexai`, `anthropicvertexai`는 API 서버가 거절합니다. 전에는 받았지만 Kubeast에 이 공급자들을 부르는 코드가 없었습니다.
- 이 모델들은 OpenAI 호환 엔드포인트로 쓰세요. 공급자가 제공하면 그 엔드포인트를, 아니면 그 앞에 둔 LiteLLM 같은 게이트웨이를 씁니다. provider `openai`에 `spec.baseURL`로 주소를, `spec.apiKeyEnv`로 게이트웨이 키를 담은 변수를 넣거나, **Admin > AI Models**에서 provider `custom`을 고르세요.
- LiteLLM은 뒤에 둔 모델이 받지 않는 값(예: 추론 모델의 `temperature`)을 400("does not support parameters")으로 거절하고, 받는 값이 정해진 모델(예: `temperature=1`만 받는 Claude 모델)에 다른 값을 보내면 400("does not support temperature=0.7")으로 거절합니다. Kubeast는 그 값을 빼고 다시 보내고, 그 뒤로는 처음부터 뺍니다(ai-service 파드마다, 재시작 전까지). 프록시 설정의 `litellm_settings` 아래에 `drop_params: true`를 두면 LiteLLM이 그런 값을 스스로 빼고 거절하지 않습니다.
- 업그레이드 전에 이 값으로 저장된 ModelConfig는 그대로 남고, 컨트롤러가 더는 동기화하지 않습니다. `kubectl get modelconfigs -A`로 각 공급자를 볼 수 있습니다. `spec.provider`를 바꾸거나 지우세요. 지우면 **Admin > AI Models**의 그 설정도 함께 없어집니다.

**키 변수**: **Admin > AI Models**와 설정 화면의 키 변수 칸에는 키를 담은 ai-service 환경변수 이름을 넣습니다. **Custom / Other**는 기본값을 채우지 않으니 `ai.apiKeysSecret`의 `KUBEAST_AI_KEY_<이름>` 변수를 적으세요. `custom` 설정이나 `base_url`을 적은 다른 공급자의 설정은 `OPENAI_API_KEY`를 받지 않습니다. 키 변수가 없으면 키 없이 부르고(키를 받지 않는 게이트웨이나 로컬 서버는 답합니다), 적은 키 변수가 ai-service에서 비어 있으면 그 변수 이름을 대며 설정을 거부합니다. 키 없이 부른 설정의 호출이 거절되면 그 설정에 키 변수가 없다고 알려 줍니다. `OPENAI_API_KEY`는 OpenAI API로 보내는(`base_url`이 없거나 `https://api.openai.com` 또는 그 아래 호스트) `openai` 설정만, 키 변수가 없거나 적은 변수가 비어 있을 때 씁니다. 다른 공급자의 설정은 받지 않습니다. API나 ModelConfig로 다른 `base_url`을 준 `openai` 설정은 그 엔드포인트 키를 담은 변수(그 엔드포인트가 받아야 할 때는 `OPENAI_API_KEY` 그대로)를 적을 때까지 거부합니다. 그때 `ollama` 설정은 키 없이 부르고, 적은 키 변수가 비어 있으면 `custom`처럼 거부합니다. 키가 필요한 공급자(`anthropic`, `gemini`, `google`, `azure`)의 설정은 키 변수에 키가 들어갈 때까지 거부합니다. 키가 필요한 공급자는 변수를 적을 때까지 **Test**와 **Create**(또는 **Update**)를 누를 수 없습니다.

**API로 저장하는 설정**(`POST`·`PATCH /api/v1/ai/model-configs`)은 위 공급자나 `azure`, `google`(Gemini), `custom`을 씁니다. 다른 OpenAI 호환 엔드포인트를 새로 넣을 때는 `custom`에 `base_url`을 넣으세요.

- `base_url`이 없는 설정은 그 공급자의 주소로 갑니다. **Test**, 모델 드롭다운, 채팅이 같은 주소를 씁니다.
- `custom`과 그 밖의 공급자는 `base_url`이 있어야 하고, 그 주소를 OpenAI 호환 엔드포인트로 부릅니다. 0.8.0 전에 다른 공급자와 `base_url`로 만든 설정은 전처럼 돕니다.
- `base_url`이 없으면 `custom`과 그 밖의 공급자는 400으로 거절합니다. 0.8.0 전에는 이런 설정의 채팅이 OpenAI 주소로 갔고, `groq`, `deepseek`, `mistral`, `together`, `fireworks`의 **Test**는 그 공급자로 갔습니다.
- 업그레이드 전에 이렇게 저장된 설정은 목록에 그대로 남습니다. 채팅과 **Test**는 그 설정을 거절하고 아무것도 보내지 않습니다. 끄거나 지울 수 있고, 그 밖의 변경은 `base_url`을 넣거나 위 공급자 중 하나로 바꿔야 합니다.
- `base_url`이 있는 Gemini 설정의 **Test**는 채팅처럼 그 주소의 OpenAI 호환 API를 부릅니다.
- `base_url`이 없는 Gemini 설정의 **Test**는 Google 자체 API(`generateContent`)에 도구 없이 짧은 답을 묻고, 채팅은 Google의 OpenAI 호환 주소를 도구와 함께 부릅니다. **Test**가 통과하면 키와 모델 이름이 받아들여진다는 뜻이고, 나머지는 도구를 부르는 첫 채팅 답에서 드러납니다.

**그 밖의 OpenAI 호환 공급자**는 provider `custom`에 주소를 `base_url`로, 그리고 키를 넣어 씁니다.

| 공급자 | `base_url` |
| --- | --- |
| Groq | `https://api.groq.com/openai/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Mistral AI | `https://api.mistral.ai/v1` |
| Together AI | `https://api.together.ai/v1` |
| Fireworks AI | `https://api.fireworks.ai/inference/v1` |
| 이 클러스터 안의 LiteLLM 프록시 | 그 Service(예: `http://litellm.<namespace>.svc:<port>`) |

- **Test**는 질문과 함께 도구 하나를 보내므로, 도구를 받지 않는 모델은 채팅에서처럼 **Test**에서도 실패합니다.
- 추론 글을 `reasoning_content`나 `reasoning`으로 주는 사고 모델(DeepSeek의 사고 모드, Together의 사고 모델)은 그 공급자들이 요구하는 대로, 도구 고리의 다음 요청에서 그 글을 돌려받습니다.
- 클러스터 안의 LiteLLM 프록시는 사설 주소이므로, 호스트를 `ai.baseUrlAllowedHosts`에 적고 `networkPolicy.enabled`면 주소와 포트를 `networkPolicy.allowExternalEgressCIDRs`에 적으세요(EKS VPC CNI에서는 Service의 cluster IP, [클러스터 요구사항 §15](cluster-requirements.md#ai-서비스가-밖으로-여는-연결)).
- **이 서비스들로는 아직 검증하지 않았습니다**: 주소는 각 공급자의 문서에서 가져왔고, 호출은 가짜 서버로만 확인했습니다.

**OpenAI 호환 엔드포인트**(`custom`, 또는 `base_url`을 적은 다른 공급자. 공급자 자신의 API는 아님)에는 다음이 달라집니다.

- DeepSeek의 사고 모드(기본 켬)는 도구가 든 요청에 앞 답들의 생각(reasoning)을 모두 돌려 달라고 합니다. Kubeast는 생각을 그 턴 밖에 남기지 않고, 알림 조사가 모델의 첫 호출 전에 하는 읽기에는 생각이 없습니다. 엔드포인트가 그런 요청을 돌려 달라는 400으로 거절하면 Kubeast는 `{"thinking": {"type": "disabled"}}`를 넣어 한 번 더 보냅니다. 그 뒤로는 ai-service 파드마다 재시작 전까지, 그 엔드포인트의 도구가 든 요청 가운데 생각이 없는 앞 답이 있는 요청(대화의 둘째 질문부터, 그리고 모든 알림 조사)을 사고를 끄고 보냅니다. options에 `thinking`을 적으면 그대로 보냅니다.
- `detail`의 `loc`에 매개변수를 대는 422(Mistral이 받지 않는 칸에 답하는 스키마 검사)는 그 이름을 대는 400처럼 읽습니다. 그 매개변수를 빼고 한 번 더 보내고, 그 뒤 호출에서도 뺍니다.
- 알림 조사가 모델의 첫 호출 전에 하는 읽기는 영문자와 숫자 아홉 자 id(`kstep0001`)로 보내고, 도구 호출만 있고 글이 없는 assistant 메시지는 Mistral API 참조가 허용하는 대로 `content`를 null로 보냅니다. 채팅은 이미 null을 보냈습니다.
- `content`가 조각 목록으로 오는 답(Mistral의 사고 모델)은 글 조각만 읽습니다. 생각 조각은 보여 주지도 저장하지도 않습니다.
- 도구 호출을 `tool_calls` 대신 글 안의 JSON(`{"name": …, "arguments": …}`)으로 쓰는 모델은 그 글로 도구를 돌리지 않습니다. 채팅은 `{`로 시작하는 답을 다 받을 때까지 보여 주지 않고, 그 답이 내놓은 도구 하나를 부르는 꼴이면 채팅과 알림 조사가 모델이 도구 호출을 글로 썼다는 오류로 끝납니다. 도구 호출을 `tool_calls`로 돌려주는 모델을 고르세요. `{`로 시작하는 다른 답은 끝났을 때 한 번에 보여 줍니다.
- `tool_choice`를 거절하는 모델: 알림 조사도 채팅처럼 그것을 빼고 한 번 더 보냅니다.

**Claude 구독으로 쓰기 (provider `claude-code`, 개인용)** — API 키 대신 Claude Pro/Max 구독의 `claude setup-token` 값으로 채팅합니다.
구독 토큰은 Claude Code에서만 쓸 수 있으므로, ai-service는 모델을 호출할 때마다 Claude Agent SDK(`app/services/claude_code.py`)로 Claude Code를 띄웁니다.
Claude Code가 부르는 도구는 채팅의 도구 코드가 이 프로세스 안에서 처리합니다.
그래서 도구 목록, 쓰기 도구의 승인 카드, 마스킹, `ai.tool.call`·`ai.chat.complete` 감사(provider `claude-code`)가 API 키를 쓸 때와 같습니다.

- **혼자 쓰는 설치에서만** 켜세요. Anthropic 약관은 구독을 본인 사용으로 한정하므로, 팀이나 여러 사용자가 쓰는 Kubeast에 넣으면 안 됩니다. 관리 화면에서도 이 프로바이더를 고르면 같은 경고가 나옵니다.
- **켜는 법**: ① 본인 PC에서 `claude setup-token`으로 유효 기간 1년짜리 토큰을 만들어 `ai.claudeCodeOAuthToken`(또는 `apiKeysSecret`의 `CLAUDE_CODE_OAUTH_TOKEN` 키)에 넣고, `ai.providers.claudeCode.enabled: true`로 설정해 배포하세요.
  - 이 값을 켜면 ai-service가 Claude Code가 들어 있는 이미지로 바뀝니다. 같은 버전의 `<버전>-claude-code` 태그이며 약 250 MB 더 큽니다. 기본 이미지에는 Claude Code가 없습니다.
  - 이미지를 직접 빌드한다면 `--build-arg WITH_CLAUDE_CODE=true`로 빌드하고 `ai.providers.claudeCode.imageTagSuffix: ""`로 두세요.
  - ② **Admin > AI Models**에서 "Claude subscription"을 고르면 변수 이름이 `CLAUDE_CODE_OAUTH_TOKEN`으로 채워집니다.
  - 연결을 테스트한 뒤 저장하세요.
  - 값이 꺼져 있거나 이미지에 Claude Code가 없어 이 설치에서 아직 쓸 수 없으면, 목록에 "Not set up"으로 흐리게 보입니다. 고르면 그 이유가 먼저 나오고 테스트·저장 버튼이 막힙니다.
- **격리**: 실행 환경을 다음과 같이 분리합니다.
  - 실행할 때마다 임시 HOME과 설정 디렉터리를 씁니다.
  - Claude Code 기본 도구(Bash, 파일, 웹)는 없고, 설정 파일과 CLAUDE.md를 읽지 않습니다.
  - ai-service가 받은 환경변수는 경로, 프록시, CA 변수를 빼고 모두 빈 값으로 덮어쓰므로 모델 키나 DB 주소가 넘어가지 않습니다.
  - 토큰은 `CLAUDE_CODE_OAUTH_TOKEN`으로만 전달합니다.
  - Claude Code는 모든 프롬프트를 쓴 그대로 받습니다.
- **규칙**: `CLAUDE_CODE_OAUTH_TOKEN`은 claude-code만 쓸 수 있고, claude-code는 base_url과 다른 공급자의 키 변수를 받지 않습니다. 꺼진 설치에서 새 claude-code 설정을 저장하면 400으로 거절되고, 연결 테스트가 그 이유를 보여 줍니다.
- **한도**: 채팅 턴은 두 한도 아래의 칸을 이 순서로 잡아야 실행됩니다.
  - `maxConcurrent`(기본 2)는 ai-service 서버 한 대의 한도입니다. 서버 한 대가 동시에 띄우는 Claude Code 프로세스 수이므로 메모리를 정합니다.
  - `maxConcurrentTotal`(기본 0, `maxConcurrent`와 같은 수라는 뜻)은 설치 전체의 한도입니다. ai-service 복제본이 모두 DB로 함께 세므로, 서버가 몇 대든 구독 사용량이 이 수를 넘지 않습니다. 서버당 2 × 3대면 `maxConcurrentTotal`이 6 이상일 때만 6개가 동시에 실행됩니다.
  - 칸을 잡은 서버가 멈추면(장애, 노드 유실) 그 칸은 60초 뒤 저절로 풀립니다.
  - 칸은 데이터베이스의 `claude_code_slots` 표(lane, slot, owner, heartbeat_at)에 있는 행입니다. 행에는 사람도 대화도 적히지 않습니다. owner는 ai-service 파드 이름 뒤에 무작위 16진수 12자리를 붙인 값이고, 실행마다 새로 만듭니다.
  - DB가 응답하지 않아 서버가 60초 동안 칸을 갱신하지 못하면 그 칸은 다음 차례가 가져가고, 이미 실행 중인 답변은 끝까지 갑니다. 그 답변이 끝날 때까지 설치 전체에서 `maxConcurrentTotal`보다 하나 더 실행될 수 있고, 서버마다의 `maxConcurrent`는 그대로 지켜집니다.
  - 한 턴은 `turnTimeoutSeconds`(기본 300초)와 `maxTurns`(기본 모델 호출 10회)를 넘지 않습니다.
  - 채팅 턴이 `maxTurns`에서 멈추면 도구 없는 실행 하나가 더 이어져 도구들이 돌려준 것으로 답합니다. 그 실행도 칸을 잡고 `turnTimeoutSeconds`를 따로 씁니다.
  - 턴마다 Claude Code 프로세스(최대 약 300 MB)가 하나씩 뜹니다. 프로바이더가 켜져 있으면 ai-service의 메모리 한도는 `resources.aiService.limits.memory`(기본 1Gi)와 `ai.providers.claudeCode.memoryLimit`(기본 2Gi: 서비스 자체와 채팅 프로세스 2개, 조사 프로세스 1개) 중 큰 값입니다. `maxConcurrent`를 올리면 하나에 300 MB쯤씩 `memoryLimit`도 올리세요. `""`로 두면 `resources.aiService.limits.memory` 그대로 둡니다.
- **기다림**: 칸이 비지 않은 턴은 `queueWaitSeconds`(기본 60초)까지 기다립니다.
  - 그동안 AI Chat과 플로팅 채팅에 "차례를 기다립니다 — 다른 질문을 처리하고 있습니다."가 보입니다.
  - 그 시간을 넘기면 답변이 "Claude Code가 바쁩니다. 잠시 뒤 다시 질문하세요."로 끝납니다.
  - `maxTurns` 뒤에 이어지는 실행도 같은 줄에서 기다립니다. 그동안 읽은 것은 화면에 그대로 있고, 차례를 기다린다는 줄은 나오지 않습니다. 시간 안에 칸이 나지 않거나 그 실행이 시작되지 않으면, 답변은 읽은 것을 그대로 두고 Claude Code가 바쁘거나 시작되지 않았으니 다시 질문하라는 말로 끝납니다.
  - 중단을 누르면 바로 줄에서 빠지고 칸을 잡지 않습니다.
- **알림 → AI 조사**도 이 프로바이더로 실행됩니다.
  - 조사기는 서버마다 한 번에 하나씩 돌며 채팅과 별도의 칸을 쓰고 `maxConcurrentTotal`에 세지 않으므로, 조사 중에도 채팅이 기다리지 않습니다. 서버가 3대면 조사가 3개까지 동시에 돕니다.
  - 그래서 조사가 켜져 있으면 서버 한 대에 Claude Code 프로세스가 `maxConcurrent` + 1개까지 뜹니다.
  - 단계 상한은 API 키를 쓸 때와 같은 `maxSteps`이며, 마지막 단계에서는 도구 없이 보고서를 씁니다.
- **안 되는 것**: 공급자 모델 목록은 없습니다. 내장 목록에서 고르거나 이름을 직접 입력하세요.
