// The regular expression of the names a workload's controller gives its pods: a Deployment's
// <name>-<pod-template-hash>-<5 letters>, a ReplicaSet's and a DaemonSet's <name>-<5 letters>, a StatefulSet's
// <name>-<ordinal>. "<name>-.+" would also take a sibling's pods (cart, cart-api). A Deployment's hash is read as
// tool-server's ownsObject reads it, stricter than k8s-service's anomaly.PodPattern (which takes cart-db's for cart).
import { escapeRegex } from '@/utils/promString'

// the letters the API server generates names from
const LETTERS = '[bcdfghjklmnpqrstvwxz2456789]'
const CONSONANTS = '[bcdfghjklmnpqrstvwxz]'
const DIGITS = '[2456789]'
// a pod template hash: a short one without a digit is a sibling's name part (cart-db)
const HASH = `(?:${LETTERS}{4,10}|${CONSONANTS}{0,2}${DIGITS}${LETTERS}{0,2})`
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
  return `${escapeRegex(head)}(?:${HASH}-|${LETTERS}{${room}})${random}`
}
