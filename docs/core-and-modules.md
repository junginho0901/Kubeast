**English** | [한국어](ko/core-and-modules.md)

# Core and modules

Kubeast has a shared core and four modules. Each has its own responsibilities and follows the rules below when it uses another part. For the individual services, see [Architecture](architecture.md#services).

## Parts

| Part | What it holds | Today |
| --- | --- | --- |
| Core | `auth-service` (sign-in, OIDC, roles, tokens, the audit log, the cluster registry), the shared Go code of `services/pkg`, the frame of the screens (layout, sign-in, settings, the module registry), the `gateway`, PostgreSQL and Redis | All there; the module registry holds console only |
| `console` module | `k8s-service` and `k8s-service-stream`, `tool-server`, `ai-service`, `session-service` (chat history), `model-config-controller` and `services/netpol-oracle` (tests only): every feature Kubeast has today | There and always on. Its feature switches (`ai.enabled`, `features.*`, `streams.enabled`) keep their names |
| `dashboards` module | `dashboards-service` (dashboards, the queries behind them, imports, the AI builder) and its screens | Code in `services/dashboards-service-go`, tested in CI. No image and no chart template yet |
| `deploy` module | `deploy-service` (service specs, rendering, sync to clusters, checks) and its screens | Code in `services/deploy-service-go`, tested in CI. No image and no chart template yet |
| `ci` module | `ci-controller` (git webhooks, pipelines, build pods and their logs, status sent back) and its build pods | Code in `services/ci-controller-go`, tested in CI. No image and no chart template yet |

## Rules

1. Each module has its own services and images. Use `modules.<name>.enabled` to switch a module on or off in the chart, just as `ai.enabled` controls AI today.
2. The browser loads module screens on demand and downloads no code for disabled modules. One registry supplies menus, routes and drawer tabs.
3. Modules communicate through the core's API and events. The API covers sign-in, audit and the cluster registry, which stores each cluster's connection details. Modules don't call one another directly.
4. Modules share one PostgreSQL database. Each module has a table prefix (`dash_`, `deploy_`, `ci_`) and can migrate only its own tables. All migrations belong to the same numbered sequence in `services/pkg/dbmigrate/migrations`.
5. Each module registers its AI tools with tool-server. The AI sees tools only from enabled modules. Today ai-service similarly omits tools for features a cluster lacks (`services/ai-service/app/services/ai/features.py`).

A screen can call another module's API through the gateway. A module's server never calls another module's server.

## Not there yet

The chart has a `modules.<name>.enabled` switch for each of the four modules. Setting `console` to false stops rendering. The other three modules (`dashboards`, `deploy` and `ci`) are off. Turned on, a module is named in the ConfigMap's `MODULES_ON`, which k8s-service reports in `/api/v1/cluster/features` as `modules.enabled`, and the chart renders nothing else for it.

For an enabled module, the chart takes each gateway prefix, Service and port from the `api` section of `helm/kubeast/files/modules/<name>.yaml`. No module fills that section yet. For now, `helm/kubeast/files/nginx.conf` defines the console locations. docker-compose mounts the same file. tool-server doesn't accept registrations yet.

The screen registry in `frontend/src/modules/registry.ts` contains only the console contract, `frontend/src/modules/console/contract.ts`. It enables console always and another module while `modules.enabled` names it (`frontend/src/modules/useModulesOn.ts`). Until that answer arrives, an address of such a module shows the loading line, and the browser fetches the module's pages only while it is on (`frontend/src/modules/ModuleOn.tsx`). The sidebar uses the contract's menu order, `frontend/src/App.tsx` serves its routes and old addresses, and the drawer shows its tabs. `frontend/src/utils/features.ts` reads feature switches from `/cluster/features`.

The core and console declare permission categories and their positions in `permissionDeclarations` in `services/auth-service-go/internal/handler/role.go`. auth-service builds its catalog from those declarations. The two parts also declare audit actions in `actionDeclarations` in `services/pkg/audit/catalog.go`. Those declarations must match `docs/audit-log-plan.md` §5-2, which takes precedence. `deploy/images.txt` is the single list of released images.

Chat, investigations and the MCP server offer tools from enabled modules through `MODULE_TOOLS` in `services/ai-service/app/services/ai/tools.py`. For now only console is enabled, without reading `modules.*`. `services/pkg/events` defines an event and lists its senders and readers. There are none yet. The first planned event will report an image built by `ci` to `deploy`. The choice of how to deliver events will come with that first use.

Rule 4 still has exceptions. session-service purges AI chats, but auth-service still deletes rows written by console features during retention cleanup (`session_recordings`, `alert_investigations`, `alert_inbox`). The shared migrations do not yet document which part owns each table.

## To be decided

| To be decided | Answer |
| --- | --- |
| Where a module writes its contract: what it uses from the core and what it offers | In one file of its own |
| Rules 3 and 5: tool-server is a `console` server, so a module registering its tools there is one module's server calling another's | |
| The chart reads files of its own folder only and the screens' build reads `frontend/` only, so a module's contract is two files so far: the screens' part (`frontend/src/modules/<name>/contract.ts`) and the chart's (`helm/kubeast/files/modules/<name>.yaml`). Whether one of them is written from the other | |
