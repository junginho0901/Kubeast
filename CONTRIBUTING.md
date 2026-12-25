# Contributing to Kubeast

All contributors, including AI assistants, follow [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md). Those files take precedence and give the full rules for contributing.

## Questions, bug reports and feature requests

Use a [GitHub issue](https://github.com/junginho0901/Kubeast/issues) for questions, bug reports and feature requests. This repository has no GitHub Discussions.

When reporting a bug, include:

- the Kubeast version and how it was installed (Helm chart, `install.sh` or Docker Compose),
- what you did, what you expected and what you saw,
- the log lines or the screen text of the failure, with passwords, tokens and keys taken out.

## Security issues

Use GitHub's private reporting for this repository. Follow [SECURITY.md](SECURITY.md) and keep the report out of public issues.

## How a change gets in

1. Fork the repository and make a branch from `main`.
2. Open a pull request against `main`. The ruleset blocks direct pushes and force pushes, so all changes go through a pull request.
3. CI runs on the pull request ([`.github/workflows/ci.yaml`](.github/workflows/ci.yaml)). Keep your branch up to date with `main` and resolve every review conversation. The ruleset requires the Go tests and govulncheck for the main modules, PostgreSQL tests, pytest, frontend checks, Helm checks including the docs check, gofmt, eslint, npm audit and pip-audit. All CI jobs must pass before merge except those marked `(informational)`, which only report results.
4. The maintainer listed in `.github/CODEOWNERS` squash-merges the pull request into one commit on `main`. The first line uses the pull request title or, for a single commit, its first line. It includes the pull request number.

### Running the checks yourself

| Area | Command | CI job |
| --- | --- | --- |
| Each Go module (`services/pkg`, `services/<name>-go`, `services/tool-server`, …) | `go vet ./...` and `go test ./...` in the module | `go (<module>)` |
| Go formatting | `gofmt -l services/<module>` prints nothing; `scripts/check-go-version.sh` (the images' Go is CI's Go) | `gofmt` |
| Go tests that need PostgreSQL | `DBMIGRATE_TEST_DATABASE_URL=postgres://… scripts/postgres-tests.sh` | `dbmigrate (postgres)` |
| Go race detector (k8s-service, `services/pkg/audit`, `services/pkg/githubapp`) | `go test -race ./internal/ws/ ./internal/streamcap/ ./internal/handler/ ./internal/nodeshells/ ./internal/drains/ ./internal/alertengine/` and `go test -race -short -timeout 20m ./internal/k8s/ ./internal/flight/` in `services/k8s-service-go`, and `go test -race ./audit/ ./githubapp/` in `services/pkg` | `go race (k8s-service ws + handler)` |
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

Run the Playwright e2e suite on the local kind dev cluster. CI doesn't run it. Follow [docs/development.md](docs/development.md) for setup and test commands. Use `scripts/rebuild-kind.sh` to build and deploy there. Direct `docker build` and `kubectl apply` commands are outside this workflow. Change chart objects only through `helm upgrade`.

## What a change must meet

- **Tests.** A pull request that adds or changes behaviour adds tests for it, in the suite that runs that code (Go tests, pytest, Vitest, helm-unittest or the e2e specs). An e2e test asserts the outcome it is named for, not only that something is on screen (`check-assertions.mjs`). A test that needs PostgreSQL reads `DBMIGRATE_TEST_DATABASE_URL` and skips without it.
- **Docs in English and Korean.** A pull request that changes `docs/X.md` changes `docs/ko/X.md` too, and `README.md` with `README.ko.md`. A values path added to `helm/kubeast/values.yaml` is named in `docs/configuration.md` and `docs/ko/configuration.md`. When one side stays as it is on purpose, a commit of the pull request says why in a trailer in the last paragraph of its message, next to `Co-Authored-By`: `Docs-Pair: en-only [<file>...] <reason>` (or `ko-only`, or `values-not-in-docs [<path>...] <reason>`). `scripts/check-docs-pair.sh` checks it.
- **Audit records.** Every HTTP handler that writes (create, update, delete, rollback, restart, …) and every read of something sensitive (such as a Secret's values, a node shell, pod exec, pod logs, container log files, a session recording or the audit log itself) records an audit row through [`services/pkg/audit`](services/pkg/audit), on success and on failure, with sensitive fields masked. A new action name is added to the catalog in [docs/audit-log-plan.md](docs/audit-log-plan.md) §5-2 first. A pull request that adds or changes a writing handler without its audit row is not merged. A new feature plan (`docs/*-plan.md`) has an audit section. [AGENTS.md](AGENTS.md) has the pattern.
- When running a command through `pods/exec`, pass an argument array and use a short command that exits on its own. Never invoke a shell. Check user-supplied arguments against an allow list and place them after `--`.
- For a schema change, add a file in `services/pkg/dbmigrate/migrations/`. Bump `Required` and ai-service's `REQUIRED_SCHEMA_VERSION`. Keep migrations out of startup code. Add any new table to `expectedTables` in `dbmigrate_postgres_test.go`.
- If a service needs another Redis command, add it to that service's user in `kubeast.redisUsersAcl` (`helm/kubeast/templates/_helpers.tpl`). Add a matching case in `helm/kubeast/tests/redis_test.yaml`.
- Coordinate work that only one pod may do through the database. Use an advisory lock or `FOR UPDATE SKIP LOCKED`. Process memory can't coordinate replicas. Document what each pod keeps in both languages in [docs/high-availability.md](docs/high-availability.md).
- If a feature reads something new from a managed cluster, update the English and Korean versions of [docs/cluster-requirements.md](docs/cluster-requirements.md).
- Add any new values path that changes the default render to `helm/kubeast/templates/checks/upgrade-values.yaml`. For a removed path, list its replacement in `helm/kubeast/templates/checks/removed-values.yaml`.
- Give screen text English and Korean keys in `frontend/src/i18n`. Follow [DESIGN.md](DESIGN.md) for colours, type and shapes in all eight colour mode values. When you change screen text, run `scripts/e2e-specs-for-strings.py` to find tests that assert the old wording.
- Format Go code with `gofmt`. The frontend must pass `tsc` and eslint without warnings.

## Commit messages

- Describe the change in a sentence on the first line. For a change to one component, you can start with its name (`gateway: one 3 s connect timeout for every upstream`).
- The body says what changed and why, then the tests, then the docs.
- The last paragraph holds the trailers, with no blank line between them: `Docs-Pair:` when it is needed, and `Co-Authored-By:`.
- The pull request's title follows the same form, since the squash merge makes it, or the only commit's first line, the first line on `main`.

## Pull requests

Describe the change, the tests that cover it and the documentation you updated. Recent pull requests use `## What changes`, `## Tests` and `## Docs` and list the checks run locally.

## License

Kubeast is released under the [MIT License](LICENSE).
