**English** | [한국어](ko/core-and-modules.md)

# Core and modules

Kubeast's parts are one core and four modules. This page names what each part holds and the rules between them. The services themselves are described in [Architecture](architecture.md#services).

## Parts

| Part | What it holds | Today |
| --- | --- | --- |
| Core | `auth-service` (sign-in, OIDC, roles, tokens, the audit log, the cluster registry), the shared Go code of `services/pkg`, the frame of the screens (layout, sign-in, settings, the module registry), the `gateway`, PostgreSQL and Redis | All there; the module registry holds console only |
| `console` module | `k8s-service` and `k8s-service-stream`, `tool-server`, `ai-service`, `session-service` (chat history), `model-config-controller` and `services/netpol-oracle` (tests only): every feature Kubeast has today | There and always on. Its feature switches (`ai.enabled`, `features.*`, `streams.enabled`) keep their names |
| `dashboards` module | `dashboards-service` (dashboards, the queries behind them, imports, the AI builder) and its screens | Code in `services/dashboards-service-go`, tested in CI. No image and no chart template yet |
| `deploy` module | `deploy-service` (service specs, rendering, sync to clusters, checks) and its screens | Code in `services/deploy-service-go`, tested in CI. No image and no chart template yet |
| `ci` module | `ci-controller` (git webhooks, pipelines, build pods and their logs, status sent back) and its build pods | Code in `services/ci-controller-go`, tested in CI. No image and no chart template yet |

## Rules

1. A module is its own services and images. The chart turns it on and off with one value, `modules.<name>.enabled`, as `ai.enabled` does today.
2. A module's screens are chunks loaded on demand: the browser downloads none of a turned-off module's code. The menus, routes and drawer tabs come from one registry.
3. Modules do not call each other. They use the core's API (sign-in, audit, and the cluster registry, which keeps each cluster's connection details) and its events.
4. A module's tables are in the same PostgreSQL database and start with its prefix (`dash_`, `deploy_`, `ci_`). The migrations of every part stay in one numbered list, `services/pkg/dbmigrate/migrations`, and a module's migrations change its own tables only.
5. A module registers its AI tools with tool-server, and the AI sees the tools of turned-on modules only, as ai-service leaves out today the tools of a feature a cluster does not have (`services/ai-service/app/services/ai/features.py`).

Between servers: a screen may call another module's API, through the gateway; a module's server never calls another module's server.

## Not there yet

The chart has `modules.<name>.enabled` for the four modules: `console` stays on (false stops the render), and the chart renders nothing for `dashboards`, `deploy` or `ci`, which are off. A turned-on module's gateway locations come from the `api` of its contract's chart part, `helm/kubeast/files/modules/<name>.yaml` (prefix, Service and port of each), which no module fills yet; console's locations are those `helm/kubeast/files/nginx.conf` writes, the file docker-compose mounts too. tool-server takes no registration. The screens' module registry (`frontend/src/modules/registry.ts`) holds console's contract (`frontend/src/modules/console/contract.ts`) only, and turns on console alone without reading `modules.*`: the sidebar draws the contract's menus in the order it numbers them, `frontend/src/App.tsx` serves its routes and old addresses, and the drawer shows its tabs; the feature switches read from `/cluster/features` (`frontend/src/utils/features.ts`).

auth-service's permission catalog is made of the categories the core and console declare, each with its place (`permissionDeclarations` in `services/auth-service-go/internal/handler/role.go`), the audit actions are those the core and console declare (`actionDeclarations` in `services/pkg/audit/catalog.go`, held to the catalog of `docs/audit-log-plan.md` §5-2, which comes first), and the released images are listed once, in `deploy/images.txt`. The AI tools a model is offered, in the chat, an investigation and the MCP server, are those of the turned-on modules (`MODULE_TOOLS` in `services/ai-service/app/services/ai/tools.py`): console's alone so far, turned on without reading `modules.*`. The channel of events between modules is a place only: `services/pkg/events` says what an event is and holds which part sends and reads which, none so far. How events travel is chosen with the first one, the `ci` module's image built that the `deploy` module reads.

Rule 4 is not kept everywhere yet: session-service purges the AI chats, while auth-service's retention purge still deletes rows that console features write (`session_recordings`, `alert_investigations`, `alert_inbox`), and which part each of the tables in the shared migrations belongs to is not written down yet.

## To be decided

| To be decided | Answer |
| --- | --- |
| Where a module writes its contract: what it uses from the core and what it offers | In one file of its own |
| Rules 3 and 5: tool-server is a `console` server, so a module registering its tools there is one module's server calling another's | |
| The chart reads files of its own folder only and the screens' build reads `frontend/` only, so a module's contract is two files so far: the screens' part (`frontend/src/modules/<name>/contract.ts`) and the chart's (`helm/kubeast/files/modules/<name>.yaml`). Whether one of them is written from the other | |
