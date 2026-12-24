// Kinds many objects share: drawn when a line reaches them, but a walk does not go on through them, or one
// ServiceAccount would bring in every workload of its namespace.
export const SHARED_KINDS: ReadonlySet<string> = new Set([
  'ServiceAccount', 'ConfigMap', 'Secret', 'StorageClass', 'PersistentVolume', 'Role', 'ClusterRole', 'NetworkPolicy',
])

interface Box { id: string; kind: string }
interface Line { source: string; target: string }

// relatedOf: the boxes that matched and every box joined to them by a line, in either direction. `boxes` and `lines` are
// the ones the kind and line filters let through, so a kind or a line type switched off is not walked. A matched box of
// a shared kind brings in only the boxes right next to it.
export function relatedOf(boxes: Box[], lines: Line[], matched: Set<string>): Set<string> {
  const kind = new Map(boxes.map((b) => [b.id, b.kind]))
  const next = new Map<string, string[]>()
  for (const l of lines) {
    if (!kind.has(l.source) || !kind.has(l.target)) continue
    ;(next.get(l.source) ?? next.set(l.source, []).get(l.source)!).push(l.target)
    ;(next.get(l.target) ?? next.set(l.target, []).get(l.target)!).push(l.source)
  }
  const keep = new Set<string>()
  const queued = new Set<string>()
  const queue: string[] = []
  for (const id of matched) {
    if (!kind.has(id)) continue
    keep.add(id)
    if (SHARED_KINDS.has(kind.get(id)!)) {
      for (const n of next.get(id) ?? []) keep.add(n)
    } else if (!queued.has(id)) {
      queued.add(id)
      queue.push(id)
    }
  }
  for (let i = 0; i < queue.length; i++) {
    for (const n of next.get(queue[i]) ?? []) {
      keep.add(n)
      if (!SHARED_KINDS.has(kind.get(n)!) && !queued.has(n)) {
        queued.add(n)
        queue.push(n)
      }
    }
  }
  return keep
}
