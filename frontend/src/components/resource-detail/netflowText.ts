import type { NetflowGroup } from '@/services/api/types'
import { flowIsSelf as isSelf, type FlowSelf } from '@/utils/netEnds'
import type { NetpolCheckInitial, OtherKind } from './NetworkPolicyCheckModal'

// Words and decisions for the drawer's "Recent flows" (NetworkFlows).

export { flowIsSelf as isSelf, flowEndLabel as endLabel, type FlowSelf } from '@/utils/netEnds'

export function policyRefs(g: NetflowGroup): { allowed: string[]; denied: string[] } {
  const name = (p: { namespace?: string; name: string }) => (p.namespace ? `${p.namespace}/${p.name}` : p.name)
  const p = g.policies
  return {
    allowed: [...(p?.egress_allowed_by ?? []), ...(p?.ingress_allowed_by ?? [])].map(name),
    denied: [...(p?.egress_denied_by ?? []), ...(p?.ingress_denied_by ?? [])].map(name),
  }
}

const CHECK_KINDS: Record<string, OtherKind> = { Deployment: 'deployment', StatefulSet: 'statefulset', DaemonSet: 'daemonset' }

// checkInitial fills the NetworkPolicy check for a connection: the other end (its workload when the check
// knows the kind, else the pod, else the address), the destination port and the direction from the drawer's side.
export function checkInitial(g: NetflowGroup, self: FlowSelf): NetpolCheckInitial | null {
  const incoming = isSelf(g.destination, self)
  if (!incoming && !isSelf(g.source, self)) return null
  const other = incoming ? g.source : g.destination
  const port = g.destination.port ? String(g.destination.port) : undefined
  const protocol = g.protocol && ['TCP', 'UDP', 'SCTP'].includes(g.protocol) ? g.protocol : undefined
  const base = { outgoing: !incoming, port, protocol }
  if (other.workload && CHECK_KINDS[other.workload.kind] && other.namespace) {
    return { ...base, kind: CHECK_KINDS[other.workload.kind], namespace: other.namespace, name: other.workload.name }
  }
  if (other.pod && other.namespace) return { ...base, kind: 'pod', namespace: other.namespace, name: other.pod }
  if (other.ip) return { ...base, kind: 'ip', ip: other.ip }
  return null
}
