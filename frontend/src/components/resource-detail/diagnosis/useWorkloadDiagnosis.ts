import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { failureText } from '@/utils/failureText'
import { diagnoseWorkload, labelSelectorText, type Diagnosis } from './diagnose'

const POD_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet']

interface Input {
  kind: string
  name: string
  namespace?: string
  describe?: Record<string, any>
  replicaView: { desired: unknown; ready: unknown }
  status: Record<string, any>
  selector: Record<string, string>
  selectorExpressions: unknown
}

/**
 * A workload's findings. The one read it makes is for a workload with fewer ready replicas than it wants: its three
 * worst Pods (the error ones, else the warning ones) from the server's Pod index, once, with no refresh. A refusal or
 * failure of that read is said in the finding, and never makes the workload read as fine.
 */
export function useWorkloadDiagnosis({ kind, name, namespace, describe, replicaView, status, selector, selectorExpressions }: Input): Diagnosis {
  const desired = Number(replicaView.desired)
  const ready = Number(replicaView.ready)
  // a DaemonSet's counts are the describe answer's: without it they are a default 0
  const counted = POD_KINDS.includes(kind) && Number.isFinite(desired) && Number.isFinite(ready) && (kind !== 'DaemonSet' || !!describe)
  const replicas = counted ? { desired, ready } : null
  const short = !!replicas && desired > ready
  const selectorText = useMemo(() => labelSelectorText(selector, selectorExpressions), [selector, selectorExpressions])

  const pods = useQuery({
    queryKey: ['workload-diagnosis-pods', namespace, kind, name, selectorText],
    queryFn: async () => {
      const base = { namespace, label_selector: selectorText, offset: 0, limit: 3 }
      const worst = await api.getPodPage({ ...base, health: 'error' }, true)
      if (worst.items.length > 0) return worst.items
      return (await api.getPodPage({ ...base, health: 'warn' }, true)).items
    },
    enabled: short && !!namespace && !!selectorText,
    retry: false,
    staleTime: 15_000,
  })

  return useMemo(
    () => diagnoseWorkload(kind, describe, {
      replicas,
      pods: pods.data?.map((p) => ({ name: p.name, status: p.status })) ?? null,
      podsError: pods.error ? failureText(pods.error) : undefined,
      conditions: Array.isArray(describe?.conditions) ? describe.conditions : Array.isArray(status.conditions) ? status.conditions : [],
    }),
    // replicas is a new object each render: its two numbers are the inputs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, describe, desired, ready, counted, pods.data, pods.error, status],
  )
}
