**English** | [한국어](ko/development.md)

# Development

## Directory layout

```
.
├── services/
│   ├── ai-service/                  # Python · FastAPI · LLM integration / Tool calling
│   ├── auth-service-go/             # Go · auth / RBAC / cluster registry
│   ├── k8s-service-go/              # Go · K8s resource API / Helm / multi-cluster
│   ├── session-service-go/          # Go · chat sessions
│   ├── tool-server/                 # Go · AI Tool backend (kubectl)
│   ├── model-config-controller-go/  # Go · ModelConfig CRD controller
│   └── pkg/                         # Go shared code (audit / auth / cluster / config …)
├── frontend/                        # React + TS + Tailwind
├── helm/kubeast/                    # Helm chart — the single manifest source for every install path (canonical nginx.conf = files/nginx.conf)
├── deploy/kind/                     # local kind dev install values (values.yaml; personal values in values.local.yaml, git-ignored)
├── deploy/examples/target-cluster/   # example values for target-cluster prerequisites (Prometheus·OpenCost charts, per-cluster RBAC values — docs/cluster-requirements.md)
├── docs/                            # operations docs (cluster prerequisites·SSO·metrics·audit·backup·supply chain)
├── e2e/                             # Playwright E2E (against a live cluster)
│   ├── actions/                     # opt-in action suite — 94 UI actions + kubectl checks (E2E_ACTIONS=1 --project=actions)
│   └── demo/                        # scripts that record the project site's clips (E2E_DEMO=1 --project=demo, scripts/site-media.sh)
├── scripts/                         # build/deploy/dev scripts
├── site/                            # project site (GitHub Pages, .github/workflows/pages.yaml)
├── install.sh                       # K8s one-line install
├── install-docker.sh                # Docker one-line install
└── docker-compose.yml               # (+ docker-compose.build.yml build override)
```

---

## kind dev loop

The local dev loop is based on kind, and the dev cluster is installed from **the same Helm chart**. `deploy/kind/values.yaml` holds only the dev differences, such as NodePort 30080, a localhost origin, demo accounts and a 60-minute token.

Builds and deploys **always go through `scripts/rebuild-kind.sh`**, not direct docker or kubectl commands.

```bash
scripts/kind-deploy.sh                        # first time: create kind + build·load images + helm install
scripts/rebuild-kind.sh ai-service frontend   # rebuild+deploy specific services
scripts/rebuild-kind.sh --all                 # everything
scripts/rebuild-kind.sh gateway               # nginx.conf only: helm upgrade with the release's values (no image build)
scripts/reset-and-deploy.sh [--keep|--db]     # recreate everything / reinstall only the release and DB / only empty the DB
```

kind nodes pull the postgres, redis and nginx images from the registry. When that fails behind a proxy, `kind-deploy.sh` puts the same images from the host's docker into the nodes, so `docker pull` them beforehand.

AI chat and the AI e2e specs need one default model registered:

- **Ollama on your laptop**: register it with `kubectl apply -f deploy/kind/modelconfig-ollama.yaml` (model `granite4.1:3b`, `host.docker.internal:11434`).
  - The dev values allow that address in `ai.baseUrlAllowedHosts` and the NetworkPolicy.
  - Apply it again after a reset.
- **All of e2e without inference on the laptop**: `scripts/kind-model-haiku.sh up <key-file>` makes Anthropic Claude Haiku (`claude-haiku-5-5`, the cheapest model) the default model for that run.
  - The key goes from the file only into the Secret `kubeast-ai-keys` and is never printed.
  - Afterwards, `down` restores the Ollama default and removes the key.
- **AI specs with the Claude subscription provider**: first build ai-service with `WITH_CLAUDE_CODE=true`. Then use `scripts/kind-model-subscription.sh up <token-file>` and `down` the same way.
  - The token is the `claude setup-token` value.

The scripts run helm upgrade with the chart of the checkout they sit in, so while working on a branch, run them from that worktree.

The specs that need a second model endpoint do not use the laptop's Ollama.
- `ai-model-list`, `ai-azure-openai` and `ai-model-tier` use the working OpenAI-compatible endpoint the dev `model-stub` serves under `/ok/` (`deploy/kind/devtools.yaml`).
- It lists `stub-large` and `stub-small` and answers every chat with "ok", streamed when asked.
- They skip with the reason when that stub is not installed.

### E2E tests (Playwright)

`e2e/` runs against **the dev kind cluster's gateway** (`E2E_BASE_URL`, default `http://localhost:30080`), not a dev server. It runs one test at a time (`workers: 1`) because it changes shared cluster state. Visual comparison specs compare against baseline images taken on main.

```bash
export KUBECONFIG=$PWD/.kubeconfig-kind      # so specs that call kubectl see only dev kind (no default kubeconfig)
export E2E_USER_EMAIL=admin E2E_USER_PASSWORD="$(kubectl -n kubeast get secret kubeast-secrets -o jsonpath='{.data.DEFAULT_ADMIN_PASSWORD}' | base64 -d)"
cd e2e && npx playwright test                 # all
npx playwright test cluster-hygiene.spec.ts   # one spec
```

Specs and scripts that sign in through the API read the sign-in token from the session cookie of the answer's `Set-Cookie` header (`e2e/tests/session-token.ts`, `scripts/session-token.awk`): `POST /api/v1/auth/login` and `/refresh` give no token in their body. The cookie is named by `AUTH_COOKIE_NAME`, `kubeast.token` when unset, and is read as `__Host-<name>` or `<name>`. An API key's exchange (`POST /api/v1/auth/token`) still answers `access_token`.

After every project that depends on the sign-in (also when a test failed, also for one spec), `tests/refusals.teardown.ts` reads the logs of the k8s-service, k8s-service-stream, tool-server and ai-service pods since the run started, and a restarted container's run before, and fails with the lines when one says `cluster request with no person refused` (k8s-service) or `kubectl not run` (tool-server, for the kubectl run of a chat, MCP or alert investigation tool call; ai-service also logs a chat's as the tool's error): a read refused for want of a person may show only as a blank on screen. Pods replaced during the run (a rollout, the fault and rollout projects) are read only from their start. It reads the install's logs, not this run's alone: run nothing else on the dev install meanwhile.

Prerequisites (without them, the spec does not fail but skips and records the reason):

- **Second cluster `default`** — created with `scripts/add-kind-cluster.sh default --addons`. It is a kind cluster with no `kubeast` namespace. It has:
  - metrics-server, kube-state-metrics, node-exporter and a small Prometheus
  - an OpenCost that reads that Prometheus and is scraped by it (`deploy/kind/second-cluster.yaml`)
  - Kyverno 1.20 with two Audit policies (`deploy/kind/kyverno-values.yaml` and `kyverno-policies.yaml`), the source of the PolicyReports that `policy-reports.spec.ts` reads
    - Kyverno is chart 3.10.0 rendered with `helm template --no-hooks` and applied server-side.
    - `default` must have no Helm release for the empty-list baseline of `helm.spec.ts` to hold.
  - Screens opened without `?cluster=` show this cluster, so drawer specs that need objects pin `?cluster=self`.
- **Fixtures** — `deploy/kind/fixtures.yaml`, applied by `kind-deploy.sh`, holds:
  - a CronJob, a TLS Ingress, a StatefulSet, an HPA, a RuntimeClass and an Argo CD-annotated Deployment
  - two broken objects for the issues specs: an unschedulable Deployment and a failed Job
  - `e2e-logfile-writer`, which writes its logs only to files (for `logfiles.spec.ts`)
  - The dev values also turn on `features.prometheus.enabled` and `features.logFiles` (`/var/log/app/*.log`, `default`).
- **AI specs** — one default model (the Ollama `ModelConfig` above).
- **Audit sink and session recording specs** — `deploy/kind/devtools.yaml` (S3 stand-in, Mailpit, webhook receiver) and the sinks and `sessionRecording.enabled` in the dev values.
- A reset removes all of the data above, so create it again.

`e2e/guard/a11y.spec.ts` is an opt-in accessibility check. It opens every sidebar screen, `/account` and the first drawer of each kind on `self` in the three colour modes at 1440 × 900, runs axe-core with the WCAG 2.2 A and AA tags, and measures how large each control is to press (24 × 24 CSS px, SC 2.5.8).

Run it with `E2E_GUARD=1 E2E_A11Y=1 npx playwright test --project=guard`. A finding that `e2e/guard/a11y-baseline.json` does not hold fails unless `e2e/guard/a11y-exempt.json` names it with why; `E2E_A11Y_WRITE=1` writes the baseline, and without one the run only reports.

`e2e/actions/` is an opt-in action suite. It runs 94 UI actions against the second cluster and checks them with `kubectl`, which takes about 12 minutes.

It is not part of the default run. Run it with `E2E_ACTIONS=1 npx playwright test --project=actions`. Prerequisites are in [e2e/actions/README.md](../e2e/actions/README.md).

### Faults and demo services for the AI evaluation

The harder cases of `scripts/ai-eval.py` need faults and services that call each other. Two scripts put them on the second cluster; neither is an e2e prerequisite.

- `scripts/kind-chaos.sh up|down`: Chaos Mesh 2.8.8 (pod kill and failure, network delay, loss and partition, DNS errors, CPU and memory stress).
  - The chart is rendered with `deploy/kind/chaos-values.yaml` (the kind node's containerd runtime and socket) and applied server-side, so `default` keeps no Helm release.
  - `up` again with the same version and values does nothing. `down` deletes every experiment first, then what `up` made.
- `scripts/kind-otel-demo.sh up|down`: the OpenTelemetry Demo, chart 0.42.8, in namespace `otel-demo`.
  - Run `scripts/kind-logsearch.sh up` and `scripts/kind-tracing.sh up` first.
  - The demo's own Jaeger, Grafana, Prometheus and OpenSearch are off. Its collector writes traces to that Tempo, logs to that Loki and metrics to the second cluster's Prometheus (`OTELDEMO_METRICS=0` keeps the metrics out).
  - Those metrics include who calls whom (`traces_service_graph_*`, from the collector's `service_graph` connector, with the namespace on both sides), which the AI's call graph reads.
  - The first `up` refuses when the Docker VM has less memory available than the sum of the render's memory limits (about 6.7 GiB). The lighter fallback, Online Boutique, is described at the top of the script.
  - A line a service both prints and sends over OTLP is in Loki twice.
  - With metrics on, `up` also puts the demo's alert rules (`deploy/kind/otel-demo-rules.json`: error rate, 95th percentile latency, restarts) into that Prometheus, and `down` takes them out. Their alerts carry `kubeast_eval="otel-demo"`, the only ones that Prometheus sends to Alertmanager, which posts them to the webhook for `default`. An older dev install needs `deploy/kind/second-cluster.yaml` applied again first.
- Behind a TLS-inspecting proxy, set `CHAOS_NODE_HOOK` or `OTELDEMO_NODE_HOOK` as for `CILIUM_NODE_HOOK`: a command that gets the cluster name, run before the images are pulled.
- The case fields, the run order and the twenty-two cases of `evals/ai-hard/` are in [evals/ai/README.md](../evals/ai/README.md) "Hard cases".
- `scripts/ai-eval.py --alerts` runs the cases that carry an `alert` through the alert investigation instead of the chat and scores the report ([evals/ai/README.md](../evals/ai/README.md) "The alert path").
  - The alert comes through the second cluster's Alertmanager when the case's test rule is loaded there, and is posted to the webhook in Alertmanager's form otherwise (`--alert-source auto`, the default; `real` runs only the rule, `synthetic` always posts). The twenty-two cases of `evals/ai-hard/` have no test rule yet, so they are posted.
  - Its first round on the kind dev install, of hard cases with posted alerts, ended on 2026-11-24.
- The runner signs in again before its token runs out and on a 401, and writes its report after each case, so one call can run a round longer than the dev token's 120 minutes.

### Project site (`site/`)

[https://junginho0901.github.io/Kubeast/](https://junginho0901.github.io/Kubeast/) is `site/`, a static page in English with a Korean switch: `index.html`, `style.css`, `app.js` and `particles.js`.

The demo in the page (`site/demo/`) is built by `site-demo/build.sh` from the released console's source and the sample data in `site-demo/sample/`; it is not committed, and `.github/workflows/pages.yaml` builds it for each deploy (`site-demo/README.md`).

`.github/workflows/pages.yaml` publishes it to GitHub Pages when it changes on main. The feature clips (`site/media/<name>.mp4` and a poster `.jpg`) are recorded on the dev clusters from the scripts `e2e/demo/<name>.demo.ts`.

```bash
scripts/site-media.sh              # every clip
scripts/site-media.sh logs helm    # only these
```

- The script puts a recording shop (`e2e/demo/shop.yaml`) and a three-revision Helm release (`e2e/demo/chart`) on the second cluster and removes them after.
- The recordings are the `demo` project, which exists only with `E2E_DEMO=1`, so they are not in the default run.
- Only what a script shows between `show()` and `hide()` stays in the clip (page loads and waits such as an investigation are cut).
- `step(id)` marks where the clip's step list on the site moves on. The script writes those times to `site/media/steps.js`.
- Recording needs `ffmpeg` (`brew install ffmpeg`) and the same `E2E_USER_EMAIL` and `E2E_USER_PASSWORD` as the E2E.
- The AI clips (`ai-chat`, `floating-chat`, `alert-investigation`, `masking`) need a default model that answers well. Run `scripts/kind-model-subscription.sh up`, record, then run `down`.
- When a screen changes, record its clip again.
- Recording `floating-chat` also writes `docs/images/floating-chat.gif`, the picture at the top of both READMEs.
- The deploy adds `?v=<commit>` to the stylesheet, the scripts and the clips in `index.html`, because Pages serves files with `max-age=600` and a reload fetches only the page. The checked-in `index.html` has none.
- Check a change on phones in both engines: Playwright WebKit (every iOS browser is WebKit) and Chromium with an Android device (`devices['iPhone 15']`, `devices['iPhone SE']`, `devices['Pixel 7']`).
  - At a few moments after load, check that the page is as wide as the screen and the large view is inside it.
  - WebKit counts a video's own width as a grid item's minimum, so the grids use `minmax(0, 1fr)`.
  - Chrome on Android keeps a page width it once widened for, so the floating names are measured after placing and the first screen clips sideways.
- `site/particles.js` is the console's sign-in particle logo (`frontend/src/components/login/LoginHero.tsx`, `frontend/src/utils/particles.ts`) in plain JavaScript. Change them together.
  - On the sign-in page, the canvas is fixed to the window. On the site, the canvas covers the page's first screen and scrolls with it, because a fixed canvas redrawn on scroll trails the page by a frame.
  - The dots still come in from anywhere in the window.

### Frontend

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build    # tsc + vite build
npm run lint     # eslint (--max-warnings 0)
npm run lint:boundaries   # shell, shared code and modules: a crossing not in eslint-boundaries-suppressions.json
npm run test     # vitest
npm run check:contrast   # colour token pairs in the three colour modes against WCAG 2.2 (scripts/token-pairs.json)
npm run check:colours    # colours written by hand in src (scripts/hand-colours-exempt.json lets some through, with why)
npm run check:bundle     # after vite build: gzip sizes of dist against scripts/bundle-budget.json
```

The three checks report and fail only with `--strict` (`npm run check:contrast -- --strict`). CI runs each with `--strict` as a job of its own — "token contrast (frontend)", "hand-written colours (frontend)" and "bundle budget (frontend)" — and all three are required checks of the main branch, so a pull request that fails one is not merged.

### Go services

```bash
cd services/k8s-service-go
go run ./cmd/server
go test ./...
scripts/check-module-boundaries.sh   # from the repository root: which modules each go.mod requires, no go.work
scripts/check-image-lists.sh         # every place that names the released images names those of deploy/images.txt
scripts/changed-parts.sh [<base>]    # the parts a change touches and what that asks to run (a module alone, or everything)
scripts/dev-env init                 # this worktree's dependencies, kind cluster name and port; status|lock|unlock: one heavy run at a time
```

The services run in debug only with `DEBUG=true`; unset, empty or `false` is off, as the chart and `install-docker.sh` set it. In debug auth-service, session-service and k8s-service log at debug level, and auth-service starts on the built-in admin password placeholder (`DEFAULT_ADMIN_PASSWORD` unset or that value) and, without `COOKIE_SECURE`, sets its cookies without `Secure`, for plain HTTP on localhost; k8s-service starts without `INTERNAL_API_TOKEN`. `.env.example` sets `DEBUG=true`.

### Python AI service

```bash
cd services/ai-service
pip install -r requirements.txt
uvicorn main:app --reload --port 8001
pytest
```

ai-service serves no API pages (`/docs`, `/redoc`, `/openapi.json`).

### Default models

A model an install or a dev script uses when nobody chose one is written as a pinned snapshot ID, so the model behind it does not change under an install: the chart's `ai.model` (`gpt-6-luna`), ai-service's `OPENAI_MODEL` and `ProviderAdapter` defaults, `install-docker.sh`, `.env.example`, `docker-compose.yml`, the first-run setup page's model and the `scripts/kind-model-*.sh` defaults. `python3 -I scripts/check-model-pins.py` (CI job "default models are pinned snapshots") reads each place and fails on an alias or a place it no longer finds.

- Claude: every ID from the 4.6 generation on is its own pinned snapshot (`claude-haiku-5-5`); an earlier model's short name is an alias of its dated ID (`claude-haiku-4-5` → `claude-haiku-4-5-20251001`).
- OpenAI: the snapshot carries its date (`gpt-4o-mini-2024-07-18`); `gpt-4o-mini` is an alias. A model whose only snapshot OpenAI lists under its own ID (`gpt-6-luna`) goes into the script's `_OPENAI_OWN_SNAPSHOT`, from the model's page.
- A name holding `latest` is never pinned. Another provider fails until the script has a rule from that provider's documentation.
- The first-run setup page starts at a pinned entry of the model picker (`frontend/src/constants/modelCatalog.ts`); the picker's other entries are a list people choose from and are not checked.
- A pull request that changes a default model runs the evaluation (`scripts/ai-eval.py`) for it.

### Health check

```bash
curl http://localhost:8000/health   # Gateway
```

---

## Tech stack

**Backend**

- Go 1.27 (auth, k8s, session, tool-server, controller, pkg): the images build with `golang:1.27-alpine` and CI tests with the same Go; each `go.mod` keeps its own minimum
- Python 3.14 + FastAPI (ai-service)
- PostgreSQL 18, Valkey 9 (Redis-compatible cache, BSD)
- controller-runtime (CRD operator)

**Frontend**

- React 19, TypeScript, Vite, Tailwind CSS
- TanStack Query, React Router
- Monaco Editor, xterm.js
- React Flow, dagre and elkjs (graphs), three.js (3D topology)
- i18next (Korean/English)

**Infra**

- Kubernetes, Helm, NGINX
- GitHub Container Registry (ghcr.io), GitHub Actions
