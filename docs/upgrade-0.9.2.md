**English** | [한국어](ko/upgrade-0.9.2.md)

# Upgrading from 0.9.x to 0.9.2

## In short

**Every install**

1. Back up the database, then upgrade ([Upgrade](#upgrade)). Database migrations 00062 to 00068 run by themselves (schema 61 to 68).
2. If you registered clusters other than the one Kubeast is installed in, apply the target cluster RBAC to each of them again ([why](#service-knowledge-and-slo-resources-alpha)). Without it only the SLO resources of those clusters are not read; everything else works as before.
3. Reload screens left open over the upgrade.

**Only if it applies to you**

| If you | Then |
|---|---|
| come from 0.9.0 | read [what 0.9.1 changed](upgrade-0.9.1.md#2-what-behaves-differently) and do [its four checks](upgrade-0.9.1.md#3-after-you-upgrade) |
| have a Helm hook that runs for more than 5 minutes | raise `features.helmReleases.hookTimeout` ([Helm hooks](#helm-hooks-have-a-time-limit)) |
| have a custom role copied from Write | add `resource.alertrule.write` to it ([Roles](#roles-copied-from-write)) |
| have scripts that change a store or model address, replace a kubeconfig, save Helm values or shared dashboards, or read the status code | [addresses](#a-new-store-or-model-address-asks-for-the-credentials-again), [kubeconfig](#replacing-a-kubeconfig-can-ask-first), [Helm values](#saving-helm-values-can-ask-first), [502](#a-clusters-refusal-of-the-credential-is-a-502), [shared dashboards and other answers](#other-answers-and-behaviour-that-change) |
| use MCP clients | [AI and MCP](#ai-and-mcp) |
| have custom roles with AI tool permissions, MCP clients that name tools, or your own rule cards | [AI tool names](#ai-tool-names) |
| give people access limited to namespaces | [AI and MCP](#ai-and-mcp) |
| count audit rows in a collector | a Helm write is now two rows ([Audit rows](#helm-writes-leave-two-audit-rows)) |
| send audit rows out by webhook or email to an address that is link-local or a cloud metadata address, or through a proxy on one | give it another address ([Other answers](#other-answers-and-behaviour-that-change)) |
| have people who read ConfigMaps without `resource.configmap.edit` (included in `resource.*.edit`) or `resource.secret.reveal` | [ConfigMap values](#configmap-values-are-partly-hidden) |
| have a custom role with `resource.objects.read` and no `resource.*.read` | [Custom resource API](#custom-resource-api) |
| have a release whose chart schema refers to an address or another file | [Chart schema](#a-chart-schema-that-refers-outside-itself) |
| have a store with authentication or a tenant behind a redirect | [Store redirects](#store-redirects-with-authentication-or-a-tenant) |
| have a metrics store that several clusters share | add the cluster label to rules without it ([Rules on a shared metrics store](#rules-on-a-shared-metrics-store)) |
| have a metrics store scraped less often than every 15 seconds | set **Scrape interval** (Admin → Clusters, or `features.prometheus.scrapeInterval`) |

**Nothing to do**

- No chart value is removed or renamed.
- New features that have a switch are off until you turn them on: `serviceKnowledge.enabled`, `ai.serviceKnowledge` and `modules.dashboards.provisioning` are off, and `alerting.mode` stays `a`. New screens without a switch show after the upgrade, such as Infra Map (beta), the Dock and, with two or more clusters, Fleet.

## Upgrade

Back up the database first ([Database backup and restore](database-backup-restore.md)): the schema goes from 61 to 68.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.2 \
  -n kubeast --reset-then-reuse-values
```

With Docker Compose, upgrade with `./install-docker.sh --port <your port>` from the `v0.9.2` checkout. If you run `docker compose up -d` yourself, run `docker compose restart gateway` after it.

From 0.8.5 or earlier, upgrade to 0.9.0 first ([Upgrading from 0.8.5 to 0.9.0](upgrade-0.9.0.md)).

## Service knowledge and SLO resources (alpha)

- `serviceKnowledge.enabled` is off by default. Turned on, `GET /api/v1/cluster/service-context` answers the owner, tier, lifecycle, runbook and SLO a workload declares in the annotations (else labels) `service.kubeast.io/owner`, `/tier`, `/lifecycle`, `/runbook` and `/slo`; `serviceKnowledge.keys` renames them. A workload's and a pod's window then show them under "Service context", and show no such section where nothing is declared, unless the SLO resources could not be read: then it says so.
- **Re-apply the target cluster RBAC.** `kubeast:cluster-reader` now gives `get`, `list` and `watch` on Sloth's `prometheusservicelevels` and Pyrra's `servicelevelobjectives`, with the switch off too. The chart applies it to the cluster it is installed in; for every other cluster follow [Cluster requirements §1](cluster-requirements.md#1-permissions-rbac--every-target-cluster).
- `ai.serviceKnowledge` is off by default and needs `serviceKnowledge.enabled` (the render stops without it). Turned on, the AI's describe of a workload or a pod starts with one marked line of those facts and the SLOs, read as the caller (MCP clients and the floating chat use the same tool), so text the authors of the object and of its SLO resources wrote reaches the model.
- A Sloth or Pyrra resource is joined to a workload only from the workload's own namespace ([§24](cluster-requirements.md#24-service-knowledge-slo-resources-alpha)).
- The annotations of a deploy module's Score file are not copied onto the objects it makes; set them with a patches entry (`metadata.annotations....`).

## Investigation reports keep the service context (alpha)

- With `serviceKnowledge.enabled` and `features.alertInvestigation` on, an alert investigation reads the owner, tier, lifecycle and runbook of the alerted object when it starts and keeps them for the report window ([AI alerts](ai-alerts.md)). They are the object author's text, and they stay on the investigation after the annotation is removed or the switch turned off, until `retention.investigationDays` deletes the row. Whoever can open the report sees them.
- The read is made as `kubeast:investigator` with the rights it already has: no RBAC change.
- **Database:** migration 00065 adds the nullable column `alert_investigations.service_context`; it is empty for every earlier investigation and for every install with the switch off. A rollback to 0.9.x (`helm rollback`) runs no Down migration: the column stays, 0.9.x waits for schema 61 or later and does not read it.

## Dashboards from files

`modules.dashboards.provisioning` ([Dashboards](dashboards.md#dashboards-from-files)) is off after an upgrade, and nothing changes until it is turned on. The new permission `admin.dashboards.provisioning` is given to no role, but a role that already holds `admin.*` (or `*`) holds it from the upgrade on. Rolled back to 0.9.x, the dashboards made from files stay as ordinary ones that can be changed or deleted; after upgrading again, a scan writes the files over those changes and brings a deleted one back.

## Rules on a shared metrics store

On a metrics store that several clusters share, a rule without the cluster label no longer shows its expression or annotations: the Rules tab, coverage and the AI say how many there are, and one that alerts for this cluster is listed by name and state. Add the cluster label to a rule to see it again. With `alerting.mode: b`, where a cluster's alert rules are written is kept in a new table, which 0.9.x does not read.

## Helm hooks have a time limit

- **A hook that ran for more than 5 minutes now fails.** A value change, rollback, uninstall or test in Kubeast waits `features.helmReleases.hookTimeout` (default `5m`) for each hook run, and for each delete of a hook before or after it, as `helm --timeout` does. Before, there was no limit, so a long database migration hook could succeed. Raise the value if you have one.
- The limit is for each wait, not for the whole action. The screen stops waiting after 55 seconds and says that the action may still be running; the server goes on with it.
- A rollback that fails leaves its revision `failed` instead of `pending-rollback`. If the server stops in the middle of a rollback, the release stays `pending-rollback`; roll back once more.

## Saving Helm values can ask first

- `PUT .../values` now answers 409 `removes_resources` when the save would delete resources that the stored chart and values do not render; send `confirmRemoved` with the list of resources it answered (or that the preview's `removes` holds) to delete them. A save that would delete one that is not in the list is refused again. Reload a screen left open over the upgrade.

## A chart schema that refers outside itself

- **The values of such a release can no longer be changed from the console.** When the chart's `values.schema.json` has a `$ref` to an `http`, `https` or `file` address, or to another file such as `defs.json`, the preview and the save are a 400 that starts `values don't meet the specifications of the schema(s)` and names `external schema $ref resolution is not supported`. Your values are not what is wrong. A `$ref` within the same file (`#/...`) is read as before. A release with subcharts is refused with other words, as before (`the values of a release with subcharts cannot be changed here`).
- When there is a version of the chart whose schema holds what it refers to (`#/$defs/...`), upgrade the release to it. A release without subcharts can then be changed from the console again.
- While there is no such chart, take all the current values with `helm get values <release> -n <namespace> -o yaml > values.yaml`, edit them and run `helm upgrade <release> <chart> --version <installed version> -n <namespace> -f values.yaml`. If Helm refuses it with the same message and you trust the chart, add `--skip-schema-validation` for that one run. It turns off every schema check of the chart and its subcharts, not only the outside reference, so look with `--dry-run=server` first.

## ConfigMap values are partly hidden

From 0.9.2 a user who holds neither `resource.configmap.edit` (included in `resource.*.edit`) nor `resource.secret.reveal` reads ConfigMaps with some values hidden: Alertmanager credentials, URL passwords and long tokens in a web address's user name, Slack, Discord and Logic Apps webhook addresses and Secret values written inside ([Features](features.md)). Other secrets in a ConfigMap, such as `DB_PASSWORD: …`, are still shown. With the built-in roles this is Read. There is no switch: give a role that needs the whole value `resource.secret.reveal`.

## A new store or model address asks for the credentials again

- **A script that changes only an address can now get a 400.** `PATCH /api/v1/clusters/{id}` (`prometheus_url`, `log_search_url`, `trace_store_url`) and `PATCH /api/v1/clusters/{id}/stores/{signal}/{name}` (`url`) refuse an address at another scheme, host or port while credentials are stored and the request names none. Send the credentials with the new address (`prometheus_auth`, `log_search_auth`, `trace_store_auth` or `auth`), or `{"type":"none"}` to remove them. A URL that was empty, or a store named by its Service, counts as another address. A change of the path only keeps them.
- **The same holds for a model's extra headers.** `PATCH /api/v1/ai/model-configs/{id}` that changes the provider, or the scheme, host or port of `base_url`, is a 400 while the model has stored extra headers, unless it sends their values again (not `***`) or `"extra_headers": {}`.
- Emptying **Base URL** in a model's edit window now removes the stored address.

## Store redirects with authentication or a tenant

A metrics, log, trace, profile or alert store that has authentication or a tenant set, and answers with a redirect elsewhere, stops answering; its screens say the store's redirect was not followed. This is a redirect to another port (other than 80 to 443 from http to https), or from https to http, and, for a store set in chart values, to another host or subdomain. Set the store's URL to the address it answers on: in Admin → Clusters for a registered store, or in chart values (`features.*.url`). A store with neither is followed as before. See [Cluster requirements](cluster-requirements.md).

## Replacing a kubeconfig can ask first

- **A script that replaces a kubeconfig can now get a 409.** When Kubeast cannot compare the new cluster with the registered one, `PATCH /api/v1/clusters/{id}` answers 409 with `code: cluster_not_compared`. Check that it is the same cluster and send the request again with `accept_uncompared_kubeconfig: true`. A scheduled replacement is not asked about when the new credential may get the `kube-system` Namespace (the ClusterRole `kubeast-impersonator` grants it) and the registered cluster's UID is known; one accepted replacement by such a credential records it. Give that permission rather than always sending the field.

## Custom resource API

`/api/v1/custom-resources/{group}/{version}/{plural}` (list, describe, delete) serves the resources of groups that are not Kubernetes' own, as the cluster's discovery lists them. Other kinds answer 404 there and keep their own routes.

- **A custom role with `resource.objects.read` and no `resource.*.read` does not read PolicyReports or ClusterPolicyReports here either**, as on the Policy Reports screen. Give it `resource.*.read` to let it.

## Roles copied from Write

The built-in Write role has the new permission `resource.alertrule.write`. A custom role copied from Write does not get it. Until you add it, a holder of that role cannot grant Write: the request is refused with `cannot grant permissions you do not hold`.

## AI and MCP

- **An argument that a write tool does not define is now refused** (`takes no argument …`), in AI Chat before the approval card and in tool-server for MCP clients. Nothing is run. A client that sends extra arguments has to stop sending them. A value that cannot be used as written, two arguments that say the same thing and a namespace given for a cluster-wide kind are refused the same way.
- An approval card for a rollout undo that was made before the upgrade names no revision and does not run; ask for the undo again.
- **With access limited to namespaces, the AI and MCP tools answer of those namespaces** and their Namespace objects. Other objects that have no namespace are answered as `cannot be seen in this scope`.
- With tool-server's `TOOL_SERVER_KUBECTL_PROXY=false`, the kubectl tools refuse a caller whose access is limited to namespaces.
- MCP with an API key: when auth-service cannot check the key, the answer is `503` with `Retry-After`, not `401`.
- `metrics_query` with `since` alone now returns points over that window, unless the expression already looks back that far. For one value, put the period in the expression.

## AI tool names

The metrics and log tools are named for what they read. Their permissions are `ai.tool.<name>`.

| Old name | New name |
|---|---|
| `prometheus_query` | `metrics_query` |
| `prometheus_metrics` | `metrics_names` |
| `prometheus_labels` | `metrics_labels` |
| `prometheus_rules` | `metrics_rules` |
| `prometheus_targets` | `metrics_targets` |
| `loki_query` | `logs_query` |
| `loki_labels` | `logs_labels` |
| `loki_patterns` | `logs_patterns` |

- The built-in roles get the new permissions when the server starts. The old ones are taken out of every custom role when the server starts: pick the new ones in Admin → Roles. A role that held nothing but old ones is left with no permission, and a grant of it opens no cluster until you pick some. The auth-service logs the roles and the names it took from each.
- If a save of a custom role is refused with `Unknown permissions` and an old name, reload the page. If it is still refused, a Pod of the version before wrote the name back during the upgrade: restart the auth-service (`kubectl -n kubeast rollout restart deploy/auth-service`).
- MCP clients and your own rule cards (`ai.ruleCards.cards`) use the new names; an old name is not a tool.
- The `tool` of the metric `kubeast_ai_tool_calls_total` and of the audit rows `ai.tool.call` and `ai.mcp.call` is the new name from the upgrade on. Rows written before keep the old one, so change a query or an alert of yours that names a tool.
- Saved conversations are read as before.

## Helm writes leave two audit rows

A rollback, values change, uninstall or test now writes a row before it runs (`after.phase: started`, result `unknown`) and a row with the outcome after it. A collector or report that counts one row for each write counts two.

## Other answers and behaviour that change

- A read that names a log or trace store the cluster does not have is a `404`, or a `503` while the cluster's stores cannot be read. The install's store no longer answers it.
- A large answer of a log, trace, profile or metrics store can be a `503` that says to narrow the read, when k8s-service finds no memory for it within 10 seconds (`kubeast_store_read_refusals_total` counts them).
- On a cluster with very many events, an object's details answer without `events` and with the reason in `events_error` when its events cannot be read within 8 seconds, and a node's events (`GET /api/v1/nodes/{name}/events`) are then a `503`. A timeline answer made from a large list that was kept says when it was read in `summary.read_at`. Only a request with the new `late_ok=true` can get the list before it, with `summary.newer_not_ready`.
- Reads and custom resource routes answer `400` to a name Kubernetes cannot have.
- Saving a shared or team dashboard, or a shared library panel, is a `400` that names the field when it newly names a cluster the person saving may not read, or a store that the cluster does not have or the person may not read. Sharing it with more people checks every name in it.
- Cluster Hygiene: a count from lists that could not be read shows `N+` or "Not read" instead of 0. Sign-offs saved before 0.9.2 carry no such mark and keep their 0.
- A metrics tenant without the cluster's own Prometheus URL is refused with a `400` (the tenant was never sent). One saved before does not stop changes of other fields.
- A Namespace's description gives `null`, not 0, for a `resource_counts` kind that could not be listed (Secrets for the Read role).
- Changing the cluster's Prometheus address on the cluster form (`prometheus_url` in `PATCH /api/v1/clusters/{id}`) clears the scrape interval of that metrics store: set it again.
- An audit export by `webhook` or `email` (audit sink) refuses a link-local or cloud metadata address, a Service addressed by the bare name `metadata` and a proxy on a link-local address. No setting allows them: change the address. The auth-service log says `cloud metadata and link-local addresses are not allowed`; the rows wait and go out once the address is changed ([the list of addresses](audit-log-plan.md)).
- A dashboard for every cluster (`*`) whose cluster variable already had `multi: true` now lets several clusters be chosen, and opens on the clusters its saved value names.
- Dashboards already made from a template keep their old queries. Make them again from the Templates tab to get the changes.
- With cluster health checks off (`multicluster.healthcheckIntervalSec: 0`), a cluster reads "Unknown" instead of its last stored state.
- A rules or TSDB answer of a Prometheus in the cluster past 32 MiB, or an exemplar answer past 16 MiB, is now an error.
- Saving new store credentials answers 409 `store_address_changed` when the address changed meanwhile. Read the cluster again and save.
- With the dashboards module on, the menu shows **Alerts** also without the alert store and AI alert investigation, to anyone whose access is not limited to namespaces (with `alerting.mode: b` it also takes `resource.pod.read`).

## A cluster's refusal of the credential is a 502

- **A script that reads the status sees a different one.** When a registered cluster's API server refuses the credential Kubeast holds, the API answers `502` with `code: cluster_credentials_refused` and the cluster's id, where it answered `401`. A `401` now means the console's own sign-in. `GET /api/v1/cluster/cost/status` answers the same `502` where it answered `200` with `check_failed`. So does the Cluster Hygiene report, `GET /api/v1/cluster/hygiene` and its CSV and JSON downloads, which was a `200` with every list unread; a sign-off of such a cluster is refused with it and not stored. `GET /api/v1/cluster/cost` answered `502` before and now carries the `code`.

## Rolling back to 0.9.x

```bash
helm history kubeast -n kubeast                        # the revision before the upgrade
helm rollback kubeast <revision> -n kubeast
```

With `alerting.mode: c`, turn the engine off before you roll back, in the order of [Turning the engine on and off](configuration.md#alerting-mode-alertingmode): disable the rules and wait until their resolutions have gone out. Rolled back with the engine on, its firing alerts stay `firing` in the alert inbox, with nothing left to resolve them.

Answers made on 0.9.2 stay in saved conversations. On 0.9.x, a graph of an answer that read with `metrics_query` or `logs_query` has no **Save as panel** under it, and such a read that is not a graph has no table or log card. Point the MCP clients that you moved to the [new tool names](#ai-tool-names) back to the old ones: 0.9.x answers a new name with `unknown tool`.

With Docker Compose, check out the tag you are going back to (`v0.9.1` or `v0.9.0`) and run `./install-docker.sh --port <your port>`. If you run `docker compose up -d` yourself, run `docker compose restart gateway` after it.

0.9.x does not know the permissions this release adds: `admin.dashboards.provisioning`, the alert engine's `resource.alertrule.write`, `resource.alertreceiver.write` and `admin.alerting.manage`, and the eight new `ai.tool.` names under [AI tool names](#ai-tool-names). A save of a custom role that holds one of them is a 400 `Unknown permissions`, the role screen sending back every key the role has. Before you roll back, take these keys out of each custom role that names them (a wildcard such as `admin.*`, `ai.tool.*` or `*` can stay). The old tool permissions the upgrade took out are not put back: after the roll back, pick them again in the custom roles that are to have those tools. If the upgrade had not finished, restart the auth-service after the roll back (`kubectl -n kubeast rollout restart deploy/auth-service`): the built-in roles get their permissions when it starts.

The upgrade moves the database from schema 61 to 68; migrations 00062 to 00066 and 00068 only add (00068 is a metrics store's scrape interval, which 0.9.x leaves alone and does not use; for a store scraped less often than every 15 seconds, set **Scrape interval** after the upgrade, in Admin → Clusters, or `features.prometheus.scrapeInterval`), and 00067 lets a profiles store be of kind `parca`. 0.9.x does not read a Parca store: while one is a cluster's default profiles store, a read there on 0.9.x that names no other store answers that profiles are not set up.

0.9.x runs on the database of 0.9.2, and `helm rollback` leaves the schema as it is. A dashboard that links a [library variable](dashboards.md#library-variables) stores the link alone, which 0.9.x does not know: it reads the variable without a definition, its panels stay empty, a save of a dashboard with a linked query or custom variable is refused, and a save of one with a linked variable of another kind drops the link and the definition. So unlink them in the database, right after the rollback and before anyone saves:

1. Roll back, and see that no pod of 0.9.2 is left.
2. Run this on the database of Kubeast. Each linked variable takes the library's definition as it is now, under its own name, value and hide, where the dashboard could be filled from it.

```sql
BEGIN;
UPDATE dash_dashboards d SET provision_hash = NULL, spec = jsonb_set(d.spec, '{variables}', (
  SELECT jsonb_agg(CASE WHEN v.id IS NULL THEN e.x ELSE v.model || (e.x - 'libraryVariable' - 'kind') END ORDER BY e.n)
  FROM jsonb_array_elements(d.spec->'variables') WITH ORDINALITY AS e(x, n)
  LEFT JOIN dash_library_variables v ON v.id = (e.x #>> '{libraryVariable,id}')::uuid
    AND v.scope_cluster IN ('*', d.scope_cluster)
    AND (v.visibility = 'shared' OR (d.visibility = 'private' AND v.owner_user_id = d.owner_user_id))))
WHERE jsonb_path_exists(d.spec, '$.variables[*].libraryVariable');
UPDATE dash_versions w SET document = jsonb_set(w.document, '{spec,variables}', (
  SELECT jsonb_agg(CASE WHEN v.id IS NULL THEN e.x ELSE v.model || (e.x - 'libraryVariable' - 'kind') END ORDER BY e.n)
  FROM jsonb_array_elements(w.document->'spec'->'variables') WITH ORDINALITY AS e(x, n)
  LEFT JOIN dash_library_variables v ON v.id = (e.x #>> '{libraryVariable,id}')::uuid
    AND (v.scope_cluster = w.scope_cluster OR (v.scope_cluster = '*' AND EXISTS (
      SELECT 1 FROM dash_library_variable_uses u WHERE u.dashboard_id = d.id AND u.library_variable_id = v.id)))
    AND (v.visibility = 'shared' OR (d.visibility = 'private' AND v.owner_user_id = d.owner_user_id))))
FROM dash_dashboards d
WHERE d.id = w.dashboard_id AND jsonb_path_exists(w.document, '$.spec.variables[*].libraryVariable');
DELETE FROM dash_library_variable_uses;
COMMIT;
```

3. Check that this answers 0:

```sql
SELECT count(*) FROM dash_dashboards WHERE deleted_at IS NULL AND jsonb_path_exists(spec, '$.variables[*].libraryVariable');
```

A variable the dashboard could not be filled from (another person's private one, or one of another cluster) stays as its link, also in the trash and in older versions; 0.9.x reads it without a definition. A dashboard grows by the definitions it takes, at most 16 KiB each, so one near the size limit of a save may be refused at its next save.

Upgrading again does not link the variables again: they stay the copies the SQL made, so link them again on the dashboard where you want the library's definition.
