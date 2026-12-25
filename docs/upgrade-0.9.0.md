**English** | [한국어](ko/upgrade-0.9.0.md)

# Upgrading from 0.8.5 to 0.9.0

**Changes you must act on:**

- **A metrics or log store that two or more clusters read**: give each cluster its cluster label value, on the Admin → Clusters screen or, for the install's log store, in `features.logSearch.clusters`, or those reads answer 409 ([1.9](#19-a-metrics-or-log-store-that-several-clusters-read)).
- **A metrics Service registered with a cluster value or a tenant**: name the store by its URL, or clear the two values if the Service holds that cluster's series only ([1.10](#110-a-metrics-service-registered-with-a-cluster-value-or-a-tenant)).
- **`modules.dashboards.enabled: true` in your values**: from this release it runs the module. To upgrade with the module off, take it out or set it to `false` ([1.1](#11-a-values-file-that-turns-the-module-on)).
- **Custom roles that hold `resource.pod.exec`** can now also attach to a running program's terminal. Take the key out of a role that must not ([1.2](#12-roles)).
- **An image mirror or an allow list**: add `postgres:18.7-alpine3.25` ([1.4](#14-the-bundled-postgresql-image)).
- **Scripts that force delete pods**: a pod that is not Terminating now answers 409 ([1.8](#18-console-changes-that-need-no-value)).

Otherwise no chart value has to change. The dashboards module is new and off by default, so with the defaults the chart renders no part of it. In 0.8.5 that switch only named the module to the screens; from this release it runs the module, so check your values first ([1.1](#11-a-values-file-that-turns-the-module-on)). The database goes from schema 43 to 61 on every install, with new tables that only the module reads and writes, an index on `messages`, the table `cluster_stores` and, for team sync, a column of `organizations` and the table `auth_user_teams`.

This page is for an install of 0.8.5, and for one of 0.8.4: [0.8.5](upgrade-0.8.5.md) changes no chart value and no database table, so what this page says of 0.8.5 holds for 0.8.4 too, but for the model lists, the key variable field and the other changes that page lists. It says: what changes by itself, how to turn the module on and what it adds, what the upgrade does once, and how to go back. [Dashboards](dashboards.md) says what the module does. From 0.8.3 or earlier, also read [Upgrading from 0.8.3 to 0.8.4](upgrade-0.8.4.md), including its empty `nodeShell.images` list.
The upgrade command is the one in [Getting started](getting-started.md#upgrade), with this release's `--version`.

The commands below use the release name `kubeast` in the namespace `kubeast`; put yours in their place.

## In short

- `modules.dashboards.enabled` is off, also with values kept from 0.8.5 (`--reset-then-reuse-values`). Off, the chart renders no part of the module: no Deployment, Service, NetworkPolicy or gateway location for it, and no `MODULES_ON` or `MODULE_AI_TOOLS` line in the ConfigMap. The screens show no Observability menu, and the AI is offered no dashboard tool.
- The database goes from schema 43 to 61, with the module on or off: migration 00044 adds the tables `dash_dashboards` and `dash_versions`, 00045 builds an index on `messages` without blocking chats, 00046 adds `cluster_stores`, 00047 to 00058 add the other tables and columns, the module's but for 00049 (`cluster_stores`) and 00057 and 00058 (the codes of the command-line registration), 00059 adds the column `label_names` of `clusters`, empty until a cluster's names are set, 00060 adds an index on the uid an imported dashboard keeps, and 00061 adds the column `display_mark` of `clusters`, empty until a cluster is given a colour and a label ([3](#3-the-upgrade)). The numbers 00039 to 00043 are 0.8.4's, 00043 being team sync, which 0.9.0 carries as the same file, and 0.9.0 reuses none of them.
- The role editor has a Dashboards category with seventeen keys. The built-in Read role gains `ai.tool.dashboards_search`, `ai.tool.dashboards_get`, `ai.tool.dashboards_signal_links`, `ai.tool.dashboards_versions`, `ai.tool.dashboards_version_get`, `ai.tool.dashboards_panel_query`, `ai.tool.dashboards_profiles`, `ai.tool.dashboards_panel_state` and `ai.tool.dashboards_analysis`, and Write gains `resource.dashboard.write` (the other keys it holds through `ai.tool.*`). With the module off they open nothing ([1.2](#12-roles)).
- `GET /api/v1/cluster/prometheus/query` takes a `time` ([1.3](#13-the-instant-query-of-k8s-service)).
- [2](#2-turning-the-module-on) says how to turn the module on: two services, gateway routes, NetworkPolicies, database connections and the values to look at.
- Docker Compose applies the migrations and runs no part of the module. Upgrade with `./install-docker.sh --port <your port>` from the `v0.9.0` checkout. If you run `docker compose up -d` yourself, run `docker compose restart gateway` after it: the gateway keeps the old containers' addresses, and the console answers 502.
- The bundled PostgreSQL pod restarts once for its new image `postgres:18.7-alpine3.25`; a mirror or an allow list gets that image first ([1.4](#14-the-bundled-postgresql-image)).
- A session's detail answer (`GET /sessions/{id}`) gains `cluster_id`, the cluster the conversation was started on, with the module on or off; Save as panel reads it, and a client that ignores unknown fields sees no change (`session-service-go/internal/handler/session.go:231`).
- A rollback to 0.8.5 keeps the schema 61 database, which 0.8.5 runs on ([5](#5-rolling-back-to-085)).
- A default install restarts auth-service once on the upgrade: the chart adds the ConfigMap `kubeast-target-rbac` (the RBAC and credential text that Register cluster shows) and auth-service mounts it. Nothing has to be applied again on the clusters you registered, and the command-line registration stays off until you set `auth.clusterRegisterCodes.enabled`. [Connect your cluster](getting-started.md#connect-your-cluster-three-ways) describes the new ways to register.

## 1. What changes by itself

With the module off, the default, the console, the AI and the chart are those of 0.8.5 but for what follows. In k8s-service the paths `prometheus/query_exemplars`, `traces/trace?id=`, `profiles/*` and `namespaces/{namespace}/route-check` are registered only while the module is on, and `logsearch/status` reads `?link=` only then, so with it off they answer as in 0.8.5: those paths are not found and the status route gives its status.

### 1.1 A values file that turns the module on

```bash
helm get values kubeast -n kubeast -o yaml    # the values you set yourself
```

- In 0.8.5, `modules.dashboards.enabled: true` (alpha) named the module in the ConfigMap's `MODULES_ON` and rendered nothing else for it.
- From this release the same value runs dashboards-service and the query pool and opens their gateway routes, and the screens show the module ([2](#2-turning-the-module-on)).
- To upgrade with the module off, take the value out of your values file, or set it to `false`, before the upgrade.

### 1.2 Roles

- auth-service writes the built-in roles' keys again each time it starts, so after the upgrade Read holds `ai.tool.dashboards_search`, `ai.tool.dashboards_get`, `ai.tool.dashboards_signal_links`, `ai.tool.dashboards_versions`, `ai.tool.dashboards_version_get`, `ai.tool.dashboards_panel_query`, `ai.tool.dashboards_profiles`, `ai.tool.dashboards_panel_state` and `ai.tool.dashboards_analysis` beside `resource.*.read` (which reads the dashboards), and Write holds `resource.dashboard.write` beside `ai.tool.*`. Admin holds every key as before.
- The role editor lists the module's keys under Dashboards: `resource.dashboard.read`, `resource.dashboard.write` and the fifteen `ai.tool.dashboards_*` keys (the module's thirteen tools, `dashboards_assist` and `dashboards_guided`).
- A custom role that holds a wildcard gets the new keys it covers: `*` all of them and `resource.pod.debug`; `resource.*.*` gets `resource.dashboard.read`, `resource.dashboard.write` and `resource.pod.debug`; `resource.*.read` gets `resource.dashboard.read`; `ai.tool.*` gets the fifteen `ai.tool.dashboards_*` keys. Look for these wildcards before you turn the module or `podDebug.enabled` on. A custom role without them gets none of the new keys by itself.
- With the module off no route reads them and no tool asks them.
- With `ai.causeMode` on (the default since 0.8.4), a question AI Chat takes as a cause question gets the cause mode's own read tools only, so `dashboards_search`, `dashboards_get` and `dashboards_signal_links` are not offered in it; ask about the dashboard without asking why, or turn `ai.causeMode` off, to have them.
- **Attach**: a custom role that holds `resource.pod.exec` can also attach to the terminal of a running program from 0.9.0 on (the role screen still names the key "Pod exec"), in a container that opened both input and a terminal; the cluster side needs `create` on `pods/attach`, which the built-in `edit` role has. Take the key out of a role that must not.

### 1.3 The instant query of k8s-service

- `GET /api/v1/cluster/prometheus/query` takes `time` in the forms Prometheus's HTTP API takes (Unix seconds, with a fraction or not, or RFC 3339), and evaluates the query at that time. An expression that is a range vector (`x[5m]`) answers its samples as `points` with no `value` key (0.8.5, and a request without `time`, also give `"value": null`), a scalar one series with no labels and its value, and a string one series with no labels, a `value` of null and its `text`.
- A request without `time` is sent and answered as before. A `time` the route cannot read is now a 400 (`invalid parameter "time": cannot parse "…" to a valid timestamp`), where 0.8.5 left it out and answered at the store's now.
- The screens and the AI tools send no `time` to this route.

### 1.4 The bundled PostgreSQL image

The chart sets `images.postgres` to `postgres:18.7-alpine3.25`, and Docker Compose runs the same image. 0.8.5 ran `postgres:18.7-alpine3.24`, so the tag changes (PostgreSQL stays at 18.7; Alpine goes from 3.24 to 3.25).

- The `postgres` pod restarts once during the upgrade. It is replaced, not rolled (`Recreate`): the old pod stops before the new one starts, and until the new pod is ready the requests that need the database fail, such as signing in and every action that writes an audit row.
- The data stays on its volume; there is no dump and no migration.
- If your nodes use an image mirror or an allow list, add `postgres:18.7-alpine3.25` before you upgrade. Otherwise the new pod cannot start, and the database stays down until it can.
- If you set `images.postgres`, your installation keeps that image and the pod does not restart for this. With an external database (`postgresql.enabled: false`) there is no such pod.

### 1.5 Label names of a cluster

- Migration 00059 adds one column to `clusters`, `label_names`, empty for every cluster. With it empty every read is what 0.8.5 made of it.
- Migration 00061 adds one column to `clusters`, `display_mark`, empty for every cluster: the colour (red, amber, green or gray) and the label (1 to 16 characters) an admin who may update clusters gives a cluster, so a person tells one cluster from another at a glance. With it empty nothing on a screen changes. A rollback to 0.8.5 leaves the column, which 0.8.5 does not read. This release also has a new permission, `resource.pod.debug`, in the role catalog, which needs no migration. No built-in role but Admin holds it. A custom role with `*` or `resource.*.*` holds it too.
- Admin → Clusters → Edit → Label names sets, for one cluster, the names its collector writes for logs, traces, profiles and the cluster label of metrics. Admin → Clusters → Check offers the names it finds as **Use for this cluster**. Both need `admin.clusters.update`.
- Nothing in the values changes: `features.logSearch.labels`, `features.traceStore.attributes`, `features.profileStore.labels` and `features.prometheus.clusterLabel` stay the install's names, and the cluster's own take their place only for that cluster.

### 1.6 High contrast changed, and Default is a choice

- **High contrast** (Account → Color mode), which 0.8.5 drew as near-black text on white, is now a black page with text at 7:1 (large text 4.5:1, controls and graphics 3:1). A browser that chose it gets the new one. It needs no value and no module, and nothing is sent to a server; the choice stays in the browser as the others do.
- A browser that has chosen nothing starts in High contrast when the system asks for more contrast (`prefers-contrast: more`), and follows the system's setting while the console is open. A choice always wins over the system.
- **Default is now stored as a choice** (`kubeast.colorMode` = `default`; it removed the key before). A browser that chose Default before this release kept no key, so it counts as "nothing chosen": on a system that asks for more contrast it shows High contrast until Default is chosen again on the Account page. The colour choice itself changes nothing else, but in 0.9.0 every screen takes new shapes and spacing, Light and Dark can take a Carrot or Broccoli point colour (Default and High contrast always use the blue one, Blueberry), and the sign-in pages follow the chosen mode.
- The static server answers `color-mode.js` with `Cache-Control: no-cache`, so a browser does not keep the script of the release before.

### 1.7 Dashboards: locked, imported with values, and no more migrations

- A dashboard whose document holds `editable: false` (an import of a locked Grafana file keeps it) is **locked from this version**: an update, patch, version restore or delete answers 409 `dashboard_locked` until it is unlocked in Settings or on the dashboard's page. Nothing else about it changes, and a viewer who may write can unlock it; it is not a permission.
- An import of a file shared for another Grafana now asks for the values of its constants and fills them in; before, `${VAR_…}` stayed in the dashboard. Dashboards imported earlier keep what they hold.
- No migration is added after 00061.

### 1.8 Console changes that need no value

- **Saved searches.** Advanced Search's saved searches are now kept under the signed-in person. Those saved in a browser before the upgrade move to the first person who signs in on it afterwards; the others on that browser no longer see them.
- **Menu width.** From 1280 px the full sidebar; from 768 to 1279 px an icon rail (**Expand menu** opens it, and the choice stays in the browser); under 768 px a bar on top has the button that opens the menu. Layouts change at 480, 768, 1280 and 1440 px.
- **Look and parts.** Pretendard on Windows and Linux (Apple devices keep their system font; served by the console, so it works without internet access) and new icons. A confirmation window is an alert dialog with no X: answer it or press Escape. A loading indicator appears after one second, action results show in a snackbar, and search boxes have the role `searchbox`. A press outside an open menu only closes it, and tabs whose opening reads from the cluster, opens a shell or leaves an edit open on Enter after the arrow keys. A pod that is not ready is yellow in a drawer's pod table, and a condition that is bad when True is red; both were green.
- **Button names** that scripts or internal guides may quote: **Done** → **Close** or **Sign in again**, **OK** (confirm sign-in) → **Sign in again**, **Create** (user) → **Add**, **Check** → **Check connection**, **Check JSON** or **Check import**.
- **Ctrl+K** (⌘K on a Mac) opens the new [Go to window](features.md#go-to-window) on every screen, a dashboard's view too. In a dashboard's view **F** goes to the dashboards list.
- **Force delete** of a pod is refused by the server (409) unless the pod is Terminating, whatever the caller sends; before, any pod could be force deleted. Cluster View's force checkbox is gone: the window offers Delete, Evict and, for a Terminating pod whose termination grace time has passed, Force delete. A client of `DELETE …/pods/{name}?force=true` must expect the 409. A delete that names `created=<unix seconds>` touches only the pod of that creation time.
- **Evict** (`POST /api/v1/namespaces/{namespace}/pods/{name}/evict`, the key `resource.pod.delete`) needs `create` on `pods/eviction` for the person in the cluster; see [Cluster requirements](cluster-requirements.md#1-permissions-rbac--every-target-cluster). A cluster that does not allow it shuts only the Evict choice.
- The cluster list (`GET /api/v1/clusters`) of a person who may not register, update or list clusters no longer carries `prometheus_service`, `log_search_service` and `trace_store_service`.
- The Pods list takes several namespaces (`namespaces=`, at most 20; the screens' `?namespace=a,b`) and `state=`, and its server answers 403 naming the namespaces refused. The App map's zones read the node list ([Cluster requirements](cluster-requirements.md#22-app-map-zones-and-nodes)).
- Logs: the pod log routes take `since_seconds` and `timestamps`, and the workload route `GET /api/v1/namespaces/{namespace}/workloads/{kind}/{name}/logs/stream` is new. With `streams.enabled` the gateway sends it to the stream server with the other log streams; a gateway of your own in front must pass it the way it passes `logs/stream` of a pod.
- The gateway now compresses (gzip) the console's files and the answers of the dashboards module's reads under `/api/v1/obs/`, when they are 1 KiB or more and HTML, JSON, JavaScript, CSS or SVG. Answers of auth, session and AI are not compressed. 0.8.5 compressed none. No value turns it on or off.

### 1.9 A metrics or log store that several clusters read

From 0.9.0, a metrics or log store at one address (and tenant) that two or more registered clusters read is read only for a cluster that has its own cluster label value there. 0.8.5 read it without one, so each cluster saw every cluster's series. A cluster with no value now gets a 409 on every read of that store and a red Prometheus or log store row in Check, with the dashboards module on or off. Two windows are the exception and answer 200: Optimization takes usage from metrics-server, and Storage shows its list as it is and leaves the usage out. Both say that the metrics store is not read.

- **Check before the upgrade.** For each cluster, see which address it reads: its own, or the install's `features.prometheus.url` and `features.logSearch.url`. Every cluster listed in `features.logSearch.clusters` counts as a reader of the install's log store. Where two read one address, each needs a value.
- **Metrics.** Set **Cluster label value** in Admin → Clusters → Edit for each of those clusters. No chart value sets it per cluster; `features.prometheus.clusterLabel` names the label. 0.8.5 has the same field, so you can set it before the upgrade.
- **Logs.** For the install's store, give every cluster a value in `features.logSearch.clusters` and keep `features.logSearch.labels.cluster` set to the label's name. For a store of a cluster's own, set the log store's cluster label value in Admin → Clusters → Edit.
- A store that tells clusters apart by credentials and has no cluster label in its series needs an address of its own for each cluster ([Metrics and log stores that several clusters read](operations.md#metrics-and-log-stores-that-several-clusters-read)).

### 1.10 A metrics Service registered with a cluster value or a tenant

- A query through the cluster's API server carries neither, and 0.8.5 left them out without saying so. From this release a save that names the Service itself together with a cluster value or a tenant is a 400.
- A registration already stored is read as before, the values still left out. A dashboard's or the AI's query answer now carries a warning saying so, and Admin → Clusters → Check shows the Prometheus row in yellow.
- A person whose grant on that cluster is limited to namespaces is not given these metrics: a series of a namespace of the same name in another cluster would pass for theirs. The Optimization table takes its usage from metrics-server instead (one instant sample), and the Storage window shows no PVC usage; both say why. A dashboard's query is a 409 with `modules.dashboards.queryPool.namespaceScope` on; with it off it is refused with a 403 as before.
- To find the clusters, before or after the upgrade, run on Kubeast's database: `SELECT id FROM clusters WHERE COALESCE(prometheus_url,'') = '' AND COALESCE(prometheus_service,'') <> '' AND (COALESCE(prometheus_cluster_label,'') <> '' OR COALESCE(prometheus_tenant,'') <> '');`. A store added by name (after the upgrade) cannot be saved with them.
- The same holds for a cluster that names no store of its own, holds a cluster value or a tenant, and is read through the install's `features.prometheus.service` or a discovered Service (with no `features.prometheus.url`). Saving such a registration is not refused. The query above does not list these; they are the rows where both `prometheus_url` and `prometheus_service` are empty and one of the two values is set.
- To fix one, name the store by its URL, which applies the values, or clear the cluster value and the tenant if the Service holds that cluster's series only.

### 1.11 What an AI model's audit row keeps

- Since 0.8.5 a row of a model setting (create, update, delete, connection test, model list) keeps `api_key_env` and `api_key_secret_key` only when the value is a name ai-service takes as a key variable, and says only that `api_key_secret_name` is set. From 0.9.0 it also keeps `base_url` without its user part, query and fragment, and does not keep a name, model, provider or header name that holds a key of a published shape. This holds for the controller's `ai.model_config.sync` rows and the config names of `ai.model.fallback` rows too ([audit log plan](audit-log-plan.md)).
- Rows written before the upgrade are not changed, nor is what they were copied to (the service log, an export). If a key itself was ever typed where a variable or secret name goes, or into an address, replace that key with a new one.

## 2. Turning the module on

```yaml
modules:
  dashboards:
    enabled: true
```

Upgrade with `--reset-then-reuse-values` and these values. Set back to `false`, the chart takes the module's objects away again; the dashboards stay in the database ([4](#4-turning-the-module-off)).

### 2.1 What the chart adds

| Object | What it is |
| --- | --- |
| Deployment and Service `dashboards-service` | `modules.dashboards.replicas` pods (1) on port 8010, image `images.dashboardsService` at the release's tag, `resources.dashboardsService` (50m and 64Mi requested, a 256Mi limit); 2 or more gets a PodDisruptionBudget with `pdb.enabled` |
| Deployment and Service `k8s-service-query` | The query pool: k8s-service's image as `SERVER_ROLE=query`, `modules.dashboards.queryPool.replicas` pods (1) with `.resources` (100m and 128Mi requested, a 512Mi limit), a PodDisruptionBudget from 2 pods with `pdb.enabled`, an HPA with `.autoscaling.enabled`. It holds k8s-service's service account and its Prometheus and log store credentials, and no service token. `queryPool.enabled: false` leaves it out, and the Service then selects k8s-service's pods |
| Gateway locations | `/api/v1/dashboards` to dashboards-service, and twenty exact paths under `/api/v1/obs/` (`prometheus/status`, `query`, `query_range`, `query_exemplars`, `labels`, `metrics`, `logsearch/status`, `query`, `logql`, `labels`, `estimate`, `traces/search`, `metrics`, `trace`, and `profiles/status`, `types`, `labels`, `render`, `series`, `top`) to the query pool as `/api/v1/…`; any other path under `/api/v1/obs/` is the gateway's JSON 404 |
| ConfigMap | `MODULES_ON` names `dashboards`, and with `ai.enabled` `MODULE_AI_TOOLS` holds the module's thirteen AI tools. Its checksum changes, so the pods that read it roll once |
| Metrics | Both Services carry `kubeast.io/metrics: "true"`, so the chart's ServiceMonitor scrapes them ([Metrics](metrics.md)) |

The floating chat on a screen and the MCP server are offered the module's read tools (`dashboards_search`, `dashboards_get`, `dashboards_signal_links`, `dashboards_versions`, `dashboards_version_get`, `dashboards_panel_query`, `dashboards_panel_state`, `dashboards_analysis`, and `dashboards_profiles` where the cluster has a profile store), as the caller's token allows them; the writes stay in the chat and alert investigations get none of them. The module's screens tell the floating chat the panels' queries, and the editor, history, import and unreadable-dashboard screens tell it what they show.

### 2.2 NetworkPolicies

With `networkPolicy.enabled` the chart adds policies beside those of 0.8.5, which do not change (policies add up):

- **dashboards-service**: in from the gateway on 8010; out to auth-service on 8004 and to the chart's PostgreSQL. The other ends: the gateway out to it, auth-service and PostgreSQL in from it. With `ai.enabled`, ai-service out to the gateway on 8000, since the module's AI tools call its routes there.
- **k8s-service-query**: in from the gateway on 8002; out to the database, Redis, auth-service on 8004, dashboards-service on 8010 (while `logReadsPerMinute` or `logAuditWindowMinutes` is above 0, both by default), the API servers on 443 and 6443 (and `networkPolicy.apiserverCIDR`), and the metrics and log stores of `features.prometheus.egressCIDRs` and `features.logSearch.egressCIDRs`, as k8s-service. The other ends: the gateway out to it, auth-service, PostgreSQL, Redis and dashboards-service in from it.
- With `metrics.networkPolicy.from`, those scrapers in to both on their ports.

### 2.3 Database connections

The module's pools count in the chart's connection check (`kubeast.dbConnections`), each pod with one more while a rollout surges:

| Pool | Default | Counted |
| --- | --- | --- |
| `postgresql.pool.dashboardsService.maxConns` | 5 | (`modules.dashboards.replicas` + 1) × 5 = 10 with its one pod |
| `postgresql.pool.k8sServiceQuery.maxConns` | 3 | (pods + 1) × 3 = 6 with one pod; with autoscaling, its `maxReplicas` |

- One pod of each other service and the module: 172, within the default `postgresql.maxConnections` of 300.
- Three pods of auth-service, session-service, k8s-service and ai-service and the module: 306, so the render stops with `Raise postgresql.maxConnections to 306 or more`. With `modules.dashboards.replicas: 3` the sum is 316, and 322 with the query pool at 3 pods too. Raise it, lower the pools or the pod counts, or use a database that takes more connections ([Running more than one replica](high-availability.md)).
- For an external database, NOTES prints the sum to compare with its `max_connections`.

### 2.4 Values to look at

| Value | Default | What it decides |
| --- | --- | --- |
| `modules.dashboards.replicas` | 1 | dashboards-service's pods; 2 or more gets a PodDisruptionBudget with `pdb.enabled` |
| `modules.dashboards.versions.keep`, `.maxAgeDays` | 50, 30 | The versions each dashboard keeps |
| `modules.dashboards.queryPool.enabled`, `.replicas`, `.resources`, `.autoscaling` | true, 1, as above, off | The query pool's pods |
| `modules.dashboards.queryPool.perPersonPerMinute` | 240 | Prometheus reads a person may make a minute on each pool pod |
| `modules.dashboards.queryPool.logReadsPerMinute`, `.logAuditWindowMinutes` | 60, 5 | A log read for a dashboard: its minute, and one audit row a window for a person's same read |
| `modules.dashboards.queryPool.namespaceScope`, `features.prometheus.namespaceLabel`, `features.prometheus.exportedNamespaceLabel` | false, namespace, "" | Whether a grant limited to namespaces reads its namespaces on the pool. Read [Cluster requirements](cluster-requirements.md#namespace-labels-the-dashboards-query-pool-with-namespacescope) before turning it on |
| `modules.dashboards.signalLinks` | mode "off" | The links of a logs panel's lines to their trace and pod, of a span to its logs, metrics and pod, and of a pod to its service's traces |
| `modules.dashboards.trash.keepDays` | 30 | Days a deleted dashboard stays in the trash before the service removes it for good |
| `modules.dashboards.grafanaCom.enabled`, `.egressCIDRs` | false, [] | Import by a grafana.com number: one fixed host, read when a person imports. With `networkPolicy.enabled` and the switch on, the render stops without `egressCIDRs` (the addresses of grafana.com) |
| `modules.dashboards.temporary.enabled`, `.maxHours` | false, 168 | Dashboards that end by themselves, and the longest time a new one may be given |
| `modules.dashboards.aiFeedback.keepDays` | 90 | Days the Good and Not good marks on the AI help's answers are kept |
| `features.profileStore.*` | off | A Pyroscope profile store for the Profiles screen and `dashboards_profiles`; `url` and `clusters` are set together or both left empty ([Configuration](configuration.md#stages-of-new-values)) |
| `auth.oidc.teamSync.enabled`, `.prefix`, `.mapping`, `.maxGroups` | false, "", [], 200 | A sign-in makes the person's groups their Teams. Off, nothing is read or written. With `googleGroups`, set `prefix` or `mapping`: empty takes every group an employee made |

[Configuration](configuration.md#stages-of-new-values) has each value's stage and what has been checked of it.

### 2.5 Before you turn it on

- **Images**: an install whose nodes pull through a mirror or an allow list adds `ghcr.io/junginho0901/kubeast-dashboards-service` at the release's tag. The query pool runs k8s-service's image.
- **Roles**: a custom role that should see dashboards needs `resource.dashboard.read` on the clusters, one that should change them `resource.dashboard.write`, and for the AI tools the `ai.tool.dashboards_*` keys ([Dashboards](dashboards.md#permissions)).
- **Docker Compose** runs no part of the module.

## 3. The upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.0 \
  -n kubeast --reset-then-reuse-values
```

- auth-service applies migrations 00044 to 00061 at boot (00043 is already there from 0.8.4 on; from 0.8.3 it is applied too), or the migration Job does with `migrations.mode: job`. 00044 adds `dash_dashboards` and `dash_versions` and changes no other table. auth-service, session-service, k8s-service and ai-service wait for schema 61, and dashboards-service too when the module is on.
- **The migrations after 00046.** Each has a Down and creates what it adds only where it is not there. 00047 `dash_library_panels` and `dash_library_panel_uses`; 00048 `dash_annotations`; 00049 lets `cluster_stores` hold the signals `metrics` and `profiles`; 00050 `dash_saved_views`; 00051 `dash_stars` and `dash_recent_views`; 00052 the visibility `team` of `dash_dashboards` and `dash_dashboard_teams`; 00053 `dash_playlists` and `dash_playlist_items`; 00054 the column `dash_dashboards.expires_at`; 00055 `dash_ai_feedback`; 00056 the two values `write_transform` and `explain_transform` in the `task` check of `dash_ai_feedback`; 00057 `cluster_register_codes`, the one-time codes of the command-line cluster registration (empty until `auth.clusterRegisterCodes.enabled` is on); 00058 the column `receives` of that table, how many kubeconfigs a code has taken; 00059 the column `label_names` of `clusters`, empty until a cluster's names are set; 00060 an index on the uid of an imported dashboard; 00061 the column `display_mark` of `clusters`, empty until a cluster is given a colour and a label. Team sync is 00043, which 0.8.4 carries too: the column `organizations.external_id`, a unique index on it for the `oidc_team` type, and `auth_user_teams`. Of these, 00043, 00049, 00059 and 00061 change tables of the core: 00043 `organizations`, 00049 the checks of `cluster_stores` and a default `metrics` row for each cluster that names a Prometheus, 00059 and 00061 a column of `clusters`. Nothing reads the rows and the column of 00043 until `auth.oidc.teamSync.enabled` is on.
- **Numbers.** 00039 to 00043 are 0.8.4's migrations and 0.9.0 numbers its own from 00044 on, with no gap and none reused (00001 to 00061 follow one another). A database that 0.8.5 left at schema 43 goes on with 00044; the file 00043 is the same in both releases.
- **Cluster stores** (00046). A cluster may have several stores of each signal (00049 adds metrics and profiles), one of them the default of its signal (`cluster_stores`, at most 5 a signal; `GET`, `POST` `/api/v1/clusters/{id}/stores`, `PATCH`, `DELETE` `…/stores/{signal}/{name}`). The log store and the trace store a cluster names today become its default stores, named `default`, with the same Secret. The old columns of `clusters` stay, and every change of a default store writes them too (and the old `PATCH /api/v1/clusters/{id}` fields write the default store), so nothing that sends those fields changes. A trace value with no kind prefix, with nothing after it or with two is not moved, as 0.8.5 ignores it; the migration says which cluster in a warning. k8s-service reads the stores, Admin > Clusters > Stores edits them, and a query's `source` picks one; the console's own graphs read the default store.
- **messages index** (00045). The migration builds an index on messages (session_id, created_at DESC, id DESC) with CREATE INDEX CONCURRENTLY, so chats are saved while it runs, and drops idx_messages_session_id, which the new index covers. A chat's last 100 messages and its pages are then read in order instead of every message of the chat being read and sorted (in the test, 100 rows instead of 5,000 for a chat of 5,000 messages). On 105,000 messages it took 133 ms. A build cut short (a Job past its deadline, a pod restarted) leaves an invalid index, which the next run drops and builds again.
- A very large messages table should migrate in job mode (`migrations.mode: job`, as [High availability](high-availability.md#before-you-start) says for a large database): in startup mode auth-service's startup probe gives the migration 180 s before the pod restarts, and the Job's `activeDeadlineSeconds` is 600. A build the deadline cuts is built again by the next upgrade.
- `helm upgrade` without `--wait` ends before the pods are ready. A migration that fails leaves the new pods of the services that wait for it beside their old pods, and shows in those pods and in auth-service's log; with `migrations.mode: job` the Job fails and none of the services change.
- With the module off, each Kubeast Deployment rolls one pod at a time for its new image. With it on, the dashboards-service and k8s-service-query pods start, the pods that read the ConfigMap roll once more for its new lines, and the gateway's pods for their new locations.
- `--reuse-values` stops with a hint, as before.
- Rehearsed on kind on 2026-12-24, from 0.8.5 to builds of 0.9.0's code from before its release, starting with the module off: the default values, `secrets.existingSecret` (also with one more key of the install's own in it), an external database through PgBouncer, `ai.enabled: false` and three replicas passed. With the default values and with three replicas the module was then turned on and off again.
- On Kubernetes 1.29.14 the upgrade passed with the values that version needs; with the default values it stops at the render there.

### 3.1 Signing in while the Deployments roll

A person whose permissions do not fit the 3,800 bytes a browser keeps of the sign-in cookie gets a token that holds none of them (the claim `gl`), and every service reads them from auth-service. The services of 0.8.4 and 0.8.5 already read this claim, so an upgrade from 0.8.5 refuses nobody for it, and what follows is only for an upgrade straight from 0.8.3 or earlier. There a service that does not yet know the claim — a pod not yet replaced by the upgrade — sees such a token with no permissions and answers 403 for it.

- **Who.** A person whose permissions, written as 0.9.0 writes them, pass 3,800 bytes with the chart's 4096-bit signing key and UUID cluster names. That includes people who signed in with a full token under 0.8.3, whose Read list was shorter: keys were added to it since, nine `ai.tool.dashboards_*` keys of 0.9.0 among them, so Read on two clusters passes the size. The token is made when the person signs in or refreshes, which is every few minutes. The token an API key is exchanged for and the access token of an OAuth (MCP) grant are the same: with a Read ceiling they carry the mark from the first cluster, so one made during the upgrade gets 403 from a service not yet replaced. One made before the upgrade has all its permissions in it and goes on working.
- **Until when.** Until every Deployment of the release has rolled; each rolls on its own, so the person gets 403 from a service only while that service still has an old pod. Signing in again does not change it.
- **What to do.** Wait for the rollout (`kubectl rollout status` of each Deployment). Nothing else is needed, and nobody has to sign in again once it ends. A token made before the upgrade, with all its permissions in it, goes on working.

## 4. Turning the module off

- Set `modules.dashboards.enabled: false` and upgrade. The chart takes away dashboards-service, the query pool, their Services, NetworkPolicies and gateway locations, and the module's lines of the ConfigMap; the pods that read the ConfigMap and the gateway's pods roll once.
- The screens stop showing the module once `GET /api/v1/cluster/features` no longer names it, and the AI is no longer offered its tools.
- The rows of the `dash_` tables stay, and so do the module's audit rows. Turned on again, the module serves them as they were.

## 5. Rolling back to 0.8.5

**First, the custom roles.** 0.8.5 does not know the dashboards keys, and a save of a custom role that holds one is a 400 `Unknown permissions`, the role screen sending back every key the role has, the description alone changed too. Before you roll back, take these seventeen keys out of each custom role (the built-in roles are written again by 0.8.5): `resource.dashboard.read`, `resource.dashboard.write`, `ai.tool.dashboards_search`, `ai.tool.dashboards_get`, `ai.tool.dashboards_signal_links`, `ai.tool.dashboards_versions`, `ai.tool.dashboards_version_get`, `ai.tool.dashboards_panel_query`, `ai.tool.dashboards_create`, `ai.tool.dashboards_patch`, `ai.tool.dashboards_import_grafana`, `ai.tool.dashboards_restore`, `ai.tool.dashboards_assist`, `ai.tool.dashboards_analysis`, `ai.tool.dashboards_profiles`, `ai.tool.dashboards_panel_state` and `ai.tool.dashboards_guided`. The catalog lists them with the module off too, so "select all" holds them. The key `resource.pod.debug` is unknown to 0.8.5 in the same way: take it out of a custom role that holds it before the rollback.

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.5
helm rollback kubeast <revision> -n kubeast
```

- **Database**: `helm rollback` runs no Down migration, so the tables, the columns and the messages index stay. The 0.8.5 services wait for schema 43 or later, which schema 61 meets, and none of them reads the module's tables. 0.8.5 reads each cluster's default metrics, log and trace store from the old columns, which 0.9.0 keeps equal to the default stores, so they are read as before; a store that is not a default is not seen by 0.8.5, and a change of the old columns made while 0.8.5 runs is carried into `cluster_stores` when 0.9.0 comes back: auth-service reads the old columns when it starts, once more five minutes later (for an edit a 0.8.5 pod answered during the rollout), and again at the start of each change of a cluster's stores, and sets a default store that differs from them to what they hold (the cluster gets a new config version; the old columns win over the default store). A backup taken before the upgrade is restored as [Database: TLS, backup and restore](database-backup-restore.md#restoring) says; migration 00044 creates the tables only where they are not there. The column `organizations.external_id` of 00043, its index, the teams that team sync made (type `oidc_team`) and `auth_user_teams` stay. 0.8.5 lists, creates and checks teams of type `team` only, so it neither reads nor changes the `oidc_team` rows and the new column, and its sign-ins change no membership; 0.9.0 brings a person's teams up to date at their next OIDC sign-in.
- **PostgreSQL**: with the chart's own database, the image goes back to 0.8.5's (`postgres:18.7-alpine3.24`), so its pod restarts once and requests that need the database fail until it is ready. An external database is not touched, and an `images.postgres` already set in the 0.8.5 revision keeps that image.
- **The module**: the revision of 0.8.5 has its own values. Where they turn the module off, the rollback takes away dashboards-service and the query pool and their routes, and the dashboards stay in the database for an upgrade back. Where they turn it on, 0.8.5 names it in `MODULES_ON` and runs nothing for it.
- **Roles**: auth-service of 0.8.5 writes the built-in roles' keys of 0.8.5 again when it starts, so Read and Write lose the module's keys.
- **Secrets left in Kubeast's namespace**: 0.8.5 knows neither register codes nor more than one store. A kubeconfig a command-line tool sent that was not yet registered stays in a Secret named `cluster-register-code-<id>-<suffix>` (only with `auth.clusterRegisterCodes.enabled`; 0.9.0 deletes it after the code expires, when you upgrade again, or you delete it by hand — find it with `kubectl get secret -n <namespace> -o name | grep cluster-register-code-`). A store that was the default once keeps the name without `--<name>` (`cluster-prometheus-<cluster>` and the like) and stays too when another store was the default at the deletion. Deleting a cluster in 0.8.5 removes the Secrets of its default metrics, log and trace stores only: the Secrets of its other stores (`cluster-prometheus-<cluster>--<name>`, `cluster-logsearch-<cluster>--<name>`, `cluster-tracestore-<cluster>--<name>`, `cluster-profilestore-<cluster>--<name>`) stay until you delete them.
- **Saved searches**: 0.9.0 keeps Advanced Search's saved searches in the browser under the person's id and removes the old entry, so 0.8.5 shows an empty list. Upgrade again and they are back.
- **The instant query**: k8s-service of 0.8.5 leaves `time` out again.
- **Label names of a cluster**: 0.8.5 does not know the column, so after a rollback every cluster reads the install's names, without an error. A cluster whose collector uses other names then reads fewer lines, spans or series until you upgrade again; the saved names stay in the database.
- Rehearsed once on kind (2026-12-24), with the default values and the module turned on in 0.9.0: `helm rollback` to 0.8.5 and the upgrade back. Every check passed but one: an auth-service pod of 0.8.5 restarted once right after it started and then ran; why is not known. On 2026-12-25 the same was done with `streams.enabled: true` and, on another install, with `secrets.existingSecret`: the data came back, and requests failed only in the 11 to 13 seconds PostgreSQL was restarting. On 2026-12-26 it was done with both at once, an external PostgreSQL over TLS and two pods of the services that take more than one: every check passed, and no signed-in request, sent once a second, failed during the three changes.
