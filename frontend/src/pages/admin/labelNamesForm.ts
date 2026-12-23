import type { ClusterLabelNames, ClusterLabelNamesPatch, LogStoreKindName } from '@/services/api/clusters'

// Edit cluster's "Label names": the label and attribute names this cluster's collector writes, where they differ from the
// install's. The form holds text; the patch holds only what changed. An empty field is the install's name, and a signal with
// every field empty is no names at all. The grammar below is a hint for the person typing: the server checks the same and
// is the one that decides.

export type LabelSignal = 'logs' | 'traces' | 'profiles' | 'metrics'
export const LABEL_SIGNALS: LabelSignal[] = ['logs', 'traces', 'profiles', 'metrics']

export type PodInMetadata = 'install' | 'on' | 'off'

export interface LabelNamesForm {
  logs: { kind: LogStoreKindName | ''; cluster: string; namespace: string; pod: string; container: string; service: string; podInMetadata: PodInMetadata }
  traces: { cluster: string; namespace: string }
  profiles: { cluster: string; namespace: string; service: string }
  metrics: { cluster: string }
}

export const NAME_FIELDS: Record<LabelSignal, string[]> = {
  logs: ['cluster', 'namespace', 'pod', 'container', 'service'],
  traces: ['cluster', 'namespace'],
  profiles: ['cluster', 'namespace', 'service'],
  metrics: ['cluster'],
}

const podInMetadataOf = (v: boolean | null | undefined): PodInMetadata => (v === true ? 'on' : v === false ? 'off' : 'install')

export function formOf(stored: ClusterLabelNames | undefined): LabelNamesForm {
  const l = stored?.logs
  const t = stored?.traces
  const p = stored?.profiles
  const m = stored?.metrics
  return {
    logs: { kind: l?.kind ?? '', cluster: l?.cluster ?? '', namespace: l?.namespace ?? '', pod: l?.pod ?? '', container: l?.container ?? '', service: l?.service ?? '', podInMetadata: podInMetadataOf(l?.pod_in_metadata) },
    traces: { cluster: t?.cluster ?? '', namespace: t?.namespace ?? '' },
    profiles: { cluster: p?.cluster ?? '', namespace: p?.namespace ?? '', service: p?.service ?? '' },
    metrics: { cluster: m?.cluster ?? '' },
  }
}

// The names a signal of the form says, as the server stores them; null when the signal has none.
// A log store kind with no name beside it is no names, and names with no kind take the kind of this cluster's log store.
export function groupOf(signal: LabelSignal, form: LabelNamesForm, defaultKind: LogStoreKindName): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  const fields = form[signal] as Record<string, string>
  for (const f of NAME_FIELDS[signal]) {
    const v = (fields[f] ?? '').trim()
    if (v !== '') out[f] = v
  }
  if (signal === 'logs') {
    const pm = form.logs.podInMetadata
    if (pm !== 'install') out.pod_in_metadata = pm === 'on'
  }
  if (Object.keys(out).length === 0) return null
  if (signal === 'logs') out.kind = form.logs.kind || defaultKind
  return out
}

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
function sorted(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : 1)))
}

// The signals the person changed, as the `label_names` of a PATCH: the signal's names when it has some, null to clear it.
// Nothing changed is undefined, so the key is not sent.
export function labelNamesPatch(stored: ClusterLabelNames | undefined, form: LabelNamesForm, defaultKind: LogStoreKindName): ClusterLabelNamesPatch | undefined {
  const was = formOf(stored)
  const patch: Record<string, unknown> = {}
  for (const s of LABEL_SIGNALS) {
    const now = groupOf(s, form, defaultKind)
    if (same(now, groupOf(s, was, defaultKind))) continue
    patch[s] = now
  }
  return Object.keys(patch).length > 0 ? (patch as ClusterLabelNamesPatch) : undefined
}

export function clearSignal(form: LabelNamesForm, signal: LabelSignal): LabelNamesForm {
  return { ...form, [signal]: formOf(undefined)[signal] }
}

const LOKI = /^[a-zA-Z_][a-zA-Z0-9_]*$/
const VICTORIALOGS = /^[A-Za-z_][A-Za-z0-9_.]*$/
const TRACE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const PROFILE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const METRIC = /^[a-zA-Z_][a-zA-Z0-9_]*$/

export type LabelProblem = { signal: LabelSignal; field: string; reason: 'chars' | 'reserved' | 'long' | 'same' | 'pod' }

function grammarOf(signal: LabelSignal, kind: LogStoreKindName): RegExp {
  if (signal === 'logs') return kind === 'victorialogs' ? VICTORIALOGS : LOKI
  if (signal === 'traces') return TRACE
  if (signal === 'profiles') return PROFILE
  return METRIC
}

// What the server would refuse in what is typed, one problem per field. It is the server's rule written again for the
// screen (services/pkg/cluster labelnames.go); a name this passes can still be refused there.
export function labelProblems(form: LabelNamesForm, defaultKind: LogStoreKindName): LabelProblem[] {
  const out: LabelProblem[] = []
  for (const s of LABEL_SIGNALS) {
    const fields = form[s] as Record<string, string>
    const kind = s === 'logs' ? form.logs.kind || defaultKind : defaultKind
    const seen = new Map<string, string>()
    for (const f of NAME_FIELDS[s]) {
      const v = (fields[f] ?? '').trim()
      if (v === '') continue
      if (v.length > 100) out.push({ signal: s, field: f, reason: 'long' })
      else if (v.startsWith('__')) out.push({ signal: s, field: f, reason: 'reserved' })
      else if (!grammarOf(s, kind).test(v)) out.push({ signal: s, field: f, reason: 'chars' })
      else if (s === 'profiles' && v === 'pod') out.push({ signal: s, field: f, reason: 'pod' })
      else if ((s !== 'logs' || f !== 'service') && seen.has(v)) out.push({ signal: s, field: f, reason: 'same' })
      seen.set(v, f)
    }
  }
  return out
}

export function problemOf(problems: LabelProblem[], signal: LabelSignal, field: string): LabelProblem | undefined {
  return problems.find((p) => p.signal === signal && p.field === field)
}
