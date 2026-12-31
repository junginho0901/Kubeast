[English](../getting-started.md) | **한국어**

# 설치와 첫 설정

## 빠른 시작

모든 컴포넌트 이미지와 Helm 차트는 GitHub Container Registry(ghcr.io)에 공개 패키지로 게시됩니다.
별도로 빌드할 필요 없이 바로 설치할 수 있습니다. 공개 패키지는 익명으로 pull해도 rate limit이 없습니다.
설치에는 릴리스 차트(`oci://ghcr.io/junginho0901/charts/kubeast`)를 사용하세요. 릴리스에 맞는 이미지 버전이 지정돼 있습니다.
저장소에서 받은 소스의 `helm/kubeast`는 개발용이므로 이미지 버전이 릴리스와 맞지 않습니다.

### 옵션 1. 설치 스크립트 (이미 동작 중인 K8s 클러스터)

태그가 붙은 스크립트를 내려받아 내용을 확인한 뒤 실행하세요. 검토하지 않은 스크립트를 `curl | bash`로 바로 실행하지 마세요.

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/junginho0901/Kubeast/v0.9.3/install.sh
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
bash install.sh --version 0.9.3
```

> 필요한 것: `kubectl`, `helm`, 접근할 수 있는 Kubernetes 클러스터

### 옵션 2. Helm 직접 사용

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
  --namespace kubeast --create-namespace \
  --set ai.openaiApiKey=$OPENAI_API_KEY     # 선택: 나중에 UI에서도 등록 가능

# 가장 가볍게: AI·캐시 없이 콘솔·관리·감사만 (파드 6개, docs/ko/architecture.md "자원 사용량")
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 -n kubeast --create-namespace \
  -f https://raw.githubusercontent.com/junginho0901/Kubeast/v0.9.3/helm/kubeast/values-minimal.yaml
```

#### EKS에서 회사 로그인과 DB를 쓸 때

[`values-eks.yaml`](../../helm/kubeast/values-eks.yaml)은 팀이 함께 쓸 Kubeast를 EKS에 설치할 때 고쳐 쓰는 예시입니다. 로그인은 회사 SSO(OIDC), DB는 RDS, 비밀번호와 키는 직접 만든 Secret, AWS 접근은 IRSA를 씁니다. 0.9.0부터 있습니다.

1. 네임스페이스를 먼저 만든 다음(`kubectl create namespace kubeast`), 파일 맨 위 주석에 적힌 Secret을 그 안에 만들고 IAM 역할을 만드세요.
2. 파일을 내려받아 `<...>`를 모두 바꿉니다.

   | 값 | 적을 것 |
   |---|---|
   | `auth.oidc.issuerUrl`, `redirectUrl`, `allowedDomains` | SSO 주소, Kubeast 주소, 메일 도메인([SSO](oidc.md)) |
   | `auth.oidc.roleMapping` | Admin과 Member로 받을 SSO 그룹 |
   | `auth.oidc.clusterGroupMapping` | `<그룹>=<클러스터 id>:Read`. 그룹으로 받은 클러스터가 없는 Member는 로그인은 되지만 클러스터가 보이지 않습니다. 한 그룹은 여기에 한 줄만 쓸 수 있고, 여러 줄이면 마지막 줄만 적용됩니다. 클러스터가 더 있으면 다른 그룹을 쓰거나 이름이 `kubeast:cluster:<클러스터 id>:Read`인 그룹을 만드세요. `/setup`으로 등록한 클러스터의 id는 `default`이고, 모든 클러스터의 id는 계정의 API key 만들기 창에서 이름 옆에 보입니다 |
   | `aws.region`, `serviceAccounts.*.annotations` | 리전과 IAM 역할 두 개 |
   | `gateway.allowedOrigins` | Kubeast 주소 |
   | `gateway.trustedProxies` | 로드 밸런서나 Ingress 컨트롤러 파드의 주소 대역. 적어야 감사 로그에 사용자의 주소가 남습니다 |

3. `kubeast-app` Secret의 `DATABASE_URL`을 아래 형식으로 전부 적습니다. `+asyncpg`를 빼면 ai-service가 뜨지 않습니다. 비밀번호의 특수 문자는 URL 인코딩합니다. 이 Secret을 직접 만들면 차트는 `postgresql.sslMode`를 읽지 않습니다.

   ```text
   postgresql+asyncpg://<user>:<password>@<RDS address>:5432/<db>?sslmode=verify-full&sslrootcert=/etc/kubeast/db-ca/ca.crt
   ```

4. 설치합니다.

   ```bash
   curl -fsSLo values-eks.yaml https://raw.githubusercontent.com/junginho0901/Kubeast/v0.9.3/helm/kubeast/values-eks.yaml
   # values-eks.yaml을 고친 뒤
   helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
     -n kubeast --create-namespace -f values-eks.yaml
   ```

게이트웨이는 ClusterIP Service입니다. 인증서를 붙인 로드 밸런서나 Ingress를 앞에 두세요.

### 옵션 3. Docker Compose (클러스터 없이 단일 호스트)

```bash
git clone --branch v0.9.3 --depth 1 https://github.com/junginho0901/Kubeast.git
cd Kubeast

./install-docker.sh
#   --port 9000                             # Gateway 포트 (기본 8000)
#   --uninstall                             # 컨테이너 + 볼륨 모두 제거
```

로그인 요청에 응답을 받으면 설치 스크립트가 접속 주소와 관리자 비밀번호를 출력합니다.

- 로그인한 뒤 Setup 화면에 관리할 클러스터의 kubeconfig를 입력하세요.
  - 컨테이너에서 kubeconfig의 server 주소에 접속할 수 있어야 합니다. kind나 minikube에서 흔히 쓰는 `127.0.0.1`이나 `localhost`는 컨테이너 안에서는 컨테이너 자신을 가리킵니다.
  - kind를 쓴다면 `kind get kubeconfig --internal --name <클러스터>`의 출력을 붙여 넣으세요. 클러스터와 통신할 컨테이너는 kind 네트워크에 연결해야 합니다. `docker network connect kind <프로젝트>-auth-service-1`을 실행하고 `k8s-service`와 `tool-server`도 같은 방식으로 연결하세요. `<프로젝트>`는 Compose 프로젝트 이름으로, 내려받은 폴더 이름을 소문자로 바꾼 것입니다. 위처럼 받았다면 컨테이너는 `kubeast-auth-service-1`입니다.
- 외부에 여는 포트는 Gateway 포트 하나뿐입니다. 다른 서비스에 접속하려면 `docker compose exec`를 쓰세요.
- `--port`를 바꾸려고 스크립트를 다시 실행해도 `.env`의 비밀번호와 키는 그대로입니다. 데이터베이스 볼륨이 처음 만들어졌을 때의 비밀번호를 계속 쓰기 때문입니다.
- `docker compose stop`으로 컨테이너를 멈추거나 `up`으로 새 이미지의 컨테이너를 띄울 때 Kubeast 서비스마다 종료 작업을 마칠 시간으로 35초를 줍니다(`stop_grace_period`). 차트에서도 기본값인 `podShutdown.preStopSeconds: 5`를 쓰면 터미널을 드레인하지 않는 파드의 종료 유예가 이와 같습니다.

  Compose는 기존 컨테이너를 멈춘 뒤 다음 컨테이너를 띄웁니다. 터미널을 넘겨받을 다른 서버가 없어서 여기서는 k8s-service도 드레인하지 않습니다.

  PostgreSQL과 Redis의 종료 유예는 Kubernetes 기본값과 같은 30초입니다. Docker 기본값인 10초로는 서비스가 종료 작업을 마치기 전에 멈추고 PostgreSQL도 종료 도중에 끊길 수 있습니다.

`docker-compose`는 내려받은 태그와 같은 버전의 이미지를 기본으로 pull합니다. 게시된 이미지의 버전을 바꾸려면 `KUBEAST_TAG`를 지정하세요. 소스에서 직접 빌드하려면 다음 명령을 실행하세요.

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### 업그레이드

업그레이드하기 전에 현재 버전과 설치할 버전에 맞는 안내에서 사전 점검, 변경 내용, 롤백 방법을 확인하세요.

- 0.9.x → 0.9.3: [0.9.x에서 0.9.3으로 업그레이드](upgrade-0.9.3.md)
- 0.9.x → 0.9.2: [0.9.x에서 0.9.2로 업그레이드](upgrade-0.9.2.md)
- 0.9.0 → 0.9.1: [0.9.0에서 0.9.1로 업그레이드](upgrade-0.9.1.md)
- 0.8.5 → 0.9.0: [0.8.5에서 0.9.0으로 업그레이드](upgrade-0.9.0.md)
- 0.8.4 → 0.8.5: [0.8.4에서 0.8.5로 업그레이드](upgrade-0.8.5.md)
- 0.8.3 → 0.8.4: [0.8.3에서 0.8.4로 업그레이드](upgrade-0.8.4.md)
- 0.8.2 → 0.8.3: [0.8.2에서 0.8.3으로 업그레이드](upgrade-0.8.3.md)
- 0.8.1 → 0.8.2: [0.8.1에서 0.8.2로 업그레이드](upgrade-0.8.2.md)
- 0.8.0 → 0.8.1: [0.8.0에서 0.8.1로 업그레이드](upgrade-0.8.1.md)
- 0.7.9 → 0.8.0: [0.7.9에서 0.8.0으로 업그레이드](upgrade-0.8.0.md)
- 0.7.8 → 0.7.9: [0.7.8에서 0.7.9로 업그레이드](upgrade-0.7.9.md)
- 0.7.7 → 0.7.8: [0.7.7에서 0.7.8로 업그레이드](upgrade-0.7.8.md)

[지원 정책](support-policy.md#업그레이드)에 적힌 대로 한 릴리스씩 올리세요. 고침을 받는 릴리스도 거기에 있습니다.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
  -n kubeast --reset-then-reuse-values
```

`--reset-then-reuse-values`를 쓰면 직접 지정한 설정을 유지하고 나머지에는 새 차트의 기본값을 적용합니다. `--reuse-values`는 처음 설치한 버전의 기본값을 재사용해 새 설정값이 빠지고 이미지도 이전 버전에 머뭅니다. 이 경우 차트가 업그레이드를 중단하므로 기존 릴리스는 바뀌지 않습니다.

0.7.7부터는 `helm show values` 출력 전체를 복사한 값 파일로 업그레이드해도 차트가 설치를 중단합니다. 0.7.6 이하에서 복사한 파일에는 `chartVersion`이 없지만, 0.7.8부터는 `global.imageTag`에 지정된 릴리스 태그로도 이 경우를 감지합니다. 직접 관리하는 값 파일에서는 `chartVersion`과 `global.imageTag`를 빼세요. 직접 빌드한 이미지의 `global.imageTag`처럼 `vX.Y.Z` 형식의 릴리스 태그가 아니면 업그레이드가 중단되지 않습니다.

직접 지정한 값 중 새 버전에서 지원하지 않는 항목이 있어도 업그레이드가 중단됩니다. 중단 메시지에서 대체 설정을 확인하고 기존 항목을 값 파일에서 제거한 뒤 업그레이드하세요.

0.7.8로 업그레이드하면 사용자 정의 역할 중 이름에서 생성한 그룹이 다른 역할이나 기본 역할의 그룹과 겹치는 경우 역할 이름을 바꿉니다. `Admin`과 `ADMIN`이 함께 있다면 충돌하는 사용자 정의 역할에 `<이름>-renamed-<id>`를 적용합니다. 이름이 바뀐 역할의 클러스터 권한 부여를 삭제하고 변경할 때마다 감사 로그에 기록합니다. 후속 작업은 [기능](features.md)의 "역할 이름"을 참고하세요.

업그레이드 전에 Kubeast 데이터베이스에서 아래 읽기 전용 쿼리를 실행하세요. 이름이 바뀔 역할과 같은 그룹 이름을 사용하는 상대 역할(`same_group_as`)을 확인할 수 있습니다. 역할별로 권한 부여 수, 임시 부여 종료 시 복원할 건수, 대기 중이거나 승인된 접근 요청 수, 해당 등급을 쓰는 계정 수도 나옵니다. `same_group_as`가 `Pending`이면 해당 계정의 등급은 기본 `Pending`으로 옮깁니다. 나머지 계정 등급은 이름이 바뀐 역할에 남습니다.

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

마이그레이션이 진행되는 동안에는 이전 버전의 파드도 요청을 처리합니다. 마이그레이션 커밋 직전에 이전 파드가 기록한 부여는 이름을 바꾼 역할에 남을 수 있습니다. 업그레이드 직후 같은 역할을 다시 부여하기 전에 아래 쿼리로 확인하세요. 결과가 비어 있는 경우가 일반적이며, 결과가 나오면 더는 필요하지 않은 부여를 Cluster access에서 제거하세요.

```sql
SELECT g.user_id, g.cluster_id, r.name
  FROM user_cluster_roles g JOIN roles r ON r.id = g.role_id
 WHERE r.id IN (SELECT target_id::int FROM auth_audit_logs
                 WHERE actor_user_id = 'system' AND actor_email = 'migration' AND action = 'admin.roles.update');
```

0.7.8에서는 이름에 ASCII가 아닌 문자가 있는 역할의 그룹 이름도 바뀝니다. 0.7.7은 각 문자를 `-`로 변환했지만(`운영팀`은 `kubeast:role:---`), 0.7.8은 `~`와 코드 포인트를 사용합니다(`kubeast:role:~c6b4~c601~d300`, [기능](features.md)의 "역할 이름"). 이전 그룹만 허용하도록 바인딩한 클러스터는 새 그룹을 허용하고 바인딩할 때까지 해당 사용자의 요청을 403으로 거부합니다.

등록한 클러스터 중 Kubeast가 실행 중인 클러스터를 제외한 나머지에는 사용자 정의 역할 템플릿을 다시 적용하세요(`scripts/render-target-rbac.sh`, [클러스터 요구 사항](cluster-requirements.md) §1). 이전 그룹용 바인딩 `kubeast-role-<옛 슬러그>-<ClusterRole>`은 직접 삭제해야 합니다. 예를 들어 `운영팀`을 `view`에 바인딩했다면 삭제할 이름은 `kubeast-role-----view`입니다. `kubectl apply`는 기존 바인딩을 삭제하지 않습니다. Kubeast가 실행 중인 클러스터에서는 `helm upgrade`가 바인딩을 교체합니다. 어느 클러스터든 impersonation 규칙이나 바인딩에 `kubeast:role:<옛 슬러그>`를 직접 지정했다면 새 그룹 이름으로 바꾸세요.

아래 읽기 전용 쿼리는 역할별로 0.7.7의 그룹 이름과 0.7.8에서 사용할 이름을 보여 줍니다. 업그레이드 전에 실행하세요. 역할 이름이 모두 ASCII이면 결과가 비어 있습니다.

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

0.7.8부터 k8s-service와 tool-server는 각자의 사용자 계정으로 차트의 Redis에 접속합니다. `secrets.existingSecret`을 사용한다면 지정한 Secret에 `REDIS_K8S_SERVICE_PASSWORD`와 `REDIS_PROBE_PASSWORD`를 추가하세요. AI를 켰다면 `REDIS_TOOL_SERVER_PASSWORD`도 필요합니다. 필요한 값을 넣고 `redis.acl.existingSecretHasKeys: true`를 설정하기 전까지는 기존 공용 비밀번호를 사용합니다([Redis 사용자](configuration.md#redis-사용자)).

0.7.8부터 `pdb.minAvailable`을 지원하지 않습니다. 레플리카가 2개 이상이거나 autoscaling의 `minReplicas`가 2 이상인 서비스에만 PodDisruptionBudget을 생성합니다. 노드 drain 시 동시에 내보낼 수 있는 파드 수는 `pdb.maxUnavailable`(1)로 정합니다. `pdb.minAvailable`이 남아 있으면 차트가 해당 설정을 표시하고 업그레이드를 중단합니다. 기존 설정을 제거하고 필요에 따라 `pdb.maxUnavailable`을 지정하세요.

0.8.1부터 `POST /api/v1/auth/login`과 `POST /api/v1/auth/refresh`의 응답은 `{"user": …}`이고 토큰이 없습니다. 콘솔 사용자는 따로 설정할 일이 없습니다. 본문에서 `access_token`을 읽던 스크립트는 토큰을 받지 못하고 다음 요청에서 401을 받습니다. 응답의 `Set-Cookie` 헤더에서 세션 쿠키를 읽게 하거나 API 키를 쓰세요([보안·감사](security-audit.md#로그인)).

**0.7.8부터 기본 모델은 `gpt-4o-mini` 대신 `gpt-6-luna`입니다.** OpenAI는 2027-01-14에 `gpt-4o-mini-2024-07-18`을 종료하고 대체 모델로 `gpt-6-luna`를 안내합니다([deprecations](https://developers.openai.com/api/docs/deprecations)).

- 이미 저장한 모델 설정은 업그레이드해도 유지됩니다. ai-service가 처음 시작할 때 `ai.model`로 생성한 `default-openai`도 마찬가지입니다. 2027-01-14 전에 **Admin > AI Models**에서 모델을 변경하세요.
- LiteLLM 같은 게이트웨이는 등록된 이름으로만 모델 요청을 처리합니다. 모델 설정을 바꾸기 전에 게이트웨이에 `gpt-6-luna`를 등록하세요.
- `gpt-6-luna`는 Chat Completions에서 `reasoning_effort: "none"`을 지정해야 도구를 사용할 수 있습니다. Kubeast는 OpenAI · Azure OpenAI 공급자에서 모델 이름이 `gpt-6-sol`, `gpt-6-luna`, `gpt-6.1-terra`, `gpt-5.6`(Sol, Terra, Luna 포함)이면 모든 호출에 이 옵션을 보냅니다.
  - 게이트웨이 별칭, `custom` 공급자, Azure 배포처럼 `gpt-6-luna`를 다른 이름으로 호출할 때는 오류 메시지를 확인합니다. OpenAI가 400 "Function tools with reasoning_effort are not supported"나 `none`을 안내하는 새 문구의 400을 반환하면 `none`으로 다시 호출합니다. 이후 같은 ai-service 파드에서는 재시작 전까지 처음부터 `none`을 보냅니다([기능](features.md)의 "AI 어시스턴트").
  - 오류 문구가 다르면 `none`으로 재시도하지 않습니다. Azure OpenAI와 게이트웨이의 오류 문구가 OpenAI와 일치하는지는 확인하지 않았습니다. 첫 호출부터 적용하려면 모델 설정 옵션에 `"reasoning_effort": "none"`을 지정하세요.
- 저장한 모델 설정도 없고 `ai.model`도 지정하지 않았다면 업그레이드 후에는 `gpt-6-luna`로 요청합니다. 키 없이 `ai.baseUrl`의 게이트웨이를 사용하는 설치가 여기에 해당합니다. 먼저 게이트웨이에 모델을 등록하거나 `ai.model`에 이미 등록된 이름을 지정하세요.
- 직접 쓰는 값 파일에 `ai.model: gpt-4o-mini`가 있으면(예: 0.7.7의 `helm show values`에서 복사한 파일) 그대로 남습니다. 2027-01-14 전에 바꾸세요.
- Docker Compose는 `.env`의 `OPENAI_MODEL`을 사용합니다. `install-docker.sh`를 다시 실행해도 기존 `OPENAI_MODEL`과 `OPENAI_BASE_URL`을 덮어쓰지 않습니다. 0.7.7 이하에서 만든 `.env`의 `gpt-4o-mini`는 2027-01-14 전에 변경하세요. `OPENAI_MODEL`은 `ai.model`과 마찬가지로 저장된 모델 설정이 없을 때만 적용됩니다.
- `KUBEAST_TAG`가 v0.7.7 이하이면 `OPENAI_MODEL`에 해당 이미지가 지원하는 모델을 지정하세요. 이 버전의 이미지는 `reasoning_effort`를 보내지 않아 `gpt-6-luna`를 사용하는 도구 호출이 모두 거절됩니다.
- 1M 토큰당 가격: `gpt-6-luna` 입력 $0.10 · 출력 $0.50, `gpt-4o-mini` 입력 $0.15 · 출력 $0.60. `gpt-6-luna`에 보내는 입력이 272K 토큰을 넘으면 초과분만이 아니라 요청 전체에 할증을 적용합니다. 입력 · 캐시 입력은 2배, 출력은 1.5배이며 추론 토큰은 출력으로 청구됩니다([pricing](https://developers.openai.com/api/docs/pricing), [모델](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning](https://developers.openai.com/api/docs/guides/reasoning), 2026-11-15 확인).

**0.8.1부터 auth-service가 토큰을 서명할 때 사용하는 RSA 키는 2048비트 이상이어야 합니다.** 더 작은 키로 시작하면 auth-service는 키 파일과 비트 수를 로그에 남기고 종료합니다(`… jwt_private.pem is a 1024-bit RSA key; auth-service signs tokens only with RSA keys of 2048 bits or more …`).

- 차트가 만드는 키(`kubeast-auth-keys`)는 4096비트이고, Docker Compose 볼륨 `auth_keys`에 auth-service가 만드는 키는 2048비트입니다. 이런 설치는 할 일이 없습니다.
- 서명 키를 직접 제공한 설치만 키 크기를 확인하세요. 대상은 `auth.signingKey.existingSecret`이 가리키는 Secret의 키, `kubeast-auth-keys`에서 차트가 생성한 키를 교체한 경우의 키, `auth_keys` 볼륨에 직접 저장한 파일입니다.
- 업그레이드 전에 크기를 확인하세요. 아래 명령은 `Public-Key: (2048 bit)` 같은 한 줄만 찍고 키 내용은 찍지 않습니다.

```bash
# K8s / Helm — auth.signingKey.existingSecret에 지정한 Secret, 또는 kubeast-auth-keys
kubectl -n kubeast get secret <your-secret> -o go-template='{{index .data "jwt_private.pem" | base64decode}}' \
  | openssl pkey -pubout | openssl pkey -pubin -noout -text | head -1

# 직접 가진 키 파일
openssl pkey -in jwt_private.pem -pubout | openssl pkey -pubin -noout -text | head -1
```

- 2048비트 미만이라면 `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt_private.pem`으로 새 키를 만드세요. 기존 키가 들어 있던 Secret이나 Secret을 생성하는 원본에서 키를 교체하고, `kubectl -n kubeast rollout restart deploy/auth-service` 또는 `docker compose up -d auth-service`로 auth-service를 재시작하세요. 기존 키로 서명한 토큰은 더 이상 유효하지 않으므로 모든 사용자가 다시 로그인해야 합니다.
- 키를 교체하기 전에 업그레이드했다면 설치 방식에 따라 다음과 같이 동작합니다.
  - Kubernetes에서는 새 auth-service 파드가 데이터베이스를 열기 전에 종료되고 기존 파드는 계속 응답합니다. 키를 교체하기 전까지 auth-service 롤아웃은 완료되지 않습니다. 다른 서비스의 새 파드는 기존 파드가 작은 키로 서명한 토큰을 거절합니다(아래 참조). 새 파드가 요청을 받기 시작하면 모든 사용자가 콘솔을 이용할 수 없습니다.
  - Docker Compose에서는 auth-service가 재시작을 반복합니다. 키를 교체하거나 `KUBEAST_TAG`를 이전 값으로 돌려야 다시 로그인할 수 있습니다.

**0.8.1부터 서비스끼리 나눠 쓰는 비밀 값은 32바이트 이상이어야 합니다.** `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN`, 그리고 `features.alertInvestigation`을 켰다면 `ALERT_WEBHOOK_TOKEN`입니다. 이보다 짧은 값을 읽는 서비스는 시작하지 않고 멈추며, 로그에 변수 이름과 길이만 남기고 값은 남기지 않습니다(`… INTERNAL_API_TOKEN is 20 bytes; Kubeast services start only with shared secrets of 32 bytes or more …`).

- 차트가 만드는 값(`kubeast-secrets`)은 40자입니다. `install-docker.sh`는 `AI_APPROVAL_SECRET`을 64자, `INTERNAL_API_TOKEN`을 40자(0.8.1부터 새로 설치하면 64자)로 씁니다. 이런 설치는 할 일이 없습니다.
- 길이를 확인할 대상은 직접 지정한 값입니다. `secrets.existingSecret`이 가리키는 Secret, `kubeast-secrets`에서 차트의 기본값을 교체한 항목, Docker Compose의 `.env`를 확인하세요.
- 업그레이드 전에 아래 명령으로 길이를 확인하세요. 키마다 길이만 출력하며 Secret에 키가 없으면 `not set`으로 표시합니다. `.env` 값을 감싼 따옴표와 앞뒤의 공백 · 줄바꿈은 이 명령의 길이 계산에 포함되지만 서비스에서는 제외됩니다.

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

- 길이가 32바이트 미만이면 `openssl rand -hex 32`로 새 값을 생성하세요. 기존 Secret이나 Secret을 생성하는 원본 또는 `.env`에서 값을 교체한 뒤 이 값을 사용하는 서비스를 모두 재시작하세요. Kubernetes에서는 `kubectl -n kubeast rollout restart deploy/auth-service deploy/k8s-service deploy/tool-server deploy/ai-service`를 실행하고 `streams.enabled`이면 `deploy/k8s-service-stream`도 포함합니다. Docker Compose에서는 `docker compose up -d`를 실행하세요. 교체 전후의 값이 서로 다른 파드 사이에서는 호출이 거절되므로 재시작이 끝나기 전에 처리한 승인은 다시 요청해야 할 수 있습니다.
- `ALERT_WEBHOOK_TOKEN`을 교체하면 클러스터별로 생성하는 토큰도 바뀝니다. 각 Alertmanager의 `http_config`를 새 토큰으로 갱신하세요([클러스터 요구 사항](cluster-requirements.md) §13).
- 값을 교체하기 전에 업그레이드했다면 다음 동작을 확인하세요.
  - Kubernetes에서는 짧은 값을 읽은 서비스의 새 파드가 종료됩니다. 기존 파드는 계속 응답하며 값을 교체해야 롤아웃이 완료됩니다.
  - `migrations.mode: job`이고 `INTERNAL_API_TOKEN`이 짧으면 마이그레이션 Job부터 중단됩니다(`kubectl -n kubeast logs job/kubeast-migrate`). 이때는 데이터베이스와 워크로드를 변경하기 전에 업그레이드가 실패합니다.
  - Docker Compose에서는 해당 서비스가 재시작을 반복합니다. 값을 교체하거나 `KUBEAST_TAG`를 이전 값으로 되돌리세요.

**0.8.1부터 2048비트 미만인 RSA 키는 토큰 검증에 사용하지 않습니다.** `auth.oidc.enabled`를 켰고 공급자가 작은 키로 ID 토큰을 서명하면 SSO 로그인이 `oidc_token`으로 거절됩니다. auth-service는 해당 키의 `kid`와 크기를 로그에 기록합니다(`OIDC: an RSA key of the provider under 2048 bits is not used …`). `auth.passwordLogin`이 허용하는 비밀번호 로그인에는 영향이 없습니다. 다른 서비스도 Kubeast가 발급한 토큰에 같은 검증 기준을 적용하므로 Kubeast 자체 서명 키가 2048비트 미만이라면 위의 키 교체 절차를 따르세요.

- 업그레이드 전에 공급자의 RSA 공개 키 크기를 확인하세요. 아래 명령은 `kid`별로 키의 바이트 길이를 비트 수로 환산해 출력합니다.

```bash
curl -s "$(curl -s <issuerUrl>/.well-known/openid-configuration | jq -r .jwks_uri)" \
  | jq -r '.keys[] | select(.kty == "RSA") | "\(.kid) \((.n | length) * 6 / 8 | floor * 8)"'
```

- 공급자의 키가 2048비트 미만이면 2048비트 이상의 새 서명 키를 등록하고 공급자가 새 키로 ID 토큰을 서명하도록 설정하세요.

### 제거

```bash
helm uninstall kubeast -n kubeast      # K8s
./install-docker.sh --uninstall        # Docker
```

`helm uninstall`로 릴리스를 제거해도 데이터가 있는 리소스는 남습니다. 같은 네임스페이스에 다시 설치하면 기존 데이터를 사용합니다.

| 남는 것 | 담긴 것 |
|---|---|
| PersistentVolumeClaim `kubeast-postgres-data` | 데이터베이스(`postgresql.persistence.resourcePolicy: keep`) |
| Secret `kubeast-secrets` | 데이터베이스·관리자 비밀번호, values에 넣은 AI 키, 웹훅·내부 토큰 |
| Secret `kubeast-auth-keys` | 로그인 토큰에 서명하는 키 |
| Secret `kubeast-redis-users` | Redis 사용자의 비밀번호([Redis 사용자](configuration.md#redis-사용자)) |
| 레이블 `app.kubernetes.io/managed-by=kubeast`가 붙은 Secret | Kubeast가 등록한 각 클러스터의 kubeconfig와 저장소 인증 헤더 |
| CustomResourceDefinition `modelconfigs.ai.kubeast.io` | AI 모델을 리소스로 관리하는 데 필요한 종류 정의와 해당 리소스 |
| Namespace `kubeast` | Helm은 네임스페이스를 지우지 않습니다 |

`helm uninstall` 후 남은 데이터까지 모두 삭제하려면 다음 명령을 실행하세요.

```bash
kubectl delete namespace kubeast                  # 클레임과 Secret이 같이 지워짐
kubectl delete crd modelconfigs.ai.kubeast.io     # ModelConfig가 전부 같이 지워짐
```

- 데이터베이스 볼륨은 클레임을 삭제할 때 함께 삭제됩니다. StorageClass가 볼륨을 유지하도록 설정했다면(`reclaimPolicy: Retain`) PersistentVolume도 직접 삭제하세요.
- 직접 만든 Secret(`secrets.existingSecret`, `auth.signingKey.existingSecret`)과 외부 데이터베이스는 삭제 대상에 포함되지 않습니다.
- 노드 셸을 활성화했다면 실제로 셸을 사용한 클러스터마다 `kubeast-node-shell` 네임스페이스가 남습니다([클러스터 요구 사항 §9](cluster-requirements.md#9-노드-셸)).
- Docker: `--uninstall`은 컨테이너와 데이터베이스 볼륨을 지웁니다. 체크아웃 폴더의 `.env`(비밀번호·키가 든 파일)는 직접 지울 때까지 남습니다.

---

## 설치 후 첫 설정

### 1. 접속

- NodePort: `http://<노드IP>:30333`
- 포트포워드: `kubectl -n kubeast port-forward svc/gateway 8000:8000`을 실행한 뒤 `http://localhost:8000`으로 접속하세요.
- Docker: `http://localhost:8000`

### 2. 관리자 비밀번호 확인

`admin.password`를 지정하지 않으면 설치할 때 초기 admin 비밀번호를 무작위로 생성합니다.
설치 스크립트가 끝나면 화면에서 비밀번호를 확인하세요.

```text
  Sign in
    ID            admin
    Password      KhHAm7GGGvXiT9ysnOiV     ← 설치 출력에서 바로 확인
```

화면에서 비밀번호를 확인하지 못했다면 다음 명령으로 언제든 다시 조회할 수 있습니다.

```bash
# K8s / Helm — 비밀번호를 그대로 출력합니다(bash, zsh, PowerShell 모두). 빈 줄이면 Secret에 그 키가 없거나 값이 비었습니다
kubectl -n kubeast get secret kubeast-secrets -o go-template='{{with .data.DEFAULT_ADMIN_PASSWORD}}{{. | base64decode}}{{end}}{{println}}'

# Docker — .env 파일의 DEFAULT_ADMIN_PASSWORD
grep DEFAULT_ADMIN_PASSWORD .env
```

EKS 예시처럼 `secrets.existingSecret`을 쓰면 차트는 `kubeast-secrets`를 만들지 않습니다. 같은 명령에 Secret 이름만 바꿔 직접 만든 Secret(예시는 `kubeast-app`)의 `DEFAULT_ADMIN_PASSWORD`를 읽으세요.

비밀번호를 직접 정하려면 설치할 때 `--set admin.password=<원하는비번>`을 넘기세요.

#### admin 계정에 못 들어갈 때

admin 비밀번호를 잊었거나, 로그인 실패로 계정이 잠겼거나, Admin 역할을 잃었다면 auth-service가 실행되는 환경에서 `reset-admin`을 실행하세요. 복구에는 Secret의 `DEFAULT_ADMIN_PASSWORD`를 사용합니다(Docker에서는 `.env`). 계정에 이 비밀번호와 Admin 역할을 설정하고 잠금을 해제한 뒤 기존 세션을 종료합니다. admin 계정을 이미 삭제했다면 다시 만듭니다. 비밀번호는 출력하지 않으며 복구 작업은 감사 로그에 `user.account.recover`로 남습니다. 이 비밀번호는 [임시 비밀번호](configuration.md#임시-비밀번호)라 로그인할 때 새로 정합니다(`admin.changeAtFirstSignIn: false`면 그대로 씁니다).

```bash
# K8s / Helm
kubectl -n kubeast exec deploy/auth-service -- /app/server reset-admin

# Docker
docker compose exec auth-service /app/server reset-admin
```

`admin` 이외의 계정을 복구하려면 `--email <계정>`으로 지정하세요. 공급자가 만든 계정도 Admin 역할을 다시 받고 잠금이 풀리지만 비밀번호는 받지 않습니다. 비밀번호 로그인은 계속 거절되며 명령의 마지막 줄에서 공급자로 로그인하라고 안내합니다.

- 계정 생성 방식에 관계없이 비밀번호로 로그인할 수 있는 예외는 `admin.email` 계정입니다. 공급자가 만든 관리자 계정이라면 Account 화면에 Change password가 없습니다. 이 경우 명령의 마지막 줄에서 비밀번호 변경 경로인 `POST /api/v1/auth/change-password`를 안내합니다.
- 생성된 비밀번호 대신 새 값을 사용하려면 먼저 `helm upgrade … --reset-then-reuse-values --set admin.password=<새 비번>`으로 설정을 변경하세요. Docker에서는 `.env`의 `DEFAULT_ADMIN_PASSWORD`를 변경합니다. `kubectl -n kubeast rollout restart deploy/auth-service`로 auth-service를 재시작한 뒤 `reset-admin`을 실행하세요. Docker에서 재시작하는 명령은 `docker compose up -d auth-service`입니다.

### 3. 로그인 후 클러스터 연결 (Connect your cluster)

먼저 `admin` 계정으로 로그인하세요. 첫 로그인에서는 새 비밀번호를 정해야 들어갈 수 있습니다(`admin.changeAtFirstSignIn: false`면 로그인한 뒤 바로 비밀번호를 변경하세요). 등록된 클러스터가 없으면 `/setup` 마법사가 열립니다. 마법사와 해당 API를 사용하려면 관리자 권한이 필요합니다.

- **Use this cluster** — Kubeast가 실행 중인 클러스터에 ServiceAccount 권한으로 자동 연결합니다. 이 방식으로 등록하면 Kubeast가 설치 클러스터를 식별해 [자체 Namespace의 보호 대상 작업을 전역 관리자에게만 허용](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)합니다.
  - kubeconfig로 등록할 때도 `kube-system` UID로 클러스터를 식별합니다. 이미 등록된 클러스터로 확인되면 Use this cluster와 kubeconfig 어느 방식으로 다시 등록해도 거절하고 이미 있는 이름을 알려 줍니다.
  - UID를 조회할 때는 등록할 kubeconfig의 자격 증명을 사용합니다. 이 자격 증명에는 `kube-system` Namespace의 `get` 권한이 필요합니다. ClusterRole `kubeast-impersonator`에 이 권한이 있습니다([클러스터 요구 사항](cluster-requirements.md) §1).
  - UID를 읽을 수 없으면 중복 검사를 건너뛰고 UID 없이 등록하므로 같은 클러스터를 다시 등록할 수 있습니다. 등록된 클러스터의 kubeconfig를 교체할 때는 두 UID를 비교해(UID 없이 등록한 클러스터는 저장된 kubeconfig로 읽습니다) 다른 클러스터면 거절합니다. 비교할 수 없으면 바꾸기 전에 묻습니다. API는 요청에 `accept_uncompared_kubeconfig: true`가 있을 때까지 409 `cluster_not_compared`로 답합니다.
- **Connect external cluster** — 다른 클러스터를 연결하려면 kubeconfig를 등록하세요(멀티클러스터). API 서버 주소를 비워 두면 연결 확인 과정에서 실제 접속 주소를 저장합니다. 이미 주소 없이 등록했다면 **Admin > Clusters**에서 연결 테스트를 실행하세요.

Kubeast 설치 클러스터에 부여한 역할은 쿠버네티스에서 클러스터 전체에 적용됩니다. Write는 모든 Namespace에서 `edit` 권한을 갖고 Admin은 `cluster-admin` 권한을 갖습니다. 로그인 서명 키와 다른 클러스터의 자격 증명이 있는 자체 Namespace에서는 Kubeast 앱이 보호 대상 작업을 전역 관리자에게만 허용합니다. 쿠버네티스에 직접 접속하는 사용자의 접근은 RBAC으로 별도로 제한해야 합니다([자세히](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)).

클러스터 준비물: Kubeast는 등록한 클러스터에 아무것도 설치하지 않습니다.
등록할 클러스터마다 필요한 권한(RBAC)을 설정하세요. 그래프, 비용, 정책 보고서 등의 기능은 대상 클러스터에 설치된 metrics-server, Prometheus, OpenCost, Kyverno 등에서 데이터를 읽습니다.

- [docs/ko/cluster-requirements.md](cluster-requirements.md): 기능별 요구 사항, 클러스터에서 필요한 도구를 찾는 방법, 확인 명령과 예시
- `deploy/examples/target-cluster/`: 예시 값
- `scripts/render-target-rbac.sh`: 등록 클러스터에 줄 권한을 렌더링하는 스크립트

**EKS 클러스터**는 IAM으로 인증합니다.

- Kubeast 파드의 IRSA 롤(`values.yaml`의 `aws.irsaRoleArn`)이 `-r`로 지정한 대상 롤을 AssumeRole합니다.
- 대상 클러스터의 access entry에서 대상 롤을 Kubernetes 그룹에 매핑합니다.
- 그룹 권한은 `helm/kubeast/files/impersonation-rbac.yaml`에 있습니다.

k8s-service와 tool-server 이미지에는 `aws-iam-authenticator`가 포함돼 있습니다. kubeconfig에 정적 자격 증명을 저장하지 말고 exec 플러그인을 지정하세요.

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

kubeconfig를 등록할 때는 허용 목록(`multicluster.execCommands`, 기본값 `aws-iam-authenticator`)에 있는 exec 명령을 쓰세요. env에 `AWS_ACCESS_KEY_ID` 같은 정적 키를 넣으면 등록을 거부합니다.

#### Connect your cluster: 세 가지 방법

어느 방법이든 클러스터에는 [클러스터 준비물 §1](cluster-requirements.md)의 RBAC가 있어야 합니다. 처음 두 방법은 적용할 RBAC를 만들어 줍니다.

1. **터미널에서, 일회용 코드로.** 기본값은 꺼짐입니다. `auth.clusterRegisterCodes.enabled`로 켠 뒤([설정](configuration.md)) 진행합니다.
   - **Admin > Clusters**에서 **Register cluster**를 열고 **CLI** 탭을 고릅니다. **Display name**을 넣고(명령에 넣을 kubeconfig 컨텍스트가 있으면 함께 입력) **Make command**를 누르면 창에 일회용 코드(`kbr_…`)와 실행할 명령이 한 번만 나옵니다. 창을 열어 두세요.
   - kubectl이 그 클러스터에 닿는 컴퓨터에서 실행합니다: `KUBEAST_REGISTER_CODE=kbr_… bash kubeast-cluster-add.sh --url https://<kubeast> [--context <your-context>]`. 스크립트는 `https://<kubeast>/downloads/kubeast-cluster-add.sh`에서 받습니다. 코드는 환경 변수로 받으므로 프로세스 목록에 보이지 않습니다. bash, kubectl, curl이 필요하고, 컨텍스트의 신원이 ClusterRoleBinding을 만들 수 있어야 합니다.
   - 스크립트는 컨텍스트와 서버 주소를 보여 주고 바꾸기 전에 물어봅니다(`--yes`는 질문 생략, `--dry-run`은 적용 없이 YAML만 출력). RBAC와 ServiceAccount 토큰을 적용하고, 만든 kubeconfig를 Kubeast에 보낸 뒤 기다립니다. 클러스터에 없는 Namespace의 Role·RoleBinding(`viewerProxyServices`, `features.logFiles`, `customRoles`)은 빼고, 그 이름과 거기서 안 되는 기능을 알려 줍니다. 스크립트는 Namespace를 만들지 않습니다. kubeconfig의 주소에 Kubeast가 닿지 못하면(kind의 `127.0.0.1` 등) `--server <Kubeast가 닿는 주소>`를 넘기세요.
   - 그러면 창에 스크립트가 보낸 **server host**가 보입니다. 의도한 클러스터가 맞는지 확인하고 **Register this server**를 누르세요. 관리자가 누르기 전에는 아무것도 등록되지 않습니다.
   - 이 방법은 토큰 kubeconfig만 받습니다. exec 플러그인을 쓰는 kubeconfig(EKS)는 받지 않으므로, EKS는 세 번째 방법으로 등록하세요. `--remove`는 스크립트가 만든 것을 지웁니다.
2. **손으로, 창이 주는 RBAC로.** **Register cluster**에서 **External**을 고르면 **Prepare the cluster** 패널이 그 클러스터에 줄 RBAC와 credential을 보여 줍니다. **Copy**나 **Download**로 가져와(**RBAC**, **Credential** 탭마다 파일이 따로 있습니다) kubectl로 클러스터에 적용한 뒤, kubeconfig를 만들어 창에 붙여 넣으세요. 패널이 차트가 렌더하지 않는다고 하면(Docker Compose) [클러스터 준비물 §1](cluster-requirements.md)대로 `scripts/render-target-rbac.sh`를 실행하세요.
3. **기존 kubeconfig 붙여 넣기.** 클러스터에 RBAC가 이미 있으면 **Register cluster** > **External**에 kubeconfig를 붙여 넣으세요. exec 플러그인을 쓰는 EKS도 이 방법입니다(위 참고).

등록한 뒤에는 **Admin > Clusters**에서 그 클러스터 행의 **Check**를 누르세요. 권한과 저장소(metrics-server, Prometheus, OpenCost, 로그·트레이스 저장소)가 있는지 클러스터에 물어보고, 고칠 YAML을 보여 줍니다([클러스터 준비물 §1](cluster-requirements.md)). 저장소를 채우는 도구의 values는 [Target stack](target-stack.md)에 있습니다.

### 4. AI 활성화

**Admin > AI Models**에서 OpenAI / Anthropic / Gemini 등의 API 키를 등록하면 AI 어시스턴트를 사용할 수 있습니다.

모델 드롭다운은 설정한 키와 주소로 공급자에 조회한 모델을 표시합니다.

- ai-service는 Anthropic에 `GET /v1/models`를 호출하고, 그 밖의 공급자(OpenAI, Gemini, Ollama, OpenAI 호환 게이트웨이)에는 `GET {base_url}/models`를 호출합니다.
- 임베딩·음성·이미지 모델은 목록에서 뺍니다.
- 모델 목록을 조회하는 `POST /api/v1/ai/model-configs/models`는 관리자만 호출할 수 있습니다. 키와 주소에는 연결 테스트와 같은 규칙을 적용합니다.
- 키가 없거나 목록을 받지 못하면 내장 목록과 실패 이유를 표시하며, "모델 이름 직접 입력"도 사용할 수 있습니다.
- 목록은 서버가 조회하므로 브라우저가 Kubeast 밖으로 요청을 보내지 않습니다. 내부망에서도 사내 게이트웨이나 Ollama를 모델 주소로 설정하면 해당 서버가 제공하는 목록을 볼 수 있습니다.

모델 주소는 다음 규칙으로 검사합니다.

- 모델 주소는 공개 주소여야 합니다. 사설 주소로 해석되는 호스트에 연결하려면 `ai.baseUrlAllowedHosts`에 등록하세요. 클라우드 메타데이터 주소는 허용 목록에 등록해도 거절합니다.
- 설정을 저장·테스트·사용할 때 주소를 검사하고 연결할 때마다 실제 접속 주소를 다시 확인합니다. 두 검사에서 이름이 서로 다른 주소로 해석되면 요청을 보내지 않습니다.
- 채팅에는 주소를 공개하지 않고 주소가 거절되었다고만 알립니다. **연결 테스트**와 모델 드롭다운 아래 안내에서는 주소와 목록 조회 가능 여부를 알려 줍니다.
- 공급자 내장 주소(`base_url`이 없는 설정)와, 저장된 설정이 없을 때의 차트 `ai.baseUrl`에는 이 규칙이 적용되지 않습니다.
- ai-service가 프록시(`HTTP_PROXY`, `HTTPS_PROXY`)를 사용하면 프록시가 모델 호스트의 주소를 해석하므로 연결 시점의 검사는 실행하지 않습니다. `NO_PROXY`에 지정한 호스트에는 직접 연결하므로 실제 주소를 검사합니다.

AI 없이 콘솔만 사용하려면 `ai.enabled: false`로 설치하세요.

- ai-service, tool-server, ModelConfig 컨트롤러를 배포하지 않습니다.
  - 새 설치에는 CRD도 없습니다.
  - 켰다가 끈 설치에는 CRD와 ModelConfig가 남습니다.
- 게이트웨이는 `/api/v1/ai` 요청에 JSON 형식으로 503을 반환합니다.
- 화면은 `/api/v1/cluster/features`의 `ai.enabled`를 보고 AI 채팅, 플로팅 어시스턴트, AI 관리 페이지, MCP 안내를 숨깁니다.

AI를 활성화해도 provider SDK는 ai-service가 모델 클라이언트를 처음 만들 때 불러옵니다. MCP SDK는 `mcp.enabled`를 켰을 때만 불러와 유휴 상태의 메모리 사용량을 줄입니다.

Anthropic(provider `anthropic`)을 호출할 때는 OpenAI 호환 주소 대신 Messages API(`/v1/messages`)를 씁니다.
`app/services/anthropic_messages.py`가 응답을 다른 공급자와 같은 형식으로 변환합니다.

- 샘플링 옵션: Claude 4.7 이후 모델이거나 모델 이름에서 버전을 확인할 수 없으면 `temperature`·`top_p`·`top_k`를 보내지 않습니다. 이런 모델은 기본값 이외의 값을 받으면 400을 반환합니다.
- thinking: 모델 기본값을 따르며, Claude 5 계열은 기본으로 켜져 있습니다.
  - 도구 호출 사이에는 API 요건에 맞춰 현재 턴의 thinking 블록을 수정하지 않고 다시 보냅니다.
  - thinking 토큰도 `max_tokens` 한도에 포함됩니다. Claude 5 계열과 이름에 버전이 없는 모델에는 호출자가 지정한 `max_tokens`에 4,096을 더해 전송합니다. 한도를 늘려도 요금은 실제 사용량만큼 부과됩니다.
- 프롬프트 캐시: 자동 캐시(`cache_control`)는 기본으로 활성화됩니다. 끄려면 모델 설정 옵션에 `prompt_cache: false`를 지정하세요. 사용량에 표시되는 전체 입력 토큰 수에는 캐시에서 읽은 토큰도 포함됩니다.
- 키는 지금처럼 `ANTHROPIC_API_KEY`(또는 `KUBEAST_AI_KEY_*`)에 두세요. base_url에 예전 호환 주소(`https://api.anthropic.com/v1/`)가 들어 있어도 그대로 동작합니다.

**Azure OpenAI (provider `azure`, CRD `azureopenai`)** — Azure의 **v1 API**만 씁니다. v1 API는 2025-08부터 제공되며, OpenAI 호환이고 날짜 형식의 `api-version`이 없습니다.
연결 테스트와 채팅은 같은 코드를 사용합니다. 가짜 서버와 OpenAI 호환 서버에서는 확인했으며 실제 계정에서의 검증은 아직 진행하지 않았습니다.

- 주소: `https://<리소스>.openai.azure.com/openai/v1/`을 지정하세요. `…services.ai.azure.com/openai/v1/` 또는 API Management 같은 게이트웨이 주소도 지원합니다. 키를 다른 곳으로 보내지 않도록 주소는 반드시 입력해야 합니다.
- 모델 입력란: Azure AI Foundry → 배포에서 확인한 **배포 이름**을 입력하세요. 모델 이름을 입력하는 곳이 아니며 공급자 모델 목록도 제공되지 않으므로 직접 지정해야 합니다.
- 키: `KUBEAST_AI_KEY_*` 변수에 두면 `Authorization: Bearer` 헤더와 `api-key` 헤더에 모두 실어 보냅니다.
- 지원 범위: 예전 배포별 주소(`…/openai/deployments/<배포>`)나 날짜 형식의 `api-version`을 쓰면 저장 또는 연결 테스트 시 요청을 거절하고 v1 주소를 안내합니다. Entra ID 토큰 인증도 아직 지원하지 않습니다.
- Private Link를 사용해 리소스의 호스트 이름이 사설 주소로 해석된다면 `ai.baseUrlAllowedHosts`에 호스트를 추가하세요.
- CRD에서는 `spec.baseURL`에 v1 주소를, `spec.model`에 배포 이름을 지정하세요. CRD에 `azureOpenAI` 블록이 없으므로 API 서버는 이 블록을 보관하지 않습니다.

ModelConfig의 provider(`spec.provider`)는 `openai`, `anthropic`, `azureopenai`, `gemini`, `ollama`, `claude-code` 중 하나입니다.

- `bedrock`, `geminivertexai`, `anthropicvertexai`는 API 서버에서 거절합니다. 이전 버전에서는 이 값을 허용했지만 Kubeast에서 해당 공급자를 호출할 수는 없었습니다.
- 이 모델을 사용하려면 OpenAI 호환 엔드포인트로 연결하세요. 공급자가 호환 엔드포인트를 제공하면 직접 연결하고, 없으면 LiteLLM 같은 게이트웨이를 앞에 둡니다. provider `openai`에서 `spec.baseURL`에 주소를 지정하고 `spec.apiKeyEnv`에 게이트웨이 키를 보관한 변수 이름을 넣으세요. 화면에서 설정하려면 **Admin > AI Models**에서 provider `custom`을 선택하세요.
- LiteLLM은 연결된 모델이 지원하지 않는 옵션(예: 추론 모델의 `temperature`)을 받으면 400("does not support parameters")을 반환합니다. 옵션이 특정 값으로 제한된 모델(예: `temperature=1`만 허용하는 Claude 모델)에 다른 값을 보내면 400("does not support temperature=0.7")을 반환합니다. Kubeast는 거절된 옵션을 제외하고 재시도하며, 같은 ai-service 파드에서는 재시작 전까지 이후 호출에서도 해당 옵션을 제외합니다. 프록시의 `litellm_settings`에 `drop_params: true`를 설정하면 LiteLLM이 지원하지 않는 옵션을 제거해 요청을 처리합니다.
- 업그레이드 전에 지원하지 않는 공급자로 저장한 ModelConfig는 삭제되지 않지만 컨트롤러가 더 이상 동기화하지 않습니다. `kubectl get modelconfigs -A`로 공급자를 확인한 뒤 `spec.provider`를 변경하거나 리소스를 삭제하세요. 리소스를 삭제하면 **Admin > AI Models**에서도 해당 설정이 삭제됩니다.

키 변수: **Admin > AI Models**와 설정 화면에는 키 값 대신 키를 보관한 ai-service 환경변수의 이름을 입력하세요. **Custom / Other**에는 기본 변수 이름이 없으므로 `ai.apiKeysSecret`에 등록한 `KUBEAST_AI_KEY_<이름>`을 지정해야 합니다.

`custom` 설정과 `base_url`을 직접 지정한 다른 공급자 설정에는 `OPENAI_API_KEY`를 자동으로 전달하지 않습니다. 키 변수를 생략하면 인증 키 없이 호출합니다. 키를 요구하지 않는 게이트웨이나 로컬 서버는 이 방식으로 사용할 수 있습니다. 키 없이 보낸 요청이 거절되면 키 변수가 지정되지 않았다고 안내합니다. 변수 이름은 지정했지만 ai-service에서 값이 비어 있다면 해당 변수 이름을 표시하고 설정을 거절합니다.

`openai` 설정은 OpenAI API로 직접 보낼 때만 `OPENAI_API_KEY`를 기본 키로 사용합니다. `base_url`이 없거나 `https://api.openai.com` 또는 하위 호스트를 가리키고, 키 변수를 지정하지 않았거나 지정한 변수가 비어 있을 때 적용됩니다. 다른 공급자에는 이 기본 키를 전달하지 않습니다.

- API 또는 ModelConfig에서 `openai` 설정에 다른 `base_url`을 지정했다면 해당 엔드포인트의 키 변수도 명시해야 합니다. `OPENAI_API_KEY`를 해당 엔드포인트에 전달하려는 경우에도 이름을 명시하세요. 지정하기 전까지는 설정을 거절합니다.
- `ollama`는 키 변수를 지정하지 않으면 키 없이 호출합니다. 지정한 변수가 비어 있으면 `custom`과 마찬가지로 설정을 거절합니다.

`anthropic`, `gemini`, `google`, `azure`는 키가 필요한 공급자입니다. 키 변수에 값이 없으면 설정을 거절합니다. 화면에서도 변수 이름을 입력해야 **Test**와 **Create**(또는 **Update**) 버튼이 활성화됩니다.

API로 모델 설정을 저장할 때는(`POST`와 `PATCH /api/v1/ai/model-configs`) 위 공급자 또는 `azure`, `google`(Gemini), `custom`을 지정하세요. 새 OpenAI 호환 엔드포인트는 `custom`을 선택하고 `base_url`에 주소를 입력하세요.

- 위 공급자에서 `base_url`을 생략하면 **Test**, 모델 드롭다운, 채팅 모두 공급자의 기본 주소로 연결합니다.
- `custom`과 그 밖의 공급자는 `base_url`을 지정해야 합니다. Kubeast는 지정한 주소를 OpenAI 호환 엔드포인트로 호출합니다. 0.8.0 전에 다른 공급자 이름과 `base_url`을 함께 저장한 설정도 계속 사용할 수 있습니다.
- `custom`과 그 밖의 공급자에서 `base_url`을 생략하면 400을 반환합니다. 0.8.0 전에는 같은 설정에서 채팅 요청이 OpenAI로 전송됐고 `groq`, `deepseek`, `mistral`, `together`, `fireworks`의 **Test** 요청은 각 공급자로 전송됐습니다.
- 업그레이드 전에 주소 없이 저장한 설정도 목록에는 남습니다. 채팅과 **Test**는 요청을 보내기 전에 해당 설정을 거절합니다. 비활성화하거나 삭제할 수 있으며, 다른 항목을 변경하려면 `base_url`을 지정하거나 위 공급자 중 하나로 바꾸세요.
- **Test**는 채팅과 같은 방법으로 한 번 묻습니다. 주소와 API가 같고(Gemini는 Google의 OpenAI 호환 API), 설정의 옵션, 추가 헤더, 답 길이와 작은 도구 하나를 함께 보냅니다. Ollama에는 짧은 답을 요청합니다. `base_url`이 없는 Gemini 설정에 Google이 429로 답하면 할당량 경고와 함께 성공으로 표시합니다.
- 도구를 받지 않는 모델은 **Test**가 실패하고, 공급자가 보낸 메시지가 나옵니다. AI Chat과 조사는 호출에 도구를 함께 보냅니다. Optimization 설명은 도구를 보내지 않으므로, 이런 모델도 저장해서 그 용도로 선택할 수 있습니다.

**그 밖의 OpenAI 호환 공급자**를 사용하려면 provider에 `custom`을 선택하고 `base_url`에 주소를 지정한 뒤 키를 입력하세요.

| 공급자 | `base_url` |
| --- | --- |
| Groq | `https://api.groq.com/openai/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Mistral AI | `https://api.mistral.ai/v1` |
| Together AI | `https://api.together.ai/v1` |
| Fireworks AI | `https://api.fireworks.ai/inference/v1` |
| 클러스터 내부의 LiteLLM 프록시 | 프록시 Service 주소(예: `http://litellm.<namespace>.svc:<port>`) |

- **Test**는 질문과 함께 도구 하나를 보내므로, 도구를 받지 않는 모델은 채팅에서처럼 **Test**에서도 실패합니다.
- DeepSeek의 사고 모드나 Together의 사고 모델처럼 추론 내용을 `reasoning_content` 또는 `reasoning`으로 반환하는 모델에는 공급자 요건에 따라 다음 도구 호출 요청에 이전 추론 내용을 포함해 보냅니다.
- 클러스터 내부의 LiteLLM 프록시는 사설 주소를 사용하므로 호스트를 `ai.baseUrlAllowedHosts`에 등록하세요. `networkPolicy.enabled`가 켜져 있으면 `networkPolicy.allowExternalEgressCIDRs`에 주소와 포트도 지정해야 합니다. EKS VPC CNI에서는 Service의 cluster IP를 사용하세요([클러스터 요구사항 §15](cluster-requirements.md#ai-서비스가-밖으로-여는-연결)).
- 주소는 각 공급자의 문서에서 확인했습니다. 호출 동작은 가짜 서버에서만 검증했으며 실제 서비스에서는 아직 확인하지 않았습니다.

다음 동작은 OpenAI 호환 엔드포인트에 연결할 때 적용됩니다. provider가 `custom`이거나 다른 공급자에서 `base_url`을 지정한 경우이며, 공급자 자체 API를 호출할 때는 해당하지 않습니다.

- DeepSeek의 사고 모드(기본 켬)는 도구가 포함된 요청에 이전 응답의 추론 내용(reasoning)을 모두 포함해야 합니다. Kubeast는 턴이 끝나면 추론 내용을 보관하지 않으며, 알림 조사가 첫 모델 호출 전에 수행한 조회에도 추론 내용이 없습니다. 엔드포인트가 이전 추론 내용을 요구하는 400을 반환하면 `{"thinking": {"type": "disabled"}}`를 추가해 한 번 재시도합니다.
  - 이후 같은 엔드포인트에서 도구를 호출할 때 이전 응답에 추론 내용이 빠져 있으면 사고 모드를 끕니다. 대화의 두 번째 질문부터, 그리고 모든 알림 조사에 해당하며 적용 범위는 ai-service 파드가 재시작할 때까지입니다. options에 `thinking`을 명시하면 지정한 값을 그대로 보냅니다.
- Mistral이 지원하지 않는 필드를 받으면 스키마 검증 오류 422의 `detail` 안에 있는 `loc`로 필드 이름을 알려 줍니다. Kubeast는 매개변수 이름이 명시된 400과 같은 방식으로 처리합니다. 해당 매개변수를 제외하고 한 번 재시도하며 이후 호출에서도 제외합니다.
- 알림 조사가 첫 모델 호출 전에 수행한 조회에는 영문자와 숫자로 구성된 아홉 자리 id(`kstep0001`)를 사용합니다. 도구 호출만 있고 본문이 없는 assistant 메시지는 Mistral API에서 허용하는 대로 `content`를 null로 보냅니다. 채팅은 이전부터 null을 사용했습니다.
- Mistral의 사고 모델처럼 `content`를 조각 목록으로 반환하면 텍스트 조각만 읽습니다. 추론 조각은 화면에 표시하거나 저장하지 않습니다.
- 모델이 `tool_calls` 대신 응답 본문에 JSON(`{"name": …, "arguments": …}`)을 적어도 Kubeast는 도구를 실행하지 않습니다. 채팅은 `{`로 시작하는 응답을 끝까지 받은 뒤 내용을 판별합니다. 모델에 제공한 도구 하나를 호출하는 형식이라면 채팅과 알림 조사 모두 도구 호출이 텍스트로 반환됐다는 오류를 표시하고 종료합니다. 이 경우 도구 호출을 `tool_calls`로 반환하는 모델을 선택하세요. `{`로 시작해도 도구 호출이 아닌 응답은 수신이 끝나면 전체를 한 번에 표시합니다.
- 모델이 `tool_choice`를 거절하면 알림 조사에서도 채팅과 동일하게 이 옵션을 제외하고 한 번 재시도합니다.

**Claude 구독으로 쓰기 (provider `claude-code`, 개인용)** — API 키 대신 Claude Pro/Max 구독의 `claude setup-token` 값으로 채팅합니다.
구독 토큰은 Claude Code에서만 쓸 수 있으므로, ai-service는 모델을 호출할 때마다 Claude Agent SDK(`app/services/claude_code.py`)로 Claude Code를 띄웁니다.
Claude Code가 도구를 호출하면 같은 프로세스 안에서 채팅용 도구 코드가 요청을 처리합니다.
따라서 API 키 방식과 동일한 도구 목록, 쓰기 승인 카드, 마스킹 규칙을 사용합니다. 감사 로그에도 같은 `ai.tool.call`과 `ai.chat.complete`를 남기며 provider는 `claude-code`로 기록합니다.

- **혼자 쓰는 설치에서만** 켜세요. Anthropic 약관은 구독을 본인 사용으로 한정하므로, 팀이나 여러 사용자가 쓰는 Kubeast에 넣으면 안 됩니다. 관리 화면에서도 이 프로바이더를 고르면 같은 경고가 나옵니다.
- 켜는 법: ① 본인 PC에서 `claude setup-token`으로 유효 기간 1년짜리 토큰을 만들어 `ai.claudeCodeOAuthToken`(또는 `apiKeysSecret`의 `CLAUDE_CODE_OAUTH_TOKEN` 키)에 넣고, `ai.providers.claudeCode.enabled: true`로 설정해 배포하세요.
  - 기능을 켜면 ai-service는 Claude Code가 포함된 같은 버전의 `<버전>-claude-code` 이미지로 전환합니다. 기본 이미지보다 약 250 MB 크며 기본 이미지에는 Claude Code가 없습니다.
  - 이미지를 직접 빌드한다면 `--build-arg WITH_CLAUDE_CODE=true`로 빌드하고 `ai.providers.claudeCode.imageTagSuffix: ""`로 두세요.
  - ② **Admin > AI Models**에서 "Claude subscription"을 고르면 변수 이름이 `CLAUDE_CODE_OAUTH_TOKEN`으로 채워집니다.
  - 연결을 테스트한 뒤 저장하세요.
  - 설정을 끈 상태이거나 이미지에 Claude Code가 없으면 목록에 "Not set up"이 흐리게 표시됩니다. 이 항목을 선택하면 사용할 수 없는 이유가 나오고 테스트·저장 버튼은 비활성화됩니다.
- 격리: Claude Code를 실행할 때 다음 규칙을 적용합니다.
  - 실행마다 임시 HOME과 설정 디렉터리를 새로 사용합니다.
  - Claude Code 기본 도구(Bash, 파일, 웹)는 없고, 설정 파일과 CLAUDE.md를 읽지 않습니다.
  - ai-service 환경변수 중 경로, 프록시, CA 변수만 유지합니다. 나머지는 빈 값으로 덮어쓰므로 모델 키와 DB 주소는 전달되지 않습니다.
  - 토큰은 `CLAUDE_CODE_OAUTH_TOKEN`으로만 전달합니다.
  - Claude Code는 모든 프롬프트를 쓴 그대로 받습니다.
- 인증 설정: `CLAUDE_CODE_OAUTH_TOKEN`은 claude-code 전용입니다. claude-code에는 base_url이나 다른 공급자의 키 변수를 지정할 수 없습니다. 이 기능을 끈 설치에서 claude-code 설정을 새로 저장하면 400을 반환합니다. 연결 테스트에서 거절 사유를 확인할 수 있습니다.
- 동시 실행 한도: 채팅 턴은 서버별 실행 슬롯을 먼저 확보한 뒤 설치 전체에서 공유하는 실행 슬롯을 확보해야 시작합니다.
  - `maxConcurrent`(기본 2)는 ai-service 서버 한 대에서 동시에 실행할 수 있는 Claude Code 프로세스 수입니다. 이 한도에 따라 서버에 필요한 메모리가 달라집니다.
  - `maxConcurrentTotal`은 설치 전체의 동시 실행 한도입니다. 기본값 0은 `maxConcurrent`와 같은 수를 사용한다는 뜻입니다. 모든 ai-service 복제본이 DB에서 실행 슬롯을 공유하므로 서버 수가 늘어도 구독 사용량은 전체 한도를 넘지 않습니다. 서버당 2개 × 서버 3대에서 6개를 동시에 실행하려면 `maxConcurrentTotal`이 6 이상이어야 합니다.
  - 장애나 노드 유실로 서버가 중단되면 점유 중이던 실행 슬롯은 60초 뒤 자동으로 해제됩니다.
  - 설치 전체의 실행 슬롯은 데이터베이스의 `claude_code_slots` 테이블에서 행 단위로 관리합니다. 열은 lane, slot, owner, heartbeat_at이며 사용자나 대화 정보는 저장하지 않습니다. owner는 실행할 때마다 ai-service 파드 이름 뒤에 무작위 16진수 12자리를 붙여 생성합니다.
  - DB에서 응답을 받지 못해 60초 동안 실행 슬롯을 갱신하지 못하면 다음 요청이 슬롯을 사용할 수 있습니다. 먼저 시작한 응답은 중단하지 않습니다. 이 응답이 끝날 때까지 설치 전체에서는 `maxConcurrentTotal`보다 하나 더 실행될 수 있지만 서버별 `maxConcurrent` 한도는 계속 적용됩니다.
  - 한 턴의 실행 시간은 `turnTimeoutSeconds`(기본 600초, 0.8.2까지는 300초), 모델 호출 횟수는 `maxTurns`(기본 20회, `ai.chat.maxSteps`와 같음, 0.8.2까지는 10회)로 제한합니다. 이 시간은 Claude Code 실행 하나 전체(모델 호출과 도구 호출을 합친 것)에 걸립니다. 이 시간을 넘긴 실행은 아래의 후속 실행으로 넘어가지 않고 오류로 답변을 끝냅니다. 끝나지 않는 실행은 그동안 실행 슬롯을 잡고 있으므로, `maxConcurrent`가 2이면 다른 질문이 `queueWaitSeconds` 뒤 사용 중으로 끝날 수 있습니다.
  - 채팅 턴이 `maxTurns`에 도달하면 도구 없이 한 번 더 실행해 이미 받은 도구 결과로 답변을 작성합니다. 이 후속 실행도 실행 슬롯을 확보해야 하며 `turnTimeoutSeconds`는 별도로 적용됩니다.
  - 턴마다 Claude Code 프로세스 하나가 최대 약 300 MB를 사용합니다. 공급자를 켜면 ai-service의 메모리 한도는 `resources.aiService.limits.memory`(기본 1Gi)와 `ai.providers.claudeCode.memoryLimit`(기본 2Gi) 중 큰 값입니다. 후자의 기본값은 서비스 자체와 채팅 프로세스 2개, 조사 프로세스 1개를 고려한 값입니다. `maxConcurrent`를 늘리면 추가 프로세스 하나당 약 300 MB씩 `memoryLimit`도 늘리세요. `""`로 두면 `resources.aiService.limits.memory`만 적용합니다.
- 실행 대기: 빈 실행 슬롯이 없으면 채팅 턴은 `queueWaitSeconds`(기본 60초)까지 대기합니다.
  - 대기 중에는 AI Chat과 플로팅 채팅에 "차례를 기다립니다 — 다른 질문을 처리하고 있습니다."가 표시됩니다.
  - 대기 시간이 지나면 "Claude Code가 바쁩니다. 잠시 뒤 다시 질문하세요."라는 안내와 함께 답변이 끝납니다.
  - `maxTurns` 이후의 후속 실행도 같은 대기열을 사용합니다. 이미 조회한 결과는 화면에 남지만 이때는 대기 안내를 따로 표시하지 않습니다. 제한 시간 안에 실행 슬롯을 확보하지 못하거나 후속 실행이 시작되지 않으면 조회 결과를 유지한 채 답변을 끝냅니다. 화면에는 Claude Code가 사용 중이거나 시작되지 않았으니 다시 질문하라는 안내가 표시됩니다.
  - 대기 중에 중단을 누르면 즉시 대기열에서 빠집니다. 실행 슬롯은 사용하지 않습니다.
- **알림 → AI 조사**도 이 프로바이더로 실행됩니다.
  - 알림 조사는 채팅과 별도인 서버별 실행 슬롯 하나를 사용하며 `maxConcurrentTotal` 집계에서 제외됩니다. 조사 때문에 채팅이 대기하지 않으며 서버가 3대라면 조사는 최대 3개까지 동시에 실행할 수 있습니다.
  - 따라서 알림 조사를 켜면 서버 한 대에서 동시에 실행할 수 있는 Claude Code 프로세스는 `maxConcurrent` + 1개입니다.
  - 조사 단계 수는 API 키 방식과 동일하게 `maxSteps`로 제한합니다. 마지막 단계에서는 도구를 사용하지 않고 보고서를 작성합니다.
- 모델 선택: 공급자에서 모델 목록을 조회할 수 없습니다. 내장 목록에서 선택하거나 모델 이름을 직접 입력하세요.
