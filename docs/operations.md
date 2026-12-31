**English** | [한국어](ko/operations.md)

# Operations features

## Policy reports

Policy engines such as Kyverno and Trivy Operator write a report for each resource. Kubeast reads and displays `wgpolicyk8s.io/v1alpha2` objects of both kinds, `PolicyReport` for namespaced resources and `ClusterPolicyReport` for cluster-scoped resources. It doesn't create policies or store the report data.

- Open Security → Policy Reports to see the results.
  - Totals of fail, warn, error, pass and skip.
  - A by-policy tab (category, severity, source, Namespace count) and a by-Namespace tab.
  - A results tab with result, severity, policy, Namespace and search filters. Clicking a row opens that resource's drawer.
  - The "Policy violations" section of a drawer lists that resource's fail/warn/error rows. A workload also shows its pods' rows, because most policies look at Pods.
  - If a result names several resources, each resource's drawer shows the row.
  - Other drawers, including those for ConfigMaps, Services, Namespaces and custom resources, show policy violations after their own sections. For a cluster-scoped object, the rows come from ClusterPolicyReports.
  - Reports that could not be read show the reason.
  - If the cluster has no CRD, the screen shows "is not installed" and hides the section in the drawer.
- **API**:
  - `GET /api/v1/cluster/policyreports/status`: enabled, CRD present.
  - `…/summary?namespace=`: by-policy and by-Namespace totals. It counts result rows, not the reports' `summary`.
  - `…/results?namespace=&policy=&result=fail,warn&severity=&kind=&search=&limit=`: default fail, warn, error. At most 2,000 rows; `total` is the count before truncation.
  - `GET /api/v1/cluster/namespaces/{ns}/policyreports/resource?kind=&name=&api_version=`: pass the optional `api_version` to exclude objects with the same Kind and name in another group. For a workload, this filter also excludes pods whose owner belongs to another group.
  - `GET /api/v1/cluster/policyreports/resource?kind=&name=&api_version=`: a cluster-scoped resource's rows, from the ClusterPolicyReports.
  - Without the CRD, the data routes return an empty list and `X-Kubeast-Not-Installed`.
- Kubeast reads reports as the signed-in user, so cluster RBAC determines which reports they can see.
  - The Kyverno chart default (`rbac.roles.aggregate.view: true`) adds report reads to `view`, so Read (`kubeast:viewer`) can read them too.
  - With a Namespace-scoped grant, Kubeast lists reports separately in each permitted Namespace. It never requests the full list.
  - Only the whole-cluster view includes ClusterPolicyReports. If someone with a Namespace-scoped grant opens a cluster-scoped object's drawer, it explains that these reports are outside the grant.
- Kubeast reads reports only when you open them. It caches the results for 60 seconds per cluster, Namespace and user.
  - Refreshing the screen sets `force_refresh=true`. This reads the reports again and replaces the cached results. Kyverno writes reports for new Pods and Deployments after about 20 seconds and for new ReplicaSets after about 40 seconds.
  - Reading stops at 5,000 reports or 50,000 result rows with `truncated: true`. The screen flags truncated results. Narrow the query by Namespace or policy.
  - Reports are fetched in pages of 500.
- Permission, switch and audit:
  - Permission `resource.policyreport.read`, included in the Read role's `resource.*.read`.
  - Chart `features.policyReports.enabled`, default on. When off, the API returns 404 and the menu and section are hidden.
  - Reading policy reports is an ordinary read and doesn't generate an audit record.
- The Kyverno install and policies of the dev second cluster are in `deploy/kind/kyverno-*.yaml`.

## Cluster hygiene check

Use Cluster Hygiene to find configuration risks in running workloads and other cluster resources, even when they appear healthy. Use Check issues for current failures. Cluster Hygiene also records sign-off on the monthly check for ISMS-P 2.10.2 security configuration monitoring and 2.11.2 periodic inspection.

Select a cluster in Cluster → Cluster Hygiene to run the checks. k8s-service reads Pods, Namespaces, NetworkPolicies, RBAC and `kubernetes.io/tls` Secrets as the viewer (impersonation). It evaluates the resources immediately, without installing an external scanner or running a background job. Lists it can't read appear under "skipped checks". A check that did not read all of its lists says "Not read" instead of 0, or `N+` where some were found. A severity or exempt count says `N+` (also `0+`) when some of the checks that give it were read, and "Not read" only when none was; in the API these are `counts.<name>_not_read` (1 in part, 2 none) and `checks[].not_read`. A 0 in a sign-off saved before 0.9.2 may be a count that was not read: open the sign-off to see the lists it could not read.

| Check | Basis | Severity |
|---|---|---|
| privileged, host namespaces (hostNetwork/PID/IPC) | Pod Security Standards baseline, CIS 5.2.2~5.2.5 | Critical |
| hostPath, hostPort, capabilities outside baseline, other baseline items (HostProcess, probe host, AppArmor, SELinux, /proc, seccomp Unconfined, sysctl) | PSS baseline (the allowed values of the v1.37 table as they are), CIS 5.2.8~5.2.12 | Warning |
| restricted not met (privilege escalation, non-root, seccomp, drop ALL, volume types) | PSS restricted, CIS 5.2.6/5.2.7 | Info |
| `:latest` and untagged images (digest-pinned passes), no memory limit | Kubernetes Images, security checklist | Warning |
| no CPU/memory requests | security checklist | Info |
| Namespaces without a PSS `enforce` label, Namespaces without a NetworkPolicy | security checklist, CIS 5.2.1/5.3.2 | Warning |
| use of the `default` Namespace, default ServiceAccount token mounted | CIS 5.6.4, 5.1.5/5.1.6 | Info |
| cluster-admin bindings (except the default `cluster-admin`, `kubeadm:cluster-admins`, `system:`, `eks:`), Roles/ClusterRoles with `*` verbs/resources | CIS 5.1.1, 5.1.3 | Warning |
| TLS certificate expiry (expired or within `tlsCriticalDays` = critical, within `tlsWarnDays` = warning). The server parses only `tls.crt`, and the response carries only the expiry date and the target name | security checklist; cert-manager renews at 2/3 of the lifetime | Critical/Warning |
| **Upgrade readiness** (target = current minor + 1, shown at the top of the screen): removed APIs left in Helm release manifests (the next `helm upgrade` breaks); CRD storedVersions that are not served; clients still calling deprecated APIs (`apiserver_requested_deprecated_apis`, with `/metrics` permission); fail-closed webhooks (no backend/0 ready endpoints = critical, match-all or no caBundle = warning); PDBs that block drains (`disruptionsAllowed 0`); kubelet version skew (higher than the server = critical, more than 3 minors below the target = warning); kube-proxy ipvs (deprecated in 1.35); gitRepo volumes (disabled by default in 1.36); Service `externalIPs` (deprecated in 1.36); `scheduling.k8s.io/v1alpha2` objects (removed in 1.37); cgroup v1 node OSes (deprecated in 1.35, check on the node with `stat -fc %T /sys/fs/cgroup/`) | [Deprecated API Migration Guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/); release changelogs 1.35~1.37; [Version Skew Policy](https://kubernetes.io/releases/version-skew-policy/); for EKS, also the console's Upgrade insights | Critical/Warning/Info |

- Pods of the same workload (Deployment, StatefulSet, DaemonSet, Job) are grouped into one row, with the pod count.
- System Namespaces (`excludeNamespaces`, default kube-system, kube-public, kube-node-lease) are left out of the workload, Namespace, Role and TLS checks.
- **Exemptions**: put both of these on the object (for pods, on the template) or on its Namespace:
  - `kubeast.io/hygiene-exempt: "image.latest,pss.hostpath"` (or `*`)
  - `kubeast.io/hygiene-exempt-reason: <reason>`

  The finding then stays as "Exempt: <reason>" and is counted separately. If the reason is missing, the finding explains why the exemption does not apply.
  The `kubeast:admin` binding the chart creates is already exempt this way.
- **Export and sign-off**:
  - Download CSV (BOM, CRLF, formula characters neutralized) or JSON.
  - Signing off per cluster with a note saves the report of that moment as a snapshot (`hygiene_reviews`, kept for `retention.reviewDays`).
  - On the cluster Kubeast runs on, a snapshot a global admin signed reads, for anyone else, without the TLS certificate and Helm release findings of [Kubeast's own namespace](cluster-requirements.md#who-reaches-kubeasts-own-namespace) and without their counts, as that reader's own scan does.
  - The screen shows the last sign-off and the next due date (`intervalDays`, default 30 days).
  - Past sign-offs come a page at a time, newest first: `GET /api/v1/cluster/hygiene/history?cluster=<id>&limit=<1–100>&offset=<n>`.
  - Its `X-Kubeast-Total` header is how many sign-offs the cluster keeps; the tab's footer and the AI tool `hygiene_history` give that count.
  - Automation such as n8n can fetch `GET /api/v1/cluster/hygiene?cluster=<id>&format=json` with an API key.
  - A finding's `message` is an English sentence, also in the CSV and snapshot. The screen receives the same content as `message_key` and `message_args`, and shows it in the screen language.
- Permissions: viewing the report and its history is `resource.hygiene.scan` on that cluster, which an Admin grant there holds and Read and Write do not; a grant limited to namespaces is refused it, since the report spans the cluster. The global role's `admin.hygiene.read` reads every cluster's report. `admin.hygiene.export` and `admin.hygiene.signoff` are global too, so the export and the sign-off are for global Admins and roles that hold them.
- Audit:
  - The scan is `k8s.hygiene.scan`. It is a sensitive read because it reads Secrets, so the request gets 503 when it cannot be recorded.
  - Also `admin.hygiene.export`, `admin.hygiene.signoff` and `admin.hygiene.read` (snapshot).
- The report only reads and fixes nothing. Fixes go through gitops.

```yaml
features:
  hygiene:
    enabled: true            # false = menu and API 404
    intervalDays: 30
    excludeNamespaces: [kube-system, kube-public, kube-node-lease]
    tlsWarnDays: 30
    tlsCriticalDays: 7
```

## Argo CD guard (GitOps)

Objects deployed by Argo CD carry a tracking annotation (`argocd.argoproj.io/tracking-id`, value `<app>:<group>/<Kind>:<ns>/<name>`).
With `gitops.argocd.enabled: true`, the console reads that mark and puts an "Argo CD · <app>" badge on the drawer header. The badge links to the Argo CD app page when `url` is set.
The guard checks console changes to tracked objects.

- With `mode: warn` (default), the confirmation window says "a change made here is reverted on the next sync. Change it in Git instead". The operation can proceed.
- With `mode: block`, k8s-service returns 409 for write requests (`managed by Argo CD application <app>; change it in Git`). It also refuses AI writes that apply, delete, patch, annotate, label, scale or roll out the object. The drawer disables delete and YAML apply.
  - The guard identifies the target from the request path or the JSON sent to `resources/yaml/apply`. It also checks the object named in the YAML and refuses the write if Argo CD manages it.
  - If the guard cannot read the target, it rejects the write with `could not check whether Argo CD manages …` and the status of the failed read. A missing object or a kind the cluster does not serve counts as unmanaged, so the write returns its own result.
  - Before an AI tool deletes every object of a type, it reads the targets. It refuses the operation if any target is managed or if there are more than 5,000 objects to read.
  - The route checks permissions first. A caller without permission gets 403. The response contains no Application name, and there is no `k8s.gitops.refuse` row.

The annotation counts only when it points to the object itself; annotations copied along through a pod template are ignored.
An object without a namespace (a ClusterRole, a StorageClass, a PersistentVolume) counts too: Argo CD writes its Application's destination namespace in the annotation, and that part is not compared. Argo CD does not annotate CRDs, so a CRD counts as unmanaged.
Installations that still use the label method (`app.kubernetes.io/instance` or `application.instanceLabelKey` in `argocd-cm`) set that key in `instanceLabel`.
Helm release operations and creating new objects are not covered. A node's cordon, uncordon and drain are refused like any other write when Argo CD manages that Node.

## Overview quick actions (issues · optimization · storage)

All three cards show read-only results computed by k8s-service (the same numbers as the AI tools).

- **Check issues** — `GET /api/v1/cluster/issues?window=<minutes>` covers:
  - pods: Phase, Ready, waiting/terminated reasons such as CrashLoopBackOff, restarts
  - workloads: Deployment `ProgressDeadlineExceeded`/unavailable, StatefulSet and DaemonSet not ready, Job failed, CronJob last run failed, HPA at its maximum
  - nodes: Ready≠True, pressure conditions
  - PVCs: unbound

  Each object row includes its Warning events from the last `window` minutes, with the reason, times and number of occurrences.

  - The default range is `features.issues.eventWindowMinutes` (60); the screen can switch it to 1h/6h/24h.
  - Set `namespace=<name>` to read pods, workloads, PVCs and Warning events only in that namespace. Node reads are unchanged. For a namespace-limited grant, requesting an unlisted namespace returns 403. Omitting the parameter reads each permitted namespace.
  - Clicking a row opens that object's drawer.
- **Optimization suggestions** — `GET /api/v1/cluster/optimization?namespace=…&window=<hours>` returns a table of running pods, one row per container.
  - Each row has:
    - the requests/limits
    - Usage over the last `window` hours. With Prometheus, the row shows the CPU 95th percentile of the Pods running now and the maximum memory, the latter also over the workload's earlier Pods (not when the store holds several clusters and this one has no cluster value). Without Prometheus, it uses the current metrics-server value. If neither is available it shows "None".
    - recommended values: CPU = p95, memory = max + 15%, minimum 10m/100Mi (the simple strategy of Robusta KRR)
    - flags: `cpu_over`, `cpu_under`, `mem_over`, `mem_under`, `no_cpu_request`, `no_mem_request`, `no_mem_limit`
  - The default range is `features.optimization.windowHours` (24).
  - "Explain with AI" sends the table to the model unchanged. The model explains the numbers and suggests what to change first. It does not adjust the numbers.
- **Apply without restart** — `POST /api/v1/cluster/namespaces/{ns}/optimization/resize` with body `{kind, name, container, cpu_request_m?, mem_request_bytes?, api_version?}`, which is the optimization row as is (`api_version` = the workload's: only the pods of an owner of that group).
  - It changes the container requests of every running pod of that workload through the Pod `resize` subresource, GA in Kubernetes 1.35+.
  - Chart `features.inPlaceResize.enabled`, default on. On an older server, the button is hidden and the API returns 409.
  - The QoS class is kept:
    - Guaranteed changes the limits too.
    - Burstable raises only limits lower than the new request.
    - BestEffort is skipped.
  - Resources whose `resizePolicy` requires a restart, and containers with no change, are skipped too.
  - The answer per pod is `resized`, `pending` (kubelet's `PodResizePending`: Infeasible, Deferred), `skipped` or `error`.
  - The workload template is not changed, so the next rollout restores the original values.
  - Permission `resource.pod.edit`. The Argo CD guard applies by workload. Audit `k8s.pod.resize`: one row per call, with per-pod results.
  - "Adjust resources" on the container card of the Pod drawer sends the same call with `kind: Pod` and changes the container requests (CPU m, memory MiB) of that one pod — same permission, switch and rules.
- **Cost (Cost menu)** — `GET /api/v1/cluster/cost?window=1h|6h|12h|24h|48h|7d|14d|30d&aggregate=namespace|controller`.
  - It returns as rows the `/allocation/compute` of the OpenCost inside the target cluster, as one accumulated interval with idle excluded.
  - That OpenCost is a port-9003 Service with `opencost` in its name. It is looked for in the `opencost`, `kubecost`, `monitoring` and `cost` namespaces, then in every namespace by the label `app.kubernetes.io/name=opencost`, and checked with `/healthz`. It is queried through the API server proxy, the same way as Prometheus.
  - Each row has name, Namespace, kind (for workloads), CPU/memory/GPU/PV/network/LB/total cost, core-hours, byte-hours and efficiency.
  - The workload aggregation asks OpenCost for `namespace,controller`, so each row knows its Namespace.
  - **Users with a Namespace-scoped grant get only those Namespaces' rows** (`scoped: true`), and the totals come from those rows only.
  - Allocations are **read by impersonating the signed-in user, so the target cluster's RBAC is the ceiling**.
    - The default `kubeast:viewer` (Read) has only `view` + `kubeast:cluster-reader`, without `services/proxy`. So the cluster refuses with 403, for the Prometheus proxy too. The refusal is shown in the cluster's own words, which name the store's Service, port and Namespace, so that an administrator knows which one to open. It holds no address and no data of the store.
    - Reads work from `kubeast:operator` (Write, `edit`) up.
    - To open it to Read, list that cluster's OpenCost and Prometheus Services in the chart value `auth.impersonation.viewerProxyServices`. Then render and apply the Role, which allows only GET on `<service>:<port>` in that Namespace.
  - The response cache is 60 seconds **per user (identity)**. OpenCost discovery (which Service) is done with the overview cache identity and kept for 10 minutes (5 minutes when nothing was found).
  - `GET /api/v1/cluster/cost/status` gives whether it was found and its address. A search that could not look (a Service list failed or was refused, `/healthz` did not answer) is not "not found": `available` is `false` and `check_failed` is `true`, with `refused` (the cluster answered 403) and `reason`; it is asked again after 30 seconds. `GET /api/v1/cluster/cost` then answers instead of 404 with a code that Kubeast chooses and never the cause's own (a 404, 401 or 400 of the search is not a not-found, a sign-out or a bad request): 403 when the list was refused, 504 when it ran out of its time, 503 when the API server has no endpoint for the Service, 502 for anything else (a failed list or `/healthz`, the Service's own 401 or 403, a search that did not run or finish). The message of every one of them contains "could not check for OpenCost"; an answer that contains "opencost allocation request failed" is OpenCost found and its allocation not read. The AI `cost` tool reads those words before the code (`check_failed`, and `read_failed` only for the second kind in 502, 503 or 504; any other failure is passed on as its reason), and the console shows the same. The refused list is the console's own read account's (the cluster's cache identity), not the person's. A cluster that refuses the credential Kubeast holds is not one of these: both answer `502` with `code: cluster_credentials_refused`.
  - Permission `resource.cost.read`, included in the Read role's `resource.*.read`.
  - Chart `features.cost.enabled`, default on. When off, the API returns 404 and the menu is hidden.
  - No audit (plain read).
  - OpenCost uses the cloud pricing API on cloud installations. For kind and on-prem installations it uses its default rates of 0.031611/core-h for CPU and 0.004237/GB-h for RAM.
  - When OpenCost is there, the **optimization table** derives unit prices (cost ÷ hours) from the same Namespace's allocation. It adds `pricing` to the response, and these fields to each row:
    - `cost_month_usd`: requests × 730h × pod count
    - `saving_month_usd`: the difference from the recommended value, 0 if negative
  - Kubeast does not install OpenCost itself (the dev second cluster's manifest is `deploy/kind/second-cluster.yaml`).
- **Storage analysis** — adds two things to the PVC list (`?usage=true`): the usage and capacity from Prometheus's `kubelet_volume_stats_*`, and a "Full in <n>d" estimate computed from the 6-hour trend.
  - It requires `features.prometheus.enabled` on and Prometheus scraping the kubelet's `/metrics`.
  - When the CSI driver does not report volume stats (hostPath, local-path, etc.), it shows N/A.
  - The 85%/97% color thresholds and "full within 4 days" match kube-prometheus's `KubePersistentVolumeFillingUp` rule.
- **Prometheus source (per cluster)** — by default, Kubeast finds a Prometheus Service inside the target cluster and queries it through the API server proxy.
  - It looks by label across all Namespaces (`kubeast.io/prometheus=true` → the prometheus chart's server → the Operator's `prometheus-operated`). A Service labelled `kubeast.io/prometheus=true` is read even while it does not answer. Failing that, it takes a port-9090 Service with `prometheus` in its name in a fixed set of Namespaces.
  - When it cannot be found automatically, name it directly in **Service in the cluster** under Admin → Clusters → Edit (`prometheus_service` in `PATCH`), or in the chart's `features.prometheus.service`.
  - The value is `namespace/service:port`, with `…/path` when the API sits under a path. For a VictoriaMetrics cluster, it is `monitoring/vmselect-<name>:8481/select/0/prometheus`.
  - Order: cluster URL → cluster Service → chart URL → chart Service → auto-discovery.
  - Discovery (which Service, remembered per cluster for 10 minutes, or 1 minute when nothing was found or the search failed) runs as the overview cache identity (`kubeast:cache`, group `kubeast:viewer`) and counts a 403 from `/-/healthy` as "present" — so the result is the same whoever opened it first.
  - The queries themselves go out as the signed-in person. So Read (`kubeast:viewer`) can read only when that Prometheus Service is listed in `auth.impersonation.viewerProxyServices`; otherwise the cluster refuses.
    See the Read row of [Roles and permissions](features.md#roles-and-permissions--what-the-built-in-roles-can-do-and-who-they-act-as-in-the-cluster).
  - Without Prometheus, a single-node VictoriaMetrics is found the same way. Kubeast looks for VM operator `vmsingle` or `victoria-metrics-single` chart labels, and for port 8428 with a name like `*vmsingle*` or `*victoria-metrics*`.
    - The status API reports the store type (`flavor`).
    - How VictoriaMetrics differs (rules through `-vmalert.proxyURL`, targets from `up`, metadata v1.137+) is in [docs/cluster-requirements.md](cluster-requirements.md) §3 VictoriaMetrics.
  - With a central store (a Prometheus-compatible API such as Thanos, Mimir or VictoriaMetrics), enter these in Admin → Clusters → Edit (fields of `PATCH /api/v1/clusters/{id}`):
    - **URL**: `prometheus_url`
    - **authentication**: bearer/basic, kept in the `cluster-prometheus-<id>` Secret (`prometheus_auth`)
    - **cluster label value**: `prometheus_cluster_label`
    - **tenant**: Kubeast sends `prometheus_tenant` in `X-Scope-OrgID` to the cluster's Prometheus URL for Grafana Mimir. Mimir uses multi-tenancy by default. With tenant federation enabled, join tenant IDs with `|`. If you leave the field empty, Kubeast sends no tenant header. The deployment-wide setting `features.prometheus.tenant` applies only to the deployment-wide store.
  - **Credentials and the address they are for**: send the URL you read with new credentials, as `prometheus_url_seen`, `log_search_url_seen` or `trace_store_url_seen` (`PATCH /api/v1/clusters/{id}`), or `url_seen` (`PATCH /api/v1/clusters/{id}/stores/{signal}/{name}`), `""` for none. When the stored URL is another one, nothing changes and the answer is 409 with `"code": "store_address_changed"`. A save with a new kubeconfig is checked before the kubeconfig is replaced; when it is still refused afterwards (a change made meanwhile), the kubeconfig stays saved and the answer has `"kubeconfig_replaced": "true"`. The cluster and store windows do this for every store, profile stores too. A request without the field is not held to it.
  - With a label value, a parser injects `cluster="<value>"` (the name from `features.prometheus.clusterLabel`) into the vector selectors of every PromQL query, so only that cluster's series are seen.
  - Where the store is exposed only as a Grafana data source, enter the Grafana data source proxy (`https://<Grafana>/api/datasources/proxy/uid/<data source UID>`) as the URL. Enter a Grafana service account token (Viewer, bearer) as the authentication.
    The log store works the same way; see [docs/cluster-requirements.md](cluster-requirements.md) §3 and §14, and for dev, `scripts/kind-grafana.sh`.
  - Node values read the node-exporter names, or else the OpenTelemetry Collector `hostmetrics` names (`system_*`, nodes by the `k8s_node_name` label). Node values are the dashboard's CPU, memory and disk, and the node drawer cards and 24-hour trends.
    - There is no setting to choose between them.
    - What to align (turning on `system.memory.limit`, etc.) is in [docs/cluster-requirements.md](cluster-requirements.md) §3.
  - Chart settings:
    - `features.prometheus.url` and `auth.existingSecret` (key `authorization`) are the default for clusters without their own URL.
    - `discover: false` turns off in-cluster auto-discovery.
    - `egressCIDRs` is the list (`{cidr, port}`) that opens k8s-service egress to stores on ports other than 443 and 6443, in installs with NetworkPolicy on.
    - `features.clusterStoreAllowedHosts` limits the addresses a cluster's own store URL may name ([docs/cluster-requirements.md](cluster-requirements.md) §3).
  - `GET /api/v1/cluster/prometheus/status?cluster=<id>` answers with:
    - `source` (external/proxy/none), URL, whether auth is set, and label
    - `configured`: whether a Service was named
    - store type (`flavor`) and connection state
    - the reason when nothing was found (`reason`: `not_found` or `discover_off`)
  - The edit window's Check connection uses these values to pick text in the screen language. For VictoriaMetrics, it names the type at the end of the result.

## Log files inside containers

The kubelet collects only stdout and stderr. If an app writes its logs to files, you won't see those entries in `kubectl logs`, Kubeast's Logs tab or its AI log tools.

Enable `features.logFiles.enabled` (default off) to add the **Container output | Log files** switch to the Pod details Logs tab and the Pod drawer's Logs area. Pick a file under an allowed path to read its last N lines or follow it live. The AI tool `logfiles` can list and read the same files but can't follow them. It uses the same routes, permissions, path restrictions and audit row, and masks credentials as it does for other logs.

- k8s-service runs only `ls` and `tail` through `pods/exec` as the signed-in user. It uses fixed commands without a shell.
  - List: `ls -1p -- <directory>`
  - Read: `tail -n N -- <file>`
  - Live: `ls -lindL -- <file>` (size, inode) + `tail -c +<offset> -- <file>`
  - Arguments are passed as an array and never go through a shell.
  - Only files matching the `paths` patterns can be read. Patterns are absolute paths, with `*` and `?` in the file name only, e.g. `/var/log/app/*.log`.
  - Paths containing `..`, `.` or doubled `/` are refused.
  - An invalid pattern keeps k8s-service from starting.
- Set `namespaces` to restrict file reads to pods in those namespaces. Requests elsewhere return 403.
  - With impersonation on, the chart creates the ClusterRole `kubeast:logfile-reader` (`pods/exec` create, get). It binds the Read and Write groups (`kubeast:viewer` and `kubeast:operator`) to it with RoleBindings **in those namespaces only**.
    The Admin group is already cluster-admin, and the Write group can already exec through the default `edit`.
  - Apply the same rendering to the other registered clusters: `scripts/render-target-rbac.sh -f <values> -f <that cluster's values> | kubectl --context <cluster> apply -f -` (it renders the RoleBindings even where the install values set `features.logFiles.bindings: false`).
- **Permission and audit**: `resource.pod.logfile`, included in Read and Write, per cluster.
  - Each file content read and each live connection records `k8s.pod.logfile.read`. It is a sensitive read, so the request gets 503 when it cannot be recorded. `after` = container, path, line count, follow.
  - File listings are names only and are not recorded.
  - Attempts with the permission but outside the paths or namespaces, or whose execution failed, are recorded as failure rows too.
- **When it does not work**:
  - An image without `tail` or `ls` (distroless) gets 422 "cannot be viewed in this container".
  - A file the container user cannot read gets 422, and a missing file 404.
  - The screen warns that file contents are unmasked. If the app logs secret values, change what the app writes.
- **Live view = 2-second polling**: no single long-running `tail -F` is started.
  - The container runtime does not stop that process when the exec client disconnects. So every closed tab would leave a `tail` behind in the app container (measured).
  - Instead, every 2 seconds it reads only what follows the last byte read, with `tail -c +<offset>`. This is a seek, so it does not depend on file size.
  - Now and then, it checks size and inode with `ls -lindL` to follow truncation and replacement (log rotation).
  - Each command ends right away.
  - An SSE comment every 20 seconds keeps the proxy from closing an idle connection (nginx 60 seconds).
  - When the connection drops (the server restarting in an upgrade, a network cut), the browser connects again by itself and sends the mark of the last line it got (`Last-Event-ID` = `<inode>:<offset>`). The stream goes on after that line instead of reading the last lines again. If the file was replaced or truncated in between, it shows the file's last lines with a notice.
  - Each reconnect is an audited read of its own; its row's `after.resume_from` says where it went on from.
  - One read returns at most `maxLines` (default 2000) lines.

```yaml
features:
  logFiles:
    enabled: true
    paths: [/var/log/app/*.log, /srv/app/log/production.log]
    namespaces: [apps]       # empty = all namespaces (then no RoleBinding is created, so the cluster refuses the Read group)
    maxLines: 2000
```

## Log search (Loki)

`pods/log` gives only the current logs of live pods.
When on (`features.logSearch.enabled`, default off), log search finds lines in the log store (Loki) by text and time range, **including restarted and deleted pods**.
Loki and the collector are set up separately ([docs/cluster-requirements.md §14](cluster-requirements.md#14-log-store-log-search)).

- **Screen**:
  - "Search history" in the source switch of the Pod drawer's Logs area and of the Cluster View Logs tab, for that pod and container.
  - A "Log search" section in Deployment, StatefulSet, DaemonSet, ReplicaSet, Job and CronJob drawers, for that workload's pods. It searches only when expanded.
  - Controls: text, time range (15 minutes up to the maximum), regular expression (`.*`), match case (`Aa`), highlighting of matches, and "Load older".
  - A search runs only once on opening, and then from the search button. Each search is audited.
  - Hidden when the cluster has no configuration or the user lacks `resource.pod.read`.
- **API**: `GET /api/v1/namespaces/{ns}/logsearch` (one Namespace) and `GET /api/v1/cluster/logsearch` (all).
  - Conditions:
    - `q` (up to 256 characters)
    - `match=contains|regex`
    - `ignore_case`
    - `pod`, or `workload_kind`+`workload_name` (Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob → the names of the pods that controller creates)
    - `container`
    - `since`, or `start` and `end` (RFC 3339)
    - `limit`
    - `direction`
  - Response = lines, newest first, each with `ts`, `namespace`, `pod`, `container` and `line`. When `truncated`, query again with `oldest` as `end`.
- **The server builds the query**: users do not write LogQL, and every value goes in only as a quoted string. The cluster label matcher (the value from `clusters`) is always added, so several clusters can share one Loki without mixing.
- **Permission**: `resource.pod.read` on that cluster, and only when `get pods/log`, asked as the user's identity, is allowed. Cluster RBAC decides.
  - A cluster-wide search gets 403 when the user has a Namespace-scoped grant on that cluster; pick a Namespace.
  - A read across namespaces leaves out the node shell namespace (`nodeShell.namespace`) unless the user holds `resource.node.shell` on that cluster: a node shell pod's log is everything its terminal printed, and the store may have collected it. Search, LogQL, labels and patterns alike: a LogQL answer shows the matcher in its query, and a search says `hiddenNamespace` in its answer and `hidden_namespace` in its row. Keeping that namespace out of the collector is still better.
- **Limits**:
  - Range: default 1 hour, at most `maxRange` (24h).
  - Lines: `maxLines` (1,000).
  - Query `timeout`: 15s, and 504 past it.
  - Per user per minute: `perUserPerMinute` (20, per k8s-service replica).
- **Audit**: every search records `k8s.pod.logs.search`. It is a sensitive read, so the request gets 503 when it cannot be recorded.
  - `after` = conditions, range, line count, bytes processed. Line contents are not kept.
  - Cluster refusals (403), limit exceeded (429) and store errors (502, 504) are failure rows too.
- **A different Loki per cluster**: when a cluster's logs live in another store, enter that store in "Log search" under Admin → Clusters → Edit. That cluster then uses that store instead of `url`.
  - Fields:
    - URL
    - authentication: Bearer/Basic, the value in the `cluster-logsearch-<id>` Secret
    - tenant (`X-Scope-OrgID`)
    - the label value this cluster has in that store. Empty means "the store holds only this cluster".
  - When every cluster names its own store, `url` and `clusters` can both stay empty.
  - The label **name** and the limits stay the deployment-wide values.
  - "Check connection" (`GET /api/v1/cluster/logsearch/status`) shows which store is used, and whether it answers with the authentication and tenant.
  - With `networkPolicy` on, add that store's host and port to `egressCIDRs` too.
- **Direct LogQL input**: with `features.logSearch.logql: true` (default off), everyone who can use log search gets a "LogQL" toggle next to the search box.
  There is no separate permission; the readable scope is the same as structured search, as below.
  - The server does not parse the query. It skips strings and comments with the same rules as the Loki lexer, and **adds the cluster (+Namespace) matcher to every stream selector** before sending.
    - Even if the user writes `k8s_cluster_name="other"`, it is ANDed, so anything outside the cluster gives an empty result.
    - Over all Namespaces the Namespace matcher is `k8s_namespace_name=~".+"`, as in structured search, so streams without a Namespace label, such as node or control-plane logs kept in the same Loki, are not read.
    - Log queries only (metric queries get 400), up to 4 KB.
    - 400 when there is no selector, or when a literal, comment or selector is not closed.
    - The response and the screen show the query actually sent (`effectiveQuery`).
    - The audit is `k8s.pod.logs.logql`, with the query written, the query sent and the line count.
  - API: `GET /api/v1/namespaces/{ns}/logsearch/query?q=…` and `GET /api/v1/cluster/logsearch/query?q=…` (all NS, only without a scoped grant).
  - The gate (Pod read + `get pods/log` as the user's identity + the per-minute limit) and the audit readiness check are the same as structured search.
  - The former permission `admin.logsearch.query` is gone (DB migration 00019 removes it from roles).
- **The AI's LogQL** (`logs_query`, `logs_labels` and `logs_patterns`): on clusters with log search on, **the AI of anyone who can use structured search** uses them. This does not depend on the screen's `logql` switch.
  - The same injector as above adds the cluster (+Namespace) matcher to every selector, so the AI cannot read more widely than structured search.
  - What it gains is only expressiveness, such as counting, grouping and `| json`.
  - Metric queries such as `count_over_time`, `rate` and `topk` return series. The screen also plots them below the response (`chart=true`).
  - API: `GET /api/v1/[cluster/namespaces/{ns}/]logsearch/logql?q=&step=`, `…/logsearch/labels[?label=]`, `…/logsearch/patterns?q=<selector>` and `…/logsearch/estimate?q=` (the size the log store's index puts on the query: bytes, streams, chunks, entries; no line is read and no audit row is written).
    - The same gate: Pod read + `get pods/log` + per-minute limit.
    - Audit `k8s.pod.logs.logql` (`kind`). Label lists are not audited.
  - **Volume limit** (`features.logSearch.queryMaxBytes`, default 0 = off): with a number of bytes set, `logs_query` first asks Loki's `index/stats` how much the streams of each selector of the query hold over the range, as mcp-grafana's lokiguard does.
    - Past the limit it returns 400 with the size and how to narrow it (a shorter range, more label matchers), and reads nothing. The audit row is a failure with `estimated_bytes`.
    - Under it the answer carries `estimatedBytes`. A store without `index/stats` returns 404 while the limit is set.
    - Off, the index is not asked and the answer and the row are as before.
  - Patterns need Loki's `pattern_ingester.enabled: true`. Without it, the AI gets "no patterns" and counts with `logs_query`.
  - Loki returns only patterns that appear in 30 or more lines within the window (a fixed value in 3.7).

```yaml
features:
  logSearch:
    enabled: true
    url: https://loki.example.com
    auth:
      existingSecret: loki-auth        # key authorization = "Bearer …" or "Basic …"
    tenant: ""                         # X-Scope-OrgID (multi-tenant Loki)
    clusters:                          # Kubeast cluster ID: k8s_cluster_name value
      prod-1: prod-1
      alpha: eks-alpha
```

For development (kind), run `scripts/kind-logsearch.sh up`. It uses one Loki in the second cluster, an OpenTelemetry Collector in both clusters, and the Kubeast values; `down` undoes it.

### VictoriaLogs (alpha)

With `features.logSearch.backend: victorialogs` (v1.55.0 or later, [cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha)):

- **A search comes back empty and the status lists `missing_fields`**: the cluster or namespace field is not a stream field in VictoriaLogs, so the scope filter matches nothing. Make the collector send them as stream fields (OTLP resource attributes, or `_stream_fields` for `/insert/jsonline`), then search again. Lines already stored keep the stream they were written with.
- **`log_search_tenant: VictoriaLogs takes AccountID or AccountID:ProjectID`**: the tenant is numbers only, up to 4294967295, such as `12` or `12:34`. A Loki tenant name is refused while the installation reads VictoriaLogs. Empty reads `0:0`.
- **A search or an anomaly check ends with `timeout`**: VictoriaLogs stopped the read at its time limit. Narrow the range or the filters. The anomaly checks then say they did not run, and give no signal.
- **Service store and tenant**: a cluster's log store named as a Service is read through its API server. Check with the tenant set that only that tenant's lines come back. If the API server proxy does not pass the tenant headers, name the store by its URL instead.
- **One cluster on the other kind**: a cluster's URL or Service can start with `victorialogs+` or `loki+` ([cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha)), whichever kind the installation reads. A value with no prefix is the installation's kind.
  - **A saved tenant is refused after the kind changed**: the tenant is checked as the kind of the cluster's store after the save. Set it to an `AccountID[:ProjectID]` for `victorialogs+` or to a tenant name for `loki+`, or clear it, in the same save as the prefix.
  - **A search answers 400 with the other store's error**: the query is in the other kind's language, for example LogQL on a cluster whose store is VictoriaLogs. Write it in the language the query box names for that cluster, or change the cluster's kind. After a change the screen and the AI follow within about a minute, and the store refuses the old language until then.
  - **Lines are missing on one kind only**: the label names of a cluster of the other kind are the OpenTelemetry names with dots for VictoriaLogs and the underscore names for Loki, not `features.logSearch.labels`. A collector that sends other names to it is read by name only when that kind is the installation's.
  - **Two clusters name the same address with different prefixes**: the store answers the language it reads, and one of the two gets 400. Give both the same prefix.

## Trace links

Enable `features.tracing.enabled` to link to traces in Jaeger, Tempo or an APM store. The setting is off by default. Kubeast doesn't store traces itself. To let the AI read traces directly, use `features.traceStore` ([Reading traces](ai-alerts.md#reading-traces-ai-tempo)).

- **Log line → trace**: in log search results, a "Trace" link at the end of lines that have a trace ID (`traceUrl`).
  - The trace ID is looked for first in the line's labels (`traceIdLabels`, default `trace_id` etc.). Loki returns an OTLP log's trace ID along with the line, as the structured metadata `trace_id`.
  - Then it is looked for in the line text (`traceIdPattern`, default `trace_id=…`, `traceID=…` or `"traceId":"…"`).
  - Only 16- or 32-character hex IDs are used.
- **Pod → that service's traces**: "Traces" in the Pod drawer header (`searchUrl`). `{{service}}` follows the OpenTelemetry order: annotation `resource.opentelemetry.io/service.name` → `app.kubernetes.io/instance` → `app.kubernetes.io/name` → owning workload → Pod name.
- **Templates**: `{{traceId}}`, `{{cluster}}` (Kubeast cluster ID), `{{namespace}}`, `{{pod}}`, `{{container}}` and `{{service}}`.
  - Filled values are URL-encoded, and no link is built when a placeholder is empty.
  - Both must start with `http(s)://` to render.
  - Opening a link starts a new browser tab (`noopener noreferrer`) without a server action or audit entry. The log search itself is audited as `k8s.pod.logs.search`.

```yaml
features:
  tracing:
    enabled: true
    traceUrl: https://jaeger.example.com/trace/{{traceId}}
    searchUrl: https://jaeger.example.com/search?service={{service}}
```

For development (kind): run `scripts/kind-logsearch.sh up`, then `scripts/kind-tracing.sh up`. This puts Jaeger 2.22 in the second cluster.
The links open at `localhost:16686` after `kubectl port-forward -n tracing svc/jaeger 16686` (kubeast-b).

## Terminals and followed logs on their own server

With `streams.enabled: true` a second Deployment, `k8s-service-stream`, runs the same image as k8s-service in another role (`SERVER_ROLE=stream`, as Loki and Mimir run one binary with `-target`).
It serves pod exec, the node shell and the followed logs (a container's output, a log file); k8s-service (`SERVER_ROLE=api`) serves everything else, the live lists included.
The gateway sends the four stream locations of `files/nginx.conf` to the new Service, so a rollout of one does not cut the other's connections and many open terminals do not slow the lists.
Off (the default), k8s-service serves everything, as before, and drains its terminals the same way when it is replaced (below), after the `podShutdown.preStopSeconds` sleep (5 s): `terminationGracePeriodSeconds` is `podShutdown.preStopSeconds + drainSeconds + 35` (the drain's close wait 5 s, the node drains' marking, the server's shutdown and the recorder's 25 s, 5 s to spare; 100 s by default), and with no terminal open it does not wait.

```yaml
streams:
  enabled: true
  drainSeconds: 60     # how long open terminals get to end on their own
  preStopSeconds: 10   # out of the Service's endpoints before the drain starts
resources:
  k8sServiceStream:
    requests: { cpu: 100m, memory: 128Mi }
    limits: { memory: 512Mi }
```

- **When k8s-service-stream is replaced** (a rollout, a node drain): the new pod is ready first (`maxSurge: 1`, `maxUnavailable: 0`). The old one waits `preStopSeconds`, then on SIGTERM answers `/readyz` with 503, ends the followed logs at once — the browser reconnects and goes on after the last line it got — and writes on each terminal when it will close. A terminal still open after `drainSeconds` is closed with that reason (close code 1001, `server_shutdown`) and offers Reconnect. `terminationGracePeriodSeconds` is `preStopSeconds + drainSeconds + 35` (105 s by default); k8s-service (api) waits `podShutdown.preStopSeconds` and has that + 30.
- **Same identity**: both Deployments use the `k8s-service` service account, so the IRSA role and the recording store's credentials (`sessionRecording.secret`) apply to both: the stream server writes the recordings, k8s-service reads them. The spool volume is mounted on the stream server only.
- With streams enabled, the chart rejects `sessionRecording.storage: file` because two pods would share one volume. It also rejects `streams.replicas` above 1. With or without streams, `file` recording requires a single k8s-service pod. The chart rejects `replicas.k8sService` above 1 or `autoscaling.k8sService` with `maxReplicas` above 1.
- **The file store on one k8s-service pod**: a rollout starts the new pod, which mounts `sessionRecording.fileVolume`, before the old one stops (`maxSurge: 1`, `maxUnavailable: 0`), so two pods hold the volume for that while. A ReadWriteOnce volume is mounted on one node at a time: on more than one node, give it a ReadWriteMany volume, or use `s3` or `database`.
- **NetworkPolicy**: `k8s-service-stream` takes connections from the gateway only, and reaches the database, Redis, auth-service, the clusters' API servers and `sessionRecording.egress`.
- **In front of the gateway**: the gateway pod's preStop wait (`gateway.preStopSeconds`, else `podShutdown.preStopSeconds`) should last until a load balancer that sends to pod IPs stops sending it new requests (behind an AWS ALB that sends to pod IPs the chart gives the gateway 25 s and the target group a 20 s deregistration delay: with 0.7.8's 5 s and the load balancer's default delay of 300 s requests failed in 3 of 18 gateway pod replacements, and in none of 12 more with the pod readiness gate on; see docs/high-availability.md), and an Envoy Gateway route to the console should not cut a stream at its request timeout (15 s by default).
- **Metrics**: `kubeast_terminals_open` and `kubeast_followed_logs_open` on each stream server (k8s-service-stream; k8s-service with `streams.enabled` off).

## Shared live lists: turning them off while the servers run

Shared live lists are in alpha and off by default. When you enable `features.sharedWatch.enabled` and `nodes`, everyone viewing a cluster's Nodes page shares one node watch. Enable `clusterScoped` as well to share one watch per cluster-scoped kind, including namespaces, persistent volumes, storage classes and cluster roles. With `namespaced` enabled too, lists of deployments, pods, ConfigMaps and other namespaced kinds share one watch per kind and namespace. A list covering every namespace shares a cluster-wide watch of that kind. A restart would reconnect every socket at once. To turn off sharing while the servers run, a global admin can send the following request.

```bash
curl -X PUT "https://<kubeast>/api/v1/sharedwatch/off" -H "Authorization: Bearer <a global admin's token>" -H "Content-Type: application/json" \
  -d '{"off": {"all": true}, "reason": "what is wrong, and where it is tracked"}'
```

- The `off` fields are `all`, `groups` (`nodes`, `clusterScoped`, `namespaced`), `kinds`, `clusters`, `listReads`, `firstRows` and `checkFirstRows`. For kinds, use resources from the `clusterScoped` and `namespaced` groups that `features.sharedWatch.excludeKinds` accepts, such as `storageclasses` or `pods`. Turning off a kind affects every namespace. For clusters, use registered cluster IDs. Set `listReads` to `true` to turn off only the list reads enabled by `features.sharedWatch.listReads`. Starting with the next read, list screens read as the person while watches stay shared. Turning off a kind or cluster also turns off its shared list reads. Set `firstRows` to `true` to turn off only the first rows of `features.sharedWatch.firstRows`. Starting with the next read, a list's next turn gets `ROWS_NONE` and its screen reads the list itself, while list reads and watches stay shared. Whatever turns off a kind's list reads also turns off its first rows. Set `checkFirstRows` to `true` to turn on the compare mode of `features.sharedWatch.firstRowsCheck`, which only sends fewer first rows. This setting can only narrow what the chart enables. Send `{"off": {}}` to re-enable everything the chart enables.
- Include a `reason` with every change. The `k8s.livelist.share_switch` audit row records the list the change replaced. Each list that moves gets its own `k8s.livelist.share_handover` row.
- Each API-role k8s-service reads the list within about 6 s, or immediately if Redis delivers the notification. When sharing stops, each open list resumes watching as its user from its last event. The page looks the same and rereads the list only if a read was due. After sharing is enabled again, lists join the shared watch the next time they open.
- Check each pod. All replicas should report the same `kubeast_ws_shared_switch_version`, and `kubeast_ws_shared_subscribers` should read 0 on each one.
- The route returns 404 when sharing is disabled in the chart.

## Metrics and log stores that several clusters read

A metrics or log store at one address (and tenant) that two or more clusters read is read only for a cluster that names its own series in it: the cluster's value of the cluster label (Admin → Clusters → Edit, or the store's `cluster_value`). A cluster with none gets a 409 on every read and a red Prometheus or log store row in Check, and it is read again as soon as its value is set. The install's own addresses (`features.prometheus.url`, `features.logSearch.url`) count as readers: a cluster that falls back to the metrics address reads it, and every cluster the log store lists (`features.logSearch.clusters`) reads the log store whether or not it also has a log store of its own, since that store holds its data and can be chosen as the source. A VictoriaLogs tenant is one tenant however it is written (`1`, `01` and `1:0`; no tenant, `0` and `0:0`). Two log stores at one address that are declared as different kinds (a `loki+` column and a VictoriaLogs install) are one store when either kind reads their tenants as the same, so no tenant is the same store as `0:0`. A gateway that sends Loki and VictoriaLogs reads to one host and tells them apart by path is therefore one store as well when the tenant is the same under either kind's rule, so such a setup needs a cluster value for each cluster. Addresses are compared after the scheme and host are lower-cased, the default port, a trailing dot and a trailing slash are dropped, `localhost`, `127.0.0.1` and `::1` are one host, and a Mimir tenant federation (`a|b`) shares a store with each tenant it names. A Kubernetes Service's name written as `svc`, `svc.ns`, `svc.ns.svc` or `svc.ns.svc.cluster.local` is one address (`svc` alone is placed in Kubeast's own namespace). Kubeast does not resolve names, so an IP address or another DNS name that points at the same store is counted as a separate store; give each cluster its value there too. Saving a second cluster at an address that a cluster reads with no value is a 400 naming that cluster: set its value first. For a log store of a kind the installation has no cluster label name for, a value names no cluster until the cluster has a cluster label name of its own for that kind (`label_names.logs.cluster`), and one that equals the installation's namespace, pod or container label is ignored by the read; the 400 says whether the value or the label name is missing. Registering a new cluster, or clearing a cluster's own address so that it falls back to the install's, is not stopped at the save, since a registration names no store: the cluster that read the install's address alone gets the 409 on its next read until each cluster has its value.

Upgrading: a store where credentials, not a label, tell the clusters apart (vmauth, Grafana Cloud: one address, one token for each cluster) is also refused for every cluster that has no value, since the address and tenant are the same. Give each of those clusters its cluster label value, or the series' own cluster label if it has one; a store with no cluster label in its series cannot be shared that way and needs an address of its own for each cluster.

## Where a slow request waited (gateway access log)

Turn on `gateway.accessLog.upstreamTimes` (off by default) to tell the time a request spent in the gateway from the time the service behind it took: each access log line then also gives the request's time, the service's connect, header and response times, its address and the client's port. In a load test of 100 users on a laptop kind cluster (2026-11-17), these six fields made a line 49 bytes longer on average (at most 53), from 163 to 212 bytes, about 30 %.

## Adding trusted CAs (private CAs, TLS-intercepting proxies)

For outbound TLS (Loki, external Prometheus, OIDC issuer, Google API, audit sinks, LLM endpoints), Kubeast services trust only the public CAs in the image.
For endpoints served with a private CA (AWS Private CA, a corporate root, self-signed), or when behind a corporate proxy that intercepts TLS, list that CA in `customCAs`. It is added, and the public CAs stay.

```yaml
customCAs:
  - secret: corp-root-ca      # a PEM certificate per key (several allowed); key names must not collide across entries
  - configMap: proxy-ca
```

- **Where**: mounted at `/etc/kubeast/ca` in the six services that open outbound TLS (auth, k8s, session, tool-server, model-config-controller, ai-service).
  - Go services use `SSL_CERT_DIR`; the default bundle file is still read.
  - ai-service uses `CUSTOM_CA_DIR`. Given `SSL_CERT_*`, httpx replaces its own bundle, so the code adds the CAs on top of certifi.
  - A per-model CA (Admin → AI Models) is added on top of that, for that model only. The model connection test and the model list are verified with the same CAs.
- **When it is read**: at startup. After changing a CA, restart the services. If a listed Secret or ConfigMap does not exist, new pods wait for the volume and do not start, and the previous pods keep answering.
- **Certificate requirements**: the CA must be a proper CA (`basicConstraints CA:TRUE`, `keyUsage keyCertSign`), and server certificates need the key identifier extensions.
  Python 3.13+ verifies strictly (`VERIFY_X509_STRICT`), so hand-made certificates without them are refused, in ai-service only.
- **docker-compose**: this value exists only in the chart. In a compose install, the place that needs a private CA is usually the LLM endpoint, so set it in the "CA certificate (PEM)" field of the AI model settings (per model).

For development (kind): run `scripts/kind-private-ca.sh up` after `scripts/kind-logsearch.sh up`.
It puts an HTTPS front signed by a throwaway CA in the second cluster (the log search Loki path, a fixed model list), and makes Kubeast trust that CA. `down` undoes it.
