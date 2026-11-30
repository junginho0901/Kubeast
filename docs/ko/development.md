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

로컬 개발 루프는 kind를 쓰며, dev 클러스터도 **같은 Helm 차트**로 설치합니다.
`deploy/kind/values.yaml`에는 NodePort 30080, localhost origin, 데모 계정, 토큰 60분 같은 dev 전용 차이만 둡니다.
빌드와 배포는 **항상 `scripts/rebuild-kind.sh`로** 하고, docker나 kubectl을 직접 실행하지 않습니다.

```bash
scripts/kind-deploy.sh                        # 처음: kind 생성 + 이미지 빌드·적재 + helm install
scripts/rebuild-kind.sh ai-service frontend   # 특정 서비스 재빌드+배포
scripts/rebuild-kind.sh --all                 # 전체
scripts/rebuild-kind.sh gateway               # nginx.conf만: 릴리스 값 그대로 helm upgrade(이미지 빌드 없음)
scripts/reset-and-deploy.sh [--keep|--db]     # 전체 재생성 / 릴리스·DB만 재설치 / DB만 비우기
```

kind 노드는 postgres·redis·nginx 이미지를 레지스트리에서 받습니다.
프록시 때문에 받지 못하면 `kind-deploy.sh`가 호스트 docker에 있는 같은 이미지를 노드에 넣으므로, 미리 `docker pull`로 받아 두면 됩니다.

AI 채팅과 AI e2e 스펙을 쓰려면 기본 모델이 하나 등록돼 있어야 합니다. 상황에 맞게 다음 중 하나를 쓰세요.

- **노트북에서 Ollama를 돌릴 때** — `kubectl apply -f deploy/kind/modelconfig-ollama.yaml`로 등록하고, 리셋한 뒤에도 다시 적용하세요.
  - 모델은 `granite4.1:3b`, 주소는 `host.docker.internal:11434`입니다.
  - dev 값이 이 주소를 `ai.baseUrlAllowedHosts`와 NetworkPolicy에서 허용합니다.
- **노트북에서 추론을 돌리지 않고 e2e를 전부 돌릴 때** — `scripts/kind-model-haiku.sh up <키 파일>`로 가장 싼 모델인 Anthropic Claude Haiku(`claude-haiku-5-5`)를 그 실행 동안 기본 모델로 둡니다.
  - 키는 파일에서 Secret `kubeast-ai-keys`로만 들어가고 출력되지 않습니다.
  - 끝나면 `down`으로 Ollama를 다시 기본 모델로 두고 키를 지웁니다.
- **Claude 구독 프로바이더로 AI spec을 돌릴 때** — ai-service를 `WITH_CLAUDE_CODE=true`로 빌드한 뒤 `scripts/kind-model-subscription.sh up <토큰 파일>`과 `down`을 같은 방식으로 씁니다.
  - 토큰은 `claude setup-token` 값입니다.

스크립트는 자기가 있는 체크아웃의 chart로 helm upgrade하므로, 브랜치 작업 중에는 그 워크트리에서 실행하세요.

모델 주소가 하나 더 필요한 스펙은 노트북의 Ollama를 쓰지 않습니다.
- `ai-model-list`·`ai-azure-openai`·`ai-model-tier`는 dev `model-stub`이 `/ok/` 아래에서 여는 OpenAI 호환 주소를 씁니다(`deploy/kind/devtools.yaml`).
- 이 주소는 `stub-large`·`stub-small`을 목록으로 내주고, 모든 채팅에 "ok"로 답하며, 요청하면 스트리밍으로 답합니다.
- 이 스텁이 설치돼 있지 않으면 이유를 남기고 건너뜁니다.

### E2E 테스트 (Playwright)

`e2e/`는 개발 서버가 아니라 **dev kind 클러스터의 게이트웨이**(`E2E_BASE_URL`, 기본 `http://localhost:30080`)를 대상으로 실행합니다.
공유 클러스터 상태를 바꾸므로 한 번에 하나씩(`workers: 1`)만 돌립니다. 화면 비교 스펙은 main에서 찍은 기준 이미지와 비교합니다.

```bash
export KUBECONFIG=$PWD/.kubeconfig-kind      # kubectl을 부르는 스펙이 dev kind만 보게(기본 kubeconfig 금지)
export E2E_USER_EMAIL=admin E2E_USER_PASSWORD="$(kubectl -n kubeast get secret kubeast-secrets -o jsonpath='{.data.DEFAULT_ADMIN_PASSWORD}' | base64 -d)"
cd e2e && npx playwright test                 # 전체
npx playwright test cluster-hygiene.spec.ts   # 스펙 하나
```

API로 로그인하는 스펙과 스크립트는 로그인 토큰을 답의 `Set-Cookie` 헤더에 든 세션 쿠키에서 읽습니다(`e2e/tests/session-token.ts`, `scripts/session-token.awk`). `POST /api/v1/auth/login`과 `/refresh`는 본문에 토큰을 주지 않습니다. 쿠키 이름은 `AUTH_COOKIE_NAME`(없으면 `kubeast.token`)이고 `__Host-<이름>`이나 `<이름>`으로 읽습니다. API 키 교환(`POST /api/v1/auth/token`)은 그대로 `access_token`을 답합니다.

로그인에 기대는 프로젝트가 모두 끝나면(테스트가 실패해도, 스펙 하나만 돌려도) `tests/refusals.teardown.ts`가 실행 시작 뒤 k8s-service · k8s-service-stream · tool-server · ai-service 파드의 로그와 재시작한 컨테이너의 앞 실행 로그를 읽고, `cluster request with no person refused`(k8s-service)나 `kubectl not run`(tool-server, 채팅 · MCP · 알림 조사 도구 호출의 kubectl 실행. 채팅의 것은 ai-service도 도구 오류로 로그에 남김) 줄이 있으면 그 줄을 보여 주며 실패합니다. 사람이 없어 거절된 읽기는 화면에 빈칸으로만 보일 수 있기 때문입니다. 실행 중 바뀐 파드(rollout, fault · rollout 프로젝트)는 새로 뜬 뒤부터만 읽습니다. 이 실행만이 아니라 설치 전체의 로그를 읽으므로 그동안 dev 설치에서 다른 일을 돌리지 않습니다.

전제 조건은 다음과 같습니다. 없으면 그 스펙은 실패하지 않고 사유를 남긴 채 건너뜁니다.

- **두 번째 클러스터 `default`** — `scripts/add-kind-cluster.sh default --addons`로 만드는 kind 클러스터입니다. `kubeast` 네임스페이스는 없습니다.
  - metrics-server, kube-state-metrics, node-exporter, 작은 Prometheus가 있습니다.
  - 그 Prometheus를 읽으면서 그 Prometheus에 수집되는 OpenCost(`deploy/kind/second-cluster.yaml`)도 있습니다.
  - Audit 정책 2개를 둔 Kyverno 1.20도 있습니다. 차트 3.10.0을 `helm template --no-hooks`로 렌더해 server-side로 적용합니다. `default`에 Helm 릴리스가 없어야 `helm.spec.ts`의 빈 목록 기준선이 맞기 때문입니다.
  - Kyverno 설정은 `deploy/kind/kyverno-values.yaml`·`kyverno-policies.yaml`이고, `policy-reports.spec.ts`가 읽는 PolicyReport가 여기서 나옵니다.
  - `?cluster=` 없이 연 화면은 이 클러스터를 보여 주므로, 객체가 필요한 드로어 스펙은 `?cluster=self`로 고정합니다.
- **픽스처** — `kind-deploy.sh`가 `deploy/kind/fixtures.yaml`을 적용하며, 다음이 준비됩니다.
  - CronJob, TLS Ingress, StatefulSet, HPA, RuntimeClass, Argo CD 어노테이션을 단 Deployment
  - 이슈 스펙용으로 깨진 객체 2개(스케줄되지 않는 Deployment, 실패한 Job)
  - `logfiles.spec.ts`가 쓰는, 로그를 파일로만 남기는 `e2e-logfile-writer`
  - dev 값에서는 `features.prometheus.enabled`와 `features.logFiles`(`/var/log/app/*.log`, `default`)가 켜져 있습니다.
- **AI 스펙** — 기본 모델 1개가 필요합니다(위의 Ollama `ModelConfig`).
- **감사 싱크·세션 기록 스펙** — `deploy/kind/devtools.yaml`(S3 스탠드인, Mailpit, 웹훅 수신기)과 dev 값의 싱크 설정, `sessionRecording.enabled`가 필요합니다.
- 리셋하면 위 데이터가 모두 사라지므로 다시 만드세요.

`e2e/guard/a11y.spec.ts`는 옵트인 접근성 검사입니다. `self`에서 사이드바 화면 전부와 `/account`, 종류마다 첫 서랍을 색 모드 셋으로 1440 × 900에서 열고, WCAG 2.2 A · AA 태그로 axe-core를 돌리고, 조작마다 누를 수 있는 크기(24 × 24 CSS px, SC 2.5.8)를 잽니다.

`E2E_GUARD=1 E2E_A11Y=1 npx playwright test --project=guard`로 실행합니다. `e2e/guard/a11y-baseline.json`에 없는 결과는 `e2e/guard/a11y-exempt.json`이 까닭과 함께 적지 않으면 실패합니다. `E2E_A11Y_WRITE=1`이 기준선을 쓰고, 기준선이 없으면 결과만 알립니다.

`e2e/actions/`는 UI 동작 94개를 두 번째 클러스터에 실행하고 `kubectl`로 결과를 확인하는 옵트인 동작 스위트(약 12분)라서 기본 실행에 들어가지 않습니다.
`E2E_ACTIONS=1 npx playwright test --project=actions`로 실행하고, 전제 조건은 [e2e/actions/README.md](../../e2e/actions/README.md)를 보세요.

### AI 평가용 고장·데모 서비스

`scripts/ai-eval.py`의 어려운 문제에는 고장 주입과 서로 부르는 서비스가 필요합니다. 스크립트 둘이 이것을 두 번째 클러스터에 올리며, 둘 다 e2e 전제 조건은 아닙니다.

- `scripts/kind-chaos.sh up|down`: Chaos Mesh 2.8.8(파드 죽임·실패, 네트워크 지연·손실·차단, DNS 오류, CPU·메모리 부하).
  - 차트를 `deploy/kind/chaos-values.yaml`(kind 노드의 containerd 런타임과 소켓)로 렌더해 server-side로 적용하므로 `default`에 Helm 릴리스가 생기지 않습니다.
  - 같은 버전·값으로 `up`을 다시 하면 아무것도 하지 않습니다. `down`은 실험을 먼저 모두 지우고 `up`이 만든 것을 지웁니다.
- `scripts/kind-otel-demo.sh up|down`: OpenTelemetry Demo(차트 0.42.8), 네임스페이스 `otel-demo`.
  - `scripts/kind-logsearch.sh up`과 `scripts/kind-tracing.sh up`을 먼저 실행하세요.
  - 데모에 딸린 Jaeger·Grafana·Prometheus·OpenSearch는 끕니다. 데모 수집기는 트레이스를 그 Tempo로, 로그를 그 Loki로, 지표를 두 번째 클러스터의 Prometheus로 보냅니다(`OTELDEMO_METRICS=0`이면 지표는 보내지 않습니다).
  - 그 지표에는 누가 누구를 부르는지도 들어 있으며(`traces_service_graph_*`, 수집기의 `service_graph` 커넥터가 양쪽 네임스페이스를 붙여 씁니다), AI의 호출 관계가 이것을 읽습니다.
  - 첫 `up`은 Docker VM의 사용 가능 메모리가 렌더의 메모리 limit 합(약 6.7 GiB)보다 적으면 거절합니다. 더 가벼운 대안인 Online Boutique는 스크립트 머리말에 적혀 있습니다.
  - 서비스가 출력도 하고 OTLP로도 보내는 줄은 Loki에 두 번 들어갑니다.
  - 지표를 보낼 때는 `up`이 데모의 알림 규칙(`deploy/kind/otel-demo-rules.json`: 오류율, 95번째 백분위 지연, 재시작)도 그 Prometheus에 넣고 `down`이 뺍니다. 이 알림에는 `kubeast_eval="otel-demo"`가 붙고, 그 Prometheus가 Alertmanager로 보내는 알림은 이것뿐이며, Alertmanager는 이를 `default`의 웹훅으로 보냅니다. 예전 개발 설치에서는 `deploy/kind/second-cluster.yaml`을 먼저 다시 적용하세요.
- TLS를 검사하는 프록시 뒤라면 `CILIUM_NODE_HOOK`처럼 `CHAOS_NODE_HOOK` 또는 `OTELDEMO_NODE_HOOK`을 설정하세요. 클러스터 이름을 받는 명령이며, 이미지를 받기 전에 실행됩니다.
- 문제 칸, 실행 순서, `evals/ai-hard/`의 문제 22개는 [evals/ai/README.md](../../evals/ai/README.md)의 "Hard cases"에 있습니다.
- `scripts/ai-eval.py --alerts`는 `alert`가 있는 문제를 채팅 대신 알림 조사로 돌리고 보고서를 채점합니다([evals/ai/README.md](../../evals/ai/README.md)의 "The alert path").
  - 문제의 시험 규칙이 두 번째 클러스터의 Prometheus에 들어 있으면 알림은 그 Alertmanager를 거쳐 오고, 없으면 러너가 Alertmanager 꼴로 웹훅에 직접 보냅니다(`--alert-source auto`, 기본값. `real`은 규칙으로만, `synthetic`은 늘 직접). `evals/ai-hard/`의 문제 22개에는 아직 시험 규칙이 없어 직접 보냅니다.
  - kind 개발 설치에서 한 첫 회(직접 보낸 알림으로 돌린 어려운 문제)는 2026-11-24에 끝났습니다.
- 러너는 토큰이 끝나기 전과 401을 받았을 때 다시 로그인하고, 문제 하나가 끝날 때마다 결과 파일을 다시 씁니다. 그래서 개발 토큰 수명(120분)보다 긴 한 회차를 한 번의 실행으로 돌릴 수 있습니다.

### 소개 사이트 (`site/`)

[https://junginho0901.github.io/Kubeast/](https://junginho0901.github.io/Kubeast/)에는 정적 페이지 `site/`(`index.html`·`style.css`·`app.js`·`particles.js`, 영어·한국어 전환)가 올라갑니다.
페이지 안의 데모(`site/demo/`)는 `site-demo/build.sh`가 배포판 콘솔 소스와 `site-demo/sample/`의 예시 자료로 만들며, 저장소에 넣지 않고 배포할 때마다 `.github/workflows/pages.yaml`이 새로 만듭니다(`site-demo/README.md`).
main에 반영할 때마다 `.github/workflows/pages.yaml`이 GitHub Pages로 배포합니다.
기능 영상(`site/media/<이름>.mp4`와 첫 장면 `.jpg`)은 `e2e/demo/<이름>.demo.ts` 대본을 dev 클러스터에서 녹화해 만듭니다.

```bash
scripts/site-media.sh              # 전부
scripts/site-media.sh logs helm    # 이것만
```

- 스크립트는 두 번째 클러스터에 녹화용 가게(`e2e/demo/shop.yaml`)와 리비전 3개짜리 Helm 릴리스(`e2e/demo/chart`)를 올렸다가 끝나면 지웁니다.
  녹화는 `E2E_DEMO=1`일 때만 생기는 `demo` 프로젝트에서 돌기 때문에 기본 실행에 들어가지 않습니다.
- 대본에서 `show()`와 `hide()` 사이만 영상에 남고, 페이지 로딩이나 조사 대기 같은 기다림은 잘립니다.
  `step(id)`는 사이트에서 그 영상의 단계 목록이 다음으로 넘어가는 지점이며, 스크립트가 그 시각을 `site/media/steps.js`에 씁니다.
- `ffmpeg`(`brew install ffmpeg`)와, E2E에서 쓰는 것과 같은 `E2E_USER_EMAIL`·`E2E_USER_PASSWORD`가 필요합니다.
  AI 영상(`ai-chat`·`floating-chat`·`alert-investigation`·`masking`)에는 답을 잘하는 기본 모델이 있어야 합니다(`scripts/kind-model-subscription.sh up` → 녹화 → `down`).
- 화면이 바뀌면 그 영상만 다시 찍으세요.
- `floating-chat`을 녹화하면 두 README 맨 위 그림인 `docs/images/floating-chat.gif`도 함께 만들어집니다.
- 배포 단계에서 `index.html`이 불러오는 스타일·스크립트·영상 주소에 `?v=<커밋>`을 붙입니다.
  Pages는 파일을 `max-age=600`으로 내주고, 새로고침해도 페이지만 다시 받기 때문입니다. 저장소의 `index.html`에는 이 값이 붙어 있지 않습니다.
- 휴대폰 화면은 두 엔진으로 확인합니다.
  - 아이폰의 브라우저는 모두 WebKit이므로 Playwright WebKit을 씁니다.
  - 안드로이드 기기를 흉내 낸 Chromium(`devices['iPhone 15']`·`devices['iPhone SE']`·`devices['Pixel 7']`)도 씁니다.
  - 페이지를 불러온 뒤 몇 시점에서 페이지 폭이 화면 폭과 같은지, 확대 창이 화면 안에 들어오는지 봅니다.
  - WebKit은 영상의 원래 폭을 격자 칸의 최소 폭으로 세므로 격자에 `minmax(0, 1fr)`를 씁니다.
  - 안드로이드 크롬은 한 번 넓힌 페이지 폭을 그대로 두므로, 떠다니는 이름은 자리를 잡은 뒤에 폭을 재고 첫 화면은 가로로 잘라 냅니다.
- `site/particles.js`는 콘솔 로그인 화면의 입자 로고(`frontend/src/components/login/LoginHero.tsx`·`frontend/src/utils/particles.ts`)를 순수 자바스크립트로 옮긴 파일이므로, 둘을 함께 바꾸세요.
  로그인 화면의 그림판은 창에 고정돼 있지만, 사이트의 그림판은 페이지의 첫 화면을 덮고 페이지와 함께 스크롤됩니다.
  창에 고정한 그림판을 스크롤할 때마다 다시 그리면 페이지보다 한 박자 늦게 따라오기 때문입니다. 점은 전과 같이 화면 어디서든 날아와 모입니다.

### 프론트엔드

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build    # tsc + vite build
npm run lint     # eslint (--max-warnings 0)
npm run lint:boundaries   # 틀 · 공용 코드 · 모듈 경계: eslint-boundaries-suppressions.json에 없는 넘나듦
npm run test     # vitest
npm run check:contrast   # 색 모드 셋에서 색 토큰 짝의 대비를 WCAG 2.2로 셈(scripts/token-pairs.json)
npm run check:colours    # src에 손으로 쓴 색(scripts/hand-colours-exempt.json이 까닭과 함께 일부를 넘김)
npm run check:bundle     # vite build 뒤: dist의 gzip 크기를 scripts/bundle-budget.json과 비교
```

세 검사는 결과만 알리고 `--strict`를 붙일 때만 실패합니다(`npm run check:contrast -- --strict`). CI는 세 검사를 저마다 한 작업으로 `--strict`를 붙여 돌립니다 — "token contrast (frontend)" · "hand-written colours (frontend)" · "bundle budget (frontend)". 셋 다 main 브랜치의 필수 검사라 하나라도 실패한 PR은 머지되지 않습니다.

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

아무도 고르지 않았을 때 설치나 개발 스크립트가 쓰는 모델은 고정된 스냅샷 ID로 적습니다. 그래야 설치된 뒤 그 뒤의 모델이 바뀌지 않습니다. 대상: 차트 `ai.model`(`gpt-6-luna`), ai-service의 `OPENAI_MODEL`·`ProviderAdapter` 기본값, `install-docker.sh`, `.env.example`, `docker-compose.yml`, 첫 설정 화면의 모델, `scripts/kind-model-*.sh`의 기본값. `python3 -I scripts/check-model-pins.py`(CI 잡 "default models are pinned snapshots")가 자리마다 읽고, 별칭이거나 자리를 못 찾으면 실패합니다.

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
