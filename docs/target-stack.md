**English** | [한국어](ko/target-stack.md)

# Target stack — the set of tools Kubeast reads best

Kubeast installs nothing on the clusters it manages. This page is a fixed set of tools you install yourself on a target cluster so that every screen and AI tool that reads metrics, logs and traces finds what it looks for, with no label or name to change afterwards.

It is a starting point, not a requirement: any Prometheus-compatible store, Loki, Tempo or collector that gives the same data works ([cluster-requirements.md](cluster-requirements.md) lists what each feature reads and how Kubeast finds it). Use this page when the cluster has none of these yet, or to see what a cluster that Kubeast reads without further settings looks like.

Each step below says what to install, which Kubeast setting it pairs with, and how to check it. The example values are in [`deploy/examples/target-cluster/`](../deploy/examples/target-cluster/).

## Versions

| Step | Chart (repository) | Version | Read |
| --- | --- | --- | --- |
| metrics-server | `metrics-server` ([kubernetes-sigs.github.io/metrics-server](https://kubernetes-sigs.github.io/metrics-server/)) | 3.14.0 | [cluster-requirements §2](cluster-requirements.md#2-metrics-server) |
| Prometheus | `kube-prometheus-stack` ([prometheus-community](https://prometheus-community.github.io/helm-charts)) | 96.2.1 | 2026-12-14, chart listing |
| OpenCost | `opencost` ([opencost-helm-chart](https://opencost.github.io/opencost-helm-chart)) | 2.5.35 | [cluster-requirements, Verified versions](cluster-requirements.md#verified-versions-2026-10-13) |
| Loki | `loki` ([grafana-community](https://grafana-community.github.io/helm-charts)) | 22.0.1 | 2026-12-14, chart listing and the chart's monolithic install page |
| Collector | `opentelemetry-collector` ([open-telemetry](https://open-telemetry.github.io/opentelemetry-helm-charts)) | 0.184.3, image `otel/opentelemetry-collector-contrib` | 2026-12-14, chart listing and the Collector chart page |
| Tempo | `tempo` ([grafana-community](https://grafana-community.github.io/helm-charts)) | 3.2.2 | 2026-12-14, chart listing and the chart's changelog |

The versions are the latest the chart listings showed on 2026-12-14; the values files were written from each chart's documentation for that release. On 2026-12-19 all six were installed together on a kind cluster with `scripts/kind-target-stack.sh`, and `e2e/tests/target-stack.spec.ts` passed on it (see [Verified versions](cluster-requirements.md#verified-versions-2026-10-13)). Pin the version you install with `--version`, and read the chart's changelog before you move to another.

## Try it on kind

`scripts/kind-target-stack.sh up` creates a kind cluster (`kubeast-target`) and installs every step below with the example values; `register` applies the Read grants of [Kubeast settings](#kubeast-settings), turns on log search, the trace store and the call graph in the Kubeast running on kind, and registers the cluster with it; `down` deletes the cluster. It is the same sequence as this page, so it doubles as a check that the example values still work together.

## metrics-server

Node and pod usage (the node list, Monitoring, the node drawer, the optimization table's fallback) read `metrics.k8s.io`. Install it first; the other steps do not need it.

```bash
helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/
helm install metrics-server metrics-server/metrics-server --version 3.14.0 -n kube-system
```

- On EKS the metrics-server add-on does the same.
- On a cluster whose kubelets have a self-signed certificate, such as kind, add `--set 'args={--kubelet-insecure-tls}'`.
- Kubeast setting: none. Read the details in [cluster-requirements §2](cluster-requirements.md#2-metrics-server).
- Check: `kubectl top nodes`.

## Prometheus

kube-prometheus-stack brings Prometheus with the operator, kube-state-metrics, node-exporter and the cAdvisor and kubelet scrapes, which is every metric the drawers, dashboards and optimization table query ([cluster-requirements §3](cluster-requirements.md#3-prometheus), "Required metrics").

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install kube-prometheus-stack prometheus-community/kube-prometheus-stack --version 96.2.1 \
  -n monitoring --create-namespace -f deploy/examples/target-cluster/kube-prometheus-stack-values.yaml
```

What the values file sets, and why:

| Value | Why |
| --- | --- |
| `serviceMonitorSelectorNilUsesHelmValues: false` (and the PodMonitor one) | Prometheus scrapes the ServiceMonitors of other releases too, such as OpenCost or an application's |
| `enableFeatures: [exemplar-storage]` | The dashboards' exemplar points ([cluster-requirements §3](cluster-requirements.md#3-prometheus), "Exemplars") |
| `enableRemoteWriteReceiver: true` | Tempo's metrics-generator writes the call graph's metrics here (see [Tempo](#tempo)) |
| kube-state-metrics `honorLabels: true` | Keeps the labels of the objects' own `namespace` and `pod` on the series |
| Grafana and Alertmanager off | Kubeast reads neither; alerts come in through [cluster-requirements §13](cluster-requirements.md) |

- Kubeast setting: turn on `features.prometheus.enabled`. The operator's `prometheus-operated` Service (port 9090) is found by label in any namespace, so nothing else needs setting. With more than one Prometheus in the cluster, `prometheus-operated` selects all of them: name the Service of the one to read in Admin → Clusters → Edit → Prometheus, "Service in the cluster", and use that Service in the next point.
- Read users reach it through the API server proxy only when the Service Kubeast reads is in `auth.impersonation.viewerProxyServices`: `monitoring/prometheus-operated:9090` (see [Kubeast settings](#kubeast-settings)). Without it they get a 403.
- Check: Admin → Clusters → Edit → Prometheus, "Check connection". Or `kubectl get --raw /api/v1/namespaces/monitoring/services/prometheus-operated:9090/proxy/-/healthy`.
- Optional: AWS metrics through a CloudWatch exporter, [AWS metrics](aws-metrics.md).

## OpenCost

The Cost page and the optimization cost column read OpenCost. The example values of this folder point it at a Prometheus Service; with kube-prometheus-stack, name that Service on the command line:

```bash
helm repo add opencost https://opencost.github.io/opencost-helm-chart
helm install opencost opencost/opencost --version 2.5.35 -n opencost --create-namespace \
  -f deploy/examples/target-cluster/opencost-values.yaml \
  --set opencost.prometheus.internal.serviceName=kube-prometheus-stack-prometheus
```

- Kubeast setting: none for finding it (a Service named `opencost` on port 9003 that answers `/healthz`). Read users need `opencost/opencost:9003` in `viewerProxyServices`.
- Check: [cluster-requirements §4](cluster-requirements.md#4-opencost-cost).

## Loki and collector

Log search reads Loki; a collector on every node sends the containers' logs to it. Both are set so the streams carry the label names Kubeast reads by default (`k8s_cluster_name`, `k8s_namespace_name`, `k8s_pod_name`, `k8s_container_name`, which Loki gives logs received over OTLP).

```bash
helm repo add grafana-community https://grafana-community.github.io/helm-charts
helm install loki grafana-community/loki --version 22.0.1 \
  -n loki --create-namespace -f deploy/examples/target-cluster/loki-values.yaml

helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts
sed 's|CLUSTER_NAME|prod-1|' deploy/examples/target-cluster/otel-collector-values.yaml > /tmp/otel-values.yaml
helm install otel-collector open-telemetry/opentelemetry-collector --version 0.184.3 \
  -n otel --create-namespace -f /tmp/otel-values.yaml
```

- `prod-1` is the cluster name the logs carry as `k8s.cluster.name`. Use the value you give Kubeast as the cluster's log label value (below).
- The Loki values run one process on local disk with the pattern ingester on (the AI's `loki_patterns`) and no tenant header. A store for several clusters, or for logs you keep, needs object storage and a distributed mode; see the chart's documentation.
- The collector reads `/var/log/pods` as root with only the capability to read other users' files, and needs no Kubernetes API access.
- Kubeast setting: `features.logSearch.enabled`, and for this cluster either `features.logSearch.clusters` or Admin → Clusters → Edit → Log search with Service = `loki/loki:3100` and Cluster label = the value above. A Service is read through the cluster's API server, so Read users need `loki/loki:3100` in `viewerProxyServices` and `get` on its `services/proxy`.
- Check: the label values at `/loki/api/v1/label/k8s_cluster_name/values` hold your value, and Pod log search for the cluster returns lines ([cluster-requirements §14](cluster-requirements.md)).

## Tempo

The AI's trace tools read Tempo, and the call graph reads the service graph metrics Tempo's metrics-generator writes into Prometheus (`traces_service_graph_request_total`, with the namespace on both sides).

```bash
helm install tempo grafana-community/tempo --version 3.2.2 \
  -n tempo --create-namespace -f deploy/examples/target-cluster/tempo-values.yaml
```

- The values turn the generator's `service-graphs` and `span-metrics` processors on, add the namespace as a dimension (`client_k8s_namespace_name`, `server_k8s_namespace_name`) and write to the Prometheus of the step above (`kube-prometheus-stack-prometheus.monitoring.svc:9090/api/v1/write`; change the address if you named the release differently).
- Applications, or a collector, send spans to `tempo.tempo.svc:4317` (gRPC) or `:4318` (HTTP). The spans' resource attributes must carry `k8s.cluster.name` and `k8s.namespace.name` ([cluster-requirements §14](cluster-requirements.md), "AI trace reading").
- Kubeast setting: `features.traceStore.enabled`, and for this cluster Admin → Clusters → Edit → Trace store = `tempo+tempo/tempo:3200` with the cluster value. For the AI's call graph also `features.callGraph.enabled`. Read users need `tempo/tempo:3200` in `viewerProxyServices`.
- Check: `count(traces_service_graph_request_total)` in Prometheus, and the call graph's check in [cluster-requirements §20](cluster-requirements.md).

## Kubeast settings

The pairs above in one place. Everything on the target cluster is read as the signed-in person, so besides the settings Kubeast needs the grants on the cluster (RBAC):

1. Render the RBAC with the Services the Read group may GET through the API server (the same file you give `scripts/render-target-rbac.sh`; start from [`cluster-values.yaml`](../deploy/examples/target-cluster/cluster-values.yaml)):

   ```yaml
   auth:
     impersonation:
       viewerProxyServices:
         - {namespace: monitoring, service: prometheus-operated, port: 9090}
         - {namespace: opencost, service: opencost, port: 9003}
         - {namespace: loki, service: loki, port: 3100}
         - {namespace: tempo, service: tempo, port: 3200}
   ```

2. Register the cluster, then fill Admin → Clusters → Edit as each step above says (Prometheus Service, log store Service and cluster label, trace store and cluster value).
3. Turn on the features you want in the install values: `features.prometheus.enabled`, `features.logSearch.enabled`, `features.traceStore.enabled`, `features.callGraph.enabled` ([configuration.md](configuration.md)).
4. Open Admin → Clusters → Check on the cluster to see which of these Kubeast finds.

[cluster-requirements.md](cluster-requirements.md) has the long form of each step's check, including what a screen shows when one is missing.
