**English** | [한국어](ko/upgrade-0.9.1.md)

# Upgrading from 0.9.0 to 0.9.1

0.9.1 fixes defects in 0.9.0. No chart value and no database table changes. What is fixed is in the [changelog](../CHANGELOG.md).

## 1. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.1 \
  -n kubeast --reset-then-reuse-values
```

With Docker Compose, upgrade with `./install-docker.sh --port <your port>` from the `v0.9.1` checkout. If you run `docker compose up -d` yourself, run `docker compose restart gateway` after it.

From 0.8.5 or earlier, upgrade to 0.9.0 first ([Upgrading from 0.8.5 to 0.9.0](upgrade-0.9.0.md)).

## 2. What behaves differently

- A write by the AI of an object that lives in a namespace is not run until the namespace is named, in AI Chat and over MCP.
- In dashboards created from the built-in templates from now on, and in Drilldown from the upgrade on, the rate window grows from 1 minute to 4 minutes (with a 15-second scrape interval): short spikes look lower and wider. Dashboards you already have do not change.
- `PUT .../values` of a Helm release takes `fromRevision` and answers 409 `release_moved` when a newer revision has arrived. A request without it saves as before.
- The values of a Helm release with subcharts cannot be changed in Kubeast: the preview and the save are refused. A release does not store its subcharts, so saving new values rendered it without them and could delete their resources. Run `helm upgrade` with the original chart instead. 0.9.0 and earlier have this defect: until you upgrade, do not change the values of such a release in Kubeast.

## 3. After you upgrade

The upgrade does not change what you have already saved.

1. **"Nodes not ready" on dashboards you already created.** A dashboard made from the "Cluster overview" template keeps its old query, which shows 0 for a node whose kubelet stopped. Change `status="false"` to `status=~"false|unknown"`.
2. **Smallest step on dashboards you already created.** If your metrics store scrapes every minute and CPU, network, restart or request panels are empty, set the smallest step of those panels to `1m`.
3. **Silences made from alerts in 0.9.0 or earlier.** Look for silences whose conditions name only a kube-state-metrics or node-exporter Pod (`pod=...`). Such a silence also mutes that alert for other objects. Replace it with one that names the node or workload.
4. **Log label names.** If you changed only the namespace label of the log store (`features.logSearch.labels.namespace`, or a cluster's Label names) and left the pod and container names at their defaults, set all three to the names your store uses. Otherwise log links and a `container` filter that worked in 0.9.0 can come back empty.

## 4. Rolling back to 0.9.0

`helm rollback` needs no other step. 0.9.0 has the defects again.
