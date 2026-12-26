import type { Tone } from '@/components/ui/badgeTone'
// A node's status as k8s-service writes it is kubectl's STATUS column (printNode): Ready or NotReady from the Ready
// condition, Unknown when the node has none, then ",SchedulingDisabled" when the node is cordoned
// (spec.unschedulable, not a condition).

export type NodeReadiness = 'Ready' | 'NotReady' | 'Unknown'

export const NODE_READINESS: NodeReadiness[] = ['Ready', 'NotReady', 'Unknown']

export function nodeStatusParts(status?: string | null): string[] {
  return (status ?? '').split(',').map((s) => s.trim()).filter(Boolean)
}

export function nodeReadiness(status?: string | null): NodeReadiness {
  const first = nodeStatusParts(status)[0]
  return first === 'Ready' || first === 'NotReady' ? first : 'Unknown'
}

export function nodeCordoned(status?: string | null): boolean {
  return nodeStatusParts(status).includes('SchedulingDisabled')
}

// Sort rank of a node in a short list: not Ready first, then cordoned.
export const nodeAttention = (status?: string | null) => (nodeReadiness(status) !== 'Ready' ? 0 : nodeCordoned(status) ? 1 : 2)

// The badge of one part, as the Nodes list draws it.
export function nodeStatusBadge(part: string): Tone {
  const lower = (part || '').toLowerCase().trim()
  if (lower === 'ready') return 'positive'
  if (lower === 'schedulingdisabled') return 'warning'
  if (lower.includes('notready') || lower.includes('unknown')) return 'critical'
  if (lower.includes('ready')) return 'positive'
  return 'informative'
}
