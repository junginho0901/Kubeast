[English](../cluster-requirements.md) | **한국어**

# 클러스터 준비물 — Kubeast가 만들지 않는 것

Kubeast가 등록한 클러스터에 설치하는 것은 노드 셸 파드 하나뿐입니다(§9).
각 기능을 쓰려면 대상 클러스터에 필요한 구성 요소와 권한을 미리 갖춰야 합니다. 빠진 항목이 있으면 해당 기능에 "없음", "설치 안 됨", "권한 없음"이 표시되거나 화면에서 해당 영역이 숨겨집니다.

기능별로 확인할 항목은 다음과 같습니다.

- 무엇이 있어야 하는지
- Kubeast가 그것을 어떻게 찾는지
- 없으면 어떻게 보이는지
- 어떻게 확인하는지
- 예시

예시 파일은 [`deploy/examples/target-cluster/`](../../deploy/examples/target-cluster/)에 있습니다. [Target stack](target-stack.md)은 이 예시를 Kubeast가 가장 잘 읽는 도구 한 벌로 묶고, 클러스터를 등록하는 방법은 [설치와 첫 설정](getting-started.md#connect-your-cluster-세-가지-방법)에 있습니다.

"대상 클러스터"는 Kubeast가 관리하는 클러스터이며, 여기에는 Kubeast가 설치된 클러스터 자신도 포함됩니다. Kubeast를 설치할 클러스터의 조건은 §15에서 확인하세요.

## 한눈에

| 기능 | 대상 클러스터에 있어야 하는 것 | Kubeast 쪽 스위치(기본값) | 없으면 |
| --- | --- | --- | --- |
| 전체 | Kubeast 권한(RBAC) — §1 | `auth.impersonation.enabled`(켬) | 클러스터가 사용자 요청을 403으로 거부 |
| 알림 → AI 조사 | 조사 신원 RBAC — §1, Kubeast로 웹훅을 보내는 Alertmanager 또는 Grafana 알림 — §13 | `features.alertInvestigation.enabled`(끔) | 알림이 오지 않거나, 조사용 읽기 도구가 클러스터에서 403 |
| 노드·파드 사용량, Monitoring, 최적화(대체 수단) | metrics-server — §2 | — | Overview 상위 리소스, Monitoring, 노드 페이지 상단 카드가 모든 사용자에게 "이 클러스터에 메트릭 서버가 없습니다"를 표시(클러스터의 API discovery로 판정, §2), 노드 드로어의 사용량은 비고, 최적화는 "없음" |
| 드로어·대시보드 그래프, 최적화, 스토리지 분석 | Prometheus + 지표 수집기 — §3 | `features.prometheus.enabled`(**끔**) | 그래프 영역이 숨겨지고, 최적화는 metrics-server 순간값 사용. 메트릭 저장소를 읽지 못하는 동안에도 최적화는 그 값을 쓰고 까닭을 알림 |
| 비용(Cost), 최적화 비용 열 | OpenCost — §4 | `features.cost.enabled`(켬) | "OpenCost를 찾지 못했습니다" 안내, 비용 열 없음 |
| 정책 보고서 | PolicyReport CRD와 보고서를 만드는 도구 — §5 | `features.policyReports.enabled`(켬) | "설치 안 됨" 안내 |
| GPU·DRA(화면, AI `gpu`) | NVIDIA·AMD·Intel device plugin과 노드 라벨·DCGM exporter, DRA API — §6 | — | GPU 수·사용률이 비거나 DRA 목록이 "설치되어 있지 않음" |
| VPA·Gateway API·Admission Policy·Ingress 지연 | 해당 CRD·컨트롤러 — §7 | — | 목록이 비고 "설치 안 됨" 표시 |
| 서비스 지식 읽기의 SLO | 앱 네임스페이스의 Sloth 또는 Pyrra 리소스 — §24 | `serviceKnowledge.enabled`(끔) | 주석의 SLO만 |
| 재시작 없이 적용(resize) | Kubernetes 1.35 이상 — §8 | `features.inPlaceResize.enabled`(켬) | 버튼이 숨겨지고 API는 409 |
| 노드 셸 | privileged 모드 파드 허용과 이미지 — §9 | `nodeShell.enabled`(끔) | 파드 생성 실패 |
| 컨테이너 안 로그 파일 | 이미지 안의 `ls`·`tail`, exec 권한 — §10 | `features.logFiles.enabled`(끔) | 422 "볼 수 없음" |
| 로그 검색 | 로그를 Loki로 보내는 수집기, `pods/log` 읽기 권한. Loki Service를 API 서버를 거쳐 조회할 때는 해당 `services/proxy`의 `get` 권한도 필요 — §14 | `features.logSearch.enabled`(끔) | 검색이 보이지 않고 API는 404 |
| 대시보드 모듈(패널, 변수, Explore) | PromQL에는 Prometheus와 지표 수집기 — §3, LogQL에는 로그 저장소와 `pods/log` 읽기 권한 — §14. `modules.dashboards.queryPool.namespaceScope`를 켜면 객체의 네임스페이스를 담은 네임스페이스 라벨 — §3 "네임스페이스 라벨". 패널은 콘솔의 그래프와 로그 검색처럼 여는 사람으로 읽으며, 클러스터에서 더 읽는 것은 없음 | `modules.dashboards.enabled`(끔) | 패널이 이 클러스터에 읽을 Prometheus가 없다고, 또는 읽기가 실패하거나 거절된 까닭을 알림 |
| 대시보드의 exemplar 점(질의의 Exemplars) | `--enable-feature=exemplar-storage`로 띄운 Prometheus, trace ID를 단 exemplar를 내는 앱이나 수집기, OpenMetrics 형식 수집 또는 exemplar를 싣는 remote write — §3 "Exemplar". 패널의 다른 읽기처럼 그 사람으로 읽음 | `modules.dashboards.signalLinks` 모드가 off가 아니고 `kinds.exemplarToTrace`가 false가 아님(끔) | 패널이 점을 그리지 않음. 질의 보기에서 읽지 않은 까닭을 알림. API가 없는 저장소(VictoriaMetrics)는 읽지 못했다는 안내 |
| AI 알림 읽기 | 알림에 클러스터 레이블(기본 `cluster`)을 붙이는 Alertmanager 또는 Grafana 알림 — §14 끝 | `features.alertStore.enabled`(끔) | `alerts_list` 도구가 빠지고 API는 404 |
| AI 트레이스 읽기 | 스팬을 Tempo · Jaeger · VictoriaTraces로 보내는 수집기(리소스 속성 `k8s.cluster.name`·`k8s.namespace.name`), `pods/log` 읽기 권한 — §14 끝 | `features.traceStore.enabled`(끔) | `traces_*` 도구가 빠지고 API는 404 |
| 위생·업그레이드 점검의 폐기 API 항목 | API 서버 `/metrics` 읽기 권한 — §11 | `features.hygiene.enabled`(켬) | 폐기 API 항목만 "수집 실패"로 표시 |
| Argo CD 가드 | Argo CD 추적 어노테이션 — §12 | `gitops.argocd.enabled`(끔) | 배지·경고 없음 |
| AI `timeline`의 `view: "changes"`. 모델에 이 보기를 제공하려면 `ai.timelineChanges`를 켜야 합니다. 기본값이 켬인 `ai.causeMode`를 켠 채로 두면 사건 요약에서도 변경 내역을 읽으므로 k8s-service가 changes 경로의 요청을 처리합니다. 이 경로는 요청한 사용자의 권한으로 읽고 시각·관리자·이름·이미지·필드와 키 이름만 반환합니다. 값은 반환하지 않습니다. | 사용자의 ReplicaSet·ControllerRevision·ConfigMap·Secret(메타데이터만 요청, `as=PartialObjectMetadataList`)·HPA·파드·노드 `list`, Argo CD가 돌아가는 곳이면 `applications.argoproj.io` `list` — §1. 특정 네임스페이스의 변경 내역을 조회할 때는 두 경우에 추가 권한이 필요합니다. `ai.timelineChangesMore`를 켰거나 `ai.causeMode`의 사건 요약에서 조회하는 경우에는 해당 네임스페이스에서 Job·NetworkPolicy·Service·Deployment·StatefulSet의 `list` 권한도 필요합니다. 이때는 모두 메타데이터만 요청하며 필요한 권한은 `view`에 있습니다. `view`에는 Secret이 없어 Read는 Secret과 Helm 릴리스를 못 읽습니다. 네임스페이스 없이 부르면 전체 네임스페이스의 재시작에는 클러스터 전체 파드 `list`가 필요합니다(접근 검토로 확인) | — | 목록 조회가 거부된 출처는 `summary.not_read`(전체 재시작은 `summary.skipped`)에 표시하고 개수는 null로 반환합니다. 일부 네임스페이스에만 권한이 없으면 허용된 범위만 집계하고 해당 출처의 이름을 `summary.not_read_in`에 표시합니다. 다른 출처는 정상적으로 반환합니다 |
| 리비전 diff(`features.timelineDiff.enabled`, alpha, 기본 꺼짐): Deployment·StatefulSet·DaemonSet의 Rollback 창과 Timeline 롤아웃 줄이 두 리비전의 파드 템플릿을 비교 | 그 네임스페이스의 ReplicaSet(Deployment) 또는 ControllerRevision(StatefulSet·DaemonSet)에 대한 사용자의 `list` — 리비전 목록과 같은 읽기입니다. 쿠버네티스가 남긴 리비전(`revisionHistoryLimit`, Deployment 기본 10)만 비교할 수 있습니다. 답에서 환경 변수 값, 자격 증명처럼 보이는 명령·인자, last-applied 주석은 가려집니다 | — | 쿠버네티스가 버린 리비전은 남은 번호를 알려 주는 404, `list`가 없으면 클러스터의 403 |
| `ai.causeDiscovery`(AI `issues`, `anomaly_rank`, `logsearch`, `logs_query`, `k8s_check_service_connectivity`) | `issues`와 `anomaly_rank`: 사용자의 Service `list`(셀렉터·포트·kubectl의 last-applied 주석이 든 객체 전체). 네임스페이스를 준 `issues`: 그 네임스페이스의 NetworkPolicy `list`와, 두 스위치와 상관없이 `ai.timelineChangesMore`를 켠 위 changes 보기가 읽는 것. `logsearch`와 `logs_query`: 줄에 나온 파드의 `get`(네임스페이스마다 kubectl 읽기 한 번, 파드 많아야 3개). `k8s_check_service_connectivity`: Service 셀렉터로 파드 `list` | `ai.causeDiscovery`(켬) | Service: 까닭이 든 `Collector` 행 `service_wiring`(`NotChecked`). NetworkPolicy나 changes 보기의 출처: 그 이름이 든 `Collector` 행 `changes_near`(`NotRead`). 파드: `after_start_seconds` 없는 `shapes_note`, 또는 `path.not_read`. 나머지 결과는 정상적으로 반환합니다 |
| `ai.quietChanges`(위 changes 보기와 AI `issues`) | changes 보기: 목록을 더 읽지 않습니다(쓰는 파드는 원래 읽는 파드에서). 지정한 네임스페이스에서는 클러스터 Prometheus의 §3 kube-state-metrics 레플리카 시리즈. `issues`: 사용자의 Service `list`(접근 검토로 확인) — 개요 인포머(`kubeast:cache`로 감시)가 답하고, 이 점검을 위해 목록을 따로 읽지 않음 | `ai.quietChanges`(켬) | 레플리카 수: `summary.notes.replica_history`와 null. Service: 까닭(그 클러스터에 인포머가 안 돎, 또는 사용자가 Service를 list할 수 없음)이 든 `Collector` 행 `service_endpoints`(`NotChecked`), 점검의 나머지는 그대로 |
| NetworkPolicy 보기와 연결 확인 | NetworkPolicy를 강제하는 네트워크 플러그인, 관련 네임스페이스 읽기 권한 — §7 | — | 결과는 정책에 따른 판정입니다. 실제로 규칙을 적용하는지는 클러스터의 네트워크 플러그인에 달려 있습니다. 규칙이 사용자가 읽지 못하는 네임스페이스 레이블을 쓰면 "알 수 없음" |
| 최근 흐름(드로어, AI `network_flows`) | TLS로 서비스하는 Cilium Hubble Relay, Relay Service의 `services/proxy` create 권한 — §16 | `features.networkFlows.enabled`(끔) | 화면 항목과 도구가 숨겨지고 API는 404를 반환합니다. 클러스터 권한이 없으면 403입니다 |
| 네트워크 차단(드로어, AI `network_drops`) | 클러스터 Prometheus에 워크로드 레이블이 붙은 Hubble 차단 지표 — §17 | Prometheus(§3) | 화면 항목은 숨겨지고 도구는 지표가 없다고 안내합니다 |
| Resource Graph 통신 선 | 최근 흐름(§16), 또는 클러스터 Prometheus에 워크로드 레이블이 붙은 Hubble TCP·차단 지표 — §18 | `features.networkFlows` 또는 Prometheus | 전환이 나오지 않고, 없는 지표는 그래프에서 알려 줌 |
| 미리 좁히기(AI `anomaly_rank`) | 이슈 점검처럼 읽는 파드·워크로드·이벤트·노드, 지표 검사에는 클러스터 Prometheus의 kube-state-metrics·cAdvisor 시리즈 — §3, 로그 검사에는 index stats와 패턴을 주는 로그 저장소, 트레이스 검사에는 TraceQL 지표를 주는 트레이스 저장소 — §14 | `features.anomalyRank.enabled`(켬) | 도구가 빠지고 API는 404. Prometheus나 그 시리즈가 없으면 지표 검사는 못 함으로 적히고, 네임스페이스로 한정된 권한에도 못 함으로 적힘. 로그·트레이스 저장소가 없거나 `get pods/log`가 없으면 그 검사들은 못 함으로 적힘. `features.callGraph`가 켜져 있으면 호출 관계 자료(§20)로(`maxQueries` 12 이상이면 트레이스 몫 조회 셋을 잡아 두고, Hubble 지표는 한도가 남을 때) 발견 차례를 정함 |
| 노드 하나의 이웃(AI `get_node_metrics`의 `node`) | 사용자의 Node `get`과 그 노드 파드 `list` 권한 — §1, 클러스터 Prometheus의 cAdvisor와 node-exporter(또는 hostmetrics) 시리즈. `node`가 노드 이름이거나 `instance`가 노드 이름·주소여야 함 — §3. 없으면 metrics-server의 지금 값. 클러스터 안 Service로 읽는 Prometheus는 Write와 Admin에게 열려 있고, Read와 알림 조사관은 그 Service가 `viewerProxyServices`(§1)에 있어야 읽음. 클러스터가 거부하면 지금 값만 나옴 | `features.nodeNeighbors.enabled`(끔) | 도구가 노드를 받지 않고 API는 404. 없는 지표는 `not_run`에 적힘. Prometheus가 없으면 지금 값만 나오고 역할은 없음. 네임스페이스로 한정된 권한은 `node` 없이 부를 때처럼 도구가 거절되고 API에서는 지금 값만 받음. 파드를 목록으로 볼 수 없는 네임스페이스는 수만 세고 이름은 적지 않음 |
| 노드들의 가장 바쁜 CPU(AI `node` 없는 `get_node_metrics`) | 사용자의 Node `list`와 노드 하나의 파드 `list` 권한 — §1, 윗줄과 같은 클러스터 Prometheus 시리즈. 클러스터 안 Service로 읽는 규칙도 같음 | `features.nodeNeighbors.enabled`와 함께 켠 `features.nodeNeighbors.busiestCPU`(끔) | 도구는 노드 사용량만 답하고 API는 404. Prometheus나 노드들의 CPU별 시리즈가 없으면 그 줄이 그렇다고 적음. 네임스페이스로 한정된 권한은 도구와 API 모두 거절됨. 파드를 목록으로 볼 수 없는 네임스페이스는 수만 세고 이름은 적지 않음 |
| 상위 통신(드로어, AI `network_top_flows`) | EKS 클러스터의 Amazon CloudWatch Network Flow Monitor 모니터, 그 모니터를 조회할 수 있는 Kubeast의 AWS 신원, 사용자의 파드 `list` 권한 — §19 | `features.networkFlowMonitor.enabled`(끔) | 화면 항목과 도구가 숨겨지고 API는 404를 반환합니다. 파드 `list` 권한이 없으면 403, AWS가 Kubeast의 신원을 거부하면 502입니다 |
| AI 호출 관계(`resource_graph`의 include calls) | 클러스터 Prometheus의 트레이스 서비스 그래프 지표(Tempo metrics-generator 또는 OpenTelemetry Collector의 servicegraph 커넥터)와 §18의 Hubble 지표 — §20 | `features.callGraph.enabled`(끔) | 도구가 include calls 없이 제공됨. 없는 지표·권한은 답에 자료별로 적힘 |

## 1. 권한(RBAC) — 모든 대상 클러스터

Kubeast는 로그인한 사람의 신원으로(impersonation) 클러스터에 요청을 보냅니다. 허용할 작업의 범위는 클러스터 RBAC이 최종적으로 정하므로 대상 클러스터마다 아래 항목이 필요합니다.

| 항목 | 필요한 이유 | 위치 |
| --- | --- | --- |
| ClusterRole `kubeast-impersonator` + 바인딩(그룹 `kubeast:impersonator`) | Kubeast 자격 증명으로 가장할 수 있는 범위를 사용자와 지정한 그룹으로 제한합니다. `kube-system` Namespace 하나에 대해서만 `get`도 허용합니다. Kubeast는 이 Namespace의 UID를 확인해 클러스터 중복 등록과 등록된 kubeconfig를 다른 클러스터의 것으로 교체하는 요청을 거부합니다([설치와 첫 설정 — 클러스터 연결](getting-started.md#3-로그인-후-클러스터-연결-connect-your-cluster)). 이 권한이 없으면 UID와 중복 검사 없이 등록되고, kubeconfig를 바꿀 때는 먼저 묻습니다(2026-11-19부터 — 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요) | [`helm/kubeast/files/impersonation-rbac.yaml`](../../helm/kubeast/files/impersonation-rbac.yaml) |
| 그룹 바인딩 `kubeast:viewer`(view + `kubeast:cluster-reader`) · `kubeast:operator`(edit) · `kubeast:admin`(cluster-admin) | Read·Write·Admin 역할이 클러스터에서 할 수 있는 범위. `kubeast:cluster-reader`는 `view`에 없는 클러스터 범위 객체와 Role·RoleBinding을 더합니다(Role·RoleBinding은 2026-10-27부터 — 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요). 설치하는 쪽이 `view`에 넣지 않는 Lease·IngressClass·DeviceClass·ResourceSlice와 Gateway API·VPA·정책 보고서 종류도 더합니다(2026-11-01부터 — 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요). 0.9.2부터 Sloth · Pyrra SLO 리소스의 `get` · `list` · `watch`를 더합니다(§24). Secret은 넣지 않습니다 | 같은 파일 |
| 커스텀 역할 그룹 `kubeast:role:<이름>`, Namespace 범위 부여 | 커스텀 역할이나 Namespace 범위로 권한을 부여할 때 사용합니다. 목록은 리소스 종류별 `watch`로 갱신합니다. list만 허용되고 watch는 거부되면 화면을 열었을 때 읽은 값을 유지하고 상단에 안내합니다. 상세 창이 열려 있는 동안 갱신하는 대상은 워크로드·HPA의 이벤트, Node의 파드, Namespace 서랍의 그 Namespace(Namespace 한정 부여는 Namespace watch가 거절되므로 빼고), 파드 RBAC 탭의 바인딩과 역할, CRD나 고른 Kind의 커스텀 리소스입니다. 커스텀 리소스는 항목 하나짜리 `list` 뒤에 `watch`하며 객체 자체는 브라우저로 보내지 않습니다 | `auth.impersonation.customRoles` → `templates/impersonation-custom-roles.yaml` |
| Read의 Prometheus·OpenCost·Loki 프록시 GET | Read 역할이 비용과 그래프를 볼 때, Loki Service에서 로그를 검색할 때(§14) | `auth.impersonation.viewerProxyServices` → `templates/impersonation-viewer-proxy.yaml` |
| Admin의 `nodes/proxy` get — AI 도구 `nodes_stats_summary`·`nodes_log` | API 서버 프록시를 거쳐 노드의 kubelet stats summary를 읽고 로그를 질의할 때 필요합니다. `kubeast:admin`(cluster-admin)에는 이미 들어 있고, 커스텀 역할로 Admin 도구를 쓰려면 역할에 `admin.nodes.read`를, 역할 그룹에 `nodes` get + `nodes/proxy` get을 넣어야 합니다. `nodes_log`에는 kubelet 설정 `enableSystemLogHandler: true` + `enableSystemLogQuery: true`(NodeLogQuery, 1.36 GA)도 필요하며, 꺼져 있으면 도구가 unavailable을 반환합니다. kind는 기본값에서 query가 꺼져 있습니다 | 차트 `impersonation-rbac`(cluster-admin) · kubelet 설정 |
| `pods/ephemeralcontainers`의 `patch`와 `pods/attach`의 `create` | Pod 드로어의 **Debug**가 사람 자격으로 파드에 컨테이너를 더한 뒤 attach로 셸을 엽니다(둘째 권한이 없으면 아무것도 더하지 않습니다)([Debug 컨테이너](features.md#debug-컨테이너)). Kubeast 키는 `resource.pod.debug`입니다. 기본 `edit` 역할에는 없고(cluster-admin에는 있음) 디버그해야 할 그룹의 역할에 따로 묶어야 합니다. 없으면 창이 클러스터의 말 그대로 무엇이 없는지 보여 줍니다 | 클러스터 자체의 RBAC |
| `pods/eviction`의 `create` | Pod 드로어와 Cluster View의 **Evict**는 사람 자격으로 eviction을 보냅니다([Pod 지우기](features.md#pod-지우기-delete-evict-force-delete)). 허용하지 않는 클러스터는 403으로 답하고, Evict만 클러스터의 말과 함께 닫히며 Delete는 그대로 됩니다. Kubeast 키는 `resource.pod.delete`입니다. Kubernetes 기본 `edit` 역할에 들어 있고 차트가 Write 그룹 `kubeast:operator`를 `edit`에 묶으므로, 사용자 정의 역할만 이 규칙을 더해야 합니다 | 클러스터 자체의 RBAC (Kubeast의 `kubeast:operator` 그룹은 기본 `edit`에 묶임) |
| `pods/attach`의 `create` | Pod 드로어의 **Attach**는 사람 자격으로 떠 있는 프로그램의 터미널에 붙습니다([Attach](features.md#attach-떠-있는-프로그램의-터미널)). Kubeast 키는 `resource.pod.exec`입니다. 기본 `edit` 역할에 있습니다 | 클러스터 자체의 RBAC (Kubeast의 `kubeast:operator` 그룹은 기본 `edit`에 묶임) |
| 로그 파일 Namespace의 `pods/exec` | 로그 파일 보기를 켤 때(§10) | `features.logFiles` → `templates/logfiles-rbac.yaml` |
| 알림 조사 신원 `kubeast:investigator` — impersonate 허용 + 읽기 전용 ClusterRole(get·list·watch, Secret·exec·프록시·쓰기 없음) | 알림 → AI 조사를 켤 때 필요합니다. Kubeast는 사람 대신 이 신원으로 읽기 도구를 실행합니다. 조사에서 CRD(Kyverno PolicyReport·Argo Rollout 등)도 읽어야 하면 `features.alertInvestigation.extraRules`에 읽기 규칙을 추가합니다. get·list·watch 외의 동사, `apiGroups "*"`, Secret·exec·프록시·토큰은 렌더 단계에서 거부합니다 | `features.alertInvestigation` → `templates/impersonation-investigator.yaml`(impersonation이 꺼져 있으면 렌더 실패) |
| 알림 엔진 신원 `kubeast:alert-engine` — k8s-service의 impersonate 허용, events `list`, `auth.impersonation.viewerProxyServices`에서 `alertEngine: true`로 표시한 지표 Service의 `services/proxy` `get`. events `list`는 이벤트 규칙이 씀. 엔진이 이 신원으로 보내는 것은 프록시를 거치는 instant 질의 · 상태 확인뿐이며, 클러스터의 Prometheus를 찾는 것과 설치 클러스터를 가리는 읽기는 `kubeast:cache`로 함. cluster 값이나 tenant를 붙여 등록한 Service는 엔진이 읽지 않음 | `alerting.mode: c`(alpha). 클러스터 안 Service로 읽는 Prometheus의 메트릭 규칙은 그 Service의 표시가 필요하고, URL로 읽는 저장소는 RBAC이 필요 없음 | `alerting.mode` → `templates/impersonation-alert-engine.yaml`, `templates/impersonation-viewer-proxy.yaml` (impersonation이 꺼져 있으면 렌더가 실패) |
| `monitoring.coreos.com` `prometheusrules`의 `get` · `list` · `create` · `update` · `delete`, `prometheuses`의 `list` | `alerting.mode: b`에서 알림 규칙을 요청자 신원으로 보고 고치고 지울 때. 기본 `view` · `edit` 역할에는 없어서, 따로 주지 않으면 Admin 밖에는 403입니다 | `auth.impersonation.alertEditor`(꺼짐) → `templates/impersonation-alert-editor.yaml`: ClusterRole `kubeast:alert-editor`를 `kubeast:operator`에만 묶습니다. 커스텀 역할은 `clusterRoles`에 이 이름을 적습니다. 켜면 Write 사용자는 YAML 만들기로도 Kubeast의 규칙 검사를 거치지 않고 어떤 PrometheusRule이든 쓸 수 있습니다. `edit`가 이 권한을 이미 모아 담는 클러스터(kube-prometheus-stack의 `global.rbac.createAggregateClusterRoles`)에서는 이 값과 상관없이 네임스페이스로 제한한 Write 권한도 자기 네임스페이스에서 이 권한을 가집니다. 값을 다시 꺼도 Kubeast를 설치한 클러스터에서만 역할이 지워지므로, 등록한 클러스터마다 `kubectl --context <cluster> delete clusterrole,clusterrolebinding kubeast:alert-editor`를 실행합니다 |
| `monitoring.coreos.com` `alertmanagerconfigs`의 `get` · `list` · `create` · `update` · `delete`, `alertmanagers`의 `list`, `secrets`의 `get` · `create` · `patch` · `delete` | `alerting.mode: b`이고 받는 곳 대상이 `alertmanagerconfig`일 때, 요청자 신원으로 받는 곳을 보고 쓸 때. Kubeast는 자기가 만든 Secret `kubeast-am-<객체>`만 쓰고 메타데이터만 읽습니다. 기본 `edit` 역할에는 Secret 권한은 있지만 monitoring 두 종류의 권한은 없습니다 | `auth.impersonation.alertReceiverEditor`(꺼짐) → `templates/impersonation-alert-receiver-editor.yaml`: ClusterRole `kubeast:alert-receiver-editor`(monitoring 두 종류, Secret 없음)는 어느 그룹에도 묶지 않습니다. 커스텀 역할의 `clusterRoles`에 이 이름을 적습니다. Secret 권한(`secrets`의 `get` · `create` · `patch` · `delete`)은 받는 곳을 두는 네임스페이스에만 `RoleBinding`으로 그룹 `kubeast:role:<slug>`에 주고 더 넓히지 않습니다. `namespaces` 없는 항목은 클러스터 전체에 묶이고, `create`는 이름으로 좁힐 수 없습니다. 남은 키(경고 `secret_left`, 답을 못 받은 저장)는 다음 저장에서 치우지 않으며 객체를 지울 때 없어집니다. 답을 못 받은 지우기나 새로 만들기는 객체 없이 Secret `kubeast-am-<객체>`만 남길 수 있으며, 같은 이름으로 다시 지우면 없어집니다. AlertmanagerConfig를 쓸 수 있는 사람은 그 네임스페이스의 아무 Secret 키나 바깥 주소로 보내게 할 수 있습니다. 값을 다시 꺼도 등록한 클러스터에는 남습니다: `kubectl --context <cluster> delete clusterrole kubeast:alert-receiver-editor`. 저장할 때 뺀 라벨은 객체에 남습니다 |
| FlowSchema `kubeast-cache`와 `kubeast`(API Priority and Fairness, Kubernetes 1.29 이상) | 클러스터 API 서버가 Kubeast의 요청을 다른 사용자의 요청 사이 어디에 두는지. 없으면 클러스터 자체 FlowSchema가 사람의 요청과 `kubeast:cache`의 요청을 `global-default` 수준에 둡니다. API 서버 기본 한도에서 자리는 약 49개이고, 목록 하나는 그 네임스페이스에 객체가 몇 개 없어도 자리 8개까지로 세며, 거기서 15초 기다린 요청은 429를 받습니다(client-go는 `Retry-After` 뒤에 읽기를 다시 보냄). 있으면 모두를 위해 한 번 읽는 `kubeast:cache`는 기본으로 파드 서비스 계정의 수준인 `workload-low`(자리 약 245개)로 가고 네임스페이스마다 흐름 하나입니다. 사람은 `priorityLevel`이 다른 수준을 적지 않으면 `global-default`에 남고 `flow_schema="kubeast"`로 따로 셉니다. 클러스터에 있는 수준을 적으세요. API 서버는 없는 수준을 가리키는 FlowSchema를 무시합니다. 만들려면 `flowschemas.flowcontrol.apiserver.k8s.io`의 `create`가 필요합니다. 확인: `kubectl get flowschema kubeast-cache kubeast -o jsonpath='{range .items[*]}{.metadata.name} {.status.conditions[?(@.type=="Dangling")].status}{"\n"}{end}'`(`False`면 수준이 있음), 그다음 `kubectl get --raw /metrics \| grep 'flow_schema="kubeast'`. 값을 끄거나 앞 버전으로 되돌린 뒤 클러스터에서 떼어 내려면 `kubectl delete flowschema kubeast-cache kubeast`입니다. 설치 클러스터의 것은 `helm upgrade`나 `helm rollback`이 지웁니다 | `multicluster.flowSchemas`(끔) → `templates/flowschemas.yaml`(`auth.impersonation.enabled`가 꺼져 있으면 렌더가 멈춤) |

Kubeast는 계정 이메일을 사용자 이름으로 사용합니다. 이메일과 일치하는 `User` 바인딩의 권한은 해당 계정을 가진 사용자에게 적용됩니다. 새 계정 이름에는 콜론, 공백, 제어 문자를 넣을 수 없어 `system:`, `eks:`, `kubeast:` 사용자 이름이나 다른 주소 앞뒤에 공백을 붙인 이름은 만들 수 없습니다.

Kubeast는 이메일 주소의 소유자를 확인할 수 없습니다. `admin.users.create` 권한이 있는 사용자나 셀프 가입 요청을 승인하는 관리자는 아직 계정이 없는 주소를 사용할 수 있습니다. 그룹 바인딩을 권장합니다. `User`에 바인딩하려면 해당 사용자의 계정이 이미 있거나 조직의 ID 공급자가 계정을 제공하는지 확인하세요.

`kubeast-impersonator`의 `users` 규칙에는 `resourceNames`가 없고 RBAC는 사용자 이름을 접두어로 제한할 수 없으므로, Kubeast가 등록된 클러스터에 가진 자격 증명은 `system:` 사용자(예: Secret을 읽는 `system:kube-controller-manager`)를 포함해 어떤 사용자 이름으로도 동작할 수 있습니다. 따라서 이 자격 증명은 cluster-admin과 같은 권한입니다. cluster-admin 자격 증명처럼 보호하세요. Kubeast는 계정을 만드는 모든 경로(가입, 관리자 생성, 첫 SSO 로그인, 시작 시 계정, `reset-admin`)에서 이름에 콜론이 든 계정을 만들지 않으므로, 계정으로 그런 이름을 얻을 수 없습니다.

클러스터 자체 로그인(OIDC, IAM)과 Kubeast 계정에 같은 이메일을 사용한다면 `auth.impersonation.userPrefix`로 구분할 수 있습니다. 기본값은 빈 문자열입니다. 예를 들어 `kubeast:user:`를 지정하면 Kubeast 요청의 사용자 이름 앞에 이 접두어가 붙고 클러스터 감사 로그에도 새 이름이 기록됩니다. 이메일로 바인딩한 `User` 권한은 Kubeast 요청에 더 이상 적용되지 않으며 그룹 바인딩은 계속 적용됩니다. 접두어를 설정하기 전에 등록한 모든 클러스터에서 이메일 바인딩을 그룹 바인딩으로 옮기세요.

사용자 없이 보내는 요청. Kubeast가 직접 수행하는 읽기 작업은 클러스터 감사 로그에 Kubeast 신원으로 기록됩니다.

- `Impersonate-User` 헤더 없이 서버 버전과 상태를 확인하고 API 디스커버리를 조회합니다. 디스커버리는 클러스터마다 한 번 조회해 모든 사용자가 함께 씁니다. 대상은 `/version`, `/api`, `/apis`, `/api/v1`, `/apis/<group>/<version>`의 `GET`입니다. 클러스터 서버 URL에 경로가 있으면 그 뒤에 붙입니다. 별도로 연결을 확인할 때(클러스터 등록, 새 kubeconfig, 연결 테스트)는 UID를 얻으려고 자격 증명 자체의 권한으로 `kube-system` Namespace를 읽습니다(§1). 점검 화면(Admin → Clusters → Check)도 같은 Namespace를 읽고 `SelfSubjectReview`를 한 번 보내 자격 증명이 누구인지 클러스터에 묻습니다. 역시 자격 증명 자체의 권한이며 클러스터의 상태는 바꾸지 않습니다.
- Admin → Clusters → Check를 연 관리자의 신원으로: Read · Write · Admin 그룹, `kubeast:cache`, 자격 증명이 무엇을 할 수 있는지 묻는 `SubjectAccessReview`(효과가 없는 질문이며, `subjectaccessreviews`의 `create`가 필요한데 `kubeast:admin`의 cluster-admin에 있습니다), 저장소 Service 네임스페이스의 `kubeast:viewer-proxy` Role과 FlowSchema 읽기, 그리고 Prometheus · OpenCost · Loki · Tempo를 각 화면이 읽는 것과 같은 방식으로 읽습니다.
- 고정 신원 `kubeast:cache`는 §1의 `view` 권한으로 다음을 읽습니다.
  - 개요 informer에 쓰는 데이터와 목록을 볼 수 있는 사용자들이 공유하는 데이터입니다. 공유 대상은 객체 이벤트, 타임라인과 이벤트 API의 네임스페이스 또는 클러스터 전체 이벤트, 타임라인 롤아웃의 Deployment · ReplicaSet · ControllerRevision, 노드의 파드입니다. `multicluster.timelineFollow`(기본 켬)이면 Timeline을 쓰는 동안 클러스터의 이벤트와 이 세 목록에 watch도 엽니다. `view`에 이미 `watch`가 있어 새로 부여할 권한은 없습니다.
  - Applications 화면의 목록입니다. 대상은 Deployment, StatefulSet, DaemonSet, CronJob, Job, Service, Ingress, PersistentVolumeClaim, 제공되는 곳의 Rollout, 파드에 필요할 때의 ReplicaSet입니다. 클러스터 전체나 네임스페이스를 한 번 읽어 각자가 볼 수 있는 것만 남기며, 네임스페이스로 제한된 사용자의 요청도 같습니다. 앱 필터의 표도 같은 종류로 만들며, 나중에 읽는 소유자와 StatefulSet은 접근 검토가 허락한 곳만 읽습니다.
  - Kubeast가 실행 중인 클러스터를 식별할 때는 `kube-system` UID를 읽습니다. `metrics.k8s.io` 그룹을 확인하거나 Prometheus·OpenCost Service를 찾을 때도 같은 신원을 사용합니다.
  - 여러 사용자가 동시에 타임라인을 열 때는 `kubeast:cache`로 이벤트를 읽을 수 있어야 공유가 가능합니다. 읽을 수 없으면 사용자별로 조회하고 첫 페이지 이후부터 `multicluster.bigReadConcurrency`의 빈 자리를 기다립니다. 동시 사용자가 많으면 마지막 요청은 몇 분 동안 대기할 수 있습니다. 대기 중 continue 토큰이 만료되면 조회는 410으로 끝납니다.
- `features.sharedWatch.clusterScoped`(alpha, 기본 꺼짐)를 켜면 클러스터 범위 리소스의 실시간 목록이 열려 있는 동안 watch를 공유합니다. `kubeast:cache` 신원으로 항목 하나짜리 목록을 읽고 watch를 엽니다. 같은 k8s-service 파드에서 같은 종류의 목록을 보는 사용자들은 이 watch 하나를 공유합니다. 대상은 PersistentVolume, StorageClass, VolumeAttachment, IngressClass · PriorityClass · RuntimeClass · GatewayClass · DeviceClass, ResourceSlice, CRD, webhook 설정, ClusterRole과 바인딩입니다. 읽기 권한은 `kubeast:cluster-reader`에 있습니다. 읽기에 실패한 종류는 사용자별 watch로 돌아가고 5분 뒤에 공유를 다시 시도합니다.
- `features.sharedWatch.namespaced`(alpha, 기본 꺼짐)까지 켜면 네임스페이스 범위 리소스의 실시간 목록도 공유합니다. 사용자가 목록을 열어 둔 동안 `kubeast:cache` 신원으로 항목 하나짜리 목록을 읽고 watch를 엽니다. watch 하나를 공유하는 단위는 종류 · 네임스페이스 · k8s-service 파드입니다. 모든 네임스페이스를 조회하는 목록은 클러스터 전체를 범위로 삼습니다.
  - 읽기 권한은 `view`와 `kubeast:cluster-reader`에서 받습니다. endpointslices, resourceclaims, resourceclaimtemplates는 예외로, 클러스터의 `view`에 포함된 종류만 읽습니다.
  - 공유 신원으로 읽을 수 없는 종류는 해당 범위에서 사용자별 watch를 열고 5분 뒤에 공유를 다시 시도합니다. 사용자의 `list` · `watch` 권한은 사용자 본인으로 확인합니다. 조회 범위는 목록과 같습니다(지정한 네임스페이스 또는 모든 네임스페이스). 개인 watch에 필요한 기존 권한이면 충분합니다.
- `features.sharedWatch.listReads`(alpha, 기본 꺼짐)까지 켜면 실시간 목록이 watch를 공유하는 종류는 전체 목록 조회도 `kubeast:cache`로 공유합니다. 여러 사용자가 동시에 요청한 같은 목록을 k8s-service 파드마다 한 번 읽습니다. 화면에서 지정한 네임스페이스나 클러스터 전체를 해당 watch와 같은 권한으로 조회하며, Gateway API · DRA · VPA 종류도 같습니다(그 종류의 watch는 위에 적힌 것입니다). 공유 계정이 읽을 수 없는 목록은 이 기능을 껐을 때처럼 사용자별로 읽습니다. 해당 범위의 `list` 권한은 사용자 본인의 신원으로 확인하므로 개별 조회에 쓰던 권한이면 충분합니다. `features.sharedWatch.firstRows`(alpha, 기본 꺼짐)는 같은 조회를 실시간 목록의 소켓으로 보내며 대상 클러스터에 더 필요한 것은 없습니다.
- 사용자 본인으로 요청을 보내는 설치(`auth.impersonation.enabled`, 기본값)에서는 각 k8s-service 파드가 권한 확인 답을 보관하는 클러스터마다 `kubeast:cache` 신원으로 RoleBinding, ClusterRoleBinding, Role, ClusterRole도 list·watch합니다. 10분 동안 쓰지 않으면 멈춥니다. 관리자가 바인딩이나 롤을 지우면 그것이 덮는 보관 답을 기본 화면과 공유 읽기 모두에서 즉시 지웁니다. `kubeast:cluster-reader` 롤은 v0.7.4부터 이 읽기를 허용합니다. `kubeast:cache`가 읽을 수 없거나 watch가 아직 따라잡지 못했으면 이전처럼 답을 최대 1분 보관하고, 공유 첫 행은 보내지 않으며(각 사용자의 본인 읽기가 답함), `kubeast_grant_watch_up` 게이지가 0이 되고 로그 한 줄을 남긴 뒤 5분 뒤 다시 시도합니다. 이 객체 밖에서 준 권한(인가 웹훅, Node authorizer)은 보관한 답이 유지되는 동안(최대 1분) 반영되며, 클러스터가 자체 웹훅 답을 더 오래 보관할 수 있습니다(kube-apiserver 기본 5분). 확인은 `kubectl --context <cluster> auth can-i watch rolebindings -A --as=kubeast:cache --as-group=kubeast:viewer`로 하고(`yes`여야 함) `clusterrolebindings`, `roles`, `clusterroles`도 같게 합니다. v0.7.4 이전의 `impersonation-rbac.yaml`을 넣은 대상 클러스터는 파일을 다시 넣어야 합니다.

나머지 요청에는 로그인한 사용자의 신원이 필요합니다. 신원을 확인할 수 없으면 요청을 보내지 않으며 kubectl 도구도 실행하지 않습니다.

Write = Kubernetes 기본 `edit`: kubectl로 `edit`을 받은 사람과 범위가 같으며, 다음 권한까지 포함합니다.

- Secret 읽기·쓰기
- `pods/exec`·`pods/portforward`
- 모든 Service 프록시(`services/proxy`)

Kubeast 화면에서 셸은 Admin만 열 수 있지만, 클러스터 권한으로는 가능합니다.
`auth.impersonation.alertEditor`를 켜면 Write는 `edit`에 없는 PrometheusRule 쓰기 권한도 가집니다(위 표).
권한을 더 좁혀야 하는 사람에게는 Write 대신 커스텀 역할(`auth.impersonation.customRoles`, Namespace 범위 가능)을 부여하세요.

`auth.impersonation.customRoles`에 등록된 그룹에는 같은 이름의 역할이 없어도 ClusterRole이 바인딩되어 있습니다. 나중에 그 이름으로 역할을 만들면 역할에 그룹의 권한이 적용됩니다. 그래서 목록에 있는 이름을 역할에 붙일 때는 권한을 확인합니다.

Kubeast는 그룹에 바인딩된 ClusterRole과 사용자의 권한을 비교할 수 없습니다. 등록된 그룹에 해당하는 이름으로 역할을 만들거나 기존 역할을 그런 이름으로 바꾸려면 모든 권한(`*`, 전역 Admin)이 있어야 합니다. 다른 사용자가 시도하면 `admin.roles.create`나 `admin.roles.update` 권한이 있어도 403 오류가 나고, 이 시도는 감사 로그에 기록됩니다.

이름을 목록에 먼저 등록했다면 전역 Admin이 역할을 만들어야 합니다. 역할부터 만들고 나중에 이름을 등록해도 됩니다. 이후에는 다른 역할처럼 `admin.roles.update` 권한으로 수정할 수 있습니다. 목록에 있는 이름으로 이미 저장한 역할도 계속 쓸 수 있습니다.

이 역할을 직접 부여하거나 접근 요청을 승인할 수 있는 사람은 전역 관리자 또는 대상 클러스터에서 Namespace 제한이 없는 Admin입니다. 두 관리자 모두 해당 클러스터에서는 `kubeast:admin` 그룹의 `cluster-admin` 권한을 쓰므로 바인딩으로 부여할 권한이 이미 있습니다.

다른 사용자가 부여하거나 승인하려고 하면 `admin.users.update` 권한이 있어도 403 오류가 나고, 이 시도는 감사 로그에 기록됩니다. 클러스터 접근 화면의 선택지와 승인 버튼에도 이 제한이 표시됩니다. Namespace 범위로 부여하려고 목록에 넣은 Read, Write, Admin에는 이 제한이 적용되지 않습니다.

차트는 `IMPERSONATION_CUSTOM_ROLES`에 이름 목록을 담아 auth-service에 전달합니다. 이름에 쉼표가 있으면 `-`로 바꿔 전달하며, 두 표기는 같은 그룹을 가리킵니다. Docker Compose에서는 차트를 쓰지 않으므로 클러스터에 이런 바인딩을 적용했다면 `.env`의 같은 변수에 이름을 직접 넣으세요.

클러스터에 바인딩할 그룹 이름은 역할 창에서 확인하세요. 그룹 이름은 `kubeast:role:` 뒤에 역할 이름의 slug를 붙인 값입니다. ASCII 범위 밖의 문자는 `~`와 코드 포인트로 표기합니다. 예를 들어 `운영팀`의 그룹 이름은 `kubeast:role:~c6b4~c601~d300`입니다. 역할 창에 표시된 이름 그대로 바인딩하세요([기능](features.md)의 “역할 이름”).

역할을 삭제해도 바인딩은 적용한 클러스터마다 남습니다. 나중에 같은 이름으로 역할을 만들면 기존 바인딩의 권한이 새 역할에 적용됩니다. 이름이 목록에 남아 있는 동안에는 앞서 설명한 권한 제한도 계속 적용됩니다.

Kubeast는 목록 밖의 바인딩을 확인할 수 없습니다. 직접 만든 바인딩이나 설정값에서 항목을 뺀 뒤에도 등록한 클러스터에 남아 있는 바인딩이 여기에 해당합니다. `helm upgrade`가 바인딩을 삭제하는 곳은 Kubeast를 설치한 클러스터뿐입니다.

목록 밖에 바인딩이 남아 있으면 `admin.roles.create` 권한이 있는 사용자가 같은 이름으로 역할을 만들어 바인딩의 권한을 받을 수 있습니다. 역할을 폐기할 때는 바인딩을 적용한 클러스터마다 직접 삭제하세요.

Kubeast를 설치한 클러스터에서는 차트가 필요한 RBAC 객체를 모두 만듭니다. 값을 변경한 뒤 `helm upgrade`를 실행하세요. 아래 스크립트를 여기에 적용하면 차트가 관리하는 객체에 kubectl 어노테이션이 붙습니다.

별도로 등록한 클러스터에는 Kubeast가 RBAC 객체를 만들지 않습니다. 아래 스크립트로 같은 템플릿을 렌더해 직접 적용하세요.

- 설치 값 위에 그 클러스터 고유의 값(Prometheus·OpenCost Service 이름 등, [`cluster-values.yaml`](../../deploy/examples/target-cluster/cluster-values.yaml))을 겹쳐 한 번에 렌더합니다.
- 쓰지 않는 기능의 템플릿은 비어 있으므로 건너뜁니다.
- helm은 빈 `--show-only`에서 멈추기 때문에 스크립트가 템플릿마다 따로 렌더합니다.

```bash
scripts/render-target-rbac.sh -f values.yaml -f cluster-b-values.yaml | kubectl --context cluster-b apply -f -
# OCI 차트로 설치했다면: KUBEAST_CHART=oci://<레지스트리>/kubeast scripts/render-target-rbac.sh --version <버전> -f ...
```

**credential(`credential.yaml`)**: 위 RBAC는 Kubeast의 신원이 무엇을 할 수 있는지를 정하고, credential은 IAM 대신 토큰 kubeconfig로 등록할 때 그 신원 자체입니다. `kube-system`과 클러스터 범위의 객체 넷입니다: ServiceAccount `kubeast`, Secret `kubeast-token`(type `kubernetes.io/service-account-token`, 적용할 때는 비어 있고 클러스터가 토큰을 채웁니다), ClusterRole `kubeast-impersonator`에 묶는 ClusterRoleBinding `kubeast-impersonator-sa`, 그리고 `auth.impersonation.customRoles`가 있으면 `kubeast-impersonator-custom-roles-sa`. 비밀 값은 없고 RBAC와 같은 차트 값으로 렌더합니다. 차트는 이것을 ConfigMap `kubeast-target-rbac`(키 `rbac.yaml`, `credential.yaml`)에 두고 auth-service가 `GET /api/v1/clusters/target-rbac`로 내줍니다. 이것이 Register cluster의 **Prepare the cluster** 패널에 나오는 글이며, 명령줄 등록은 이를 대신 적용합니다. `scripts/render-target-rbac.sh`는 RBAC만 렌더하고 credential은 렌더하지 않습니다. 토큰 kubeconfig로 손으로 등록할 때 필요합니다: RBAC와 credential을 적용하고, `kubeast-token`에서 토큰을 읽어 kubeconfig를 만드세요. 아래 access entry가 신원인 EKS와, 이미 kubeconfig가 있는 경우에는 필요 없습니다. 토큰은 만료가 없고 이 신원은 impersonate만 할 수 있지만 그 안에 `kubeast:admin`으로 행동하는 것이 들어 있으므로, 관리자 kubeconfig처럼 다루세요. Docker Compose에는 ConfigMap이 없고, 패널이 그렇게 알려 줍니다.

EKS: 다음 두 가지가 필요합니다.

- Kubeast 파드의 IRSA 롤이 대상 롤을 AssumeRole합니다([설치와 첫 설정 — 클러스터 연결](getting-started.md#3-로그인-후-클러스터-연결-connect-your-cluster)).
- 대상 클러스터의 **access entry가 그 롤을 Kubernetes 그룹 `kubeast:impersonator`에 매핑**해야 합니다(`kubernetesGroups`).

**노트북에서 등록 코드로**(`auth.clusterRegisterCodes.enabled`, 기본 꺼짐): Register cluster → CLI가 일회용 코드를 만들고, `kubeast-cluster-add.sh`(프런트 이미지의 정적 파일, `/downloads/kubeast-cluster-add.sh`로 나감)를 내려받아 `--url`·`--context`와, 프로세스 목록에 보이지 않도록 환경 변수 `KUBEAST_REGISTER_CODE`에 담은 코드로 실행하는 명령 한 줄을 보여 줍니다. 평문 `http://` 주소는 localhost와 127.0.0.1만 받습니다. 스크립트는 bash·kubectl·curl이 필요하고, kubeconfig의 신원이 ClusterRoleBinding을 만들 수 있어야(cluster-admin) 하며 이를 먼저 확인합니다. 바꾸기 전에 컨텍스트와 서버를 보여 주고 물어봅니다(`--yes`는 질문을 건너뛰고, `--dry-run`은 YAML만 출력하고 아무것도 적용하지 않습니다). 클러스터에 없는 Namespace의 Role과 RoleBinding은 빼고 적용하며 이름을 알려 줍니다. `--dry-run` 출력에는 그대로 들어 있습니다. 코드로 읽는 설치 글(`GET /api/v1/clusters/register-code/target-rbac`, Register cluster가 보여 주는 글)에서 이 문서의 RBAC와 자격을 적용합니다. `kube-system`의 ServiceAccount `kubeast`와 Secret `kubeast-token`(type `kubernetes.io/service-account-token`), ClusterRole `kubeast-impersonator`에 묶는 ClusterRoleBinding `kubeast-impersonator-sa`, `auth.impersonation.customRoles`가 있으면 `kubeast-impersonator-custom-roles-sa`입니다. 클러스터가 토큰을 채울 때까지 30초까지 기다린 뒤 서버 주소·CA(`--flatten`)·그 토큰으로 kubeconfig를 만들어 코드와 함께 Kubeast에 보냅니다. 토큰은 만료가 없습니다(Argo CD의 `cluster add`와 같음). 갱신하려면 Kubeast가 클러스터에 써야 하기 때문입니다. 이 신원은 impersonate만 할 수 있고 다른 권한은 없지만 `kubeast:admin`으로 행세할 수 있으므로, 다른 등록 방식에서 붙여 넣는 kubeconfig와 힘이 같습니다. kubeconfig를 받는 경로는 로그인 없이 코드만 받으므로 스크립트가 만드는 모양, 곧 CA가 있는 https 서버 하나와 토큰 사용자 하나만 받습니다. exec 플러그인(EKS)·auth provider·클라이언트 인증서·사용자 이름과 비밀번호가 든 kubeconfig는 거절하며, 그런 경우는 Register cluster에 kubeconfig를 붙여 넣으세요. 코드 하나가 받는 kubeconfig는 최대 세 번입니다(등록이 실패하면 같은 코드가 다시 받을 수 있으며, 네 번째는 410으로 거절합니다). 등록이 끝났거나 만료된 코드의 상태 조회는 상태만 답하고, Read 프록시 텍스트는 `?part=read_proxy_yaml`에만 있습니다. 클러스터 id가 `register-code`·`register-codes`·`validate`·`target-rbac`(`/api/v1/clusters` 아래 고정 경로의 이름)이 되는 표시 이름은 400으로 거절합니다. `--remove`는 설치 텍스트가 붙이는 `app.kubernetes.io/part-of=kubeast` 라벨이 있는 객체만 지우고, 같은 이름이어도 라벨이 없으면 두고 그렇다고 알립니다. 같은 클러스터를 이 방식으로 등록한 다른 Kubeast 설치도 같은 ServiceAccount·토큰·바인딩을 쓰므로 `--remove`는 그쪽 접근도 끊으며, 객체마다 `app.kubernetes.io/instance` 값을 출력합니다. 받기 세 번을 다 쓰고 실패한 코드는 `expired`로 읽히고, Read 프록시 텍스트는 코드가 끝난 뒤 최대 10분까지만 줍니다. Kubeast는 붙여 넣은 kubeconfig에 하는 검사도 하고 그 안의 서버 주소로 연결하며(kind 클러스터의 `127.0.0.1`은 Kubeast가 닿을 수 없으니 `--server <Kubeast가 닿는 주소>`를 넘기세요), 같은 관리자가 열어 둔 창이 클러스터를 등록합니다. 그 뒤 스크립트가 등록 중에 찾은 메트릭·로그·트레이스 Service의 Read 프록시 Role과 RoleBinding을 적용합니다(Admin → Clusters → Check가 보여 주는 글과 같음). `--remove`는 스크립트가 만든 것을 지우고 RBAC를 지우는 명령을 출력합니다.

확인

```bash
kubectl --context <cluster> get clusterrole kubeast-impersonator kubeast:cluster-reader
kubectl --context <cluster> auth can-i list pods -A --as=check --as-group=kubeast:viewer --as-group=system:authenticated   # yes
kubectl --context <cluster> auth can-i get secrets -A --as=check --as-group=kubeast:viewer --as-group=system:authenticated # no
kubectl --context <cluster> auth can-i impersonate users/system:kube-controller-manager --as=check --as-group=kubeast:impersonator --as-group=system:authenticated # yes: 이 자격 증명은 cluster-admin과 같은 권한
# (그룹의 권한만 봅니다. 등록한 자격 증명이 그 그룹에 속하는지는 access entry 매핑에서 확인)
# 알림 조사를 켰다면
kubectl --context <cluster> auth can-i get pods --subresource=log -A --as=kubeast:investigator --as-group=kubeast:investigator # yes
kubectl --context <cluster> auth can-i get secrets -A --as=kubeast:investigator --as-group=kubeast:investigator                  # no
# alerting.mode가 c라면
kubectl --context <cluster> auth can-i list events -A --as=kubeast:alert-engine --as-group=kubeast:alert-engine                   # yes
```

**Admin → Clusters → Check**가 이 질문을 대신 물어 줍니다. 클러스터의 행에서 열며 `admin.clusters.create` 또는 `admin.clusters.update`가 필요합니다.
버튼을 누른 관리자의 신원으로 클러스터의 권한 판정에 `SubjectAccessReview`를 보냅니다: Read · Write · Admin, `kubeast:cache`의 RBAC 객체 `watch`, 알림 조사자의 읽기 둘, `alerting.mode: c`면 알림 엔진의 events `list` · 찾은 Prometheus Service마다의 프록시 `get` · 자격 증명의 그룹 impersonate, 탐색이 찾은 각 Service(Prometheus · OpenCost · Loki Service)에 대한 Read 그룹의 `services/proxy` `get`, 자격 증명이 가장해야 하는 사용자 지정 역할 그룹(최대 20개).
관리자에게 그 클러스터의 `subjectaccessreviews` `create`가 없어 물을 수 없는 줄은 `unchecked`이고 위의 `kubectl auth can-i` 줄을 직접 치도록 보여 줍니다.
자격 증명의 신원(`SelfSubjectReview`), metrics-server · Prometheus · OpenCost · 로그 저장소 · 트레이스 저장소가 답하는지, Kubeast가 읽는 레이블 이름이 저장소에 있는 것과 같은지도 읽고, 줄을 고치는 values 조각이나 YAML을 보여 줍니다. 이름이 읽는 것과 다르면 검색이 붙이는 네임스페이스 조건 없이도 이름을 찾아 보고(클러스터를 가진 스트림의 레이블 이름, 흔한 이름의 고정 목록으로 몇 번 읽기), 이 클러스터에만 맞는 이름을 저장하자고 제안합니다(Use for this cluster, Admin → Clusters → Edit → Label names). **경고:** 네임스페이스 레이블(Logs·Traces·Profiles)은 네임스페이스로 제한된 읽기의 범위이자 node shell 줄을 숨기는 기준이기도 합니다. 값이 네임스페이스 이름인 레이블만 지정하십시오. 컨테이너 이름처럼 다른 값을 담은 레이블을 지정하면 한 네임스페이스로 제한된 사람이 같은 값을 가진 다른 네임스페이스의 줄을 읽을 수 있고, node shell 권한이 없는 사람에게 node shell 네임스페이스의 줄이 더는 숨겨지지 않습니다. 이름 저장에는 `admin.clusters.update`가 필요하며 저장마다 `admin.cluster.update` 감사 행이 남습니다.
한 번 누르면 API 서버에 약 27회, 많아야 약 50회 요청을 보내고, 답은 그것을 받은 파드에서 클러스터·관리자별로 30초 동안 유지됩니다.

알림 엔진의 규칙을 저장하거나 미리 볼 때도 그 Service 프록시에 대한 엔진의 `get`을 저장하는 사람의 신원으로 묻습니다. 거기서 `subjectaccessreviews`를 `create`할 수 없는 사람(Write 역할)은 `engine_access_unchecked` 경고를 받고 규칙은 저장됩니다. 관리자의 Check가 답을 알려 주고, 클러스터가 읽기를 거절하면 첫 평가 뒤 규칙의 오류로 보입니다.

그룹별 읽기 권한 확인 (`auth.impersonation.sharedReadChecks.enabled`, 기본 꺼짐. compose에서는 `SHARED_READ_CHECKS`).

Overview의 개수, 네임스페이스와 노드 목록, 부여의 네임스페이스, Pods 페이지, Cluster View의 노드는 `kubeast:cache`가 수집한 데이터를 표시합니다. Kubeast는 표시할 데이터를 사용자가 list 또는 get할 수 있는지 클러스터에 확인하고(SelfSubjectAccessReview) 결과를 최대 1분 동안 기억하고, 클러스터의 RBAC 객체가 그 결과를 바꾸면 즉시 지웁니다(위 목록의 RBAC watch 참고).

이 설정을 켜면 그룹 구성이 같은 사용자들의 읽기 권한을 한 번에 확인합니다. 사용자 이름은 `kubeast:group-check:<16진수 여덟 자리>`로 보내고 그룹은 실제 사용자와 동일하게 보냅니다. 사용자 본인으로 확인했을 때와 마찬가지로 허용 결과는 남은 1분 이내에서 재사용하며, 그룹 구성이 같은 사용자에게만 적용합니다.

k8s-service는 시작할 때마다 접두어 뒤에 붙는 문자열을 새로 생성합니다. 시작 로그에는 접두어만 기록하지만(`allowed read checks of screens are shared by group`) 클러스터 감사 로그를 읽을 수 있는 사용자는 전체 이름을 볼 수 있습니다.

공유 신원으로 거부되면 사용자 본인의 신원으로 다시 확인합니다. 따라서 개인에게 부여한 `User` 바인딩도 계속 적용됩니다. 다음 확인은 항상 원래 신원을 사용합니다.

- can-i, 쓰기, 로그, Secret, 하위 리소스
- AI 도구 호출에 필요한 권한 확인
- 사람이 아닌 토큰, `system:`으로 시작하는 사용자 이름

클러스터의 모든 인가기는 같은 조건을 충족해야 합니다. `kubeast:group-check:…`와 그 사람의 그룹을 함께 써서 허용된 작업이라면, 같은 그룹에 속한 그 사람의 신원으로도 허용해야 합니다.
RBAC는 더하기만 하므로 인가기가 `Node`와 `RBAC`뿐인 클러스터는 조건을 지킵니다. Amazon EKS가 더하는 액세스 정책은 허용하거나 넘기기만 하며, Kubeast가 대신하는 신원에는 쓰이지 않습니다.
다음 중 하나라도 맞는 클러스터는 등록 ID를 `auth.impersonation.sharedReadChecks.excludeClusters`에 넣으세요.

- RBAC 전후에 사용자 이름을 기준으로 판단하는 인가기가 있는 경우입니다. 인가기가 이름으로 사용자를 거부하거나, 그룹에는 허용하지만 특정 사용자에게는 "의견 없음"으로 넘겨 최종적으로 거부될 수 있습니다. 이때 공유 결과를 사용하면 사용자 본인의 요청으로는 볼 수 없는 데이터가 표시됩니다.
- 클러스터가 가장 가능한 사용자 이름을 제한하면서 공유 이름만 허용하고 일부 사용자는 거부하는 경우입니다. 이 사용자는 자신의 요청이 거부돼도 공유 신원의 허용 결과를 받습니다. 반대로 공유 이름이 거부되면 항상 사용자 본인으로 다시 확인하므로 화면은 달라지지 않습니다.
- `kubeast:group-check:*` 이름의 `User`에 바인딩한 경우입니다. 권한이 그룹에 속한 모든 사용자에게 적용됩니다. 공유 이름은 시작할 때마다 바뀌므로 이전 바인딩이 다음 실행까지 이어지지는 않습니다. 실행 중에는 감사 로그에서 이름을 확인할 수 있으므로 아래 명령으로 바인딩을 확인하세요.

```bash
# 인가기: Node와 RBAC뿐(kubeadm 등 직접 운영하는 API 서버. --authorization-config면 그 파일이 차례대로 적음)
kubectl --context <cluster> -n kube-system get pod -l component=kube-apiserver -o yaml | grep -E 'authorization-(mode|config)'
# Kubeast가 어떤 사용자 이름이든 대신할 수 있음: kubeast-impersonator의 users 규칙에 resourceNames 없음
kubectl --context <cluster> get clusterrole kubeast-impersonator -o jsonpath='{.rules[?(@.resources[0]=="users")]}'
# 공유 사용자를 가리키는 바인딩이 없음 — 등록 클러스터마다 RBAC 점검 때 돌리세요
kubectl --context <cluster> get clusterrolebindings,rolebindings -A -o json | jq -r '.items[] | select(any(.subjects[]?; .kind == "User" and (.name | startswith("kubeast:group-check:")))) | .metadata.name'   # 없음
# 공유 이름으로 물은 그룹 집합의 허용: 그 그룹의 사람과 같은 답
kubectl --context <cluster> auth can-i list pods -A --as=kubeast:group-check:check --as-group=kubeast:authenticated --as-group=kubeast:viewer --as-group=system:authenticated   # yes
```

- 감사 로그에는 공유 신원으로 허용한 확인이 `kubeast:group-check:…`와 사용자 그룹으로 기록됩니다. 거부된 확인, can-i, 사용자 본인으로 수행한 읽기는 사용자 이름으로 기록됩니다.
- 한 사용자가 화면을 열 때 본인 신원으로 확인하는 요청은 약 여덟 개에서 can-i 하나로 줄어듭니다. 네임스페이스 N개로 제한된 부여도 같은 그룹 구성에 대해 한 번만 확인합니다. 결과는 레플리카별로 보관하므로 R대면 공유 확인 횟수는 최대 R배입니다. 개인 권한 확인과 같은 클라이언트 속도 제한(`multicluster.clientQPS`, 지정한 경우 `reviewQPS`)을 쓰며 별도의 처리량을 추가하지 않습니다.
- `excludeClusters`에 등록된 클러스터 ID와 일치하지 않는 항목이 있으면 그 항목은 제외 규칙으로 작동하지 않습니다. k8s-service는 시작할 때와 클러스터 변경 후에 경고합니다. 시작 시 레지스트리를 읽지 못했다면 다음 클러스터 변경 때 경고합니다.
- `auth.impersonation.enabled`가 꺼져 있으면 그룹별 확인 설정은 적용되지 않습니다.

**클러스터가 자격 증명을 거절할 때**(만료되었거나 지워진 토큰): 그 클러스터를 읽으면 502가 오고, 콘솔은 어느 클러스터인지 알려 주며 로그인은 유지되므로 다른 클러스터를 고를 수 있습니다. 관리자가 Admin → Clusters에서 kubeconfig나 토큰을 바꿉니다.

## 2. metrics-server

노드 목록, Monitoring 화면, 노드 드로어에 표시하는 사용량은 `metrics.k8s.io`에서 읽습니다. Prometheus가 없으면 최적화 표의 사용량도 여기서 읽은 순간값입니다.
Kubeast는 metrics 목록을 먼저 요청합니다. 404나 403을 받았을 때만 클러스터의 API discovery에서 `metrics.k8s.io`를 확인합니다. 최근 1분 안에 읽은 discovery가 있으면 재사용하고, 없으면 `kubeast:cache` 신원으로 `GET /apis/metrics.k8s.io`를 한 번 호출합니다. 기본 `system:discovery` ClusterRole에 이 조회 권한이 있습니다. 조회 성공과 실패 모두 클러스터별로 1분간 기억합니다.

discovery에 `metrics.k8s.io`가 없으면 모든 사용자에게 metrics-server를 사용할 수 없다고 표시하고 1분 동안 metrics 목록을 다시 요청하지 않습니다. discovery 자체를 읽을 수 없으면 클러스터가 각 사용자에게 반환한 응답을 그대로 표시합니다. 나중에 metrics-server를 설치하면 2분 안에 화면에 반영됩니다. 설치되지 않은 클러스터에서는 `kubectl get --raw /apis/metrics.k8s.io`가 404를 반환합니다.

- 설치: [metrics-server 차트](https://artifacthub.io/packages/helm/metrics-server/metrics-server) `3.14.0`(앱 0.9.0)
  - `helm install metrics-server metrics-server/metrics-server --version 3.14.0 -n kube-system`
  - EKS에서는 metrics-server 애드온으로 설치해도 됩니다.
  - kind처럼 kubelet 인증서가 자체 서명이면 `--kubelet-insecure-tls`가 필요합니다(로컬 전용).
- 확인: `kubectl --context <cluster> top nodes`

## 3. Prometheus

다음 항목은 Prometheus에서 읽습니다.

- 드로어(Pod·워크로드·Service·Namespace·노드·HPA·Ingress)의 그래프
- 대시보드 지표
- 최적화 표의 CPU p95와 메모리 최댓값
- 스토리지 분석

Kubeast에서 `features.prometheus.enabled: true`를 켜세요. 차트 기본값은 꺼짐입니다.

### Kubeast가 찾는 방법

- 순서: 클러스터에 지정한 주소 → 클러스터에 지정한 Service → 차트 `features.prometheus.url` → 차트 `features.prometheus.service` → 자동 발견 순으로 확인합니다.
- Service 지정: Admin → Clusters → 편집의 "클러스터 안 Service" 또는 차트 `features.prometheus.service`에 Service를 지정하세요.
  - Lens·Headlamp와 같은 `namespace/service:port` 형식을 사용합니다.
  - API가 하위 경로에 있으면 `namespace/service:port/경로`처럼 경로까지 포함하세요(예: VictoriaMetrics 클러스터 `monitoring/vmselect-main:8481/select/0/prometheus`).
  - Kubeast는 API 서버 프록시로 읽고, 상태 API로 `/-/healthy` 연결 여부와 저장소 종류(`flavor`: prometheus·victoriametrics)를 알려 줍니다.
  - 프록시 요청에는 Kubeast의 클러스터 자격 증명과 사용자 신원이 실립니다. Service가 리다이렉트를 반환하면 같은 API 서버에 있는 해당 Service의 프록시 경로 안에서만 따라갑니다. 경로를 벗어나면 읽기를 중단하고 이유와 함께 502를 반환합니다.
  - 저장소나 앞단의 kube-rbac-proxy 같은 인증 프록시가 401·403을 반환하면 Kubeast는 저장소의 메시지를 담은 502를 반환합니다. 사용자 로그아웃이나 클러스터의 권한 거부로 처리하지 않습니다. API 서버가 프록시 요청을 거부하면 403을 그대로 반환합니다. 인증 프록시 뒤에 있는 저장소는 주소와 인증 정보를 지정해 등록하세요.
  - 저장소 종류는 `/-/healthy` 응답 문구로 판단합니다.
- 클러스터 안 자동 발견: 아래 순서로 찾습니다. `/-/healthy`가 응답하면 그 Service를 쓰고, 결과는 클러스터마다 기억합니다. 찾았으면 10분, 못 찾았거나 찾다가 오류 · 시간 초과가 나면 1분입니다.
  - ① 모든 Namespace에서 레이블로 찾고, Service의 포트를 모두 시도합니다. 레이블 순서는 다음과 같습니다.
    - `kubeast.io/prometheus=true`. 이 레이블이 붙은 Service는 답하지 않는 동안에도 그것을 읽습니다. 다른 Prometheus로 대신하지 않고, 조회가 실패한 까닭을 알립니다
    - prometheus 차트 서버(`app.kubernetes.io/name=prometheus,app.kubernetes.io/component=server`, 포트 80)
    - Prometheus Operator의 `prometheus-operated`(`operated-prometheus=true`)
  - ② 없으면 이름에 `prometheus`가 들어간 Service 중 **포트 9090**을 다음 Namespace 순서로 찾습니다: `monitoring` → `prometheus` → `jupyterhub` → `kube-system` → `gpu-operator` → `observability` → `default`.
  - 자동 발견은 개요 캐시 신원(`kubeast:cache`, `view`)으로 실행하므로, 이 신원이 모든 Namespace의 Service 목록을 읽을 수 있어야 합니다(§1 설정 그대로면 됩니다).
- 중앙 저장소: Thanos·Mimir·VictoriaMetrics 등 Prometheus 호환 API를 사용하려면 Admin → Clusters → 편집에서 주소, 인증 정보, 클러스터 레이블 값을 지정하세요. Mimir를 쓴다면 테넌트도 지정하세요.
  - 주소 제한: 중앙 저장소 주소와 §14의 로그 저장소 주소에 같은 규칙을 적용합니다.
    - 사설 주소와 클러스터 DNS 이름을 사용할 수 있습니다.
    - 클라우드 메타데이터 주소(`169.254.169.254`, AWS의 `fd00:ec2::254`, Alibaba Cloud의 `100.100.100.200`, Azure 플랫폼 주소 `168.63.129.16`)와 링크 로컬 주소는 항상 거부합니다. IPv6 형식이어도 내부의 IPv4 주소를 각각 검사합니다.
    - k8s-service가 실행 중인 호스트(`localhost`, `127.0.0.1`)와 응답할 수 없는 주소(멀티캐스트, `255.255.255.255`, `100::/64`)는 호스트를 `features.clusterStoreAllowedHosts`에 지정해야 합니다. 목록을 지정하면 등록된 호스트만 허용합니다. 정확한 이름을 쓰거나 호스트와 하위 도메인을 모두 허용하는 `.example.com` 형식을 쓰세요.
  - 주소는 저장할 때와 k8s-service가 연결할 때 검사합니다. 연결이 거부되면 저장소 상태에서 이유를 확인할 수 있습니다. k8s-service에 프록시(`HTTP_PROXY`, `HTTPS_PROXY`)를 설정하면 프록시가 저장소 이름을 해석하므로 k8s-service는 지정된 호스트만 검사하고 실제 목적지는 프록시가 정합니다. 프록시 설정은 `kubeast-secrets` 또는 `secrets.existingSecret`의 Secret에서 읽습니다([설정](configuration.md)). 같은 Secret의 `NO_PROXY`에 있는 호스트는 직접 연결하므로 연결 시 검사합니다. 모델 주소에도 같은 규칙을 적용합니다.
  - 저장소의 리다이렉트는 같은 호스트 안에서만 따라갑니다(http에서 https로, 프록시 뒤의 경로). 다른 호스트로 가는 리다이렉트는 거부하므로 저장소가 실제로 답하는 주소를 적으세요. 저장소에 인증이나 테넌트를 설정했다면 port도 같아야 하고(다른 port는 기본 port의 http에서 https, 80에서 443만 허용합니다) https에서 http로 가는 리다이렉트는 거부합니다. 저장소가 실제로 답하는 주소를 적으세요. 둘 다 없으면 따라갑니다.
  - `features.prometheus.url`과 `features.logSearch.url`은 설치한 사람의 것이라 주소 목록의 제한을 받지 않습니다. 이 주소와 chart 값으로 정한 트레이스, 프로파일, 알림 저장소의 리다이렉트는 저장소에 인증이나 테넌트가 없으면 평소처럼 따라갑니다. 있으면 같은 호스트의 같은 port(또는 http에서 https, 80에서 443)로만 따라가고 https에서 http로는 가지 않습니다. 저장소가 실제로 답하는 URL을 설정하세요.
  - 저장소가 일부 데이터만 반환하면 누락 사유를 `warnings`에 포함합니다. 예를 들어 Thanos Query는 뒤에 연결된 저장소 하나가 응답하지 않을 때 기본값(`partial_response`)으로 부분 결과를 반환합니다. 화면과 AI 도구는 응답에 포함된 시리즈를 사용합니다. k8s-service는 클러스터별로 1분에 한 줄씩 API 경로·경고 수·첫 경고를 기록합니다.
  - 참고: [운영 기능 — 대시보드 빠른 작업의 "Prometheus 소스"](operations.md#개요-빠른-작업-이슈--최적화--스토리지)
  - 이때 아래 지표에는 그 클러스터 레이블이 붙어 있어야 합니다.
  - Grafana Mimir: Mimir 주소 뒤에 Prometheus 접두사(기본 `/prometheus`)를 붙이세요(`http://<mimir>/prometheus`). Mimir는 기본적으로 멀티테넌시를 사용합니다. 이때 테넌트 헤더(`X-Scope-OrgID`)가 없으면 401을 반환해 저장소 상태가 unhealthy로 표시되고 그래프도 비어 있습니다. 설치 전체에서 쓰는 저장소(`features.prometheus.url`)라면 `features.prometheus.tenant`에 테넌트를 지정하세요. 개별 클러스터에 등록한 저장소라면 Admin → Clusters → 편집에서 주소 옆에 테넌트(`prometheus_tenant`)를 지정하세요. 테넌트 없이 등록한 저장소에는 테넌트 헤더를 보내지 않고, 설치 전체의 테넌트도 쓰지 않습니다. 클러스터 자신의 URL 없이 Tenant만 적으면 보낼 곳이 없어 저장을 거절합니다.
- Grafana 경유: 저장소 조회 API를 외부에 공개하지 않고 Grafana 데이터소스로만 접근하는 환경에서는 아래 주소와 인증 정보를 사용하세요.
  - 주소: Grafana 데이터소스 프록시 `https://<Grafana>/api/datasources/proxy/uid/<데이터소스 UID>`
  - 인증: Grafana 서비스 계정 토큰(Viewer, bearer)
  - Kubeast 질의는 GET입니다. 다만 저장소 주소로 직접 읽는 경우 인코딩한 요청 경로(`/api/v1/query?…` 또는 `/api/v1/query_range?…`, 파라미터 포함)가 4096자를 넘는 질의(PromQL로 약 3,000자 이상, `ai.anomalyWorkloadPeaks`를 켠 AI 지표 점검이 보냄)는 POST form으로 보냅니다. 저장소 앞이나 Grafana 앞의 게이트웨이가 그 POST를 거부하면, 질의를 보낸 점검이 그 오류를 받습니다(Prometheus 자체는 이 두 끝점의 POST를 받습니다). Grafana 12.3.1로 확인했습니다. 데이터소스 프록시는 `/api/v1/query`와 `/api/v1/query_range`의 POST를 넘기고(인코딩한 경로가 4096자를 넘어도 200), 그 밖의 POST는 403("non allow-listed POSTs not allowed on proxied Prometheus datasource")으로 거부하므로, 거부는 그 허용 목록 밖의 경로나 Grafana 앞의 게이트웨이에서 납니다. API 서버 서비스 프록시를 통하면 모든 질의가 GET입니다(그 길의 POST는 `services/proxy`의 `create` 권한이 필요한데 Read 역할에는 없습니다).
  - 질의 시간은 Grafana `dataproxy.timeout`(기본 30초)의 제한도 받습니다.
  - Grafana OSS에는 데이터소스별 권한이 없어 그 토큰으로 모든 데이터소스를 읽을 수 있으므로, 토큰을 시크릿으로 관리하세요.
  - 로그 저장소(§14)도 같은 방식으로 연결합니다.
- 이름이나 레이블이 달라 자동 발견으로 찾지 못하는 설치라면, Service에 `kubeast.io/prometheus=true`를 붙이거나 Service를 직접 지정하세요.

### 지표 저장소 여러 개

클러스터는 저장소 API(`/api/v1/clusters/{id}/stores`)로 지표 저장소(`signal: metrics`, 종류 `prometheus`)를 여러 개 등록할 수 있고, 그중 하나가 기본입니다. 기본 저장소의 주소 · 헤더 · 테넌트 · 클러스터 값은 클러스터의 옛 Prometheus 칸과 같이 갱신됩니다. Prometheus URL이나 Service를 지정해 둔 클러스터는 DB 이주(00049) 때 그 값으로 기본 저장소가 만들어지고, 롤백하면 옛 칸을 그대로 읽습니다.

- 대시보드 모듈의 질의 풀은 질의가 `source=`로 가리킨 저장소(클러스터 저장소 이름, 없으면 기본)를 읽습니다. 클러스터에 없는 이름이면 가진 이름을 알려 주는 404이고, 다른 저장소가 대신 답하지 않습니다.
- 콘솔 그래프 · AI 원인 조사 · 콘솔 채팅 · MCP 콘솔 도구는 요청에 뭐가 와도 늘 기본 저장소를 읽습니다.
- 저장소마다 자기 헤더와 테넌트로 읽습니다. API 서버 프록시 뒤 주소는 헤더가 필요 없고, 외부 주소는 기본 저장소처럼 그 클러스터의 `resource.pod.read`가 필요합니다.
- 저장소를 등록해도 백그라운드 읽기는 늘지 않습니다. 이름을 부른 읽기가 있을 때만 저장소에 묻고, 한도(풀의 사람당 분당 읽기, 신호당 `maxPerSignal`)는 모든 저장소에 같습니다.

### VictoriaMetrics

VictoriaMetrics는 Prometheus 질의 API를 제공하므로 화면과 AI 도구에서 같은 질의를 씁니다. v1.157.0 단일 서버 구성과 클러스터 구성에서 2번 클러스터 Prometheus와 값이 같은지 확인했습니다. 두 저장소는 아래 항목에서 동작이 다릅니다.

- 찾기: Prometheus를 먼저 사용합니다. Prometheus가 없으면 VictoriaMetrics 단일 서버를 자동으로 찾습니다.
  - 먼저 VM operator의 `app.kubernetes.io/name=vmsingle` 레이블과 Helm 차트의 `app.kubernetes.io/name=victoria-metrics-single` 레이블을 봅니다.
  - 그다음 이름에 `vmsingle`·`victoria-metrics`가 들어간 8428 포트 Service를 봅니다.
  - 클러스터 구성은 테넌트 경로가 필요해 자동 발견 대상에서 제외합니다. 다음 중 하나로 지정하세요.
    - 경로를 포함한 Service: `monitoring/vmselect-<이름>:8481/select/<테넌트>/prometheus`
    - 중앙 저장소 주소: `http://vmselect-<이름>.<ns>.svc:8481/select/0/prometheus`, 클러스터 레이블 값과 함께
- 알림 규칙(AI `metrics_rules`): 규칙은 vmalert에 있습니다.
  - 단일 서버나 vmselect에 `-vmalert.proxyURL=<vmalert 주소>`가 설정되어 있어야 `/api/v1/rules`가 vmalert 규칙을 돌려줍니다.
  - 이 설정이 없으면 VM은 빈 목록을 반환합니다. Kubeast는 실제 "규칙 없음"과 구분해 "이 저장소는 규칙을 주지 않는다"고 안내합니다.
- 수집 대상(AI `metrics_targets`): 저장소 구성에 따라 결과가 다릅니다.
  - 단일 서버가 직접 수집하면(`-promscrape.config`) 수집 대상 목록을 반환합니다.
  - vmagent나 원격 쓰기로 받으면 빈 목록이 옵니다.
  - vmselect는 그 API가 없어 400 `unsupported path requested`를 돌려줍니다.
  - 빈 목록과 400인 경우 모두 `up` 지표로 대신합니다.
- 메타데이터(AI `metrics_names`의 타입·설명): v1.137부터 기본으로 저장합니다(`-enableMetadata`). 메모리에만 저장하므로 재시작하면 다시 쌓일 때까지 이름만 보입니다.
- 공유 저장소에는 클러스터마다 값이 필요합니다: 등록된 클러스터 둘 이상이 같은 주소와 테넌트를 읽으면(설치 전체 `features.prometheus.url` 포함) 그 안에 클러스터 레이블 값이 없는 클러스터는 읽지 않습니다. 읽기는 409("이 저장소는 다른 클러스터와 공유되는데 이 클러스터의 값이 없음")로 답하고, 그렇게 저장하면 400이며, 관리 → 클러스터 → Check의 Prometheus 줄이 빨갛게 바뀝니다. 값 없이 읽는 클러스터가 있는 주소에 다른 클러스터를 저장하는 것도 그 클러스터 이름을 알려 주는 400입니다(주소 비교 방식은 [여러 클러스터가 읽는 지표·로그 저장소](operations.md#여러-클러스터가-읽는-지표로그-저장소)). 이 클러스터의 시리즈만 담는 저장소는 값이 필요 없습니다. 여러 클러스터의 시리즈를 담는 저장소는 Kubeast에 그중 한 클러스터만 등록했더라도 값이 필요합니다. 값이 없으면 읽기에 클러스터 조건이 붙지 않아 Prometheus 수치, 최적화 추천, PVC 사용량에 다른 클러스터의 시리즈가 섞일 수 있고, 읽기를 거절하거나 Check 줄을 빨갛게 바꾸는 것도 없습니다. 이때 저장소의 kube_node_info에 클러스터 레이블 값이 둘 이상이면 질의 답에 경고가 붙고 Check 줄이 노랗게 바뀝니다. 클러스터 안 Service로 지정한 저장소는 그 클러스터의 API 서버로 읽으므로 세지 않습니다. Service로 지정한 지표 저장소에는 클러스터 값과 테넌트를 둘 수 없습니다. API 서버를 거치는 질의에는 적용되지 않기 때문입니다. 그렇게 저장하면 400이고, 전에 그렇게 저장한 등록은 두 값 없이 읽고, 질의 답에 경고가 붙으며 Check 줄은 노란색입니다. 그 클러스터에서 네임스페이스로 제한된 사람은 409입니다. 여러 클러스터를 담는 저장소(예: 클러스터 안의 Thanos Query)는 URL과 클러스터 값으로 지정하고, 이 클러스터의 시리즈만 담는 Service라면 값과 테넌트를 비우세요.
- 클러스터 레이블 주입: 여러 클러스터가 함께 쓰는 저장소라면 Kubeast가 Prometheus 파서로 `cluster="<값>"`을 넣습니다.
  - 그래서 MetricsQL 전용 문법(`WITH`, `[d]` 없는 `rate(x)` 등)은 400으로 거부됩니다.
  - 클러스터 하나만 담은 저장소(레이블 값 없음)에는 질의를 그대로 보내므로 MetricsQL도 쓸 수 있습니다.
  - 레이블은 URL로 정한 저장소(클러스터에 등록한 URL 또는 차트 전체 값 `features.prometheus.url`)의 질의에만 들어갑니다. Service로 등록한 Prometheus는 레이블 없이 읽으므로, 여러 클러스터가 함께 쓰는 저장소는 URL로 등록하세요.
- OTLP로 받을 때: VM은 점으로 구분된 이름을 그대로 저장하므로, hostmetrics를 OTLP로 보내려면 `-opentelemetry.usePrometheusNaming`이 필요합니다. 원격 쓰기로 보내면 수집기가 이미 이름을 바꿔 보냅니다.
- Read 사용자: 클러스터 안 Service로 읽는다면 Prometheus와 마찬가지로 `auth.impersonation.viewerProxyServices`에 `<ns>/<service>:<port>`를 경로 없이 지정하세요.

### 있어야 하는 지표

| 지표 | 내는 곳 | 쓰는 화면 |
| --- | --- | --- |
| `container_cpu_usage_seconds_total`, `container_memory_working_set_bytes`(라벨 `namespace`·`pod`·`container`) | kubelet의 cAdvisor(`/metrics/cadvisor`) | 최적화 표, Pod·워크로드·Service·Namespace 드로어 |
| `node_cpu_seconds_total`, `node_memory_MemAvailable_bytes`·`MemTotal_bytes`, `node_filesystem_avail_bytes`·`size_bytes`(`mountpoint="/"`), `node_load1`, `node_network_*_bytes_total`, `node_disk_*_bytes_total` — 또는 아래 hostmetrics 이름 | node-exporter 또는 OpenTelemetry Collector `hostmetrics` | Overview, 노드 드로어 |
| `kube_pod_info`, `kube_pod_container_status_restarts_total`, `kube_horizontalpodautoscaler_status_current_replicas` | kube-state-metrics | Overview, Namespace·워크로드·HPA 드로어 |
| `kube_deployment_spec_replicas`, `kube_statefulset_replicas`(라벨 `namespace`와 `deployment` 또는 `statefulset`) | kube-state-metrics | `ai.quietChanges`를 켠 AI 도구 `timeline`의 changes 보기: 지정한 네임스페이스에서 워크로드마다 기간 동안의 레플리카 수. 없으면 `summary.notes.replica_history`가 그렇게 말하고 보기의 나머지는 그대로입니다. 확인: Prometheus 화면에서 `kube_deployment_spec_replicas{namespace="<ns>"}` |
| kube-state-metrics의 `kube_pod_container_status_restarts_total`, `kube_pod_container_resource_limits`(`resource="memory"`, `with_peaks`를 쓰면 `resource="cpu"`도), cAdvisor의 `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, `container_memory_working_set_bytes`(라벨 `namespace`·`pod`·`container`), `with_peaks`를 쓰면 `kube_pod_owner`와 `kube_replicaset_owner`(라벨 `owner_kind`·`owner_name`·`owner_is_controller`, Pod의 workload는 `owner_is_controller`가 `true`인 시계열에서 읽음) | kube-state-metrics, kubelet의 cAdvisor | AI의 미리 좁히기(`anomaly_rank`): 재시작, CPU 걸림, limit 대비 메모리 |
| kube-state-metrics의 `kube_pod_container_status_last_terminated_reason`(`reason="OOMKilled"`), `kube_pod_container_status_restarts_total`, `kube_pod_container_resource_limits`(`resource="memory"`), init 컨테이너 것인 `kube_pod_init_container_status_last_terminated_reason`, `kube_pod_init_container_status_restarts_total`, `kube_pod_init_container_resource_limits`, cAdvisor의 `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, `container_memory_working_set_bytes`(라벨 `namespace`·`pod`·`container`) | kube-state-metrics, kubelet의 cAdvisor | `ai.changeLimitEffect`와 함께: 컨테이너 자원을 바꾼 것이 그 뒤 파드에 한 일, AI `timeline`의 변경 보기(`limit_effect`, 없는 시계열은 그 값을 뺍니다) |
| `container_cpu_usage_seconds_total`, `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, kubelet이 내면 `container_pressure_cpu_waiting_seconds_total`(라벨 `namespace`·`pod`·`container`와, 노드를 담은 `node` 또는 `instance`), `node_cpu_seconds_total` 또는 `system_cpu_time_seconds_total{cpu,state}`, `node_pressure_cpu_waiting_seconds_total` | kubelet의 cAdvisor, node-exporter 또는 hostmetrics | AI의 노드 이웃(`get_node_metrics`의 `node`): 코어, CPU 걸림, CPU를 기다린 시간, CPU별 사용 비율 |
| `kubelet_volume_stats_used_bytes`·`capacity_bytes`·`available_bytes` | kubelet `/metrics` — CSI 드라이버가 볼륨 통계를 내야 합니다(hostPath·local-path는 내지 않아 N/A) | 스토리지 분석 |
| `DCGM_FI_DEV_GPU_UTIL`, `DCGM_FI_DEV_FB_USED`·`FB_FREE`, `DCGM_FI_DEV_MEMORY_TEMP`, 또는 dcgm-exporter 4.9.0의 이름 `DCGM_FI_DEV_GPU_UTIL_RATIO`(0~1 비율, 퍼센트로 표시)·`DCGM_FI_DEV_FB_USED_BYTES`·`FB_FREE_BYTES`(바이트, MiB로 표시)·`DCGM_FI_DEV_MEMORY_TEMP_CELSIUS` | NVIDIA DCGM exporter | GPU 화면 |
| `nginx_ingress_controller_request_duration_seconds_bucket` | ingress-nginx 컨트롤러 | Ingress 드로어 지연(P50/P95/P99) |
| OpenCost가 내는 지표 | OpenCost(§4) | 비용 |

노드 드로어의 노드별 값: node-exporter 시리즈의 `instance`가 노드 이름이나 노드 주소(InternalIP 또는 ExternalIP)일 때만 그 노드의 값을 고릅니다. 포트는 붙어 있어도 되고 없어도 됩니다.

- 아래 두 차트의 기본값 `instance=<노드 IP>:9100`은 그대로 조건에 맞습니다.
- node-exporter 파드 IP처럼 다른 형식을 사용하면 노드 드로어의 카드와 24시간 추세가 비어 보이며, 다른 노드의 값으로 대신 채우지 않습니다. 이때는 scrape 설정의 `relabelings`로 `instance`를 노드 이름(`__meta_kubernetes_pod_node_name`)으로 바꾸세요.
- 디스크·네트워크 I/O는 그 노드의 장치를 합친 값입니다. 네트워크는 같은 통신을 한 번 더 나르는 `lo`와 Pod·브리지·오버레이의 가상 장치(`veth*`, `cali*`, `cilium*`, `lxc*`, `docker*`, `br-*`, `cni*`, `flannel*`, `vxlan*`, `tunl*`, AWS의 `eni<16진 11자>` 등)를 뺍니다. 디스크 사용률은 루트 파일시스템(`mountpoint="/"`) 하나의 값입니다.
- 대시보드처럼 클러스터 전체를 합산하는 값에는 영향이 없습니다.

node-exporter 대신 OpenTelemetry `hostmetrics`: 노드 질의는 모두 "node-exporter 식 `or` hostmetrics 식" 형태라서 저장소에 있는 쪽의 값이 나옵니다(둘 다 있으면 node-exporter).
어느 쪽을 쓸지 고르는 설정은 없습니다. hostmetrics를 쓸 때는 다음을 맞추세요.

- 이름: Prometheus식 이름 변환 결과를 그대로 씁니다.
  - `system_cpu_time_seconds_total{state}`와 `system_cpu_logical_count` — CPU 사용률 = 1 − 유휴 초 ÷ 논리 CPU 수(node-exporter와 같은 계산)
  - `system_memory_usage_bytes{state="used"}`와 `system_memory_limit_bytes`
  - `system_filesystem_usage_bytes{mountpoint="/",state}`
  - `system_cpu_load_average_1m`
  - `system_network_io_bytes_total{direction,device}`
  - `system_disk_io_bytes_total{direction,device}`
  - OTel `prometheus_remote_write` exporter(0.162 이전 이름은 `prometheusremotewrite`)와 Prometheus의 OTLP 수신은 기본으로 이 이름을 씁니다.
  - VictoriaMetrics에 OTLP로 보낼 때는 `-opentelemetry.usePrometheusNaming`을 지정해야 합니다(기본값은 점으로 구분된 이름 그대로).
- `system.memory.limit` 켜기(기본 꺼짐): 메모리 사용률은 `used ÷ limit`입니다.
  - 수신기의 MemAvailable 게이트(0.137부터 기본 켬) 덕분에 `used` = 전체 − MemAvailable이 되므로, node-exporter의 `1 − MemAvailable/MemTotal`과 같은 값입니다.
  - state 값을 모두 더해도 전체가 되지 않으므로 합계로 나누지 않습니다.
- **노드 레이블 `k8s_node_name`** = 노드 이름: 리소스 속성 `k8s.node.name`(downward API `spec.nodeName`)을 레이블로 바꿉니다.
  - `prometheus_remote_write`: `resource_constant_labels.included: [k8s.node.name]`
  - Prometheus OTLP: `promote_resource_attributes`
- 수집기 버전을 올린 직후: 버전을 올린 뒤 몇 분(조회 창, 기본 5분) 동안 같은 시리즈가 두 벌 존재합니다.
  - 수집기 버전이 레이블 `otel_scope_version`에 들어가고, 멈춘 수집기는 종료 표시를 보내지 않기 때문입니다.
  - Kubeast의 노드 질의는 `max without (otel_scope_name, otel_scope_version)`로 한 벌만 셉니다.
  - `sum`을 직접 쓰는 대시보드와 알림 규칙도 같은 방식으로 바꾸세요. dev에서 0.162.0 → 0.163.1로 올릴 때 7분 동안 합계가 2배로 나왔습니다.
- 호스트 읽기: 호스트 `/`를 `root_path: /hostfs`에 읽기 전용으로 마운트합니다(opentelemetry-collector 차트의 hostMetrics 프리셋과 같음).
  - 네트워크 값은 `hostNetwork: true`일 때만 노드 인터페이스의 값입니다. 그렇지 않으면 수집기 파드의 트래픽만 측정하므로 `network` 스크레이퍼를 끄세요. Kubeast는 해당 항목을 숨깁니다.
  - 디스크는 node-exporter의 기본 제외 대상(파티션·loop·ram)과 같은 장치를 뺍니다.
- 예시: [`deploy/kind/hostmetrics-collector.yaml`](../../deploy/kind/hostmetrics-collector.yaml)(contrib 0.166.0, `scripts/kind-hostmetrics.sh`).

AI 도구가 추가로 읽는 경로: Prometheus 찾기 도구는 질의와 같은 저장소, 같은 클러스터 범위에서 다음 경로를 읽습니다. 모두 GET이므로 Grafana 데이터소스 프록시로도 읽을 수 있습니다.

- `/api/v1/label/__name__/values`·`/api/v1/labels`·`/api/v1/label/<이름>/values` — `start`·`end`는 늘 최근 1시간처럼 지정하고, 여러 클러스터가 쓰는 저장소면 `match[]`에 클러스터 레이블을 넣습니다.
- `/api/v1/metadata` — 없으면 이름만 씁니다.
- `/api/v1/rules` — VictoriaMetrics는 조회 쪽에 `-vmalert.proxyURL`이 있을 때만 읽습니다. 없으면 "이 저장소는 규칙을 주지 않는다"고 안내합니다(위 VictoriaMetrics 절 참고).
- `/api/v1/status/tsdb` — 대시보드 검사기의 "가장 무거운 지표 이름"(누를 때만 읽고 5분 보관). 클러스터 전용 저장소이고 권한이 클러스터 전체인 사람에게만 줍니다. 여러 클러스터가 쓰는 저장소는 다른 클러스터의 이름이 보이므로 읽지 않습니다. 등록한 클러스터 값이나 테넌트가 질의에 적용되지 않는 Service도 읽지 않습니다.
- `/api/v1/targets` — 클러스터 전용 저장소일 때만 읽습니다. 여러 클러스터가 쓰는 저장소, 목록이 빈 저장소, 그 API가 없는 저장소는 `up` 지표로 대신합니다.

### 네임스페이스 라벨 (대시보드 질의 풀의 `namespaceScope`)

권한의 네임스페이스로 한정된 읽기는 네임스페이스 라벨(`features.prometheus.namespaceLabel`, 기본 `namespace`)이 그 네임스페이스인 시리즈만 읽습니다. 이것은 그 라벨이 시리즈가 말하는 객체의 네임스페이스일 때만 지켜집니다. 다른 네임스페이스 객체의 지표를 내보내는 수집기를 `honor_labels: false`(Prometheus 기본)로 긁으면 `namespace`에는 수집기 자신의 네임스페이스가, `exported_namespace`에는 객체의 네임스페이스가 들어갑니다. ingress-nginx 컨트롤러(`nginx_ingress_controller_requests{namespace="ingress-nginx", exported_namespace="shop", ingress=…, host=…}`), cert-manager, blackbox exporter, `honorLabels: true` 없이 설치한 kube-state-metrics가 그렇습니다.

- 그런 수집기의 네임스페이스를 받은 권한은 그 시리즈로 모든 네임스페이스의 객체를 읽습니다. 네임스페이스로 한정된 권한에는 수집기의 네임스페이스(`ingress-nginx`, `monitoring` 등)를 주지 않거나, `features.prometheus.exportedNamespaceLabel: exported_namespace`를 정하세요. 그러면 `exported_namespace`가 권한의 네임스페이스이거나 없는 매처가 하나 더 들어가, 다른 네임스페이스 객체에 대한 수집기 시리즈를 읽지 않습니다.
- 반대로 `honor_labels: true`로 긁는 Pod는 자기 `namespace` 라벨을 씁니다. 그 Pod가 다른 네임스페이스로 단 시리즈는 그 네임스페이스의 권한이 읽습니다. `honor_labels: true`는 kube-state-metrics처럼 객체의 네임스페이스를 쓰는 대상에만 쓰세요.

prom-label-proxy와 OpenShift 모니터링도 같은 전제로 질의를 네임스페이스에 묶습니다.

권한이 읽는 시리즈의 다른 라벨은 다른 네임스페이스의 이름까지 저장소에 있는 그대로 보입니다. [기능](features.md#역할과-권한--기본-역할이-무엇을-할-수-있고-클러스터에는-누구로-가나)을 보세요.

### Exemplar (대시보드의 exemplar 점)

대시보드의 time series 패널은 Exemplars를 켠 질의의 exemplar를 트레이스를 여는 점으로 그립니다. 클러스터의 신호 연결이 켜져 있을 때만입니다([대시보드 — Exemplar](dashboards.md#exemplar)). 질의 풀은 패널의 범위로 `/api/v1/query_exemplars`를 그 사람으로 읽고, 다른 읽기처럼 한정된 권한의 네임스페이스에 묶습니다. 대상 쪽에는 세 가지가 있어야 합니다.

- **Prometheus의 exemplar 저장**: `--enable-feature=exemplar-storage`로 띄웁니다. Prometheus 3에서도 아직 기능 플래그입니다. `storage.exemplars.max_exemplars`개(기본 100 000)를 메모리와 WAL에 둡니다. trace ID만 든 exemplar는 하나에 약 100바이트입니다. kube-prometheus-stack은 `prometheus.prometheusSpec.enableFeatures: [exemplar-storage]`로, prometheus-community/prometheus 차트는 `server.extraFlags`로 켭니다(차트 값에서 확인, 여기서 돌려 보지 않음).
- **exemplar를 내는 것**: Prometheus나 OpenTelemetry 클라이언트가 히스토그램·카운터 표본에 trace ID를 붙이는 앱, 또는 스팬에서 지표를 만들며 exemplar를 붙이는 수집기입니다. OpenTelemetry Collector의 span metrics 커넥터, Tempo의 metrics-generator(`span-metrics`)가 그렇습니다. Kubeast는 exemplar 레이블 `trace_id`, `traceID`, `traceId`, `TraceID`에서 16자리나 32자리 16진수인 trace ID를 읽습니다.
- **OpenMetrics 수집, 또는 exemplar를 싣는 remote write**: Prometheus는 OpenMetrics 텍스트 형식으로 답하는 대상에서 exemplar를 받고, 기본으로 그 형식을 먼저 묻습니다(`scrape_protocols`). 옛 텍스트 형식으로 답하는 대상은 exemplar를 보내지 않습니다. remote write로 보내는 쪽은 `send_exemplars: true`를 정합니다.

하나가 없을 때 보이는 모습: 신호 연결이 꺼져 있으면 패널은 점을 그리지 않고 "질의 보기"가 까닭을 말합니다. 플래그가 없거나 그 범위에 exemplar가 없는 Prometheus는 아무것도 주지 않아 패널도 그리지 않습니다. VictoriaMetrics는 이 API를 주지 않으므로 패널이 exemplar를 읽지 못했다고 말합니다("not served by this metrics store"). 개발 스택의 예는 `deploy/kind/second-cluster.yaml`(플래그)와 `deploy/kind/tracing-tempo.yaml`(exemplar를 실은 span metrics)입니다.

exemplar가 있는 지표로 확인합니다.

```bash
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/api/v1/query_exemplars?query=<metric>&start=$(($(date +%s)-3600))&end=$(date +%s)"
```

`data`에 trace ID 레이블을 단 `exemplars`가 있으면 패널이 그 점을 그립니다.

### 예시

- **prometheus-community/prometheus 차트** — [`prometheus-values.yaml`](../../deploy/examples/target-cluster/prometheus-values.yaml).
  - 서버 Service는 레이블로 찾으므로 Namespace나 포트(기본 80)와 관계없이 찾습니다.
  - 예시는 Read 프록시 값(`cluster-values.yaml`의 `viewerProxyServices`)과 맞추려고 포트를 9090으로 둡니다.
  - 기본 수집 작업(cAdvisor·kubelet·kube-state-metrics·node-exporter)에 OpenCost를 추가합니다.

  ```bash
  helm install prometheus prometheus-community/prometheus --version 29.49.0 \
    -n monitoring --create-namespace -f deploy/examples/target-cluster/prometheus-values.yaml
  ```

- **kube-prometheus-stack** `92.3.0`: operator가 만드는 `prometheus-operated`(레이블 `operated-prometheus=true`, 포트 9090)를 레이블로 찾으므로, 어느 Namespace에 설치해도 찾을 수 있습니다.
  - 레이블과 포트는 Prometheus Operator v0.94.1 소스에서 확인했습니다.
  - 지표도 기본 ServiceMonitor로 모두 수집됩니다(렌더로만 확인).
  - 한 Namespace에 Prometheus 리소스가 여러 개 있으면 `prometheus-operated`가 모든 리소스의 파드를 선택해 질의 대상이 달라질 수 있습니다. 조회하려는 리소스의 Service를 직접 지정하거나(예: `monitoring/<릴리스>-kube-prometheus-prometheus:9090`) 해당 Service에 `kubeast.io/prometheus=true`를 붙이세요.

### 확인

```bash
kubectl --context <cluster> get svc -A | grep -i prometheus      # 이름에 prometheus, 9090
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/-/healthy"
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/api/v1/query?query=count(container_cpu_usage_seconds_total)"
```

Kubeast에서 Admin → Clusters → 편집 → Prometheus의 "연결 확인"을 누르면 `클러스터 안에서 찾음: <ns>/<service>:<port>`가 표시됩니다.
Read 사용자에게도 조회를 허용하려면 §1의 `viewerProxyServices`에 이 주소를 추가하세요.

CloudWatch exporter로 읽는 AWS 지표는 선택입니다: [AWS 지표](aws-metrics.md). exporter가 없으면 Check의 "CloudWatch exporter" 줄은 꺼짐이고 AWS 템플릿은 "데이터 없음"입니다.

## 4. OpenCost (비용)

- 찾는 방법: Kubeast는 `opencost`·`kubecost`·`monitoring`·`cost` Namespace에서 이름에 `opencost`가 들어가고 포트가 9003인 Service를 찾고, 그 Namespace에 없으면 모든 Namespace에서 `app.kubernetes.io/name=opencost` 레이블(OpenCost 차트가 붙임)이 있는 포트 9003 Service를 찾은 뒤 `/healthz`로 확인합니다.
  - Service를 찾으면 그 결과를 10분 동안 기억합니다. 찾지 못했을 때는 5분입니다.
  - Prometheus Service(§3)와 같은 규칙으로 API 서버 프록시를 거쳐 읽습니다. 리다이렉트는 해당 프록시 경로 안에서만 따라갑니다. OpenCost가 직접 401·403을 반환하면(`/healthz`에서도) Kubeast는 502를 반환합니다.
  - 찾아보지 못한 경우(Service 목록 조회가 실패·시간 초과·거절되었거나 `/healthz`가 응답하지 않음)는 "설치 안 됨"이 아닙니다. 화면, Admin → Clusters → Check, AI 모두 확인하지 못했다고 말하고 30초 뒤에 다시 찾습니다. 거절된 목록 조회는 사람이 아니라 콘솔의 읽기 계정의 것입니다.
- OpenCost의 할당(allocation) 답에는 통화가 없습니다. 가격이 US 달러가 아니면 `features.cost.currency`에 세 글자 코드(`KRW`, `EUR`)를 적어야 Cost 화면과 최적화 표가 그 통화로 표시합니다. 환산은 하지 않습니다. 모든 클러스터에 같은 값이 적용됩니다.
- 조건: OpenCost는 자신이 내보내는 가격·클러스터 지표를 할당 계산에 씁니다. 그래서 OpenCost가 Prometheus를 읽을 수 있어야 하고 Prometheus도 OpenCost의 `/metrics`를 수집해야 합니다.
- 예시: [`opencost-values.yaml`](../../deploy/examples/target-cluster/opencost-values.yaml)은 OpenCost가 §3 예시의 Prometheus를 읽도록 설정한 값 파일입니다.

  ```bash
  helm install opencost opencost/opencost --version 2.5.35 \
    -n opencost --create-namespace -f deploy/examples/target-cluster/opencost-values.yaml
  ```

- 확인: Prometheus에서 `up{job="opencost"}` 값이 1인지 확인하세요. Kubeast 비용 페이지 상단에는 `OpenCost <ns>/<service>:<port>`가 보여야 합니다.
  - 단가는 OpenCost가 정합니다. 클라우드에서는 가격 API를 쓰고 그 밖의 환경에서는 기본 단가를 씁니다.

## 5. 정책 보고서 (PolicyReport)

`wgpolicyk8s.io/v1alpha2`의 PolicyReport와 ClusterPolicyReport CRD와 그 보고서를 만드는 도구가 있어야 합니다. Kubeast는 보고서를 읽기만 합니다.

- Kyverno: [Kyverno 차트](https://kyverno.io/docs/installation/methods/) `3.10.0`(Kyverno 1.20.0)가 CRD와 보고서를 만듭니다.
  - 보고서 읽기 권한을 기본 `view` 롤에 집계하므로 Read 역할도 보고서를 읽을 수 있습니다.
  - 보고서는 정책이 있어야 생기므로 Audit 정책 몇 개로 시작하세요.
  - 개발용 값과 정책 예시는 [`deploy/kind/kyverno-values.yaml`](../../deploy/kind/kyverno-values.yaml)·[`kyverno-policies.yaml`](../../deploy/kind/kyverno-policies.yaml)에 있습니다.
- 같은 CRD를 쓰는 다른 도구의 보고서도 읽을 수 있지만, 검증은 Kyverno로만 했습니다.
- Trivy Operator는 자체 CRD(`aquasecurity.github.io`의 이미지 스캔 보고서·ConfigAuditReport 등)에 결과를 저장합니다. Trivy 문서에서 안내하는 `trivy-operator-polr-adapter`로 결과를 PolicyReport로 변환하세요. 기본 출력은 `wgpolicyk8s.io/v1alpha2`입니다. OpenReports 출력으로 바꾸면 Kubeast에서 보고서를 읽을 수 없습니다.
  - 변환한 결과는 Trivy 보고서의 소유자에게 연결됩니다. Deployment 상세 창에는 Deployment 자체와 Pod의 결과 외에 실행 중인 Pod가 속한 ReplicaSet의 결과도 나옵니다. CronJob 상세 창에는 실행 중인 Pod가 속한 Job의 결과가 나옵니다.
  - 이 동작은 Trivy Operator 0.36.1과 어댑터 0.11.5를 기준으로 확인했으며 실제 클러스터에서는 검증하지 않았습니다.
- 리소스를 레이블로 선택하는 결과(`resourceSelector` 또는 보고서의 `scopeSelector`)는 레이블이 일치하는 객체의 상세 창에 표시합니다. 객체 레이블은 사용자 권한으로 읽으며, 읽을 수 없으면 일치 여부를 확인하지 못했다고 안내합니다.
- 네임스페이스 객체의 상세 창에는 ClusterPolicyReport의 해당 객체 결과도 표시됩니다. 네임스페이스를 지정한 Policy Reports 화면·AI의 `policy_reports`에도 같은 결과가 나옵니다. 사용자 신원으로 분당 최대 한 번 조회합니다. 읽기 권한이 없거나 권한이 네임스페이스로 제한된 경우에는 해당 결과를 목록에서 제외했다고 안내합니다.
- 확인: `kubectl --context <cluster> get policyreports -A`

## 6. GPU·DRA

| 구성 요소 | Kubeast가 보는 것 | 쓰는 화면 |
| --- | --- | --- |
| NVIDIA device plugin | 노드의 `nvidia.com/gpu`·`nvidia.com/mig-*` 자원(공유 설정이 `renameByDefault`면 `nvidia.com/gpu.shared`·`nvidia.com/mig-*.shared`)을 더한 값(어느 장치든 GPU 하나로 셉니다). 사용 중은 `kubectl describe node`가 Allocated resources에 더하는 값(그 노드의 Succeeded·Failed 아닌 Pod의 요청)이고, 노드가 정해지지 않은 Pod의 요청은 따로 보여 줍니다. DaemonSet `nvidia-device-plugin-daemonset`(`kube-system`·`gpu-operator`·`nvidia-gpu-operator`) 또는 `kube-system/nvidia-device-plugin`, 또는 helm 차트의 `nvdp-nvidia-device-plugin`(릴리스 `nvdp`)이 `nvidia-device-plugin`(README) 또는 `nvidia`(Amazon EKS 안내) 네임스페이스에 — 어느 것도 없으면 "찾지 못함"이고 비정상이 아닙니다 | GPU 수·할당, 플러그인 상태 |
| GPU Feature Discovery | GPU 모델은 노드 라벨 `nvidia.com/gpu.product`에서, 메모리는 `gpu.memory`에서 읽습니다. 메모리 라벨은 MiB 단위의 숫자이며 화면에는 단위를 함께 표시합니다. `mig.strategy`가 `single`·`mixed`이면 MIG 사용, `none`이거나 라벨이 없으면 미사용입니다. 단, `mig.capable`이 `false`이면 전략에 관계없이 미사용으로 표시합니다. GPU Operator가 T4에 이 값을 지정합니다. 드라이버 버전은 `cuda.driver-version.*` 또는 예전 이름인 `cuda.driver.*`, CUDA 버전은 `cuda.runtime-version.*` 또는 `cuda.runtime.*`에서 읽습니다. `gpu.family`·`gpu.compute.*` 라벨도 읽습니다. | GPU 모델·메모리, Node 상세 창 |
| AMD device plugin(ROCm `k8s-device-plugin`, AMD GPU Operator) | 노드의 `amd.com/gpu` 자원과, `mixed` 이름 전략이면 파티션 방식 이름 `amd.com/<compute>_<memory>`(`amd.com/cpx_nps4`·`amd.com/spx_nps1` 등) — 장치 하나가 GPU 하나이고 NVIDIA와 같은 규칙으로 셉니다. DaemonSet `kube-system/amdgpu-device-plugin-daemonset`(매니페스트)·`kube-system/amd-gpu-device-plugin-daemonset`(차트 `amd-gpu`), 또는 플러그인 이름을 DeviceConfig 이름으로 짓는 GPU Operator는 `kube-amd-gpu`의 DaemonSet 목록 한 번에서 `default-device-plugin`(Helm 차트가 만드는 DeviceConfig `default`), 없으면 `gpu-operator-device-plugin`(예시의 DeviceConfig), 없으면 `-device-plugin`으로 끝나는 나머지 중 이름순 첫째 | GPU 수·할당, 플러그인 상태 |
| AMD node labeller | 노드 라벨 `amd.com/gpu.product-name`·`gpu.vram`·`gpu.driver-version`·`gpu.family` — 또는 `beta.amd.com/gpu.*` 사본, 노드의 GPU가 서로 다르면 `amd.com/gpu.<이름>.<값>` | GPU 모델·메모리·드라이버, Node 상세 창 |
| Intel GPU plugin | 노드의 `gpu.intel.com/i915`·`gpu.intel.com/xe` 자원을 NVIDIA와 같은 규칙으로 셉니다. `gpu.intel.com/monitoring`(`i915_monitoring`·`xe_monitoring`)과 v0.32까지 플러그인의 `millicores`·`memory.max`·`tiles`는 장치가 아니라 세지 않습니다. DaemonSet `default` 또는 `kube-system`의 `intel-gpu-plugin`(kustomize 기본)·`inteldeviceplugins-system/intel-gpu-plugin-gpudeviceplugin-sample`(예제·차트 이름의 GpuDevicePlugin인 오퍼레이터) | GPU 수·할당, 플러그인 상태 |
| Intel NFD 규칙 | 노드 라벨 `gpu.intel.com/product`·`gpu.intel.com/family`(메모리·드라이버 라벨 없음) | GPU 모델, Node 상세 창 |
| time-slicing 설정 | `gpu-operator`·`nvidia-gpu-operator`·`kube-system`의 ConfigMap `time-slicing-config`·`nvidia-plugin-configs`·`time-slicing`. 거기 없으면 NVIDIA device plugin을 찾은 Namespace에서 NVIDIA 문서가 쓰는 이름 — `gpu-operator`·`nvidia-gpu-operator`면 `time-slicing-config-all`·`time-slicing-config-fine`(GPU Operator 예시), `nvidia-device-plugin`·`nvidia`면 `nvidia-plugin-configs`(device plugin 차트 README) — 을 묻습니다. 이것은 GPU Feature Discovery 라벨이 GPU를 나눠 쓴다고 하거나 그 라벨이 붙은 NVIDIA GPU 노드가 없을 때만 묻습니다. ConfigMap이 없어도 NVIDIA GPU 노드의 `nvidia.com/gpu.replicas`가 1보다 크면 사용으로 봅니다(그 노드의 `nvidia.com/gpu.sharing-strategy`가 다른 방식(`mps`)이면 아님) `timeSlicing` 절이 있는 ConfigMap만 셉니다. 모든 NVIDIA GPU 노드의 라벨이 replicas 1 이하이면 꺼짐입니다. 읽을 권한이 없는 ConfigMap이나 plugin DaemonSet은 꺼짐·없음이 아니라 "읽지 못함"으로 보입니다. | 시분할 사용 여부, ConfigMap과 replicas |
| DCGM exporter | §3 표의 `DCGM_FI_DEV_*` 지표에서 `UUID`(또는 `uuid`)·`hostname`(dcgm-exporter 4.6.0 전에는 `Hostname`)·`gpu`·`modelName` 라벨을 읽습니다. GPU 사용 Pod는 `pod`·`namespace`로 식별합니다. `honor_labels: false`이고 수집 대상에 자체 `pod` 라벨이 있어 스크레이프가 이름을 바꿨다면 `exported_pod`·`exported_namespace`를 사용합니다. GPU Dashboard는 GPU를 요청했거나 할당된 ResourceClaim이 예약된 Pod(DRA)의 이름만 표시합니다. 유휴 GPU에 붙은 exporter 자체의 Pod 이름은 표시하지 않습니다. dcgm-exporter 4.9.0 이전 이름과 4.9.0 이름(DCGM 4.7, 바이트 및 0~1 비율)을 모두 읽어 기존 단위(퍼센트·MiB·°C)로 표시합니다. 두 시리즈의 라벨이 같으면 이전 이름을 우선하므로 exporter 버전이 달라도, GPU마다 수집 버전이 달라도 수치는 같습니다. dcgm-exporter 4.8.4는 GPU(T4)가 메모리 온도를 보고하지 않으면 0을 기록합니다. Kubeast는 메모리 온도가 0이거나 4.9.0에서 해당 시리즈가 없으면 측정값이 없는 것으로 처리합니다(null). | 사용률·메모리·온도, GPU Pod별 사용률 |
| DRA | `resource.k8s.io`(1.34+ v1, 1.32–1.33 v1beta2/v1beta1, 1.31 v1alpha3) 중 API 탐색 결과에 맞는 버전을 선택합니다. 네 종류의 목록과 실시간 갱신(watch), 상세 창용으로 ResourceClaim(Used By·Device allocations)과 같은 Namespace의 Pod(Using Pods·Related ResourceClaims)를, GPU Dashboard용으로 ResourceClaim의 `status.reservedFor` Pod을 사용자 권한으로 읽습니다. 장치를 잡은 claim이 있으면 GPU Dashboard용으로 ResourceSlice도 한 번에 500개씩 최대 10,000개까지 읽어 어느 slice도 게시하지 않는 pool을 알리고, 읽지 못하면 읽지 못했다고 표시합니다. 필요한 권한은 `view`와 `kubeast:cluster-reader`에 포함됩니다 | DeviceClass·ResourceClaim·ResourceClaimTemplate·ResourceSlice |

NVIDIA GPU Operator를 쓰면 위 구성 요소를 한 번에 설치할 수 있습니다. GPU로 세는 장치는 Kubernetes "Schedule GPUs"에 나오는 세 회사의 제품입니다. 다른 가속기(`habana.ai/gaudi`, `aws.amazon.com/neuron` 등)는 세지 않으며 사용률, 메모리, 온도는 NVIDIA DCGM exporter에서만 읽습니다.

표의 내용은 코드를 기준으로 하며 실제 GPU 클러스터에서는 검증하지 않았습니다. 수량과 라벨, 지표 라벨은 `nvidia.com/gpu`와 `nvidia.com/mig-1g.5gb`를 확장 자원으로 받은 kind 노드와 대역 exporter로 확인합니다(e2e `number-check-gpu.spec.ts`). AMD와 Intel은 해당 자원과 라벨을 받은 Node 객체 2개로 확인하며 이 객체에는 kubelet이 없습니다(e2e `number-check-gpu-vendors.spec.ts`).

- 확인: `kubectl describe node <node>`(Allocated resources), `kubectl get node <node> --show-labels`, Prometheus에서 `DCGM_FI_DEV_GPU_UTIL`(dcgm-exporter 4.9.0부터는 `DCGM_FI_DEV_GPU_UTIL_RATIO`)과 그 라벨.

## 7. 있으면 보여 주는 API

CRD가 없으면 Kubeast는 빈 목록과 함께 "설치 안 됨"(`X-Kubeast-Not-Installed`)을 반환합니다.

| 화면 | 있어야 하는 것 |
| --- | --- |
| VerticalPodAutoscalers | `autoscaling.k8s.io/v1` CRD. 추천값은 VPA recommender가 채웁니다. MinReplicas·OOMSeconds 열과 startup boost·OOM·메모리 집계 필드는 vertical-pod-autoscaler 1.7.0 이상의 CRD(`vpa-v1-crd-gen.yaml`)가 있어야 하고, 그보다 옛 CRD면 "-"로 보입니다 |
| Gateway API | `gateway.networking.k8s.io/v1` CRD(GatewayClass·Gateway·HTTPRoute 등)와 구현체 |
| 단계별 점검의 Routes 단계 | 한 번 누르면 본인 권한으로 알림 네임스페이스의 Service·HTTPRoute(Gateway API가 있을 때)·Ingress `list`, 같은 이름의 Deployment·StatefulSet·DaemonSet `get`, IngressClass `list`(워크로드의 Ingress가 있을 때만), 그 네임스페이스의 Gateway 최대 3개와 GatewayClass 최대 3개 `get`을 읽습니다. 본인 역할이 읽을 수 없는 종류는 알림과 함께 빠집니다. `kubeast:cluster-reader`와 `view` 롤이 이미 허용합니다. |
| Gateway 정책 | 라벨 `gateway.networking.k8s.io/policy`가 붙은 CRD(GEP-713), 또는 기본 목록 — BackendTLSPolicy, Envoy Gateway(`gateway.envoyproxy.io`의 BackendTraffic·ClientTraffic·Security·EnvoyPatch·EnvoyExtension Policy), Istio(AuthorizationPolicy·RequestAuthentication·PeerAuthentication·Telemetry·WasmPlugin·EnvoyFilter·DestinationRule). 읽기 그룹은 Gateway API 자체 정책 종류를 `kubeast:cluster-reader`로 읽습니다. 다른 구현체의 종류는 그 설치본의 `aggregate-to-view` ClusterRole이나 커스텀 역할이 있어야 하며, 없으면 화면에 거절로 표시됩니다. 기본 목록은 Envoy Gateway 1.5와 Istio 1.28의 CRD에서 읽었고, Envoy Gateway 1.10.0도 같은 다섯 종류입니다. Istio 1.32에 새로 생긴 TrafficExtension(`extensions.istio.io`)은 목록에 없으므로 `gatewayApi.policyKinds`에 `extensions.istio.io/trafficextensions`를 더하세요. kgateway의 TrafficPolicy·ListenerPolicy·BackendConfigPolicy(`gateway.kgateway.dev`)는 GEP-713 라벨이 붙어 있어(kgateway 2.5.2) 값 없이 찾습니다. 대상 열은 `targetRefs`(또는 `targetRef`)와 `targetSelectors`를 읽습니다. `targetSelectors`는 Envoy Gateway·kgateway가 종류 하나의 객체를 라벨로 선택하는 필드입니다. 대상은 객체 종류와 kubectl 형식의 라벨 셀렉터로 표시합니다. 모든 Namespace가 대상이면 앞에 `*/`를 붙입니다. Namespace 셀렉터로 범위를 지정했다면 셀렉터와 `/`를 앞에 붙입니다 |
| Admission Policies | ValidatingAdmissionPolicy(`admissionregistration.k8s.io/v1`), MutatingAdmissionPolicy(`admissionregistration.k8s.io/v1`) — 이 API를 제공하지 않는 클러스터는 "설치 안 됨". Read 그룹은 `kubeast:cluster-reader`로 정책과 바인딩을 읽습니다. 이 권한은 2026-10-22에 추가되었고 `view`에는 없으므로, 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요 |
| Ingress 드로어 지연 | 지표를 켠 ingress-nginx 컨트롤러(차트 값 `controller.metrics.enabled`·`controller.metrics.serviceMonitor.enabled`, `controller.metrics.serviceMonitor.additionalLabels`에 kube-prometheus-stack이 고르는 라벨)와 §3의 `nginx_ingress_controller_*` 지표 수집. Ingress의 Namespace는 `exported_namespace`에서 읽고, `exported_namespace`가 없으면(`honorLabels: true` 수집) `namespace`에서 읽습니다. ingress-nginx는 2026년 3월에 은퇴했습니다. 저장소가 보관되어 새 릴리스와 보안 수정이 더 없으므로, 이미 쓰는 클러스터를 위한 것입니다 |
| Network Path 화면(`GET /api/v1/cluster/networkpath`) | 설치할 것은 없습니다. 로그인한 사람의 권한으로 Ingress·IngressClass·Service·EndpointSlice·파드·Namespace·NetworkPolicy를 읽고, Gateway API가 있으면 Gateway·HTTPRoute·GRPCRoute·ReferenceGrant도 읽습니다. `get`이나 `list` 권한이 없는 객체, 부여 범위 밖 네임스페이스의 객체는 "볼 수 없음"으로 보입니다. Gateway에서 시작하면 모든 네임스페이스의 라우트를 200개씩 최대 2 000개(한 종류당) `list`하며, 권한이 없으면 라우트가 빠졌다고 화면이 알립니다. NetworkPolicy 단계는 "Check a connection"이 읽는 것을 읽습니다. 보내는 쪽을 적지 않았고 네임스페이스의 정책이 ingress를 제한하면 Service의 Pod를 `list`하고(selector가 없는 Service는 이름으로 최대 20개), Cilium·Calico·network-policy-api 정책이 있으면 모두 허용이라고 하지 않습니다 |
| NetworkPolicy 보기와 연결 확인(Pod·워크로드 드로어, AI 도구 `network_policy_check`) | 설치할 것은 없습니다. 로그인한 사람의 권한으로 NetworkPolicy·파드·Service·워크로드·Namespace를 읽습니다. 정책이 실제로 강제되는지는 네트워크 플러그인에 달려 있습니다(kind의 kindnet·Calico·Cilium은 강제합니다. 쓰는 플러그인을 확인하세요). 네임스페이스를 레이블로 고르는 규칙은 그 Namespace의 `get` 권한이 필요하며, 없으면 답이 알 수 없음입니다. Cilium(`cilium.io`)·Calico(`projectcalico.org`, API 서버가 없으면 `crd.projectcalico.org`)·network-policy-api(`policy.networking.k8s.io`) 정책은 디스커버리로 찾아 `list`로 개수를 셉니다(권한이 없으면 개수 모름). 평가하지는 않습니다 |
| Cluster View 파드 창의 RBAC 탭, AI 도구 `pod_rbac` | 설치할 것은 없습니다. 로그인한 사람의 권한으로 ServiceAccount, 파드 네임스페이스의 RoleBinding, ClusterRoleBinding과 거기 적힌 역할을 읽습니다(그 종류의 `get`·`list`, Read 그룹은 `kubeast:cluster-reader`가 줍니다). 클러스터가 거절한 것은 탭에 이름이 나오고 나머지는 그대로 보입니다. **확인**: `kubectl auth can-i --list --as system:serviceaccount:<네임스페이스>:<계정> -n <네임스페이스>`가 "광범위 포함"을 켠 탭의 합과 같습니다 |
| AI 도구 `gitops_status` | `applications.argoproj.io` CRD(Argo CD). 이 CRD는 Argo CD가 설치된 클러스터에만 있으므로, 중앙 Argo CD를 쓴다면 관리 클러스터에서 호출하세요. CRD가 없으면 도구가 unavailable을 반환합니다. 조회 범위는 사용자의 RBAC(`applications.argoproj.io` get/list)입니다 |

## 8. Kubernetes 버전 조건

이 절과 §15는 기능마다 클러스터 버전에 필요한 것을 적습니다. Kubeast가 시험하고 고치는 Kubernetes 버전은 [지원 정책](support-policy.md#kubernetes와-helm)에 있습니다.

| 기능 | 조건 |
| --- | --- |
| 재시작 없이 적용(Pod `resize` 하위 리소스) | API 서버 1.35 이상 |
| DRA 화면 | 1.31 이상(§6) |
| 업그레이드 준비 점검 | 대상 = 서버 마이너 + 1 (조건 없음) |
| 실시간 목록을 watch list로 열기(`sendInitialEvents`, API 서버의 `WatchList` 기능, 1.32와 1.34부터 기본 켜짐) | 없음: 이를 거절하는 API 서버(기본값으로 1.27~1.31과 1.33)는 422로 답하고, 받아들이고도 북마크를 보내지 않는 서버는 watch list 셋을 연달아, 2초가 됐을 때 마지막 1초 동안 이벤트가 없는 채로 남깁니다. 어느 쪽이든 k8s-service는 그 클러스터의 실시간 목록을 10분 동안 보통 watch로 연 뒤 다시 묻습니다. 확인: `kubectl get --raw '/api/v1/namespaces/default/configmaps?watch=1&sendInitialEvents=true&resourceVersionMatch=NotOlderThan&resourceVersion=0&allowWatchBookmarks=true&timeoutSeconds=1'`의 끝에 annotations에 `k8s.io/initial-events-end`가 있는 `BOOKMARK`가 옵니다 |

## 9. 노드 셸

노드 셸을 켜면(`nodeShell.enabled`, Admin 전용) Kubeast가 대상 클러스터에 Namespace `kubeast-node-shell`(Pod Security `privileged` 라벨)을 만들고, 선택한 노드에 privileged 모드로 파드를 띄웁니다. 이 파드는 hostPID, hostIPC, hostNetwork를 사용하고 호스트 `/`를 마운트합니다.

- Kyverno·Gatekeeper 등의 정책이 노드 셸 Namespace에서 privileged 모드 파드를 차단한다면 해당 정책에 예외를 설정하세요.
- 노드가 이미지(`nodeShell.images`, 기본 `docker.io/library/busybox:1.38.0`)를 내려받을 수 있어야 합니다. 폐쇄망이라면 사내 미러 주소를 적으세요.
- 사용자는 그 클러스터의 Admin(cluster-admin)이어야 합니다.

셸 세션이 끝나면 셸 파드도 삭제합니다. 셸 파드의 라벨은 `kubeast.io/node-shell-id`이고, `kubeast.io/node-shell-owner` 애너테이션은 셸을 연 k8s-service 파드를 가리킵니다.

- 메모리 부족이나 노드 손실로 담당 k8s-service 파드가 삭제 전에 종료되면 다른 k8s-service 파드가 1~2분 뒤 정리합니다. 셸을 연 사용자의 신원으로 같은 Namespace에서 셸이 사용한 파드 `get`과 `delete` 권한을 사용합니다.
- 담당 파드가 데이터베이스에 노드 셸 상태를 45초 동안 기록하지 못하면 자신이 연 셸을 먼저 닫습니다. 따라서 다른 파드가 사용 중인 셸을 삭제하지 않습니다.
- 클러스터에 연결할 수 없거나 바인딩 삭제로 사용자의 삭제 요청이 거부되면 k8s-service는 로그를 한 줄 남기고 다시 시도합니다. 셸 파드는 늦어도 `nodeShell.timeoutSeconds`(3600초)에 종료됩니다. 그로부터 150초가 지나면 재시도를 멈추고 데이터베이스 행을 삭제합니다.
- Kubeast에서 클러스터를 삭제하면 관련 행은 즉시 삭제하고 노드 셸 파드는 deadline에 종료됩니다. 노드 셸을 켠 상태에서 데이터베이스에 행을 저장할 수 없으면 파드를 만들기 전에 요청을 거부합니다("node shell row not saved").

이 Namespace는 첫 셸 뒤에도 `privileged`인 채로 남습니다.

- 어느 클러스터에서든 `resource.node.shell`이 없는 사용자가 이 Namespace의 파드, 워크로드, Namespace 객체 등을 변경하려 하면 Kubeast는 403을 반환합니다. 파드에 exec·attach하거나 로그 파일을 읽으려 할 때도 화면, API, AI 도구, MCP에 같은 제한이 적용됩니다. 일반 읽기 권한은 바뀌지 않습니다.
- 이 제한은 Kubeast에서 요청을 처리할 때 적용되며 대상 클러스터에는 이를 위한 구성 요소를 설치하지 않습니다. Write 그룹의 `edit`은 클러스터 전체에 바인딩됩니다. 쿠버네티스를 직접 사용하면 이 그룹이나 직접 접근 권한이 있는 사용자는 노드 셸 Namespace에도 파드를 만들 수 있습니다. 다른 Namespace에서 파드 생성을 제한하고 있다면 다음과 같이 설정하세요.
  - 노드 셸을 주는 그룹(`kubeast:admin`, 그 권한을 가진 커스텀 역할의 `kubeast:role:<이름>`)만 이 Namespace에 파드를 만들게 하는 어드미션 정책(ValidatingAdmissionPolicy, Kyverno, Gatekeeper).
  - 노드 셸을 쓰지 않으면 끄고(`nodeShell.enabled`) 이 Namespace를 지웁니다.

## 10. 컨테이너 안 로그 파일

Kubeast는 사용자 신원으로 `pods/exec`를 호출해 `ls`와 `tail`만 실행합니다.

- 컨테이너 이미지에 `ls`·`tail`이 있어야 합니다(distroless 이미지는 422).
- Read 그룹이 이 기능을 쓰려면 `features.logFiles.namespaces`의 Namespace마다 `pods/exec` 바인딩이 있어야 합니다. 이 바인딩은 §1의 렌더(`templates/logfiles-rbac.yaml`)에 포함되어 있습니다.

## 11. 위생·업그레이드 점검의 폐기 API 항목

"폐기 예정 API를 아직 부른다" 항목은 API 서버의 `/metrics`(`apiserver_requested_deprecated_apis`)를 읽습니다.
여기에는 비리소스 URL 권한(`nonResourceURLs: ["/metrics"]`, `get`)이 필요하므로 cluster-admin(Kubeast Admin)으로 점검할 때만 값이 채워집니다. 권한이 없으면 그 항목만 수집 실패로 표시됩니다.
이 값은 읽기에 답한 API 서버 한 대가 센 것입니다. API 서버가 여럿인 클러스터에서는 지적이 없어도 폐기 API를 부르는 클라이언트가 없다는 뜻이 아닙니다.

kube-proxy 설정 점검은 `kube-system`의 ConfigMap `kube-proxy`와 `kube-proxy-config`, 그리고 그곳 `kube-proxy` Pod의 `--proxy-mode` 플래그를 읽습니다. k3s는 kube-proxy를 자기 프로세스 안에서 돌립니다. k3s에서는 각 Node의 `k3s.io/node-args` 어노테이션에 있는 `--kube-proxy-arg proxy-mode=ipvs`를 읽습니다. 세 곳 어디에서도 모드를 알 수 없으면 지적이 없어도 ipvs를 쓰지 않는다는 뜻이 아닙니다.

### 넓힌 Issues 점검과 신뢰성 점검(둘 다 기본 끔)

설치하거나 watch하는 것은 없습니다. `features.issuesWider`를 켜면 Dashboard의 Issues 점검이 실행될 때 요청한 사람의 신원으로 다음을 더 읽습니다.

- Pod의 스케줄 상태(Pod는 원래 읽습니다).
- 아직 시작하지 못한 Pod가 있는 Namespace(최대 30개)의 ConfigMap, Secret, ServiceAccount, PersistentVolumeClaim `list`. **메타데이터만** 읽으며 data 필드는 요청하지 않습니다. 그런 Pod가 이름으로 부르는데 없는 것을 찾는 데 씁니다(이미지 pull secret은 pull이 실패한 Pod만 봅니다).
- Ingress `list`와 그 Namespace의 Service 메타데이터.
- `certificates.cert-manager.io`, `applications.argoproj.io`, `gateway.networking.k8s.io`의 `gateways`·`httproutes`, `scaledobjects.keda.sh` `list`. 각각 그 API가 있는 클러스터에서만 읽습니다(없으면 아무것도 더하지 않고, 사람에게 `list` 권한이 없으면 Collector 행에 이름이 나옵니다).

`features.hygiene.reliabilityChecks`를 켜면 Cluster Hygiene 보고서가 Deployment, StatefulSet, DaemonSet, CronJob, Job, ServiceAccount, PersistentVolume, PersistentVolumeClaim을 500개씩 `list`하고(점검이 읽는 것만 남깁니다), Ingress, StorageClass와 API가 있는 클러스터의 Gateway(`gateway.networking.k8s.io`)도 `list`하고, 모든 Namespace의 ConfigMap과 Secret을 **메타데이터만**(이름·라벨·어노테이션; data 필드는 요청하지 않고 어노테이션은 남기지 않음) `list`해 어디서도 이름을 부르지 않는 것을 찾습니다. Pod, 워크로드·Job·CronJob 템플릿, ServiceAccount의 pull secret, Ingress·Gateway 인증서, PersistentVolume·StorageClass의 CSI secret이 이름을 부르면 쓰는 것이고, cert-manager가 Certificate를 위해 만든 Secret(어노테이션 `cert-manager.io/certificate-name`)도 건너뜁니다. 읽지 못한 목록은 보고서의 수집 목록에 이름이 나오고 그 목록이 필요한 점검은 건너뜁니다.

## 12. Argo CD 가드

Argo CD 3.x의 기본 추적 방식에서는 배포한 객체의 `argocd.argoproj.io/tracking-id` 어노테이션을 기준으로 Kubeast가 배지와 경고를 표시합니다. 라벨로 추적한다면 `gitops.argocd.instanceLabel`에 라벨 키(예: `app.kubernetes.io/instance`)를 지정하세요. Argo CD 자체를 대상 클러스터에 설치할 필요는 없습니다.

`mode: block`에서는 쓰기 전에 사용자 본인의 권한으로 대상을 읽습니다. 개별 객체는 `get`, AI 도구로 특정 종류의 객체를 모두 삭제할 때는 `list` 권한이 필요합니다. 객체를 변경할 권한이 있어도 필요한 읽기 권한이 없으면 쓰기 요청을 거부합니다.

- 검증: Argo CD 3.6.3 core 설치가 실제로 동기화한 Deployment(`scripts/kind-argocd.sh`, podinfo 차트 6.17.0)로 다음을 확인했습니다(e2e `argocd-real.spec.ts`).
  - 이 Deployment에 `<앱>:apps/Deployment:<NS>/<이름>` 어노테이션이 붙습니다.
  - Kubeast는 해당 객체의 삭제·롤백 요청을 409로 거부하고 감사 로그에 `k8s.gitops.refuse`를 기록합니다.
  - 드로어에 배지가 뜹니다.
  - `gitops_status`는 그 Application을 kubectl과 같은 내용으로 읽습니다.

## 13. Alertmanager 또는 Grafana 알림 (Alerts 받은편지함 · 알림 → AI 조사)

받은편지함과 조사는 Alertmanager나 Grafana 알림이 보내는 웹훅으로 시작합니다. Kubeast는 알림 엔진을 설치하지 않고, 알림 규칙도 만들지 않습니다.

- 보내는 곳: `POST <Kubeast 주소>/api/v1/alerts/webhook?cluster=<Kubeast 클러스터 ID>`
  - 클러스터 ID는 Admin → Clusters에 표시되는 ID입니다.
  - 클러스터마다 수신자(또는 `cluster` 값)를 따로 두세요.
- 인증: `Authorization: Bearer <kubeast-secrets의 ALERT_WEBHOOK_TOKEN>`. 토큰은 차트가 만들고 업그레이드할 때도 유지합니다.
  - `secrets.existingSecret`을 쓴다면 그 Secret에 직접 넣어야 합니다.
  - 이 토큰은 어느 클러스터로도 보낼 수 있습니다. 한 클러스터의 Alertmanager 설정을 읽을 수 있는 사람은 다른 클러스터의 알림도 보낼 수 있습니다.
  - 클러스터별 토큰도 사용할 수 있습니다. 이 토큰으로는 지정된 클러스터에만 알림을 보낼 수 있으며 공유 토큰을 알아낼 수 없습니다. `printf %s '<클러스터 ID>' | openssl dgst -sha256 -hmac '<ALERT_WEBHOOK_TOKEN>' -r | cut -d' ' -f1`
  - 기본값에서는 둘 다 받으므로 이미 설정한 수신자는 그대로 동작합니다. 수신자를 하나씩 클러스터 토큰으로 옮긴 뒤 `features.alertInvestigation.webhookClusterTokensOnly: true`를 켜면 공유 토큰을 거부합니다(401, 감사 `alert.webhook.refuse`, `after.reason: shared token refused`).
- 받은편지함: 받은 알림은 심각도나 상태(울리는 중·해결됨)와 관계없이 Alerts 메뉴에 1건당 1행으로 남습니다. 클러스터·fingerprint·`startsAt`이 같으면 같은 알림으로 봅니다.
  - 해결 소식도 받아야 하므로 `send_resolved: true`(웹훅 기본값)로 두세요.
  - Alertmanager는 울리는 알림의 `endsAt`을 웹훅으로 보내지 않습니다. 그래서 마지막으로 받은 뒤 `features.alertInvestigation.inbox.staleAfterHours`(기본 8 — `repeat_interval`의 2배) 동안 새 소식이 없으면 "상태 확인 안 됨"으로 표시합니다.
  - 대상 클러스터에 §14의 알림 저장소(`features.alertStore`)가 설정되어 있으면, 화면에 Alertmanager의 현재 상태(울리는 중·무음·억제·없음)도 함께 표시합니다.
- 조사 대상 알림: `status=firing`이고 `severity` 라벨이 `features.alertInvestigation.severities`(기본 critical·warning)에 있는 알림입니다.
  - Alertmanager는 `repeat_interval`(기본 4h)마다 알림을 다시 보내지만, 클러스터·fingerprint가 같은 알림은 `dedupeHours`(기본 24) 안에 다시 조사하지 않습니다.
  - resolved 알림은 조사하지 않고 받은편지함의 해결 표시에만 씁니다.
- `namespace` 라벨: 있으면 조사가 그 Namespace로 한정됩니다(토큰의 `ns`). 없으면 클러스터 전체를 읽습니다.
- Kubeast 쪽: 다음이 필요합니다.
  - `features.alertInvestigation.enabled: true`. `auth.impersonation.enabled`·`ai.enabled`도 켜져 있어야 하며, 꺼져 있으면 차트 렌더가 실패합니다.
  - 모델 하나(기본 모델 또는 `model`)
  - 대상 클러스터의 §1 조사 신원 RBAC

```yaml
# Alertmanager v0.35.1 — 수신자 예시 (토큰은 파일로)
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

- Grafana 알림: 웹훅 연락처(Contact point → Webhook)를 씁니다.
  - URL에는 위의 웹훅 주소를 지정하세요.
  - Authorization 헤더의 scheme은 `Bearer`, credentials에는 토큰을 넣습니다.
  - 알림 정책으로 클러스터마다 해당 연락처로 보내고, 규칙 레이블에 `severity`(필요하면 `namespace`도)를 넣으세요.
  - Grafana 13의 웹훅 본문(`version` "1")에도 Kubeast가 읽는 필드가 같은 이름으로 있어 그대로 받을 수 있습니다: `alerts[]`의 `status`·`labels`·`annotations`·`startsAt`·`fingerprint`, `externalURL`.
- 확인: Kubeast Alerts 메뉴에 알림이 표시되는지, Admin → Investigations에 조사가 등록됐는지 확인하세요.
  - 심각도 필터에서 제외된 알림에는 조사 기록이 생기지 않습니다.
  - 웹훅 응답 `{accepted, duplicate, filtered, skipped, capped, resolved, automatic_off, stored}`는 Alertmanager 로그에 남습니다.
  - 알림의 `generatorURL`과 메시지의 `externalURL`은 호스트가 있는 http·https 주소일 때만 저장합니다. 다른 값은 빈 값으로 저장하고, ai-service가 필드 이름과 scheme을 경고 로그에 남깁니다.
  - `max_alerts`는 두지 마세요(0 = 전부). Kubeast가 한 통의 알림을 전부 저장하고 새 조사는 한 통에 100개까지만 시작합니다. Alertmanager가 `max_alerts`로 자른 알림은 알림함에 오지 않습니다.
  - 개발용 전체 예시: [`deploy/kind/alertmanager.yaml`](../../deploy/kind/alertmanager.yaml)
  - Grafana 예시: `scripts/kind-grafana.sh`와 e2e `grafana.spec.ts`(연락처 시험으로 보낸 알림의 조사 확인)

## 14. 로그 저장소 (로그 검색)

Kubeast는 Loki 데이터를 읽기만 합니다. 읽는 경로는 `query_range`, `labels`, `label/<이름>/values`, `patterns`, `index/stats`입니다. AI의 `logs_query`는 메트릭 쿼리도 씁니다. 마지막 경로는 AI의 미리 좁히기 `anomaly_rank`가 로그를 검사하기 전에 읽고, `features.logSearch.queryMaxBytes`를 지정하면 `logs_query`도 읽습니다. AI의 `logs_query`는 네임스페이스 라벨 이름을 바꿔 `query_range`를 한 번 더 읽을 수 있고, 오류 낱말로 센 결과가 있으면 그 줄의 등급을 한 번 더 읽습니다.
모두 GET이므로 Grafana 데이터소스 프록시로도 읽을 수 있습니다. Loki와 수집기는 설치하지 않습니다.

패턴(`logs_patterns`)을 쓰려면 Loki에 `pattern_ingester: enabled: true`가 있어야 하며, 꺼져 있으면 이 도구만 "없음"을 반환합니다.
Loki가 반환하는 패턴은 최근 3시간 데이터 중 조회 구간에서 30줄 이상 나타난 패턴입니다.

미리 좁히기의 로그 검사(`anomaly_rank`):

- 먼저 `index/stats`로 대상 네임스페이스의 조회 구간과 직전 구간에 해당하는 스트림 용량을 확인합니다. 용량이 `features.anomalyRank.logMaxBytes`(10 GiB)를 넘거나 Loki가 이 API를 제공하지 않으면 두 검사 모두 실행하지 않았다고 표시합니다.
- `index/stats`의 줄 수가 0이어도 최근 로그가 있을 수 있습니다. Loki 색인에는 ingester가 보관 중이고 아직 flush하지 않은 로그가 빠집니다. 단일 프로세스 Loki(`-target=all`)는 ingester에 따로 조회하지 않습니다(Loki `pkg/loki/modules.go`의 `setupAsyncStore`).
  - 이때 `maxQueries`에 여유가 있으면 응답당 한 번만 별도 저장소 질의를 실행합니다. `query_range`로 같은 두 구간에서 로그 한 줄을 요청하고 여기에도 결과가 없으면 두 검사를 모두 생략했다고 표시합니다.
  - 남은 질의가 없으면 패턴과 줄 수를 그대로 조회합니다. 두 결과에서도 로그를 찾지 못하면 오류 줄 수 검사를 실행하지 않았다고 표시합니다.
- 오류 모양 검사는 같은 스트림의 `patterns`를 두 구간에 걸쳐 읽습니다. Loki의 `level`이 error·fatal·critical이거나, level이 없고 모양에 `error`·`exception`·`fatal`·`panic`이 있으면 오류 모양으로 칩니다. 앞 구간의 패턴이 Loki에 없으면(위의 최근 3시간) 못 함으로 적힙니다.
- 오류 줄 수 검사는 `sum by (<컨테이너 라벨>) (count_over_time({…} |~ "(?i)(error|exception|fatal|panic)" [<기간>]))`를 기간 길이를 step으로 한 번 돌립니다. Loki가 구간 질의의 점을 step의 배수에 두므로 물을 구간도 그 배수로 하고, `offset`으로 세는 자리를 기간의 경계로 되돌립니다. 스트림에 `features.logSearch.labels`의 컨테이너 라벨이 있어야 합니다.
- 직전 구간에 오류 로그가 없다는 이유만으로 새 오류로 판정하지 않습니다. Loki에 당시 로그가 남아 있는지 다음 근거로 확인합니다.
  - 다른 컨테이너의 오류 로그 또는 level과 관계없이 하나 이상의 패턴이 있습니다.
  - 두 근거가 없으면 `query_range`로 직전 구간의 로그 한 줄을 요청합니다. 이 조회는 `maxQueries`에 여유가 있을 때만 실행합니다. `features.callGraph`를 켜고 세 저장소가 모두 응답하면 13부터, 색인에 줄이 없으면 14부터 가능합니다.
  - 당시 로그를 확인했을 때만 해당 컨테이너의 오류를 새 오류로 분류합니다. 확인할 수 없으면 미확인으로 표시합니다.
- 워크로드를 지정하면 두 검사 모두 파드 라벨을 기준으로 해당 컨트롤러가 생성하는 이름과 일치하는 파드만 조회합니다.
  - Deployment는 `<이름>-<pod-template-hash>-<5글자>`, ReplicaSet·DaemonSet은 `<이름>-<5글자>`입니다.
  - Job은 ReplicaSet과 같은 형식 또는 `<이름>-<인덱스>-<5글자>`를 사용합니다. CronJob은 Job 이름 `<이름>-<예약 시각(분)>` 뒤에 같은 형식의 접미사가 붙습니다. Kubeast의 실행 버튼으로 시작했다면 Job 이름은 `<이름>-manual-<유닉스 초>`입니다.
  - StatefulSet은 `<이름>-<순번>`입니다. 긴 이름은 API 서버와 같은 방식으로 자릅니다. 따라서 이름 앞부분만 같은 다른 워크로드(`cart`와 `cart-api`)의 파드는 제외됩니다. 지표 검사도 `pod` 라벨에 같은 규칙을 적용합니다.
- 권한과 조회 범위는 로그 도구와 같습니다. 사용자는 `resource.pod.read`와 대상 네임스페이스의 `get pods/log` 권한이 있어야 합니다. 노드 셸 네임스페이스를 조회하려면 `resource.node.shell`도 필요합니다. 두 구간의 합은 `features.logSearch.maxRange` 이내여야 합니다. 응답 하나를 사용자별 횟수 제한에서 검색 한 번으로 계산하고 감사 로그에 `k8s.pod.logs.logql`을 한 번 기록합니다.

- 수집기: 대상 클러스터의 컨테이너 로그를 Loki로 보내는 수집기가 있어야 합니다.
  - 라벨 이름이 `features.logSearch.labels`와 맞아야 합니다. 기본값은 Loki가 OTLP로 받은 로그에 붙이는 `k8s_cluster_name`·`k8s_namespace_name`·`k8s_pod_name`·`k8s_container_name`입니다.
    - 수집기 구성: OpenTelemetry Collector `file_log` + `container` 파서 또는 `k8sattributes`, `otlp_http` → Loki `/otlp`
    - 0.162 이전 이름인 `filelog`·`otlphttp`도 경고와 함께 아직 동작합니다.
  - Promtail이나 Alloy의 Kubernetes 탐색 방식을 쓴다면 `namespace`·`pod`·`container`로 바꾸세요.
  - Promtail은 2026-03-02에 지원이 끝났고(EOL), Grafana는 대신 Alloy를 권합니다. Promtail 차트는 스트림에 클러스터 라벨을 붙이지 않습니다(아래 **클러스터 라벨** 참고).
  - Grafana `k8s-monitoring` 차트(4.6)는 기본값으로 `namespace`·`container`는 스트림 라벨로 두고 `pod`는 structured metadata로 씁니다. 스트림 셀렉터는 structured metadata를 읽지 못합니다. `features.logSearch.labels.podInMetadata: true`(기본 꺼짐)로 두면 Pod·워크로드 검색이 셀렉터 뒤에서 Pod를 맞춥니다 — `{…} | pod="…"`. 워크로드를 준 좁히기(`anomaly_rank`)의 로그 점검은 여전히 셀렉터 안에서 맞춥니다.
- 클러스터 라벨: Loki 하나에 여러 클러스터의 로그를 넣는다면 클러스터마다 다른 `k8s.cluster.name`(수집기의 resource 프로세서)을 붙이고, 그 값을 `features.logSearch.clusters`에 Kubeast 클러스터 ID와 짝지어 적으세요.
  - 여기에 적지 않은 클러스터에서는 검색을 쓸 수 없습니다.
- 클러스터별 저장소: 다른 Loki에 로그를 보내는 클러스터는 Admin → Clusters → 편집에서 주소·인증·테넌트·레이블 값을 지정하세요(주소 조건은 §3). 대시보드 모듈을 켠 설치에서는 Admin → Clusters → 저장소에서 신호마다 저장소를 더 추가하고, 고치고, 지우고, 기본으로 정하고, 로그 저장소의 연결을 확인할 수 있습니다. 클러스터별 설정이 `features.logSearch.url`보다 우선합니다.
  - 레이블 값이 없는 저장소에는 해당 클러스터의 로그만 있다고 간주합니다. 클러스터 레이블 값을 지정했을 때만 클러스터 매처를 추가합니다.
  - 여러 클러스터가 함께 쓰는 저장소에는 클러스터마다 레이블 값이나 테넌트가 있어야 합니다. 없으면 한 클러스터의 검색이 다른 클러스터의 로그 줄까지 읽습니다. 같은 주소와 테넌트를 다른 클러스터도 읽는 등록 로그 저장소에서 레이블 값이 없는 클러스터는 거절합니다: 저장은 400(저장소의 `cluster_value`, 클러스터의 `log_search_cluster_label`)이고, 이미 그렇게 저장된 읽기는 값을 넣을 때까지 409입니다. 로그 저장소의 Check 줄도 이유와 함께 빨갛게 바뀝니다.
  - 라벨 이름은 설치 전체의 값이거나, 수집기가 다른 이름을 쓰는 클러스터에서는 그 클러스터의 Admin → Clusters → Edit → Label names에 저장한 값입니다(클러스터 자체 저장소와 설치 저장소에 똑같이 적용됩니다). 클러스터의 설정을 읽을 수 없는 동안(데이터베이스나 kubeconfig Secret이 답하지 않을 때, 또는 kubeconfig로 클라이언트를 만들 수 없을 때로, 이때는 고칠 때까지 계속되며 원인은 k8s-service 로그에 남습니다)에는 그 클러스터의 로그 · 트레이스 · 프로파일 읽기가 설치의 이름으로 읽지 않고 503으로 답합니다. 저장한 지표 클러스터 레이블이 네임스페이스 레이블이면 쓰이지 않으며, Check 줄과 로그가 이를 알려 줍니다.
  - 아래 네트워크 정책에 저장소의 호스트와 포트도 추가하세요.
- API 서버 경유: 대상 클러스터 안에 있는 Loki Service는 주소 대신 `namespace/service:port[/path]`로 지정할 수 있습니다. API 서버가 TLS로 연결한다면 이름 앞에 `https:`를 붙이세요(예: `loki/https:loki-gateway:443`). 클러스터 하나에 적용하려면 Admin → Clusters → 편집의 **또는 클러스터 안 Service**(`PATCH`의 `log_search_service`), 저장소를 지정하지 않은 모든 클러스터에 적용하려면 `features.logSearch.service`를 사용하세요. 적용 순서는 클러스터 주소, 클러스터 Service, `features.logSearch.url`(클러스터가 이 설정에 지정된 경우), `features.logSearch.service`입니다.
  - Kubeast는 검색하는 사용자의 신원으로 클러스터 API 서버의 `/api/v1/namespaces/<namespace>/services/<[https:]service:port>/proxy<path>/loki/api/v1/…`를 읽으며 테넌트 헤더(`X-Scope-OrgID`)를 추가합니다. API 서버는 `Authorization` 헤더를 전달하지 않습니다. 인증이 필요한 Loki는 주소를 지정해야 하며 Service와 인증 정보를 함께 지정하면 설정이 거부됩니다.
  - 권한: `get pods/log`와 함께 Loki Namespace에서 이름이 `<service>:<port>`(TLS는 `https:<service>:<port>`)인 `services/proxy`의 `get` 권한이 필요합니다. `edit`·`cluster-admin`에는 이미 포함돼 있습니다. Read 그룹에 허용하려면 `viewerProxyServices`에 Service를 지정하고(`{namespace: loki, service: loki, port: 3100}`, TLS면 `https: true`) 대상 클러스터에 템플릿을 렌더해 적용하세요(§1). Namespace 범위 부여에는 이 바인딩이 없어 검색이 거부됩니다. Kubeast는 읽기 전에 클러스터에 권한을 확인하고 k8s-service 파드마다 최대 1분간 결과를 보관합니다. 확인: `kubectl auth can-i get services/loki:3100 --subresource=proxy -n loki --as=<user> --as-group=kubeast:viewer`.
  - 네트워크: API 서버가 Loki 파드의 포트에 닿아야 합니다. kind와 EKS VPC CNI는 닿습니다(EKS는 제어부 보안 그룹 → 파드 포트). 오버레이 CNI는 안 닿을 수 있고, Loki Namespace의 NetworkPolicy가 API 서버를 막으면 읽기마다 시간이 다 됩니다. k8s-service는 API 서버에만 닿으므로 `features.logSearch.egressCIDRs`는 필요 없습니다. `features.clusterStoreAllowedHosts`(§3)는 걸리지 않습니다. API 서버는 그 Service의 파드로만 보냅니다.
  - 동시 요청: API 서버는 이 조회를 장시간 요청으로 처리하므로 자체 요청 수 제한과 60초 시간 제한을 적용하지 않습니다. 대신 Kubeast가 동시 요청을 제한합니다. 클러스터 저장소 하나에 k8s-service 파드 하나가 보내는 조회는 최대 `features.logSearch.proxy.concurrency`개(8)입니다. 클러스터 전체 한도는 이 값에 k8s-service 파드 수를 곱한 수입니다.
    - `features.logSearch.proxy.queueSeconds`(10초)는 저장소 Service 접근 확인과 자리 대기를 합친 시간입니다. 그 안에 확인이 끝나지 않거나 조회를 시작할 수 없으면 `Retry-After` 헤더와 함께 503("this cluster's log store is busy: …")을 반환합니다. AI 로그 도구에는 `busy`로 표시됩니다. `features.logSearch.timeout`은 대기를 마치고 자리를 확보한 시점부터 계산합니다.
    - 편집 창의 연결 확인은 기다리지 않습니다. 자리가 없으면 저장소에 요청을 보내지 않고 `available: false`, `busy: true`를 반환합니다.
  - Loki의 `limits_config.query_timeout`은 `features.logSearch.timeout`보다 조금 길게 지정하세요(기본 15초면 30초). 이 시간을 넘긴 응답을 기다리는 호출자는 없습니다.
  - 대상 클러스터의 감사 로그에는 읽기 요청마다 사용자 이름과 요청 경로가 기록됩니다. 요청 경로에는 질의와 검색어가 포함됩니다.
  - 확인: `kubectl get --raw "/api/v1/namespaces/loki/services/loki:3100/proxy/loki/api/v1/labels"`.
- 권한: 사용자 신원으로 `get pods/log` 권한을 확인합니다. 범위는 그 Namespace이고, 전체 검색이면 클러스터 전체입니다.
  - 이 권한은 `view`·`edit`에 들어 있으므로 §1의 Read·Write 그룹이면 충분합니다.
  - Namespace 범위로 부여했다면 그 Namespace에 바인딩이 있어야 합니다.
  - k8s-service는 위 화면과 같은 SelfSubjectAccessReview로 권한을 확인하고 사용자별 결과를 파드마다 최대 1분간 보관합니다. 바인딩을 삭제하면 RBAC watch가 따라잡은 곳에서는 즉시, 그렇지 않거나 RBAC 객체 밖에서 준 권한이면 1분 안에 로그 읽기가 차단됩니다.
- 네트워크: k8s-service에서 Loki로 연결할 수 있어야 합니다. `networkPolicy`가 켜져 있고 포트가 443이 아니면 `features.logSearch.egressCIDRs`에 추가하세요.
- Grafana를 거쳐: §3과 같은 방식입니다.
  - 주소: `https://<Grafana>/api/datasources/proxy/uid/<Loki 데이터소스 UID>`
  - 인증: 서비스 계정 토큰
  - 테넌트 필드는 비워 두세요. Grafana가 데이터소스에 설정된 `X-Scope-OrgID`를 추가하므로 Kubeast는 테넌트가 비어 있으면 헤더를 보내지 않습니다.
- AI 트레이스 읽기(`features.traceStore`를 쓸 때): Kubeast는 Tempo의 다음 경로를 읽기만 합니다. 모두 GET이므로 Grafana 데이터소스 프록시로도 읽을 수 있습니다.
  - `/api/search`·`/api/v2/traces/<id>`·`/api/v2/search/tags`·`/api/v2/search/tag/<t>/values`·`/api/metrics/query_range`
  - 검색 답은 저장소가 먼저 준 트레이스입니다. Tempo·Jaeger·VictoriaTraces 모두 Kubeast가 묻는 방식으로는 최신을 약속하지 않아서, 답이 한도만큼 차면 더 새 것이 빠졌을 수 있습니다.
  - 스팬의 **리소스 속성**에 클러스터 값(`k8s.cluster.name` — 수집기의 resource 프로세서)과 네임스페이스(`k8s.namespace.name` — `k8sattributes`)가 있어야 클러스터와 Namespace별로 거를 수 있습니다(값 = `features.traceStore.clusters`). 스팬이 다른 이름으로 가졌다면 그 클러스터의 Edit → Label names → Traces에 저장합니다. 그 클러스터의 설정을 읽을 수 없는 동안에는 트레이스 읽기가 설치의 이름으로 읽지 않고 503으로 답합니다(자세한 것은 위 로그 검색 항목).
  - TraceQL 지표(`traces_metrics`)는 Tempo 3.x에서 기본으로 제공됩니다. 2.x에서는 metrics-generator `local-blocks`가 필요합니다.
  - 지표에서는 Tempo `query_frontend.query_end_cutoff`(기본 30초)와 step만큼 최근 구간이 빠집니다. 이 값은 `/status/config`에서 확인할 수 있습니다.
  - 읽기 권한은 로그 검색과 같이 사용자 신원의 `get pods/log`입니다.
  - 미리 좁히기의 트레이스 검사(`anomaly_rank`)는 기간과 그 앞 구간에 TraceQL 지표 질의 셋을 돌립니다: `{ kind = server } | count_over_time()`, 같은 질의에 `status = error`, `quantile_over_time(duration, .9)` — 모두 `by (resource.service.name)`.
    스팬에 span kind와 `service.name`이, 워크로드를 주면 리소스에 `k8s.pod.name`(위 로그 검사와 같은 파드 이름)이 있어야 합니다.
    step은 두 조회 구간을 각각 정분 경계에 맞춰 4~120개 간격으로 나눕니다. 구간 경계에 걸치는 간격은 조회에서 제외합니다.
    TraceQL 지표가 없거나 두 구간의 합이 `features.traceStore.maxRange`를 초과하면 검사를 실행하지 않았다고 표시합니다. 응답마다 감사 로그에 `k8s.traces.query`가 한 번 기록됩니다.
  - **Jaeger**(`features.traceStore.backend: jaeger`, 기본 끔, Jaeger 1.57에서만 시험함): Kubeast는 Jaeger query의 `/api/v3/*`(api_v3, HTTP JSON 질의, GET)를 `features.traceStore.url`에서 읽거나, `features.traceStore.jaeger.services`를 쓰면 각 클러스터의 API 서버를 거쳐 읽습니다. 이때 사용자에게 나열된 각 Service의 `services/proxy` `get` 권한이 있어야 하며 읽기 전에 확인합니다.
    URL이나 클러스터 자기 Service로 읽을 때 스팬에는 Tempo와 같이 클러스터 속성이 있어야 합니다. TraceQL 지표와 속성 값은 제공하지 않으며, anomaly 순위의 트레이스 검사는 돌지 않음으로 표시됩니다.
    URL로 읽거나 클러스터 자기 Service로 읽으면 서비스 이름 목록은 제공하지 않습니다. Jaeger의 목록에는 클러스터가 없기 때문입니다.
    검색은 저장소에 `min(features.traceStore.maxTraces, 20)`개를 요청하고, 그 수에 닿으면 답에 그렇다고 적습니다. `features.traceStore.jaeger.services`에 나열한 Service에는 그 클러스터의 스팬만 있어야 합니다(서비스 목록은 클러스터로 한정되지 않습니다).
  - **VictoriaTraces**(`features.traceStore.backend: victoriatraces` 또는 클러스터의 `victoriatraces+` 값, 알파, v0.13.0에서만 시험함): Kubeast는 VictoriaTraces의 Tempo 호환 API(VictoriaTraces에서는 실험 기능)로 읽습니다. Tempo와 같은 GET 경로 다섯 개를 `/select/tempo` 아래에서 읽습니다. 바탕 주소(`http://victoria-traces:10428`)를 적으면 경로는 붙습니다.
    VictoriaTraces는 `victoriatraces+`로 등록합니다. `tempo+…/select/tempo`로 등록하면 VictoriaTraces 전용 검사(`||` 거절 · 검색 답을 범위에 대조)가 꺼집니다.
    테넌트는 `AccountID` 또는 `AccountID:ProjectID`(숫자, 4294967295 이하)이고 `AccountID` · `ProjectID` 머리글로 보내며 `X-Scope-OrgID`는 보내지 않습니다. VictoriaTraces는 테넌트별 권한 검사를 하지 않으므로 테넌트는 울타리가 아니고, 울타리는 TraceQL 질의 안의 클러스터 · 네임스페이스 거름입니다.
    `||`가 든 TraceQL 질의는 저장소에 보내지 않고 400으로 거절합니다(v0.13.0은 `||` 결과가 틀립니다). 조건마다 검색을 따로 하세요. 그래서 여러 네임스페이스로 제한된 사람의 지표 질의는 거절합니다. 그 범위에는 `||`가 필요하고, 숫자는 받은 뒤에 네임스페이스로 거를 수 없습니다. 저장소가 어떤 TraceQL 함수를 받는지는 저장소에 달렸고, 저장소가 거절한 지표 질의는 미리 좁히기의 트레이스 검사에서 저장소의 글과 함께 못 함으로 적힙니다.
    스팬에는 Tempo와 같이 클러스터와 네임스페이스가 리소스 속성으로 있어야 합니다. 검색 답은 다시 확인합니다: 클러스터나 네임스페이스 속성이 요청한 값과 다른 스팬은 버리고 숨김으로 셉니다.
- AI 알림 읽기(`features.alertStore`를 쓸 때): Kubeast는 알림 저장소의 `/api/v2/alerts`(매처 `filter`)와 `/api/v2/silences`를 GET으로 읽습니다.
  - 무음 쓰기를 켜면 아래 항목의 요청이 더해집니다.
  - 읽을 수 있는 저장소는 다음과 같습니다.
    - Alertmanager API v2
    - Grafana 데이터소스 프록시를 거치는 Alertmanager
    - Grafana 알림의 Alertmanager 호환 API(`/api/alertmanager/grafana/api/v2/…`). Grafana 13.2.4와 13.3.0에서 Viewer로 200 응답을 확인했고, `…/status`는 Viewer에게 403이라 쓰지 않습니다.
  - 여러 클러스터가 함께 쓰는 저장소라면, 알림마다 **클러스터 레이블**(기본 `cluster` — Prometheus `external_labels` 또는 Grafana 알림 규칙 레이블)이 있어야 그 클러스터의 알림만 골라낼 수 있습니다(값 = `features.alertStore.clusters`).
  - 확인: `curl -G <url>/api/v2/alerts --data-urlencode 'filter=cluster="<값>"'`.
- 클러스터마다 트레이스 저장소, 알림 저장소는 설치 하나: 클러스터는 Admin → Clusters → 편집 → 트레이스 저장소에서 자기 트레이스 저장소를 정할 수 있습니다. 종류(Tempo · Jaeger · VictoriaTraces), URL 또는 Service(`<네임스페이스>/[https:]<서비스>:<포트>[/경로]`, 클러스터의 API 서버를 거쳐 사용자로 읽으며 `services/proxy` `get` 필요), 인증(URL만), 테넌트, 클러스터 값(필수)입니다. 값은 종류를 앞머리(`tempo+` · `jaeger+` · `victoriatraces+`)로 붙여 저장되며 앞머리는 꼭 있어야 합니다. 이 칸이 모두 빈 클러스터는 `clusters`에 든 경우 `features.traceStore`를 읽고, 자기 저장소가 있으면 그것만 읽습니다. `features.traceStore.url`은 그런 클러스터들이 공유하는 주소 하나입니다. 알림 주소(`features.alertStore.url`)는 모든 등록 클러스터가 공유하는 하나이며 클러스터별 알림 저장소는 지정할 수 없습니다. 다른 저장소로 알림이 가는 클러스터는 알림에 클러스터 값을 붙여 이 저장소로 보내고 해당 클러스터를 `clusters`에 등록해야 AI 알림 조회를 쓸 수 있습니다.
- 무음 쓰기(`features.alertStore.silences: true`를 쓸 때): `resource.alert.silence` 권한이 있는 사람이 Alerts 화면에서 무음을 만들거나 끝내면 Kubeast가 다음 요청을 보냅니다.
  - 만들 때: `POST /api/v2/silences`
  - 끝낼 때: `DELETE /api/v2/silence/<id>`
  - 대상: Alertmanager API v2 · Grafana 데이터소스 프록시 · Grafana 알림의 호환 API
  - 저장소 인증 정보에 무음 쓰기 권한이 있어야 합니다. Grafana라면 Editor 이상의 서비스 계정이 필요하며, Viewer로는 403을 받고 화면에 "저장소가 쓰기를 거부"가 표시됩니다.
  - 모든 무음에 `<clusterLabel>="<값>"` 조건이 붙으므로 그 클러스터의 알림만 멈추며, 기간은 최대 `silenceMaxHours`(168)입니다.
- 트레이스 링크(`features.tracing`을 쓸 때): 로그 줄의 trace ID는 Loki 라벨에서 먼저 찾습니다.
  - 앱이 OTLP로 로그를 보내면 Loki가 trace ID를 구조화 메타데이터 `trace_id`로 줄과 함께 돌려주므로(Loki 3.x, 10-14 kind 실측) 따로 할 일이 없습니다.
  - 위 예시처럼 컨테이너 로그를 파일에서 읽는 수집기는 trace ID를 알 수 없으므로, 줄 내용(`trace_id=…` 등)에서 찾습니다.
    - 앱이 로그 문장에 trace ID를 쓰거나, 수집기에서 JSON 줄을 파싱해 값을 trace 필드로 옮기면 됩니다.
  - 트레이스 저장소(Jaeger·Tempo)는 브라우저가 링크로 여는 곳이므로 Kubeast와 직접 통신하지 않습니다.

```yaml
# OpenTelemetry Collector contrib 0.166.0 — 노드의 컨테이너 로그를 Loki로 (DaemonSet, /var/log/pods 읽기 전용 마운트)
receivers:
  file_log:
    include: [/var/log/pods/*/*/*.log]
    include_file_path: true
    operators:
      - type: container          # 경로에서 k8s.namespace.name·k8s.pod.name·k8s.container.name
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

- 확인: Loki의 `/loki/api/v1/label/k8s_cluster_name/values`에 그 값이 보이는지, Kubeast에서 그 클러스터의 Pod 로그를 검색했을 때 줄이 나오는지 봅니다.
  - 개발용 전체 예시: `scripts/kind-logsearch.sh`(`deploy/kind/logsearch-*.yaml`)

### VictoriaLogs (Stage: alpha)

`features.logSearch.backend: victorialogs`로 Loki 대신 VictoriaLogs를 읽습니다.
기본은 꺼짐(기본값 `loki`)이고, 이 값은 설치의 종류를 정합니다. 클러스터 자체 저장소 값에 앞머리(아래)가 없으면 전처럼 그 종류를 읽습니다.
클러스터가 자기 저장소에 다른 종류를 적을 수 있으므로, 한 설치가 어떤 클러스터는 Loki로, 어떤 클러스터는 VictoriaLogs로 읽을 수 있습니다.
지원 하한은 v1.55.0입니다.

- 클러스터마다 종류 고르기: 관리 → 클러스터 → 편집에서 주소와 Service 옆의 **저장소 종류**가 "설치 기본값(Loki 또는 VictoriaLogs)", "Loki", "VictoriaLogs"입니다. 값 앞머리 `loki+` 또는 `victorialogs+`로 저장됩니다.
  - 주소: `victorialogs+https://vl.example.com`, `loki+https://loki.example.com`(`log_search_url`).
  - Service: `victorialogs+victorialogs/https:vl-server:9428`, `loki+loki/loki:3100`(`log_search_service`).
  - 앞머리는 소문자 `loki+` 또는 `victorialogs+` 정확히 둘뿐이고, 그 뒤 글은 앞머리 없는 값이 통과하는 검사를 그대로 통과해야 합니다. 앞머리 뒤가 비었거나 앞머리가 두 번이면 거절합니다. 편집 창은 앞머리를 뗀 값과 옆의 고르기 칸을 보입니다.
  - 앞머리 없는 값은 설치의 종류(`features.logSearch.backend`)입니다. 지금 저장된 값에는 앞머리가 없으므로 이주는 없고, 앞머리를 쓰지 않는 설치는 읽기 · 요청 · 답이 전과 같습니다.
  - 앞머리는 쓰이는 값에서 셉니다. 클러스터의 주소, 없으면 그 Service, 없으면 설치 자체 값(`features.logSearch.url`, `features.logSearch.service`)이며, 설치 자체 값은 `features.logSearch.backend`의 종류를 따르고 앞머리를 달 수 없습니다.
  - 칸의 뜻은 설치가 아니라 그 클러스터 저장소의 종류를 따릅니다. VictoriaLogs 클러스터의 테넌트는 `AccountID` 또는 `AccountID:ProjectID`이고 Loki 클러스터의 테넌트는 테넌트 이름입니다. 클러스터를 검색하는 레이블 이름은 VictoriaLogs면 점 든 OpenTelemetry 이름, Loki면 `k8s_cluster_name`, `k8s_namespace_name`, `k8s_pod_name`, `k8s_container_name`, `service_name`이고, `features.logSearch.labels`는 설치 자체 종류의 이름일 뿐입니다(다른 종류의 이름은 기본값입니다. 그 종류로 다른 이름을 보내는 수집기의 클러스터는 Edit → Label names → Logs에 그 종류와 함께 저장합니다). `queryMaxBytes`는 저장소가 Loki인 클러스터에만 묻습니다. 주소 · Service · 테넌트 저장은 저장 뒤의 값 종류로 검사하므로, 클러스터를 `loki+`로 바꾸면서 `12:34` 같은 테넌트가 남아 있으면 테넌트를 바꾸기 전까지 거절됩니다.
  - 직접 쓴 질의는 그 클러스터 저장소의 언어입니다. 검색 화면의 질의 칸은 고른 클러스터에 따라 LogQL 또는 LogsQL이라 적고, 다른 언어 질의는 저장소가 오류로 답합니다. 두 언어는 서로 번역하지 않으며, 여러 클러스터를 한 번에 읽는 검색은 없습니다.
  - 종류를 바꾸면 다음 검색부터 읽고, 화면과 AI 도구 설명은 1분 안팎에 따라옵니다.

- 수집기: 컨테이너 로그를 OTLP HTTP로 `/insert/opentelemetry/v1/logs`(또는 `/insert/jsonline`)에 보냅니다.
  - 레이블 이름은 VictoriaLogs가 그대로 두는 점 든 OpenTelemetry 이름입니다: `k8s.cluster.name`, `k8s.namespace.name`, `k8s.pod.name`, `k8s.container.name`, `service.name`. `features.logSearch.labels`를 이 이름으로 맞춥니다.
  - 클러스터와 네임스페이스 칸은 스트림 칸이어야 합니다. OTLP로 받으면 리소스 속성이 모두 스트림 칸이 됩니다. `/insert/jsonline`이면 `_stream_fields`에 적습니다.
  - 스트림 칸이 아니면 범위 거름이 아무것도 찾지 못해 읽기가 비어 나오고, 로그 검색 상태의 `missing_fields`에 그 칸이 나옵니다.
  - 파드 칸은 스트림 칸이 아니어도 됩니다(`/insert/jsonline`에서 `_stream_fields`에 넣지 않았을 때): `features.logSearch.labels.podInMetadata`를 켜거나 그 클러스터의 Edit → Label names → Logs에서 Pod in structured metadata를 켜면 파드·워크로드 검색이 스트림 거름 뒤에서 칸 거름(`"k8s.pod.name":="…"`)으로 찾으므로 스트림 칸이든 아니든 찾습니다. 끄면 스트림 거름에 들어가므로 스트림 칸이어야 합니다.
- 테넌트: `features.logSearch.tenant` 또는 클러스터 자체 값은 `AccountID` 또는 `AccountID:ProjectID`이고, 숫자(4294967295까지)입니다. 비우면 `0:0`을 읽습니다.
- 인증: VictoriaLogs에는 자체 인증이 없습니다. vmauth 같은 앞단 프록시를 두고, 그 머리글(Basic 또는 Bearer)을 `features.logSearch.auth`로 Kubeast에 줍니다.
- 읽기: `/select/logsql/query`, `stats_query_range`, `field_names`, `field_values`, `hits`를 읽고, 모두 범위를 `extra_stream_filters`로 겁니다. 하위 질의에도 걸립니다. 클러스터 하나만 담은 저장소의 상태 확인에는 범위가 없어 `extra_stream_filters`를 보내지 않습니다. 직접 쓴 질의에 `options(`가 있으면 거절합니다.
- `features.logSearch.queryMaxBytes`는 VictoriaLogs에서 효과가 없습니다. 물어볼 색인 크기가 없습니다.
- AI의 로그 도구와 이상 신호의 로그 확인도 읽습니다. 오류 줄 수는 정확한 창으로 셉니다. 패턴에는 수준이 없고 30줄 문턱도 없습니다.
- 개발용 예시: `scripts/kind-victorialogs.sh`(`deploy/victorialogs/`), `scripts/kind-logsearch.sh` 위에 더합니다.

## 15. Kubeast가 설치되는 클러스터

| 항목 | 조건 |
| --- | --- |
| Kubernetes 버전 | API 서버가 파드의 `preStop` `sleep`을 거절할 자리에서는 Helm이 아무것도 바꾸기 전에 차트가 렌더에서 멈춥니다(아래 파드 종료): 1.30 아래에서는 `podShutdown.preStopSeconds`가 0보다 크거나, 게이트웨이의 기다림(`gateway.preStopSeconds`, 또는 파드 IP로 보내는 AWS Application Load Balancer 뒤에서 25로 올린 `podShutdown.preStopSeconds`)이 0보다 크거나, `streams.enabled`가 켜져 있을 때, 1.33 아래에서는 `streams.enabled`와 `streams.preStopSeconds: 0`을 같이 둘 때입니다. `helm install`과 `helm upgrade`는 클러스터의 버전을 봅니다. `helm template`은 `--show-only`를 써도(`scripts/render-target-rbac.sh`) `--kube-version`을, 없으면 Helm 자체 기본값을 봅니다. Helm 4.0.0의 기본값은 v1.20.0, Helm 3.14 이하는 1.29 이하이므로 거기서는 클러스터의 버전을 넘깁니다 |
| 사용자 네임스페이스 | `podSecurity.hostUsers: false`(기본)를 쓰려면 Kubernetes 1.33 이상과 이를 지원하는 노드 커널(6.3 이상)이 필요합니다. 조건이 맞지 않으면 `true`. EC2 인스턴스처럼 DMI 표가 있는 호스트의 kind에서는 kind 노드 진입점이 `/kind/product_name`과 `/kind/product_uuid`를 `/sys/devices/virtual/dmi/id/product_name`·`product_uuid` 위에 묶고, 그 sysfs 위에 파일이 덮여 있는 동안 커널은 사용자 네임스페이스 안의 파드에 자기 sysfs를 주지 않습니다. 그래서 1.33과 6.3을 채워도 그 값으로 도는 차트의 파드가 `error mounting "sysfs" to rootfs at "/sys": … operation not permitted`로 ContainerCreating에 머뭅니다. 노드가 뜬 뒤, 그리고 노드가 다시 뜰 때마다 노드마다 두 파일을 umount하거나(`docker exec <노드> umount /sys/devices/virtual/dmi/id/product_name /sys/devices/virtual/dmi/id/product_uuid`, 그러면 노드는 호스트의 값을 읽습니다) `true`로 둡니다 |
| 파드 종료 | Kubernetes 1.30 이상: 차트의 Service 뒤 파드는(번들 PostgreSQL과 Redis는 빼고) 기본 `preStop` `sleep` 동작(1.30 베타·기본 켜짐, 1.34 GA)으로 SIGTERM 전에 `podShutdown.preStopSeconds`(5초) 기다리므로, 롤링 업데이트 중 Service를 거쳐 떠나는 파드로 새 연결이 가지 않습니다. 파드 IP로 보내는 로드 밸런서는 그 기다림이 끝난 뒤에도 몇 초 더 떠나는 파드로 새 요청을 보낼 수 있으므로, 그런 로드 밸런서 뒤에서는 게이트웨이의 기다림(`gateway.preStopSeconds`, 없으면 `podShutdown.preStopSeconds`)을 로드 밸런서가 그 파드에 새 요청을 그만 보낼 때까지보다 길게 둡니다(파드 IP로 보내는 AWS Application Load Balancer 뒤에서는 차트가 게이트웨이에 25초, 대상 그룹 등록 해제 지연 20초를 스스로 줍니다. 0.7.8에서 손으로 넣던 `podShutdown.preStopSeconds: 25`와 지연은 그대로 두어도 됩니다: [여러 대로 띄우기](high-availability.md#시작하기-전에), [0.7.7에서 0.7.8로 업그레이드](upgrade-0.7.8.md#3-바꿔야-하는-값)). `0`이면 기다리지 않습니다. `gateway.preStopSeconds`를 0보다 크게 두면 `podShutdown.preStopSeconds`와 상관없이 게이트웨이에 같은 `sleep`이 들어가므로 이것도 Kubernetes 1.30 이상이 필요합니다. `streams.enabled`를 켜면 `k8s-service-stream`은 `podShutdown.preStopSeconds`와 상관없이 같은 방식으로 `streams.preStopSeconds`(10초)를 기다리므로 Kubernetes 1.30 이상이 필요하고, 1.33 아래에서는 `streams.preStopSeconds`를 1 이상으로 둡니다(Kubernetes는 1.33부터 `sleep` 0을 받습니다) |
| 저장소 | 내장 PostgreSQL을 쓰면 PVC — 기본 StorageClass 또는 `postgresql.storageClassName` |
| 노출 | NodePort(기본)·LoadBalancer, 또는 Ingress 컨트롤러(`ingress.enabled`) |
| 앞단 프록시·로드 밸런서 | 유휴 시간 제한 30초 초과(AWS ALB 기본값은 60초). 조용한 동안 실시간 목록·터미널·노드 셸·로그 실시간 보기·AI 답은 25초마다, Helm 릴리스 스트림은 30초마다 무언가를 보내므로(WebSocket 핑, SSE 주석 줄) 열린 채 유지됩니다. 게이트웨이 자체는 이들에 600~3 600초를 주고, 실시간 목록의 소켓에는 핑 세 번인 75초를 줍니다. 핑이 오지 않는 연결은 닫히고 화면이 다시 연결합니다. k8s-service가 실시간 목록 소켓에 프레임을 처음과 10초마다 보내므로, 화면은 30초 동안(그 프레임 세 번, 연 뒤 첫 프레임은 10초 안) 아무 프레임도 오지 않은 소켓과 20초 안에 열리지 않은 소켓을 두고 새로 엽니다 |
| NetworkPolicy | `networkPolicy.enabled`(기본 켬)는 NetworkPolicy를 지원하는 CNI(Calico·Cilium·EKS VPC CNI 네트워크 정책)에서만 효과가 있습니다 |
| 클러스터 안 Service로 나가는 연결 | 규칙의 주소를 Service의 ClusterIP와 맞춰 볼지 그 뒤의 파드와 맞춰 볼지는 Kubernetes가 CNI에 맡깁니다. EKS VPC CNI 네트워크 정책은 ClusterIP로(kube-proxy가 주소를 바꾸기 전에) 판단하므로, 파드 주소 범위를 열면 파드 IP로는 닿지만 Service 주소나 그 DNS 이름으로는 닿지 않습니다. 클러스터 안의 모델·LLM 게이트웨이(`networkPolicy.allowExternalEgressCIDRs`), 로그·트레이스·메트릭·알림 저장소(`features.*.egressCIDRs`), 녹화 저장소(`sessionRecording.egress`), OIDC 발급자(`auth.oidc.egress`), 감사 싱크(`audit.sinkEgress`)에 Service로 닿는다면 그 Service의 ClusterIP(`kubectl get svc <이름> -n <네임스페이스> -o jsonpath='{.spec.clusterIP}'`)나 클러스터의 서비스 주소 범위를 Service 포트와 함께 적으세요. 규칙을 그대로 적는 항목에서는 Service 자신의 `spec.selector`와 같은 라벨의 `podSelector`도 됩니다. 클러스터의 Service로 닿는 외부 데이터베이스(`postgresql.enabled: false`)는 추가 설정이 필요 없습니다. 서비스마다 데이터베이스 규칙이 `postgresql.externalPort`로 모든 주소를 열고, ai-service의 정책은 같은 포트를 사설 주소 범위와 `networkPolicy.allowExternalEgressCIDRs`의 각 범위에도 명시합니다. ai-service의 다른 규칙이 그 범위들을 적고, EKS VPC CNI 네트워크 정책은 주소와 일치하는 가장 긴 접두사의 범위만 적용하는 것으로 관찰됐기 때문입니다(모든 주소 규칙만 있을 때 ai-service만 다른 네임스페이스의 PostgreSQL Service에 닿지 못했습니다) |
| 콘솔 메트릭 수집 | `metrics.serviceMonitor`·`metrics.prometheusRule`을 켜려면 prometheus-operator CRD가 필요합니다([metrics.md](metrics.md)) |
| EKS 외부 클러스터·S3 | IRSA 롤(`aws.irsaRoleArn` 등) |
| 사설 CA·TLS를 가로채는 프록시 | `customCAs`에 적은 Secret·ConfigMap이 릴리스 네임스페이스에 먼저 있어야 합니다. 없으면 새 파드가 볼륨을 기다리느라 뜨지 않으며, 이전 파드는 계속 응답합니다 |

### AI 서비스가 밖으로 여는 연결

기본 설정에서 ai-service는 공인 주소 어디로든 443(모델 공급자), tool-server는 어느 주소로든 443과 6443(등록한 클러스터의 API 서버)으로 연결할 수 있습니다. `networkPolicy.aiEgress.allowListOnly: true`(기본 꺼짐)를 켜면 둘 다 적은 주소로만 나갑니다. 이렇게 설정하면 모델이 클러스터에서 어떤 글을 읽더라도 두 서비스는 목록 밖의 주소에 연결할 수 없습니다.

- ai-service: `networkPolicy.allowExternalEgressCIDRs`에 모델 공급자·게이트웨이 주소를 지정하세요. Anthropic은 Claude API의 고정 대역을 공개합니다(`160.79.104.0/23`, `153.61.224.0/22`, IPv6 `2607:6bc0::/48` — platform.claude.com "IP addresses"). Claude Code(공급자 `claude-code`)는 ai-service 컨테이너 안에서 같은 정책을 받고, 이 API에만 연결합니다(`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`). Claude Code의 "Network access requirements"에 따르면 남는 곳은 `api.anthropic.com`입니다. 브라우저 로그인의 호스트(`claude.ai`, 토큰 교환·갱신의 `platform.claude.com`)는 1년짜리 setup-token으로는 연결하지 않고, 원격 측정 · 오류 보고 호스트 · 기능 플래그 · 자동 업데이트는 그 변수가 끕니다. 막는 네트워크 플러그인이 있는 클러스터에서는 아직 돌려 보지 않았습니다. 스위치를 켠 채 구독의 Admin → AI Models Test, 그리고 목록에서 Anthropic 대역을 뺀 뒤 같은 Test가 공급자 무응답으로 실패하는지 볼 차례입니다. NetworkPolicy는 주소를 기준으로 적용하므로 고정 대역을 공개하지 않는 공급자라면 직접 운영하는 프록시·게이트웨이를 거치게 하고 해당 주소를 지정하세요.
- tool-server: 등록한 모든 클러스터의 API 서버를 `networkPolicy.aiEgress.clusterAPIs`와 `networkPolicy.apiserverCIDR`에 지정하세요. 전자에서 CIDR만 주면 포트 443·6443을, `{cidr, port}`로 주면 지정한 포트를 사용합니다. AI의 kubectl도 tool-server에서 실행되므로 설치 클러스터의 API 서버를 포함하세요(`kubectl get endpoints kubernetes -n default`).
- EKS: API 서버 주소는 바뀝니다(공개 엔드포인트 IP가 옮겨 가고, 비공개 엔드포인트의 네트워크 인터페이스는 업그레이드 때 바뀜). 그래서 비공개 엔드포인트가 있는 VPC·서브넷 CIDR을 적고, /32로 적지 않습니다. 공개 엔드포인트만 있는 클러스터는 적을 고정 대역이 없습니다. 비공개 엔드포인트를 켜서 VPC로 닿게 하거나, 스위치를 끈 채 둡니다.
- IRSA를 쓰는 EKS(`aws.irsaRoleArn`, 또는 tool-server ServiceAccount의 `eks.amazonaws.com/role-arn` 주석): tool-server의 `aws-iam-authenticator`가 자격과 대상 롤을 받으려고 STS를 부릅니다. STS VPC 인터페이스 엔드포인트(`com.amazonaws.<region>.sts`, 비공개 DNS 켬, 리전 STS)를 만들고 그 서브넷을 `networkPolicy.aiEgress.stsEndpoints`에 적습니다(`{cidr, port: 443}`, CIDR만 적으면 443). 롤을 S3(세션 기록, 감사 싱크)에만 쓰고 EKS 클러스터를 등록하지 않는 설치는 `aws.irsaRoleArn`(tool-server에도 붙음) 대신 `serviceAccounts.k8sService.annotations`·`serviceAccounts.authService.annotations`로 그 서비스에만 롤을 줍니다. 그러면 STS 항목을 묻지 않습니다. 차트는 어떤 클러스터가 등록될지 모르므로, tool-server에 롤이 있으면 늘 이 항목을 묻습니다.
- 스위치를 켜면 차트는 다음 조건을 검사합니다. 하나라도 해당하면 이유를 표시하고 렌더를 중단합니다.
  - `networkPolicy.enabled`가 꺼져 있습니다.
  - 두 목록 중 하나가 비어 있습니다.
  - tool-server에 IRSA 롤이 있지만 `stsEndpoints`가 비어 있습니다. 롤은 `aws.irsaRoleArn` 또는 `serviceAccounts.toolServer.annotations`의 role-arn 주석으로 확인합니다.
- 목록이 바꾸지 않는 것: DNS·데이터베이스·콘솔 자체 서비스는 전처럼 열려 있습니다. 외부 데이터베이스(`postgresql.enabled: false`)면 ai-service를 포함한 모든 데이터베이스 클라이언트가 데이터베이스 포트로는 어느 주소로든 나갑니다.

목록에서 주소가 빠졌을 때의 동작은 대상에 따라 다릅니다.

- 모델 공급자가 빠지면 두 채팅 모두 공급자 오류("응답하지 않음")로 끝납니다. Admin → AI Models의 Test와 알림 조사도 같은 이유로 실패합니다.
- 클러스터 API 서버가 빠지면 해당 클러스터의 AI 도구에서 kubectl 시간 초과가 발생합니다. k8s-service의 연결은 제한하지 않으므로 클러스터 화면은 계속 사용할 수 있습니다.
- STS 엔드포인트가 빠지면 tool-server가 AWS 자격 증명을 받을 수 없어 모든 EKS 클러스터의 AI 도구가 실패합니다.

어느 경우든 화면에서 AI 응답 속 이미지를 자동으로 불러오지는 않습니다. 사용자가 링크를 열어 이미지를 확인합니다.

### Kubeast 자체 Namespace에 누가 닿는가

릴리스 네임스페이스에는 로그인에 서명할 때 쓰는 키(`kubeast-auth-keys`), 등록한 클러스터의 자격 증명(`cluster-kubeconfig-<id>`), 차트의 Secret이 있습니다. 이 자격 증명을 읽을 수 있는 사용자는 등록된 모든 클러스터에서 전역 관리자로 행동할 수 있습니다.

데이터베이스의 응답을 잃은 등록은 감사에 `unknown`으로 남고 Secret은 지우지 않습니다. 행이 뒤에 저장될 수 있기 때문입니다. `<id>`가 Admin → Clusters에 없는 kubeconfig Secret은 남은 것입니다. `kubectl get secret -n <namespace> -o name | grep cluster-kubeconfig-`로 찾습니다. 같은 이름으로 다시 등록하면 덮어쓰고, 직접 지워도 됩니다. 삭제에서도 행을 지운 직후 데이터베이스가 실패하면 Secret이 남습니다(로그에 남습니다): `cluster-kubeconfig-<id>`와 저장소 Secret `cluster-prometheus-<id>`, `cluster-logsearch-<id>`, `cluster-tracestore-<id>`, `cluster-{prometheus,logsearch,tracestore,profilestore}-<id>--<name>`. Secret에 다른 kubeconfig가 들어갈 수 있는 경우가 하나 있습니다. 등록이 Secret을 쓰는 중에 데이터베이스 연결이 끊기고, 그 사이 같은 이름의 다른 등록이 저장된 뒤, 앞의 쓰기가 늦게 도착하는 경우입니다. 이때 로그에 다른 등록이 그 이름을 갖고 있다고 남습니다. Admin → Clusters → Edit에서 맞는 kubeconfig를 다시 붙여 넣습니다.

- 설치 클러스터에서 받은 역할은 쿠버네티스 권한으로는 클러스터 전체에 적용됩니다. 차트는 Write 그룹인 `kubeast:operator`에 `edit` ClusterRole을 클러스터 전체 범위로 바인딩합니다. 따라서 Write 사용자는 모든 Namespace에서 Secret을 읽고 파드를 만들 수 있습니다. Admin 그룹인 `kubeast:admin`에는 `cluster-admin` 권한이 있습니다.
- Kubeast 앱은 자체 Namespace에서 아래 작업을 전역 관리자(모든 클러스터의 `*` 권한)에게만 허용합니다. 설치 클러스터의 Write나 Admin 역할을 받았어도 전역 관리자가 아니면 화면, API, AI 도구, MCP에서 거부 사유와 함께 403을 반환합니다.
  - Secret과 Helm release 조회. 여러 Namespace를 조회하는 목록에서는 설치 Namespace의 결과를 제외합니다. 전역 관리자가 sign-off한 Cluster Hygiene 보고서에서도 해당 Namespace의 TLS 인증서·Helm release 관련 발견과 건수는 제외합니다.
  - Namespace 내부의 모든 변경. 파드·워크로드 생성, YAML 적용, 삭제, ServiceAccount 토큰, Namespace 객체 자체의 변경이 포함됩니다.
  - 파드 exec·attach·port-forward, 로그 파일 읽기, API 서버 프록시로 해당 Namespace의 파드·Service에 접근하는 작업. Kubeast는 프록시로 Prometheus와 OpenCost를 읽으므로 두 서비스는 다른 Namespace에 두세요.
  - §14의 Loki Service를 이 Namespace에 두면 로그 검색에도 같은 제한이 적용됩니다. 전역 관리자가 아니면 403과 함께 "forbidden: the cluster does not let you read the log store's Service (get on services/proxy loki:3100 in <release namespace>): forbidden: namespace <release namespace> holds Kubeast's own credentials on this cluster: …"가 표시됩니다. 로그 저장소용 Loki도 다른 Namespace에 두세요.
- 파드, 로그, 이벤트, ConfigMap은 계속 읽을 수 있고, drain은 그 안의 파드도 옮길 수 있습니다.
- kubeconfig로 클러스터에 직접 접속하거나 다른 Namespace의 파드에서 접속하면 Kubeast 앱을 거치지 않습니다. 이 경로에서는 클러스터의 RBAC과 Pod Security만 적용되므로 접근을 제한하려면 클러스터 자체에 정책이 필요합니다.
  - 이 클러스터의 역할은 클러스터를 맡겨도 되는 사람에게만 주세요.
  - 사람의 쿠버네티스 신원은 RBAC으로 이 Namespace의 Secret을 못 읽게 묶으세요. `kubectl auth can-i get secrets -n <릴리스 네임스페이스> --as <사용자>`로 확인합니다.
  - 다른 Namespace에도 Pod Security를 적용하세요. 호스트 `/`를 마운트한 파드는 그 노드의 Secret에 모두 닿습니다.
  - 노드 셸(`resource.node.shell`)은 이 클러스터 노드의 root이므로 같은 Secret에 닿습니다. 이 클러스터에서는 전역 관리자로 삼아도 되는 사람에게만 주세요.
- In-cluster로 연결하면 Kubeast가 설치된 클러스터로 인식합니다. kubeconfig로 연결하면 viewer 신원(`kubeast:viewer`)으로 `kube-system` 네임스페이스의 UID를 읽어 비교합니다. UID가 일치하면 같은 제한을 적용하고, 다르면 다른 클러스터로 취급합니다. UID를 읽지 못하면 로그를 남깁니다. 이후 요청에서 UID를 확인할 때까지(최대 10초에 한 번 재시도) 릴리스 네임스페이스와 이름이 같은 Namespace를 보호합니다. 설치 클러스터는 In-cluster로 연결하세요.
- 등록한 다른 클러스터에 있는 같은 이름의 Namespace는 평범한 Namespace입니다.

## 16. Hubble Relay (네트워크 흐름)

드로어의 "최근 흐름"과 AI 도구 `network_flows`(`features.networkFlows`, 기본 꺼짐)를 쓰려면 `features.networkFlows.clusters`에 적은 클러스터마다 다음이 있어야 합니다.

- Hubble Relay: Hubble과 Hubble Relay를 켠 Cilium(`hubble.relay.enabled=true`)
  - Kubeast는 Relay의 `observer.Observer/GetFlows`만 부릅니다.
  - Hubble은 노드별 네트워크 흐름을 메모리에 보관합니다. 트래픽이 많은 노드에서는 이전 기록이 더 빨리 사라집니다. Hubble이 이벤트 손실을 보고하면 조회 결과에도 표시합니다.
- Microsoft Retina의 Hubble 컨트롤 플레인(1.3.0, 차트 `oci://ghcr.io/microsoft/retina/charts/retina-hubble`)도 같은 Relay API를 제공합니다.
  - 이 차트의 Relay는 기본값이 클라이언트 인증서를 요구합니다. `proxy` 모드로 쓰려면 `hubble.relay.tls.server.enabled=true`·`hubble.relay.tls.server.mtls=false`, 인증서는 `hubble.tls.auto.method=cronJob`으로 둡니다(1.3.0에서 `helm`은 렌더되지 않음).
  - Retina의 흐름은 파드 이름만 있고 워크로드가 없습니다. Kubeast가 로그인한 사람의 신원으로 파드 목록을 읽어(`pods` `list`, `view`에 있음) Cilium과 같은 규칙으로 워크로드를 붙입니다(ReplicaSet 파드는 Deployment, Job 파드는 CronJob). 워크로드의 흐름을 읽을 때는 그 워크로드의 지금 파드도 이름으로 Relay에 함께 요청합니다.
  - Retina는 파드가 Service로 보내는 패킷을 kube-proxy가 넘기기 전에 보므로, 도착지가 Service의 cluster IP입니다. Kubeast가 로그인한 사람의 신원으로 Service 목록을 읽어 그 끝에 표시합니다(`service_address`).
  - NetworkPolicy 차단은 Retina가 그 차단을 보는 곳에서만 DROPPED입니다. kind의 kindnet은 정책을 사용자 공간에서 판정하므로, 거부된 연결이 클라이언트에서 나갈 때 FORWARDED이고 응답이 없을 뿐입니다.
- Calico(3.33.0, Tigera 운영자 1.44.0, 운영자의 `Goldmane`·`Whisker` 리소스를 켠 경우): `calico`(또는 `calico:<namespace>/<service>:<port>`) 항목은 Whisker의 흐름 목록 `GET /api/v1/namespaces/calico-system/services/https:whisker:8443/proxy/whisker-backend/flows`를 로그인한 사람의 신원으로 읽습니다. Goldmane 자체는 클라이언트 인증서를 요구하므로 Kubeast는 부르지 않습니다.
  - **API 서버가 Whisker에 닿게 합니다.** 운영자의 정책 `calico-system.whisker`는 아무것도 받지 않고, Whisker에는 자체 인증이 없으므로 API 서버보다 넓게 열지 않습니다. `calico-system` 계층에 `default/kubernetes`의 엔드포인트만 받는 Calico 정책 하나를 둡니다(`deploy/kind/calico-whisker-apiserver.yaml`):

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

    이 정책이 없으면 API 서버의 시간 초과와 함께 502가 됩니다. 노드가 하나인 클러스터에서는 없어도 될 수 있는데, Calico는 노드가 자기 파드에 닿는 것을 항상 허용하기 때문입니다.
  - 권한: `calico-system`에서 이름이 `https:whisker:8443`인 `services/proxy`의 `get`. 그런 클러스터마다 `features.networkFlows.whisker=calico-system/whisker:8443`로 `templates/impersonation-viewer-whisker.yaml`을 렌더합니다. 이 값이 비어 있으면 템플릿은 아무것도 만들지 않습니다.
  - Calico는 창 안의 흐름을 파드 묶음(`client-7bc956576c-*`: GenerateName이 같은 파드들) 쌍·포트·판정·보고한 쪽마다 합쳐서 줍니다. Kubeast는 패킷을 세고, 로그인한 사람의 신원으로 파드 목록을 읽어 묶음의 워크로드를 붙이며, Pod 드로어에는 그 묶음의 흐름을 보여 줍니다.
  - 거부된 연결은 Calico가 보고한 곳에서 DROPPED(`POLICY_DENIED`)입니다. 허용·거부한 정책은 이름이 있을 때 나오고, 계층 끝의 거부에는 이름이 없습니다.
- `proxy` 모드(기본값): Kubeast가 그 클러스터의 API 서버에 로그인한 사람의 신원으로 `POST /api/v1/namespaces/<ns>/services/https:<service>:<port>/proxy/observer.Observer/GetFlows`를 보냅니다. 네트워크에서 새로 여는 것은 없습니다.
  - Relay Service는 `features.networkFlows.relay`(기본 `kube-system/hubble-relay:443`)이거나, 항목에 적은 것(`proxy:<namespace>/<service>:<port>`)입니다.
  - Relay의 TLS를 켜세요(`hubble.relay.tls.server.enabled=true`). gRPC에는 HTTP/2가 필요한데 API 서버는 백엔드에 TLS로 연결할 때만 HTTP/2를 사용합니다. 평문 Relay에 연결하면 502 또는 503이 반환되고 메시지에 설정 이름이 표시됩니다.
  - API 서버는 IP로 중계하므로 Relay 인증서를 검증하지 않으며 클라이언트 인증서도 보내지 않습니다. Relay에서 클라이언트 인증서를 요구한다면(`hubble.relay.tls.server.mtls=true`) 주소 모드를 사용하세요.
  - Relay나 Whisker가 리다이렉트를 반환하면 같은 API 서버의 해당 Service 프록시 경로 안에서만 따라갑니다. 경로 밖이면 502를 반환합니다.
  - Relay·Whisker 또는 앞단 인증 프록시가 반환한 401·403, Relay가 보낸 gRPC PermissionDenied·Unauthenticated는 원래 메시지를 포함한 502로 표시합니다. API 서버 자체에서 프록시를 거부한 경우에는 403이 그대로 전달됩니다.
- 주소 모드(`https://<host>:<port>`): Kubeast가 Relay에 직접 TLS로 연결합니다.
  - 주소 모드는 리다이렉트를 따라가지 않습니다. Relay가 리다이렉트를 반환하면 502가 되므로 실제로 요청을 처리하는 주소를 등록하세요.
  - 이 연결에는 API 서버가 개입하지 않습니다. 따라서 401·403과 gRPC PermissionDenied·Unauthenticated는 Relay가 반환한 응답이며 Kubeast는 해당 메시지를 포함한 502를 반환합니다.
  - `tls.existingSecret`에 `ca.crt`를 넣고, `tls.clientCertificate: true`면 mTLS용 `tls.crt`·`tls.key`도 넣습니다. 인증서에서 확인할 이름은 `tls.serverName`으로 바꿀 수 있습니다.
  - k8s-service에서 Relay로 연결할 수 있어야 합니다. `networkPolicy`가 켜져 있으면 그 주소를 `features.networkFlows.egressCIDRs`에 추가하세요.
  - 읽기 전마다 아래와 같은 권한을 클러스터에 물어(SelfSubjectAccessReview) 두 모드에서 같은 사람만 읽게 합니다.
- 권한: Kubeast의 `resource.networkflow.read`(Read 역할에 포함)와, 클러스터에서 Relay Service에 대한 `services/proxy` create 권한이 있어야 합니다. 이름은 정확히 `https:<service>:<port>`입니다.
  - `view`·`edit`에는 `services/proxy`가 없으므로 클러스터마다 Role을 렌더해 적용합니다.
    `helm template kubeast helm/kubeast -s templates/impersonation-viewer-hubble.yaml -f <values> | kubectl --context <cluster> apply -f -`
  - 이 Role은 Relay 네임스페이스에서 지정한 Service 이름 하나의 `get`·`create` 권한을 `kubeast:viewer`에 부여합니다. `features.alertInvestigation`을 켜면 `kubeast:investigator`에도 부여합니다.
  - 네임스페이스 범위 역할(`kubeast:role:*`)에는 이 바인딩을 만들지 않습니다. 이 권한으로 조회하면 필요한 권한 이름과 함께 403이 반환됩니다. 바인딩이 있어도 사용자의 네임스페이스 범위 밖에 있는 상대는 네임스페이스와 주소만 볼 수 있습니다.
- 확인: Read 사용자로 Pod 드로어 → 최근 흐름 → 흐름 보기를 엽니다.
  또는 사용자 신원으로 `kubectl auth can-i create services/https:hubble-relay:443 --subresource=proxy -n kube-system --as=<user> --as-group=kubeast:viewer`를 실행합니다.
  전체 개발 예시는 `scripts/kind-cilium.sh`(`deploy/kind/cilium-*.yaml`, `deploy/kind/networkflows-values.yaml`)입니다.

## 17. Hubble 지표 (네트워크 차단)

드로어의 "네트워크 차단"과 AI 도구 `network_drops`를 쓰려면 클러스터 Prometheus(§3)에 Hubble 차단 지표 `hubble_drop_total`이 있어야 합니다. 별도의 Kubeast 스위치는 없습니다. Prometheus를 설정하면 화면과 도구가 이 지표를 읽습니다.

- 지표: Hubble의 `drop` 지표(Cilium 기본 꺼짐)에 양 끝을 가리키는 레이블이 있어야 합니다. Kubeast는 두 모양 중 하나를 읽습니다.
  - 레이블을 따로(권장): `labelsContext`에 최소 `source_namespace`·`source_workload`·`destination_namespace`·`destination_workload`
    - `source_workload_kind`·`destination_workload_kind`가 있으면 종류까지 맞춥니다.
    - `source_pod`·`destination_pod`가 있으면 파드의 차단은 그 파드 것이고, 없으면 파드는 워크로드의 차단 수를 보여 줍니다. 파드 레이블은 시리즈를 많이 늘립니다.
  - 끝마다 레이블 하나: `sourceContext=pod`·`destinationContext=pod`이면 `source`/`destination` = `<namespace>/<pod>`입니다. Retina 차트 기본값은 이 모양을 파드 자기 쪽 끝만 씁니다(`sourceEgressContext=pod;destinationIngressContext=pod`).
  - kind의 kindnet에서 Retina의 차단 지표에는 파드가 전혀 없으므로(`DROP_REASON_UNKNOWN`), 드로어는 레이블이 없다고 알립니다.
  - 둘 다 아니면 파드·워크로드 레이블이 없다고 알려 줍니다.
- **Cilium Helm 값**(1.20.5):

  ```yaml
  hubble:
    metrics:
      enabled:
        - drop:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
  ```

- 나중에 레이블을 바꿀 때: 에이전트는 시작할 때 지표 설정을 읽습니다. Helm으로 바꾼 뒤에는 에이전트를 다시 시작하거나(`kubectl -n kube-system rollout restart ds/cilium`) `rollOutCiliumPods: true`를 설정하세요.
- 수집: Prometheus가 에이전트마다 지표 포트(Service `kube-system/hubble-metrics`, 포트 `hubble-metrics`, 9965)를 긁습니다. 공유 저장소면 다른 지표와 같이 클러스터 레이블이 붙어야 합니다(§3).
- 보존: 드로어는 최대 1일을 보여 줍니다. 보존이 더 짧으면 남은 만큼만 보입니다.
- 권한: 다른 Prometheus 읽기와 같습니다(§3). 사용자 신원의 API 서버 프록시 GET이거나 저장소 자체 인증입니다. Kubeast는 `resource.networkflow.read`도 확인합니다.
- 집계 단위: Hubble 이벤트 하나는 차단된 패킷 하나입니다. 연결을 재시도할 때마다 패킷이 차단되면 각각 집계합니다. `reason`에는 `POLICY_DENIED` 같은 차단 사유가 표시됩니다.
- 확인: Prometheus에서 `count by (source_workload, destination_workload, reason) (hubble_drop_total)`, 또는 Pod 드로어 → 네트워크 차단.

## 18. Resource Graph 통신 선

Resource Graph의 통신·둘 다 보기는 아래 두 출처 중 하나에서 읽은 데이터로 통신 선을 그립니다. 클러스터에서 둘 중 하나를 쓸 수 있고 사용자에게 `resource.networkflow.read`가 있으면 전환이 보입니다.

- 최근 흐름: §16의 Hubble Relay이고 권한도 같습니다. 고른 네임스페이스 전체를 한 번에 읽습니다(Hubble 파드 필터에 `<네임스페이스>/` 접두어를 여러 개 넣음). Calico에서는 Whisker(§16)이고, 출발·도착 쪽으로 목록을 두 번 읽으며 수는 패킷입니다.
  - 도착 쪽 ingress에서 관측했거나 응답이 돌아왔거나 목적지가 파드 외부인 연결을 허용된 연결로 셉니다. 파드로 나가는 패킷만 관측했다면 허용으로 표시하지 않습니다. 도착 쪽 NetworkPolicy가 막았다면 그래프에는 차단된 연결이 표시됩니다.
  - 최근 `defaultRange`(15분) 동안의 흐름을 최대 `features.networkFlows.graphMaxFlows`개(2,000, 상한 10,000) 읽습니다. Relay는 노드마다 순환 버퍼에 흐름을 저장합니다(Cilium `hubble.eventBufferCapacity`, 기본 4,095). 트래픽이 많은 클러스터에서는 이전 기록을 더 일찍 덮어쓰므로 조회 가능한 기간도 짧습니다. 조회량이 상한에 도달하면 그래프에 표시됩니다.
  - 개발 클러스터에서 잰 값: 흐름 200개 읽기에 약 12 ms·100 KB, Relay 31 MiB.
- 지표: 클러스터 Prometheus(§3)에 다음 Hubble 지표가 §17의 두 레이블 모양 중 하나로 있어야 합니다.
  - `hubble_tcp_flags_total`(Hubble `tcp` 지표): Kubeast는 클라이언트가 연결을 열 때 보내는 `flag="SYN"`을 세므로 선이 클라이언트에서 서버로 갑니다. `traffic_direction`이 있으면 연결을 도착한 곳에서 한 번만 셉니다: 도착 파드의 ingress, 또는 파드 밖 주소로 나가는 쪽. Hubble의 판정은 관찰 지점마다 따로라서, NetworkPolicy가 도착 쪽에서 막은 SYN도 클라이언트를 나갈 때는 FORWARDED입니다. 도착한 곳에서 세므로 이런 SYN은 연 연결로 세지 않습니다. `traffic_direction`이 없으면 두 쪽을 더하고 그래프가 그렇다고 알려 줍니다.
  - `hubble_drop_total`(§17): 차단된 패킷과 사유.
  - DNS 같은 UDP 통신은 SYN이 없어 지표로는 그리지 않습니다. 최근 흐름에는 나옵니다.
  - `hubble_flows_processed_total`을 안 쓰는 이유: Hubble `flow` 지표는 응답까지 모든 흐름을 세고 응답을 가리는 레이블이 없어, 연결마다 반대 방향 선이 하나 더 생깁니다. 응답을 빼려면 `excludeFilters`가 필요한데 동적 지표 내보내기에만 있고, Cilium은 정적·동적 지표를 함께 쓰지 못하게 합니다("cannot configure both static and dynamic Hubble metrics", 1.20.4).
- **Cilium Helm 값**(1.20.5), §17의 `drop` 지표 옆에:

  ```yaml
  hubble:
    metrics:
      enabled:
        - drop:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
        - tcp:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
  ```

  바꾼 뒤에는 §17처럼 에이전트를 다시 시작합니다.
- Retina:
  - 최근 흐름: Service로 가는 연결은 클라이언트에서 나갈 때 Service의 cluster IP로 보입니다(§16). 파드 바깥 주소로 가는 선이 아니라, 도착한 파드의 ingress에서 셉니다. Service가 넘기기 전에 차단된 연결은 그 Service로 가는 차단 선으로 그리고, 읽을 수 없는 네임스페이스의 Service면 알 수 없는 끝(unknown)으로 그립니다.
  - Retina 1.3.3은 차단된 패킷의 포트를 두 바이트가 뒤바뀐 값으로 보냅니다(53이 13568로 옴). Kubeast는 받은 값을 그대로 보여 줍니다.
  - 지표: Retina는 워크로드 레이블을 비워 두므로 `labelsContext`에 `source_pod`·`destination_pod`를 더합니다(`deploy/kind/retina-values.yaml`). 그러면 Kubeast가 §16처럼 파드의 워크로드를 붙입니다.
  - 클라이언트에서 Service로 나가는 SYN은 지표에 도착지가 없어, 파드 바깥으로 나가는 것과 구별되지 않습니다. 파드 레이블만 있는 지표에서는 이름 없는 주소로 나가는 연결을 그리지 않고, 그래프가 그렇다고 알립니다. 최근 흐름에는 나옵니다.
- 확인: Prometheus에서 `sum by (source_workload, destination_workload) (increase(hubble_tcp_flags_total{flag="SYN"}[1h]))`, 또는 Resource Graph → 통신.

## 19. Network Flow Monitor (상위 통신, EKS)

드로어의 "상위 통신"과 AI 도구 `network_top_flows`(`features.networkFlowMonitor`, 기본 꺼짐)는 Amazon CloudWatch Network Flow Monitor(NFM) 모니터의 상위 기여자(top contributors)를 읽습니다. EKS Container Network Observability가 콘솔의 흐름 표에 보여 주는 것과 같습니다. Kubeast가 자기 AWS 신원으로 AWS에 직접 요청합니다. 클러스터에서는 누가 그 결과를 볼 수 있는지만 확인합니다.

- AWS 쪽: EKS 콘솔에서 클러스터의 Container Network Observability를 켜거나, NFM 범위(scope)와 로컬 리소스가 그 클러스터인 모니터, 애드온 `aws-network-flow-monitoring-agent` 1.1.0 이상을 만듭니다(Terraform AWS provider 6.21.0 이상). 콘솔은 모니터 이름을 `<클러스터>-monitor`로 짓습니다.
  - 에이전트는 자기 네트워크 네임스페이스가 있는 파드만 이름을 붙입니다. 호스트 네트워크 파드는 노드 주소로 보입니다.
  - 애드온 권한은 EKS Pod Identity나 IRSA로 줍니다(애드온의 `service_account_role_arn`, 정책 `CloudWatchNetworkFlowMonitorAgentPublishPolicy`, 서비스 어카운트 `amazon-network-flow-monitor/aws-network-flow-monitor-agent-service-account`). IRSA는 EKS 1.35에서 확인했습니다.
  - 에이전트가 뜬 뒤 15~20분쯤 지나야 첫 줄을 조회할 수 있습니다.
  - NFM은 맺어진 연결을 잽니다. NetworkPolicy가 막은 연결은 어떤 지표에도 나오지 않습니다(막힘은 Hubble·Calico가 보여 줍니다, §17·§18).
- 설정: `features.networkFlowMonitor.region`(모니터의 리전), `clusters`(`<Kubeast 클러스터 ID>: <모니터 이름>`). 새로 설치하고 첫 설정 마법사로 등록한 자기 클러스터의 ID는 `default`입니다.
- 조회 방식: 선택한 보기의 분류마다 상위 기여자 쿼리를 하나씩 시작합니다. 상태를 확인해 성공한 쿼리에서 결과를 읽고, `timeout`(15초) 안에 끝나지 않은 쿼리는 중단합니다.
  - 보기는 콘솔과 같습니다. 클러스터 안(`INTRA_AZ`, `INTER_AZ`), AWS 서비스(`AMAZON_S3`, `AMAZON_DYNAMODB`), AWS 밖(`UNCLASSIFIED`, 인터넷 또는 온프레미스).
  - 지표는 `DATA_TRANSFERRED`(바이트), `RETRANSMISSIONS`(재전송), `TIMEOUTS`(재전송 시간 초과)입니다. EKS 에이전트의 흐름에 이 세 가지가 있습니다. NFM 응답은 단위를 비워 두고 줄에 구분(category)도 없습니다. Kubeast는 단위를 지표로(CloudWatch NFM 지표처럼 바이트·횟수), 구분은 쿼리로 정합니다.
  - NFM은 네임스페이스·파드로 쿼리를 제한할 수 없어 모니터 전체에서 쿼리당 최대 `limit`개 항목을 반환합니다(500, NFM 최대). Kubeast는 한쪽 끝이 조회 대상 네임스페이스·파드·워크로드와 일치하는 항목만 표시합니다. 워크로드 이름은 사용자가 조회할 수 있는 파드 목록에서 찾습니다. 같은 분에 동일한 요청이 들어오면 저장해 둔 조회 결과를 사용합니다.
  - 조회 기간은 `defaultRange`(1시간), 최대 기간은 `maxRange`(2시간)입니다. 콘솔의 조회 기간도 1시간·2시간입니다.
  - NFM은 두 파드 사이의 연결을 양쪽 노드 에이전트가 관측한 결과로 두 번 반환합니다. 연결을 시작한 쪽에는 목적지 포트가 표시되고 받은 쪽에는 포트 0과 함께 출발지와 목적지가 뒤바뀌어 표시됩니다. Kubeast는 연결을 시작한 쪽의 기록으로 합쳐 보여 줍니다. 포트가 없는 항목은 시작한 쪽의 기록이 응답에 없어서 받은 쪽의 기록만 표시한 경우입니다.
  - 같은 노드에서 Service를 거쳐 연결을 받은 파드는 수신 기록의 로컬 주소가 Service의 cluster IP입니다. Kubeast는 사용자가 해당 네임스페이스에서 조회할 수 있는 Service 목록과 대조해 이름을 표시합니다.
- Kubeast의 AWS 신원(k8s-service): `aws.irsaRoleArn` 롤, `serviceAccounts.k8sService.annotations`의 롤(IRSA), 또는 `accessKeyId`·`secretAccessKey`가 든 `existingSecret`. 모니터에 대해 다음 네 동작이 필요합니다(IAM은 시작·중지를 Write로 분류합니다. 쿼리를 시작하고 멈출 뿐 모니터는 바꾸지 않습니다).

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

  Kubeast의 NetworkPolicy는 443 포트로 AWS에 나가는 것을 이미 엽니다. AWS가 거부하면 설치 설정 문제이므로 API는 AWS 오류 코드와 함께 502를 돌려줍니다.
- 조회 권한: Kubeast의 `resource.networkflow.read`와 대상 네임스페이스의 파드 `list` 권한이 필요합니다. Kubeast는 사용자 신원으로 클러스터에 SelfSubjectAccessReview를 요청합니다. 파드를 볼 수 없는 네임스페이스나 사용자에게 허용된 네임스페이스 범위 밖의 통신 상대는 네임스페이스와 주소만 표시합니다. 조회할 때마다 감사 로그에 `k8s.networkflows.query`(`provider: nfm`)가 기록됩니다.
- 확인: `aws networkflowmonitor list-monitors --region <region>`에 모니터가 나오고, Pod 드로어 → 상위 통신 → 상위 통신 보기에 줄이 나오면 됩니다.
- 검증: 2026-10-29 EKS 1.35에서 Kubeast 0.7.5로 실제 모니터를 읽었습니다. 에이전트와 Kubeast의 IRSA 롤, 2초 안의 질의 응답, 연결 하나가 양 끝에서 한 번씩 나오는 것, 비어 있는 단위와 갈래, NetworkPolicy가 막은 연결이 나오지 않는 것을 확인했습니다. 이후 변경한 분류·단위 결정 방식(각각 질의와 지표 기준), 수신 측 기록을 연결 시작 측 기록에 합치는 처리, Service cluster IP의 이름 표시는 개발 클러스터의 API 대역(`deploy/kind/devtools.yaml`, e2e `network-top-flows.spec.ts`)에 AWS SDK for Go v2 클라이언트로 확인했습니다.

## 20. 호출 관계 (AI `resource_graph`의 include calls)

`features.callGraph.enabled`(기본 꺼짐)를 켜면 AI 도구 `resource_graph`에서 `include: ["calls"]`로 네임스페이스 내 워크로드의 호출 관계를 조회할 수 있습니다. 최근 구간은 `since`(1m–24h, 기본 1h), 고정 구간은 `since_time`–`until_time`(1m–24h)으로 지정합니다. 고정 구간에서는 구간 끝 시각을 기준으로 모든 질의를 실행하고 레이블 이름은 지정한 구간에서 읽습니다.

결과에는 장애가 발생한 워크로드 목록과 호출 경로가 포함됩니다. 자신이 호출한 대상은 정상인데 자신에게 장애가 발생한 워크로드가 목록의 맨 앞에 옵니다. 경로는 이 워크로드에서 시작해 이를 호출하는 다른 장애 워크로드로 이어집니다(원인 → … → 증상). 여러 워크로드에 동시에 장애가 발생하면 알림 조사에서 이 관계를 조회하도록 안내합니다.

두 종류의 데이터는 모두 사용자 신원으로 클러스터 Prometheus(§3)에서 읽습니다. 한쪽 데이터가 없으면 응답에 이유를 표시하고 다른 쪽은 정상적으로 조회합니다.

- 트레이스: Tempo metrics-generator의 `service-graphs` 프로세서가 Prometheus로 remote write하거나, OpenTelemetry Collector · Grafana Alloy의 `servicegraph` 커넥터가 서비스 그래프 지표를 기록합니다. 조회하는 지표는 `traces_service_graph_request_total` · `traces_service_graph_request_failed_total` · `traces_service_graph_request_server_seconds_bucket`이고 호출 양쪽은 `client` · `server` 레이블로 구분합니다.
  - 네임스페이스 지정: 양쪽 레이블(`client_k8s_namespace_name` · `server_k8s_namespace_name`)이 있으면 질의를 해당 네임스페이스로 제한합니다. Tempo에서는 `metrics_generator.processor.service_graphs.dimensions: [k8s.namespace.name]`과 `enable_client_server_prefix: true`를 함께 설정하세요. 둘 다 기본값은 꺼짐입니다. 접두어를 켜지 않으면 `k8s_namespace_name`만 생겨 호출 양쪽을 구분할 수 없습니다.
  - OpenTelemetry Collector의 `servicegraph`와 Alloy의 `otelcol.connector.servicegraph`는 양쪽에 접두어를 붙이므로 `dimensions: [k8s.namespace.name]`만 지정하면 됩니다. 스팬에는 리소스 속성 `k8s.namespace.name`이 있어야 합니다. Collector에서는 `k8sattributes` 프로세서가 붙입니다.
  - 네임스페이스 차원이 없으면 요청이 많은 간선 500개를 먼저 읽고 해당 네임스페이스에 연결된 간선만 남깁니다. 이름으로 연결한 끝점은 `matched_by`가 `_unscoped`로 끝납니다. 다른 네임스페이스에 있는 같은 이름의 서비스도 함께 집계된다는 점을 트레이스 데이터의 `detail`에 표시합니다.
  - 이 경우 실패 횟수도 실패가 많은 간선 500개에서만 가져옵니다. 여기에 없는 간선의 `errors` · `error_ratio`는 0이 아닌 null(알 수 없음)입니다. 질의가 시리즈 500개를 모두 반환하면 트레이스 데이터에 `truncated`를 표시합니다. 요청 수 질의가 한도에 닿으면 상위 500개 밖의 네임스페이스 간선이 빠지므로 응답 전체에도 `truncated`를 표시합니다.
  - 서비스에 대응하는 워크로드는 `k8s.deployment.name` · `k8s.statefulset.name` · `k8s.daemonset.name` 차원에서 먼저 찾습니다. 차원이 없으면 같은 이름의 워크로드를 찾고, 다음으로 같은 이름의 Service가 셀렉터로 선택하는 워크로드를 찾습니다. 일치하는 대상이 없으면 서비스 이름을 그대로 표시합니다.
  - 네임스페이스 범위 권한으로는 Prometheus를 읽을 수 없어(§3) 트레이스 데이터가 제공되지 않습니다. 네임스페이스 차원이 없는 지표에는 모든 네임스페이스의 서비스가 포함될 수 있기 때문입니다.
- 네트워크: `resource.networkflow.read` 권한이 있어야 §18의 통신 선과 같은 Hubble TCP · 차단 지표를 읽을 수 있습니다. AI에서 Relay의 최근 흐름을 조회할 때는 별도 도구인 `network_flows`를 씁니다.
- 지연: `p90_ms`는 `traces_service_graph_request_server_seconds_bucket`에서 계산해 화면에 표시합니다. 장애 판정에 사용하지 않으므로 지연만 발생한 경우에는 장애 목록이 비어 있을 수 있습니다. Tempo 기본 구간(`histogram_buckets`: 0.1 · 0.2 · 0.4 · 0.8 · 1.6 · 3.2 · 6.4 · 12.8초)에서는 100ms 미만의 p90을 첫 구간에서 보간하므로 정밀도가 낮습니다. 네임스페이스 차원이 없으면 가장 느린 간선 500개만 읽습니다.
- 호출 양쪽의 지연: `features.callGraph.clientLatency`(기본 꺼짐)를 켜면 간선에 `client_p90_ms`가 추가됩니다. Tempo와 `servicegraph` 커넥터가 서버 지표와 함께 기록하는 `traces_service_graph_request_client_seconds_bucket`에서 호출자의 p90을 계산합니다.
  - 호출자의 p90이 `p90_ms`와 비슷하면 대부분의 시간을 수신자나 수신자가 호출한 서비스에서 썼습니다. 호출자 쪽 값이 훨씬 크면 네트워크 · 프록시 · 연결 대기 또는 바쁜 호출자 쪽에서 시간이 걸렸다는 뜻입니다. 반대로 훨씬 작으면 호출자가 먼저 대기를 종료했거나(시간 초과) 수신자가 응답 후에도 작업을 계속한 경우입니다.
  - 두 값은 조회 구간 전체의 p90이므로 전체 호출의 10분의 1 미만에서 발생한 지연은 드러나지 않습니다. 지연이 발생한 시간으로 범위를 좁혀 조회하세요.
  - 호출자의 p90이 수신자의 세 배 이상이면서 50 ms 이상 크면 `time_outside_callee`에 포함합니다. 차이가 큰 순서로 최대 5개를 간선 목록 앞에 표시합니다. 두 값 모두 히스토그램 구간 안에서 보간합니다. 경계 양쪽의 실제 값이 조금만 달라도 보간 결과는 두 배가 될 수 있어 더 작은 차이는 이 목록에서 제외합니다. 각 간선에서는 두 값 모두 볼 수 있습니다.
  - `connection_type`이 있으면 한 호출의 양 끝을 측정한 값이 아니므로 비교에서 제외합니다. `database`는 호출자 스팬을 지표에 복사하고, `virtual_node`는 트레이스가 없는 쪽을 0으로 계산하며, `messaging_system`은 송신과 수신을 짝지어 기록합니다.
  - 조회 상태는 트레이스 데이터의 `client_p90`에 표시합니다. 해당 호출의 시리즈가 없으면 `no_metrics`, 실패하면 `failed`와 사유, 트레이스에 집계된 호출이 없어 조회를 생략하면 `no_calls`입니다. 네임스페이스 차원이 없고 가장 느린 500개를 모두 반환하면 `truncated`입니다. 이 상태 때문에 트레이스나 응답 전체가 실패하지는 않습니다.
  - 호출자 지연은 표시용입니다. 장애 판정 · 정렬 · 경로 계산에는 쓰지 않으며 미리 좁히기(`anomaly_rank`)에서도 읽지 않습니다. 트레이스 조회 권한이 있는 사용자만 볼 수 있고 네임스페이스로 제한된 권한에는 제공되지 않습니다.
- 결과: `errors`는 양쪽 스팬 중 한쪽이라도 오류로 표시된 호출을 셉니다. 호출자가 받은 4xx도 포함되므로 모델에는 원인으로 지목하기 전에 5xx인지 확인하라고 안내합니다.
  - 장애 워크로드는 `suspects`에 최대 10개까지 표시합니다. 전체 개수는 `suspects_total`입니다. 각 워크로드의 `failing_outside`에는 호출이 실패한 그래프 외부 대상(DB · 다른 네임스페이스)이 표시됩니다. Kubeast는 외부 대상의 상태를 조회하지 않습니다.
  - 장애 워크로드가 모두 다른 장애 워크로드를 호출해 시작점을 정할 수 없으면 `no_start: cycle`로 경로가 없는 이유를 표시합니다. 차단된 간선에는 Hubble의 차단 사유(`drop_reasons`, NetworkPolicy면 `POLICY_DENIED`)가 표시됩니다.
  - 미리 좁히기에서 사용하는 호출 순서(`anomaly_rank`의 `call_order`)도 같은 결과에서 가져옵니다. 응답이나 원본 데이터에 `truncated`가 있으면 `call_order`에도 표시됩니다.
- 호출 구간별 소요 시간: `ai.edgeGap`(기본 꺼짐)을 켜면 응답에 `edge_gaps`가 추가됩니다. 같은 두 히스토그램의 합과 개수(`traces_service_graph_request_client_seconds_sum`/`_count`, `traces_service_graph_request_server_seconds_sum`/`_count`)로 호출자와 수신자의 평균 시간을 계산합니다. 조회 구간과 길이가 같은 직전 구간(`offset`)에서도 같은 값을 계산합니다. 호출자 평균에서 수신자 평균을 빼면 호출당 수신자 밖에서 보낸 평균 시간이 나옵니다.
  - 어느 한쪽이 직전 구간보다 50 ms 이상이면서 두 배 이상 늘면 증가량이 큰 순서로 최대 5개를 표시합니다. 직전 구간에 호출이 없으면 `time_outside_callee`의 규칙을 사용합니다.
  - `where`는 양쪽 차이가 늘었는지(`between`), 수신자 시간이 늘었는지(`callee`), 둘 다인지를 나타냅니다. 차이가 늘었을 때는 두 끝점의 다른 호출 중 두 구간에서 모두 관측됐고 차이도 함께 늘어난 호출 수를 `scope`에 표시합니다. 수신자 시간이 늘었다면 `callee_calls_grew`에 해당 수신자의 호출 중 증가 목록에 포함된 호출을 표시합니다.
  - 한 호출의 양 끝을 측정한 간선(`connection_type` 없음)만 비교합니다. 조회 상태는 `client_p90`와 같은 방식으로 트레이스 데이터의 `edge_gap`에 표시합니다. 미리 좁히기에서는 이 데이터를 읽지 않습니다.
- 조회 횟수: 트레이스는 레이블 조회 1번과 질의 3번이 기본입니다. `features.callGraph.clientLatency`를 켜면 질의 4번, `ai.edgeGap`을 켜면 4번이 추가됩니다. 네트워크는 §18의 통신 선과 같습니다. 모두 켜면 최대 14번 조회하며 스위치가 꺼져 있으면 조회하지 않습니다.
- 확인: Prometheus에서 `topk(10, sum by (client, server) (increase(traces_service_graph_request_total[1h])))`, 부른 쪽은 `count(traces_service_graph_request_client_seconds_bucket)`, 구간 차이는 `count(traces_service_graph_request_client_seconds_sum)`과 `count(traces_service_graph_request_server_seconds_sum)`.

## 21. 프로파일 저장소 (Pyroscope)

`features.profileStore.enabled`(기본 꺼짐)와 `modules.dashboards.enabled`를 켜면 대시보드 모듈이 Pyroscope(Grafana Pyroscope)의 HTTP API로 연속 프로파일을 읽습니다. 프로파일 종류, 레이블 이름과 값, 범위별 플레임 그래프, 그 상위 함수, 레이블로 나누어 보기(Split)입니다. 저장소는 선택 사항입니다. 저장소가 없는 클러스터에는 프로파일 화면과 AI 도구가 없고 모든 프로파일 경로가 404입니다.

- **있어야 하는 것**: Kubeast 파드가 `http(s)`로 닿는 Pyroscope. 클러스터의 프로파일이 들어 있고 클러스터 레이블(기본 `cluster`), 네임스페이스 레이블(`namespace`), 서비스 레이블(`service_name`)이 붙어 있어야 합니다. 이름은 차트의 `features.profileStore.labels`로 지정하며, 프로파일이 다른 이름을 쓰는 클러스터는 Edit → Label names → Profiles에 자기 이름을 저장합니다. 지표 저장소의 클러스터 레이블(`features.prometheus.clusterLabel`)도 같은 곳(Metrics)에서 클러스터마다 정할 수 있습니다. 프로파일 에이전트(Grafana Alloy `pyroscope.scrape`·`pyroscope.ebpf`, 또는 Pyroscope SDK)가 보내는 프로파일에 클러스터 레이블을 붙여야 하며 Kubeast가 붙이지 않습니다.
- **Kubeast가 찾는 방법**: 차트의 `url`과 `clusters`(Kubeast 클러스터 ID: 클러스터 레이블 값), 둘 다 비면 Admin → Clusters → Stores에서 클러스터가 직접 등록한 저장소. 저장소가 여럿이면 `?source=`로 하나를 지정하고, 클러스터에 없는 이름은 다른 저장소로 바꾸지 않고 404입니다.
- **클러스터로 묶는 방법**: 모든 읽기의 셀렉터는 클러스터 레이블로 시작하고, 네임스페이스로 한정된 권한이면 그 네임스페이스만 담은 네임스페이스 레이블이 붙습니다. 호출자의 조건(`service`, `pod`, `label=이름=값`)은 다른 레이블의 일치 조건뿐이며 클러스터·네임스페이스·서비스 레이블을 일치시키면 400입니다. 여러 클러스터의 프로파일을 담은 저장소는 프로파일에 클러스터 레이블이 붙어 있을 때만 안전하게 함께 쓸 수 있습니다. 네임스페이스로 한정된 권한의 네임스페이스 경계(`modules.dashboards.queryPool.namespaceScope`)는 수집기가 네임스페이스 레이블을 붙이고 앱이 저장소에 직접 보낼 수 없을 때에만 성립합니다. 레이블은 보낸 쪽이 적은 값이므로, 다른 네임스페이스의 앱이 SDK로 `namespace=shop`을 붙여 보내면 `shop`만 가진 사람에게 보입니다. 클러스터 고유의 레이블 이름(Edit → Label names → Profiles)은 로그 검색과 같게 읽으며, 그 클러스터의 설정을 읽을 수 없는 동안에는 프로파일 읽기가 설치의 이름으로 읽지 않고 503으로 답합니다(자세한 것은 로그 검색 항목).
- **보내는 요청**: `POST /querier.v1.QuerierService/ProfileTypes`, `LabelNames`, `LabelValues`(JSON, 레이블은 `matchers`)와 플레임 그래프용 `GET /pyroscope/render?query=&from=&until=&format=json&maxNodes=`, 레이블로 나누어 보기용 `SelectSeries`(`limit` 51, Pyroscope는 1.9부터 `limit`을 읽으며, 저장소가 51개를 모두 주면 아무것으로도 묶지 않은 읽기를 한 번 더 합니다). `auth.existingSecret`(키 `authorization`)의 `Authorization`과, `tenant`가 있으면 `X-Scope-OrgID`를 보냅니다. 상태 경로는 `GET /ready`를 부릅니다. 1.9 미만 저장소는 시험하지 않았습니다. 코드대로라면 `limit`을 무시하는 저장소는 모든 값을 답하므로 Kubeast가 큰 50개만 보이고 나머지는 `more`로 세며(`limit`이 생기기 전과 같음), 16 MiB를 넘는 답은 오류입니다. 그 필드를 400으로 거절하는 저장소에는 Kubeast도 400으로, 다른 오류면 502로 답하고 나누어 보기가 그것을 보여 주며, 404면 몫 없이 레이블의 값만 보여 줍니다.
- **한도**: 범위 최대 `maxRange`(24h), 저장소에 요청하는 노드 `maxNodes`(2048), 서비스 전체에서 사람당 1분 `perUserPerMinute`(20)회, 사람이 읽을 수 있는 대시보드를 위한 읽기는 로그·트레이스 읽기와 함께 쓰는 질의 풀의 1분. 256 KiB를 넘는 플레임 그래프는 가장 깊은 단계부터 잘립니다(`cut`).
- **읽을 수 있는 사람**: `resource.pod.read`가 있고 클러스터가 요청한 네임스페이스의 파드 로그 읽기를 허용하는 사람(로그 읽기와 같은 규칙). `render`, `top`, `series`, `flamechart`는 감사 행 `k8s.profiles.query`를 남깁니다.
- **확인**: `curl -s "$URL/pyroscope/render?query=process_cpu:cpu:nanoseconds:cpu:nanoseconds%7Bcluster%3D%22<값>%22%7D&from=now-1h&format=json" | head -c 300`이 `flamebearer`를 답하고, `curl -s -X POST -H 'Content-Type: application/json' -d '{}' "$URL/querier.v1.QuerierService/ProfileTypes"`가 종류를 나열합니다.
- **대신 Parca 서버**: 클러스터는 프로파일용으로 [Parca](https://www.parca.dev/) 서버(종류 `parca`, Admin → Clusters → Stores)를 등록할 수 있습니다. 차트의 설치 전체 저장소는 그대로 Pyroscope입니다. URL, 클러스터 값, 정하면 `Authorization`을 받고 테넌트는 받지 않습니다. 읽는 코드는 Parca v0.30.1의 소스를 보고 만들었고 가짜 서버로 시험합니다. Parca Agent v0.52.1이 채우는 실행 중인 Parca v0.30.1도 읽어 봤습니다(종류, 레이블, 플레임 그래프, 표, Flame chart). 쿠버네티스 밖의 호스트였고 파드 레이블은 Agent의 relabel로 대신 붙였습니다. **Parca 저장소의 클러스터 레이블은 권한 경계가 아닙니다**: 클러스터마다 Parca 서버를 따로 두세요. 네임스페이스로 한정된 권한은 거절됩니다(403). 프로파일 대상 프로세스가 `namespace` 레이블을 직접 쓸 수 있기 때문입니다. 읽기는 `GET /api/profiles/{types,labels,query_range,query}`로 갑니다. Flame chart는 Parca 저장소가 있어야 합니다. 이 종류가 없는 릴리스로 되돌리기 전에는 Pyroscope 저장소를 기본으로 바꾸거나 Parca 저장소를 지우세요. Parca 저장소가 기본이면 옛 릴리스는 404로 답합니다. 데이터베이스 마이그레이션의 Down은 Parca 저장소를 지우고, 그 Secret은 클러스터에 남습니다.

## 22. App map: 영역과 노드

App map의 **Zones and nodes** 탭([대시보드](dashboards.md#app-map))은 연결이 영역을 건너는지 같은 영역에 머무는지 그립니다. [Infra Map](features.md)도 같은 존 라벨로 노드를 묶고, 라벨이 없는 노드는 "No zone"으로 모읍니다.

- **있어야 하는 것**: 연결을 위한 Hubble Relay(§16) 또는 Network Flow Monitor(§19). Hubble에서 끝점의 영역은 그 Pod가 도는 노드의 레이블 `topology.kubernetes.io/zone`이므로 노드에 이 레이블이 있어야 합니다(관리형 Kubernetes는 모두 달아 줍니다. 직접 운영하는 노드는 달아야 합니다). Network Flow Monitor는 영역을 직접 알려 줍니다.
- **읽는 것**: flows 경로는 `nodes=1`로 볼 수 있는 네임스페이스의 Pod 끝점마다 노드 이름을 달아 주고, 화면은 노드 목록을 분당 최대 한 번(`GET /api/v1/cluster/nodes`) 사람 자격으로 읽습니다. 그래서 `nodes`의 `list` 권한이 필요하며 `kubeast:cluster-reader`(Read, Write, Admin)에 있습니다.
- **없을 때 보이는 모습**: 노드를 볼 수 없는 사람(네임스페이스 한정 권한)이나 레이블이 없는 노드는 영역을 알 수 없는 연결이 됩니다. 점선과 "zone not known"으로 그려 따로 세며, 영역에 머문다고도 건넌다고도 하지 않습니다. 노드 읽기가 실패하면 이유를 말하고 이미 읽은 연결은 그대로 둡니다.

## 23. GitOps 화면 (Argo CD, Flux, Argo Rollouts)

GitOps 화면([GitOps 화면](features.md#gitops-화면))은 클러스터에 있을 수도 없을 수도 있는 CRD의 객체를 나열합니다. 사람 자격으로 읽으므로 클러스터 RBAC이 정하는데, 기본 `kubeast:viewer` 그룹(Read: `view`와 `kubeast:cluster-reader`)에는 이 그룹들의 규칙이 없습니다. 그래서 Read 사용자는 역할이 허용해 주기 전까지 화면에서 종류별로 클러스터의 거절 글을 봅니다.

- **필요한 것**(`list`와 `watch` 규칙 하나, 행을 누르면 열리는 드로어에는 `get`도): `argoproj.io`의 `applications`(Argo CD)와 `rollouts`(Argo Rollouts), `kustomize.toolkit.fluxcd.io`의 `kustomizations`, `helm.toolkit.fluxcd.io`의 `helmreleases`, `source.toolkit.fluxcd.io`의 `gitrepositories`, `ocirepositories`, `helmrepositories`, `buckets`. `list`가 쪽을 읽고 `watch`는 객체 300개 이하의 목록을 최신으로 유지합니다. 연 화면의 도구만 읽습니다.
- **없을 때 보이는 모습**: CRD가 없는 종류는 설치되지 않음으로, 클러스터가 거절(403)한 종류는 클러스터의 말과 함께 거절됨으로 보이고 그 도구의 다른 종류는 그대로 나옵니다. 네임스페이스 한정 권한은 그 네임스페이스만 읽고 그렇게 알립니다.
- **허용하는 법**: 이 규칙을 가진 ClusterRole을 만들어 이 화면을 봐야 할 그룹에 묶습니다. 모든 Read 사용자에게는 그룹 `kubeast:viewer`에 ClusterRoleBinding으로 묶습니다. 일부에게만 줄 때는 사용자 정의 역할(`auth.impersonation.customRoles`을 쓰고, Admin → Roles에서 같은 이름의 역할을 만들어 화면의 키 `menu.cluster`와 `resource.objects.read`를 줍니다)을 쓰고, 렌더 결과를 등록한 모든 클러스터에 적용합니다.

```yaml
# ClusterRole: 등록한 클러스터마다 적용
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
# values: 그룹 kubeast:role:gitops-reader를 위 ClusterRole에 묶음
auth:
  impersonation:
    customRoles:
      - name: gitops-reader
        clusterRoles: [kubeast-gitops-reader]
```

쓰지 않는 도구의 그룹은 ClusterRole에서 빼세요. Kubeast는 이 객체에 아무것도 쓰지 않습니다.

## 24. 서비스 지식: SLO 리소스 (alpha)

`serviceKnowledge.enabled`(기본 꺼짐)를 켜면 `GET /api/v1/cluster/service-context`가 이미 쓰는 도구의 SLO 리소스도 읽습니다. 도구가 없거나 CRD가 없으면 주석의 SLO만 답하고 이에 대해 아무 말도 하지 않습니다.

| 도구 | 리소스 | 워크로드에 이어지는 조건 | 읽는 값 |
| --- | --- | --- | --- |
| [Sloth](https://github.com/slok/sloth) | `prometheusservicelevels.sloth.slok.dev`(`v1`) | `spec.service`가 앱 이름과 같을 때 | `spec.slos[]`의 이름과 objective. 기간 칸이 없어 기간은 비웁니다 |
| [Pyrra](https://github.com/pyrra-dev/pyrra) | `servicelevelobjectives.pyrra.dev`(`v1alpha1`) | 리소스의 라벨 `app.kubernetes.io/name`이 앱 이름과 같을 때 | 리소스 이름, `spec.target`, `spec.window`(숫자와 단위 하나가 아니거나 연 단위인 기간은 비웁니다) |

- 앱 이름은 워크로드의 라벨 `app.kubernetes.io/name`이고, 없으면 워크로드 이름입니다.
- 워크로드와 같은 네임스페이스의 리소스만 읽습니다. 네임스페이스로 한정된 권한이 그 안에 머물게 하기 위해서입니다. 리소스를 앱의 네임스페이스에 두고, Pyrra 리소스에는 위 라벨을 붙이세요. 두 프로젝트의 예제는 `monitoring`에 두는데, 그러면 아무것도 이어지지 않습니다. 옮길 수 없으면 주석 `service.kubeast.io/slo`를 쓰세요.
- 리소스의 `app.kubernetes.io/instance`가 워크로드의 값과 다르면 잇지 않습니다. 같은 이름의 앱이 한 네임스페이스에 둘이면 두 쪽에 `app.kubernetes.io/instance`를 붙이세요. 없으면 그 SLO가 둘 다에 보입니다. 줄마다 그 리소스 이름(`resource`)을 답합니다.
- 한 번의 답은 리소스 종류마다 한 번, 최대 500개를 읽고 SLO는 20개까지 담습니다. 더 있으면 `slo_truncated`로 알립니다. 목록 읽기는 합쳐 2초까지이고, 그 안에 못 읽은 것은 `slo_unread`에 넣습니다. 못 읽은 것이 있으면 `slo_mismatch`를 말하지 않습니다.
- 클러스터의 API discovery가 실패하면 1분 동안 리소스가 없는 것으로 보고 `slo_unread`에도 넣지 않습니다.
- **권한**: 보는 사람에게 두 리소스의 `list`가 있어야 합니다. `kubeast:cluster-reader`가 스위치와 관계없이 Read · Write 역할에 두 리소스의 `get` · `list` · `watch`를 줍니다. 0.9.2 전에 RBAC를 적용한 클러스터는 **다시 적용하세요**(§1). 사용자 정의 역할과 네임스페이스 한정 권한은 자기 ClusterRole에 규칙을 더합니다. `list`가 없는 사람에게는 나머지를 답하고 그 도구 이름을 `slo_unread`에 넣습니다.
- 조사 신원에는 주지 않습니다. 주려면 `features.alertInvestigation.extraRules`에 더하세요.

  ```yaml
  - apiGroups: [sloth.slok.dev]
    resources: [prometheusservicelevels]
    verbs: [get, list]
  - apiGroups: [pyrra.dev]
    resources: [servicelevelobjectives]
    verbs: [get, list]
  ```

- **확인**: `kubectl --context <cluster> get prometheusservicelevels,servicelevelobjectives -A`
- Sloth v0.16.0과 Pyrra v0.10.2의 CRD를 읽고 적었으며 클러스터에서 확인하지 않았습니다.

## 검증한 버전 (2026-10-13)

| 구성 | 버전 | 검증 방법 |
| --- | --- | --- |
| prometheus-community/prometheus | 차트 29.49.0(Prometheus v3.16.0) | 예시 값 그대로 kind에 설치(29.36.1) → Kubeast가 `monitoring/prometheus-server:9090` 발견, cAdvisor·node-exporter·kube-state-metrics 지표 조회, 최적화 source `prometheus`. 29.39.0은 예시 값 렌더 결과에서 차트 레이블만 달랐고, 29.49.0은 이미지와 함께 든 node-exporter의 보안 컨텍스트(capability 모두 뺌, seccomp `RuntimeDefault`)·프로브 제한 시간(5초)·Linux 노드 선택도 다릅니다 |
| opencost/opencost | 차트 2.5.35(OpenCost 1.121.5) | 예시 값 그대로 설치(2.5.32) → `opencost/opencost:9003` 발견, 비용 Namespace별 행. 2.5.35는 예시 값 렌더 결과에서 차트 레이블과 OpenCost 이미지만 다릅니다 |
| `scripts/render-target-rbac.sh` + `cluster-values.yaml` | — | 적용 전 Read 비용·Prometheus 조회 403 → 적용 뒤 200 |
| kube-prometheus-stack | 92.3.0 | 렌더로 Service 이름·포트만 확인 |
| metrics-server | v0.9.1 | 개발용 2번 클러스터(`deploy/kind/second-cluster.yaml`) |
| Kyverno | 1.20.0(차트 3.10.0) | 개발용 2번 클러스터 |
| Alertmanager | v0.35.1 | 개발용 2번 클러스터 — `amtool alert add`로 넣은 알림이 웹훅으로 들어와 조사됩니다(e2e `alert-investigation.spec.ts`) |
| Loki · OpenTelemetry Collector contrib | 3.7.9 · 0.166.0 | 10-14에 3.7.8 · 0.162.0으로 검증하고 10-21에 올렸습니다. 개발용 2번 클러스터의 Loki 하나에 두 클러스터의 수집기가 로그를 보냅니다 — Job 로그를 텍스트와 워크로드로 찾을 수 있고, 다른 클러스터에서는 0줄이며, Job을 삭제한 뒤에도 찾습니다(e2e `log-search.spec.ts`) |
| OpenTelemetry Collector contrib `host_metrics` | 0.166.0 | 10-17에 0.162.0으로 검증하고 10-21에 올렸습니다. 개발용 1번 클러스터(node-exporter 없음, `scripts/kind-hostmetrics.sh`)에서 2번 클러스터 Prometheus로 remote write합니다 — 같은 커널을 보는 2번 클러스터 node-exporter와 비교해 메모리 70.6% / 70.7%, 전체 메모리는 같은 바이트, Load 6.72 / 6.66, CPU 13.3% / 13.5%였고, 노드 드로어와 대시보드가 채워졌습니다(e2e `node-hostmetrics.spec.ts`). 0.162에서는 `hostmetrics`·`prometheusremotewrite`가 폐기 예정 별칭이라 `host_metrics`·`prometheus_remote_write` 이름을 씁니다 |
| VictoriaMetrics | v1.157.0(단일 서버 구성·클러스터 구성, vmagent) | 10-20에 v1.154.0으로 검증하고 10-21에 올렸습니다. 개발용 2번 클러스터(`scripts/kind-victoriametrics.sh` — 2번 클러스터 Prometheus와 같은 수집 설정)에서 노드 메모리 합계가 Prometheus·단일 서버 구성·클러스터 구성 모두 같은 바이트였습니다. 단일 서버 구성과 경로를 지정한 vmselect의 `/-/healthy`는 200, 규칙·알림은 빈 자리표시, vmselect 대상 API는 400이라 `up`으로 대신하고, 메타데이터 타입·설명도 읽힙니다(e2e `victoriametrics.spec.ts`) |
| Grafana | 13.3.2 | 10-17, 개발용 2번 클러스터(`scripts/kind-grafana.sh`). 데이터소스 프록시로 읽은 지표·로그가 직접 읽은 값과 같고 대시보드·노드 드로어가 채워집니다. 틀린 토큰은 상태에 401로 나오고, 웹훅 연락처 시험으로 보낸 알림이 조사됩니다(e2e `grafana.spec.ts`) |
| Argo CD | 3.6.3(core 설치) | 10-21, 개발용 2번 클러스터(`scripts/kind-argocd.sh`). Application이 podinfo 차트를 동기화하고, 추적 어노테이션·409·감사 기록·드로어 배지·`gitops_status`를 확인했습니다(e2e `argocd-real.spec.ts`) |
| Cilium(Hubble Relay) | 1.20.5 | 10-24, 기본 CNI 없이 만든 별도 kind 클러스터(`scripts/kind-cilium.sh`, Relay TLS 켬). Read 사용자로 `proxy` 모드에서 읽었습니다 — client → web 80 포트는 FORWARDED이고 `ingress_allowed_by`에 NetworkPolicy `web-only-client`가 있으며 응답이 합쳐졌고, stranger → web은 정책대로 ingress에서 `POLICY_DENIED`로 DROPPED였습니다. 네임스페이스가 정해진 사용자는 클러스터에서 403을 받고, 드로어의 "왜?"가 규칙을 알려 주며, MCP도 같은 묶음을 줍니다(e2e `network-flows.spec.ts`). 10-25: 같은 클러스터에서 §17 레이블로 켠 `drop` 지표를 Prometheus v3.15.0(`deploy/kind/cilium-prometheus.yaml`)이 수집합니다 — 드로어와 `network_drops`가 직접 질의와 같은 상대·사유·수를 주고, 네임스페이스가 정해진 사용자는 클러스터에서 403을 받습니다(e2e `network-drops.spec.ts`) |
| Microsoft Retina(Hubble 컨트롤 플레인) | 1.3.3 | 10-25에 1.3.0으로 검증하고 11-28에 올려 11-29에 1.3.3으로 다시 돌렸습니다. kindnet kind 클러스터(`scripts/kind-retina.sh`, `deploy/kind/retina-values.yaml`). `proxy` 모드로 읽음: Deployment의 최근 흐름이 파드 이름으로 찾아지고 워크로드는 파드에서 붙음 · client → web은 Service cluster IP가 아니라 web의 ingress에서 센 선 하나 · 파드 레이블을 더한 지표 선이 web ingress의 SYN 직접 질의와 같음(e2e `network-retina.spec.ts`). 그곳(kindnet)에서는 정책 차단이 차단으로 오지 않음 |
| Calico(Goldmane·Whisker) | 3.33.0(Tigera 운영자 1.44.0) | 10-25, control plane + worker kind 클러스터(`scripts/kind-calico.sh`), Whisker는 워커. 위 정책이 없으면 API 서버 프록시가 시간 초과, 있으면 `proxy` 모드로 읽음: client → web은 NetworkPolicy `web-only-client`가 허용 · stranger → web은 web에서 거부 · Pod 드로어는 그 묶음 · Resource Graph 선에 stranger → web 차단 · 다른 네임스페이스 파드는 여전히 Whisker에 못 닿음(e2e `network-calico.spec.ts`) |
| [target-stack.md](target-stack.md)의 구성 | 차트 metrics-server 3.14.0 · kube-prometheus-stack 96.2.1 · OpenCost 2.5.35 · Loki 22.0.1 · OpenTelemetry Collector 0.184.3 · Tempo 3.2.2 | 12-19, 예시 values로 kind 클러스터 하나(`scripts/kind-target-stack.sh`), API 서버 프록시로 읽음: cAdvisor·kube-state-metrics·node-exporter 개수가 Prometheus 직접 질의와 같음 · 로그가 `k8s_cluster_name`으로 찾아짐 · 트레이스가 `k8s.cluster.name`으로 찾아짐 · Prometheus의 서비스 그래프 지표에 양쪽 네임스페이스가 있음(e2e `target-stack.spec.ts`). OpenCost는 설치만 했고 값은 대조하지 않음 |
| GPU·DRA·VPA·Gateway API·ingress-nginx | — | 코드 기준이며 실제 클러스터에서는 검증하지 않았습니다 |

kind 노드에서는 루트 파일시스템이 `mountpoint="/"`로 잡히지 않아 디스크 사용률이 표시되지 않습니다. local-path 볼륨에는 볼륨 통계가 없습니다. 실제 노드와 CSI 드라이버에서는 이 값이 나옵니다.
