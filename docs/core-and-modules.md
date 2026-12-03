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
5. Each module lists its AI tools in its contract. The AI sees tools only from enabled modules. Today ai-service similarly omits tools for features a cluster lacks (`services/ai-service/app/services/ai/features.py`).

A screen can call another module's API through the gateway. So can ai-service when the AI runs another module's tool (rule 5). It calls the tool's route through the gateway with the token of the chat, the MCP call or the investigation it runs for, and the module checks that call as it checks a screen's. No other server calls another module's server.

## Not there yet

The chart has a `modules.<name>.enabled` switch for each of the four modules. Setting `console` to false stops rendering. The other three modules (`dashboards`, `deploy` and `ci`) are off. Turned on, a module is named in the ConfigMap's `MODULES_ON`, which k8s-service reports in `/api/v1/cluster/features` as `modules.enabled`, and the chart renders nothing else for it.

For an enabled module, the chart takes each gateway prefix, Service and port from the `api` section of `helm/kubeast/files/modules/<name>.yaml`. No module fills that section yet. For now, `helm/kubeast/files/nginx.conf` defines the console locations. docker-compose mounts the same file. No chart contract lists AI tools (`aiTools`) yet, and ai-service reads none.

The screen registry in `frontend/src/modules/registry.ts` contains only the console contract, `frontend/src/modules/console/contract.ts`. It enables console always and another module while `modules.enabled` names it (`frontend/src/modules/useModulesOn.ts`). Until that answer arrives, an address of such a module shows the loading line, and the browser fetches the module's pages only while it is on (`frontend/src/modules/ModuleOn.tsx`). The sidebar uses the contract's menu order, `frontend/src/App.tsx` serves its routes and old addresses, and the drawer shows its tabs. `frontend/src/utils/features.ts` reads feature switches from `/cluster/features`.

The core and console declare permission categories and their positions in `permissionDeclarations` in `services/auth-service-go/internal/handler/role.go`. auth-service builds its catalog from those declarations. The two parts also declare audit actions in `actionDeclarations` in `services/pkg/audit/catalog.go`. Those declarations must match `docs/audit-log-plan.md` §5-2, which takes precedence. `deploy/images.txt` is the single list of released images.

Chat, investigations and the MCP server offer tools from enabled modules through `MODULE_TOOLS` in `services/ai-service/app/services/ai/tools.py`. For now only console is enabled, without reading `modules.*`. `services/pkg/events` defines an event and lists its senders and readers. There are none yet. The first planned event will report an image built by `ci` to `deploy`. The choice of how to deliver events will come with that first use.

Rule 4 still has exceptions. session-service purges AI chats, but auth-service still deletes old rows that console features wrote (`session_recordings`, `hygiene_reviews`, `alert_investigations`, `alert_inbox`). [Tables](#tables) names the part of each table and the services that write it.

## Tables

Each table the shared migrations create (`expectedTables` in `services/pkg/dbmigrate/dbmigrate_postgres_test.go`) belongs to one part. The part's services write it, and its migrations change it. A table of a later module takes the module's prefix (rule 4). "Old rows" names who deletes rows past a retention window, and "—" means nothing deletes them by age.

| Table | Part | Written by | Old rows |
| --- | --- | --- | --- |
| `access_requests` | core | auth-service | — |
| `access_reviews` | core | auth-service | auth-service (`retention.reviewDays`) |
| `api_keys` | core | auth-service | — |
| `audit_anchors` | core | auth-service | — |
| `audit_sink_cursors` | core | auth-service | — |
| `auth_audit_logs` | core | every service, through `services/pkg/audit` | auth-service (`retention.auditDays`) |
| `auth_users` | core | auth-service | — |
| `cluster_setup` | core | auth-service | — |
| `clusters` | core | auth-service (the registry, `services/pkg/cluster`); k8s-service writes `health_status` and the self cluster's UID | — |
| `ended_sign_ins` | core | auth-service | auth-service, past the token lifetime and 10 minutes |
| `organizations` | core | auth-service | — |
| `role_permissions` | core | auth-service | — |
| `roles` | core | auth-service | — |
| `user_cluster_roles` | core | auth-service | — |
| `alert_inbox` | console | ai-service | auth-service (`retention.investigationDays`) |
| `alert_investigations` | console | ai-service | auth-service (`retention.investigationDays`) |
| `claude_code_slots` | console | ai-service | — |
| `hygiene_reviews` | console | k8s-service | auth-service (`retention.reviewDays`) |
| `messages` | console | session-service, ai-service | session-service (`retention.chatDays`) |
| `model_configs` | console | ai-service, the ModelConfig controller | — |
| `model_uses` | console | ai-service | — |
| `node_drains` | console | k8s-service | k8s-service, once a drain has finished |
| `node_shells` | console | k8s-service | — |
| `session_contexts` | console | session-service, ai-service | session-service (`retention.chatDays`) |
| `session_recording_parts` | console | k8s-service | with their recording |
| `session_recordings` | console | k8s-service | auth-service (`retention.auditDays`) |
| `sessions` | console | session-service, ai-service | session-service (`retention.chatDays`) |
| `shared_watch_switch` | console | k8s-service | — |
| `tool_approvals` | console | session-service, ai-service | session-service (`retention.chatDays`) |

## To be decided

| To be decided | Answer |
| --- | --- |
| Where a module writes its contract: what it uses from the core and what it offers | In files of its own, one for each part of Kubeast that reads it (the last row) |
| Rules 3 and 5: tool-server is a `console` server, so a module registering its tools there is one module's server calling another's | A module registers nothing with tool-server. It lists its AI tools in the chart's part of its contract, as `aiTools` beside `api`: each tool's name, description and input, the route of its own API the tool calls, the permission key the route asks and whether the tool writes (a write waits for approval in the chat, as console's do). The chart gives ai-service the tools of the modules on, and ai-service calls each tool's route through the gateway, as the paragraph after the rules says. tool-server stays console's and runs console's tools only |
| The chart reads files of its own folder only and the screens' build reads `frontend/` only, so a module's contract is two files so far: the screens' part (`frontend/src/modules/<name>/contract.ts`) and the chart's (`helm/kubeast/files/modules/<name>.yaml`). Whether one of them is written from the other | Neither is written from the other. The screens' part holds what the screens read (menus, routes with their pages, drawer tabs), which is code. The chart's part holds what the chart reads (the name, `api`, `aiTools`), which is data. They share only the module's name, and `frontend/src/modules/contractFiles.test.ts` holds it: each chart contract has a `modules.<name>` value, and each screens contract of a module that is not always on has a chart contract of the same name |
