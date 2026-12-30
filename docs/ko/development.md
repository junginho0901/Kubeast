[English](../development.md) | **한국어**

# 개발

## 디렉터리 구조

```
.
├── services/
│   ├── ai-service/                  # Python · FastAPI · LLM 통합 / Tool calling
│   ├── auth-service-go/             # Go · 인증 / RBAC / 클러스터 레지스트리
│   ├── k8s-service-go/              # Go · K8s 리소스 API / Helm / 멀티클러스터
│   ├── session-service-go/          # Go · 채팅 세션
│   ├── tool-server/                 # Go · AI Tool 백엔드 (kubectl)
│   ├── model-config-controller-go/  # Go · ModelConfig CRD 컨트롤러
│   └── pkg/                         # Go 공통 (audit / auth / cluster / config …)
├── frontend/                        # React + TS + Tailwind
├── helm/kubeast/                    # Helm 차트 — 모든 설치 경로의 유일한 매니페스트 원본 (정본 nginx.conf = files/nginx.conf)
├── deploy/kind/                     # 로컬 kind 개발 설치 값 (values.yaml; 개인 값은 values.local.yaml, git 제외)
├── deploy/examples/target-cluster/   # 대상 클러스터 준비물 예시 값 (Prometheus·OpenCost 차트, 클러스터별 RBAC 값 — docs/ko/cluster-requirements.md)
├── docs/                            # 운영 문서 (클러스터 준비물·SSO·메트릭·감사·백업·공급망)
├── e2e/                             # Playwright E2E (라이브 클러스터 대상)
│   ├── actions/                     # 옵트인 동작 스위트 — UI 동작 94개 + kubectl 검증 (E2E_ACTIONS=1 --project=actions)
│   └── demo/                        # 소개 사이트 영상 대본 (E2E_DEMO=1 --project=demo, scripts/site-media.sh)
├── scripts/                         # 빌드/배포/개발 스크립트
├── site/                            # 소개 사이트 (GitHub Pages, .github/workflows/pages.yaml)
├── install.sh                       # K8s 원라인 설치
├── install-docker.sh                # Docker 원라인 설치
└── docker-compose.yml               # (+ docker-compose.build.yml 빌드 override)
```

---

## kind 개발 루프

로컬 개발은 kind 클러스터에서 진행하며, dev 클러스터를 설치할 때도 배포와 같은 Helm 차트를 사용합니다. `deploy/kind/values.yaml`에는 NodePort 30080, localhost origin, 데모 계정, 토큰 60분처럼 dev 환경에만 필요한 값을 둡니다. 이미지를 빌드하거나 배포할 때는 **항상 `scripts/rebuild-kind.sh`로** 실행하고, docker와 kubectl을 직접 호출하지 않습니다.

```bash
scripts/kind-deploy.sh                        # 처음: kind 생성 + 이미지 빌드·적재 + helm install
scripts/rebuild-kind.sh ai-service frontend   # 특정 서비스 재빌드+배포
scripts/rebuild-kind.sh --all                 # 전체
scripts/rebuild-kind.sh gateway               # nginx.conf만: 릴리스 값 그대로 helm upgrade(이미지 빌드 없음)
scripts/reset-and-deploy.sh [--keep|--db]     # 전체 재생성 / 릴리스·DB만 재설치 / DB만 비우기
```

kind 노드는 레지스트리에서 postgres, redis, nginx 이미지를 받습니다. 프록시 때문에 노드가 이미지를 받지 못하면 호스트에서 `docker pull`로 먼저 받아 두세요. `kind-deploy.sh`가 호스트 docker에 있는 같은 이미지를 찾아 kind 노드에 적재합니다.

AI 채팅과 AI e2e 스펙에는 기본 모델 하나가 필요합니다. 실행할 환경에 맞는 모델을 등록하세요.

- 노트북에서 Ollama를 실행한다면 `kubectl apply -f deploy/kind/modelconfig-ollama.yaml`로 모델을 등록하세요. 리셋 후에는 다시 적용해야 합니다.
  - 모델은 `granite4.1:3b`, 주소는 `host.docker.internal:11434`입니다.
  - dev 값이 이 주소를 `ai.baseUrlAllowedHosts`와 NetworkPolicy에서 허용합니다.
- 로컬 추론 없이 전체 e2e를 실행하려면 `scripts/kind-model-haiku.sh up <키 파일>`을 사용하세요. 테스트하는 동안에는 가장 저렴한 모델인 Anthropic Claude Haiku(`claude-haiku-5-5`)가 기본 모델입니다.
  - 키는 파일에서 Secret `kubeast-ai-keys`로만 들어가고 출력되지 않습니다.
  - 끝나면 `down`으로 Ollama를 다시 기본 모델로 두고 키를 지웁니다.
- Claude 구독으로 AI spec을 실행하려면 먼저 `WITH_CLAUDE_CODE=true`로 ai-service를 빌드하세요. 이어서 `scripts/kind-model-subscription.sh up <토큰 파일>`로 설정하고 테스트가 끝나면 `down`을 실행합니다.
  - 토큰은 `claude setup-token` 값입니다.

스크립트는 현재 체크아웃의 chart로 helm upgrade를 실행합니다. 작업 중인 브랜치의 디렉터리에서 실행하세요.

모델 주소가 하나 더 필요한 스펙은 노트북의 Ollama를 쓰지 않습니다.
- `ai-model-list`·`ai-azure-openai`·`ai-model-tier`는 dev `model-stub`이 `/ok/` 아래에서 여는 OpenAI 호환 주소를 씁니다(`deploy/kind/devtools.yaml`).
- 모델 목록을 조회하면 `stub-large`와 `stub-small`이 나옵니다. 채팅 응답은 항상 "ok"이며, 스트리밍을 요청하면 스트리밍으로 전송합니다.
- 이 스텁이 설치돼 있지 않으면 이유를 남기고 건너뜁니다.

### E2E 테스트 (Playwright)

`e2e/`는 dev kind 클러스터의 게이트웨이를 대상으로 실행합니다(`E2E_BASE_URL`, 기본 `http://localhost:30080`). 개발 서버에는 연결하지 않습니다. 테스트가 공유 클러스터의 상태를 바꾸므로 항상 한 번에 하나씩(`workers: 1`) 실행합니다. 화면 비교 스펙은 main에서 만든 기준 이미지와 비교합니다.

```bash
export KUBECONFIG=$PWD/.kubeconfig-kind      # kubectl을 부르는 스펙이 dev kind만 보게(기본 kubeconfig 금지)
export E2E_USER_EMAIL=admin E2E_USER_PASSWORD="$(kubectl -n kubeast get secret kubeast-secrets -o jsonpath='{.data.DEFAULT_ADMIN_PASSWORD}' | base64 -d)"
cd e2e && npx playwright test                 # 전체
npx playwright test cluster-hygiene.spec.ts   # 스펙 하나
E2E_MODULES_ON=dashboards npx playwright test # 이름을 준 모듈의 화면까지(쉼표로 구분, `sidebar.ts`)
```

API로 로그인하는 스펙과 스크립트는 로그인 토큰을 답의 `Set-Cookie` 헤더에 든 세션 쿠키에서 읽습니다(`e2e/tests/session-token.ts`, `scripts/session-token.awk`). `POST /api/v1/auth/login`과 `/refresh`는 본문에 토큰을 주지 않습니다. 쿠키 이름은 `AUTH_COOKIE_NAME`(없으면 `kubeast.token`)이고 `__Host-<이름>`이나 `<이름>`으로 읽습니다. API 키 교환(`POST /api/v1/auth/token`)은 그대로 `access_token`을 답합니다.

`E2E_KIND_CLUSTER`는 실행 전용 설치의 kind 클러스터 이름을 지정합니다. 그 실행은 개발 클러스터를 건드리지 않습니다. 기본값은 `kubeast`입니다. 다른 이름을 쓰면 `E2E_BASE_URL`도 지정해야 하고 `KUBECONFIG`에는 그 클러스터의 kubeconfig가 있어야 합니다. 나머지 kind 클러스터 이름은 이 값에서 정해집니다. `kubeast-b`는 `<이름>-b`, `kubeast-cilium`은 `<이름>-cilium`, `test2`는 `<이름>-test2`가 됩니다. Kubeast에 등록하는 이름(`self`, `default`, `test2`)은 그대로입니다. 스펙은 kind 클러스터 이름을 `runKind`(`e2e/tests/kind-names.ts`)를 거쳐 `kind`, kubectl 컨텍스트, 노드 컨테이너에 넘기며, 거치지 않고 쓰면 `e2e/scripts/check-assertions.mjs`가 실패합니다. `deploy/kind/` 아래 values 파일에는 `kubeast-b`와 `localhost:30080`이 그대로 적혀 있으므로, 이런 설치에서는 그 값을 덮어써야 합니다.

로그인에 의존하는 프로젝트가 끝나면 `tests/refusals.teardown.ts`가 이번 실행 시작 시점부터 k8s-service, k8s-service-stream, tool-server, ai-service 파드의 로그를 확인합니다. 테스트가 실패했거나 스펙 하나만 실행했어도 검사하며, 컨테이너가 재시작했다면 바로 전 실행 로그까지 읽습니다. 실행 중 파드가 바뀌는 rollout·fault 프로젝트에서는 새 파드가 뜬 시점부터 확인합니다.

k8s-service에서 `cluster request with no person refused`가 나오거나 tool-server에서 `kubectl not run`이 나오면 해당 줄을 보여 주고 실패합니다. 후자는 채팅, MCP, 알림 조사 도구가 kubectl을 실행할 때 남기는 로그입니다. 채팅에서는 ai-service도 도구 오류를 기록합니다. 요청한 사람이 없어 읽기를 거절해도 화면에는 빈칸만 보일 수 있어 로그를 확인합니다. 설치 전체의 로그를 읽으므로 검사하는 동안에는 dev 설치에서 다른 작업을 실행하지 마세요.

아래 전제 조건이 없으면 스펙은 사유를 남기고 건너뜁니다. 전제 조건 부족으로 건너뛴 스펙은 실패로 처리하지 않습니다.

실행에서 무엇을 켰는지는 제품의 답이 아니라 실행 스크립트가 `1`로 두는 플래그로 스펙에 알립니다(`e2e/tests/kit-flag.ts`). 플래그가 `1`인데 제품이 그 기능이 꺼져 있다고 답하면 스펙은 실패합니다. 플래그가 없고 기능이 켜져 있으면 스펙이 돕니다. 둘 다 없으면 플래그가 `1`이 아니라는 사유를 남기고 건너뜁니다. 플래그는 `E2E_DASHBOARDS`, `E2E_TRACING`, `E2E_ALERTS`, `E2E_CILIUM`, `E2E_RETINA`, `E2E_CALICO`, `E2E_OIDC_MOCK`, `E2E_KEYCLOAK`, `E2E_PROFILES`, `E2E_TEMPORARY`, `E2E_MCP_OAUTH`, `E2E_REGISTER_CODES`, `E2E_CUSTOM_CA`, `E2E_STREAMS`, `E2E_TARGET_STACK`, `E2E_ALERTING_B`(차트 `alerting.mode: b`, 이 값이 필요한 알림 스펙이 읽으며, `--set alerting.mode=b`로 설치한 회차는 `E2E_ALERTING_B=1`로 돌립니다)입니다. `E2E_AI_MODEL=1`은 답하는 모델이 등록되어 있다는 뜻입니다. 실제 모델 답을 기다리는 스펙(AI Chat, 플로팅 채팅, 채팅 승인 카드)은 이 플래그가 있을 때만 돌고, 없으면 "needs a real model answer (E2E_AI_MODEL=1)"로 건너뜁니다. 실행이 준비하는 것이 필요한 테스트의 일부분(테스트 전체가 아님)은 플래그가 `1`이 아니면 이유를 보고서에 남기고 건너뛰고, `1`이면 실패합니다. `E2E_TEST2_CRDS`(`scripts/kind-test2-crds.sh`의 VPA 1.8 CRD), `E2E_POLICY_REPORTS`(두 번째 클러스터의 PolicyReport CRD), `E2E_IN_PLACE_RESIZE`(Kubernetes 1.35 이상, in-place resize 켜짐), `E2E_PROMETHEUS`(`self`의 Prometheus 켜짐), `E2E_AUDIT_OVER_EXPORT`(CSV 한 개보다 많은 감사 행)가 있습니다. `E2E_PROFILES=1`은 `scripts/kind-profiles.sh up` 뒤에 설정합니다.

아래 스펙은 옆의 설정이 없는 설치에서는 건너뜁니다.

| 스펙 | 없으면 건너뛰는 것 |
|---|---|
| `alert-receivers-changes` | `alerting.mode: b`, AlertmanagerConfig CRD |
| `alert-rules-conflict` | `alerting.mode: b`, PrometheusRule CRD, dashboards 모듈 |
| `profiles-flame-standin` | dashboards 모듈, `features.profileStore.enabled`, `features.clusterStoreAllowedHosts`의 `parca.kubeast-e2e-parca.svc`, `features.profileStore.egressCIDRs`의 7070 포트 |
| `helm-hook-timeout-reapply` | 90s 이하의 `features.helmReleases.hookTimeout` |
| `cluster-stores-scrape` | dashboards 모듈, `features.clusterStoreAllowedHosts`의 `host.docker.internal` |
| `library-variable-save`, `dashboards-provisioning-tab` | dashboards 모듈 |
| `store-warnings`(첫 시험) | 클러스터의 PersistentVolumeClaim |
| `cluster-credential-refused` | 실행 클러스터의 `kind get kubeconfig` |

`alert-receivers-changes`, `alert-rules-conflict`, `profiles-flame-standin`, `helm-hook-timeout-reapply`는 `kubectl`이나 `helm`을 직접 실행하므로 `kind get kubeconfig`도 필요합니다.

- **두 번째 클러스터 `default`** — `scripts/add-kind-cluster.sh default --addons`로 만드는 kind 클러스터입니다. `kubeast` 네임스페이스는 없습니다.
  - metrics-server, kube-state-metrics, node-exporter, 작은 Prometheus가 있습니다.
  - OpenCost(`deploy/kind/second-cluster.yaml`)는 그 Prometheus를 읽고, 같은 Prometheus가 OpenCost의 지표를 수집합니다.
  - Audit 정책 2개를 둔 Kyverno 1.20도 있습니다. 차트 3.10.0을 `helm template --no-hooks`로 렌더해 server-side로 적용합니다. `default`에 Helm 릴리스가 없어야 `helm.spec.ts`의 빈 목록 기준선이 맞기 때문입니다.
  - Kyverno 설정은 `deploy/kind/kyverno-values.yaml`·`kyverno-policies.yaml`이고, `policy-reports.spec.ts`가 읽는 PolicyReport가 여기서 나옵니다.
  - `?cluster=` 없이 연 화면은 이 클러스터를 보여 주므로, 객체가 필요한 드로어 스펙은 `?cluster=self`로 고정합니다.
- 픽스처 — `kind-deploy.sh`가 `deploy/kind/fixtures.yaml`을 적용하면 다음 항목을 쓸 수 있습니다.
  - CronJob, TLS Ingress, StatefulSet, HPA, RuntimeClass, Argo CD 어노테이션을 단 Deployment
  - 이슈 스펙용으로 깨진 객체 2개(스케줄되지 않는 Deployment, 실패한 Job)
  - `logfiles.spec.ts`가 쓰는, 로그를 파일로만 남기는 `e2e-logfile-writer`
  - dev 값에서는 `features.prometheus.enabled`와 `features.logFiles`(`/var/log/app/*.log`, `default`)가 켜져 있습니다.
- **AI 스펙** — 기본 모델 1개가 필요합니다(위의 Ollama `ModelConfig`).
- **감사 싱크·세션 기록 스펙** — `deploy/kind/devtools.yaml`(S3 스탠드인, Mailpit, 웹훅 수신기)과 dev 값의 싱크 설정, `sessionRecording.enabled`가 필요합니다.
- 리셋하면 위 데이터가 모두 사라지므로 다시 만드세요.

`e2e/guard/a11y.spec.ts`는 선택해서 실행하는 접근성 검사입니다. `self`에서 사이드바의 모든 화면과 `/account`, 종류별 첫 서랍을 여덟 가지 색 모드 값(Default, Dark, Light, High contrast, Light와 Dark의 Carrot·Broccoli)으로 엽니다. 화면 크기는 1440 × 900입니다. WCAG 2.2 A, AA 태그(High contrast에서는 `color-contrast-enhanced`, 7:1 포함)로 axe-core를 실행하고(고대비에서는 `color-contrast`, `color-contrast-enhanced`, `link-in-text-block` 규칙만, 글자 7:1) 각 조작 요소에서 누를 수 있는 영역의 크기(24 × 24 CSS px, SC 2.5.8)를 잽니다.

`E2E_GUARD=1 E2E_A11Y=1 npx playwright test --project=guard`로 실행하세요. `e2e/guard/a11y-baseline.json`에 없는 결과가 나오면 `e2e/guard/a11y-exempt.json`에 예외 사유가 있어야 통과합니다. `E2E_A11Y_WRITE=1`로 기준선을 기록할 수 있습니다. 기준선이 없으면 결과만 알립니다.

`e2e/actions/`는 UI 동작 94개를 두 번째 클러스터에 실행하고 `kubectl`로 결과를 확인하는 옵트인 동작 스위트(약 12분)라서 기본 실행에 들어가지 않습니다.
`E2E_ACTIONS=1 npx playwright test --project=actions`로 실행하고, 전제 조건은 [e2e/actions/README.md](../../e2e/actions/README.md)를 보세요.

### AI 평가용 고장·데모 서비스

`scripts/ai-eval.py`의 어려운 문제를 실행하려면 고장을 주입하고 서비스끼리 호출할 수 있어야 합니다. 아래 두 스크립트가 필요한 환경을 두 번째 클러스터에 설치합니다. e2e를 실행할 때는 둘 다 필요하지 않습니다.

- `scripts/kind-chaos.sh up|down`: Chaos Mesh 2.8.8(파드 죽임·실패, 네트워크 지연·손실·차단, DNS 오류, CPU·메모리 부하).
  - 차트를 `deploy/kind/chaos-values.yaml`(kind 노드의 containerd 런타임과 소켓)로 렌더해 server-side로 적용하므로 `default`에 Helm 릴리스가 생기지 않습니다.
  - 같은 버전·값으로 `up`을 다시 하면 아무것도 하지 않습니다. `down`은 실험을 먼저 모두 지우고 `up`이 만든 것을 지웁니다.
- `scripts/kind-otel-demo.sh up|down`: OpenTelemetry Demo(차트 0.42.8), 네임스페이스 `otel-demo`.
  - `scripts/kind-logsearch.sh up`과 `scripts/kind-tracing.sh up`을 먼저 실행하세요.
  - 데모에 딸린 Jaeger·Grafana·Prometheus·OpenSearch는 끕니다. 데모 수집기는 트레이스를 Tempo로, 로그를 Loki로, 지표를 두 번째 클러스터의 Prometheus로 보냅니다(`OTELDEMO_METRICS=0`이면 지표는 보내지 않습니다).
  - 지표에는 서비스 간 호출 관계도 들어 있습니다(`traces_service_graph_*`). 수집기의 `service_graph` 커넥터가 양쪽 네임스페이스를 붙여 쓰며, AI는 이 지표에서 호출 관계를 읽습니다.
  - 첫 `up`은 Docker VM의 사용 가능 메모리가 렌더의 메모리 limit 합(약 6.7 GiB)보다 적으면 거절합니다. 더 가벼운 대안인 Online Boutique는 스크립트 머리말에 적혀 있습니다.
  - 서비스가 출력도 하고 OTLP로도 보내는 줄은 Loki에 두 번 들어갑니다.
  - 지표를 보내면 `up`이 데모의 알림 규칙(`deploy/kind/otel-demo-rules.json`: 오류율, 95번째 백분위 지연, 재시작)을 Prometheus에 넣고 `down`이 제거합니다. 규칙에는 `kubeast_eval="otel-demo"`가 붙습니다. Prometheus가 Alertmanager로 보내는 알림은 이 규칙에서 만든 알림뿐이며, Alertmanager는 알림을 `default`의 웹훅으로 보냅니다. 예전 개발 설치에서는 `deploy/kind/second-cluster.yaml`을 먼저 다시 적용하세요.
- TLS를 검사하는 프록시 뒤라면 `CILIUM_NODE_HOOK`처럼 `CHAOS_NODE_HOOK`, `OTELDEMO_NODE_HOOK`, `TARGET_NODE_HOOK`(`scripts/kind-target-stack.sh`)을 설정하세요. 클러스터 이름을 받는 명령이며, 이미지를 받기 전에 실행됩니다.
- 문제 목록, 실행 순서, `evals/ai-hard/`의 문제 22개는 [evals/ai/README.md](../../evals/ai/README.md)의 "Hard cases"에 있습니다.
- `scripts/ai-eval.py --alerts`는 `alert`가 있는 문제를 채팅 대신 알림 조사로 돌리고 보고서를 채점합니다([evals/ai/README.md](../../evals/ai/README.md)의 "The alert path").
  - 문제의 시험 규칙이 두 번째 클러스터의 Prometheus에 있으면 알림은 해당 Alertmanager를 거쳐 옵니다. 규칙이 없으면 러너가 Alertmanager 형식으로 웹훅에 직접 보냅니다(`--alert-source auto`, 기본값. `real`은 규칙으로만, `synthetic`은 늘 직접). `evals/ai-hard/`의 문제 22개에는 아직 시험 규칙이 없어 직접 보냅니다.
  - kind 개발 설치에서 한 첫 회(직접 보낸 알림으로 돌린 어려운 문제)는 2026-11-24에 끝났습니다.
- 러너는 토큰이 끝나기 전과 401을 받았을 때 다시 로그인하고, 문제 하나가 끝날 때마다 결과 파일을 다시 씁니다. 그래서 개발 토큰 수명(120분)보다 긴 한 회차를 한 번의 실행으로 돌릴 수 있습니다.

### 소개 사이트 (`site/`)

[https://junginho0901.github.io/Kubeast/](https://junginho0901.github.io/Kubeast/)에서 `site/`의 정적 페이지를 볼 수 있습니다. 페이지는 `index.html`, `style.css`, `app.js`, `particles.js`로 구성되며 영어와 한국어로 전환할 수 있습니다.
페이지 안의 데모(`site/demo/`)는 `site-demo/build.sh`가 배포판 콘솔 소스와 `site-demo/sample/`의 예시 자료를 사용해 만듭니다. 데모는 저장소에 넣지 않고 배포할 때마다 `.github/workflows/pages.yaml`에서 새로 만듭니다(`site-demo/README.md`).
main에 반영할 때마다 `.github/workflows/pages.yaml`이 GitHub Pages로 배포합니다.
기능 영상(`site/media/<이름>.mp4`와 마지막 장면 `.webp`)은 `e2e/demo/<이름>.demo.ts` 대본을 dev 클러스터에서 녹화해 만듭니다.

```bash
scripts/site-media.sh              # 전부
scripts/site-media.sh logs helm    # 이것만

# 나눠서 실행. 대시보드 영상은 최근 1시간을 그리므로 가게를 1시간 넘게 먼저 올려 둡니다
scripts/site-media.sh up
scripts/site-media.sh record
scripts/site-media.sh down
```

- 스크립트는 두 번째 클러스터에 녹화용 가게(`e2e/demo/shop.yaml`)와 리비전 3개짜리 Helm 릴리스(`e2e/demo/chart`)를 올렸다가 끝나면 지웁니다.
  녹화는 `E2E_DEMO=1`일 때만 생기는 `demo` 프로젝트에서 돌기 때문에 기본 실행에 들어가지 않습니다.
- 영상에는 `show()`부터 `hide()`까지의 장면만 남습니다. 페이지를 불러오거나 조사가 끝나기를 기다리는 시간은 잘라냅니다.
  사이트에서 영상의 다음 단계를 표시할 지점은 `step(id)`로 지정합니다. 녹화 스크립트가 각 지점의 시각을 `site/media/steps.js`에 기록합니다.
- `ffmpeg`(`brew install ffmpeg`)와, E2E에서 쓰는 것과 같은 `E2E_USER_EMAIL`·`E2E_USER_PASSWORD`가 필요합니다.
  AI 영상(`ai-chat`·`floating-chat`·`alert-investigation`·`masking`·`dashboard-ai-draft`·`dashboard-explain`·`chat-to-panel`)에는 답을 잘하는 기본 모델이 있어야 합니다(`scripts/kind-model-subscription.sh up` → 녹화 → `down`).
- 대시보드 영상 셋은 대시보드 모듈이 켜져 있어야 합니다. `changes`는 `scripts/kind-cilium.sh`의 Cilium 클러스터에서 녹화합니다. 콘솔에 `kubeast-cilium`으로 등록하고 `features.networkFlows`를 설정해야 영상에 포트가 나옵니다.
- 화면을 수정했다면 변경된 장면이 나오는 영상만 다시 녹화하세요.
- `floating-chat`을 녹화하면 두 README 맨 위 그림인 `docs/images/floating-chat.gif`도 함께 만들어집니다.
- Pages는 파일을 `max-age=600`으로 제공하므로 새로고침하면 페이지 자체만 다시 내려받습니다. 그래서 배포할 때 `index.html`이 불러오는 스타일, 스크립트, 영상의 주소에 `?v=<커밋>`을 붙입니다. 저장소에 있는 `index.html`에는 이 값이 없습니다.
- 휴대폰 화면은 두 엔진으로 확인합니다.
  - 아이폰의 브라우저는 모두 WebKit이므로 Playwright WebKit을 씁니다.
  - 안드로이드 기기를 흉내 낸 Chromium(`devices['iPhone 15']`·`devices['iPhone SE']`·`devices['Pixel 7']`)도 씁니다.
  - 페이지를 불러온 뒤 몇 시점에서 페이지 폭이 화면 폭과 같은지, 확대 창이 화면 안에 들어오는지 봅니다.
  - WebKit은 영상의 원래 폭을 격자 칸의 최소 폭으로 세므로 격자에 `minmax(0, 1fr)`를 씁니다.
  - 안드로이드 크롬은 한 번 넓힌 페이지 폭을 그대로 두므로, 떠다니는 이름은 자리를 잡은 뒤에 폭을 재고 첫 화면은 가로로 잘라 냅니다.
- 콘솔 로그인 화면의 입자 로고는 `frontend/src/components/login/LoginHero.tsx`와 `frontend/src/utils/particles.ts`에 있습니다. 사이트는 같은 로고를 순수 자바스크립트로 구현한 `site/particles.js`를 사용하므로 로고를 수정할 때는 양쪽에 반영하세요. 스크롤되는 것은 사이트뿐이라, 스크롤하는 동안 점을 매끄럽게 하는 부분(번짐을 끄고 이름을 흐림 없이 날아오게 함)은 사이트 파일에만 있습니다.
  로그인 화면에서는 캔버스가 창에 고정됩니다. 사이트에서는 첫 화면 전체에 캔버스를 깔고 페이지와 함께 스크롤합니다. 창에 고정한 채 스크롤할 때마다 다시 그리면 로고가 페이지보다 늦게 움직이기 때문입니다. 점들이 화면 곳곳에서 날아와 모이는 효과는 같습니다.

### 프론트엔드

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build    # tsc + vite build
npm run lint     # eslint (--max-warnings 0)
npm run lint:boundaries   # 틀 · 공용 코드 · 모듈 경계: eslint-boundaries-suppressions.json에 없는 넘나듦
npm run lint:ui  # 화면은 components/ui의 부품으로 그림: eslint-ui-suppressions.json에 없는 원시 태그나 부품 클래스
npm run test     # vitest
npm run check:contrast   # 색 모드 값 여덟 가지(High contrast는 글자 7:1)에서 색 토큰 짝의 대비를 WCAG 2.2로 셈(scripts/token-pairs.json)
npm run check:colours    # src에 손으로 쓴 색(scripts/hand-colours-exempt.json이 까닭과 함께 일부를 넘김)
npm run check:seed       # components/ui 부품의 크기를 SEED recipe와 견줌(scripts/seed-values-exempt.json이 까닭과 함께 일부를 넘김)
npm run check:bundle     # vite build 뒤: dist의 gzip 크기를 scripts/bundle-budget.json과 비교
```

`check:`로 시작하는 네 검사는 결과만 알리고 `--strict`를 붙일 때만 실패합니다(`npm run check:contrast -- --strict`). CI는 네 검사를 저마다 한 작업으로 `--strict`를 붙여 돌립니다 — "token contrast (frontend)" · "hand-written colours (frontend)" · "SEED values (frontend)" · "bundle budget (frontend)". `lint:ui`는 "shared parts (frontend)" 작업입니다. token contrast, hand-written colours, bundle budget은 main 브랜치의 필수 검사라 하나라도 실패한 PR은 머지되지 않습니다.

### Go 서비스

```bash
cd services/k8s-service-go
go run ./cmd/server
go test ./...
scripts/check-module-boundaries.sh   # 저장소 맨 위에서: go.mod마다 require하는 모듈 · go.work 없음
scripts/check-image-lists.sh         # 릴리스 이미지를 적는 곳마다 deploy/images.txt의 이미지를 적었는지
scripts/changed-parts.sh [<base>]    # 바꾼 것이 닿는 부분과 돌릴 것(모듈 하나만, 또는 전부)
scripts/dev-env init                 # 이 worktree의 의존 · kind 클러스터 이름 · 포트; status|lock|unlock: 무거운 실행은 한 번에 하나
```

서비스는 `DEBUG=true`일 때만 디버그로 뜹니다. 값이 없거나 비었거나 `false`면 꺼지며, 차트와 `install-docker.sh`도 그렇게 둡니다. 디버그면 auth-service, session-service, k8s-service는 debug 수준 로그를 남기고, auth-service는 내장 admin 비밀번호 자리 표시 값으로도 뜨며(`DEFAULT_ADMIN_PASSWORD`가 없거나 그 값일 때), `COOKIE_SECURE`가 없으면 localhost의 평문 HTTP를 위해 쿠키에 `Secure`를 붙이지 않습니다. k8s-service는 `INTERNAL_API_TOKEN` 없이도 뜹니다. `.env.example`은 `DEBUG=true`를 둡니다.

### Python AI 서비스

```bash
cd services/ai-service
pip install -r requirements.txt
uvicorn main:app --reload --port 8001
pytest
```

ai-service는 API 페이지(`/docs`, `/redoc`, `/openapi.json`)를 내지 않습니다.

### 기본 모델

모델을 따로 고르지 않으면 설치나 개발 스크립트는 고정된 스냅샷 ID를 씁니다. 그래야 설치 후에도 같은 모델을 사용합니다. 차트의 `ai.model`(`gpt-6-luna`), ai-service의 `OPENAI_MODEL`과 `ProviderAdapter` 기본값, `install-docker.sh`, `.env.example`, `docker-compose.yml`, 첫 설정 화면의 모델, `scripts/kind-model-*.sh`의 기본값이 여기에 해당합니다. `python3 -I scripts/check-model-pins.py`(CI 잡 "default models are pinned snapshots")는 각 위치를 읽어 별칭이 있거나 위치를 찾지 못하면 실패합니다.

- Claude: 4.6 세대부터는 ID 하나하나가 고정된 스냅샷입니다(`claude-haiku-5-5`). 그 전 모델의 짧은 이름은 날짜가 붙은 ID의 별칭입니다(`claude-haiku-4-5` → `claude-haiku-4-5-20251001`).
- OpenAI: 스냅샷은 날짜를 붙입니다(`gpt-4o-mini-2024-07-18`). `gpt-4o-mini`는 별칭입니다. OpenAI가 자기 ID를 유일한 스냅샷으로 적은 모델(`gpt-6-luna`)은 그 모델 문서를 보고 스크립트의 `_OPENAI_OWN_SNAPSHOT`에 넣습니다.
- `latest`가 든 이름은 고정이 아닙니다. 다른 공급자는 그 공급자 문서에서 규칙을 스크립트에 더할 때까지 실패합니다.
- 첫 설정 화면은 모델 고르기 목록(`frontend/src/constants/modelCatalog.ts`)의 고정된 항목에서 시작합니다. 목록의 나머지 항목은 사람이 고르는 목록이라 검사하지 않습니다.
- 기본 모델을 바꾸는 PR은 그 PR에서 평가(`scripts/ai-eval.py`)를 돌립니다.

### 헬스 체크

```bash
curl http://localhost:8000/health   # Gateway
```

---

## 기술 스택

**Backend**
- Go 1.27 (auth · k8s · session · tool-server · controller · pkg): 이미지는 `golang:1.27-alpine`으로 빌드하고 CI도 같은 Go로 시험합니다. 각 `go.mod`는 제 최소 판을 그대로 둡니다
- Python 3.14 + FastAPI (ai-service)
- PostgreSQL 18, Valkey 9(Redis 호환 캐시, BSD)
- controller-runtime (CRD operator)

**Frontend**
- React 19 · TypeScript · Vite · Tailwind CSS
- TanStack Query · React Router
- Monaco Editor · xterm.js
- React Flow · dagre · elkjs (그래프) · three.js (3D 토폴로지)
- i18next (한/영)

**Infra**
- Kubernetes · Helm · NGINX
- GitHub Container Registry (ghcr.io) · GitHub Actions
