// The regular expression of the names a workload's controller gives its pods, as k8s-service's anomaly.PodPattern has
// it: a Deployment's <name>-<pod-template-hash>-<5 letters>, a ReplicaSet's and a DaemonSet's <name>-<5 letters>, a
// StatefulSet's <name>-<ordinal>. "<name>-.+" would also take a sibling's pods (cart, cart-api).
import { escapeRegex } from '@/utils/promString'

// the letters the API server generates names from
const LETTERS = '[bcdfghjklmnpqrstvwxz2456789]'
// the longest generateName base the API server keeps before its 5 letters (63 in all)
const BASE = 58

export function podNamePattern(kind: string, name: string): string {
  if (kind === 'StatefulSet') return `${escapeRegex(name)}-[0-9]+`
  const head = `${name}-`
  const random = `${LETTERS}{5}`
  if (head.length >= BASE) return escapeRegex(head.slice(0, BASE)) + random
  if (kind !== 'Deployment') return escapeRegex(head) + random
  // the hash and its dash, cut with the rest of the base
  const room = BASE - head.length
  if (room > 10) return `${escapeRegex(head)}${LETTERS}{1,10}-${random}`
  const whole = room > 1 ? `${LETTERS}{1,${room - 1}}-|` : ''
  return `${escapeRegex(head)}(?:${whole}${LETTERS}{${room}})${random}`
}
