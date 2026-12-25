# exporter로 보는 AWS 지표

Kubeast는 AWS를 부르지 않고 AWS 자격도 갖지 않습니다. 대상 클러스터의 exporter([YACE](https://github.com/prometheus-community/yet-another-cloudwatch-exporter))가 CloudWatch를 읽고, 그 클러스터의 Prometheus가 긁고, Kubeast는 다른 지표처럼 읽습니다. 선택 기능입니다. exporter가 없는 클러스터는 이 문서에서 할 일이 없습니다.

## 준비

- Kubeast가 이미 읽는 Prometheus, ServiceMonitor를 위한 Prometheus Operator([target stack](target-stack.md#prometheus)).
- IAM OIDC 공급자가 있는 EKS 클러스터.
- 보려는 AWS 자원에 붙인 같은 키와 값의 태그.

## exporter의 IAM 롤(IRSA)

예시 값에 필요한 권한입니다.

```json
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["tag:GetResources","cloudwatch:GetMetricData","cloudwatch:ListMetrics"],"Resource":"*"}]}
```

`Resource`는 `*`입니다. [CloudWatch 동작 목록](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatch.html)에는 로드 밸런서 하나나 데이터베이스 하나를 가리키는 자원이 없습니다. `cloudwatch:GetMetricStatistics`는 `static` 작업을 쓸 때만 더합니다. 일부 서비스는 읽기 권한이 하나 더 필요하고, `iam:ListAccountAliases`는 `disable-account-alias-lookup`을 뺄 때만 필요합니다. [YACE 권한](https://github.com/prometheus-community/yet-another-cloudwatch-exporter/blob/v0.69.0/README.md)을 보세요.

신뢰 정책([서비스 계정의 IAM 롤](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)):

```json
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"arn:aws:iam::<ACCOUNT_ID>:oidc-provider/<OIDC_PROVIDER>"},"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{"<OIDC_PROVIDER>:sub":"system:serviceaccount:cloudwatch-exporter:yace","<OIDC_PROVIDER>:aud":"sts.amazonaws.com"}}}]}
```

액세스 키는 쓰지 않습니다.

## exporter 설치

전용 네임스페이스에 설치합니다.

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install yace prometheus-community/prometheus-yet-another-cloudwatch-exporter \
  --version 0.52.0 -n cloudwatch-exporter --create-namespace -f deploy/examples/target-cluster/yace-values.yaml
```

Prometheus가 이 ServiceMonitor를 골라야 합니다(`deploy/examples/target-cluster/`의 값은 고릅니다).

## 이 지표를 누가 보나

이 클러스터의 지표를 읽는 사람은 exporter의 롤이 읽는 것을 전부 봅니다.

- `searchTags`로 좁힙니다. exporter의 설정이지 IAM 경계가 아닙니다. 바꿀 때는 검토하세요.
- target group 시리즈는 target group이나 그 로드 밸런서 중 하나만 태그가 맞아도 남습니다. 둘에 같은 태그를 붙이세요.
- 경계는 계정입니다. 이 클러스터를 읽는 사람이 봐도 되는 지표의 계정에만 롤을 두세요. [CloudWatch 모니터링 계정](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Unified-Cross-Account.html)의 롤은 연결된 계정이 공유한 것을 읽을 수 있습니다.
- 비밀이 든 태그를 내보내지 마세요. exporter의 `_info` 시리즈는 자원의 태그를 담으므로 예시 값은 Prometheus가 긁을 때 버립니다.
- ServiceMonitor는 모든 시리즈에 exporter의 네임스페이스를 `namespace`로 붙입니다. 예시 값은 그 라벨을 떼므로 네임스페이스만 허락받은 사람에게는 AWS 지표가 보이지 않습니다. 라벨을 남기면 exporter의 네임스페이스를 그런 사람에게 주지 마세요.
- Prometheus에 `enforcedNamespaceLabel`이 있으면 뗀 라벨이 다시 붙습니다. Prometheus 리소스에서 이 ServiceMonitor 하나를 제외하거나, exporter의 네임스페이스를 네임스페이스 한정 권한에서 모두 빼세요.

```yaml
spec:
  excludedFromEnforcement:
    - group: monitoring.coreos.com
      resource: servicemonitors
      namespace: cloudwatch-exporter
      name: yace-prometheus-yet-another-cloudwatch-exporter
```

- 공용 지표 저장소를 쓰면 exporter의 시리즈에도 이 클러스터의 다른 시리즈처럼 클러스터 라벨이 붙어야 합니다.

## 비용과 지연

AWS는 `GetMetricData`를 첫 호출부터 과금합니다. 무료 구간에 들지 않습니다. 지표 하나의 통계 5개까지가 요청 지표 1건입니다([CloudWatch 요금](https://aws.amazon.com/cloudwatch/pricing/), 리전 단가도 여기에 있습니다). 30일 기준:

요청 지표 수 = 자원 수 x 지표 수 x ceil(통계 수 / 5) x (2,592,000 / 수집 간격 초)

자원 수는 차원 조합의 수입니다. target group 지표는 target group마다, 리전 NAT Gateway는 가용 영역마다 셉니다. Kubeast를 쓰는 사람 수는 영향이 없습니다. 간격은 300초를 두세요. Check는 1시간을 돌아보므로 간격이 1시간을 넘으면 멈춘 것으로 보입니다.

exporter는 `ListMetrics`도 부릅니다. 값 파일의 지표 줄마다 주기마다 한 번입니다(페이지가 넘어가면 더). 예시 값의 24줄은 리전 하나 · 롤 하나에서 30일에 약 207,360회입니다. CloudWatch `Requests`로 세며, 무료 100만 건은 계정의 다른 요청과 함께 씁니다. 지난 1시간의 요청과 실패는 이렇게 봅니다.

```promql
sum(increase(yace_cloudwatch_getmetricdata_metrics_billable_requests_total[1h]))
sum by (api_name) (increase(yace_cloudwatch_request_errors[1h]))
```

롤이 틀리면 exporter가 첫 CloudWatch 호출 전에 멈출 수 있습니다. 그때는 두 질의가 비고, 이유는 파드 로그에 있습니다.

예시 값에서는 화면에 보이는 값이 5~15분 지난 것입니다. 이 지표의 알림 규칙은 `for`를 수집 간격 이상으로 두세요. [로드 밸런서 자체의 5xx 수](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-cloudwatch-metrics.html)처럼 보고할 것이 있을 때만 AWS가 내는 지표가 있습니다. 그전에는 시리즈가 없어 패널이 비어 있습니다. 예시 값은 일부 작업에 `nilToZero`를 걸어서, 이 설정이면 CloudWatch에 자료가 없을 때 0으로 보일 수 있습니다.

## 확인

Admin → Clusters → Check에 "CloudWatch exporter" 한 줄이 있습니다. 클러스터의 Prometheus만 읽습니다.

| 상태 | 뜻 |
| --- | --- |
| 꺼짐 | Kubeast가 읽는 Prometheus에 exporter 시리즈가 없습니다. 쓰지 않으면 할 일이 없습니다. |
| 정상 | exporter가 긁히고, 지난 1시간 CloudWatch 호출에 실패가 보이지 않습니다. 또는 `cloudwatch_exporter`만 긁히며, 그 호출은 Check가 판정하지 않습니다. 계정이나 롤이 여럿이면 읽힌 것만 봅니다. 첫 CloudWatch 호출 전에 실패하는 롤은 오류가 남지 않으니, 줄에 나온 계정 수를 확인하세요. |
| 확인 못 함 | exporter가 막 나타났거나 AWS 시리즈가 아직 없습니다. |
| 경고 | 롤을 쓰지 못함, CloudWatch 호출이 실패하거나 멈춤, 자원을 찾지 못함, exporter가 더 이상 긁히지 않음, 네임스페이스 한정 읽기가 켜진 상태(`features.prometheus.namespaceScopedReads` 또는 `modules.dashboards.queryPool.namespaceScope`)에서 시리즈에 네임스페이스 라벨이 있음, YACE와 함께 `cloudwatch_exporter`가 있음 중 하나입니다. 실패한 호출은 고친 뒤에도 최대 1시간 줄에 남습니다. |

이 줄은 `tag:GetResources` 거절과 아무것도 맞지 않는 `searchTags`를 가르지 못합니다. exporter 로그로 가릅니다.

## 대시보드

[Templates 탭](dashboards.md)에 AWS Application Load Balancer, AWS Network Load Balancer, AWS NAT Gateway, AWS RDS, CloudWatch exporter가 있습니다. 리소스 템플릿 4개로 만든 대시보드는 모든 계정 · 리전 · 리소스를 고른 상태로 열립니다. 세 목록은 서로를 좁히지 않아, 맞지 않는 값을 함께 고르면 데이터가 없습니다. 다른 서비스는 exporter에 작업을 더하고 대시보드를 직접 만듭니다.

## 판

예시 값과 템플릿은 YACE v0.69.0(차트 0.52.0)에 맞춰 썼습니다. YACE는 1.0 전이라 올린 뒤에는 대시보드를 다시 확인하세요. [`cloudwatch_exporter`](https://github.com/prometheus/cloudwatch_exporter)는 Check가 알아보지만, 그 저장소는 활동 중인 관리자가 없다고 밝히고 있고 템플릿은 그 이름을 읽지 않습니다.
