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

A screen can call another module's API through the gateway. When ai-service runs another module's AI tool (rule 5), it calls the tool's route through the gateway with the token for that chat, MCP call or investigation. The module checks the request just as it checks a request from a screen. No other server calls another module's server.

## Not there yet

The chart has a `modules.<name>.enabled` switch for each of the four modules. Setting `console` to false stops rendering. The other three modules (`dashboards`, `deploy` and `ci`) are off. When you enable one, the chart adds its name to the ConfigMap's `MODULES_ON`. The k8s-service response at `/api/v1/cluster/features` lists it in `modules.enabled`. The chart renders nothing else for that module.

For an enabled module, the chart takes each gateway prefix, Service and port from the `api` section of `helm/kubeast/files/modules/<name>.yaml`. No module fills that section yet. For now, `helm/kubeast/files/nginx.conf` defines the console locations. docker-compose mounts the same file. No chart contract lists AI tools in `aiTools` yet, so ai-service reads none from the contracts.

The screen registry in `frontend/src/modules/registry.ts` contains only the console contract, `frontend/src/modules/console/contract.ts`. The registry always enables console. For another module, it checks whether `modules.enabled` lists the module (`frontend/src/modules/useModulesOn.ts`). Until the response arrives, a module URL shows the loading message. The browser fetches the module's pages only when the module is on (`frontend/src/modules/ModuleOn.tsx`). The sidebar uses the contract's menu order, `frontend/src/App.tsx` serves its routes and old addresses, and the drawer shows its tabs. `frontend/src/utils/features.ts` reads feature switches from `/cluster/features`.

The core and console declare permission categories and their positions in `permissionDeclarations` in `services/auth-service-go/internal/handler/role.go`. auth-service builds its catalog from those declarations. The two parts also declare audit actions in `actionDeclarations` in `services/pkg/audit/catalog.go`. Those declarations must match `docs/audit-log-plan.md` §5-2, which takes precedence. `deploy/images.txt` is the single list of released images.

Chat, investigations and the MCP server offer tools from enabled modules through `MODULE_TOOLS` in `services/ai-service/app/services/ai/tools.py`. For now only console is enabled, without reading `modules.*`. `services/pkg/events` defines an event and lists its senders and readers. There are none yet. The first planned event will report an image built by `ci` to `deploy`. The choice of how to deliver events will come with that first use.

Rule 4 still has exceptions. session-service purges AI chats, but auth-service still deletes old rows that console features wrote (`session_recordings`, `hygiene_reviews`, `alert_investigations`, `alert_inbox`). See [Tables](#tables) for the part that owns each table and the services that write to it.

## Tables

Each table created by the shared migrations (`expectedTables` in `services/pkg/dbmigrate/dbmigrate_postgres_test.go`) belongs to one part of Kubeast. That part's services write to it and its migrations change it. Tables for later modules use the module's prefix (rule 4). The Old rows column lists the service that deletes rows after the retention period. A dash (—) means nothing deletes rows by age.

| Table | Part | Written by | Old rows |
| --- | --- | --- | --- |
| `access_requests` | core | auth-service | — |
| `access_reviews` | core | auth-service | auth-service (`retention.reviewDays`) |
| `api_keys` | core | auth-service | — |
| `audit_anchors` | core | auth-service | — |
| `audit_sink_cursors` | core | auth-service | — |
| `auth_audit_logs` | core | every service, through `services/pkg/audit` | auth-service (`retention.auditDays`) |
| `auth_user_teams` | core | auth-service (the teams a sign-in brings, `source = 'oidc'`) | — |
| `auth_users` | core | auth-service | — |
| `cluster_setup` | core | auth-service | — |
| `clusters` | core | auth-service writes the registry (`services/pkg/cluster`). k8s-service writes `health_status` and the self cluster's UID. | — |
| `ended_sign_ins` | core | auth-service | auth-service, past the token lifetime and 10 minutes |
| `oauth_clients` | core | auth-service | — |
| `oauth_codes` | core | auth-service | — |
| `oauth_grants` | core | auth-service | — |
| `oauth_refresh_tokens` | core | auth-service | — |
| `organizations` | core | auth-service (teams, `type = 'team'` or `'oidc_team'`) | — |
| `role_permissions` | core | auth-service | — |
| `roles` | core | auth-service | — |
| `user_cluster_roles` | core | auth-service | — |
| `ai_answer_feedback` | console | ai-service | with its message (`messages`) |
| `alert_inbox` | console | ai-service | auth-service (`retention.investigationDays`) |
| `alert_incidents` | console | ai-service | — |
| `alert_investigations` | console | ai-service | auth-service (`retention.investigationDays`) |
| `claude_code_slots` | console | ai-service | — |
| `hygiene_reviews` | console | k8s-service | auth-service (`retention.reviewDays`) |
| `messages` | console | session-service, ai-service | session-service (`retention.chatDays`) |
| `model_configs` | console | ai-service, the ModelConfig controller | — |
| `model_fallbacks` | console | ai-service | with its config (`model_configs`) |
| `model_uses` | console | ai-service | — |
| `node_drains` | console | k8s-service | k8s-service after the drain finishes |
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
| Where does a module define what it uses from core and what it provides? | Each part of Kubeast that reads the contract has its own file (see the last row). |
| Under rules 3 and 5, how can a module expose AI tools if tool-server belongs to `console`? Registering them there would require a call between modules' servers. | The module lists its tools in `aiTools` alongside `api` in the chart contract. Each entry gives the tool's name, description and input, the route in the module's own API, the permission key that route requires, and whether it writes. Writes wait for chat approval, as console writes do. The chart passes the enabled modules' tools to ai-service, which calls their routes through the gateway. Modules register nothing with tool-server. It belongs to console and runs only console tools. |
| The chart can read only its own files, and the screens build can read only `frontend/`. Is either contract file (`frontend/src/modules/<name>/contract.ts` for screens, `helm/kubeast/files/modules/<name>.yaml` for the chart) generated from the other? | The two files are written independently. The screen contract defines menus, routes and their pages, and drawer tabs in code. The chart contract holds data (the name, `api` and `aiTools`). They share only the module name. The test `frontend/src/modules/contractFiles.test.ts` checks that every chart contract has a `modules.<name>` value and that each screen contract for a module that can be turned off has a chart contract of the same name. |
