**English** | [한국어](ko/cluster-requirements.md)

# Cluster requirements — what Kubeast does not create

The node shell pod (§9) is the only thing Kubeast installs on a registered cluster.
Each feature depends on resources already present in the cluster. If a dependency is missing, the feature shows "none", "not installed" or "no permission", or Kubeast hides that part of the screen.

When setting up a feature, check:

- what must be there
- how Kubeast finds it
- how it looks when it is missing
- how to check it
- an example

The example files are in [`deploy/examples/target-cluster/`](../deploy/examples/target-cluster/). [Target stack](target-stack.md) turns them into one set of tools that Kubeast reads best, and [Installation and first setup](getting-started.md#connect-your-cluster-three-ways) shows the ways to register a cluster.

A target cluster is any cluster Kubeast manages, including its own. For the requirements specific to the cluster running Kubeast, see §15.

## At a glance

| Feature | What the target cluster needs | Kubeast switch (default) | Without it |
| --- | --- | --- | --- |
| All | Kubeast permissions (RBAC) — §1 | `auth.impersonation.enabled` (on) | User requests get 403 from the cluster |
| Alerts → AI investigation | Investigator identity RBAC — §1, Alertmanager or Grafana alerting that sends webhooks to Kubeast — §13 | `features.alertInvestigation.enabled` (off) | Alerts do not arrive, or the investigation's read tools get 403 from the cluster |
| Node and pod usage, Monitoring, optimization (fallback) | metrics-server — §2 | — | The Overview's top resources, Monitoring and the Nodes page's top card tell every user "Metrics server not available for this cluster" (from the cluster's API discovery, §2); the node drawer's usage is empty and optimization shows "none" |
| Drawer and dashboard graphs, optimization, storage analysis | Prometheus + metric collectors — §3 | `features.prometheus.enabled` (**off**) | Graph areas are hidden and optimization uses metrics-server point-in-time values. Optimization uses them too, and says why, while the metrics store cannot be read |
| Cost, optimization cost column | OpenCost — §4 | `features.cost.enabled` (on) | "OpenCost was not found on this cluster" notice, no cost column |
| Policy reports | The PolicyReport CRD and a tool that creates reports — §5 | `features.policyReports.enabled` (on) | "Not installed" notice |
| GPU and DRA (screens, AI `gpu`) | NVIDIA, AMD or Intel device plugin and their node labels, DCGM exporter, DRA API — §6 | — | GPU counts and utilization are empty, or the DRA lists say "not installed" |
| VPA, Gateway API, Admission Policy, Ingress latency | The matching CRDs and controllers — §7 | — | Lists are empty with "not installed" |
| SLOs in the service knowledge read | Sloth or Pyrra resources in the app's namespace — §24 | `serviceKnowledge.enabled` (off) | The annotation's SLO alone |
| Apply without restart (resize) | Kubernetes 1.35 or later — §8 | `features.inPlaceResize.enabled` (on) | The button is hidden and the API returns 409 |
| Node shell | Privileged pods allowed, and the image — §9 | `nodeShell.enabled` (off) | Pod creation fails |
| Log files inside containers | `ls` and `tail` in the image, exec permission — §10 | `features.logFiles.enabled` (off) | 422 "cannot be read" |
| Log search | A collector that sends logs to Loki, `pods/log` read permission; for a Loki Service read through the API server, `get` on its `services/proxy` too — §14 | `features.logSearch.enabled` (off) | Search is not shown and the API returns 404 |
| Dashboards module (panels, variables, Explore) | Prometheus and its metric collectors for PromQL — §3, and the log store for LogQL, with `pods/log` read permission — §14; with `modules.dashboards.queryPool.namespaceScope`, a namespace label that is the object's — §3 "Namespace labels". The panels read as the person who opens them, as the console's graphs and log search do; nothing more is read from the cluster | `modules.dashboards.enabled` (off) | A panel says the cluster has no Prometheus to read, or why its read failed or was refused |
| Dashboards' exemplar points (a query's Exemplars toggle) | Prometheus with `--enable-feature=exemplar-storage`, an application or collector that sends exemplars with a trace ID, scraped in the OpenMetrics format or sent by remote write with exemplars — §3 "Exemplars". Read as the person, as the panels' other reads | `modules.dashboards.signalLinks` mode other than off, `kinds.exemplarToTrace` not false (off) | A panel draws no points; with the queries shown it says why none were read; a store without the API (VictoriaMetrics) is a note that they could not be read |
| AI alert reading | Alertmanager or Grafana alerting that puts a cluster label (default `cluster`) on alerts — end of §14 | `features.alertStore.enabled` (off) | `alerts_list` is left out and the API returns 404 |
| AI trace reading | A collector that sends spans to Tempo, Jaeger or VictoriaTraces (resource attributes `k8s.cluster.name`, `k8s.namespace.name`), `pods/log` read permission — end of §14 | `features.traceStore.enabled` (off) | The `traces_*` tools are left out and the API returns 404 |
| Deprecated API item of the hygiene and upgrade checks | Read permission on the API server's `/metrics` — §11 | `features.hygiene.enabled` (on) | Only that item shows "collection failed" |
| Argo CD guard | Argo CD tracking annotation — §12 | `gitops.argocd.enabled` (off) | No badge or warning |
| AI `timeline` with `view: "changes"` (`ai.timelineChanges`; the incident brief of `ai.causeMode`, on by default, reads it too, so with `ai.causeMode` on k8s-service serves the changes routes. These routes use the caller's permissions. They return times, managers, names, images and field and key names, never a value. The model is offered the view only with `ai.timelineChanges`) | The user's `list` on ReplicaSets, ControllerRevisions, ConfigMaps, Secrets (asked as metadata only, `as=PartialObjectMetadataList`), HPAs, pods and nodes, and on Argo CD's `applications.argoproj.io` where it runs — §1. With `ai.timelineChangesMore`, and for the incident brief of `ai.causeMode`, in a named namespace also `list` on Jobs, NetworkPolicies, Services, Deployments and StatefulSets, each asked as metadata only (`view` holds them). `view` leaves Secrets out, so for Read the Secrets and Helm releases are not read. Without a namespace, the restarts of every namespace need `list` on pods across the cluster (an access review) | — | Each source the user may not list is named in `summary.not_read` (the cluster-wide restarts in `summary.skipped`) and counted null; one that some namespaces of a limited grant refuse counts the others and is named in `summary.not_read_in`; the others still answer |
| Revision diff (`features.timelineDiff.enabled`, alpha, off by default): a Deployment's, StatefulSet's or DaemonSet's Rollback window and the Timeline's rollout rows compare two revisions' pod templates | The user's `list` on ReplicaSets (Deployment) or ControllerRevisions (StatefulSet, DaemonSet) in the namespace, the same read the revision list makes. Only revisions Kubernetes still keeps (`revisionHistoryLimit`, 10 for a Deployment by default) can be compared. An environment variable's value, a credential-looking command or argument and the last-applied annotation are masked in the answer | — | A revision Kubernetes no longer keeps is a 404 naming the ones it keeps; no `list` is the cluster's 403 |
| `ai.causeDiscovery` (AI `issues`, `anomaly_rank`, `logsearch`, `logs_query`, `k8s_check_service_connectivity`) | `issues` and `anomaly_rank`: the user's `list` on Services (full objects: selectors, ports and kubectl's last-applied annotation). `issues` with a namespace: also `list` on NetworkPolicies there and what the changes view above reads with `ai.timelineChangesMore`, whatever those two switches are. `logsearch` and `logs_query`: `get` on the pods of the lines (one kubectl read per namespace, at most 3 pods). `k8s_check_service_connectivity`: `list` on pods by the Service's selector | `ai.causeDiscovery` (on) | Services: a `Collector` row `service_wiring` (`NotChecked`) with the reason; NetworkPolicies or a source of the changes view: a `Collector` row `changes_near` (`NotRead`) naming it; pods: `shapes_note` without `after_start_seconds`, or `path.not_read`. The rest answers as it is |
| `ai.quietChanges` (the changes view above, and AI `issues`) | Changes view: nothing more is listed (the users come from the pods it reads anyway); in a named namespace the kube-state-metrics replica series of §3 in the cluster's Prometheus. `issues`: the user's `list` on Services (asked by an access review), answered from the overview informers (watched as `kubeast:cache`); nothing is listed for it | `ai.quietChanges` (on) | Replica counts: `summary.notes.replica_history` and null; Services: a `Collector` row `service_endpoints` (`NotChecked`) with the reason — the informers not running for the cluster, or the user may not list Services — and the rest of the check as it is |
| NetworkPolicy view and check | A network plugin that enforces NetworkPolicy, read permission on the namespaces involved — §7 | — | The answer is what the policies say, not what the cluster does; "unknown" where a rule needs namespace labels the user cannot read |
| Recent flows (drawers, AI `network_flows`) | Cilium Hubble Relay serving TLS, `create` on `services/proxy` for the Relay Service — §16 | `features.networkFlows.enabled` (off) | The section and the tool are left out and the API returns 404; without the cluster permission, 403 |
| Network drops (drawers, AI `network_drops`) | The Hubble drop metric with workload labels in the cluster's Prometheus — §17 | Prometheus (§3) | The section is not shown; the tool says the metric is missing |
| Resource Graph traffic lines | Recent flows (§16), or the Hubble TCP and drop metrics with workload labels in the cluster's Prometheus — §18 | `features.networkFlows` or Prometheus | The switch is not shown; a missing metric is named in the graph |
| Narrowing (AI `anomaly_rank`) | The pods, workloads, events and nodes it reads as the issue check does; for the metric checks, kube-state-metrics and cAdvisor series in the cluster's Prometheus — §3; for the log checks, the log store with index stats and patterns, for the trace checks, the trace store with TraceQL metrics — §14 | `features.anomalyRank.enabled` (on) | The tool is left out and the API returns 404; without Prometheus or those series the metric checks are listed as not run, and a grant limited to namespaces gets them as not run too; without a log or trace store, or without `get pods/log`, those checks are listed as not run; with `features.callGraph` on, the call graph's sources (§20) order the findings (three queries are kept for the traces' from `maxQueries` 12 up; the Hubble metrics are read when the budget leaves room) |
| One node's neighbours (AI `get_node_metrics` with `node`) | The user's `get` on the Node and `list` on its pods — §1; cAdvisor and node-exporter (or hostmetrics) series in the cluster's Prometheus with the node's name in `node`, or its name or address in `instance` — §3; without them metrics-server, for current values. A Prometheus read as a Service in the cluster is open to Write and Admin, and to Read and the alert investigator only when that Service is in `viewerProxyServices` (§1); when the cluster refuses the read, current values only | `features.nodeNeighbors.enabled` (off) | The tool takes no node and the API returns 404; a missing metric is listed under `not_run`; without Prometheus only current values and no role; a grant limited to namespaces is refused the tool, as it is without `node`, and gets current values only from the API; a namespace whose pods the user may not list is counted, not named |
| The nodes' busiest CPU (AI `get_node_metrics` without `node`) | The user's `list` on Nodes and on the pods of one node — §1; the series of the row above in the cluster's Prometheus, read by the same Service proxy rule | `features.nodeNeighbors.busiestCPU` with `features.nodeNeighbors.enabled` (off) | The tool answers the nodes' usage alone and the API returns 404; the status line reports missing Prometheus or per-CPU series; a grant limited to namespaces is refused the tool and the API; a namespace whose pods the user may not list is counted, not named |
| Top talkers (drawers, AI `network_top_flows`) | An Amazon CloudWatch Network Flow Monitor monitor for the EKS cluster, Kubeast's AWS identity allowed to query it, the user's `list` on pods — §19 | `features.networkFlowMonitor.enabled` (off) | The section and the tool are left out and the API returns 404; without `list` on pods, 403; when AWS refuses Kubeast's identity, 502 |
| AI call graph (`resource_graph` with include calls) | The traces' service graph metrics (Tempo metrics-generator or the OpenTelemetry Collector's servicegraph connector) and the Hubble metrics of §18 in the cluster's Prometheus — §20 | `features.callGraph.enabled` (off) | The tool is offered without include calls; a missing metric or permission is named per source in the answer |

## 1. Permissions (RBAC) — every target cluster

Kubeast sends requests with the identity of the signed-in person (impersonation). Cluster RBAC determines what the request can do. Configure the following on each target cluster.

| What | Why | Where |
| --- | --- | --- |
| ClusterRole `kubeast-impersonator` + binding (group `kubeast:impersonator`) | Kubeast's credentials may impersonate only users and the fixed groups. The role also grants `get` on the `kube-system` Namespace alone. Kubeast reads its UID to detect duplicate registrations and reject a replacement kubeconfig for a different cluster ([Installation and first setup — Connect your cluster](getting-started.md#3-log-in-and-connect-a-cluster-connect-your-cluster)). Without this permission, registration succeeds without a UID or a duplicate check, and replacing the kubeconfig asks first. Reapply RBAC if the cluster's bindings predate 2026-11-19. | [`helm/kubeast/files/impersonation-rbac.yaml`](../helm/kubeast/files/impersonation-rbac.yaml) |
| Group bindings `kubeast:viewer` (view + `kubeast:cluster-reader`), `kubeast:operator` (edit) and `kubeast:admin` (cluster-admin) | These bindings define cluster access for Read, Write and Admin. `kubeast:cluster-reader` covers cluster-scoped objects, Roles and RoleBindings that `view` omits. Reapply RBAC for Roles and RoleBindings if your bindings predate 2026-10-27. It also covers Leases, IngressClasses, DeviceClasses, ResourceSlices, Gateway API, VPA and policy report kinds that their installers don't add to `view`. For those kinds, reapply RBAC if the bindings predate 2026-11-01. It adds `get`, `list` and `watch` on Sloth and Pyrra SLO resources in 0.9.2 (§24). Secrets remain excluded. | Same file |
| Custom role groups `kubeast:role:<name>`, namespace-scoped grants | Use these groups for custom roles and namespace-limited grants. List screens need `watch` on the kind to show live updates. If a role can only list it, the screen shows the initial results and a notice explaining why updates stopped. Open windows watch workload or HPA events, a Node's pods, a Namespace drawer's Namespace, and the bindings and roles on a pod's RBAC tab. A namespace-limited grant can't watch Namespaces. For the custom resources of a CRD or a selected kind, the window requests a `list` of one item before `watch`, without sending an object to the browser. | `auth.impersonation.customRoles` → `templates/impersonation-custom-roles.yaml` |
| Prometheus, OpenCost and Loki proxy GET for Read | When Read views cost and graphs, or searches logs in a Loki Service (§14) | `auth.impersonation.viewerProxyServices` → `templates/impersonation-viewer-proxy.yaml` |
| Admin's `nodes/proxy` get, for the AI tools `nodes_stats_summary` and `nodes_log` | These tools read a node's kubelet stats summary and query logs through the API server proxy. `kubeast:admin` already has access through cluster-admin. A custom role needs `admin.nodes.read`, and its group needs get on both `nodes` and `nodes/proxy`. For `nodes_log`, enable `enableSystemLogHandler: true` and `enableSystemLogQuery: true` on the kubelet (NodeLogQuery, GA in 1.36). The tool reports that logs are unavailable when those settings are off. kind disables query by default. | Chart `impersonation-rbac` (cluster-admin), kubelet settings |
| `create` on `pods/eviction` | **Evict** in the Pod drawer and Cluster View sends an eviction as the person ([Pod removal](features.md#pod-removal-delete-evict-and-force-delete)). A cluster that does not allow it answers 403, and only Evict is shut with the cluster's words; Delete still works. The Kubeast key is `resource.pod.delete`. Kubernetes' default `edit` role has it, and the chart binds the Write group `kubeast:operator` to `edit`; a custom role needs the rule added | The cluster's own RBAC (Kubeast's `kubeast:operator` group is bound to the default `edit`) |
| `patch` on `pods/ephemeralcontainers` and `create` on `pods/attach` | **Debug** in the Pod drawer adds a container to the pod as the person, then opens its shell through an attach (without the second right nothing is added) ([Debug container](features.md#debug-container)). The Kubeast key is `resource.pod.debug`. The built-in `edit` role does not have it (cluster-admin does): bind a role with it to the groups that should debug. Without it the window says what is missing in the cluster's own words | The cluster's own RBAC |
| `create` on `pods/attach` | **Attach** in the Pod drawer attaches to the terminal of a running program as the person ([Attach](features.md#attach-the-terminal-of-a-running-program)). The Kubeast key is `resource.pod.exec`. The built-in `edit` role has it | The cluster's own RBAC (Kubeast's `kubeast:operator` group is bound to the default `edit`) |
| `pods/exec` in the log file namespaces | When you turn on log file viewing (§10) | `features.logFiles` → `templates/logfiles-rbac.yaml` |
| Alert investigator identity `kubeast:investigator`: impersonation allowed, plus a read-only ClusterRole (get, list and watch; no Secrets, exec, proxy or writes) | When you turn on alerts → AI investigation. Kubeast runs the read tools as this identity instead of a person. If the investigation also has to read CRDs such as Kyverno PolicyReport or Argo Rollout, add read rules in `features.alertInvestigation.extraRules`. The render refuses verbs other than get, list and watch, `apiGroups "*"`, Secrets, exec, proxy and tokens | `features.alertInvestigation` → `templates/impersonation-investigator.yaml` (the render fails when impersonation is off) |
| Alert engine identity `kubeast:alert-engine`: impersonation allowed for k8s-service, `list` on events, and `get` on the `services/proxy` of the metrics Services marked `alertEngine: true` in `auth.impersonation.viewerProxyServices`. The events `list` is for event rules. As this identity the engine sends, through the proxy, only instant queries and health reads; finding a cluster's Prometheus and telling the install's cluster apart stay `kubeast:cache` reads. It does not read a Service registered with a cluster value or a tenant | With `alerting.mode: c` (alpha). A metric rule on a Prometheus read as a Service in the cluster needs that Service marked; a store at a URL needs no RBAC | `alerting.mode` → `templates/impersonation-alert-engine.yaml` and `templates/impersonation-viewer-proxy.yaml` (the render fails when impersonation is off) |
| `get`, `list`, `create`, `update` and `delete` on `monitoring.coreos.com` `prometheusrules`, and `list` on `prometheuses` | With `alerting.mode: b`, to list, edit and delete alert rules as the person. The built-in `view` and `edit` roles do not hold them, so without a grant everyone but Admin gets 403 | `auth.impersonation.alertEditor` (off) → `templates/impersonation-alert-editor.yaml`: ClusterRole `kubeast:alert-editor`, bound to `kubeast:operator` alone; a custom role names it in `clusterRoles`. With it on, a Write user can also write any PrometheusRule through YAML create, past Kubeast's checks of a rule. A cluster whose `edit` already aggregates these rights (kube-prometheus-stack's `global.rbac.createAggregateClusterRoles`) gives them to namespace-limited Write grants in their namespaces, with or without this value. Turning the value off again removes the role from the cluster Kubeast is installed on only; on each registered cluster run `kubectl --context <cluster> delete clusterrole,clusterrolebinding kubeast:alert-editor` |
| `get`, `list`, `create`, `update` and `delete` on `monitoring.coreos.com` `alertmanagerconfigs`, `list` on `alertmanagers`, and `get`, `create`, `patch` and `delete` on `secrets` | With `alerting.mode: b` and the receivers target `alertmanagerconfig`, to list and write receivers as the person. Kubeast writes only the Secret `kubeast-am-<object>` that it made and reads its metadata alone. The built-in `edit` role holds the Secret rights but none on the two monitoring kinds | `auth.impersonation.alertReceiverEditor` (off) → `templates/impersonation-alert-receiver-editor.yaml`: ClusterRole `kubeast:alert-receiver-editor` (the two monitoring kinds, no Secrets), bound to no group; a custom role names it in `clusterRoles`. Give the Secret rights (`get`, `create`, `patch`, `delete` on `secrets`) with a `RoleBinding` to the group `kubeast:role:<slug>` in the namespaces that hold receivers and no wider: an entry without `namespaces` binds cluster-wide, and a Role cannot narrow `create` by name. A key left behind (warning `secret_left`, or a save that was not answered) is not removed by a later save; it goes when the object is deleted. A delete or a create that got no answer may leave the Secret `kubeast-am-<object>` without its object: deleting under the same name again removes it. Whoever writes AlertmanagerConfigs can have any Secret key of that namespace sent to an outside address. Turning the value off leaves the role on registered clusters: `kubectl --context <cluster> delete clusterrole kubeast:alert-receiver-editor`. A label left out of a save stays on the object |
| FlowSchemas `kubeast-cache` and `kubeast` (API Priority and Fairness, Kubernetes 1.29 or later) | Where the cluster's API server places Kubeast's requests among its other users'. Without them the cluster's own FlowSchemas put a person's requests and `kubeast:cache`'s in its `global-default` level: about 49 seats at the API server's default limits, a list counting up to 8 of them however few objects its namespace holds, and a request that waits there 15 s is answered 429 (client-go sends a read again after the `Retry-After`). With them `kubeast:cache`, which reads once for everyone, goes to `workload-low` by default, the level of a Pod's service account (about 245 seats), a flow per namespace; each person stays in `global-default`, counted apart as `flow_schema="kubeast"`, unless `priorityLevel` names another level. Name levels the cluster has: the API server ignores a FlowSchema whose level it does not have. Creating them takes `create` on `flowschemas.flowcontrol.apiserver.k8s.io`. Check: `kubectl get flowschema kubeast-cache kubeast -o jsonpath='{range .items[*]}{.metadata.name} {.status.conditions[?(@.type=="Dangling")].status}{"\n"}{end}'` (`False`: the level exists), then `kubectl get --raw /metrics \| grep 'flow_schema="kubeast'`. To take them off a cluster, after turning the value off or going back to an earlier version: `kubectl delete flowschema kubeast-cache kubeast`; the install's own cluster loses them with the `helm upgrade` or `helm rollback` | `multicluster.flowSchemas` (off) → `templates/flowschemas.yaml` (the render fails with `auth.impersonation.enabled` off) |

Kubeast uses the account's email as the user name. If you bind a `User` by email, the binding applies to whoever holds that account. New account names can't contain colons, spaces or control characters. This rules out names starting with `system:`, `eks:` or `kubeast:` and addresses with surrounding spaces.

Kubeast can't verify that the person owns the address. Anyone with `admin.users.create`, or an admin approving a self sign-up, can enter any address that doesn't already have an account. Prefer group bindings. If you bind a `User`, first check that the person's account exists or that your identity provider supplies the accounts.

The `users` rule of `kubeast-impersonator` has no `resourceNames`, and RBAC cannot limit a user name by prefix, so the credential Kubeast holds for a registered cluster can act as any user name, `system:` users included (for example `system:kube-controller-manager`, which reads Secrets). That credential is therefore as strong as cluster-admin. Keep it as protected as a cluster-admin credential. Kubeast refuses to create an account whose name contains a colon, on every path that makes one (sign-up, admin create, first single sign-on sign-in, the start-up accounts and `reset-admin`), so a person cannot get such a name from the accounts.

To distinguish Kubeast users from users who sign in to the cluster through OIDC or IAM with the same email, set `auth.impersonation.userPrefix` to a prefix such as `kubeast:user:`. The default is empty. The prefix changes the user name the cluster receives and records in its audit log. Existing group bindings still apply, but bindings to an unprefixed email address no longer apply to Kubeast requests. Move those `User` bindings to groups on every registered cluster before setting the prefix.

Some reads run without a signed-in person. The cluster audit log identifies Kubeast as the caller for these requests:

- With no `Impersonate-User` header: the server version, the API discovery it keeps once per cluster for everyone, and its health checks. Only a `GET` of `/version`, `/api`, `/apis`, `/api/v1` or `/apis/<group>/<version>` (after the path of the cluster's server URL, when it has one) goes out so. Besides those, the connection check (registering a cluster, giving it a new kubeconfig, the connection test) gets the `kube-system` Namespace so, for its UID, with the credential's own rights (§1). The check screen (Admin → Clusters → Check) reads the same Namespace and sends one `SelfSubjectReview`, so the cluster says who the credential is, also with the credential's own rights; it does not change the cluster's health.
- As the admin who opens Admin → Clusters → Check: the `SubjectAccessReview`s that ask what the Read, Write and Admin groups, `kubeast:cache` and the credential may do (a review takes no effect; it needs `create` on `subjectaccessreviews`, which `kubeast:admin`'s cluster-admin has), a read of the `kubeast:viewer-proxy` Role in the namespace of a store Service, of the FlowSchemas, and the reads of Prometheus, OpenCost, Loki and Tempo that any screen of theirs makes, all with that admin's identity.
- As the fixed identity `kubeast:cache` (the `view` rights of §1): the overview informers, an object's events, a namespace's or the cluster's events for the Timeline and the events API, the Deployments, ReplicaSets and ControllerRevisions of the Timeline's rollouts (with `multicluster.timelineFollow`, on by default, it also watches the cluster's events and these three lists while the Timeline is used; `view` already holds `watch` on them, so there is nothing new to grant), and a node's pods read once for everyone who may list them, the Applications screen's lists (Deployments, StatefulSets, DaemonSets, CronJobs, Jobs, Services, Ingresses, PersistentVolumeClaims, Rollouts where served, and ReplicaSets where a pod needs them), read across the cluster or a namespace once and cut to what each person may list, also for a person limited to namespaces, the application filter's table made from the same kinds (and its later reads of an owner or of StatefulSets, only where the reviews allow them), the `kube-system` UID that tells the cluster Kubeast runs in, the `metrics.k8s.io` group check, and the search for Prometheus and OpenCost Services. The Timeline opened by many people at once counts on `kubeast:cache` listing events: where it may not, each person reads them as themselves, past the first page among `multicluster.bigReadConcurrency`'s places, so the last of a large crowd may wait minutes, and a read whose continue token expires while it waits ends with 410.
- When `features.sharedWatch.clusterScoped` is enabled (alpha, off by default), each k8s-service pod uses `kubeast:cache` to list one item and open one watch per cluster-scoped kind with an open live list. The kinds are persistent volumes, storage classes, volume attachments, ingress, priority, runtime, gateway and device classes, resource slices, CRDs, webhook configurations, cluster roles and their bindings. The `kubeast:cluster-reader` role already permits these reads. If a cluster refuses a kind, its lists keep watching as each person, as they do with sharing off. Kubeast retries the kind after 5 minutes.
- When `features.sharedWatch.namespaced` is also enabled (alpha, off by default), `kubeast:cache` lists one item and opens a watch for each namespaced kind with an open live list. Each k8s-service pod opens one watch per kind and namespace, or one across the cluster for an all-namespace list. The `view` and `kubeast:cluster-reader` roles cover these kinds with three exceptions. Kubeast can read endpointslices, resourceclaims and resourceclaimtemplates only where the cluster's `view` includes them. If access is denied, lists of that kind in that scope watch as each person until Kubeast retries after 5 minutes. Kubeast checks each person's `list` and `watch` permissions for that kind in the requested namespace (every namespace for an all-namespace list). An individual watch needs exactly those permissions, so there is nothing new to grant.
- The alpha switch `features.sharedWatch.listReads` is off by default. Turn it on to let `kubeast:cache` read a whole list for people requesting it at the same time. This applies to kinds whose live lists share a watch, in the namespace the screen requests or across the cluster. Each k8s-service pod makes one read per list at that moment, with the same rights as the watch, for the Gateway API, DRA and VPA kinds too (their watches are the ones listed above). If the cache identity cannot read the list, each request runs as the person, as it does with sharing off. Kubeast checks each person's `list` permission for that kind and scope as that person. Their normal list permission is sufficient. The alpha switch `features.sharedWatch.firstRows`, off by default, sends the same reads over the live list's socket and needs nothing more of the target cluster.
- When requests go out as the person (`auth.impersonation.enabled`, the default), each k8s-service pod also lists and watches RoleBindings, ClusterRoleBindings, Roles and ClusterRoles as `kubeast:cache` for each cluster it keeps an access answer about, and stops after 10 minutes of no use. A binding or role an administrator removes drops the kept answers it covers at once, on the default screens and the shared reads alike. The `kubeast:cluster-reader` role has had these reads since v0.7.4. Where `kubeast:cache` may not read them, or the watch is not yet in step, Kubeast keeps each answer up to a minute as before, the shared first rows are not sent (each person's own read answers), the gauge `kubeast_grant_watch_up` is 0 and it logs one line, trying again after 5 minutes. A right given outside these objects (an authorization webhook, the Node authorizer) counts while the kept answer lasts, up to a minute, and the cluster may keep its own webhook answers longer (the kube-apiserver default is 5 minutes). Check with `kubectl --context <cluster> auth can-i watch rolebindings -A --as=kubeast:cache --as-group=kubeast:viewer`, which must say `yes`, and the same for `clusterrolebindings`, `roles` and `clusterroles`. A target cluster given `impersonation-rbac.yaml` before v0.7.4 needs the file applied again.

For any other request, Kubeast must be able to identify the signed-in person. Otherwise it doesn't send the request or run the kubectl tool.

**Write = the Kubernetes default `edit`.** This is the same scope as someone given `edit` for kubectl. It includes:

- reading and writing Secrets
- `pods/exec` and `pods/portforward`
- proxying to every Service (`services/proxy`)

The shell in the Kubeast UI opens only for Admin, but the cluster permissions allow it.
With `auth.impersonation.alertEditor` on, Write can also write PrometheusRules, which `edit` alone does not allow (table above).
Give people who need a narrower scope a custom role (`auth.impersonation.customRoles`) instead of Write. A custom role can be namespace-scoped.

A role whose name maps to a group listed in `auth.impersonation.customRoles` uses that group's ClusterRoles. The group has those bindings even before the role exists. Kubeast can't compare the permissions those ClusterRoles grant with the permissions of the person creating or renaming a role. Only a global Admin (`*`) can create a role with a name that maps to a listed group or rename an existing role to match. If anyone else tries, even with `admin.roles.create` or `admin.roles.update`, Kubeast returns a 403 and records the attempt in the audit log.

If you list the name first, have a global Admin create the role. You can also create the role before you list its name. Once the role exists, anyone with `admin.roles.update` can edit it as usual. Existing roles keep working when you list their names.

A global admin can grant the role directly or approve an access request for it. A cluster Admin can do the same if their grant covers the whole cluster. Both act as `kubeast:admin` on that cluster. This group has `cluster-admin`, so they already have all the permissions the binding grants. If anyone else with `admin.users.update` tries to grant the role, Kubeast returns a 403 and records the attempt in the audit log. The Cluster access choice and the Approve button both show this restriction. It doesn't apply to Read, Write or Admin when you list those roles for namespace-limited grants.

The chart passes the names to auth-service in `IMPERSONATION_CUSTOM_ROLES`. It replaces each comma in a name with `-`, which maps to the same group. If you use Docker Compose and apply these bindings to your clusters, set the variable yourself in `.env`. Docker Compose doesn't use the chart.

Use the group name shown in the role window when you create the binding. It starts with `kubeast:role:` followed by the slug of the role name. Each non-ASCII character becomes `~` followed by its code point. For example, `운영팀` maps to `kubeast:role:~c6b4~c601~d300`. See “Role names” in [Features](features.md).

When you delete a role, its bindings stay on every cluster where you applied them. A new role with the same name uses those bindings. As long as the name is listed, the same restrictions still apply.

Kubeast can't see bindings for unlisted names. This includes bindings you applied by hand and bindings that remain on a registered cluster after you remove the entry from the chart values. Running `helm upgrade` removes the binding only from the cluster where Kubeast is installed. Anyone with `admin.roles.create` can create a role with the unlisted name and use the binding. When you retire a role, delete its bindings on each cluster.

**On the cluster where Kubeast is installed**, the chart creates all of this. Change the values and run `helm upgrade`.
Do not use the script below on this cluster: it puts kubectl annotations on objects the chart owns.

**On other registered clusters**, Kubeast does not create RBAC, so apply the same render yourself.
Render once with the install values, overlaid with that cluster's own values, such as its Prometheus and OpenCost Service names (see [`cluster-values.yaml`](../deploy/examples/target-cluster/cluster-values.yaml)).
If you do not use a feature, its template is empty and is skipped. Helm stops on an empty `--show-only`, so the script renders each template separately.

```bash
scripts/render-target-rbac.sh -f values.yaml -f cluster-b-values.yaml | kubectl --context cluster-b apply -f -
# If you installed from the OCI chart: KUBEAST_CHART=oci://<registry>/kubeast scripts/render-target-rbac.sh --version <version> -f ...
```

**The credential (`credential.yaml`)**: the RBAC above says what Kubeast's identity may do, and the credential is that identity when you register with a token kubeconfig instead of IAM. It is four objects in `kube-system` and cluster scope: the ServiceAccount `kubeast`, the Secret `kubeast-token` (type `kubernetes.io/service-account-token`, empty when you apply it: the cluster writes the token into it), the ClusterRoleBinding `kubeast-impersonator-sa` to the ClusterRole `kubeast-impersonator`, and, with `auth.impersonation.customRoles`, `kubeast-impersonator-custom-roles-sa`. It holds no value and renders from the same chart values as the RBAC. The chart keeps it in the ConfigMap `kubeast-target-rbac` (keys `rbac.yaml` and `credential.yaml`), which auth-service serves at `GET /api/v1/clusters/target-rbac`: that is the text of the **Prepare the cluster** panel of Register cluster, and the command-line registration applies it for you. `scripts/render-target-rbac.sh` renders the RBAC only, not the credential. You need the credential when you register by hand with a token kubeconfig: apply the RBAC and the credential, read the token from `kubeast-token`, and build the kubeconfig from it. You do not need it for EKS, where the access entry below is the identity, nor for a kubeconfig you already have. The token has no expiry, and the identity can only impersonate, which includes acting as `kubeast:admin`, so keep the kubeconfig as safe as any admin kubeconfig. With Docker Compose there is no ConfigMap and the panel says so.

**EKS**: the IRSA role of the Kubeast pod assumes the target role (AssumeRole). See [Installation and first setup — Connect your cluster](getting-started.md#3-log-in-and-connect-a-cluster-connect-your-cluster).
The target cluster's **access entry must map that role to the Kubernetes group `kubeast:impersonator`** (`kubernetesGroups`).

**From a laptop, with a registration code** (`auth.clusterRegisterCodes.enabled`, off by default): Register cluster → CLI makes a one-time code and shows one command that downloads `kubeast-cluster-add.sh` (a static file of the frontend image, served at `/downloads/kubeast-cluster-add.sh`) and runs it with `--url` and `--context`, the code in the environment variable `KUBEAST_REGISTER_CODE` so it is not in the process list. A plain `http://` address is accepted only for localhost and 127.0.0.1. The script needs bash, kubectl and curl, and the kubeconfig's identity must be allowed to create ClusterRoleBindings (cluster-admin), which it checks first. It shows the context and server and asks before it changes anything (`--yes` skips the question, `--dry-run` prints the YAML and applies nothing). A Role or RoleBinding of a namespace the cluster does not have is left out and named; `--dry-run` still prints it. It applies, from the install text the code reads (`GET /api/v1/clusters/register-code/target-rbac`, the text Register cluster shows), the RBAC of this page and the credential: the ServiceAccount `kubeast` and the Secret `kubeast-token` (type `kubernetes.io/service-account-token`) in `kube-system`, the ClusterRoleBinding `kubeast-impersonator-sa` to ClusterRole `kubeast-impersonator` and, with `auth.impersonation.customRoles`, `kubeast-impersonator-custom-roles-sa`. It waits up to 30 s for the cluster to fill the token, builds a kubeconfig from the cluster's server address, CA (`--flatten`) and that token, and sends it to Kubeast with the code. The token has no expiry, as in Argo CD's `cluster add`, since renewing it would take a write by Kubeast on the cluster. The identity can impersonate only and holds nothing else, but it can act as `kubeast:admin`, so it is as strong as the kubeconfig you paste in the other registration. The route that takes the kubeconfig has no sign-in, only the code, so it takes nothing but the shape the script makes: one https server with its CA and one user with a token. A kubeconfig with an exec plugin (EKS), an auth provider, client certificates or a user name and password is refused; for those, paste the kubeconfig in Register cluster. Kubeast also applies the checks a pasted kubeconfig gets, connects to the server address in it (a kind cluster's `127.0.0.1` is not reachable from Kubeast: pass `--server <address Kubeast can reach>`), and the window, which the same administrator keeps open, registers the cluster. The script then applies the Read-proxy Role and RoleBinding the registration found for the metrics, log and trace Services (the same text as Admin → Clusters → Check). `--remove` deletes the ServiceAccount, the token Secret and the bindings by name, and only those that carry the label `app.kubernetes.io/part-of=kubeast` the install text puts on them (one of the same name without it is left and said so), and prints the command that deletes the RBAC. A code takes at most three kubeconfigs (a failed registration lets it take another); the fourth is refused with 410. Once a code is registered or has expired, a request for its status answers its state only, and the Read-proxy text stays at `?part=read_proxy_yaml`. A display name whose cluster id would be `register-code`, `register-codes`, `validate` or `target-rbac`, the names of fixed paths under `/api/v1/clusters`, is refused with 400. Every Kubeast that registers the cluster this way uses the same ServiceAccount, token and bindings, so `--remove` cuts the access of the other installs too (it prints each object's `app.kubernetes.io/instance`). A code that has taken its three kubeconfigs and failed reads as `expired`, and the Read-proxy text is given for 10 minutes past the code's end at most.

**Check**

```bash
kubectl --context <cluster> get clusterrole kubeast-impersonator kubeast:cluster-reader
kubectl --context <cluster> auth can-i list pods -A --as=check --as-group=kubeast:viewer --as-group=system:authenticated   # yes
kubectl --context <cluster> auth can-i get secrets -A --as=check --as-group=kubeast:viewer --as-group=system:authenticated # no
kubectl --context <cluster> auth can-i impersonate users/system:kube-controller-manager --as=check --as-group=kubeast:impersonator --as-group=system:authenticated # yes: the credential is as strong as cluster-admin
# (this asks about the group; that the registered credential is in it is the access entry's mapping)
# If alert investigation is on
kubectl --context <cluster> auth can-i get pods --subresource=log -A --as=kubeast:investigator --as-group=kubeast:investigator # yes
kubectl --context <cluster> auth can-i get secrets -A --as=kubeast:investigator --as-group=kubeast:investigator                  # no
# If alerting.mode is c
kubectl --context <cluster> auth can-i list events -A --as=kubeast:alert-engine --as-group=kubeast:alert-engine                   # yes
```

**Admin → Clusters → Check** asks these questions for you: open it on the cluster's row (it needs `admin.clusters.create` or `admin.clusters.update`).
It asks the cluster's authorizer, as the admin who presses the button, with a `SubjectAccessReview` for each: Read, Write and Admin, `kubeast:cache`'s `watch` of the RBAC objects, the alert investigator's two reads, with `alerting.mode: c` the alert engine's `list` on events, its `get` on the proxy of each Prometheus Service found and the credential's right to impersonate its group, the Read group's `get` on `services/proxy` of each Service its search found (Prometheus, OpenCost, a Loki Service), and the custom role groups the credential has to impersonate (up to 20).
A row that cannot be asked, because the admin may not create `subjectaccessreviews` there, says `unchecked` and shows the `kubectl auth can-i` line above to type yourself.
It also reads the credential's identity (`SelfSubjectReview`), whether metrics-server, Prometheus, OpenCost, the log store and the trace store answer, and whether the label names Kubeast reads are the ones the stores have, and shows the values piece or the YAML that fixes a row. Where the names are not the ones read it also looks for them without the namespace matcher a search adds (the label names of the streams that carry the cluster, a few reads of a fixed list of usual names) and offers to save the names that fit for this cluster alone (Use for this cluster, Admin → Clusters → Edit → Label names). **Warning:** the namespace label (Logs, Traces, Profiles) is also what a read limited to a namespace is scoped by, and what hides the node shell's lines. Set it only to a label whose value is the namespace's name. A label that holds another value, such as the container name, lets a person limited to one namespace read the lines of other namespaces that have the same value, and the node shell namespace's lines are no longer hidden from a person without node shell access. Setting names takes `admin.clusters.update` and every save is an `admin.cluster.update` audit row.
A press sends about 27 requests to the API server, at most about 50, and the answer stands 30 s per cluster and admin on the pod that took it.

Saving or previewing a rule of the alert engine asks the engine's `get` on that Service's proxy too, as the person who saves it. Someone who may not create `subjectaccessreviews` there (the Write role) gets the warning `engine_access_unchecked` and the rule is saved. An admin's Check answers it, and a read the cluster refuses shows as the rule's error after its first evaluation.

**Read checks shared by group** (`auth.impersonation.sharedReadChecks.enabled`, off by default; `SHARED_READ_CHECKS` in compose).
Before displaying data from watches that Kubeast runs as `kubeast:cache`, each screen checks whether the user can list or get the resources it shows. This applies to Overview counts, namespace and node lists, a grant’s namespaces, the Pods page and Cluster View’s nodes. Kubeast keeps the cluster’s SelfSubjectAccessReview result for up to a minute, and drops it at once when the cluster's RBAC objects change what it covers (see the RBAC watch in the list above).
With the switch on, that question goes out once for everyone with the same groups, as the user `kubeast:group-check:<eight hex digits>` with those groups, and its allow stands for each of them for the rest of that minute, as a person's own answer does.
The part after the prefix is made at each start of k8s-service and is not logged; the start log names the prefix (`allowed read checks of screens are shared by group`). The cluster's audit log shows the whole name to whoever can read it.
A refusal is not shared: the person is asked again as before, so a binding of a `User` still counts for that person.
Can-i, writes, logs, Secrets, subresources, the checks of an AI tool call, a token of no person and a `system:` user name are always asked as the person.

What it relies on, for every authorizer of the cluster: what `kubeast:group-check:…` with a person's groups is allowed, that person with the same groups is allowed too.
RBAC only adds, so a cluster whose authorizers are `Node` and `RBAC` holds it. Amazon EKS adds access policies, which allow or pass and are not used for an identity Kubeast acts as.
List the registered id of a cluster where any of these is true in `auth.impersonation.sharedReadChecks.excludeClusters`:

- An authorizer, ahead of RBAC or after it, answers by the user name: it refuses a person by name, or it allows a group but passes ("no opinion") for named people, so that the person ends refused. Kubeast would show that person what the cluster refuses its own requests.
- The cluster limits the user names Kubeast may act as, so that the shared name is allowed and some person is not. That person's own requests are refused; the shared allow is not. Where it is the shared name the cluster refuses, every check is asked as the person and nothing changes on screen.
- A `User` named `kubeast:group-check:*` is bound. Such a binding counts for everyone in the groups. The name changes at each start, so a binding made for one start does not carry to the next; while Kubeast runs the name can be read from the audit log, so the binding check below is what keeps this true.

```bash
# the authorizers: Node and RBAC only (kubeadm and other API servers you run; with --authorization-config the file lists them in order)
kubectl --context <cluster> -n kube-system get pod -l component=kube-apiserver -o yaml | grep -E 'authorization-(mode|config)'
# Kubeast may act as any user name: the users rule of kubeast-impersonator has no resourceNames
kubectl --context <cluster> get clusterrole kubeast-impersonator -o jsonpath='{.rules[?(@.resources[0]=="users")]}'
# no binding names the shared user — run it on each registered cluster with your RBAC review
kubectl --context <cluster> get clusterrolebindings,rolebindings -A -o json | jq -r '.items[] | select(any(.subjects[]?; .kind == "User" and (.name | startswith("kubeast:group-check:")))) | .metadata.name'   # nothing
# a group set's allow, asked under the shared name: the same answer as a person in that group
kubectl --context <cluster> auth can-i list pods -A --as=kubeast:group-check:check --as-group=kubeast:authenticated --as-group=kubeast:viewer --as-group=system:authenticated   # yes
```

- The cluster's audit log names `kubeast:group-check:…` and the groups for those allowed checks, not the person. Refusals, can-i and the reads made as the person still name the person.
- What one person's screens ask as itself drops from about eight to its can-i; a grant limited to N namespaces asks its groups' questions once for everyone with that grant's groups. Each replica asks for itself, so R replicas ask up to R times as many shared questions. They take their turn on the same client rate (`multicluster.clientQPS`, or `reviewQPS` when set) as the person's checks; no rate is added.
- k8s-service warns at start, and after a cluster changes, of an `excludeClusters` entry that is no registered cluster's id: such an entry leaves nothing out. A start that could not read the registry warns at the next cluster change.
- With `auth.impersonation.enabled` off the switch does nothing.

**When a cluster refuses the credential** (an expired or deleted token): the reads of that cluster answer 502, the console names the cluster and you stay signed in, so another cluster can be selected. An administrator replaces the kubeconfig or token in Admin → Clusters.

## 2. metrics-server

The node list, the Monitoring screen and the node drawer get usage data from `metrics.k8s.io`.
Without Prometheus, the optimization table uses point-in-time values from the same API.
Node CPU and memory usage match `kubectl top nodes`. The percentages use the node's allocatable resources, not its total capacity.
Kubeast requests the metrics list first. If the request succeeds, it stops there. Only a 404 or 403 prompts Kubeast to check API discovery for `metrics.k8s.io`. It uses discovery data from the past minute if available. Otherwise it sends one `GET /apis/metrics.k8s.io` as `kubeast:cache`, which the default `system:discovery` ClusterRole allows. Kubeast caches the discovery result for one minute per cluster, including failures.
If discovery omits `metrics.k8s.io`, Kubeast tells every user that metrics-server is unavailable and skips metrics list requests for that minute. If discovery itself fails, each user gets the cluster's response to their metrics request. A new metrics-server installation shows up within two minutes. Check: `kubectl get --raw /apis/metrics.k8s.io` returns 404 on a cluster without metrics-server.

- Install: [metrics-server chart](https://artifacthub.io/packages/helm/metrics-server/metrics-server) `3.14.0` (app 0.9.0), with `helm install metrics-server metrics-server/metrics-server --version 3.14.0 -n kube-system`.
  - On EKS, you can also use the metrics-server add-on.
  - For local clusters with a self-signed kubelet certificate, such as kind, use `--kubelet-insecure-tls`.
- Check: `kubectl --context <cluster> top nodes`

## 3. Prometheus

These read Prometheus:

- the graphs in the drawers (Pod, workload, Service, Namespace, node, HPA, Ingress)
- the dashboard metrics
- CPU p95 and memory max in the optimization table
- storage analysis

**You must turn on `features.prometheus.enabled: true` on the Kubeast side.** The chart default is off.

### How Kubeast finds it

- Kubeast first checks the cluster for a configured URL, then a configured Service. Next it checks `features.prometheus.url` and `features.prometheus.service` in that order. If none is set, it uses auto-discovery.
- To specify a Service, set "Service in the cluster" under Admin → Clusters → Edit, or set `features.prometheus.service` in the chart.
  - The format is `namespace/service:port`, the same as Lens and Headlamp.
  - If the API has a path prefix, use `namespace/service:port/path`. For example, a VictoriaMetrics cluster might use `monitoring/vmselect-main:8481/select/0/prometheus`.
  - Kubeast reads it through the API server proxy.
  - Kubeast follows a redirect only if it stays on the same API server under the same Service's proxy path. Each proxy request carries Kubeast's cluster credential and the user's identity. For any other redirect, the read returns 502 and explains why.
  - If the store or an authenticating proxy in front of it (such as kube-rbac-proxy) returns 401 or 403, Kubeast returns 502 with the store's message. It doesn't sign the user out or report a permission denial. If the API server itself refuses the proxy request, the response remains 403. For a store behind an authenticating proxy, register its URL and authentication.
  - The status API reports whether `/-/healthy` is reachable. It reads the response text to identify the store and returns prometheus or victoriametrics in `flavor`.
- **Auto-discovery in the cluster** has two steps:
  - ① By label, in all namespaces, in this order:
    - `kubeast.io/prometheus=true`. A Service with this label is the one read even while it does not answer: no other Prometheus takes its place, and the reads say why they fail
    - the prometheus chart server (`app.kubernetes.io/name=prometheus,app.kubernetes.io/component=server`, port 80)
    - Prometheus Operator's `prometheus-operated` (`operated-prometheus=true`), trying every port of the Service
  - ② If none is found, Services with `prometheus` in the name on **port 9090**, in the namespaces `monitoring` → `prometheus` → `jupyterhub` → `kube-system` → `gpu-operator` → `observability` → `default`.
  - Kubeast selects a Service that responds on `/-/healthy`. It caches the result per cluster for 10 minutes after a match, or 1 minute if the search found nothing, failed or timed out.
  - Discovery runs as the overview cache identity (`kubeast:cache`, `view`), so it must be able to read the Service list of every namespace (as in §1).
- **Central store** (a Prometheus-compatible API such as Thanos, Mimir or VictoriaMetrics): enter the URL, authentication, cluster label value and, for Mimir, the tenant in Admin → Clusters → Edit.
  The metrics below must then carry that cluster label.
  - **Addresses allowed** (this URL and the log store's in §14): private addresses and cluster DNS names work as they are. Cloud metadata (`169.254.169.254`, AWS's `fd00:ec2::254`, Alibaba Cloud's `100.100.100.200`, Azure's platform address `168.63.129.16`) and link-local addresses never do, in an IPv6 form either: a form counts as each IPv4 address it carries. k8s-service's own machine (`localhost`, `127.0.0.1`) and addresses nothing answers on (multicast, `255.255.255.255`, `100::/64`) need their host in `features.clusterStoreAllowedHosts`; a non-empty list allows only the hosts on it (exact, or `.example.com` for the host and its subdomains). The rule runs when the URL is saved and when k8s-service connects, where a refusal shows as the store's status. With a proxy in k8s-service's environment (`HTTP_PROXY`, `HTTPS_PROXY`, read from `kubeast-secrets` or the Secret of `secrets.existingSecret` — [Configuration](configuration.md)) the proxy resolves the store's name, so only the host as written is checked and the proxy decides what that name reaches; a host under `NO_PROXY`, read from the same Secret, connects directly and is checked when it connects. The model addresses work the same way.
  - Kubeast follows redirects only on the store's own host, such as an http to https redirect or a path behind a proxy. If the store redirects to another host, register the address that actually serves requests. With authentication or a tenant set for the store, the redirect must also keep the port (the one other port allowed is http to https on the default ports, 80 to 443) and must not go from https to http; register the address the store answers on. With neither set, those redirects are followed.
  - `features.prometheus.url` and `features.logSearch.url` are the installer's and are not limited by the address list. Their redirects, and those of the trace, profile and alert stores set in chart values, are followed as usual while no authentication or tenant is set for the store. With one set, a redirect is followed only on the same host and port (or http to https, 80 to 443) and not from https to http; set the URL the store answers on.
  - A store that answers with part of the data, as Thanos Query does by default (`partial_response`) when a store behind it does not answer, names what is missing in `warnings`. The screens and the AI tools use the series that came, and k8s-service writes one log line a minute per cluster with the API path, how many warnings there were and the first.
  See [Operations — "Prometheus source" in dashboard quick actions](operations.md#overview-quick-actions-issues--optimization--storage).
  - **Grafana Mimir**: the URL is Mimir's address with its Prometheus prefix, `/prometheus` by default (`http://<mimir>/prometheus`). With multi-tenancy on, its default, Mimir answers a request without a tenant header (`X-Scope-OrgID`) with 401, so the store shows as unhealthy and the graphs are empty. For the deployment-wide store (`features.prometheus.url`), set the tenant in `features.prometheus.tenant`. For a cluster's own store, set the tenant next to its URL in Admin → Clusters → Edit (`prometheus_tenant`). If you leave it empty, Kubeast sends no tenant header for that store. A tenant without the cluster's own URL would be sent nowhere, and saving it is refused.
- **Through Grafana**: use this when the store's query API is not exposed and exists only as a Grafana data source.
  - URL: Grafana's data source proxy, `https://<Grafana>/api/datasources/proxy/uid/<data source UID>`.
  - Authentication: a Grafana service account token (Viewer, bearer).
  - Kubeast's queries are GET, except that a store reached by its own address gets a query whose encoded request path (`/api/v1/query?…` or `/api/v1/query_range?…`, its parameters included) is longer than 4096 characters, about 3,000 characters of PromQL or more (the AI's metric checks with `ai.anomalyWorkloadPeaks` send such queries), as a POST form. If a gateway in front of the store or in front of Grafana refuses such a POST, the check that sent it gets that error (Prometheus itself takes POST on these two endpoints). Checked with Grafana 12.3.1: its data source proxy passes a POST of `/api/v1/query` and `/api/v1/query_range` (200, also with an encoded path over 4096 characters) and refuses any other POST with 403 ("non allow-listed POSTs not allowed on proxied Prometheus datasource"), so a refusal comes from a path outside that list or from a gateway in front of Grafana. Through the API server's service proxy every query stays a GET (a POST there needs the `create` right on `services/proxy`, which the Read role does not have).
  - Query time is also bounded by Grafana's `dataproxy.timeout` (default 30 seconds).
  - Grafana OSS has no per-data-source permissions, so that token can read every data source. Handle it as a secret.
  - The log store (§14) works the same way.
- For installs that auto-discovery cannot find (other names or labels), put `kubeast.io/prometheus=true` on the Service or name the Service directly.

### Several metrics stores

A cluster can register more than one metrics store (`signal: metrics`, kind `prometheus`) through the stores API (`/api/v1/clusters/{id}/stores`), one of them the default: its address, header, tenant and cluster value are the cluster's old Prometheus fields, which are kept in step with it. A cluster that names a Prometheus URL or Service gets that default store when the database is migrated (00049), and a rollback reads the old fields as before.

- The dashboards module's query pool reads the store a query names with `source=` (a name of the cluster's stores; none is the default). A name the cluster has no store of is a 404 that lists the ones it has, and no other store answers it.
- The console's graphs, the AI's cause search, the console chat and the MCP console tools always read the default store, whatever the request says.
- Each store is read with its own header and tenant. An address behind the API server's proxy needs no header; an external one needs `resource.pod.read` on the cluster, as for the default store.
- Registering stores adds no background reads: nothing asks a store until a read names it, and the limits (a person's minute on the pool, `maxPerSignal` stores of a signal) are the same for every store.

### VictoriaMetrics

VictoriaMetrics serves the Prometheus query API as is, so the screens and the AI tools read it with the same queries (verified: v1.157.0 single-node and cluster versions, which return the same values as cluster 2's Prometheus).
The list below covers only the differences.

- **Discovery**: when there is no Prometheus, Kubeast finds the single-node version automatically. If there is a Prometheus, Prometheus comes first.
  - It looks first for the VM operator's `app.kubernetes.io/name=vmsingle` and the Helm chart's `app.kubernetes.io/name=victoria-metrics-single` labels, then for Services on port 8428 with `vmsingle` or `victoria-metrics` in the name.
  - The cluster version needs a tenant path, so it is not found automatically. Name the Service with its path (`monitoring/vmselect-<name>:8481/select/<tenant>/prometheus`), or use a central store URL (`http://vmselect-<name>.<ns>.svc:8481/select/0/prometheus`) with the cluster label value.
- **Alerting rules** (AI `metrics_rules`): the rules live in vmalert. `/api/v1/rules` returns them only when the single-node version or vmselect has `-vmalert.proxyURL=<vmalert URL>`.
  Without it, VM returns an empty list. Kubeast then looks at the store type and answers "this store does not serve rules", so that it does not wrongly say "no rules".
- **Scrape targets** (AI `metrics_targets`): when the single-node version scrapes by itself (`-promscrape.config`), Kubeast uses that list.
  - When it receives data through vmagent or remote write, the list is empty.
  - vmselect does not have that API and returns 400 `unsupported path requested`.
  - Both of these cases fall back to the `up` metric.
- **Metadata** (types and descriptions in AI `metrics_names`): stored by default from v1.137 (`-enableMetadata`). It is kept in memory only, so after a restart there are only names until it builds up again.
- **Cluster label injection**: for a store shared by several clusters, Kubeast inserts `cluster="<value>"` with the Prometheus parser. So MetricsQL-only syntax, such as `WITH` or `rate(x)` without `[d]`, is refused with 400.
- **A shared store needs each cluster's value**: when two registered clusters read the same address and tenant (the install's `features.prometheus.url` included), a cluster with no cluster label value in it is not read: a read answers 409 ("this store is shared with other clusters and this cluster has no cluster value in it"), saving it that way is a 400, saving another cluster at an address that a cluster reads with no value is a 400 naming that cluster, and Admin → Clusters → Check shows the Prometheus row in red (see [Metrics and log stores that several clusters read](operations.md#metrics-and-log-stores-that-several-clusters-read) for how addresses are compared). A store that holds only this cluster's series needs no value. A store that holds more than one cluster's series needs it even when only one of those clusters is registered in Kubeast: without the value the reads carry no cluster matcher, so the Prometheus numbers, the optimization recommendations and the PVC usage can include the other clusters' series, and nothing refuses the read or turns the Check row red. The query answers then carry a warning and the Check row is yellow, when the store's kube_node_info shows more than one value of the cluster label. A store named as a Service in the cluster is read through that cluster's own API server and is not counted. A metrics store named as a Service takes no cluster value and no tenant, which a query through the API server does not apply: saving one is a 400. A registration saved that way earlier is read without them, its query answers carry a warning and the Check row is yellow; a person limited to namespaces on the cluster gets a 409. Name a store that holds several clusters (a Thanos Query in the cluster, say) by its URL with the cluster value, or clear the value and tenant of a Service that holds this cluster's series only.
  A store that holds a single cluster (no label value) gets the query as is, so MetricsQL works too.
  The label goes into the queries of a store named by its URL only, the cluster's own or the chart-wide `features.prometheus.url`. A Prometheus named as a Service is read without it, so name a store shared by several clusters by its URL.
- **When receiving OTLP**: VM stores dotted names as they are, so sending hostmetrics over OTLP needs `-opentelemetry.usePrometheusNaming`. With remote write, the collector already converts them.
- **Read users**: when reading through a Service in the cluster, put `<ns>/<service>:<port>` (without the path) in `auth.impersonation.viewerProxyServices`, the same as for Prometheus.

### Required metrics

| Metric | Produced by | Used by |
| --- | --- | --- |
| `container_cpu_usage_seconds_total`, `container_memory_working_set_bytes` (labels `namespace`, `pod`, `container`) | The kubelet's cAdvisor (`/metrics/cadvisor`) | Optimization table, Pod, workload, Service and Namespace drawers |
| `node_cpu_seconds_total`, `node_memory_MemAvailable_bytes`/`MemTotal_bytes`, `node_filesystem_avail_bytes`/`size_bytes` (`mountpoint="/"`), `node_load1`, `node_network_*_bytes_total`, `node_disk_*_bytes_total`, or the hostmetrics names below | node-exporter or OpenTelemetry Collector `hostmetrics` | Overview, node drawer |
| `kube_pod_info`, `kube_pod_container_status_restarts_total`, `kube_horizontalpodautoscaler_status_current_replicas` | kube-state-metrics | Overview, Namespace, workload and HPA drawers |
| `kube_deployment_spec_replicas`, `kube_statefulset_replicas` (labels `namespace` and `deployment` or `statefulset`) | kube-state-metrics | The AI tool `timeline`'s changes view with `ai.quietChanges`: each workload's replica counts over the window, in a named namespace. If those series are missing, `summary.notes.replica_history` reports the gap and the rest of the view still works. Check: `kube_deployment_spec_replicas{namespace="<ns>"}` in the Prometheus UI |
| `kube_pod_container_status_restarts_total`, `kube_pod_container_resource_limits` (`resource="memory"`, and with `with_peaks` also `resource="cpu"`) from kube-state-metrics; `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, `container_memory_working_set_bytes` from cAdvisor (labels `namespace`, `pod`, `container`); with `with_peaks` also `kube_pod_owner` and `kube_replicaset_owner` (labels `owner_kind`, `owner_name`, `owner_is_controller`; the pod's workload is read from the series whose `owner_is_controller` is `true`) | kube-state-metrics, the kubelet's cAdvisor | The AI's narrowing (`anomaly_rank`): restarts, CPU throttling, memory against the limit |
| `kube_pod_container_status_last_terminated_reason` (`reason="OOMKilled"`), `kube_pod_container_status_restarts_total`, `kube_pod_container_resource_limits` (`resource="memory"`), and of init containers `kube_pod_init_container_status_last_terminated_reason`, `kube_pod_init_container_status_restarts_total` and `kube_pod_init_container_resource_limits`, from kube-state-metrics; `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, `container_memory_working_set_bytes` from cAdvisor (labels `namespace`, `pod`, `container`) | kube-state-metrics, the kubelet's cAdvisor | With `ai.changeLimitEffect`: what a change of a container's resources did to the pods after it, in the AI's `timeline` changes view (`limit_effect`; a series that is not there leaves its value out) |
| `container_cpu_usage_seconds_total`, `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, and `container_pressure_cpu_waiting_seconds_total` where the kubelet exports it (labels `namespace`, `pod`, `container`, and the node in `node` or `instance`); `node_cpu_seconds_total` or `system_cpu_time_seconds_total{cpu,state}`; `node_pressure_cpu_waiting_seconds_total` | The kubelet's cAdvisor, node-exporter or hostmetrics | The AI's node neighbours (`get_node_metrics` with `node`): cores, throttling, waiting for a CPU, each CPU's busy share |
| `kubelet_volume_stats_used_bytes`/`capacity_bytes`/`available_bytes` | kubelet `/metrics`. The CSI driver must report volume stats; hostPath and local-path do not (N/A) | Storage analysis |
| `DCGM_FI_DEV_GPU_UTIL`, `DCGM_FI_DEV_FB_USED`/`FB_FREE`, `DCGM_FI_DEV_MEMORY_TEMP`, or dcgm-exporter 4.9.0's names `DCGM_FI_DEV_GPU_UTIL_RATIO` (a 0 to 1 ratio, shown as a percent), `DCGM_FI_DEV_FB_USED_BYTES`/`FB_FREE_BYTES` (bytes, shown in MiB), `DCGM_FI_DEV_MEMORY_TEMP_CELSIUS` | NVIDIA DCGM exporter | GPU screens |
| `nginx_ingress_controller_request_duration_seconds_bucket` | ingress-nginx controller | Ingress drawer latency (P50/P95/P99) |
| Metrics OpenCost exports | OpenCost (§4) | Cost |

**Per-node values in the node drawer**: the drawer picks a node's values only when the `instance` of the node-exporter series is **the node name or a node address (InternalIP, ExternalIP)**, with or without a port.

- The default `instance=<node IP>:9100` of the two charts below matches as is.
- With any other format, for example the node-exporter pod IP, the node drawer's cards and 24-hour trend look empty. They are not filled with another node's values.
  In that case, change `instance` to the node name (`__meta_kubernetes_pod_node_name`) with `relabelings` in the scrape config.
- Disk and network I/O are the sum over that node's devices. Network leaves out `lo` and the virtual devices of pods, bridges and overlays (`veth*`, `cali*`, `cilium*`, `lxc*`, `docker*`, `br-*`, `cni*`, `flannel*`, `vxlan*`, `tunl*`, AWS `eni<11 hex>` and the like), which carry the same traffic again. The disk percentage is the root filesystem (`mountpoint="/"`) alone.
- Values that add up the whole cluster, as on the dashboard, are not affected.

**OpenTelemetry `hostmetrics` instead of node-exporter**: every node query is "node-exporter expression `or` hostmetrics expression", so Kubeast shows whichever is in the store. If both are, node-exporter wins. There is no setting to choose.
What to match when you use hostmetrics:

- **Names**, as the Prometheus-style name conversion writes them:
  - `system_cpu_time_seconds_total{state}` and `system_cpu_logical_count`. CPU utilization = 1 − idle seconds ÷ logical CPU count, the same calculation as node-exporter.
  - `system_memory_usage_bytes{state="used"}` and `system_memory_limit_bytes`
  - `system_filesystem_usage_bytes{mountpoint="/",state}`
  - `system_cpu_load_average_1m`
  - `system_network_io_bytes_total{direction,device}`
  - `system_disk_io_bytes_total{direction,device}`
  - The OTel `prometheus_remote_write` exporter (named `prometheusremotewrite` before 0.162) and Prometheus's OTLP receiver use these names by default. When sending OTLP to VictoriaMetrics, pass `-opentelemetry.usePrometheusNaming`; by default VictoriaMetrics keeps dotted names.
- **Turn on `system.memory.limit`** (off by default): memory utilization = `used ÷ limit`.
  With the receiver's MemAvailable gate (on by default from 0.137), `used` = total − MemAvailable. This is the same value as node-exporter's `1 − MemAvailable/MemTotal`.
  The states do not add up to the total, so do not divide by their sum.
- **Node label `k8s_node_name`** = node name: turn the resource attribute `k8s.node.name` (downward API `spec.nodeName`) into a label.
  Use `resource_constant_labels.included: [k8s.node.name]` of `prometheus_remote_write`, or `promote_resource_attributes` for Prometheus OTLP.
- **Right after upgrading the collector**: the collector version goes into the label `otel_scope_version`, and a stopped collector sends no end marker.
  So for a few minutes after the upgrade (the lookback window, default 5 minutes), the same series exists twice.
  Kubeast's node queries count only one with `max without (otel_scope_name, otel_scope_version)`. Do the same in dashboards and alerting rules that use `sum` directly. On dev, 0.162.0 → 0.163.1 showed the sum doubled for 7 minutes.
- **Host reads**: mount the host `/` read-only at `root_path: /hostfs`, the same as the hostMetrics preset of the opentelemetry-collector chart.
  - Network values are the node interfaces' only with `hostNetwork: true`. Otherwise they are the collector pod's own traffic, so turn off the `network` scraper in that case. Kubeast then hides that cell.
  - Disk leaves out the same devices as node-exporter's default exclusions (partitions, loop, ram).
- **Example**: [`deploy/kind/hostmetrics-collector.yaml`](../deploy/kind/hostmetrics-collector.yaml) (contrib 0.166.0, `scripts/kind-hostmetrics.sh`).

**Additional paths the AI tools read**: the Prometheus discovery tools use the same store and the same cluster scope as the queries.
All are GET, so they can also be read through the Grafana data source proxy.

- `/api/v1/label/__name__/values`, `/api/v1/labels` and `/api/v1/label/<name>/values`. These always go with `start` and `end`, such as the last hour. For a store shared by several clusters, the cluster label goes in `match[]`.
- `/api/v1/metadata`. When it is absent, the tools return names only.
- `/api/v1/rules`. On VictoriaMetrics, only when the query side has `-vmalert.proxyURL`. Otherwise the answer is "this store does not serve rules" (see the VictoriaMetrics section above).
- `/api/v1/status/tsdb` (the dashboards inspector's "heaviest metric names", read when pressed, kept five minutes), only for the cluster's own store and only for a person whose grant covers the whole cluster. A store shared by several clusters shows other clusters' names, so it is not read; neither is a Service whose registered cluster value or tenant is not applied to queries.
- `/api/v1/targets`, only for the cluster's own store. A store shared by several clusters, a store with an empty list, or a store without that API uses the `up` metric instead.

### Namespace labels (the dashboards' query pool with `namespaceScope`)

A read held to a grant's namespaces keeps to the series whose namespace label (`features.prometheus.namespaceLabel`, `namespace` by default) is one of them. That holds only when the label is the namespace of the object a series is about. A collector that exports metrics of other namespaces' objects and is scraped with `honor_labels: false` (Prometheus's default) gets its own namespace in `namespace` and the object's in `exported_namespace`: the ingress-nginx controller (`nginx_ingress_controller_requests{namespace="ingress-nginx", exported_namespace="shop", ingress=…, host=…}`), cert-manager, a blackbox exporter, or a kube-state-metrics installed without `honorLabels: true`.

- A grant of such a collector's namespace reads every namespace's objects through its series: give a grant limited to namespaces no collector's namespace (such as `ingress-nginx` or `monitoring`), or set `features.prometheus.exportedNamespaceLabel: exported_namespace`, which adds a second matcher, `exported_namespace` one of the grant's namespaces or none, so the collector's series of other namespaces' objects are not read.
- The other way round, a pod scraped with `honor_labels: true` writes its own `namespace` label: a series it labels with another namespace is read by that namespace's grant. Scrape with `honor_labels: true` only the targets that write the object's namespace, such as kube-state-metrics.

prom-label-proxy and OpenShift's monitoring hold queries to a namespace on the same premise.

The other labels of a series a grant reads are shown as the store keeps them, names from other namespaces included: see [Features](features.md#roles-and-permissions--what-the-built-in-roles-can-do-and-who-they-act-as-in-the-cluster).

### Exemplars (the dashboards' exemplar points)

A dashboard's time series panel draws the exemplars of a query whose Exemplars toggle is on, as points that open their trace, where the cluster's signal links are on ([Dashboards — Exemplars](dashboards.md#exemplars)). The query pool reads them from `/api/v1/query_exemplars` with the panel's range, as the person and held to a limited grant's namespaces like its other reads. The target side needs three things:

- **Exemplar storage in Prometheus**: start it with `--enable-feature=exemplar-storage`, still a feature flag in Prometheus 3. It keeps `storage.exemplars.max_exemplars` exemplars (100 000 by default) in memory, about 100 bytes each when an exemplar holds only a trace ID, and in the WAL. kube-prometheus-stack sets the flag with `prometheus.prometheusSpec.enableFeatures: [exemplar-storage]` and the prometheus-community/prometheus chart with `server.extraFlags` (from the charts' values, not run here).
- **Something that sends exemplars**: an application whose Prometheus or OpenTelemetry client attaches the trace ID to its histogram or counter samples, or a collector that makes metrics of spans with exemplars, such as the OpenTelemetry Collector's span metrics connector or Tempo's metrics-generator (`span-metrics`). Kubeast reads the trace ID from the exemplar's label `trace_id`, `traceID`, `traceId` or `TraceID`, when it is 16 or 32 hex digits.
- **An OpenMetrics scrape, or remote write with exemplars**: Prometheus takes exemplars from a target that answers in the OpenMetrics text format, which it asks for first by default (`scrape_protocols`); a target that answers in the classic text format sends none. A sender over remote write sets `send_exemplars: true`.

How it looks when one is missing: with the signal links off, a panel draws no points and "Show the queries" says why; a Prometheus without the flag, or with no exemplars in the range, answers none and the panel draws none; VictoriaMetrics does not serve the API, and the panel says the exemplars could not be read ("not served by this metrics store"). The dev stack's example is `deploy/kind/second-cluster.yaml` (the flag) with `deploy/kind/tracing-tempo.yaml` (span metrics sent with exemplars).

Check, for a metric that has them:

```bash
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/api/v1/query_exemplars?query=<metric>&start=$(($(date +%s)-3600))&end=$(date +%s)"
```

An answer whose `data` lists `exemplars` with a trace ID label is what the panel draws.

### Examples

- **prometheus-community/prometheus chart**: [`prometheus-values.yaml`](../deploy/examples/target-cluster/prometheus-values.yaml).
  The server Service is found by label, so the namespace and port (default 80) do not matter. The example sets 9090 to match the Read proxy value (`viewerProxyServices` in `cluster-values.yaml`).
  It adds OpenCost to the default scrape jobs (cAdvisor, kubelet, kube-state-metrics, node-exporter).

  ```bash
  helm install prometheus prometheus-community/prometheus --version 29.49.0 \
    -n monitoring --create-namespace -f deploy/examples/target-cluster/prometheus-values.yaml
  ```

- **kube-prometheus-stack** `92.3.0`: the operator creates the `prometheus-operated` Service (label `operated-prometheus=true`, port 9090; checked in the Prometheus Operator v0.94.1 source).
  Kubeast finds the Service by label in any namespace. The default ServiceMonitors also collect all the metrics (verified by rendering only).
  With more than one Prometheus resource in that namespace, `prometheus-operated` selects the pods of all of them, so queries go to one or another: name the Service of the one to read (such as `monitoring/<release>-kube-prometheus-prometheus:9090`) or put `kubeast.io/prometheus=true` on it.

### Check

```bash
kubectl --context <cluster> get svc -A | grep -i prometheus      # prometheus in the name, 9090
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/-/healthy"
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/api/v1/query?query=count(container_cpu_usage_seconds_total)"
```

In Kubeast, Admin → Clusters → Edit → Prometheus "Check connection" shows `Found inside the cluster: <ns>/<service>:<port>`. To open it to Read users, put this address in `viewerProxyServices` from §1.

AWS metrics read through a CloudWatch exporter are optional: [AWS metrics](aws-metrics.md). Without the exporter the Check line "CloudWatch exporter" reads Off and the AWS templates say "No data".

## 4. OpenCost (cost)

- To find OpenCost, Kubeast searches the `opencost`, `kubecost`, `monitoring` and `cost` namespaces for Services with `opencost` in the name and port 9003, and when none of those has one, every namespace for a port-9003 Service labelled `app.kubernetes.io/name=opencost` (the OpenCost chart sets it). It checks candidates at `/healthz` and caches a match for 10 minutes or a miss for 5 minutes.
  - It is read through the API server proxy with the same rules as a Prometheus Service (§3): a redirect only under its own proxy path, and its own 401 or 403, on `/healthz` too, is a 502.
  - A search that could not look (a Service list that failed, ran out of its time or was refused, or a `/healthz` that did not answer) is not "not installed": the screen, Admin → Clusters → Check and the AI say they could not check, and the search is asked again after 30 seconds. A refused list is the console's own read account's, not the person's.
- OpenCost's allocation answers do not name their currency. When its pricing is not in US dollars, set `features.cost.currency` to the three-letter code (`KRW`, `EUR`) so the Cost page and the optimization table label the amounts with it. Nothing is converted. One value applies to every cluster.
- **Requirement**: OpenCost reads Prometheus, and Prometheus must scrape OpenCost's `/metrics` back (the price and cluster metrics OpenCost exports are used in the allocation calculation).
- **Example**: [`opencost-values.yaml`](../deploy/examples/target-cluster/opencost-values.yaml) — values that make it read the Prometheus of the §3 example.

  ```bash
  helm install opencost opencost/opencost --version 2.5.35 \
    -n opencost --create-namespace -f deploy/examples/target-cluster/opencost-values.yaml
  ```

- **Check**: `up{job="opencost"}` is 1 in Prometheus, and the Kubeast cost page header shows `OpenCost <ns>/<service>:<port>`. OpenCost sets the prices: from the pricing API on a cloud, default prices elsewhere.

## 5. Policy reports (PolicyReport)

The PolicyReport and ClusterPolicyReport CRDs of `wgpolicyk8s.io/v1alpha2` and a tool that creates the reports must be present. Kubeast only reads the reports.

- **Kyverno**: the [Kyverno chart](https://kyverno.io/docs/installation/methods/) `3.10.0` (Kyverno 1.20.0) creates the CRDs and the reports.
  It aggregates report read access into the default `view` role, so Read can read them too.
  Reports appear only when there are policies, so start with a few Audit policies.
  Development values and example policies: [`deploy/kind/kyverno-values.yaml`](../deploy/kind/kyverno-values.yaml), [`kyverno-policies.yaml`](../deploy/kind/kyverno-policies.yaml).
- Reports from other tools that use the same CRDs are read too, but only Kyverno has been verified.
- **Trivy Operator** writes its own CRDs (`aquasecurity.github.io`: the reports of an image scan, ConfigAuditReport and others), not PolicyReports. Its documentation points to `trivy-operator-polr-adapter`, which turns them into PolicyReports (`wgpolicyk8s.io/v1alpha2`, its default; with its OpenReports output on instead, Kubeast reads nothing from it). Its reports are about each Trivy report's owner, so a Deployment's drawer lists the rows about the ReplicaSets of its running pods, and a CronJob's those about its running pods' Jobs, beside its own and its pods'. Read from Trivy Operator 0.36.1 and the adapter 0.11.5, not verified on a cluster.
- A result that picks its resources by label (`resourceSelector`, or the report's `scopeSelector`) goes on the drawer of each object whose labels match. For that the drawer reads the object's labels as the user; when the user may not, the drawer says those results could not be checked.
- A namespaced object's drawer, and the Policy Reports page and the AI's `policy_reports` narrowed to its Namespace, also list what the ClusterPolicyReports say about it, read as the user at most once a minute. When the user may not read them, or the grant is limited to namespaces, each says those results are not listed.
- **Check**: `kubectl --context <cluster> get policyreports -A`

## 6. GPU and DRA

| What | What Kubeast looks at | Used by |
| --- | --- | --- |
| NVIDIA device plugin | The node resources `nvidia.com/gpu` and `nvidia.com/mig-*` — also as `nvidia.com/gpu.shared` and `nvidia.com/mig-*.shared` when its sharing config sets `renameByDefault` — added together (each device of any is one GPU); in use is what `kubectl describe node` adds up under Allocated resources (the requests of the node's pods not Succeeded or Failed), and the requests of pods no node has taken are shown apart. The DaemonSet `nvidia-device-plugin-daemonset` (`kube-system`, `gpu-operator`, `nvidia-gpu-operator`) or `kube-system/nvidia-device-plugin`, or its helm chart's `nvdp-nvidia-device-plugin` (release `nvdp`) in `nvidia-device-plugin` (its README) or `nvidia` (Amazon EKS's guide); none of these is "not found", not unhealthy | GPU count and allocation, plugin status |
| GPU Feature Discovery | Node labels `nvidia.com/gpu.product`, `gpu.memory` (a number of MiB, shown with that unit), `mig.strategy` (`single` or `mixed` is MIG on; `none` or no label is off, and so is a node labelled `mig.capable` `false` whatever its strategy, as the GPU Operator labels a T4), `cuda.driver-version.*` or the older `cuda.driver.*` (driver version), `cuda.runtime-version.*` or `cuda.runtime.*` (CUDA version), `gpu.family`, `gpu.compute.*` | GPU model and memory, node drawer |
| AMD device plugin (ROCm `k8s-device-plugin`, AMD GPU Operator) | The node resources `amd.com/gpu` and, under its `mixed` naming strategy, the partition kinds `amd.com/<compute>_<memory>` (`amd.com/cpx_nps4`, `amd.com/spx_nps1` …), each device one GPU and counted as NVIDIA's are. The DaemonSet `kube-system/amdgpu-device-plugin-daemonset` (its manifest), `kube-system/amd-gpu-device-plugin-daemonset` (chart `amd-gpu`) or, for the GPU Operator, which names it after its DeviceConfig, one of `kube-amd-gpu`'s DaemonSets read with one list: `default-device-plugin` (the DeviceConfig `default` its Helm chart makes), else `gpu-operator-device-plugin` (the example's DeviceConfig), else the first by name of the others ending in `-device-plugin` | GPU count and allocation, plugin status |
| AMD node labeller | Node labels `amd.com/gpu.product-name`, `gpu.vram`, `gpu.driver-version`, `gpu.family` — or the `beta.amd.com/gpu.*` copies, or `amd.com/gpu.<name>.<value>` when the node's GPUs differ | GPU model, memory and driver, node drawer |
| Intel GPU plugin | The node resources `gpu.intel.com/i915` and `gpu.intel.com/xe`, counted as NVIDIA's are; `gpu.intel.com/monitoring` (`i915_monitoring`, `xe_monitoring`) and the `millicores`, `memory.max` and `tiles` of plugins up to v0.32 are not devices and not counted. The DaemonSet `intel-gpu-plugin` in `default` or `kube-system` (its kustomize base) or `inteldeviceplugins-system/intel-gpu-plugin-gpudeviceplugin-sample` (its operator with the example's and chart's GpuDevicePlugin) | GPU count and allocation, plugin status |
| Intel NFD rules | Node labels `gpu.intel.com/product`, `gpu.intel.com/family` (no memory or driver label) | GPU model, node drawer |
| time-slicing settings | The ConfigMaps `time-slicing-config`, `nvidia-plugin-configs`, `time-slicing` in `gpu-operator`, `nvidia-gpu-operator` or `kube-system`. When none is there, the ConfigMaps NVIDIA's documents name in the namespace its device plugin was found in: `time-slicing-config-all` and `time-slicing-config-fine` (the GPU Operator's examples) in `gpu-operator` or `nvidia-gpu-operator`, `nvidia-plugin-configs` (the device plugin chart's README) in `nvidia-device-plugin` or `nvidia` — asked only when GPU Feature Discovery's labels say the GPUs are shared or no NVIDIA GPU node carries them. Only a ConfigMap with a `timeSlicing` section counts, and when every NVIDIA GPU node's labels give a replica count of 1 or less it reads as off. A ConfigMap or plugin DaemonSet the person may not read is shown as not read, not as off or not found. Time-slicing also reads as on, without a ConfigMap, when an NVIDIA GPU node's `nvidia.com/gpu.replicas` is above 1, unless its `nvidia.com/gpu.sharing-strategy` names another strategy (`mps`) | Time-slicing on or off, its ConfigMap and replicas |
| DCGM exporter | The `DCGM_FI_DEV_*` metrics in the §3 table with the labels `UUID` (or `uuid`), `hostname` (`Hostname` before dcgm-exporter 4.6.0), `gpu`, `modelName`, and the GPU's pod as `exported_pod`/`exported_namespace` when the scrape renamed them (`honor_labels: false` and a target with its own `pod` label), else `pod`/`namespace`; the GPU Dashboard names a GPU's pod only when the pod asks for GPUs or an allocated ResourceClaim is reserved for it (DRA), so an exporter's own pod on an idle GPU is not named. The metrics are read under both the names before dcgm-exporter 4.9.0 and its 4.9.0 names (DCGM 4.7's, in bytes and a 0 to 1 ratio), converted to the old units (percent, MiB, °C), and where both names have the same labels the old name's series is read, so an exporter of either version, or GPUs of both, give the same numbers. A memory temperature of 0 counts as unreported, just like a missing series in 4.9.0. dcgm-exporter 4.8.4 writes 0 when a GPU such as a T4 reports no memory temperature | Utilization, memory, temperature, each GPU pod's utilization |
| DRA | `resource.k8s.io` (v1 on 1.34+, v1beta2/v1beta1 on 1.32–1.33, v1alpha3 on 1.31), chosen through API discovery; the lists and their live updates (watch) of the four kinds, and for the drawers the ResourceClaims (Used By, Device allocations) and the namespace's pods (Using Pods, Related ResourceClaims), and for the GPU Dashboard the ResourceClaims' `status.reservedFor` pods and, when a claim holds a device, the ResourceSlices (500 at a time, 10,000 at most) to name the pools none of them publishes, or to say that they were not read, all as the user — `view` and `kubeast:cluster-reader` cover them | DeviceClass, ResourceClaim, ResourceClaimTemplate, ResourceSlice |

With the NVIDIA GPU Operator, all of the above comes in at once. The companies are the three Kubernetes' "Schedule GPUs" names; other accelerators (`habana.ai/gaudi`, `aws.amazon.com/neuron` …) are not counted as GPUs, and utilization, memory and temperature come from NVIDIA's DCGM exporter only. This section is based on the code and has not been verified on a real GPU cluster; the counts, labels and metric labels above are checked on a kind node given `nvidia.com/gpu` and `nvidia.com/mig-1g.5gb` as extended resources and a stand-in exporter (e2e `number-check-gpu.spec.ts`), and AMD's and Intel's on two Node objects without a kubelet given their resources and labels (e2e `number-check-gpu-vendors.spec.ts`).

- **Check**: `kubectl describe node <node>` (Allocated resources), `kubectl get node <node> --show-labels`, and in Prometheus `DCGM_FI_DEV_GPU_UTIL` (`DCGM_FI_DEV_GPU_UTIL_RATIO` from dcgm-exporter 4.9.0) with its labels.

## 7. APIs shown when present

Without the CRD, Kubeast answers with an empty list and "not installed" (`X-Kubeast-Not-Installed`).

| Screen | What must be present |
| --- | --- |
| VerticalPodAutoscalers | The `autoscaling.k8s.io/v1` CRD. The VPA recommender fills in the recommendations. The MinReplicas and OOMSeconds columns and the startup boost, OOM and memory aggregation fields need the CRD of vertical-pod-autoscaler 1.7.0 or later (`vpa-v1-crd-gen.yaml`); with an older one they show "-" |
| Gateway API | The `gateway.networking.k8s.io/v1` CRDs (GatewayClass, Gateway, HTTPRoute, etc.) and an implementation |
| Guided checks, Routes step | One press reads, as the person, `list` of Services, HTTPRoutes (when Gateway API is served) and Ingresses in the alert's namespace, `get` of the Deployment, StatefulSet or DaemonSet of that name, `list` of IngressClasses (only when an Ingress of the workload is found), and `get` of at most three Gateways of that namespace and three GatewayClasses. A kind the person's role cannot read is left out with a note. `kubeast:cluster-reader` and the `view` role already permit these reads. |
| Gateway policies | CRDs labelled `gateway.networking.k8s.io/policy` (GEP-713), or the default list: BackendTLSPolicy; Envoy Gateway (BackendTraffic, ClientTraffic, Security, EnvoyPatch and EnvoyExtension Policy of `gateway.envoyproxy.io`); Istio (AuthorizationPolicy, RequestAuthentication, PeerAuthentication, Telemetry, WasmPlugin, EnvoyFilter, DestinationRule). The Read group reads the Gateway API's own policy kinds through `kubeast:cluster-reader`; another implementation's kinds need its installer's `aggregate-to-view` ClusterRole or a custom role, or the page shows them refused. The default list was read from the CRDs of Envoy Gateway 1.5 and Istio 1.28; Envoy Gateway 1.10.0 has the same five kinds. Istio 1.32 adds TrafficExtension (`extensions.istio.io`), which the list does not hold: add `extensions.istio.io/trafficextensions` to `gatewayApi.policyKinds`. kgateway's TrafficPolicy, ListenerPolicy and BackendConfigPolicy (`gateway.kgateway.dev`) carry the GEP-713 label (kgateway 2.5.2), so they are found with no value. The Target column reads `targetRefs` (or `targetRef`) and `targetSelectors`, where Envoy Gateway and kgateway pick the objects of a kind by their labels: such a target shows the kind and its label selector as kubectl prints it, with `*/` in front when it reaches every namespace, or the namespace selector and `/` when it reaches the namespaces that selector picks |
| Admission Policies | ValidatingAdmissionPolicy (`admissionregistration.k8s.io/v1`) and MutatingAdmissionPolicy (`admissionregistration.k8s.io/v1`). Clusters that do not serve them show "not installed". The Read group reads policies and bindings through `kubeast:cluster-reader`, which `view` does not have. It was added 2026-10-22, so re-apply the RBAC on clusters where it was applied before that |
| Ingress drawer latency | The ingress-nginx controller with its metrics on (chart values `controller.metrics.enabled` and `controller.metrics.serviceMonitor.enabled`, with the label kube-prometheus-stack selects in `controller.metrics.serviceMonitor.additionalLabels`) and scraping of `nginx_ingress_controller_*` from §3. The Ingress's namespace is read from `exported_namespace`, and from `namespace` where there is no `exported_namespace` (a scrape with `honorLabels: true`). ingress-nginx was retired in March 2026: its repository is archived and it gets no more releases or security fixes, so this is for clusters that run it already |
| Network Path page (`GET /api/v1/cluster/networkpath`) | Nothing to install: it reads Ingresses, IngressClasses, Services, EndpointSlices, pods, Namespaces, NetworkPolicies and, where Gateway API is installed, Gateways, HTTPRoutes, GRPCRoutes and ReferenceGrants, as the user. An object the user cannot `get` or `list`, or one in a namespace outside the grant, shows as not visible. A Gateway start lists the routes of every namespace, 200 at a time and at most 2 000 of a kind; where the user may not, the page says routes are missing. The NetworkPolicy hop reads what "Check a connection" reads; without a named sender, where a policy of the namespace limits ingress, it lists the Service's pods (or reads up to 20 by name for a Service without a selector), and it cannot say every sender is allowed where policies of Cilium, Calico or the network-policy-api are there |
| NetworkPolicy view and check (Pod and workload drawers, AI tool `network_policy_check`) | Nothing to install: it reads NetworkPolicies, pods, Services, workloads and Namespaces as the user. Whether policies are enforced is up to the network plugin (kind's kindnet, Calico and Cilium do; check yours). A rule that selects namespaces by labels needs `get` on those Namespaces; without it the answer is unknown. Cilium (`cilium.io`), Calico (`projectcalico.org`, or `crd.projectcalico.org` without its API server) and network-policy-api (`policy.networking.k8s.io`) policies are found through discovery and counted with `list` (count unknown without it), not evaluated |
| RBAC tab of the Cluster View's pod window, AI tool `pod_rbac` | Nothing to install: it reads the ServiceAccount, the RoleBindings of the pod's namespace, the ClusterRoleBindings and the roles they name as the user (`get` and `list` on those kinds, which `kubeast:cluster-reader` gives the Read group). What the cluster refuses is named on the tab and the rest still shows. **Check**: `kubectl auth can-i --list --as system:serviceaccount:<namespace>:<account> -n <namespace>` lists what the tab adds up with "Include broad" on |
| AI tool `gitops_status` | The `applications.argoproj.io` CRD (Argo CD). It exists only on clusters where Argo CD is installed, so with a central Argo CD, call it on the management cluster. Otherwise the tool answers unavailable. The reader's RBAC (`applications.argoproj.io` get/list) is the ceiling |

## 8. Kubernetes version requirements

This section and §15 list what each feature needs of a cluster's version. The Kubernetes versions Kubeast is tested and fixed on are in the [Support policy](support-policy.md#kubernetes-and-helm).

| Feature | Requirement |
| --- | --- |
| Apply without restart (Pod `resize` subresource) | API server 1.35 or later |
| DRA screens | 1.31 or later (§6) |
| Upgrade readiness check | Target = server minor + 1 (no requirement) |
| Live lists opened as a watch list (`sendInitialEvents`, the API server's `WatchList` feature, on by default in 1.32 and from 1.34) | None: an API server that refuses it (1.27–1.31 and 1.33 by default) returns 422, and one that takes it and sends no bookmark leaves three watch lists in a row at 2 s with no event in the last second; either way k8s-service opens that cluster's live lists as a plain watch for 10 minutes before it asks again. Check: `kubectl get --raw '/api/v1/namespaces/default/configmaps?watch=1&sendInitialEvents=true&resourceVersionMatch=NotOlderThan&resourceVersion=0&allowWatchBookmarks=true&timeoutSeconds=1'` ends with a `BOOKMARK` whose annotations hold `k8s.io/initial-events-end` |

## 9. Node shell

When the node shell is on (`nodeShell.enabled`, Admin only), Kubeast creates the namespace `kubeast-node-shell` on the target cluster, with the Pod Security `privileged` label.
It then starts a privileged pod on the chosen node, with hostPID, hostIPC, hostNetwork and the host `/` mounted.

- If a policy (Kyverno, Gatekeeper, etc.) blocks privileged pods in that namespace, it needs an exception.
- The node must be able to pull the image (`nodeShell.images`, default `docker.io/library/busybox:1.38.0`). On an air-gapped network, enter your internal mirror address.
- The user must be an Admin (cluster-admin) of that cluster.

Kubeast deletes the shell pod when the shell ends. The pod has a `kubeast.io/node-shell-id` label. Its `kubeast.io/node-shell-owner` annotation identifies the k8s-service pod that opened it. Kubeast must first save the shell row in the database. If the write fails, it refuses the shell with "node shell row not saved" before creating a pod.

If the owning k8s-service pod dies before cleanup, for example after running out of memory or losing its node, another k8s-service pod deletes the shell pod one to two minutes later. It acts as the person who opened the shell, using the same `get` and `delete` permissions on pods in the namespace. If a k8s-service pod can't write its node shells to the database for 45 s, it closes them itself first. This prevents another pod from deleting a shell that's still in use.

If the cluster is unreachable or refuses deletion because the user's binding was removed, k8s-service logs the failure and retries later. The pod ends no later than `nodeShell.timeoutSeconds` (3600 s). Retries stop and the row is discarded 150 s after that deadline. If you remove the cluster from Kubeast, its rows are discarded immediately and the shell pods end at their deadlines.

The namespace stays after the first shell, still `privileged`.

- On any cluster, Kubeast refuses with a 403 anyone without `resource.node.shell` who tries to change anything in it (a pod, a workload, the Namespace object) or to exec, attach or read log files in its pods, on screens, the API, AI tools and MCP. Reads stay.
- That limit is Kubeast's. Kubeast installs nothing on the target cluster to enforce it, and the Write group's `edit` is bound cluster-wide, so Kubernetes itself still lets that group, or anyone using the cluster directly, create pods there. Recommended on a cluster that restricts its other namespaces:
  - An admission policy (ValidatingAdmissionPolicy, Kyverno, Gatekeeper) that allows pods in this namespace only for the groups you give the node shell to: `kubeast:admin` and `kubeast:role:<name>` of a custom role holding it.
  - If the node shell is not used, turn it off (`nodeShell.enabled`) and delete the namespace.

## 10. Log files inside containers

Kubeast runs only `ls` and `tail`, through `pods/exec` as the user's identity.

- The container image must have `ls` and `tail` (distroless gives 422).
- For the Read group to use it, each namespace in `features.logFiles.namespaces` needs a `pods/exec` binding. It is part of the §1 render (`templates/logfiles-rbac.yaml`).

## 11. Deprecated API item of the hygiene and upgrade checks

The "Clients still calling deprecated APIs" item reads the API server's `/metrics` (`apiserver_requested_deprecated_apis`).
This needs a non-resource URL permission (`nonResourceURLs: ["/metrics"]`, `get`), so the item is filled only when the check runs as cluster-admin (Kubeast Admin). Without the permission, only that item shows a collection failure.
The numbers are those of the one API server that answered the read: where the cluster has several, no finding does not mean no client calls a deprecated API.

The kube-proxy settings check reads the ConfigMaps `kube-proxy` and `kube-proxy-config` in `kube-system`, and the `--proxy-mode` flag of the `kube-proxy` pods there. k3s runs kube-proxy inside its own process: there the check reads `--kube-proxy-arg proxy-mode=ipvs` from each Node's `k3s.io/node-args` annotation. Where none of the three can show the mode, no finding does not mean ipvs is not in use.

### Wider issue check and reliability checks (both off by default)

Nothing is installed or watched. With `features.issuesWider` the Dashboard's Issues check also reads, as the person who asks, when it runs:

- the pods' scheduling condition (the pods are read anyway);
- `list` of ConfigMaps, Secrets, ServiceAccounts and PersistentVolumeClaims **as metadata only** (names; the lists ask for no data field), in at most 30 namespaces that hold a pod that has not started, to find what such a pod names that does not exist (an image pull secret only for a pod whose pull failed);
- `list` of Ingresses and, in their namespaces, metadata of Services;
- `list` of `certificates.cert-manager.io`, `applications.argoproj.io`, `gateways` and `httproutes.gateway.networking.k8s.io` and `scaledobjects.keda.sh`, each only where the API is served (a kind that is not served adds nothing; a kind the person may not list is named in a Collector row).

With `features.hygiene.reliabilityChecks` the Cluster Hygiene report also lists, 500 at a time, Deployments, StatefulSets, DaemonSets, CronJobs, Jobs, ServiceAccounts, PersistentVolumes and PersistentVolumeClaims (it keeps only what the checks read), lists Ingresses, StorageClasses and, where the API is served, Gateways (`gateway.networking.k8s.io`), and lists ConfigMaps and Secrets of every namespace **as metadata only** (names, labels, annotations; the lists ask for no data field and the annotations are not kept), to find those nothing names: a pod, a workload, Job or CronJob template, a ServiceAccount's pull secrets, an Ingress or Gateway certificate, a PersistentVolume's or StorageClass's CSI secrets name one, or cert-manager made it for a Certificate (annotation `cert-manager.io/certificate-name`). A list the person may not read is named in the report's collection list and its checks are skipped.

## 12. Argo CD guard

Badges and warnings appear only when objects Argo CD deployed carry the tracking annotation `argocd.argoproj.io/tracking-id`. This is the default tracking method of Argo CD 3.x.
For installs that use the label method (`app.kubernetes.io/instance`, etc.), put that key in `gitops.argocd.instanceLabel`.
Argo CD itself does not have to be on the target cluster.
In `mode: block` the guard reads each target as the user before the write (`get`; `list` for an AI delete of everything of a type), so someone who may change an object but not read it is refused.

- **Verification** (e2e `argocd-real.spec.ts`): a Deployment actually synced by an Argo CD 3.6.3 core install (`scripts/kind-argocd.sh`, podinfo chart 6.17.0) carries the annotation `<app>:apps/Deployment:<NS>/<name>`. On that object:
  - Kubeast blocks deleting and rolling back with 409, and writes a `k8s.gitops.refuse` row.
  - The drawer shows a badge.
  - `gitops_status` reads that Application the same as kubectl does.

## 13. Alertmanager or Grafana alerting (Alerts inbox · alerts → AI investigation)

The inbox and investigations start with a webhook sent by Alertmanager or Grafana alerting. Kubeast does not install an alerting engine and does not create alerting rules.

- **Where to send**: `POST <Kubeast URL>/api/v1/alerts/webhook?cluster=<Kubeast cluster ID>`. The cluster ID is the ID in Admin → Clusters. Use a separate receiver (or `cluster` value) for each cluster.
- **Authentication**: `Authorization: Bearer <ALERT_WEBHOOK_TOKEN of kubeast-secrets>`. The chart creates the token and keeps it on upgrade. With `secrets.existingSecret`, you must put it in that Secret.
  - That token posts for any cluster, so whoever can read one cluster's Alertmanager config can post alerts for the others.
  - Each cluster also has its own token, which posts for that cluster only and does not reveal the shared one: `printf %s '<cluster ID>' | openssl dgst -sha256 -hmac '<ALERT_WEBHOOK_TOKEN>' -r | cut -d' ' -f1`.
  - Both work by default, so receivers already set up go on working. Move each receiver to its cluster's token, then set `features.alertInvestigation.webhookClusterTokensOnly: true` to refuse the shared one (401, audit `alert.webhook.refuse` with `after.reason: shared token refused`).
- **Inbox**: received alerts, whatever their severity, firing or resolved, stay in the Alerts menu as one row per alert (same cluster, fingerprint and `startsAt`).
  - Resolution notices are needed, so keep `send_resolved: true` (the webhook default).
  - Alertmanager does not send the `endsAt` of firing alerts in the webhook. So an alert that receives nothing for `features.alertInvestigation.inbox.staleAfterHours` after the last receipt shows as "Status unknown". The default is 8, twice `repeat_interval`.
  - When the alert store of §14 (`features.alertStore`) is set for that cluster, the screen also shows Alertmanager's current state (firing, silenced, inhibited, absent).
- **Alerts that are investigated**: those with `status=firing` and a `severity` label in `features.alertInvestigation.severities` (default critical, warning).
  - The same cluster and fingerprint is not investigated again within `dedupeHours` (default 24). Alertmanager resends every `repeat_interval` (default 4h).
  - Resolved alerts are not investigated. They are used only for the inbox's resolved mark.
- **`namespace` label**: when present, the investigation is limited to that namespace (the token's `ns`). Without it, the investigation reads the whole cluster.
- **Kubeast side**:
  - `features.alertInvestigation.enabled: true`. `auth.impersonation.enabled` and `ai.enabled` must also be on, or the chart render fails.
  - One model: the default model or `model`.
  - The investigator identity RBAC of §1 on the target cluster.

```yaml
# Alertmanager v0.35.1 — receiver example (token from a file)
receivers:
  - name: kubeast
    webhook_configs:
      - url: https://kubeast.example.com/api/v1/alerts/webhook?cluster=prod-1
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/kubeast/token
```

- **Grafana alerting**: create a webhook contact point (Contact point → Webhook) with the URL as above, Authorization header scheme `Bearer`, and the token as credentials.
  - Grafana 13's webhook body (`version` "1") also has the fields Kubeast reads, under the same names, so it is accepted as is. The fields are `status`, `labels`, `annotations`, `startsAt` and `fingerprint` of `alerts[]`, and `externalURL`.
  - Use notification policies to send each cluster to its contact point.
  - Put `severity` (and `namespace` if needed) in the rule labels.
- **Check** whether the alert appears in the Kubeast Alerts menu, and whether an investigation row appears in Admin → Investigations. If the severity filter drops the alert, there is no investigation row.
  - The webhook response `{accepted, duplicate, filtered, skipped, capped, resolved, automatic_off, stored}` is left in the Alertmanager log.
  - An alert's `generatorURL` and the message's `externalURL` are kept only when they are http or https URLs with a host. Any other value is stored empty, and ai-service logs a warning naming the field and its scheme.
  - Leave `max_alerts` unset (0 = every alert). Kubeast keeps every alert of a message and starts at most 100 new investigations per message itself; the alerts Alertmanager cuts with `max_alerts` never reach the inbox.
  - The full development example is [`deploy/kind/alertmanager.yaml`](../deploy/kind/alertmanager.yaml).
  - For Grafana, see `scripts/kind-grafana.sh` and e2e `grafana.spec.ts`, where an alert sent by a contact point test is investigated.

## 14. Log store (log search)

Kubeast only reads these Loki APIs, all with GET, so the Grafana data source proxy works too:

- `query_range`, also for metric queries from the AI's `logs_query`, which may read it a second time with the configured namespace label; `labels` is also read for the level of the lines a count by error words found
- `labels`
- `label/<name>/values`
- `patterns`
- `index/stats`, for the AI's narrowing (`anomaly_rank`) before its log checks, and for `logs_query` when `features.logSearch.queryMaxBytes` is set

It does not install Loki or a collector.

Patterns (`logs_patterns`) need `pattern_ingester: enabled: true` in Loki. Without it, only that tool answers "none".
Loki returns only patterns with 30 or more lines in the window, for the last 3 hours.

The narrowing's log checks (`anomaly_rank`):

- They ask `index/stats` for the namespace's streams over the window and the one before first. Past `features.anomalyRank.logMaxBytes` (10 GiB), or when Loki does not serve it, both checks are listed as not run.
- When `index/stats` counts no line, one `query_range` of a single line over the same two windows says whether there is one, and with no line there either both checks are listed as not run. The index leaves out the lines Loki's ingesters hold and have not flushed yet, and a Loki run as one process (`-target=all`) asks no ingester for it, so a recent window can count none (Loki's `setupAsyncStore` in `pkg/loki/modules.go`). That read is made only then, once per answer, as a store query of its own when `maxQueries` leaves one; with none left the shapes and counts are read all the same, and when they show no line the error line check is listed as not run.
- The error shape check reads `patterns` for the same streams over both windows. A shape counts as an error when Loki's `level` is error, fatal or critical, or when there is no level and the shape holds `error`, `exception`, `fatal` or `panic`. When Loki holds no pattern for the window before (the last 3 hours, above), the check is listed as not run.
- The error line check runs `sum by (<container label>) (count_over_time({…} |~ "(?i)(error|exception|fatal|panic)" [<window>]))` once, with a step of the window's length over a range on multiples of it, where Loki puts a range query's points, and an `offset` that brings the counts back to the window's bounds. It needs the container label of `features.logSearch.labels` on the streams.
- A container with no error line in the window before is new only when Loki holds a line of that window: an error line of any container, a pattern of any level, or one `query_range` of a single line over it, made when `maxQueries` leaves a query (with `features.callGraph` on and all three stores answering, 13 and more, 14 when the index counts no line); otherwise the finding says it was not checked.
- With a workload, both narrow to its pods by the pod label, matching the names its controller gives them: a Deployment's `<name>-<pod-template-hash>-<5 letters>`, a ReplicaSet's and a DaemonSet's `<name>-<5 letters>`, a Job's that or `<name>-<index>-<5 letters>`, a CronJob's the same after its Job's `<name>-<schedule minute>` (or `<name>-manual-<unix second>`, Kubeast's trigger), a StatefulSet's `<name>-<ordinal>`, a long name cut as the API server cuts it. A workload whose name starts with the same words (`cart` and `cart-api`) is left out; the metric checks match the `pod` label the same way.
- Both checks require `resource.pod.read` and `get pods/log` in the namespace, just like the log tools. Only holders of `resource.node.shell` can query the node shell namespace. Both windows must fit within `features.logSearch.maxRange`. Each response counts as one search against the per-user rate limit and records one `k8s.pod.logs.logql` audit row.

- **Collector**: something that sends the target cluster's container logs to Loki.
  - The label names must match `features.logSearch.labels`. The defaults are `k8s_cluster_name`, `k8s_namespace_name`, `k8s_pod_name` and `k8s_container_name`, which Loki puts on logs it receives over OTLP.
    With the OpenTelemetry Collector, that is `file_log` with the `container` parser or `k8sattributes`, then `otlp_http` → Loki `/otlp`. The pre-0.162 names `filelog` and `otlphttp` still work, with a warning.
  - With Promtail or Alloy Kubernetes discovery, change them to `namespace`, `pod` and `container`.
  - Promtail reached its end of life on 2026-03-02, and Grafana points to Alloy in its place. Promtail's chart puts no cluster label on the streams (see **Cluster label** below).
  - Grafana's `k8s-monitoring` chart (4.6) keeps `namespace` and `container` as stream labels and writes `pod` as structured metadata by default, which a stream selector does not read. Set `features.logSearch.labels.podInMetadata: true` (off by default): a pod or workload search then matches the pod after the selector, `{…} | pod="…"`. The narrowing's log checks with a workload (`anomaly_rank`) still match it in the selector.
- **Cluster label**: when several clusters go into one Loki, attach a different `k8s.cluster.name` per cluster with the collector's resource processor.
  Pair those values with Kubeast cluster IDs in `features.logSearch.clusters`. Clusters that are not listed have no search.
- **Per-cluster store**: for a cluster whose logs are in a different Loki, enter that store's URL, authentication, tenant and label value in Admin → Clusters → Edit (which addresses are allowed: §3). With the dashboards module on, Admin → Clusters → Stores also adds more stores per signal, changes, deletes and defaults them, and checks a log store's connection. This is used before `features.logSearch.url`.
  - A store with no label value is taken to hold this cluster's logs only: no cluster matcher is added unless the cluster's label value is set.
  - A store that several clusters share must have a label value or a tenant for each cluster, or one cluster's search reads the other clusters' lines. A registered log store read at the same address and tenant by another cluster is refused for a cluster that has no label value in it: the save is a 400 (`cluster_value` of the store, `log_search_cluster_label` of the cluster) and a read already saved that way answers 409 until the value is set. The Check row of the log store turns red with the reason.
  - The label names are the deployment-wide values, or, for a cluster whose collector writes others, the ones saved in Admin → Clusters → Edit → Label names for that cluster (they apply to the cluster's own stores and to the installation's store alike). While a cluster's settings cannot be read (the database or its kubeconfig Secret does not answer, or no client can be made from its kubeconfig, which lasts until it is fixed; the cause is in the k8s-service log), its log, trace and profile reads answer 503 rather than being made with the installation's names. A saved metrics cluster label that is a namespace label is not used, and the Check row and the log say so.
  - Add that store's host and port to the network policy (below) too.
- **Loki in the cluster, through the API server**: instead of a URL, name a Loki Service in that cluster as `namespace/service:port[/path]` (`https:` before the name when the API server reaches it over TLS: `loki/https:loki-gateway:443`) under **Or a Service in the cluster** in Admin → Clusters → Edit (`log_search_service` in `PATCH`), or for every cluster that names no store in `features.logSearch.service`. The order is the cluster's URL, its Service, `features.logSearch.url` for the clusters it lists, `features.logSearch.service`.
  - Kubeast reads it at `/api/v1/namespaces/<namespace>/services/<[https:]service:port>/proxy<path>/loki/api/v1/…` on that cluster's API server, as the person searching, with the tenant (`X-Scope-OrgID`). The API server sends no `Authorization` header on, so a Loki that needs credentials is read by its URL instead; a Service is refused next to credentials.
  - **Permission**: `get` on `services/proxy` named `<service>:<port>` (`https:<service>:<port>`) in the Loki namespace, besides `get pods/log`. `edit` and `cluster-admin` have it; for the Read group list the Service in `viewerProxyServices` (`{namespace: loki, service: loki, port: 3100}`, with `https: true` for TLS) and render its template for that cluster (§1). A grant limited to namespaces is not bound, so its search there is refused. Kubeast asks the cluster for this answer before each read and keeps it up to a minute per k8s-service pod. Check: `kubectl auth can-i get services/loki:3100 --subresource=proxy -n loki --as=<user> --as-group=kubeast:viewer`.
  - **Network**: the API server must reach the Loki pod's port. kind and EKS VPC CNI do (on EKS the control plane's security group to the pod's port); an overlay CNI may not, and a NetworkPolicy in the Loki namespace that does not let the API server in makes each read time out. k8s-service itself only reaches the API server, so `features.logSearch.egressCIDRs` is not needed. `features.clusterStoreAllowedHosts` (§3) does not apply: the API server sends only to the Service's own pods.
  - The API server treats proxy reads as long-running requests, outside its own request limits and its 60 s timeout. Each k8s-service pod therefore allows at most `features.logSearch.proxy.concurrency` concurrent reads of one cluster's store (default 8). Across pods, a cluster can receive that limit times the number of k8s-service pods. A request spends up to `features.logSearch.proxy.queueSeconds` (10 s) on the access check on the store's Service and the wait for a slot together. If the check does not end or no slot opens in that time, it gets 503 with `Retry-After` and "this cluster's log store is busy: …". AI log tools report `busy`. The `features.logSearch.timeout` clock starts when the read gets its slot. Check connection in Edit cluster doesn't take a slot. If all slots are occupied, it returns `available: false` with `busy: true` without contacting the store.
  - Set Loki's `limits_config.query_timeout` a little above `features.logSearch.timeout` (30 s for the default 15 s), since no one waits past it.
  - The cluster's own audit log records each read with the person's name and its request path, which holds the query and the search text.
  - Check: `kubectl get --raw "/api/v1/namespaces/loki/services/loki:3100/proxy/loki/api/v1/labels"`.
- **Permissions**: Kubeast asks for `get pods/log` as the user's identity, in that namespace, or in all namespaces for a cluster-wide search.
  It is part of `view` and `edit`, so the Read and Write groups of §1 are enough. A namespace-scoped grant needs a binding in that namespace.
  Each k8s-service pod keeps a person's answer up to a minute (a SelfSubjectAccessReview, as for the screens above), so a binding removed stops log reads at once where the RBAC watch is in step, and within that minute where it is not or the right came from outside RBAC objects.
- **Network**: from k8s-service to Loki. If `networkPolicy` is on and the port is not 443, set `features.logSearch.egressCIDRs`.
- **Through Grafana** (as in §3):
  - URL: `https://<Grafana>/api/datasources/proxy/uid/<Loki data source UID>`
  - Authentication: a service account token.
  - **Leave the tenant empty.** Grafana adds the `X-Scope-OrgID` set on the data source. Kubeast does not send that header when the tenant field is empty.
- **AI trace reading** (`features.traceStore`, when used): Kubeast only reads Tempo's `/api/search`, `/api/v2/traces/<id>`, `/api/v2/search/tags`, `/api/v2/search/tag/<t>/values` and `/api/metrics/query_range`.
  All are GET, so the Grafana data source proxy works too.
  A search answer is the traces the store gave first: as Kubeast asks them, none of Tempo, Jaeger or VictoriaTraces promises the newest, so an answer that fills the limit may leave newer matches out.
  - To filter by cluster and namespace, the spans' **resource attributes** must carry the cluster value and the namespace.
    The cluster value is `k8s.cluster.name`, set by the collector's resource processor (value = `features.traceStore.clusters`). The namespace is `k8s.namespace.name`, set by `k8sattributes`. A cluster whose spans carry them under other names saves those in Edit → Label names → Traces. While that cluster's settings cannot be read its trace reads answer 503 rather than being made with the installation's names (the log search entry above says more).
  - TraceQL metrics (`traces_metrics`) are built in on Tempo 3.x. Tempo 2.x needs the metrics-generator `local-blocks`.
  - Metrics leave out the most recent part of the range, by Tempo's `query_frontend.query_end_cutoff` (default 30 seconds) and the step. To check, see that value in `/status/config`.
  - Read permission is the same as for log search: `get pods/log` as the user's identity.
  - The narrowing's trace checks (`anomaly_rank`) run three TraceQL metrics queries over the window and the one before: `{ kind = server } | count_over_time()`, the same with `status = error`, and `quantile_over_time(duration, .9)`, each `by (resource.service.name)`.
    The spans need their span kind and `service.name`; with a workload, `k8s.pod.name` on the resource (the pod names of the log checks, above).
    The step cuts each window into 4 to 120 steps on whole minutes, and the steps on a window's bound are not read.
    Without TraceQL metrics, or past `features.traceStore.maxRange` over both windows, they are listed as not run. Each answer is one `k8s.traces.query` audit row.
  - **Jaeger** (`features.traceStore.backend: jaeger`, off by default, tested with Jaeger 1.57 only): Kubeast reads Jaeger query's `/api/v3/*` (api_v3, Query JSON over HTTP, GET) at `features.traceStore.url`, or, with `features.traceStore.jaeger.services`, through each cluster's API server: the person needs `get` on `services/proxy` of each listed Service (checked before the read).
    At a URL or a cluster's own Service, the spans need the cluster attribute as for Tempo. TraceQL metrics and attribute values are not served, and the anomaly rank's trace checks are listed as not run.
    At a URL or a cluster's own Service, the list of service names is not served, since Jaeger's list carries no cluster.
    A search asks the store for `min(features.traceStore.maxTraces, 20)` traces and says so in its answer when that number is reached. A Service listed in `features.traceStore.jaeger.services` must hold only that cluster's spans, since the service list is not scoped.
  - **VictoriaTraces** (`features.traceStore.backend: victoriatraces` or a cluster's `victoriatraces+` value, alpha, tested with v0.13.0 only): Kubeast reads VictoriaTraces through its Tempo-compatible API (experimental in VictoriaTraces), the same five GET paths as for Tempo under `/select/tempo`. Give the base address (`http://victoria-traces:10428`); the path is added.
    Register VictoriaTraces as `victoriatraces+`: registered as `tempo+…/select/tempo`, the checks made for VictoriaTraces alone (the refusal of `||` and the check of a search answer against the scope) are not made.
    The tenant is `AccountID` or `AccountID:ProjectID` (numbers, at most 4294967295), sent as the `AccountID` and `ProjectID` headers; `X-Scope-OrgID` is not sent. VictoriaTraces does no per-tenant authorization, so the tenant is not a fence: the cluster and namespace filter in the TraceQL query is.
    A TraceQL query holding `||` is refused with a 400 and not sent (v0.13.0 answers `||` wrongly); run one search per condition. So a metrics query of a person limited to several namespaces is refused: its scope needs `||`, and numbers cannot be filtered by namespace afterwards. Which TraceQL functions the store serves is up to the store: a metrics query it refuses is listed as not run by the narrowing's trace checks, with the store's text.
    The spans need the cluster and namespace as resource attributes, as for Tempo. A search answer is checked again: a span whose cluster or namespace attribute differs from the one asked for is dropped and counted as hidden.
- **AI alert reading** (`features.alertStore`, when used): Kubeast reads the alert store's `/api/v2/alerts` (matcher `filter`) and `/api/v2/silences` with GET. When silence writing is on, it also writes (next item).
  - The store can be Alertmanager API v2, an Alertmanager through the Grafana data source proxy, or Grafana alerting's Alertmanager-compatible API (`/api/alertmanager/grafana/api/v2/…`).
  - On Grafana 13.2.4 and again on 13.3.0, that API was confirmed to return 200 with Viewer. `…/status` is 403 for Viewer, so it is not used.
  - For a store shared by several clusters, each alert needs a **cluster label** so that only that cluster's alerts are selected.
    The default label is `cluster`, set with Prometheus `external_labels` or Grafana alert rule labels (value = `features.alertStore.clusters`).
  - Check: `curl -G <url>/api/v2/alerts --data-urlencode 'filter=cluster="<value>"'`.
- **A trace store for each cluster, one alert store for the install**: a cluster can name its own trace store in Admin → Clusters → Edit → Trace store: the kind (Tempo, Jaeger or VictoriaTraces), the URL or a Service (`<namespace>/[https:]<service>:<port>[/path]`, read through the cluster's API server as the person, `get` on `services/proxy`), the authentication (URL only), the tenant and the cluster value (required). It is saved with the kind as a prefix, `tempo+`, `jaeger+` or `victoriatraces+`, which is required. A cluster with none of these reads `features.traceStore`, where it is listed in `clusters`; one with its own store reads that alone. `features.traceStore.url` is one address shared by those clusters. `features.alertStore.url` is one address, shared by every registered cluster, and a cluster cannot point at an alert store of its own: a cluster whose alerts go to another store gets no AI alert reads until they reach this one store with that cluster's value and the cluster is listed in `clusters`.
- **Silence writing** (`features.alertStore.silences: true`, when used): when someone with `resource.alert.silence` creates a silence on the Alerts screen, Kubeast sends `POST /api/v2/silences`. Ending one sends `DELETE /api/v2/silence/<id>`.
  This works with Alertmanager API v2, the Grafana data source proxy and Grafana alerting's compatible API.
  - So those credentials need permission to write silences. For Grafana, that is a service account of Editor or above. Viewer gets 403, and the screen shows "the alert store refused the write".
  - Every silence gets the condition `<clusterLabel>="<value>"`, so it mutes only that cluster's alerts. Its duration goes up to `silenceMaxHours` (168).
- **Trace links** (`features.tracing`, when used): the trace ID of a line is read from Loki labels first.
  - When an app sends its logs over OTLP, Loki returns the trace ID with the line as the structured metadata `trace_id` (Loki 3.x, measured on kind 10-14). Nothing else is needed.
  - A collector that reads container logs from files, as above, does not know the trace ID. Kubeast then looks for it in the line text (`trace_id=…`, etc.).
    Have the app write the trace ID in its log lines, or parse JSON lines in the collector and move the value into the trace field.
  - The trace store (Jaeger, Tempo) is a place the browser opens through a link, so Kubeast does not talk to it.

```yaml
# OpenTelemetry Collector contrib 0.166.0 — the node's container logs to Loki (DaemonSet, /var/log/pods mounted read-only)
receivers:
  file_log:
    include: [/var/log/pods/*/*/*.log]
    include_file_path: true
    operators:
      - type: container          # k8s.namespace.name, k8s.pod.name, k8s.container.name from the path
processors:
  resource:
    attributes:
      - {key: k8s.cluster.name, value: prod-1, action: upsert}
exporters:
  otlp_http:
    endpoint: https://loki.example.com/otlp
service:
  pipelines:
    logs: {receivers: [file_log], processors: [resource], exporters: [otlp_http]}
```

- **Check** whether the value shows in `/loki/api/v1/label/k8s_cluster_name/values` in Loki, and whether Pod log search for that cluster returns lines in Kubeast.
  The full development example is `scripts/kind-logsearch.sh` (`deploy/kind/logsearch-*.yaml`).

### VictoriaLogs (Stage: alpha)

`features.logSearch.backend: victorialogs` reads VictoriaLogs instead of Loki.
It is off by default (the default is `loki`), and it sets the kind of the installation: a cluster whose own store value has no prefix (below) reads that kind, as before.
A cluster can name the other kind for its own store, so one installation can read Loki for some clusters and VictoriaLogs for others.
The lowest version is v1.55.0.

- **Choosing the kind per cluster**: in Admin → Clusters → Edit, **Store kind** beside the URL and the Service is "Installation default (Loki or VictoriaLogs)", "Loki" or "VictoriaLogs". It is saved as a prefix of the value, `loki+` or `victorialogs+`:
  - URL: `victorialogs+https://vl.example.com`, `loki+https://loki.example.com` (`log_search_url`).
  - Service: `victorialogs+victorialogs/https:vl-server:9428`, `loki+loki/loki:3100` (`log_search_service`).
  - The prefix is exactly lower case `loki+` or `victorialogs+`, and what follows must pass the check a value without a prefix passes. A value with nothing after the prefix, or with two prefixes, is refused. The edit dialog shows the value without the prefix and the choice beside it.
  - A value without a prefix is the installation's kind (`features.logSearch.backend`). The values already saved have none, so nothing is migrated and an installation that sets no prefix reads, sends and answers as before.
  - The prefix counts on the value that is used: the cluster's URL, else its Service, else the installation's own (`features.logSearch.url`, `features.logSearch.service`), which takes the kind of `features.logSearch.backend` and cannot carry a prefix.
  - What a field means follows the kind of the cluster's store, not the installation's: the tenant of a VictoriaLogs cluster is `AccountID` or `AccountID:ProjectID` and that of a Loki cluster is a tenant name; the label names a cluster is searched by are the OpenTelemetry names with dots for VictoriaLogs and `k8s_cluster_name`, `k8s_namespace_name`, `k8s_pod_name`, `k8s_container_name`, `service_name` for Loki, whatever `features.logSearch.labels` holds for the installation's own kind (the other kind's names are the defaults; a cluster whose collector sends other names to that kind saves them in Edit → Label names → Logs with that kind); `queryMaxBytes` asks only the clusters whose store is Loki. Saving a URL, a Service or a tenant is checked as the kind of the value after the save: changing a cluster to `loki+` while it keeps a tenant such as `12:34` is refused until the tenant is changed.
  - A hand-written query is in the language of the cluster's store: the query box of the search screen says LogQL or LogsQL by the cluster chosen, and a query in the other language is answered by the store as an error. The two languages are not translated into each other, and no search reads several clusters at once.
  - A change of the kind is read by the next search; the screen and the AI's tool descriptions follow within about a minute.

- **Collector**: sends the container logs to `/insert/opentelemetry/v1/logs` over OTLP HTTP (or `/insert/jsonline`).
  - The label names are the OpenTelemetry names with dots, which VictoriaLogs keeps: `k8s.cluster.name`, `k8s.namespace.name`, `k8s.pod.name`, `k8s.container.name` and `service.name`. Set `features.logSearch.labels` to them.
  - The cluster and namespace fields must be stream fields. The OTLP receiver makes every resource attribute a stream field. With `/insert/jsonline`, name them in `_stream_fields`.
  - If they are not stream fields, the scope filter finds nothing: reads come back empty, and the log search status lists them in `missing_fields`.
  - The pod field need not be a stream field (with `/insert/jsonline` and `_stream_fields` without it): with `features.logSearch.labels.podInMetadata` on, or Pod in structured metadata in the cluster's Edit → Label names → Logs, a pod or workload search matches it after the stream filter (`"k8s.pod.name":="…"`), which finds it whether it is a stream field or not; off, it is in the stream filter and must be a stream field.
- **Tenant**: `features.logSearch.tenant`, or a cluster's own, is `AccountID` or `AccountID:ProjectID`, numbers up to 4294967295. Empty reads `0:0`.
- **Authentication**: VictoriaLogs has none of its own. Put a proxy such as vmauth in front of it and give Kubeast its Basic or Bearer header through `features.logSearch.auth`.
- **Reads**: Kubeast reads `/select/logsql/query`, `stats_query_range`, `field_names`, `field_values` and `hits`, all with the scope as `extra_stream_filters`, which also covers subqueries. The status check of a store that holds one cluster only has no scope, so it sends no `extra_stream_filters`. A query written by hand that holds `options(` is refused.
- `features.logSearch.queryMaxBytes` has no effect: VictoriaLogs has no index size to ask.
- The AI's log tools and the anomaly log checks read it too. Error lines are counted over the exact window. Patterns have no level, and no 30-line threshold.
- Development example: `scripts/kind-victorialogs.sh` (`deploy/victorialogs/`), on top of `scripts/kind-logsearch.sh`.

## 15. The cluster Kubeast is installed on

| What | Requirement |
| --- | --- |
| Kubernetes version | The chart checks the Kubernetes version during rendering so Helm stops before changing the cluster if the API server would reject a pod's `preStop` `sleep`. Before 1.30, rendering fails if `podShutdown.preStopSeconds` is above 0, the gateway wait is above 0, or `streams.enabled` is on. The gateway wait comes from `gateway.preStopSeconds` or from `podShutdown.preStopSeconds`, raised to 25 behind an AWS Application Load Balancer that targets pod IPs. Before 1.33, rendering also fails with streams enabled and `streams.preStopSeconds: 0`. `helm install` and `helm upgrade` check the actual server version. For `helm template`, pass the cluster version with `--kube-version`, including with `--show-only` or `scripts/render-target-rbac.sh`. Otherwise Helm uses its default, v1.20.0 on Helm 4.0.0 and 1.29 or older on Helm 3.14 and older. |
| User namespaces | `podSecurity.hostUsers: false` (default) needs Kubernetes 1.33 or later and a node kernel that supports it (6.3 or later). Otherwise `true`. On kind on a host with DMI tables, such as an EC2 instance, kind's node entrypoint binds `/kind/product_name` and `/kind/product_uuid` over `/sys/devices/virtual/dmi/id/product_name` and `product_uuid`, and while a file lies over that sysfs the kernel gives a pod in a user namespace no sysfs of its own: the chart's pods that run with it stay in ContainerCreating with `error mounting "sysfs" to rootfs at "/sys": … operation not permitted`, also on 1.33 and 6.3. Unmount the two files in each node once it has started, and again after each restart of it (`docker exec <node> umount /sys/devices/virtual/dmi/id/product_name /sys/devices/virtual/dmi/id/product_uuid`; the node then reads the host's), or set `true` |
| Pod shutdown | Kubernetes 1.30 or later: the chart's pods behind a Service, but for the bundled PostgreSQL and Redis, wait `podShutdown.preStopSeconds` (5 s) before SIGTERM with the native `preStop` `sleep` action (beta and on by default in 1.30, GA in 1.34), so a rolling update sends no new connection through the Service to a pod that is leaving. A load balancer that sends to pod IPs can still send new requests to a leaving pod for a few seconds after that wait has ended, so behind one keep the gateway's wait (`gateway.preStopSeconds`, else `podShutdown.preStopSeconds`) longer than the load balancer takes to stop sending (behind an AWS Application Load Balancer that sends to pod IPs the chart gives the gateway 25 s and the target group's deregistration delay 20 s itself; the `podShutdown.preStopSeconds: 25` and the delay 0.7.8 asked to set by hand can stay: [Running more than one replica](high-availability.md#before-you-start), [Upgrading from 0.7.7 to 0.7.8](upgrade-0.7.8.md#3-values-you-must-change)). `0` leaves the wait out. A `gateway.preStopSeconds` above 0 gives the gateway the same `sleep` whatever `podShutdown.preStopSeconds` is, so it needs Kubernetes 1.30 or later too. With `streams.enabled`, `k8s-service-stream` waits `streams.preStopSeconds` (10 s) the same way whatever `podShutdown.preStopSeconds` is, so it needs Kubernetes 1.30 or later and, below 1.33, a `streams.preStopSeconds` of 1 or more (Kubernetes takes a `sleep` of 0 from 1.33 on) |
| Storage | With the built-in PostgreSQL, a PVC — the default StorageClass or `postgresql.storageClassName` |
| Exposure | NodePort (default), LoadBalancer, or an Ingress controller (`ingress.enabled`) |
| A proxy or load balancer in front | Set the proxy or load balancer idle timeout above 30 s. The AWS ALB default is 60 s. During idle periods, live lists, terminals, node shells, followed logs and AI answers send a WebSocket ping or SSE comment every 25 s. The Helm releases stream sends one every 30 s. These keep the connections open. The gateway itself allows 600 to 3 600 s. A live list's socket gets 75 s, the time of three pings. If nothing arrives in that time, the gateway closes the socket and the page connects again. k8s-service also sends a live list's socket a frame first and one every 10 s. The page opens another socket when no frame has come for 30 s (three of those frames), or none within 10 s of opening, and when a socket has not opened within 20 s. |
| NetworkPolicy | `networkPolicy.enabled` (default on) takes effect only on a CNI that supports NetworkPolicy (Calico, Cilium, EKS VPC CNI network policy) |
| Egress to a Service in the cluster | Whether a rule's address is matched against a Service's ClusterIP or the pod behind it is left to the CNI by Kubernetes. EKS VPC CNI network policy matches the ClusterIP (before kube-proxy rewrites it), so a range of pod addresses lets a pod's own IP through and not the Service's address or its DNS name. For an in-cluster model or LLM gateway (`networkPolicy.allowExternalEgressCIDRs`), log, trace, metrics or alert store (`features.*.egressCIDRs`), recording store (`sessionRecording.egress`), OIDC issuer (`auth.oidc.egress`) or audit sink (`audit.sinkEgress`) reached by its Service, list the Service's ClusterIP (`kubectl get svc <name> -n <ns> -o jsonpath='{.spec.clusterIP}'`) or the cluster's service range, with the Service's port. In the raw rules a `podSelector` works too when its labels are the Service's own `spec.selector`. If you reach an external database (`postgresql.enabled: false`) through a Service in the cluster, you can leave the values as they are. Each service's database rule allows any address on `postgresql.externalPort`. The ai-service policy also includes that port on its private ranges and on each `networkPolicy.allowExternalEgressCIDRs` block. In tests, EKS VPC CNI network policy matched the longest block containing the address. With only the any-address rule, ai-service could not reach a PostgreSQL Service in another namespace. |
| Console metrics scraping | Turning on `metrics.serviceMonitor` or `metrics.prometheusRule` needs the prometheus-operator CRDs ([metrics.md](metrics.md)) |
| EKS external clusters, S3 | IRSA role (`aws.irsaRoleArn`, etc.) |
| Private CA, TLS-intercepting proxy | Create the Secrets and ConfigMaps in `customCAs` in the release namespace first. If any are missing, new pods wait for their volume and don't start. Previous pods continue serving. |

### Outbound connections of the AI services

By default ai-service may connect to any public address on 443 (the model providers) and tool-server to any address on 443 and 6443 (the API servers of the registered clusters). `networkPolicy.aiEgress.allowListOnly: true` (off by default) leaves each only the addresses you list, so text a model read from a cluster cannot make either of them connect anywhere else:

- ai-service: `networkPolicy.allowExternalEgressCIDRs`, the model providers and gateways it calls. Anthropic publishes fixed addresses for the Claude API (`160.79.104.0/23`, `153.61.224.0/22`, IPv6 `2607:6bc0::/48` — platform.claude.com "IP addresses"); Claude Code (provider `claude-code`) runs in ai-service's container under the same policy, reaches the same API and sends no other traffic (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`). By Claude Code's "Network access requirements", what is left is `api.anthropic.com`: the hosts of a browser sign-in (`claude.ai`, `platform.claude.com` for its token exchange and refresh) are not reached with the one-year setup-token, and the telemetry and error report hosts, feature flags and auto-updates are what that variable turns off. Not run on a cluster with an enforcing network plugin yet: Admin → AI Models' Test of a subscription with the switch on, and again with the Anthropic ranges left out of the list, which should fail as the provider not answering. A provider that publishes no fixed addresses is reached through a proxy or gateway of your own whose address you list here: a NetworkPolicy matches addresses, not names.
- tool-server: `networkPolicy.aiEgress.clusterAPIs` (a CIDR opens 443 and 6443, `{cidr, port}` another port) and `networkPolicy.apiserverCIDR`, the API server of every cluster registered in Kubeast — this cluster's too (`kubectl get endpoints kubernetes -n default`), since the AI's kubectl runs from tool-server.
- EKS: an API server's addresses change (the public endpoint's IPs move, the private endpoint's network interfaces are replaced on upgrades), so list the VPC or subnet CIDRs that hold the private endpoint, never a /32. A cluster with only a public endpoint has no fixed range to list: turn on its private endpoint and reach it over the VPC, or keep the switch off.
- EKS with IRSA (`aws.irsaRoleArn`, or an `eks.amazonaws.com/role-arn` annotation on tool-server's ServiceAccount): tool-server's `aws-iam-authenticator` calls STS for its credentials and for the target role. Create the STS VPC interface endpoint (`com.amazonaws.<region>.sts`, private DNS on, regional STS) and list its subnets in `networkPolicy.aiEgress.stsEndpoints` (`{cidr, port: 443}`; a plain CIDR opens 443). An install whose role is only for S3 (session recordings, the audit sink) and that registers no EKS cluster gives it to those services through `serviceAccounts.k8sService.annotations` / `serviceAccounts.authService.annotations` instead of `aws.irsaRoleArn`, which goes to tool-server too; then no STS entry is asked. The chart cannot see which clusters will be registered, so it asks for the entry whenever tool-server holds a role.
- The chart stops with a message when the switch is on and `networkPolicy.enabled` is off, when either list is empty, or when tool-server holds an IRSA role (`aws.irsaRoleArn`, or the role-arn annotation in `serviceAccounts.toolServer.annotations`) and `stsEndpoints` is empty.
- What the lists do not change: DNS, the database and the console's own services stay allowed as before. With an external database (`postgresql.enabled: false`) every database client, ai-service included, keeps any address on the database port.

What stops when a list is short: an AI answer whose model is not listed ends with the provider error ("did not answer") in both chats, and Admin → AI Models' Test and the alert investigations fail the same way; an AI tool on a cluster whose API server is not listed fails with kubectl's timeout while that cluster's screens keep working (k8s-service is not limited); without the STS endpoint every EKS cluster's AI tools fail, since tool-server gets no AWS credentials. The screens' answers fetch no image either way: an image in AI-written text is a link the reader opens.

### Who reaches Kubeast's own namespace

The release namespace holds the key that signs sign-ins (`kubeast-auth-keys`), the registered clusters' credentials (`cluster-kubeconfig-<id>`) and the chart's Secrets. Whoever reads them can act as a global admin on every registered cluster.

A registration whose answer from the database is lost is audited as `unknown` and keeps its Secret, since the row may still be saved. A kubeconfig Secret whose `<id>` is not in Admin → Clusters is left over: list them with `kubectl get secret -n <namespace> -o name | grep cluster-kubeconfig-`. Registering the same name again writes over it, or delete it by hand. A deletion also leaves Secrets when the database fails right after the row is deleted (the log says so): `cluster-kubeconfig-<id>` and the store Secrets `cluster-prometheus-<id>`, `cluster-logsearch-<id>`, `cluster-tracestore-<id>` and `cluster-{prometheus,logsearch,tracestore,profilestore}-<id>--<name>`. In one case a Secret can hold the wrong kubeconfig: the database connection drops while a registration is writing its Secret, another registration of the same name is saved meanwhile, and the first write arrives after that. The log then says another registration holds the name; paste the right kubeconfig again in Admin → Clusters → Edit.

- **A role on this cluster is Kubernetes access to this whole cluster.** Write acts as `kubeast:operator`, which the chart binds to the `edit` ClusterRole across the cluster, and `edit` reads Secrets and creates pods in every namespace. Admin acts as `kubeast:admin`, which is `cluster-admin`.
- **The Kubeast app limits its namespace to global admins** (the `*` permission on every cluster). Anyone else, a Write or Admin grant on this cluster included, gets a 403 with the reason on screens, the API, AI tools and MCP for:
  - reading its Secrets and Helm releases (a list across namespaces leaves them out, and so does a Cluster Hygiene report a global admin signed off: its TLS certificate and Helm release findings there, with their counts),
  - any change there: creating pods or workloads, applying YAML, deleting, ServiceAccount tokens, the Namespace object itself,
  - exec, attach, port-forward and log files in its pods, and proxying to its pods and Services through the API server. Keep a Prometheus or OpenCost that Kubeast reads in its own namespace: Kubeast reads them through that proxy.
  - A Loki Service named as a log store (§14) in this namespace is refused the same way: the search returns 403 "forbidden: the cluster does not let you read the log store's Service (get on services/proxy loki:3100 in <release namespace>): forbidden: namespace <release namespace> holds Kubeast's own credentials on this cluster: …" to everyone but global admins. Keep that Loki in a namespace of its own too.
- Its pods, logs, events and ConfigMaps stay readable, and a drain can still move its pods.
- **Kubernetes does not know this limit.** Someone who uses the cluster directly, with their own kubeconfig or from a pod they run in another namespace, is stopped only by the cluster's RBAC and Pod Security. Kubeast cannot limit that:
  - Give a role on this cluster only to people you would give the cluster to.
  - Bind people's own Kubernetes identities with RBAC so they cannot read Secrets in this namespace: check with `kubectl auth can-i get secrets -n <release namespace> --as <user>`.
  - Enforce Pod Security in the other namespaces: a pod that mounts the host's `/` reaches every Secret on its node.
  - The node shell (`resource.node.shell`) is root on this cluster's nodes, so it reaches the same Secrets. Give it on this cluster only to people you would make global admins.
- Use **In-cluster** to connect the cluster that runs Kubeast. For a kubeconfig connection, Kubeast reads the `kube-system` namespace UID as `kubeast:viewer` and compares it with the install cluster's UID. A match applies the same restrictions. If Kubeast can't read the UID, it logs the failure and applies those restrictions to the namespace with the release namespace's name. A later request retries the UID read, at most once every 10 seconds. If the UID differs, Kubeast treats the connection as a different cluster.
- A namespace of the same name on another registered cluster is an ordinary namespace.

## 16. Hubble Relay (network flows)

Enable `features.networkFlows` for the drawers’ "Recent flows" section and the AI tool `network_flows`. It is off by default. Each cluster in `features.networkFlows.clusters` needs the following.

- **Hubble Relay**: Cilium with Hubble and Hubble Relay on (`hubble.relay.enabled=true`).
  - Kubeast calls only the Relay's `observer.Observer/GetFlows`.
  - The flows are what Hubble keeps in memory on each node. Busy nodes retain less history. The response flags any lost events Hubble reports.
- **Microsoft Retina's Hubble control plane** (1.3.0, chart `oci://ghcr.io/microsoft/retina/charts/retina-hubble`) serves the same Relay API:
  - By default the chart's Relay requires client certificates. For `proxy` mode, set `hubble.relay.tls.server.enabled=true` and `hubble.relay.tls.server.mtls=false`. Set `hubble.tls.auto.method=cronJob` because `helm` doesn't render in 1.3.0.
  - Retina identifies the pod in a flow but doesn't identify its workload. As with Cilium, Kubeast lists pods as the user and identifies the Deployment behind a ReplicaSet or the CronJob behind a Job. This requires `list` on `pods`, which `view` includes. For workload flows, Kubeast also asks the Relay for the workload's current pods by name.
  - Retina sees a pod's packet to a Service before kube-proxy sends it on, so the destination is the Service's cluster IP. Kubeast lists the Services as the user and marks that end (`service_address`).
  - A NetworkPolicy drop is DROPPED only where Retina sees the drop. On kind's kindnet, which decides policy in user space, a refused connection is FORWARDED where it leaves the client and gets no reply.
- **Calico** (3.33.0, Tigera operator 1.44.0, with the operator's `Goldmane` and `Whisker` resources): an entry `calico` (or `calico:<namespace>/<service>:<port>`) reads Whisker's flow list, `GET /api/v1/namespaces/calico-system/services/https:whisker:8443/proxy/whisker-backend/flows`, as the signed-in user. Goldmane itself requires client certificates, so Kubeast does not call it.
  - **Let the API server reach Whisker.** The operator's policy `calico-system.whisker` admits nothing, and Whisker has no authentication of its own, so do not open it wider than the API server. One Calico policy in the `calico-system` tier admits the endpoints of `default/kubernetes` (`deploy/kind/calico-whisker-apiserver.yaml`):

    ```yaml
    apiVersion: projectcalico.org/v3
    kind: NetworkPolicy
    metadata:
      name: calico-system.kubeast-whisker-apiserver
      namespace: calico-system
    spec:
      tier: calico-system
      order: 0
      selector: k8s-app == 'whisker'
      types: [Ingress]
      ingress:
        - action: Allow
          protocol: TCP
          source:
            services: {name: kubernetes, namespace: default}
          destination:
            ports: [8443]
    ```

    Without it the read gives 502 with the API server's timeout. On a single-node cluster it may work anyway, because Calico always lets a node reach its own pods.
  - **Permission**: `get` on `services/proxy` named `https:whisker:8443` in `calico-system`. Render `templates/impersonation-viewer-whisker.yaml` with `features.networkFlows.whisker=calico-system/whisker:8443` for each such cluster. The template renders nothing while that value is empty.
  - Calico reports flows aggregated over the window, per pair of pod sets (`client-7bc956576c-*`: the pods of one GenerateName), port, action and the side that reported. Kubeast counts packets, names each set's workload from the pods it lists as the user, and shows a Pod drawer the flows of its set.
  - A denied connection is DROPPED (`POLICY_DENIED`) where Calico reports it. The policy that allowed or denied it is named when it has a name; a deny at the end of a tier has none.
- **`proxy` mode (default)**: Kubeast sends `POST /api/v1/namespaces/<ns>/services/https:<service>:<port>/proxy/observer.Observer/GetFlows` to that cluster's API server as the signed-in user. Nothing new is opened on the network.
  - The Relay Service is `features.networkFlows.relay` (default `kube-system/hubble-relay:443`), or the one an entry names (`proxy:<namespace>/<service>:<port>`).
  - **The Relay must serve TLS** (`hubble.relay.tls.server.enabled=true`): the API server speaks HTTP/2 to a backend only over TLS, and gRPC needs HTTP/2. A plaintext Relay gives 502 or 503, and the message names that setting.
  - The API server does not check the Relay's certificate (it proxies by IP) and sends no client certificate, so a Relay that requires client certificates (`hubble.relay.tls.server.mtls=true`) needs the address mode.
  - A redirect from the Relay or Whisker is followed only on the same API server and under its Service's proxy path; any other gives 502.
  - A 401 or 403 the Relay or Whisker writes itself (an authenticating proxy in front of it), and a gRPC PermissionDenied or Unauthenticated from the Relay, is a 502 with its words, not a refusal. The API server's own refusal of the proxy stays a 403.
- **Address mode** (`https://<host>:<port>`): Kubeast connects to the Relay itself over TLS.
  - It follows no redirect: a Relay that answers with one gives 502. Register the address the Relay answers on.
  - A 401 or 403 at the address, and a gRPC PermissionDenied or Unauthenticated, is the Relay's own, a 502 with its words: no API server is in between to refuse.
  - `tls.existingSecret` holds `ca.crt`, and with `tls.clientCertificate: true` also `tls.crt` and `tls.key` for mTLS. `tls.serverName` overrides the name checked on the certificate.
  - The Relay must be reachable from k8s-service: add the address to `features.networkFlows.egressCIDRs` when `networkPolicy` is on.
  - Kubeast asks the cluster the same permission as below (SelfSubjectAccessReview) before each read, so the same people read in both modes.
- **Permission**: the user needs `resource.networkflow.read` in Kubeast (in the Read role) and, in the cluster, `create` on `services/proxy` for the Relay Service, named exactly `https:<service>:<port>`.
  - `view` and `edit` do not include `services/proxy`, so render the Role for each cluster:
    `helm template kubeast helm/kubeast -s templates/impersonation-viewer-hubble.yaml -f <values> | kubectl --context <cluster> apply -f -`
  - It binds `kubeast:viewer` (and `kubeast:investigator` while `features.alertInvestigation` is on) to `get` and `create` on that one name in the Relay's namespace.
  - Namespace-limited grants (`kubeast:role:*`) are not bound, so those users get 403 with the permission named. A namespace-limited user who is bound sees peers outside their namespaces by namespace and address only.
- **Check**: as a Read user, open a Pod drawer → Recent flows → Show flows.
  Or, with the user's identity: `kubectl auth can-i create services/https:hubble-relay:443 --subresource=proxy -n kube-system --as=<user> --as-group=kubeast:viewer`.
  The full development example is `scripts/kind-cilium.sh` (`deploy/kind/cilium-*.yaml`, `deploy/kind/networkflows-values.yaml`).

## 17. Hubble metrics (network drops)

The drawers' "Network drops" section and the `network_drops` AI tool read `hubble_drop_total` from the cluster's Prometheus (§3). Configure the metric in Prometheus. Kubeast uses it wherever Prometheus is configured, without a separate Kubeast switch.

- **The metric**: Hubble's `drop` metric, off by default in Cilium, with labels that name both ends. Kubeast reads one of two shapes.
  - **Separate labels (recommended)**: `labelsContext` with at least `source_namespace`, `source_workload`, `destination_namespace` and `destination_workload`.
    - With `source_workload_kind` and `destination_workload_kind`, Kubeast also matches the kind.
    - With `source_pod` and `destination_pod`, a pod's view shows drops for that pod alone. Without those labels it shows drops for the workload. Pod labels add many series.
  - **One label per end**: `sourceContext=pod` and `destinationContext=pod` give `source`/`destination` = `<namespace>/<pod>`. Retina's chart default writes this shape for the pod's own end only (`sourceEgressContext=pod;destinationIngressContext=pod`).
  - Retina's drop metric on kind's kindnet names no pod at all (`DROP_REASON_UNKNOWN`), so the drawer reports no labels there.
  - A metric with neither shape is reported as having no pod or workload labels.
- **Cilium Helm values** (1.20.5):

  ```yaml
  hubble:
    metrics:
      enabled:
        - drop:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
  ```

- **Changing the labels later**: the agents read the metric settings when they start. After a Helm change, restart them (`kubectl -n kube-system rollout restart ds/cilium`) or set `rollOutCiliumPods: true`.
- **Scraping**: Prometheus scrapes each agent's metrics port (Service `kube-system/hubble-metrics`, port `hubble-metrics`, 9965). On a shared store the cluster label applies as for every other metric (§3).
- **Retention**: the drawer offers up to a day. Shorter retention shows what is kept.
- **Permission**: as for every Prometheus read (§3): the user's GET through the API server proxy, or the store's own credentials. Kubeast also asks `resource.networkflow.read`.
- **What a count is**: one dropped packet (each a Hubble event), so a refused connection that retries counts several times. `reason` is the drop reason name, such as `POLICY_DENIED`.
- **Check**: `count by (source_workload, destination_workload, reason) (hubble_drop_total)` in Prometheus, or a Pod drawer → Network drops.

## 18. Resource Graph traffic lines

The Resource Graph's Traffic and Both views draw lines from one of two sources. The switch is shown when the cluster has at least one and the user has `resource.networkflow.read`.

- **Recent flows**: the Hubble Relay of §16, with the same permission. One read covers all the chosen namespaces (Hubble's pod filter takes several `<namespace>/` prefixes). On Calico it is Whisker (§16): two lists, one per side, and the numbers are packets.
  - A connection is allowed where it arrived: seen at the destination's ingress, answered, or going outside the pods. One seen only leaving towards a pod is not drawn as allowed; when NetworkPolicy dropped it at the destination, that drop draws the line.
  - Up to `features.networkFlows.graphMaxFlows` flows (2,000, at most 10,000) from the last `defaultRange` (15 minutes). The Relay keeps a ring of flows on each node (Cilium `hubble.eventBufferCapacity`, 4,095 by default), so a busy cluster shows a shorter past; the graph says when the read reached the limit.
  - Measured on the development cluster: a read of 200 flows took about 12 ms and 100 KB; the Relay used 31 MiB.
- **Metrics**: the cluster's Prometheus (§3) with these Hubble metrics, in either label shape of §17:
  - `hubble_tcp_flags_total` (Hubble's `tcp` metric): Kubeast counts `flag="SYN"`, the packet a client sends to open a connection, so a line points from client to server. With `traffic_direction`, a connection counts once, where it arrived: at the destination pod's ingress, or leaving towards an address outside the pods. Hubble's verdict is per observation point, so a SYN that NetworkPolicy drops at the destination is FORWARDED where it left the client; counted where it arrived, it is not an opened connection. Without `traffic_direction`, the graph counts both sides and labels the total accordingly.
  - `hubble_drop_total` (§17) for the dropped packets and their reasons.
  - UDP traffic such as DNS has no SYN and is not drawn from the metrics. Recent flows show it.
  - **Why not `hubble_flows_processed_total`**: Hubble's `flow` metric counts every flow, replies too, and has no label to tell them apart, so every connection would also draw a line back. Leaving replies out takes an `excludeFilters` entry, which only the dynamic metrics exporter has, and Cilium refuses static and dynamic metrics together ("cannot configure both static and dynamic Hubble metrics", 1.20.4).
- **Cilium Helm values** (1.20.5), next to the `drop` metric of §17:

  ```yaml
  hubble:
    metrics:
      enabled:
        - drop:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
        - tcp:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
  ```

  Restart the agents after the change, as in §17.
- **Retina**:
  - Recent flows: a connection to a Service is seen leaving the client towards the Service's cluster IP (§16). It counts where it arrives, at the pod's ingress, not as a line to an address outside the pods. One dropped before the Service sent it on draws a dropped line to the Service, or to an unknown end when the Service is in a namespace you cannot read.
  - Retina 1.3.3 sends the ports of a dropped packet with their two bytes swapped (53 comes as 13568). Kubeast shows them as they come.
  - Metrics: Retina leaves the workload labels empty, so add `source_pod` and `destination_pod` to `labelsContext` (`deploy/kind/retina-values.yaml`). Kubeast then names the pods' workloads as in §16.
  - The SYNs leaving a client towards a Service carry no destination in the metrics, like those leaving the pods. With pod labels only, Kubeast does not draw connections towards an unnamed address, and the graph explains the omission. Recent flows show those connections.
- **Check**: `sum by (source_workload, destination_workload) (increase(hubble_tcp_flags_total{flag="SYN"}[1h]))` in Prometheus, or Resource Graph → Traffic.

## 19. Network Flow Monitor (top talkers, EKS)

For the drawers' "Top talkers" and the AI tool `network_top_flows` (`features.networkFlowMonitor`, off by default), Kubeast reads the top contributors of an Amazon CloudWatch Network Flow Monitor (NFM) monitor: what EKS Container Network Observability shows in the console's flow table. Nothing is read through the cluster. Kubeast asks AWS with its own identity, and the cluster only decides who may see the rows.

- **On AWS**: turn on Container Network Observability for the cluster in the EKS console, or create an NFM scope, a monitor whose local resource is the cluster and the add-on `aws-network-flow-monitoring-agent` 1.1.0 or later (Terraform AWS provider 6.21.0 or later). The console names the monitor `<cluster>-monitor`.
  - The agent names only pods that have their own network namespace; a host-network pod shows as its node's address.
  - The add-on takes its permissions through EKS Pod Identity or IRSA (`service_account_role_arn` on the add-on, the policy `CloudWatchNetworkFlowMonitorAgentPublishPolicy`, the service account `amazon-network-flow-monitor/aws-network-flow-monitor-agent-service-account`); IRSA was checked on EKS 1.35.
  - The first rows can be queried some 15 to 20 minutes after the agents start.
  - NFM measures connections that were made: one a NetworkPolicy drops does not appear in any metric (Hubble and Calico show drops, §17·§18).
- **Settings**: `features.networkFlowMonitor.region` (the monitors' Region) and `clusters` (`<Kubeast cluster ID>: <monitor name>`). A fresh install's own cluster, registered by the first-run wizard, has the ID `default`.
- **What Kubeast reads**: one top contributors query per category of the chosen view: start it, ask its status until it has succeeded, read its rows. A query that has not finished within `timeout` (15 seconds) is stopped.
  - Views, as in the console: within the cluster (`INTRA_AZ`, `INTER_AZ`), AWS services (`AMAZON_S3`, `AMAZON_DYNAMODB`), outside AWS (`UNCLASSIFIED`, the internet or on-premises).
  - Metrics: `DATA_TRANSFERRED` (bytes), `RETRANSMISSIONS`, `TIMEOUTS` (retransmission timeouts). The EKS agent's flows carry these three. NFM's answer leaves the unit empty and its rows carry no category; Kubeast takes the unit from the metric (bytes, counts, as CloudWatch's NFM metrics are) and the category from the query.
  - NFM takes no namespace or pod: each query returns up to `limit` rows (500, NFM's maximum) for the whole monitor. Kubeast keeps the rows with the namespace, pod or workload at either end and names the pods' workloads as the user lists them. The same question in the same minute is answered from memory.
  - The range is `defaultRange` (1 hour), at most `maxRange` (2 hours) — the console reads 1 and 2 hours.
  - NFM lists a connection between two pods from each node's agent: from the end that opened it, with the port it called, and from the receiving end with port 0 and the ends swapped. Kubeast shows it once, as the opening end measured it. A row with no port is the receiving end of a connection whose other row is not in the answer.
  - At a pod reached through a Service on the same node, the receiving end's row has the Service's cluster IP as its local address; Kubeast names it as the Service (from the user's list of the namespace's Services).
- **Kubeast's AWS identity** (k8s-service): the `aws.irsaRoleArn` role, a role in `serviceAccounts.k8sService.annotations` (IRSA), or `existingSecret` with `accessKeyId` and `secretAccessKey`. It needs these four actions on the monitors (IAM lists the start and stop actions as Write; they start and stop a query, the monitor is not changed):

  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Allow",
        "Action": [
          "networkflowmonitor:StartQueryMonitorTopContributors",
          "networkflowmonitor:GetQueryStatusMonitorTopContributors",
          "networkflowmonitor:GetQueryResultsMonitorTopContributors",
          "networkflowmonitor:StopQueryMonitorTopContributors"
        ],
        "Resource": "arn:aws:networkflowmonitor:<region>:<account>:monitor/<monitor name>"
      }
    ]
  }
  ```

  AWS on port 443 is open in Kubeast's NetworkPolicy. A refusal by AWS is the install's configuration, so the API returns 502 with AWS's error code.
- **Who may read**: holders of `resource.networkflow.read` whom the cluster lets `list` pods in the namespace (Kubeast asks with a SelfSubjectAccessReview as the user). A peer in a namespace whose pods the user cannot list, or outside a namespace-limited grant, shows its namespace and address only. Each read is recorded as `k8s.networkflows.query` with `provider: nfm`.
- **Check**: `aws networkflowmonitor list-monitors --region <region>` shows the monitor, and a Pod drawer → Top talkers → Show top talkers lists rows.
- **Verified**: on 2026-10-29 against a real monitor, with Kubeast 0.7.5 on EKS 1.35: the agent's and Kubeast's IRSA roles, queries answered within 2 s, a connection listed from both of its ends, the empty unit and category, and a connection a NetworkPolicy dropped not appearing. What changed after that run (the category taken from the query, the unit from the metric, the receiving end's row folded into the opening end's, a Service's cluster IP named) was checked against a stand-in of the API in the development cluster (`deploy/kind/devtools.yaml`, e2e `network-top-flows.spec.ts`) with the AWS SDK for Go v2 client.

## 20. Call graph (AI `resource_graph` with include calls)

With `features.callGraph.enabled` (off by default), the AI tool `resource_graph` takes `include: ["calls"]` and `since` (1m–24h, default 1h) or a fixed window `since_time`–`until_time` (1m–24h; every query is then evaluated at the window's end and the label names read over the window) and adds who calls whom among the namespace's workloads, the failing ones that call nothing failing first, and the paths from them to the failing workloads that call them (cause → … → symptom). Alert investigations are told to read it when several workloads fail. Two sources, both from the cluster's Prometheus (§3), read as the user; each one missing is named in the answer and the other is still read.

- **Traces**: the service graph metrics `traces_service_graph_request_total`, `traces_service_graph_request_failed_total` and `traces_service_graph_request_server_seconds_bucket` (labels `client`, `server`). Tempo's metrics-generator (`service-graphs` processor, remote write to that Prometheus) and the OpenTelemetry Collector's or Grafana Alloy's `servicegraph` connector write them. With the namespace on both sides of the metric (`client_k8s_namespace_name`, `server_k8s_namespace_name`) the queries keep to the namespace. Tempo writes it with `metrics_generator.processor.service_graphs.dimensions: [k8s.namespace.name]` and `enable_client_server_prefix: true` (neither is set by default, and without the prefix the single `k8s_namespace_name` label does not say which side it is); the OpenTelemetry Collector's `servicegraph` connector and Alloy's `otelcol.connector.servicegraph` with `dimensions: [k8s.namespace.name]` (they always add both prefixes). The spans need the resource attribute `k8s.namespace.name` (the Collector's `k8sattributes` processor sets it). Without it Kubeast reads the busiest 500 edges and keeps those touching the namespace; an end placed by name then has a `matched_by` ending in `_unscoped`, since a service of the same name in another namespace is counted there too, and the trace source flags that ambiguity in `detail`. The failed calls are then read for the 500 edges with the most failed calls, so an edge outside them has `errors` and `error_ratio` null (not known, never 0), and a query that brings back 500 series marks the trace source `truncated`: when it is the requests query, an edge of the namespace below the busiest 500 is missing and the answer's `truncated` is set too. A service name is placed on a workload by the dimensions `k8s.deployment.name`, `k8s.statefulset.name` or `k8s.daemonset.name` when present, else by a workload of that name, else by a Service of that name and the workloads its selector picks; one that fits none keeps its service name. A grant limited to namespaces does not get this source, as it gets no Prometheus read (§3): without the namespace dimension the metric names every namespace's services.
- **Network**: the Hubble TCP and drop metrics the traffic lines read (§18), for holders of `resource.networkflow.read`. The Relay's recent flows are not read here (the AI reads them with `network_flows`).
- **Latency**: `p90_ms` (from `traces_service_graph_request_server_seconds_bucket`) is shown only and does not decide which workloads fail, so a failure that only slows calls may leave the failing list empty. Tempo's default buckets (`histogram_buckets`: 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4 and 12.8 s) are coarse below 100 ms: a p90 there is interpolated inside the first bucket. Without the namespace dimension it is read for the slowest 500 edges.
- With `features.callGraph.clientLatency` on (off by default), an edge also reports the caller's p90 for the same calls in `client_p90_ms`. Tempo and the `servicegraph` connectors publish `traces_service_graph_request_client_seconds_bucket` alongside the server histogram. Compare the client value with `p90_ms`:

  - Similar values indicate time spent in the callee or its downstream calls.
  - A much higher client value points outside the callee's handling. Possible sources include the network, a proxy, a connection wait or a busy caller.
  - A much lower client value means the caller stopped waiting, for example on timeout, or the callee continued working after sending its response.

  Both values cover the full window. Fewer than a tenth of calls can be slow without showing up at p90, so narrow the window to the slow period. Before the edges, `time_outside_callee` lists up to 5 cases with the largest gaps first. The caller's p90 must be at least three times the callee's and at least 50 ms higher. Both estimates use histogram interpolation. Two calls close in time on either side of a bucket boundary can already yield estimates that differ by a factor of two. Smaller gaps stay out of the list, but both values remain on the edge.

  Kubeast compares only the two ends of the same call. It skips edges with a `connection_type`: `database` repeats the caller's span, `virtual_node` uses 0 for the untraced side, and `messaging_system` pairs a send with a receive. The trace source reports its status in `client_p90`. `no_metrics` means no series exists for these calls. `failed` includes the reason. `no_calls` means no query was needed because the traces counted no calls. Without a namespace dimension, the slowest 500 filling the result sets `truncated`. None of these conditions fails the traces or their response. These measurements are for display only. They don't identify failing workloads, set the order or choose a path, and `anomaly_rank` doesn't read them. They use the trace reader's identity and aren't available to a namespace-limited grant.
- `errors` counts calls marked as errors by a span at either end, including a 4xx seen by the caller. The model is instructed to check for 5xx before naming a cause. The response lists at most 10 failing workloads in `suspects` and gives the count before truncation in `suspects_total`. Each workload lists failing destinations outside the graph, such as a database or another namespace, in `failing_outside`. Kubeast doesn't check those destinations' health. When every failing workload calls another failing workload, `no_start: cycle` explains why there is no path. Edges with drops include Hubble's `drop_reasons`, such as `POLICY_DENIED` for a NetworkPolicy. `anomaly_rank` uses this result for `call_order` and reports `truncated` if the result or any contributing source was truncated.
- Enable `ai.edgeGap` (off by default) to compare mean call times in `edge_gaps`. Kubeast reads the sums and counts from `traces_service_graph_request_client_seconds_sum`/`_count` and `traces_service_graph_request_server_seconds_sum`/`_count`. It compares the selected window with the immediately preceding window of equal length (`offset`). Subtracting the callee's mean from the caller's gives the mean time spent outside the callee.

  The list shows up to 5 calls, largest increase first. To qualify, either side's mean must grow by 50 ms and reach at least twice its previous value. If there were no earlier calls, `time_outside_callee` supplies the rule. `where` identifies an increase in the gap (`between`), the callee time (`callee`) or both. If the gap grew, `scope` counts other calls involving either end that were observed in both windows and whose gaps also grew. If the callee slowed down, `callee_calls_grew` lists its own calls that qualified. Only edges without `connection_type` compare both ends of one call. The trace source reports availability in `edge_gap` as it does for `client_p90`. The narrowing step doesn't read these values.
- Reads per call: one label read and three queries for the traces, four with `features.callGraph.clientLatency`, four more with `ai.edgeGap`, and the traffic lines' reads (§18): fourteen at most with all of them. Nothing is read with the switch off.
- **Check**: `topk(10, sum by (client, server) (increase(traces_service_graph_request_total[1h])))` in Prometheus, `count(traces_service_graph_request_client_seconds_bucket)` for the callers' side, and `count(traces_service_graph_request_client_seconds_sum)` and `count(traces_service_graph_request_server_seconds_sum)` for the edge gaps.

## 21. Profile store (Pyroscope)

With `features.profileStore.enabled` (off by default) and `modules.dashboards.enabled`, the dashboards module reads continuous profiles from a Pyroscope (Grafana Pyroscope) through its HTTP API: the profile types, label names and values, a flame graph over a range, the top functions of it and a profile split by a label (Split). The store is optional: a cluster without one has no profile screen or AI tool, and every profile route answers 404.

- **What must be there**: a Pyroscope the Kubeast pods can reach over `http(s)`, holding the cluster's profiles with a label for the cluster (default `cluster`), one for the namespace (`namespace`) and one for the service (`service_name`). The chart's `features.profileStore.labels` names them, and a cluster whose profiles carry others saves its own in Edit → Label names → Profiles. The metrics store's cluster label (`features.prometheus.clusterLabel`) can be set per cluster the same way (Metrics). A profile agent (Grafana Alloy `pyroscope.scrape` or `pyroscope.ebpf`, or a Pyroscope SDK) must put the cluster label on the profiles it sends; Kubeast does not add it.
- **How Kubeast finds it**: `url` and `clusters` (Kubeast cluster ID: value of the cluster label) in the chart, or, with both empty, the store each cluster registers for itself under Admin → Clusters → Stores. With several stores a read names one with `?source=`, and a name the cluster does not have is a 404, never another store.
- **How a read is held to the cluster**: the selector of every read starts with the cluster's label and, for a grant limited to namespaces, the namespace label with only those namespaces. A caller's own matches (`service`, `pod`, `label=name=value`) are equality matches on other labels; a match on the cluster, namespace or service label is refused with 400. A store that holds several clusters' profiles is safe to share only while its profiles carry the cluster label. The namespace boundary of a grant limited to namespaces (`modules.dashboards.queryPool.namespaceScope`) holds only when the collector sets the namespace label and apps cannot push to the store themselves: the label is whatever the sender wrote, so an app in another namespace that pushes with an SDK and `namespace=shop` is shown to a person who has only `shop`. A cluster's own label names (Edit → Label names → Profiles) are read like the log search's, and while its settings cannot be read its profile reads answer 503 rather than being made with the installation's names (the log search entry says more).
- **Calls made**: `POST /querier.v1.QuerierService/ProfileTypes`, `LabelNames` and `LabelValues` (JSON, `matchers` for the labels) and `GET /pyroscope/render?query=&from=&until=&format=json&maxNodes=` for the flame graph, and `SelectSeries` (with a `limit` of 51: the Split by a label; Pyroscope reads `limit` from 1.9 on; one more read grouped by nothing when the store gives all 51), with `Authorization` from `auth.existingSecret` (key `authorization`) and `X-Scope-OrgID` from `tenant` when set. The status route asks `GET /ready`. A store older than 1.9 was not tried. By the code: one that ignores `limit` answers every value, Kubeast lists the largest 50 and counts the rest in `more` as it did before the limit, and an answer past 16 MiB is an error; one that refuses the field with a 400 is answered 400 and with another error 502, which the Split shows, and a 404 gives the label's values with no shares.
- **Limits**: a range of at most `maxRange` (24h), `maxNodes` nodes asked of the store (2048), `perUserPerMinute` reads a person a minute on the whole service (20) and, for a read made for a dashboard the person may read, the query pool's minute shared with log and trace reads. A flame graph past 256 KiB is cut from its deepest level (`cut`).
- **Who may read**: anyone the cluster lets read pod logs in the namespaces asked, with `resource.pod.read` (the log reads' rule). `render`, `top`, `series` and `flamechart` write a `k8s.profiles.query` audit row.
- **Check**: `curl -s "$URL/pyroscope/render?query=process_cpu:cpu:nanoseconds:cpu:nanoseconds%7Bcluster%3D%22<value>%22%7D&from=now-1h&format=json" | head -c 300` answers a `flamebearer`; `curl -s -X POST -H 'Content-Type: application/json' -d '{}' "$URL/querier.v1.QuerierService/ProfileTypes"` lists the types.
- **A Parca server instead**: a cluster may register a [Parca](https://www.parca.dev/) server (kind `parca`, Admin → Clusters → Stores) for its profiles; the chart's install-wide store stays Pyroscope. It takes a URL, the cluster value and, if set, `Authorization`; it takes no tenant. The reader is written against Parca v0.30.1 from its source and is tested against a fake server. It has also read a running Parca v0.30.1 fed by Parca Agent v0.52.1 (types, labels, flame graph, table and flame chart), on a host outside Kubernetes where the Agent's relabeling stood in for the pod labels. **The cluster label of a Parca store is not an access boundary**: give each cluster a Parca server of its own. A grant limited to namespaces is refused (403), because a profiled process can write the `namespace` label itself. The reads go to `GET /api/profiles/{types,labels,query_range,query}`; the flame chart needs a Parca store. Before rolling back to a release without the kind, make a Pyroscope store the default or delete the Parca stores: the older release answers 404 where a Parca store is the default. The database migration's Down deletes the Parca stores; their Secrets stay in the cluster.

## 22. App map: zones and nodes

The App map's **Zones and nodes** tab ([Dashboards](dashboards.md#app-map)) draws a connection as crossing zones or staying in one. [Infra Map](features.md) groups nodes by the same zone label; nodes without it stand together as "No zone".

- **What must be there**: Hubble Relay (§16) or Network Flow Monitor (§19) for the connections. For Hubble the zone of an end is the label `topology.kubernetes.io/zone` of the node its pod runs on, so the nodes must carry it (every managed Kubernetes service sets it; on your own nodes label them). Network Flow Monitor names the zone itself.
- **Reads**: the flows route takes `nodes=1` to name the node of each pod end in the namespaces the person may read, and the screen reads the node list once a minute at most (`GET /api/v1/cluster/nodes`), as the person, so the person needs `list` on `nodes`. `kubeast:cluster-reader` (Read, Write and Admin) has it.
- **How it looks when missing**: a person who may not list nodes (a grant limited to namespaces), or nodes without the label, gets connections whose zone is not known: they are drawn dotted with "zone not known" and counted apart, never as staying in a zone or crossing one. A failed node read is said with its reason and the connections already read stay.

## 23. GitOps screens (Argo CD, Flux, Argo Rollouts)

The GitOps screens ([GitOps screens](features.md#gitops-screens)) list objects of CRDs the cluster may or may not have. They read as the person, so the cluster's RBAC decides, and the built-in `kubeast:viewer` group (Read: `view` and `kubeast:cluster-reader`) holds no rule for these groups: a Read user sees the cluster's refusal on the screen, named by kind, until a role grants it.

- **Needed** (one rule, `list` and `watch`; `get` too for the drawer a row opens): `argoproj.io` `applications` (Argo CD) and `rollouts` (Argo Rollouts); `kustomize.toolkit.fluxcd.io` `kustomizations`; `helm.toolkit.fluxcd.io` `helmreleases`; `source.toolkit.fluxcd.io` `gitrepositories`, `ocirepositories`, `helmrepositories` and `buckets`. `list` reads the page, and `watch` keeps a list of up to 300 objects current. Only the tool whose screen you open is read.
- **How it looks when missing**: a kind the CRD does not exist for is shown as not installed; a kind the cluster refuses (403) is named as refused with the cluster's words, and the other kinds of that tool still show. A grant limited to namespaces reads only those namespaces and says so.
- **Granting it**: create a ClusterRole with the rule and bind it to the group that should see these screens. For every Read user, bind it to the group `kubeast:viewer` with a ClusterRoleBinding. For some people only, use a custom role (`auth.impersonation.customRoles`, then create a role of that name in Admin → Roles, with the screens' keys `menu.cluster` and `resource.objects.read`) and apply the rendering to every registered cluster:

```yaml
# ClusterRole, applied to each registered cluster
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: kubeast-gitops-reader
rules:
  - apiGroups: [argoproj.io]
    resources: [applications, rollouts]
    verbs: [get, list, watch]
  - apiGroups: [kustomize.toolkit.fluxcd.io, helm.toolkit.fluxcd.io, source.toolkit.fluxcd.io]
    resources: [kustomizations, helmreleases, gitrepositories, ocirepositories, helmrepositories, buckets]
    verbs: [get, list, watch]
```

```yaml
# values: binds the group kubeast:role:gitops-reader to that ClusterRole
auth:
  impersonation:
    customRoles:
      - name: gitops-reader
        clusterRoles: [kubeast-gitops-reader]
```

Remove from the ClusterRole the groups of a tool you do not run. Kubeast writes nothing to these objects.

## 24. Service knowledge: SLO resources (alpha)

With `serviceKnowledge.enabled` (off by default), `GET /api/v1/cluster/service-context` also reads the SLO resources of a tool you already run. Without one, or with its CRD absent, the answer holds the annotation's SLO alone and says nothing about it.

| Tool | Resource | Joined to a workload when | Read from it |
| --- | --- | --- | --- |
| [Sloth](https://github.com/slok/sloth) | `prometheusservicelevels.sloth.slok.dev` (`v1`) | `spec.service` is the app's name | Each `spec.slos[]` name and objective. It states no window, so none is shown |
| [Pyrra](https://github.com/pyrra-dev/pyrra) | `servicelevelobjectives.pyrra.dev` (`v1alpha1`) | The resource's label `app.kubernetes.io/name` is the app's name | The resource's name, `spec.target` and `spec.window` (a window written as more than one number and unit, or in years, is left out) |

- The app's name is the workload's label `app.kubernetes.io/name`, else the workload's name.
- Only resources in the workload's own namespace are read, so that a grant limited to namespaces stays inside them. Keep the resource in the app's namespace, and label a Pyrra resource as above. The examples of both projects put it in `monitoring`, where it joins nothing; use the annotation `service.kubeast.io/slo` instead if you cannot move it.
- A resource whose `app.kubernetes.io/instance` differs from the workload's is not joined. When two apps of one name run in a namespace, label both sides with `app.kubernetes.io/instance`; without it the SLO shows on both. Each line names its resource (`resource`).
- One answer lists each resource kind once, 500 at most, and holds 20 SLOs; `slo_truncated` says when there were more. The lists have two seconds together; what was not read in time is named in `slo_unread`, and no `slo_mismatch` is claimed while something was not read.
- When the cluster's API discovery fails, the resources count as absent for a minute and `slo_unread` does not name them.
- **Permissions**: the person needs `list` on the two resources. `kubeast:cluster-reader` gives `get`, `list` and `watch` on them to the Read and Write roles, whatever the switch says; **re-apply the RBAC** on a cluster where it was applied before 0.9.2 (§1). A custom role or a namespace-limited grant adds the rule to its own ClusterRole. A person who may not list one gets the rest of the answer with its name in `slo_unread`.
- The investigator identity is not given them. To give it, add to `features.alertInvestigation.extraRules`:

  ```yaml
  - apiGroups: [sloth.slok.dev]
    resources: [prometheusservicelevels]
    verbs: [get, list]
  - apiGroups: [pyrra.dev]
    resources: [servicelevelobjectives]
    verbs: [get, list]
  ```

- **Check**: `kubectl --context <cluster> get prometheusservicelevels,servicelevelobjectives -A`
- Read from the CRDs of Sloth v0.16.0 and Pyrra v0.10.2, not verified on a cluster.

## Verified versions (2026-10-13)

| Component | Version | How |
| --- | --- | --- |
| prometheus-community/prometheus | chart 29.49.0 (Prometheus v3.16.0) | Installed on kind with the example values as is (29.36.1) → Kubeast discovered `monitoring/prometheus-server:9090`, queried cAdvisor, node-exporter and kube-state-metrics metrics, optimization source `prometheus`. With 29.39.0 the render of the example values differed only in chart labels; with 29.49.0 also in the images and in the bundled node-exporter's security context (all capabilities dropped, seccomp `RuntimeDefault`), probe timeouts (5 s) and Linux node selector |
| opencost/opencost | chart 2.5.35 (OpenCost 1.121.5) | Installed with the example values as is (2.5.32) → discovered `opencost/opencost:9003`, cost rows per namespace. With 2.5.35 the render of the example values differs only in chart labels and the OpenCost image |
| `scripts/render-target-rbac.sh` + `cluster-values.yaml` | — | Before applying, Read cost and Prometheus queries got 403 → after applying, 200 |
| kube-prometheus-stack | 92.3.0 | Only the Service name and port, checked by render |
| metrics-server | v0.9.1 | Development cluster 2 (`deploy/kind/second-cluster.yaml`) |
| Kyverno | 1.20.0 (chart 3.10.0) | Development cluster 2 |
| Alertmanager | v0.35.1 | Development cluster 2 — an alert added with `amtool alert add` came in through the webhook and was investigated (e2e `alert-investigation.spec.ts`) |
| Loki · OpenTelemetry Collector contrib | 3.7.9 · 0.166.0 | 10-14 (3.7.8 · 0.162.0), raised 10-21. Collectors of two clusters write to one Loki in development cluster 2: Job logs found by text and by workload, 0 lines from the other cluster, and still found after the Job was deleted (e2e `log-search.spec.ts`) |
| OpenTelemetry Collector contrib `host_metrics` | 0.166.0 | 10-17 (0.162.0), raised 10-21. Development cluster 1 (no node-exporter, `scripts/kind-hostmetrics.sh`) remote-writes to cluster 2's Prometheus. Compared with cluster 2's node-exporter, which sees the same kernel: memory 70.6% / 70.7%, the same total memory bytes, Load 6.72 / 6.66, CPU 13.3% / 13.5%; the node drawer and dashboard filled (e2e `node-hostmetrics.spec.ts`). In 0.162 the names `hostmetrics` and `prometheusremotewrite` are deprecated aliases, so `host_metrics` and `prometheus_remote_write` are used |
| VictoriaMetrics | v1.157.0 (single-node, cluster, vmagent) | 10-20 (v1.154.0), raised 10-21. Development cluster 2 (`scripts/kind-victoriametrics.sh`, with the same scrape config as cluster 2's Prometheus): node memory total is the same bytes in Prometheus and in the single-node and cluster versions; `/-/healthy` is 200 on the single-node version and on vmselect with its path; rules and alerts are empty placeholders; the vmselect targets API gives 400 → `up`; metadata types and descriptions are present (e2e `victoriametrics.spec.ts`) |
| Grafana | 13.3.2 | 10-17, development cluster 2 (`scripts/kind-grafana.sh`). Metrics and logs read through the data source proxy equal the values read directly, and the dashboard and node drawer fill. A wrong token gives 401 in the status. An alert sent by a webhook contact point test is investigated (e2e `grafana.spec.ts`) |
| Argo CD | 3.6.3 (core install) | 10-21, development cluster 2 (`scripts/kind-argocd.sh`). An Application syncs the podinfo chart. Checked: tracking annotation, 409, audit row, drawer badge, `gitops_status` (e2e `argocd-real.spec.ts`) |
| Cilium (Hubble Relay) | 1.20.5 | 10-24, a kind cluster of its own without the default CNI (`scripts/kind-cilium.sh`, Relay TLS on). Read in `proxy` mode as a Read user: client → web on port 80 is FORWARDED with the NetworkPolicy `web-only-client` in `ingress_allowed_by` and the replies folded in, and stranger → web is DROPPED with `POLICY_DENIED` at ingress, as the policy says. A namespace-limited user gets 403 from the cluster; the drawer's "Why?" names the rule; MCP gives the same groups (e2e `network-flows.spec.ts`). 10-25: the `drop` metric with the labels of §17, scraped by Prometheus v3.15.0 on that cluster (`deploy/kind/cilium-prometheus.yaml`): the drawer and `network_drops` give the peers, reasons and counts of a direct query, and a namespace-limited user gets 403 from the cluster (e2e `network-drops.spec.ts`) |
| Microsoft Retina (Hubble control plane) | 1.3.3 | 10-25 (1.3.0), raised 11-28 and run again with 1.3.3 on 11-29. A kind cluster with kindnet (`scripts/kind-retina.sh`, `deploy/kind/retina-values.yaml`). Read in `proxy` mode: a Deployment's recent flows find its pods by name, with the workloads named from the pods; client → web is one line, counted at web's ingress, not at the Service's cluster IP; with the pod labels, the metric lines equal a direct query of the SYNs at web's ingress (e2e `network-retina.spec.ts`). Policy drops were not reported as drops there (kindnet) |
| Calico (Goldmane, Whisker) | 3.33.0 (Tigera operator 1.44.0) | 10-25, a kind cluster of a control plane and a worker (`scripts/kind-calico.sh`), Whisker on the worker. Without the policy above the API server proxy timed out; with it, read in `proxy` mode: client → web allowed by the NetworkPolicy `web-only-client`, stranger → web denied at web, a Pod drawer showing its set, the Resource Graph's lines with stranger → web dropped; a pod in another namespace still could not reach Whisker (e2e `network-calico.spec.ts`) |
| The stack of [target-stack.md](target-stack.md) | charts metrics-server 3.14.0, kube-prometheus-stack 96.2.1, OpenCost 2.5.35, Loki 22.0.1, OpenTelemetry Collector 0.184.3, Tempo 3.2.2 | 12-19, one kind cluster with the example values (`scripts/kind-target-stack.sh`), read through the API server proxy: the cAdvisor, kube-state-metrics and node-exporter counts equal a direct query of Prometheus, log lines are found under `k8s_cluster_name`, a trace is found by `k8s.cluster.name`, and the service graph metrics in Prometheus carry the namespace on both sides (e2e `target-stack.spec.ts`). OpenCost was installed there, its answers not compared |
| GPU, DRA, VPA, Gateway API, ingress-nginx | — | Based on the code, not verified on a real cluster |

On kind nodes the root filesystem is not picked up as `mountpoint="/"`, so disk utilization is empty, and local-path volumes have no volume stats. Real nodes and CSI drivers do produce these values.
