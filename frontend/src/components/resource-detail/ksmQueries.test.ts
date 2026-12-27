import { describe, expect, it } from 'vitest'
import namespaceSource from '@/components/resource-detail/NamespaceInfo.tsx?raw'
import hpaSource from '@/components/resource-detail/HPAInfo.tsx?raw'
import ingressSource from '@/components/resource-detail/network-info/IngressDetail.tsx?raw'
import workloadSource from '@/components/resource-detail/workload-info/useWorkloadData.ts?raw'
import dashboardSource from '@/pages/dashboard/DashboardBody.tsx?raw'
import { hpaReplicasQuery, ingressLatencyQuery, ksmOfNamespace, oncePerObject, POD_COUNT_QUERY } from '@/utils/ksmQueries'

describe('kube-state-metrics queries', () => {
  it('take each object once, whatever scrapes it twice, keeping the exported_* series apart', () => {
    expect(oncePerObject('kube_x{namespace="a"}', 'namespace', 'pod')).toBe(
      'max by (namespace, pod, exported_namespace, exported_pod) (kube_x{namespace="a"})',
    )
  })

  it('count the pods of an install that scrapes without honor_labels by their exported names', () => {
    for (const metric of ['kube_pod_status_phase', 'kube_pod_info']) {
      expect(POD_COUNT_QUERY).toContain(`label_replace(label_replace(${metric}{`)
    }
    expect(POD_COUNT_QUERY.match(/"pod", "\$1", "exported_pod", "\(\.\+\)"/g)).toHaveLength(2)
    expect(POD_COUNT_QUERY.match(/"namespace", "\$1", "exported_namespace", "\(\.\+\)"/g)).toHaveLength(2)
    expect(dashboardSource).toContain("{ name: 'pod_count', promql: POD_COUNT_QUERY }")
  })

  it('is how the Namespace and workload windows count pods and restarts', () => {
    // by the objects' own names alone: exported_* kept apart would count one pod twice where the two kinds of scrape meet
    expect(namespaceSource).toContain("count(max by (namespace, pod) (${ksmOfNamespace('kube_pod_info', name)}))")
    expect(namespaceSource).toContain("sum(max by (namespace, pod, container) (${ksmOfNamespace('kube_pod_container_status_restarts_total', name)}))")
    expect(workloadSource).toContain("sum(max by (namespace, pod, container) (${ksmOfNamespace('kube_pod_container_status_restarts_total', namespace ?? '', podMatch)}))")
  })

  it('pick a namespace\'s pods with and without honor_labels, under the pods\' own names', () => {
    const q = ksmOfNamespace('kube_x', 'shop', 'pod=~"web-.+"')
    expect(q).toContain('kube_x{namespace="shop",exported_namespace="",pod=~"web-.+"} or kube_x{exported_namespace="shop",exported_pod=~"web-.+"} or kube_x{exported_namespace="shop",exported_pod="",pod=~"web-.+"}')
    expect(q).toContain('"namespace", "$1", "exported_namespace"')
    expect(q).toContain('"pod", "$1", "exported_pod"')
    expect(q).toContain('"container", "$1", "exported_container"')
  })

  it('read an HPA\'s replicas as one line across kube-state-metrics pods', () => {
    expect(hpaReplicasQuery('web', 'shop')).toBe('max(kube_horizontalpodautoscaler_status_current_replicas{horizontalpodautoscaler="web",namespace="shop"})')
    expect(hpaSource).toContain('hpaReplicasQuery(name, namespace)')
  })

  it('read an ingress from the controller\'s series with and without honorLabels', () => {
    const q = ingressLatencyQuery(0.5, 'web', 'shop')
    const metric = 'nginx_ingress_controller_request_duration_seconds_bucket'
    expect(q).toBe(
      `histogram_quantile(0.5, sum(rate(${metric}{ingress="web",exported_namespace="shop"}[5m]) or rate(${metric}{ingress="web",namespace="shop",exported_namespace=""}[5m])) by (le))`,
    )
    expect(ingressSource).toContain('ingressLatencyQuery(q, name, ns)')
  })
})
