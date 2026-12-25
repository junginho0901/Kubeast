[English](../target-stack.md) | **한국어**

# 대상 스택 — Kubeast가 가장 잘 읽는 도구 묶음

Kubeast는 관리하는 클러스터에 아무것도 설치하지 않습니다. 이 문서는 지표·로그·트레이스를 읽는 화면과 AI 도구가 찾는 것을 그대로 찾도록, 대상 클러스터에 직접 설치하는 고정 도구 묶음입니다. 설치한 뒤에 레이블이나 이름을 바꿀 일이 없습니다.

필수 조건이 아니라 출발점입니다. 같은 데이터를 내는 Prometheus 호환 저장소, Loki, Tempo, 수집기라면 무엇이든 됩니다(기능마다 무엇을 읽고 Kubeast가 어떻게 찾는지는 [cluster-requirements.md](cluster-requirements.md)에 있습니다). 클러스터에 이 도구가 아직 하나도 없을 때, 또는 추가 설정 없이 Kubeast가 읽는 클러스터가 어떤 모습인지 볼 때 이 문서를 쓰세요.

각 단계는 무엇을 설치하는지, Kubeast의 어떤 설정과 짝인지, 어떻게 확인하는지를 적습니다. 예시 values는 [`deploy/examples/target-cluster/`](../../deploy/examples/target-cluster/)에 있습니다.

## 버전

| 단계 | 차트 (저장소) | 버전 | 근거 |
| --- | --- | --- | --- |
| metrics-server | `metrics-server` ([kubernetes-sigs.github.io/metrics-server](https://kubernetes-sigs.github.io/metrics-server/)) | 3.14.0 | [cluster-requirements §2](cluster-requirements.md) |
| Prometheus | `kube-prometheus-stack` ([prometheus-community](https://prometheus-community.github.io/helm-charts)) | 96.2.1 | 2026-12-14, 차트 목록 |
| OpenCost | `opencost` ([opencost-helm-chart](https://opencost.github.io/opencost-helm-chart)) | 2.5.35 | [cluster-requirements, Verified versions](cluster-requirements.md) |
| Loki | `loki` ([grafana-community](https://grafana-community.github.io/helm-charts)) | 22.0.1 | 2026-12-14, 차트 목록과 차트의 monolithic 설치 문서 |
| 수집기 | `opentelemetry-collector` ([open-telemetry](https://open-telemetry.github.io/opentelemetry-helm-charts)) | 0.184.3, 이미지 `otel/opentelemetry-collector-contrib` | 2026-12-14, 차트 목록과 수집기 차트 문서 |
| Tempo | `tempo` ([grafana-community](https://grafana-community.github.io/helm-charts)) | 3.2.2 | 2026-12-14, 차트 목록과 차트 변경 내역 |

버전은 2026-12-14에 차트 목록에 보인 최신 판이고, values 파일은 그 판의 차트 문서를 보고 썼습니다. 2026-12-19에 여섯 개를 `scripts/kind-target-stack.sh`로 kind 클러스터 하나에 함께 설치했고, 그 위에서 `e2e/tests/target-stack.spec.ts`가 통과했습니다([검증한 버전](cluster-requirements.md#검증한-버전-2026-10-13)). 설치할 때는 `--version`으로 판을 고정하고, 다른 판으로 옮기기 전에 차트의 변경 내역을 읽으세요.

## kind에서 해 보기

`scripts/kind-target-stack.sh up`은 kind 클러스터(`kubeast-target`)를 만들고 아래 모든 단계를 예시 values로 설치합니다. `register`는 [Kubeast settings](#kubeast-settings)의 Read 권한을 적용하고, kind에서 도는 Kubeast의 로그 검색·트레이스 저장소·호출 그래프를 켠 뒤, 클러스터를 등록합니다. `down`은 클러스터를 지웁니다. 이 문서와 같은 순서라서, 예시 values가 함께 여전히 동작하는지 확인하는 역할도 합니다.

<a id="metrics-server"></a>
## metrics-server

노드·파드 사용량(노드 목록, Monitoring, 노드 드로어, 최적화 표의 대체값)은 `metrics.k8s.io`를 읽습니다. 가장 먼저 설치하세요. 다른 단계는 이것을 필요로 하지 않습니다.

```bash
helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/
helm install metrics-server metrics-server/metrics-server --version 3.14.0 -n kube-system
```

- EKS에서는 metrics-server 애드온이 같은 일을 합니다.
- kind처럼 kubelet 인증서가 자체 서명인 클러스터에서는 `--set 'args={--kubelet-insecure-tls}'`를 더하세요.
- Kubeast 설정: 없음. 자세한 내용은 [cluster-requirements §2](cluster-requirements.md)입니다.
- 확인: `kubectl top nodes`.

<a id="prometheus"></a>
## Prometheus

kube-prometheus-stack은 Prometheus와 오퍼레이터, kube-state-metrics, node-exporter, cAdvisor·kubelet 수집을 함께 깔아 줍니다. 드로어·대시보드·최적화 표가 질의하는 지표가 전부 여기서 나옵니다([cluster-requirements §3](cluster-requirements.md)의 "필요한 지표").

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install kube-prometheus-stack prometheus-community/kube-prometheus-stack --version 96.2.1 \
  -n monitoring --create-namespace -f deploy/examples/target-cluster/kube-prometheus-stack-values.yaml
```

values 파일이 정하는 것과 이유입니다.

| 값 | 이유 |
| --- | --- |
| `serviceMonitorSelectorNilUsesHelmValues: false` (PodMonitor 쪽도) | OpenCost나 애플리케이션처럼 다른 릴리스의 ServiceMonitor도 수집합니다 |
| `enableFeatures: [exemplar-storage]` | 대시보드의 exemplar 점([cluster-requirements §3](cluster-requirements.md)의 "Exemplar") |
| `enableRemoteWriteReceiver: true` | Tempo의 metrics-generator가 호출 그래프 지표를 여기에 씁니다([Tempo](#tempo) 참고) |
| kube-state-metrics `honorLabels: true` | 오브젝트 자신의 `namespace`·`pod` 레이블을 시계열에 그대로 둡니다 |
| Grafana·Alertmanager 끔 | Kubeast는 둘 다 읽지 않습니다. 알림은 [cluster-requirements §13](cluster-requirements.md)으로 들어옵니다 |

- Kubeast 설정: `features.prometheus.enabled`를 켭니다. 오퍼레이터의 `prometheus-operated` Service(포트 9090)는 어느 네임스페이스에 있든 레이블로 찾으므로 따로 정할 것이 없습니다. 클러스터에 Prometheus가 둘 이상이면 `prometheus-operated`가 모두를 고르니, Admin → Clusters → Edit → Prometheus의 "Service in the cluster"에 읽을 쪽의 Service를 지정하고 다음 항목에서도 그 Service를 쓰세요.
- Read 사용자는 Kubeast가 읽는 Service가 `auth.impersonation.viewerProxyServices`에 있을 때만 API 서버 프록시로 읽습니다: `monitoring/prometheus-operated:9090`([Kubeast settings](#kubeast-settings) 참고). 없으면 403을 받습니다.
- 확인: Admin → Clusters → Edit → Prometheus의 "Check connection". 또는 `kubectl get --raw /api/v1/namespaces/monitoring/services/prometheus-operated:9090/proxy/-/healthy`.
- 선택: CloudWatch exporter로 보는 AWS 지표, [AWS 지표](aws-metrics.md).

<a id="opencost"></a>
## OpenCost

Cost 화면과 최적화의 비용 열은 OpenCost를 읽습니다. 이 폴더의 예시 values는 Prometheus Service 하나를 가리킵니다. kube-prometheus-stack을 쓰면 명령줄에서 그 Service 이름을 지정하세요.

```bash
helm repo add opencost https://opencost.github.io/opencost-helm-chart
helm install opencost opencost/opencost --version 2.5.35 -n opencost --create-namespace \
  -f deploy/examples/target-cluster/opencost-values.yaml \
  --set opencost.prometheus.internal.serviceName=kube-prometheus-stack-prometheus
```

- Kubeast 설정: 찾는 데는 없음(포트 9003에서 `/healthz`에 답하는 `opencost` 이름의 Service). Read 사용자에게는 `viewerProxyServices`에 `opencost/opencost:9003`이 필요합니다.
- 확인: [cluster-requirements §4](cluster-requirements.md).

<a id="loki-and-collector"></a>
## Loki와 수집기

로그 검색은 Loki를 읽고, 모든 노드의 수집기가 컨테이너 로그를 거기로 보냅니다. 둘 다 스트림이 Kubeast의 기본 레이블 이름(`k8s_cluster_name`, `k8s_namespace_name`, `k8s_pod_name`, `k8s_container_name` — Loki가 OTLP로 받은 로그에 붙이는 이름)을 갖도록 맞춰 둡니다.

```bash
helm repo add grafana-community https://grafana-community.github.io/helm-charts
helm install loki grafana-community/loki --version 22.0.1 \
  -n loki --create-namespace -f deploy/examples/target-cluster/loki-values.yaml

helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts
sed 's|CLUSTER_NAME|prod-1|' deploy/examples/target-cluster/otel-collector-values.yaml > /tmp/otel-values.yaml
helm install otel-collector open-telemetry/opentelemetry-collector --version 0.184.3 \
  -n otel --create-namespace -f /tmp/otel-values.yaml
```

- `prod-1`은 로그가 `k8s.cluster.name`으로 갖는 클러스터 이름입니다. 아래에서 Kubeast에 클러스터의 로그 레이블 값으로 주는 값과 같게 쓰세요.
- Loki values는 로컬 디스크에서 프로세스 하나로 돌고, 패턴 인제스터를 켜며(AI의 `loki_patterns`), 테넌트 헤더를 쓰지 않습니다. 여러 클러스터가 함께 쓰거나 로그를 오래 보관하는 저장소는 오브젝트 스토리지와 분산 모드가 필요합니다. 차트 문서를 보세요.
- 수집기는 `/var/log/pods`를 root로, 다른 사용자의 파일을 읽는 권한만 가진 채 읽고 Kubernetes API 접근이 필요 없습니다.
- Kubeast 설정: `features.logSearch.enabled`, 그리고 이 클러스터에는 `features.logSearch.clusters` 또는 Admin → Clusters → Edit → Log search에서 Service = `loki/loki:3100`, Cluster label = 위의 값. Service는 클러스터의 API 서버로 읽으므로 Read 사용자에게는 `viewerProxyServices`의 `loki/loki:3100`과 그 `services/proxy`의 `get`이 필요합니다.
- 확인: `/loki/api/v1/label/k8s_cluster_name/values`에 위의 값이 있고, 그 클러스터의 Pod 로그 검색이 줄을 돌려줍니다([cluster-requirements §14](cluster-requirements.md)).

<a id="tempo"></a>
## Tempo

AI의 트레이스 도구는 Tempo를 읽고, 호출 그래프는 Tempo의 metrics-generator가 Prometheus에 쓰는 서비스 그래프 지표(`traces_service_graph_request_total`, 양쪽에 네임스페이스 포함)를 읽습니다.

```bash
helm install tempo grafana-community/tempo --version 3.2.2 \
  -n tempo --create-namespace -f deploy/examples/target-cluster/tempo-values.yaml
```

- values는 generator의 `service-graphs`·`span-metrics` 프로세서를 켜고, 네임스페이스를 차원으로 더하며(`client_k8s_namespace_name`, `server_k8s_namespace_name`), 앞 단계의 Prometheus로 씁니다(`kube-prometheus-stack-prometheus.monitoring.svc:9090/api/v1/write`. 릴리스 이름을 다르게 했다면 주소를 바꾸세요).
- 애플리케이션이나 수집기가 `tempo.tempo.svc:4317`(gRPC) 또는 `:4318`(HTTP)로 스팬을 보냅니다. 스팬의 리소스 속성에 `k8s.cluster.name`과 `k8s.namespace.name`이 있어야 합니다([cluster-requirements §14](cluster-requirements.md)의 "AI trace reading").
- Kubeast 설정: `features.traceStore.enabled`, 그리고 이 클러스터에는 Admin → Clusters → Edit → Trace store = `tempo+tempo/tempo:3200`과 클러스터 값. AI의 호출 그래프에는 `features.callGraph.enabled`도 켭니다. Read 사용자에게는 `viewerProxyServices`의 `tempo/tempo:3200`이 필요합니다.
- 확인: Prometheus에서 `count(traces_service_graph_request_total)`, 그리고 [cluster-requirements §20](cluster-requirements.md)의 호출 그래프 확인.

<a id="kubeast-settings"></a>
## Kubeast settings

위의 짝을 한곳에 모았습니다. 대상 클러스터에서는 모든 것을 로그인한 사람의 권한으로 읽으므로, Kubeast 설정 말고도 클러스터 쪽 권한(RBAC)이 필요합니다.

1. Read 그룹이 API 서버로 GET할 수 있는 Service를 넣어 RBAC를 렌더링합니다(`scripts/render-target-rbac.sh`에 주는 파일과 같고, [`cluster-values.yaml`](../../deploy/examples/target-cluster/cluster-values.yaml)에서 시작하세요).

   ```yaml
   auth:
     impersonation:
       viewerProxyServices:
         - {namespace: monitoring, service: prometheus-operated, port: 9090}
         - {namespace: opencost, service: opencost, port: 9003}
         - {namespace: loki, service: loki, port: 3100}
         - {namespace: tempo, service: tempo, port: 3200}
   ```

2. 클러스터를 등록한 뒤 Admin → Clusters → Edit에서 위 단계가 말한 대로 채웁니다(Prometheus Service, 로그 저장소 Service와 클러스터 레이블, 트레이스 저장소와 클러스터 값).
3. 설치 values에서 쓸 기능을 켭니다: `features.prometheus.enabled`, `features.logSearch.enabled`, `features.traceStore.enabled`, `features.callGraph.enabled`([configuration.md](configuration.md)).
4. 클러스터의 Admin → Clusters → Check를 열어 Kubeast가 이 중 무엇을 찾는지 봅니다.

단계별 확인의 자세한 설명과, 하나가 빠졌을 때 화면에 무엇이 보이는지는 [cluster-requirements.md](cluster-requirements.md)에 있습니다.
