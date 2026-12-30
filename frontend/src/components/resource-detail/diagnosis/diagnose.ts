// What is wrong with a Pod or a workload, said only from what its describe answer holds. Nothing is read here: a rule
// that has no answer to read (the describe failed, the events could not be listed) says nothing, and the section never
// says that nothing is wrong.

type Fields = Record<string, any>

export type DiagnosisCode =
  | 'waiting' | 'last_exit' | 'image' | 'unscheduled' | 'not_ready' | 'failed' | 'terminating'
  | 'rollout' | 'unavailable' | 'job_failed' | 'paused' | 'warning_event'
export type DiagnosisSeverity = 'critical' | 'warning' | 'info'

/** A line of facts: the English text with {{name}} places, and the values the screen puts in its own words. */
export interface DiagnosisFact { key: string; en: string; values?: Record<string, string | number> }

/** Where a line leads. `logs` with `previous` is the previous container's log; the toggle for it is the Logs section's. */
export interface DiagnosisAction {
  kind: 'logs' | 'container' | 'secret' | 'pvc' | 'node' | 'events' | 'pod'
  name?: string
  container?: string
  previous?: boolean
}

export interface DiagnosisItem {
  code: DiagnosisCode
  severity: DiagnosisSeverity
  container?: string
  /** the cluster's word for it (a waiting reason, an exit reason, an event reason), as it wrote it */
  reason?: string
  /** the cluster's message, as it wrote it */
  message?: string
  facts: DiagnosisFact[]
  actions: DiagnosisAction[]
}

export interface Diagnosis {
  items: DiagnosisItem[]
  /** items past the eight shown */
  omitted: number
  /** why the events could not be listed */
  eventsError?: string
  // the events the findings were made from were read before the read that failed
  eventsReadBefore?: boolean
  /** why the pods of an unavailable workload could not be listed */
  podsError?: string
}

export const MAX_ITEMS = 8
const MAX_EVENTS = 3
const MAX_PODS = 3
const MAX_LINKS = 3

export const CODE_EN: Record<DiagnosisCode, string> = {
  waiting: 'Container waiting',
  last_exit: 'Container restarted',
  image: 'Image cannot be pulled',
  unscheduled: 'Not scheduled',
  not_ready: 'Not ready',
  failed: 'Pod failed',
  terminating: 'Stuck terminating',
  rollout: 'Rollout',
  unavailable: 'Not all replicas ready',
  job_failed: 'Job failed',
  paused: 'Paused',
  warning_event: 'Warning event',
}

const IMAGE_REASONS = new Set(['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName'])
const NOT_A_PROBLEM = new Set(['ContainerCreating', 'PodInitializing'])
const CLOCK_ROOM_MS = 60_000
const RANK: Record<DiagnosisSeverity, number> = { critical: 0, warning: 1, info: 2 }

const list = (v: unknown): Fields[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const time = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : 0
}

export function fillFact(fact: DiagnosisFact): string {
  return fact.en.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(fact.values?.[k] ?? ''))
}

/** How long, in the short form the drawer's other ages use. */
export function ageText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d`
}

/** The container a field path like `spec.containers{istio-proxy}` names (also init and ephemeral containers), else null. */
export function containerOfFieldPath(v: unknown): string | null {
  const m = typeof v === 'string' ? /^spec\.(?:initContainers|containers|ephemeralContainers)\{([^}]+)\}$/.exec(v) : null
  return m ? m[1] : null
}

const fact = (key: string, en: string, values?: Record<string, string | number>): DiagnosisFact => ({ key: `diagnosis.fact.${key}`, en, values })

// Warning events the earlier rules did not use, the newest three.
function warningEvents(events: unknown, used: Set<unknown>): DiagnosisItem[] {
  return list(events)
    .filter((e) => e.type === 'Warning' && !used.has(e))
    .sort((a, b) => time(b.last_timestamp) - time(a.last_timestamp))
    .slice(0, MAX_EVENTS)
    .map((e) => {
      const count = Number(e.count) || 1
      return {
        code: 'warning_event' as const,
        severity: 'warning' as const,
        reason: str(e.reason) || undefined,
        message: str(e.message) || undefined,
        facts: [
          ...(count > 1 ? [fact('eventCount', 'Seen {{n}}×', { n: count })] : []),
          ...(str(e.last_timestamp) ? [fact('eventLast', 'Last {{at}}', { at: str(e.last_timestamp) })] : []),
        ],
        actions: [{ kind: 'events' as const }],
      }
    })
}

function finish(items: DiagnosisItem[], d: Fields | undefined, extra: Partial<Diagnosis> = {}): Diagnosis {
  const sorted = items.map((item, i) => ({ item, i })).sort((a, b) => RANK[a.item.severity] - RANK[b.item.severity] || a.i - b.i).map((x) => x.item)
  const eventsError = str(d?.events_error) || undefined
  return { items: sorted.slice(0, MAX_ITEMS), omitted: Math.max(0, sorted.length - MAX_ITEMS), ...(eventsError ? { eventsError } : {}), ...(eventsError && Array.isArray(d?.events) ? { eventsReadBefore: true } : {}), ...extra }
}

const claimNames = (d: Fields): string[] => {
  const names = list(d.volumes).map((v) => str(v.pvc) || str(v.persistentVolumeClaim?.claimName)).filter(Boolean)
  return [...new Set(names)]
}

/** The Pod drawer's findings. `spec` is the object's spec where the drawer holds it (the describe answer has no affinity). */
export function diagnosePod(d: Fields | undefined, opts: { now: number; spec?: Fields }): Diagnosis {
  if (!d || typeof d !== 'object') return { items: [], omitted: 0 }
  const items: DiagnosisItem[] = []
  const used = new Set<unknown>()
  const events = Array.isArray(d.events) ? d.events : undefined
  const containers = list(d.containers)
  const initContainers = list(d.init_containers)
  const pullSecrets = Array.isArray(d.image_pull_secrets) ? (d.image_pull_secrets as unknown[]).filter((s): s is string => typeof s === 'string' && !!s) : undefined

  for (const [init, group] of [[true, initContainers], [false, containers]] as const) {
    for (const c of group) {
      const w = c.state?.waiting
      const reason = str(w?.reason)
      if (!reason || NOT_A_PROBLEM.has(reason)) continue
      const name = str(c.name)
      const facts: DiagnosisFact[] = init ? [fact('initContainer', 'Init container')] : []
      const actions: DiagnosisAction[] = []
      if (IMAGE_REASONS.has(reason)) {
        if (str(c.image)) facts.push(fact('image', 'Image {{image}}', { image: str(c.image) }))
        if (pullSecrets) {
          if (pullSecrets.length > 0) facts.push(fact('pullSecrets', 'Image pull Secrets {{names}}', { names: pullSecrets.join(', ') }))
          else facts.push(fact('noPullSecrets', 'The Pod names no image pull Secret'))
          for (const n of pullSecrets.slice(0, MAX_LINKS)) actions.push({ kind: 'secret', name: n })
        }
        items.push({ code: 'image', severity: 'critical', container: name, reason, message: str(w.message) || undefined, facts, actions })
        continue
      }
      actions.push({ kind: 'container', container: name })
      if (reason === 'CrashLoopBackOff') actions.push({ kind: 'logs', container: name, previous: true })
      const severity: DiagnosisSeverity = /BackOff|Err|Invalid|CreateContainer|RunContainer/.test(reason) ? 'critical' : 'warning'
      items.push({ code: 'waiting', severity, container: name, reason, message: str(w.message) || undefined, facts, actions })
    }
  }

  for (const c of containers) {
    const ended = c.last_state?.terminated
    if (!ended || !(Number(c.restart_count) > 0)) continue
    const exitReason = str(ended.reason)
    if (Number(ended.exit_code) === 0 && exitReason !== 'OOMKilled') continue
    const name = str(c.name)
    const facts: DiagnosisFact[] = []
    if (ended.exit_code != null) facts.push(fact('exitCode', 'Exit code {{code}}', { code: Number(ended.exit_code) }))
    if (str(ended.finished_at)) facts.push(fact('endedAt', 'Ended {{at}}', { at: str(ended.finished_at) }))
    facts.push(fact('restarts', 'Restarts: {{n}}', { n: Number(c.restart_count) }))
    if (exitReason === 'OOMKilled') {
      const limit = str(c.resources?.limits?.memory) || str(c.limits?.memory)
      if (limit) facts.push(fact('memoryLimit', 'Memory limit {{limit}}', { limit }))
      else if (c.resources && typeof c.resources === 'object') facts.push(fact('noMemoryLimit', 'The container sets no memory limit'))
    }
    const healthyNow = !!c.state?.running && c.ready === true
    items.push({
      code: 'last_exit',
      severity: healthyNow ? 'info' : 'warning',
      container: name,
      reason: exitReason || undefined,
      message: str(ended.message) || undefined,
      facts,
      actions: [{ kind: 'logs', container: name, previous: true }, { kind: 'container', container: name }],
    })
  }

  const scheduled = list(d.conditions).find((c) => c.type === 'PodScheduled' && c.status === 'False')
  if (scheduled) {
    const facts: DiagnosisFact[] = []
    const selector = d.node_selector && typeof d.node_selector === 'object' ? Object.keys(d.node_selector).length : 0
    if (selector > 0) facts.push(fact('nodeSelector', "Labels in the Pod's node selector: {{n}}", { n: selector }))
    if (opts.spec?.affinity && typeof opts.spec.affinity === 'object' && Object.keys(opts.spec.affinity).length > 0) facts.push(fact('affinity', 'The Pod has affinity rules'))
    const claims = claimNames(d)
    if (claims.length > 0) facts.push(fact('claims', 'The Pod uses PVCs {{names}}', { names: claims.join(', ') }))
    // the condition says what the scheduler's FailedScheduling events say: one line, not two
    for (const e of list(events)) if (e.reason === 'FailedScheduling') used.add(e)
    items.push({
      code: 'unscheduled',
      severity: 'critical',
      reason: str(scheduled.reason) || undefined,
      message: str(scheduled.message) || undefined,
      facts,
      actions: claims.slice(0, MAX_LINKS).map((name) => ({ kind: 'pvc' as const, name })),
    })
  }

  if (d.phase === 'Running') {
    const unhealthy = list(events).filter((e) => e.reason === 'Unhealthy').sort((a, b) => time(b.last_timestamp) - time(a.last_timestamp))
    const notReady = containers.filter((c) => c.ready === false && c.state?.running)
    for (const c of notReady) {
      // An Unhealthy event belongs to the container its field path names. With no field path the container is not known:
      // it goes on this one only when it is the one container that is not ready, else it stays a warning line of its own.
      const event = unhealthy.find((e) => {
        const named = containerOfFieldPath(e.field_path)
        return named !== null ? named === str(c.name) : notReady.length === 1
      })
      if (event) used.add(event)
      items.push({
        code: 'not_ready',
        severity: 'warning',
        container: str(c.name),
        reason: event ? str(event.reason) || undefined : undefined,
        message: event ? str(event.message) || undefined : undefined,
        facts: [fact('runningNotReady', 'The container is running and not ready')],
        actions: [{ kind: 'events' }],
      })
    }
  }

  if (d.phase === 'Failed') {
    const status = str(d.status)
    items.push({
      code: 'failed',
      severity: 'critical',
      reason: str(d.status_reason) || undefined,
      message: str(d.status_message) || undefined,
      facts: status && status !== 'Failed' ? [fact('status', 'Status {{status}}', { status })] : [],
      actions: str(d.node_name) ? [{ kind: 'node', name: str(d.node_name) }] : [],
    })
  }

  const deleting = time(d.deletion_timestamp)
  // the deletion time is the cluster's clock and `now` the browser's: a minute of room before a pod is called stuck
  if (deleting > 0 && deleting + CLOCK_ROOM_MS < opts.now) {
    const finalizers = Array.isArray(d.finalizers) ? (d.finalizers as unknown[]).filter((f): f is string => typeof f === 'string' && !!f) : []
    items.push({
      code: 'terminating',
      severity: 'warning',
      facts: [
        fact('terminatingFor', 'Past its deletion time for {{age}}', { age: ageText(opts.now - deleting) }),
        ...(finalizers.length > 0 ? [fact('finalizers', 'Finalizers {{names}}', { names: finalizers.join(', ') })] : []),
      ],
      actions: [],
    })
  }

  items.push(...warningEvents(events, used))
  return finish(items, d)
}

const ownsReplicas = (kind: string) => ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(kind)

/** The workload drawer's findings. `replicas` is what the Replicas section counts, only where it counted. */
export function diagnoseWorkload(
  kind: string,
  d: Fields | undefined,
  opts: { replicas?: { desired: number; ready: number } | null; pods?: Array<{ name: string; status?: string }> | null; podsError?: string; conditions?: Fields[] },
): Diagnosis {
  if (!d || typeof d !== 'object') return { items: [], omitted: 0 }
  const items: DiagnosisItem[] = []
  const conditions = opts.conditions ?? list(d.conditions)

  for (const c of conditions) {
    const bad = (c.type === 'Progressing' && c.status === 'False') || (c.type === 'ReplicaFailure' && c.status === 'True')
    if (!bad) continue
    items.push({ code: 'rollout', severity: 'critical', reason: str(c.reason) || undefined, message: str(c.message) || undefined, facts: [fact('condition', 'Condition {{type}} is {{status}}', { type: str(c.type), status: str(c.status) })], actions: [] })
  }

  const r = opts.replicas
  if (r && ownsReplicas(kind) && r.desired > r.ready) {
    const facts = [fact('readyOf', '{{ready}} of {{desired}} ready', { ready: r.ready, desired: r.desired })]
    const actions: DiagnosisAction[] = []
    for (const p of (opts.pods ?? []).slice(0, MAX_PODS)) {
      facts.push(fact('podStatus', 'Pod {{name}} is {{status}}', { name: p.name, status: p.status || '-' }))
      actions.push({ kind: 'pod', name: p.name })
    }
    if (opts.podsError) facts.push(fact('podsFailed', 'The Pods could not be listed: {{reason}}', { reason: opts.podsError }))
    items.push({ code: 'unavailable', severity: r.ready === 0 ? 'critical' : 'warning', facts, actions })
  }

  if (kind === 'Job') {
    const failed = conditions.find((c) => c.type === 'Failed' && c.status === 'True')
    if (failed) items.push({ code: 'job_failed', severity: 'critical', reason: str(failed.reason) || undefined, message: str(failed.message) || undefined, facts: [], actions: [] })
  }

  if (d.paused === true) items.push({ code: 'paused', severity: 'info', facts: [fact('rolloutPaused', 'The rollout is paused')], actions: [] })
  if (kind === 'CronJob' && d.suspend === true) items.push({ code: 'paused', severity: 'info', facts: [fact('suspended', 'The CronJob is suspended')], actions: [] })

  items.push(...warningEvents(Array.isArray(d.events) ? d.events : undefined, new Set()))
  return finish(items, d, opts.podsError ? { podsError: opts.podsError } : {})
}

/** The chat layer: at most eight lines, in English, the cluster's words kept. */
export function diagnosisLayer(diagnosis: Diagnosis | undefined) {
  if (!diagnosis) return undefined
  const lines = diagnosis.items.map((item) => ({
    code: item.code,
    severity: item.severity,
    ...(item.container ? { container: item.container } : {}),
    text: [CODE_EN[item.code], item.reason, item.message, ...item.facts.map(fillFact)].filter(Boolean).join(' | '),
  }))
  const notes = [
    ...(diagnosis.eventsError ? [`Could not read the events${diagnosis.eventsReadBefore ? ' again' : ''}: ${diagnosis.eventsError}`] : []),
    ...(diagnosis.podsError ? [`Could not list the Pods: ${diagnosis.podsError}`] : []),
    ...(diagnosis.omitted > 0 ? [`${diagnosis.omitted} more findings not listed`] : []),
  ]
  if (lines.length === 0 && notes.length === 0) return undefined
  return { diagnosis: lines, ...(notes.length > 0 ? { diagnosis_notes: notes } : {}) }
}

/** The selector of a workload as the API server reads one, for the Pods read; undefined where it cannot be written. */
export function labelSelectorText(matchLabels: Record<string, string> | undefined, expressions: unknown): string | undefined {
  const parts = Object.entries(matchLabels ?? {}).map(([k, v]) => `${k}=${v}`)
  for (const e of list(expressions)) {
    const key = str(e.key)
    const values = Array.isArray(e.values) ? e.values.join(',') : ''
    if (!key) return undefined
    if (e.operator === 'In') parts.push(`${key} in (${values})`)
    else if (e.operator === 'NotIn') parts.push(`${key} notin (${values})`)
    else if (e.operator === 'Exists') parts.push(key)
    else if (e.operator === 'DoesNotExist') parts.push(`!${key}`)
    else return undefined
  }
  return parts.length > 0 ? parts.join(',') : undefined
}

/** The section's title: "What is wrong" while a finding is a warning or worse, else a plain "Notes" (a pod that restarted once and is healthy now is not wrong). */
export function diagnosisTitle(d: Pick<Diagnosis, 'items'>): { key: string; en: string } {
  return d.items.some((i) => i.severity !== 'info') ? { key: 'diagnosis.title', en: 'What is wrong' } : { key: 'diagnosis.titleNotes', en: 'Notes' }
}
