// The regular expression of the names a workload's controller gives its pods: a Deployment's
// <name>-<pod-template-hash>-<5 letters>, a ReplicaSet's and a DaemonSet's <name>-<5 letters>, a StatefulSet's
// <name>-<ordinal>. "<name>-.+" would also take a sibling's pods (cart, cart-api). A Deployment's hash is read as
// tool-server's ownsObject and k8s-service's anomaly.PodPattern read it.
import { escapeRegex } from '@/utils/promString'

// the letters the API server generates names from
const LETTERS = '[bcdfghjklmnpqrstvwxz2456789]'
// a pod template hash is a number written in decimal, each digit then made one of these
const HASH_LETTER = '[456789bcdf]'
// a short one without a digit is a sibling's name part (cart-db)
const HASH = `(?:${HASH_LETTER}{4,10}|[4-9]${HASH_LETTER}{1,2}|[bcdf][4-9]${HASH_LETTER}?|[bcdf]{2}[4-9])`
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
  if (room > 10) return `${escapeRegex(head)}${HASH}-${random}`
  return `${escapeRegex(head)}(?:${HASH}-|${HASH_LETTER}{${room}})${random}`
}
