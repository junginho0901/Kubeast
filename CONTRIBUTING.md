# Contributing to Kubeast

Thank you for helping. This page says how to ask a question or report a bug, how a change gets into Kubeast, and what a change must meet. The rules come from [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md), which every contributor, a person or an AI assistant, follows; those two files have the details and win where this page is shorter.

## Questions, bug reports and feature requests

Open a [GitHub issue](https://github.com/junginho0901/Kubeast/issues). The repository has no GitHub Discussions, so questions go in issues too.

A bug report is easier to act on when it says:

- the Kubeast version and how it was installed (Helm chart, `install.sh` or Docker Compose),
- what you did, what you expected and what you saw,
- the log lines or the screen text of the failure, with passwords, tokens and keys taken out.

## Security issues

Do not open a public issue. Report the issue privately as [SECURITY.md](SECURITY.md) says, through GitHub's private reporting on this repository.

## How a change gets in

1. Fork the repository and make a branch from `main`.
2. Open a pull request to `main`. Every change to `main` is a pull request: the `main` ruleset takes no direct push and no force push.
3. CI ([`.github/workflows/ci.yaml`](.github/workflows/ci.yaml)) runs on the pull request. The `main` ruleset requires the Go tests and govulncheck of the main modules, the PostgreSQL tests, pytest, the frontend checks, the Helm checks (with the docs check), gofmt, eslint, npm audit and pip-audit to pass on a branch up to date with `main`, and every review conversation to be resolved. Pull requests are merged with every CI job passing, the required ones and the others, but for a job whose name says `(informational)`: it reports and holds no merge.
4. The maintainer (`.github/CODEOWNERS`) merges it by squash, as one commit on `main`. Its first line is the pull request's title, or the first line of its only commit, with the pull request's number.

### Running the checks yourself

| Area | Command | CI job |
| --- | --- | --- |
| Each Go module (`services/pkg`, `services/<name>-go`, `services/tool-server`, …) | `go vet ./...` and `go test ./...` in the module | `go (<module>)` |
| Go formatting | `gofmt -l services/<module>` prints nothing; `scripts/check-go-version.sh` (the images' Go is CI's Go) | `gofmt` |
| Go tests that need PostgreSQL | `DBMIGRATE_TEST_DATABASE_URL=postgres://… scripts/postgres-tests.sh` | `dbmigrate (postgres)` |
| Go race detector (k8s-service, `services/pkg/audit`) | `go test -race ./internal/ws/ ./internal/streamcap/ ./internal/handler/ ./internal/nodeshells/ ./internal/drains/` and `go test -race -short -timeout 20m ./internal/k8s/ ./internal/flight/` in `services/k8s-service-go`, and `go test -race ./audit/` in `services/pkg` | `go race (k8s-service ws + handler)` |
| ai-service | `pip install -r requirements.txt -r requirements-dev.txt`, then `python -m pytest -q` in `services/ai-service` | `ai-service (pytest)` |
| Frontend | `npm ci`, `npx tsc --noEmit -p tsconfig.json`, `npx vitest run`, `NODE_OPTIONS=--max-old-space-size=4096 npx vite build` in `frontend` | `frontend (tsc + vitest)` |
| Frontend lint | `npm run lint` in `frontend` (eslint, `--max-warnings 0`: a warning fails) | `eslint` |
| Helm chart | `helm lint helm/kubeast`, `scripts/chart-unittest.sh` (plugin helm-unittest 1.1.2; one file: `helm unittest -f tests/<name>_test.yaml helm/kubeast`), `scripts/chart-upgrade-values.sh`, `scripts/chart-removed-values.sh` | `helm lint + unittest + kubeconform` |
| Docs in both languages | `scripts/check-docs-pair.sh origin/main` | in the Helm job |
| e2e specs assert outcomes | `node e2e/scripts/check-assertions.mjs` | `e2e specs assert outcomes` |
| Default models | `python -I scripts/test_check_model_pins.py` and `python -I scripts/check-model-pins.py` | `default models are pinned snapshots` |
| AI evaluation scripts | `python -I scripts/test_ai_eval_<name>.py`, `python -I scripts/ai_eval_planted.py check` and `python -I scripts/ai_eval_planted_alerts.py check` | `ai-eval scripts (stdlib tests)`, `planted-instruction cases and scorer (stdlib tests)` |
| Known issues in dependencies | `scripts/dependency-audit.sh go services/<module>` (govulncheck), `scripts/dependency-audit.sh npm high` (`npm audit --omit=dev` in `frontend`), `scripts/dependency-audit.sh pip` (`pip-audit` of `services/ai-service/requirements.txt`, then with `requirements-claude-code.txt` added) | `govulncheck (<module>)`, `npm audit (frontend)`, `pip-audit (ai-service)` |
| Images the chart runs as they are published | `scripts/test-chart-images.sh`; `scripts/chart-images.sh` lists them from `helm/kubeast/values.yaml` | `images to scan` and `trivy (<image>)` of [`dependency-scan.yaml`](.github/workflows/dependency-scan.yaml), on a pull request that changes the chart's values |

The Playwright e2e suite runs against the local kind dev cluster, not in CI: [docs/development.md](docs/development.md) says how to set it up and run it. Build and deploy to that cluster through `scripts/rebuild-kind.sh`, not with `docker build` or `kubectl apply`, and change chart objects through `helm upgrade` only.

## What a change must meet

- **Tests.** A pull request that adds or changes behaviour adds tests for it, in the suite that runs that code (Go tests, pytest, Vitest, helm-unittest or the e2e specs). An e2e test asserts the outcome it is named for, not only that something is on screen (`check-assertions.mjs`). A test that needs PostgreSQL reads `DBMIGRATE_TEST_DATABASE_URL` and skips without it.
- **Docs in English and Korean.** A pull request that changes `docs/X.md` changes `docs/ko/X.md` too, and `README.md` with `README.ko.md`. A values path added to `helm/kubeast/values.yaml` is named in `docs/configuration.md` and `docs/ko/configuration.md`. When one side stays as it is on purpose, a commit of the pull request says why in a trailer in the last paragraph of its message, next to `Co-Authored-By`: `Docs-Pair: en-only [<file>...] <reason>` (or `ko-only`, or `values-not-in-docs [<path>...] <reason>`). `scripts/check-docs-pair.sh` checks it.
- **Audit records.** Every HTTP handler that writes (create, update, delete, rollback, restart, …) and every read of something sensitive (such as a Secret's values, a node shell, pod exec, pod logs, container log files, a session recording or the audit log itself) records an audit row through [`services/pkg/audit`](services/pkg/audit), on success and on failure, with sensitive fields masked. A new action name is added to the catalog in [docs/audit-log-plan.md](docs/audit-log-plan.md) §5-2 first. A pull request that adds or changes a writing handler without its audit row is not merged. A new feature plan (`docs/*-plan.md`) has an audit section. [AGENTS.md](AGENTS.md) has the pattern.
- **Commands in a container.** Code that runs a command through `pods/exec` passes an argument array, never a shell, and runs short commands that end on their own. Arguments a user typed are checked against an allow list and follow `--`.
- **Database schema.** A schema change is a new file in `services/pkg/dbmigrate/migrations/` with a `Required` bump (and ai-service's `REQUIRED_SCHEMA_VERSION`), never start-up code. A new table goes into `expectedTables` (`dbmigrate_postgres_test.go`).
- **Redis.** A service that sends a new Redis command adds it to that service's user in `kubeast.redisUsersAcl` (`helm/kubeast/templates/_helpers.tpl`) with a case in `helm/kubeast/tests/redis_test.yaml`.
- **More than one replica.** Work only one pod may do takes turns through the database (an advisory lock or `FOR UPDATE SKIP LOCKED`), never through process memory, and [docs/high-availability.md](docs/high-availability.md) (en, ko) says what a pod keeps.
- **Clusters Kubeast manages.** A feature that reads something new from a managed cluster adds it to [docs/cluster-requirements.md](docs/cluster-requirements.md) (en, ko).
- **Chart values.** A new values path that changes the default render goes into `helm/kubeast/templates/checks/upgrade-values.yaml`; a removed one goes into `helm/kubeast/templates/checks/removed-values.yaml` with what to set instead.
- **Screens.** Screen text has English and Korean keys (`frontend/src/i18n`). The colours, type and shapes follow [DESIGN.md](DESIGN.md), in all three colour modes. A change of screen text runs `scripts/e2e-specs-for-strings.py` to find the e2e specs that assert the old words.
- **Formatting.** Go code is `gofmt`-formatted, and the frontend passes `tsc` and eslint with no warnings.

## Commit messages

- The first line says what the change does, as a sentence; a component in front helps when the change is in one place (`gateway: one 3 s connect timeout for every upstream`).
- The body says what changed and why, then the tests, then the docs.
- The last paragraph holds the trailers, with no blank line between them: `Docs-Pair:` when it is needed, and `Co-Authored-By:`.
- The pull request's title follows the same form, since the squash merge makes it, or the only commit's first line, the first line on `main`.

## Pull requests

The description says what changes, the tests that hold it and the docs it touched; recent pull requests use the headings `## What changes`, `## Tests` and `## Docs`, and say which checks were run locally.

## License

Kubeast is released under the [MIT License](LICENSE).
