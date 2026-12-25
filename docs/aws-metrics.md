# AWS metrics through an exporter

Kubeast does not call AWS and holds no AWS credentials. An exporter in the target cluster ([YACE](https://github.com/prometheus-community/yet-another-cloudwatch-exporter)) reads CloudWatch, the cluster's Prometheus scrapes it, and Kubeast reads those series like any other metric. The feature is optional: a cluster without the exporter needs nothing from this page.

## Before you start

- A Prometheus that Kubeast already reads, with the Prometheus Operator for the ServiceMonitor ([target stack](target-stack.md#prometheus)).
- An EKS cluster with an IAM OIDC provider.
- The AWS resources you want to see, tagged with one key and value.

## IAM role for the exporter (IRSA)

The permissions the example values need:

```json
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["tag:GetResources","cloudwatch:GetMetricData","cloudwatch:ListMetrics"],"Resource":"*"}]}
```

`Resource` is `*`: the [list of CloudWatch actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatch.html) offers no resource for a single load balancer or database. Add `cloudwatch:GetMetricStatistics` only if you use `static` jobs. Some services need one more read permission, and `iam:ListAccountAliases` is needed only if you drop `disable-account-alias-lookup`; see the [YACE permissions](https://github.com/prometheus-community/yet-another-cloudwatch-exporter/blob/v0.69.0/README.md).

Trust policy ([IAM roles for service accounts](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)):

```json
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"arn:aws:iam::<ACCOUNT_ID>:oidc-provider/<OIDC_PROVIDER>"},"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{"<OIDC_PROVIDER>:sub":"system:serviceaccount:cloudwatch-exporter:yace","<OIDC_PROVIDER>:aud":"sts.amazonaws.com"}}}]}
```

Do not use access keys.

## Install the exporter

Use its own namespace.

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install yace prometheus-community/prometheus-yet-another-cloudwatch-exporter \
  --version 0.52.0 -n cloudwatch-exporter --create-namespace -f deploy/examples/target-cluster/yace-values.yaml
```

Your Prometheus must select this ServiceMonitor (the values in `deploy/examples/target-cluster/` do).

## Who can see these metrics

Everyone who can read this cluster's metrics sees everything the exporter's role reads.

- Narrow with `searchTags`. It is a setting of the exporter, not an IAM boundary. Review changes to it.
- Target group series are kept when either the target group or its load balancer matches the tag. Give both the same tag.
- The boundary is the account. Put the role only in an account whose metrics this cluster's readers may see. A role in a [CloudWatch monitoring account](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Unified-Cross-Account.html) can read what the linked accounts share with it.
- Do not export tags that hold secrets. The exporter's `_info` series carry the tags of a resource, so the example values drop them when Prometheus scrapes.
- A ServiceMonitor puts the exporter's namespace on every series as `namespace`. The example values drop that label, so people limited to namespaces do not see AWS metrics. If you keep it, do not grant the exporter's namespace to anyone limited to namespaces.
- If your Prometheus sets `enforcedNamespaceLabel`, the label comes back after the drop. Exclude this one ServiceMonitor in the Prometheus resource, or keep the exporter's namespace out of every grant limited to namespaces:

```yaml
spec:
  excludedFromEnforcement:
    - group: monitoring.coreos.com
      resource: servicemonitors
      namespace: cloudwatch-exporter
      name: yace-prometheus-yet-another-cloudwatch-exporter
```

- With a shared metrics store, the exporter's series must carry the cluster label like the rest of this cluster's series.

## Cost and delay

AWS charges for `GetMetricData` from the first call: it is not in the free tier. Up to five statistics of one metric count as one requested metric ([CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/), which also has the price of your Region). Per 30 days:

metrics requested = resources x metrics x ceil(statistics / 5) x (2,592,000 / scraping interval in seconds)

Resources means dimension combinations: target group metrics count each target group, and a regional NAT gateway counts each availability zone. The number of people using Kubeast does not change it. Keep the interval at 300 seconds; Check looks one hour back, so an interval over an hour reads as stopped.

The exporter also calls `ListMetrics`, once per metric line of the values each interval (more with paging): the 24 lines of the example values are about 207,360 calls in 30 days, for one Region and role. These count as CloudWatch `Requests`, whose free million is shared with the rest of the account. What was requested and what failed in the last hour:

```promql
sum(increase(yace_cloudwatch_getmetricdata_metrics_billable_requests_total[1h]))
sum by (api_name) (increase(yace_cloudwatch_request_errors[1h]))
```

A wrong role can stop the exporter before its first CloudWatch call; then both queries are empty, and the pod's log says why.

With the example values a value is 5 to 15 minutes old when you see it. Give alert rules on these metrics a `for` of at least the scraping interval. AWS reports some metrics only when there is something to report, such as [the load balancer's own 5xx count](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-cloudwatch-metrics.html): until then the series does not exist and the panel is empty. The example values set `nilToZero` on some jobs, so with these settings a metric CloudWatch gave no value for can show as 0 instead.

## Check

Admin → Clusters → Check has one line, "CloudWatch exporter". It reads only the cluster's Prometheus.

| State | Meaning |
| --- | --- |
| Off | No exporter series in the Prometheus Kubeast reads. Nothing to do if you do not use one. |
| OK | The exporter is scraped and its CloudWatch calls in the last hour show no failure. Or only `cloudwatch_exporter` is scraped, whose calls Check does not judge. With several accounts or roles it sees those that were read: a role that fails before its first CloudWatch call leaves no error, so compare the number of accounts in the line with yours. |
| Not checked | The exporter has just appeared, or there is no AWS series yet. |
| Warning | The role could not be used, CloudWatch calls fail or stopped, no resource was found, the exporter is no longer scraped, its series carry a namespace label while namespace-limited reads are on (`features.prometheus.namespaceScopedReads` or `modules.dashboards.queryPool.namespaceScope`), or `cloudwatch_exporter` is there beside YACE. A failed call stays in the line for up to an hour after the fix. |

The line cannot tell a refused `tag:GetResources` from a `searchTags` that matches nothing; the exporter's log can.

## Dashboards

The [Templates tab](dashboards.md) has AWS Application Load Balancer, AWS Network Load Balancer, AWS NAT Gateway, AWS RDS and CloudWatch exporter. A dashboard from the four resource templates starts with every account, region and resource; the three lists do not narrow each other, so picks that do not belong together show no data. Other services need their own job in the exporter and a dashboard you make.

## Versions

The example values and the templates are written for YACE v0.69.0 (chart 0.52.0). YACE is below 1.0: after an upgrade check the dashboards again. [`cloudwatch_exporter`](https://github.com/prometheus/cloudwatch_exporter) is recognized by Check, but its repository says it has no active maintainers and the templates do not read its names.
