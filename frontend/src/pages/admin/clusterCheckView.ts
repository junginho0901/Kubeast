import type { CheckFix, CheckRow, CheckSection, CheckState, ClusterLabelNamesPatch, ConnectionCheck } from '@/services/api/clusters'
import { LABEL_SIGNALS, NAME_FIELDS, type LabelSignal } from './labelNamesForm'

// What the Connection check window draws from the answer of GET /cluster/connection-check: the words and look of each
// state, the title of each row, the sections in the order the server lists them, the link to the page that says why,
// and when Run again opens. Nothing here asks the server.

export type CheckTone = 'good' | 'attention' | 'bad' | 'muted'
export type CheckIcon = 'ok' | 'warn' | 'missing' | 'off' | 'unchecked' | 'manual'

export interface StateView {
  tone: CheckTone
  icon: CheckIcon
  key: string
  label: string
}

const STATES: Record<CheckState, StateView> = {
  ok: { tone: 'good', icon: 'ok', key: 'cluster.check.state.ok', label: 'OK' },
  warn: { tone: 'attention', icon: 'warn', key: 'cluster.check.state.warn', label: 'Warning' },
  missing: { tone: 'bad', icon: 'missing', key: 'cluster.check.state.missing', label: 'Missing' },
  off: { tone: 'muted', icon: 'off', key: 'cluster.check.state.off', label: 'Off' },
  unchecked: { tone: 'attention', icon: 'unchecked', key: 'cluster.check.state.unchecked', label: 'Not checked' },
  manual: { tone: 'muted', icon: 'manual', key: 'cluster.check.state.manual', label: 'Check by hand' },
}

// A state the server adds later reads as not checked rather than as a pass.
export function stateView(state: string, unanswered = false): StateView {
  if (unanswered && state === 'missing') return { ...STATES.missing, key: 'cluster.check.state.unanswered', label: 'No answer' }
  return STATES[state as CheckState] ?? STATES.unchecked
}

export const TONE_CLASS: Record<CheckTone, string> = {
  good: 'text-fg-positive',
  attention: 'text-fg-warning',
  bad: 'text-fg-critical',
  muted: 'text-fg-neutral-muted',
}

const ROW_TITLES: Record<string, string> = {
  api_server: 'API server',
  kube_system_uid: 'kube-system Namespace UID',
  credential_identity: 'Credential identity',
  server_version_needs: 'Server version',
  viewer_reads: 'Read group lists Pods',
  viewer_no_secrets: 'Read group cannot read Secrets',
  operator_writes: 'Write group patches Deployments',
  admin_all: 'Admin group creates ClusterRoleBindings',
  cache_rbac_watch: 'Cache watches RBAC objects',
  custom_role_groups: 'Custom role groups',
  investigator: 'Investigator group',
  flowschemas: 'FlowSchemas',
  shared_read_checks: 'Shared read checks',
  rbac_groups: 'Group impersonation',
  metrics_server: 'metrics-server',
  prometheus: 'Prometheus',
  metric_presence: 'Metrics Kubeast reads',
  node_label_match: 'Node labels',
  aws_exporter: 'CloudWatch exporter',
  opencost: 'OpenCost',
  log_store: 'Log store',
  log_labels: 'Log labels',
  trace_store: 'Trace store',
  trace_attributes: 'Trace attributes',
  crds: 'Optional CRDs',
}

export const KNOWN_ROW_IDS = Object.keys(ROW_TITLES)

const STORE_NAMES: Record<string, string> = { prometheus: 'Prometheus', opencost: 'OpenCost', loki: 'Loki' }

export interface RowTitle {
  key: string
  label: string
  vars?: Record<string, string>
}

// The title of a row: a known id has its own, viewer_proxy_* names its store (the row's `store`, not a guess from the id),
// switch_* names the switch, and an id this screen does not know is shown as the server wrote it.
export function rowTitle(row: Pick<CheckRow, 'id' | 'store'>): RowTitle {
  if (ROW_TITLES[row.id]) return { key: `cluster.check.row.${row.id}`, label: ROW_TITLES[row.id] }
  if (row.id.startsWith('viewer_proxy_')) {
    const store = row.store || row.id.slice('viewer_proxy_'.length)
    return { key: 'cluster.check.row.viewer_proxy', label: 'Read proxy to {{store}}', vars: { store: STORE_NAMES[store] ?? store } }
  }
  if (row.id.startsWith('switch_')) {
    return { key: 'cluster.check.row.switch', label: 'Switch: {{name}}', vars: { name: row.id.slice('switch_'.length) } }
  }
  return { key: '', label: row.id }
}

const SECTION_TITLES: Record<string, string> = {
  connection: 'Connection',
  rbac: 'RBAC',
  stores: 'Stores and metrics',
  switches: 'Kubeast switches',
}

export function sectionTitle(id: string): { key: string; label: string } {
  return SECTION_TITLES[id] ? { key: `cluster.check.section.${id}`, label: SECTION_TITLES[id] } : { key: '', label: id }
}

export const SECTION_IDS = Object.keys(SECTION_TITLES)

// The server's order stands; a section this screen does not know stays after the known ones.
export function orderedSections(sections: CheckSection[] | undefined): CheckSection[] {
  const list = (sections ?? []).filter((s) => Array.isArray(s.rows))
  const rank = (id: string) => {
    const i = SECTION_IDS.indexOf(id)
    return i < 0 ? SECTION_IDS.length : i
  }
  return list.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.id) - rank(b.s.id) || a.i - b.i).map((x) => x.s)
}

export interface Summary {
  counts: Record<CheckState, number>
  // rows that need an action: missing and warning
  attention: number
  // rows the check could not decide: not checked and by hand
  open: number
}

export function summarize(sections: CheckSection[] | undefined): Summary {
  const counts: Record<CheckState, number> = { ok: 0, warn: 0, missing: 0, off: 0, unchecked: 0, manual: 0 }
  for (const s of sections ?? []) for (const r of s.rows ?? []) counts[stateView(r.state).icon]++
  return { counts, attention: counts.missing + counts.warn, open: counts.unchecked + counts.manual }
}

export const FIX_KINDS: Record<CheckFix['kind'], { key: string; label: string }> = {
  yaml: { key: 'cluster.check.fix.yaml', label: 'Apply this YAML to the cluster' },
  values: { key: 'cluster.check.fix.values', label: 'Add this to your Helm values' },
  command: { key: 'cluster.check.fix.command', label: 'Run this command' },
}

export function fixKind(kind: string): { key: string; label: string } {
  return FIX_KINDS[kind as CheckFix['kind']] ?? FIX_KINDS.command
}

// The docs of the release this console is: the tag the release build gave it in VITE_KUBEAST_VERSION (the tag as pushed,
// v0.9.0, or 0.9.0). A build without one (development, a checkout) cannot say which tag its pages are at and reads main.
export function docsBase(version: string | undefined = import.meta.env.VITE_KUBEAST_VERSION): string {
  const v = (version ?? '').trim()
  const tag = /^v?(\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)$/.exec(v)
  return `https://github.com/junginho0901/Kubeast/blob/${tag ? `v${tag[1]}` : 'main'}/docs/`
}

export const DOCS_BASE = docsBase()

// The page of a fix: the Korean one when the console is in Korean and the server named it, else the English one.
export function docUrl(fix: Pick<CheckFix, 'doc' | 'doc_ko'>, language: string | undefined, base: string = DOCS_BASE): string | null {
  const ko = (language ?? '').toLowerCase().startsWith('ko') && fix.doc_ko
  if (ko) return `${base}ko/${encodeURI(fix.doc_ko as string)}`
  return fix.doc ? `${base}${fix.doc}` : null
}

// The cluster a registration from the CLI tab just made, once the list holds it: its Check opens then.
export function clusterToCheck<T extends { id: string }>(id: string | null, clusters: T[]): T | null {
  return id ? (clusters.find((c) => c.id === id) ?? null) : null
}

// The server keeps an answer for 30 seconds, so Run again is never shut for longer than that whatever this browser's clock says.
export const ANSWER_STANDS_SECONDS = 30

// Whole seconds until Run again opens (0 = open now). A time that cannot be read opens it, so a bad answer cannot lock it,
// and a clock running late cannot keep it shut past the time an answer stands.
export function runAgainWait(freshUntil: string | undefined, nowMs: number): number {
  const until = freshUntil ? Date.parse(freshUntil) : NaN
  if (Number.isNaN(until)) return 0
  return Math.min(ANSWER_STANDS_SECONDS, Math.max(0, Math.ceil((until - nowMs) / 1000)))
}

// Seconds since the cluster was asked, for "Answer from N s ago".
export function answerAge(checkedAt: string | undefined, nowMs: number): number | null {
  const at = checkedAt ? Date.parse(checkedAt) : NaN
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((nowMs - at) / 1000))
}

// Screen names stay English in every language.
const SIGNAL_NAMES: Record<LabelSignal, string> = { logs: 'Logs', traces: 'Traces', profiles: 'Profiles', metrics: 'Metrics' }
const KIND_NAMES: Record<string, string> = { loki: 'Loki', victorialogs: 'VictoriaLogs' }
const POD_IN_METADATA_NAME = 'pod in structured metadata'

export interface SuggestLine {
  signal: LabelSignal
  title: string
  // the names the row suggests, each as `field → name`; null clears the signal's names
  pairs: string[] | null
}

// What "Use for this cluster" would save, one line per signal, in the order the Edit window has them. A suggestion this
// screen cannot read (a signal or a field it does not know) leaves that part out; a suggestion with nothing left is no lines.
export function suggestLines(suggest: ClusterLabelNamesPatch | undefined): SuggestLine[] {
  const out: SuggestLine[] = []
  if (!suggest || typeof suggest !== 'object') return out
  for (const signal of LABEL_SIGNALS) {
    if (!(signal in suggest)) continue
    const group = suggest[signal] as Record<string, unknown> | null | undefined
    if (group === null) {
      out.push({ signal, title: SIGNAL_NAMES[signal], pairs: null })
      continue
    }
    if (typeof group !== 'object') continue
    const pairs = NAME_FIELDS[signal]
      .filter((f) => typeof group[f] === 'string' && group[f] !== '')
      .map((f) => `${f} → ${group[f] as string}`)
    if (signal === 'logs' && typeof group.pod_in_metadata === 'boolean') pairs.push(`${POD_IN_METADATA_NAME} → ${group.pod_in_metadata ? 'on' : 'off'}`)
    if (pairs.length === 0) continue
    const kind = signal === 'logs' && typeof group.kind === 'string' ? KIND_NAMES[group.kind] : undefined
    out.push({ signal, title: kind ? `${SIGNAL_NAMES[signal]} (${kind})` : SIGNAL_NAMES[signal], pairs })
  }
  return out
}

// The window offers the suggestion only to someone who may save it, and only a row that carries one the screen can read.
// The suggestion is sent as it came, so it is offered only when the window can show every part of it.
function everyPartReadable(suggest: unknown): boolean {
  if (!suggest || typeof suggest !== 'object') return false
  for (const [signal, group] of Object.entries(suggest)) {
    if (!LABEL_SIGNALS.includes(signal as LabelSignal)) return false
    if (group === null) continue
    if (typeof group !== 'object') return false
    const known = signal === 'logs' ? [...NAME_FIELDS.logs, 'kind', 'pod_in_metadata'] : NAME_FIELDS[signal as LabelSignal]
    if (Object.keys(group).some((k) => !known.includes(k))) return false
  }
  return true
}

export function canUseNames(has: (perm: string) => boolean, row: Pick<CheckRow, 'suggest'>): boolean {
  return has('admin.clusters.update') && everyPartReadable(row.suggest) && suggestLines(row.suggest).length > 0
}

// The window asks again this long after the names were saved: the other servers take a changed cluster's names within 5 s.
export const ASK_AGAIN_AFTER_SAVE_MS = 5_000

// Who sees the Check button: those who register or edit clusters, as the route asks (admin keys are global).
export function canCheck(has: (perm: string) => boolean): boolean {
  return has('admin.clusters.create') || has('admin.clusters.update')
}

export function answerOf(data: ConnectionCheck | undefined): ConnectionCheck | null {
  return data && Array.isArray(data.sections) ? data : null
}
