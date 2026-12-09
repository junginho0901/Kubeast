// The busiest 200 pods of a workload: k8s-service keeps 200 series of an answer by their labels, so a workload with more
// pods asks the store for the 200 it shows first and not for all of them.
export const PER_POD_LIMIT = 200

export function perPodCpuQuery(nsFilter: string, podMatch: string): string {
  return `topk(${PER_POD_LIMIT}, sum by(pod)(rate(container_cpu_usage_seconds_total{${nsFilter},${podMatch},container!="",container!="POD"}[5m])) * 1000)`
}
