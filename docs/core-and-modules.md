**English** | [한국어](ko/core-and-modules.md)

# Core and modules

Kubeast has a shared core and four modules. Each has its own responsibilities and follows the rules below when it uses another part. For the individual services, see [Architecture](architecture.md#services).

## Parts

| Part | What it holds | Today |
| --- | --- | --- |
| Core | `auth-service` (sign-in, OIDC, roles, tokens, the audit log, the cluster registry), the shared Go code of `services/pkg`, the frame of the screens (layout, sign-in, settings, the module registry), the `gateway`, PostgreSQL and Redis | All there; the module registry holds console and dashboards |
| `console` module | `k8s-service` and `k8s-service-stream`, `tool-server`, `ai-service`, `session-service` (chat history), `model-config-controller`, `services/netpol-oracle` and `services/k8s-service-go/internal/promscope/oracle` (tests only): every feature Kubeast has today | There and always on. Its feature switches (`ai.enabled`, `features.*`, `streams.enabled`) keep their names |
| `dashboards` module | `dashboards-service` (dashboards, the queries behind them, imports, the AI builder) and its screens | Code in `services/dashboards-service-go`, tested in CI. An image and a chart template, off by default: on, the service serves the dashboards and their versions, Grafana imports and exports under `/api/v1/dashboards`, the screens list, show, edit, import and export them and run Explore (Observability > Dashboards and Explore), and the chat offers ten AI tools, whose four dashboard writes the AI builder checks before their card ([Dashboards](dashboards.md)) |
| `deploy` module | `deploy-service` (service specs, rendering, sync to clusters, checks) and its screens | Code in `services/deploy-service-go`, tested in CI. No image and no chart template yet |
| `ci` module | `ci-controller` (git webhooks, pipelines, build pods and their logs, status sent back) and its build pods | Code in `services/ci-controller-go`, tested in CI. No image and no chart template yet |

## Rules

1. Each module has its own services and images. Use `modules.<name>.enabled` to switch a module on or off in the chart, just as `ai.enabled` controls AI today.
2. The browser loads module screens on demand and downloads no code for disabled modules. One registry supplies menus, routes, drawer tabs and the actions under a chat answer's graph.
3. Modules communicate through the core's API and events. The API covers sign-in, audit and the cluster registry, which stores each cluster's connection details. Modules don't call one another directly.
4. Modules share one PostgreSQL database. Each module has a table prefix (`dash_`, `deploy_`, `ci_`) and can migrate only its own tables. All migrations belong to the same numbered sequence in `services/pkg/dbmigrate/migrations`.
5. Each module lists its AI tools in its contract. The AI sees tools only from enabled modules. Today ai-service similarly omits tools for features a cluster lacks (`services/ai-service/app/services/ai/features.py`).

A screen can call another module's API through the gateway. When ai-service runs another module's AI tool (rule 5), it calls the tool's route through the gateway with the token for that chat, MCP call or investigation. The module checks the request just as it checks a request from a screen. No other server calls another module's server.

## Not there yet

The chart has a `modules.<name>.enabled` switch for each of the four modules. Setting `console` to false stops rendering. The other three modules (`dashboards`, `deploy` and `ci`) are off. Turned on, a module is named in the ConfigMap's `MODULES_ON`, which k8s-service reports in `/api/v1/cluster/features` as `modules.enabled`. With `dashboards` on, the chart also renders dashboards-service (one pod by default, `modules.dashboards.replicas`), its Service and its NetworkPolicies from `helm/kubeast/templates/modules/dashboards.yaml`, and its query pool from `helm/kubeast/templates/modules/dashboards-query.yaml` (`modules.dashboards.queryPool`): k8s-service-query, console's k8s-service image as `SERVER_ROLE=query`, which serves only the metrics, log, trace and profile store reads. The query pool runs console's image because those reads, with their permission checks, are console's code; the dashboards module turns it on, and console's own servers do not change. It renders nothing else for `deploy` and `ci`.

For an enabled module, the chart takes each gateway prefix, Service and port from the `api` section of `helm/kubeast/files/modules/<name>.yaml`; an entry may add a `path`, sent in place of the prefix (both end in `/`), and with it `routes`, the only paths under the prefix the gateway sends on, each by an exact location; any other path under the prefix is the gateway's JSON 404. An entry without `routes` may add `maxBody: 1m`, the body its location takes in place of the server block's 4m, which is the service's own cap. Only `dashboards` fills that section so far: it sends `/api/v1/dashboards`, with `maxBody: 1m`, to dashboards-service, and the query pool's eighteen paths under `/api/v1/obs/` to the pool as `/api/v1/`, so the pool serves k8s-service's own paths and, with the pool off, the prefix reaches no other route of k8s-service. For now, `helm/kubeast/files/nginx.conf` defines the console locations. docker-compose mounts the same file. The `aiTools` section of a contract lists the module's AI tools. Only `dashboards` fills it so far, with thirteen tools: `dashboards_search`, `dashboards_get`, `dashboards_signal_links`, `dashboards_versions`, `dashboards_version_get`, `dashboards_panel_query`, `dashboards_profiles`, `dashboards_panel_state` and `dashboards_analysis` read, and `dashboards_create`, `dashboards_patch`, `dashboards_import_grafana` and `dashboards_restore` write. `dashboards_signal_links` follows a signal link through the query pool's `/api/v1/obs/logsearch/status`, as the trace view does. A tool's `cluster` names where ai-service writes the chat's cluster: a JSON Pointer into the body, or `?<name>`, a query parameter of a GET or a DELETE. While a module with tools is on, the chart writes them into the ConfigMap's `MODULE_AI_TOOLS` and lets ai-service reach the gateway.

The screen registry in `frontend/src/modules/registry.ts` contains the console contract, `frontend/src/modules/console/contract.ts`, and the dashboards one, `frontend/src/modules/dashboards/contract.ts`. It enables console always and another module while `modules.enabled` names it (`frontend/src/modules/useModulesOn.ts`). Until that answer arrives, an address of such a module shows the loading line, and the browser fetches the module's pages only while it is on (`frontend/src/modules/ModuleOn.tsx`). The sidebar uses the contract's menu order, `frontend/src/App.tsx` serves its routes and old addresses, and the drawer shows its tabs. Both chats show the contract's `chatChartActions` under a graph whose query is known: a graph of a PromQL query that `metrics_query` ran, with the window it ran over (`frontend/src/utils/chatChart.ts`). With `dashboards` on, that is Save as panel, shown to a person who holds `resource.dashboard.write` with a grant not limited to namespaces on the cluster the chat's conversation was started on (the selected cluster while that is not known). It saves the query and its time range, not the numbers drawn, to a new or an existing dashboard of that cluster through the dashboards API, as Explore's Add to dashboard does. When another cluster is selected, its window names the conversation's cluster and says so. The layout draws the contract's `overlays` over every screen, each only while its `when` says the address asks for it, its code fetched then: with `dashboards` on, `?trace=<trace ID>` opens the trace view on the selected cluster. `frontend/src/utils/features.ts` reads feature switches from `/cluster/features`.

The core and console declare permission categories and their positions in `permissionDeclarations` in `services/auth-service-go/internal/handler/role.go`. auth-service builds its catalog from those declarations. The two parts also declare audit actions in `actionDeclarations` in `services/pkg/audit/catalog.go`. Those declarations must match `docs/audit-log-plan.md` §5-2, which takes precedence. `deploy/images.txt` is the single list of released images.

Chat, the floating chat, investigations and the MCP server offer the tools of enabled modules through `module_tools` in `services/ai-service/app/services/ai/tools.py`. Console's tools are always on. The tools of another module come from `MODULE_AI_TOOLS` and are offered while `MODULES_ON` names that module (`app/services/ai/module_ai_tools.py`). The chat offers them all, on both the API-key path and the Claude subscription path. The floating chat and the MCP server offer a module's reads only, since a write needs the chat's approval card and checks. Investigations offer console's tools only. A module's tool takes no line in the screen-permission tables: it calls its own route through the gateway with the caller's token, and the module checks it as it checks a screen's request. A write waits for the approval card, as console's writes do. A tool's path parameter is taken only in its own shape: a dashboard's id is a UUID and a version is digits. The gateway decodes `%2F` and resolves `..` before it picks a location, so an escaped value could reach another service. ai-service refuses any other value before it sends a request, and dashboards-service answers 400 to one. A JSON Patch of a dashboard holds at most 100 operations. A JSON Patch does not change a dashboard's cluster: dashboards-service answers 400 to one whose document names another cluster, and a move is a save of the whole document by the dashboard's owner, as the settings screen does. dashboards-service refuses an operation that would make the document larger than a save may send (1 MiB less 2 KiB for the save's other fields), before the operation runs; a create and an update are held to the same size, and what is stored, an import's too, to 4 MiB, both measured as JSON without HTML escapes. A write's approval card names the cluster of the dashboard it changes. For a change to a saved dashboard, ai-service first reads that dashboard as the person, and makes no card when the read is refused. When an approved write runs, ai-service asks for `ai.tool.<name>` again. A new or imported dashboard needs it in the chat's cluster. A change needs it in some cluster, since a chat on any cluster where the role holds the key could ask for the same change. While the chat offers `dashboards_create` or `dashboards_patch`, the model also reads the dashboard builder's rules, one system message of fixed words, and ai-service checks each of those writes before its card (`app/services/ai/dashboard_builder.py`). dashboards-service's `/validate` reads the document, and the query pool runs each panel's query as the person, through the gateway. For a change, only the panels it adds or changes are run, and a kept panel whose query names a variable the change removes is an error. A change whose document names another cluster is refused before anything is read, with no card and no plan. A Prometheus query that answers nothing now is read again over the dashboard's time, at most 30 days, and a log query over at most the log search's longest range (`features.logSearch.maxRange`, which the cluster's features give as `logSearch.maxRangeMinutes`; a day when they do not); the plan says when that was less than the dashboard's time. A dashboard whose check finds a schema problem, a panel the screens do not draw, or a query that fails or answers nothing gets no card. A read the query pool refuses for the person's minute (429) is read once more after the wait it advises, and a check takes at most 60 seconds. A read not made for either reason is shown as not checked and is not a problem. The model reads those problems as the tool's answer, and the person sees the plan with them under the call. From a panel's third failed check in one answer, its problem tells the model to leave the panel out. A fourth check of the same panel in that answer is refused without a read, and a query that answered earlier in the answer is not read again. A passed check puts the plan on the card: each panel with its query and what the check found, the variables, the cluster, and every other field the write sets or changes (the visibility, title, folder, tags, time, refresh, links and the rest), a long value shortened with a count of what is left out. A newer card in the same chat for the same dashboard, or for a create of the same name in the same folder (without a name, the same title), ends the older card that still waits as expired, "replaced by a newer plan", which can no longer be approved. A card for another dashboard stays waiting. A logs panel's query is read as the person, so the log search writes its audit row for that read. With the module off, or without its `aiTools`, the prompt, the tools and the model's requests stay the bytes they were. `services/pkg/events` defines an event and lists its senders and readers. There are none yet. The first planned event will report an image built by `ci` to `deploy`. The choice of how to deliver events will come with that first use.

Rule 3 has two read exceptions. First, dashboards-service reads the core tables `auth_users` (`team`), `auth_user_teams` and `organizations` (teams, including the `oidc_team` ones) directly, inside the list query, for team sharing, and `auth_users` (`id`, `name`, `email`) for giving a dashboard to a person (the people search and the list of who has one, and the administrators' list of dashboards with the owner's name and whether the account is gone); it writes none of them. Second, it reads the signal, name and address kind of `cluster_stores` when a shared or team save names a store, and writes none of it. With `modules.dashboards.provisioning`, a third: dashboards-service reads the ids of `clusters` (`services/pkg/clusterids`), so a file's dashboard names a registered cluster. Rule 4 still has exceptions. session-service purges AI chats, but auth-service still deletes old rows that console features wrote (`session_recordings`, `hygiene_reviews`, `alert_investigations`, `alert_inbox`). See [Tables](#tables) for the part that owns each table and the services that write to it.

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
| `auth_user_teams` | core | auth-service writes the teams a sign-in brings (`source = 'oidc'`). dashboards-service reads. | — |
| `auth_users` | core | auth-service. dashboards-service reads (`team`, `id`, `name`, `email`). | — |
| `cluster_register_codes` | core | auth-service | auth-service, expired codes |
| `cluster_setup` | core | auth-service | — |
| `cluster_alerting` | core | auth-service (`services/pkg/cluster`). k8s-service reads. | — |
| `cluster_stores` | core | auth-service writes the registry (`services/pkg/cluster`), together with the old store columns of `clusters`. k8s-service reads. | — |
| `clusters` | core | auth-service writes the registry (`services/pkg/cluster`). k8s-service writes `health_status` and the self cluster's UID. dashboards-service reads the ids with its dashboard files. | — |
| `ended_sign_ins` | core | auth-service | auth-service, past the token lifetime and 10 minutes |
| `oauth_clients` | core | auth-service | — |
| `oauth_codes` | core | auth-service | — |
| `oauth_grants` | core | auth-service | — |
| `oauth_refresh_tokens` | core | auth-service | — |
| `organizations` | core | auth-service. dashboards-service reads (the teams, `type = 'team'` or `'oidc_team'`). (teams, `type = 'team'` or `'oidc_team'`) | — |
| `password_confirm_failures` | core | auth-service | auth-service, a sign-in's past the session lifetime, an account's after 24 hours |
| `role_permissions` | core | auth-service | — |
| `roles` | core | auth-service | — |
| `user_cluster_roles` | core | auth-service | — |
| `ai_answer_feedback` | console | ai-service | with its message (`messages`) |
| `alert_inbox` | console | ai-service | auth-service (`retention.investigationDays`) |
| `alert_rules` | console | k8s-service | — |
| `alert_instances` | console | k8s-service | — |
| `alert_rule_health` | console | k8s-service | — |
| `alert_state_history` | console | k8s-service | — |
| `alert_contact_points` | console | k8s-service | — |
| `alert_policies` | console | k8s-service | — |
| `alert_notify_log` | console | k8s-service | — |
| `alert_engine_silences` | console | k8s-service | — |
| `alert_engine_status` | console | k8s-service | — |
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
| `dash_dashboards` | dashboards | dashboards-service | dashboards-service (`modules.dashboards.trash.keepDays`, 30 days; a delete marks the row, and a later delete or restore removes it) |
| `dash_library_panels` | dashboards | dashboards-service | — (a delete marks the row, which stays; a panel in use is not deleted) |
| `dash_library_panel_uses` | dashboards | dashboards-service | dashboards-service, at each save or delete of the dashboard that uses the panel |
| `dash_library_variables` | dashboards | dashboards-service | — (a delete marks the row, which stays; a variable in use is not deleted) |
| `dash_library_variable_uses` | dashboards | dashboards-service | — (written by a dashboard's save and gone with its dashboard) |
| `dash_annotations` | dashboards | dashboards-service | dashboards-service, with the delete of the dashboard the notes are on |
| `dash_saved_views` | dashboards | dashboards-service | dashboards-service, at the removal of the view (a view is its owner's to remove) |
| `dash_stars` | dashboards | dashboards-service | — (a person's own marks; they go with their dashboard's row, which a delete only marks) |
| `dash_recent_views` | dashboards | dashboards-service | dashboards-service, keeps a person's newest 20 |
| `dash_dashboard_teams` | dashboards | dashboards-service | dashboards-service, when a dashboard stops being shared with teams (the team ids are cleared) |
| `dash_dashboard_grants` | dashboards | dashboards-service | dashboards-service, a person's or a team's row when it is taken back; all rows go with their dashboard |
| `dash_folders` | dashboards | dashboards-service | dashboards-service, a list when it is removed (its lines with it); no dashboard goes with it |
| `dash_folder_grants` | dashboards | dashboards-service | dashboards-service, a line when it is removed, and with its list |
| `dash_playlists` | dashboards | dashboards-service | — (a delete removes the row) |
| `dash_playlist_items` | dashboards | dashboards-service | dashboards-service, with the delete of its playlist |
| `dash_ai_feedback` | dashboards | dashboards-service | dashboards-service, which drops the rows past `modules.dashboards.aiFeedback.keepDays`; the dashboard column is emptied when its dashboard is removed |
| `dash_versions` | dashboards | dashboards-service | dashboards-service, at each save of its dashboard (`modules.dashboards.versions`) |

## To be decided

| To be decided | Answer |
| --- | --- |
| Where does a module define what it uses from core and what it provides? | Each part of Kubeast that reads the contract has its own file (see the last row). |
| Under rules 3 and 5, how can a module expose AI tools if tool-server belongs to `console`? Registering them there would require a call between modules' servers. | The module lists its tools in `aiTools` alongside `api` in the chart contract. Each entry gives the tool's name, description and input, the route in the module's own API, the permission key that route requires, and whether it writes. Writes wait for chat approval, as console writes do. The chart passes the enabled modules' tools to ai-service, which calls their routes through the gateway. Modules register nothing with tool-server. It belongs to console and runs only console tools. |
| The chart can read only its own files, and the screens build can read only `frontend/`. Is either contract file (`frontend/src/modules/<name>/contract.ts` for screens, `helm/kubeast/files/modules/<name>.yaml` for the chart) generated from the other? | The two files are written independently. The screen contract defines menus, routes and their pages, drawer tabs, and chat graph actions in code. The chart contract holds data (the name, `api` and `aiTools`). They share only the module name. The test `frontend/src/modules/contractFiles.test.ts` checks that every chart contract has a `modules.<name>` value and that each screen contract for a module that can be turned off has a chart contract of the same name. |
