import { execSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// Every drawer's numbers are the cluster's: for each object of namespace e2e-numbers on `self` (the list check's
// fixture, made here and removed after) and for the node, the drawer's rows, summary badges, "(n)" counts and
// tables hold what the object says, what kubectl prints of it (the API server's Table, kubectl's printEvent rules) or
// what its ResourceQuota counts, and every drawer but the node's has its Events section — "None" when kubectl lists no
// event about the object. A drawer is read until it matches or 20 s pass, then
// every difference is listed (expect.soft), and a number on a drawer that nothing here compares fails too. A Service
// drawer's backend pod usage names exactly the pods of its ready endpoints in its Prometheus reads (the answers stood in),
// and the server's sum of it is what the drawer's queries answer — on default, whose Prometheus scrapes cAdvisor, with a
// Service of this run there (self has no Prometheus).

const NS = 'e2e-numbers'
const kindName = 'kubeast'
const DRAWER = '[data-testid="resource-drawer"]'

const kc = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-number-drawers-')), 'kubeconfig')
fs.writeFileSync(kcPath, kc, { mode: 0o600 })
const kubectl = (args: string, input?: string) =>
  execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()

const pick = (k: string) => (kc.match(new RegExp(`${k}: (\\S+)`)) ?? [])[1] ?? ''
const server = new URL(pick('server'))
type Table = { columnDefinitions: { name: string }[]; rows: { cells: unknown[]; object: { metadata: { name: string } } }[] }
function apiTable(apiPath: string): Promise<Table> {
  return new Promise((resolve, reject) => {
    https.request({
      host: server.hostname, port: server.port, path: apiPath, method: 'GET',
      ca: Buffer.from(pick('certificate-authority-data'), 'base64'),
      cert: Buffer.from(pick('client-certificate-data'), 'base64'),
      key: Buffer.from(pick('client-key-data'), 'base64'),
      headers: { Accept: 'application/json;as=Table;g=meta.k8s.io;v=v1' },
    }, (r) => {
      let s = ''
      r.on('data', (c) => (s += c))
      r.on('end', () => (r.statusCode === 200 ? resolve(JSON.parse(s)) : reject(new Error(`${apiPath}: ${r.statusCode} ${s.slice(0, 200)}`))))
    }).on('error', reject).end()
  })
}
// a Table as rows of column name → cell, by object name
async function tableRows(apiPath: string): Promise<Record<string, string>[]> {
  const t = await apiTable(apiPath)
  return t.rows.map((r) => Object.fromEntries([['_name', r.object.metadata.name], ...t.columnDefinitions.map((c, i) => [c.name, String(r.cells[i] ?? '')])]))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = any
const FIXTURE = fs.readFileSync(path.join(__dirname, 'number-check.fixture.yaml'), 'utf8').replaceAll('kubeast-control-plane', `${runKind('kubeast')}-control-plane`)
const KINDS = 'deploy,sts,ds,rs,job,cronjob,pod,svc,endpointslices.discovery.k8s.io,ing,netpol,pvc,cm,secret,sa,role,rolebinding,hpa,pdb,resourcequota,limitrange'
const NODE = `${runKind('kubeast')}-control-plane`

// Everything in the namespace in one read, and what kubectl prints of the pods, Jobs and the events
type Snap = { by: Record<string, Obj[]>; namespace: Obj; node: Obj; nodePods: Obj[]; podTable: Record<string, string>[]; jobTable: Record<string, string>[]; events: Record<string, string>[]; eventObjects: Obj[] }
async function snapshot(): Promise<Snap> {
  const by: Record<string, Obj[]> = {}
  for (const o of JSON.parse(kubectl(`get ${KINDS} -n ${NS} -o json`)).items) (by[o.kind] ??= []).push(o)
  return {
    by,
    namespace: JSON.parse(kubectl(`get namespace ${NS} -o json`)),
    node: JSON.parse(kubectl(`get node ${NODE} -o json`)),
    nodePods: JSON.parse(kubectl(`get pods -A --field-selector spec.nodeName=${NODE} -o json`)).items,
    podTable: await tableRows(`/api/v1/namespaces/${NS}/pods`),
    jobTable: await tableRows(`/apis/batch/v1/namespaces/${NS}/jobs`),
    events: await tableRows(`/api/v1/namespaces/${NS}/events`),
    eventObjects: JSON.parse(kubectl(`get events -n ${NS} -o json`)).items,
  }
}
const one = (s: Snap, kind: string, name: string): Obj => (s.by[kind] ?? []).find((o) => o.metadata.name === name)
const pods = (s: Snap): Obj[] => s.by.Pod ?? []
const selects = (sel: Record<string, string> | undefined, labels: Record<string, string> | undefined) =>
  !!sel && Object.entries(sel).every(([k, v]) => labels?.[k] === v)
const matching = (s: Snap, sel: Record<string, string> | undefined) => pods(s).filter((p) => selects(sel, p.metadata.labels))
const terminal = (p: Obj) => p.status.phase === 'Succeeded' || p.status.phase === 'Failed'
const str = (v: unknown, empty = '-') => (v === undefined || v === null || v === '' ? empty : String(v))
const yesNo = (v: unknown) => (v ? 'Yes' : 'No')

// Kubernetes quantities in base units, and the drawers' own forms of them ("207m", "1.23 cores", "188 MiB", "15.6Gi", "0B")
const SUFFIX: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 }
function qty(v: unknown): number {
  const s = String(v ?? '').trim().replace(/ cores?$/, '').replace(/ (Ki|Mi|Gi|Ti)B$/, '$1').replace(/^(\d+(?:\.\d+)?)B$/, '$1')
  const m = /^(\d+(?:\.\d+)?)([a-zA-Z]*)$/.exec(s)
  return m && m[2] in SUFFIX ? Number(m[1]) * SUFFIX[m[2]] : NaN
}
// a value shown rounded is the cluster's when it is within that rounding: cores to 2 decimals ("1.23 cores"), bytes to
// a whole MiB or 3 figures ("15.6Gi"), a count exactly
const near = (screen: unknown, cluster: unknown, unit: 'cores' | 'bytes' | 'count') => {
  const a = qty(screen)
  const b = qty(cluster)
  const tol = unit === 'cores' ? 0.005 : unit === 'bytes' ? Math.max(2 ** 19, Math.abs(b) * 0.006) : 0
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol
}
const unitOf = (resource: string) => (resource === 'cpu' ? 'cores' : resource === 'pods' ? 'count' : 'bytes')
// an age as kubectl writes it ("4m3s", "24d") in seconds; two reads a few seconds apart are the same within 15 %
function ageSeconds(s: string): number {
  const units: Record<string, number> = { y: 31536000, d: 86400, h: 3600, m: 60, s: 1 }
  let total = 0
  for (const m of s.matchAll(/(\d+)([ydhms])/g)) total += Number(m[1]) * units[m[2]]
  return /\d/.test(s) ? total : NaN
}
const sameAge = (a: string, b: string) => Math.abs(ageSeconds(a) - ageSeconds(b)) <= Math.max(15, ageSeconds(b) * 0.15)
// seconds from a time the API writes to now (or to `to`)
const since = (t: string | undefined, to?: string) => ((to ? Date.parse(to) : Date.now()) - Date.parse(t ?? '')) / 1000

// events: the Events section, null when the drawer has none — its table's rows and pager total, or its text without one
type EventsPart = { rows: number; total: number | null; text: string } | null
type Drawer = { rows: [string, string][]; pairs: Record<string, string>; phases: Record<string, string>; counts: Record<string, number>; text: string; tables: { head: string[]; rows: string[][]; total: number | null }[]; events: EventsPart; addresses: Record<string, { shown: string[]; total: number | null }> }
async function readDrawer(page: Page): Promise<Drawer> {
  return page.locator(DRAWER).last().evaluate((root) => {
    const rows: [string, string][] = []
    for (const g of root.querySelectorAll('div.grid')) {
      const spans = [...g.children].filter((c) => c.tagName === 'SPAN') as HTMLElement[]
      if (spans.length === 2 && spans[0].className.includes('text-fg-neutral-muted')) rows.push([spans[0].innerText.trim(), spans[1].innerText.trim()])
    }
    const labelled = (sel: string) => {
      const out: Record<string, string> = {}
      for (const b of root.querySelectorAll(sel)) {
        const m = /^([^:\n]{1,40}): ([^\n]{1,60})$/.exec((b as HTMLElement).innerText.trim())
        if (m) out[m[1]] = m[2]
      }
      return out
    }
    const text = (root as HTMLElement).innerText
    const counts: Record<string, number> = {}
    for (const m of text.matchAll(/([A-Za-z][A-Za-z /]*?) \((\d+)\)/g)) counts[m[1].trim()] = Number(m[2])
    // a paged table's total: its pager "1-10 / 57" in the section around it
    const total = (tb: Element) => {
      let el = tb.parentElement
      for (let i = 0; el && i < 4; i++, el = el.parentElement) {
        const m = /\b\d+-\d+ \/ (\d+)\b/.exec((el as HTMLElement).innerText)
        if (m) return Number(m[1])
      }
      return null
    }
    const tables = [...root.querySelectorAll('table')].map((tb) => ({
      head: [...tb.querySelectorAll('thead th')].map((th) => (th as HTMLElement).innerText.trim()),
      rows: [...tb.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => (td as HTMLElement).innerText.trim())),
      total: total(tb),
    }))
    // a Service's address lists: the addresses on the page and the pager's total (none while they fit a page)
    const addresses: Record<string, { shown: string[]; total: number | null }> = {}
    for (const el of root.querySelectorAll('[data-testid="service-ready-addresses"], [data-testid="service-not-ready-addresses"]')) {
      const label = (el.querySelector('p') as HTMLElement | null)?.innerText.trim() ?? ''
      const pager = /\b\d+-\d+ \/ (\d+)\b/.exec((el as HTMLElement).innerText)
      addresses[label] = { shown: [...el.querySelectorAll('[data-testid="service-address"]')].map((s) => (s as HTMLElement).innerText.trim()), total: pager ? Number(pager[1]) : null }
    }
    const evTitle = [...root.querySelectorAll('[data-detail-section] > div > p:first-child')].find((p) => (p as HTMLElement).innerText.trim() === 'Events')
    const evSec = evTitle?.closest('[data-detail-section]')
    const evTable = evSec?.querySelector('table')
    const evPager = evSec ? /\b\d+-\d+ \/ (\d+)\b/.exec((evSec as HTMLElement).innerText) : null
    const events = !evSec ? null : {
      rows: evTable ? evTable.querySelectorAll('tbody tr').length : 0,
      total: evPager ? Number(evPager[1]) : null,
      text: evTable ? '' : (evSec as HTMLElement).innerText.replace(/^\s*Events\s*/, '').trim(),
    }
    return { rows, pairs: labelled('[data-summary-badge], span[data-summary-text]'), phases: labelled('[data-testid="namespace-phase"]'), counts, text, tables, events, addresses }
  })
}
const table = (d: Drawer, ...head: string[]) => d.tables.filter((t) => head.every((h, i) => t.head[i] === h))

// the same thing in Kubeast's words: an empty value is "-", booleans Yes/No, access modes spelled out
const MODES: Record<string, string> = { rwo: 'readwriteonce', rox: 'readonlymany', rwx: 'readwritemany', rwop: 'readwriteoncepod' }
function sameValue(screen: string, cluster: string): boolean {
  const a = screen.trim().toLowerCase()
  const b = cluster.trim().toLowerCase()
  const empty = new Set(['', '-', '<none>', 'none'])
  if (empty.has(a) && empty.has(b)) return true
  const words = (s: string) => s.split(/[\s,]+/).filter(Boolean).map((m) => MODES[m] ?? m).sort().join(',')
  return a === b || words(a) === words(b)
}

type Want = {
  // label → value, or the values in order for a label the drawer shows more than once
  rows?: Record<string, string | string[]>
  // rows compared only on the drawers that show them (the object's resourceVersion)
  ifShown?: Record<string, string>
  // rows that hold a time span, where shown: label → seconds (an age as "63s" or "… (63s)", a Job's duration)
  spans?: Record<string, number>
  pairs?: Record<string, string>
  counts?: Record<string, number>
  // the rest (tables, titles): each returns the differences it found
  more?: (d: Drawer) => string[]
  // how many events kubectl lists about the object (involvedObject kind, name and UID): the drawer's Events section is
  // always there, "None" when there are none, else a row each (ten to a page)
  events?: number
  // numbers on the drawer not compared, with why
  skip?: Record<string, string>
}
type Target = { kind: string; ref: string; want: (s: Snap) => Want }

// a number on its own or with a unit ("3", "600s", "64Mi", "25%"), not an address or a date
const NUMBER = /^-?\d+(\.\d+)?(%|[a-zA-Z]{1,5})?$/

function differences(d: Drawer, w: Want): string[] {
  const out: string[] = []
  const shown: Record<string, string[]> = {}
  for (const [k, v] of d.rows) (shown[k] ??= []).push(v)
  for (const [label, value] of Object.entries(w.rows ?? {})) {
    const want = Array.isArray(value) ? value : [value]
    const got = (shown[label] ?? []).slice(0, want.length)
    // a row with no value shows "-" (the console's rule), not a blank
    if (got.length < want.length || want.some((v, i) => (v === '-' ? got[i] !== '-' : !sameValue(got[i], v)))) out.push(`row ${label}: drawer ${JSON.stringify(shown[label] ?? null)}, cluster ${JSON.stringify(want)}`)
  }
  for (const [label, value] of Object.entries(w.ifShown ?? {})) {
    if (shown[label] && !sameValue(shown[label][0], value)) out.push(`row ${label}: drawer ${JSON.stringify(shown[label])}, cluster "${value}"`)
  }
  for (const [label, secs] of Object.entries(w.spans ?? {})) {
    const v = shown[label]?.[0]
    if (v === undefined) continue
    // "63s", "… (63s)", or a time alone in the viewer's zone (the browser runs on this machine)
    const span = (/\(([^)]+)\)\s*$/.exec(v)?.[1] ?? v).trim()
    const at = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(span)
    const got = at ? (Date.now() - new Date(`${at[1]}T${at[2]}`).getTime()) / 1000 : ageSeconds(span)
    if (!(Math.abs(got - secs) <= Math.max(15, secs * 0.15))) out.push(`row ${label}: drawer "${v}", cluster ${Math.round(secs)}s`)
  }
  for (const [label, value] of Object.entries(w.pairs ?? {})) {
    if (!sameValue(d.pairs[label] ?? '(none)', value)) out.push(`badge ${label}: drawer ${JSON.stringify(d.pairs[label] ?? null)}, cluster "${value}"`)
  }
  for (const [label, n] of Object.entries(w.counts ?? {})) {
    if (d.counts[label] !== n) out.push(`count ${label}: drawer ${d.counts[label] ?? 'none'}, cluster ${n}`)
  }
  out.push(...(w.more?.(d) ?? []))
  if (w.events !== undefined) {
    const ev = d.events
    const want = w.events ? `${Math.min(w.events, 10)} rows${w.events > 10 ? ` of ${w.events}` : ''}` : 'None'
    const got = !ev ? 'no Events section' : ev.rows ? `${ev.rows} rows${ev.total !== null ? ` of ${ev.total}` : ''}` : ev.text
    if (got !== want) out.push(`Events: drawer ${JSON.stringify(got)}, kubectl ${JSON.stringify(want)}`)
  }
  // a number nothing compares
  const covered = (label: string) => label in (w.rows ?? {}) || label in (w.ifShown ?? {}) || label in (w.spans ?? {}) || label in (w.pairs ?? {}) || label in (w.counts ?? {}) || label in (w.skip ?? {})
  for (const [label, values] of Object.entries(shown)) if (values.some((v) => NUMBER.test(v)) && !covered(label)) out.push(`row ${label} = ${values.join(' | ')} is not compared`)
  for (const [label, v] of Object.entries(d.pairs)) if (NUMBER.test(v) && !covered(label)) out.push(`badge ${label} = ${v} is not compared`)
  for (const label of Object.keys(d.counts)) if (!covered(label)) out.push(`count ${label} (${d.counts[label]}) is not compared`)
  return out
}

const replicaRows = (desired: number, current: number, ready: number, upToDate: number, available: number) => ({
  rows: { Desired: String(desired), Current: String(current), Ready: String(ready), 'Up to date': String(upToDate), Available: String(available) },
  pairs: { Desired: String(desired), Ready: String(ready), Updated: String(upToDate), Available: String(available) },
})
const generation = (o: Obj) => ({ Generation: String(o.metadata.generation), 'Observed generation': String(o.status.observedGeneration ?? 0) })
const n = (v: unknown) => Number(v ?? 0)

// pods that name a ConfigMap or Secret: volumes (also projected), env and envFrom of every container
function podsUsing(s: Snap, kind: 'configMap' | 'secret', name: string) {
  return pods(s).filter((p) => {
    const vols = (p.spec.volumes ?? []).some((v: Obj) => (kind === 'configMap' ? v.configMap?.name : v.secret?.secretName) === name ||
      (v.projected?.sources ?? []).some((src: Obj) => src[kind]?.name === name))
    const env = [...(p.spec.initContainers ?? []), ...(p.spec.containers ?? [])].some((c: Obj) =>
      (c.envFrom ?? []).some((e: Obj) => e[`${kind}Ref`]?.name === name) || (c.env ?? []).some((e: Obj) => e.valueFrom?.[`${kind}KeyRef`]?.name === name))
    return vols || env
  })
}

function eventDifferences(d: Drawer, s: Snap, involved: string): string[] {
  const out: string[] = []
  const kube = s.events.filter((e) => e.Object.endsWith(`/${involved}`))
  const shown = table(d, 'Type', 'Reason', 'Message', 'Last seen', 'Count')[0]?.rows ?? []
  const key = (reason: string, message: string) => `${reason}|${message.trim()}`
  // events of one reason and message (one per container: "Container created") pair by count, then by last seen
  const order = (a: { k: string; last: string; count: string }, b: { k: string; last: string; count: string }) =>
    a.k.localeCompare(b.k) || Number(a.count) - Number(b.count) || ageSeconds(a.last) - ageSeconds(b.last)
  const want = kube.map((e) => ({ k: key(e.Reason, e.Message), last: e['Last Seen'], count: e.Count })).sort(order)
  const got = shown.map((r) => ({ k: key(r[1], r[2]), last: r[3], count: r[4] })).sort(order)
  if (got.map((g) => g.k).join('\n') !== want.map((x) => x.k).join('\n')) out.push(`events of ${involved}: drawer ${JSON.stringify(got.map((g) => g.k))}, kubectl ${JSON.stringify(want.map((x) => x.k))}`)
  else got.forEach((g, i) => {
    if (!sameAge(g.last, want[i].last) || g.count !== want[i].count) out.push(`event ${g.k}: drawer last seen ${g.last} count ${g.count}, kubectl ${want[i].last} count ${want[i].count}`)
  })
  return out
}

const TARGETS: Target[] = [
  ...['num-ready', 'num-notready'].map((name): Target => ({
    kind: 'Deployment', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'Deployment', name)
      const r = replicaRows(n(o.spec.replicas), n(o.status.replicas), n(o.status.readyReplicas), n(o.status.updatedReplicas), n(o.status.availableReplicas))
      return {
        rows: {
          ...r.rows, ...generation(o),
          'Max unavailable': String(o.spec.strategy.rollingUpdate.maxUnavailable), 'Max surge': String(o.spec.strategy.rollingUpdate.maxSurge),
          Revision: o.metadata.annotations['deployment.kubernetes.io/revision'], 'Progress deadline': `${o.spec.progressDeadlineSeconds}s`,
          'Revision history limit': String(o.spec.revisionHistoryLimit),
        },
        pairs: r.pairs,
        counts: { 'Owned ReplicaSets': (s.by.ReplicaSet ?? []).filter((rs) => (rs.metadata.ownerReferences ?? []).some((ref: Obj) => ref.uid === o.metadata.uid)).length },
      }
    },
  })),
  ...['num-db', 'num-db-down'].map((name): Target => ({
    kind: 'StatefulSet', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'StatefulSet', name)
      const r = replicaRows(n(o.spec.replicas), n(o.status.replicas), n(o.status.readyReplicas), n(o.status.updatedReplicas), n(o.status.availableReplicas))
      return {
        rows: {
          ...r.rows, ...generation(o), Partition: String(n(o.spec.updateStrategy.rollingUpdate?.partition)), 'Service name': o.spec.serviceName,
          'Pod management policy': o.spec.podManagementPolicy, 'Revision history limit': String(o.spec.revisionHistoryLimit),
          'Current revision': o.status.currentRevision, 'Update revision': o.status.updateRevision, 'Collision count': String(n(o.status.collisionCount)),
        },
        pairs: r.pairs,
        counts: { Pods: matching(s, o.spec.selector.matchLabels).length },
      }
    },
  })),
  ...['num-agent', 'num-agent-down'].map((name): Target => ({
    kind: 'DaemonSet', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'DaemonSet', name)
      const st = o.status
      const r = replicaRows(n(st.desiredNumberScheduled), n(st.currentNumberScheduled), n(st.numberReady), n(st.updatedNumberScheduled), n(st.numberAvailable))
      return {
        rows: {
          ...r.rows, ...generation(o), Misscheduled: String(n(st.numberMisscheduled)), Unavailable: String(n(st.numberUnavailable)),
          'Max unavailable': String(o.spec.updateStrategy.rollingUpdate.maxUnavailable), 'Revision history limit': String(o.spec.revisionHistoryLimit),
          'Misscheduled Pods': String(n(st.numberMisscheduled)), 'Unavailable Pods': String(n(st.numberUnavailable)),
        },
        pairs: { ...r.pairs, Misscheduled: String(n(st.numberMisscheduled)), Unavailable: String(n(st.numberUnavailable)) },
        counts: { Pods: matching(s, o.spec.selector.matchLabels).length },
      }
    },
  })),
  ...['num-done', 'num-fail'].map((name): Target => ({
    kind: 'Job', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'Job', name)
      const done = (o.status.conditions ?? []).find((c: Obj) => (c.type === 'Complete' || c.type === 'Failed') && c.status === 'True')
      const kube = s.jobTable.find((r) => r._name === name) ?? {}
      return {
        rows: {
          Completions: String(o.spec.completions), Parallelism: String(o.spec.parallelism), Active: String(n(o.status.active)),
          Succeeded: String(n(o.status.succeeded)), Failed: String(n(o.status.failed)), Status: done?.type ?? '-',
          'Backoff limit': String(o.spec.backoffLimit), 'Completion mode': o.spec.completionMode, Suspend: yesNo(o.spec.suspend),
          ...(o.status.completionTime ? { Duration: kube.Duration } : {}),
        },
        // a Job not complete (num-fail) runs on, as kubectl's printJob counts it: start to now
        spans: {
          Duration: since(o.status.startTime, o.status.completionTime), 'Start time': since(o.status.startTime),
          ...(o.status.completionTime ? { 'Completion time': since(o.status.completionTime) } : {}),
        },
        counts: { Pods: pods(s).filter((p) => p.metadata.labels?.['batch.kubernetes.io/job-name'] === name).length },
      }
    },
  })),
  {
    kind: 'CronJob', ref: `${NS}/num-cron`, want: (s) => {
      const o = one(s, 'CronJob', 'num-cron')
      return {
        rows: {
          Schedule: o.spec.schedule, Suspend: yesNo(o.spec.suspend), 'Concurrency policy': o.spec.concurrencyPolicy,
          'Successful Jobs history': String(o.spec.successfulJobsHistoryLimit), 'Failed Jobs history': String(o.spec.failedJobsHistoryLimit),
          'Active Jobs': String((o.status.active ?? []).length),
        },
      }
    },
  },
  ...['num-db-0', 'num-crash', 'num-init'].map((name): Target => ({
    kind: 'Pod', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'Pod', name)
      const restarts = (s.podTable.find((r) => r._name === name)?.Restarts ?? '').replace(/\s*\(.*\)$/, '')
      return {
        rows: {
          Phase: o.status.phase, Node: o.spec.nodeName, 'Pod IP': str(o.status.podIP), 'Host IP': str(o.status.hostIP),
          'ServiceAccount': o.spec.serviceAccountName, Restarts: restarts, 'QoS class': o.status.qosClass, Priority: String(n(o.spec.priority)),
          'Restart policy': o.spec.restartPolicy,
        },
        pairs: { Phase: o.status.phase, Restarts: restarts, Containers: String(o.spec.containers.length) },
        spans: { 'Start time': since(o.status.startTime) },
        more: (d) => {
          const out = eventDifferences(d, s, name)
          // pulls in the last hour, as the section's title counts them
          const pulls = s.events.filter((e) => e.Object.endsWith(`/${name}`) && ['Pulling', 'Pulled'].includes(e.Reason)).length
          const title = /Image pull history \((\d+), last 1h\)/.exec(d.text)
          if (Number(title?.[1] ?? 0) !== pulls) out.push(`Image pull history: drawer ${title?.[1] ?? 'none'}, kubectl ${pulls} pull events in the last hour`)
          return out
        },
      }
    },
  })),
  {
    kind: 'Namespace', ref: NS, want: (s) => {
      const ns = s.namespace
      const all = pods(s)
      const live = all.filter((p) => !terminal(p))
      const quota = one(s, 'ResourceQuota', 'num-quota')
      const used = quota.status?.used ?? {}
      const phases: Record<string, string> = {}
      for (const p of all) phases[p.status.phase] = String(Number(phases[p.status.phase] ?? 0) + 1)
      return {
        rows: { Status: ns.status.phase },
        pairs: {
          Status: ns.status.phase, Labels: String(Object.keys(ns.metadata.labels ?? {}).length), Annotations: String(Object.keys(ns.metadata.annotations ?? {}).length),
          Quotas: String((s.by.ResourceQuota ?? []).length), LimitRanges: String((s.by.LimitRange ?? []).length), Pods: String(all.length),
        },
        counts: { Pods: all.length },
        more: (d) => {
          const out: string[] = []
          // the Resource Summary sums what the ResourceQuota counts used: the pods not finished, init and sidecar containers in
          const title = /sum across (\d+) pods/.exec(d.text)
          if (Number(title?.[1]) !== live.length) out.push(`Resource Summary: sum across ${title?.[1] ?? 'none'} pods, ${live.length} not finished`)
          const sum = table(d, 'Resource', 'Requests', 'Limits')[0]?.rows ?? []
          const cpu = sum.find((r) => r[0] === 'CPU')
          const mem = sum.find((r) => r[0] === 'Memory')
          for (const [label, screen, cluster, unit] of [['CPU requests', cpu?.[1], used['requests.cpu'], 'cores'], ['CPU limits', cpu?.[2], used['limits.cpu'], 'cores'],
            ['Memory requests', mem?.[1], used['requests.memory'], 'bytes'], ['Memory limits', mem?.[2], used['limits.memory'], 'bytes']] as const) {
            if (!near(screen, cluster, unit)) out.push(`Resource Summary ${label}: drawer ${screen ?? 'none'}, quota used ${cluster ?? 'none'}`)
          }
          const sorted = (o: Record<string, string>) => JSON.stringify(Object.entries(o).sort())
          if (sorted(d.phases) !== sorted(phases)) out.push(`phases: drawer ${JSON.stringify(d.phases)}, cluster ${JSON.stringify(phases)}`)
          // the ResourceQuotas section: status.hard and status.used, as kubectl describe quota
          const rq = table(d, 'Resource', 'Used', 'Hard').find((t) => t.head.length === 3)?.rows ?? []
          const wantRq = Object.keys(quota.status?.hard ?? {}).sort().map((k) => [k, str(used[k]), quota.status.hard[k]])
          if (JSON.stringify(rq) !== JSON.stringify(wantRq)) out.push(`ResourceQuotas: drawer ${JSON.stringify(rq)}, quota ${JSON.stringify(wantRq)}`)
          return out
        },
      }
    },
  },
  {
    kind: 'Node', ref: NODE, want: (s) => {
      const o = s.node
      const ready = (o.status.conditions ?? []).find((c: Obj) => c.type === 'Ready')?.status === 'True'
      const roles = Object.keys(o.metadata.labels ?? {}).filter((k) => k.startsWith('node-role.kubernetes.io/')).map((k) => k.split('/')[1])
      return {
        rows: { 'Pod CIDR': str(o.spec.podCIDR), Scheduling: o.spec.unschedulable ? 'Disabled' : 'Enabled' },
        pairs: { Ready: yesNo(ready), Taints: String((o.spec.taints ?? []).length), Conditions: String((o.status.conditions ?? []).length), Roles: roles.join(', ') || 'worker' },
        counts: { Images: (o.status.images ?? []).length },
        more: (d) => {
          const out: string[] = []
          const cap = table(d, 'Resource', 'Allocatable', 'Capacity')[0]?.rows ?? []
          for (const k of Object.keys(o.status.capacity)) {
            const row = cap.find((r) => r[0] === k)
            if (!row || !near(row[1], o.status.allocatable[k], unitOf(k)) || !near(row[2], o.status.capacity[k], unitOf(k))) out.push(`${k}: drawer ${JSON.stringify(row ?? null)}, node allocatable ${o.status.allocatable[k]} capacity ${o.status.capacity[k]}`)
          }
          // the pods list is paged: its total is the pods on the node, and the page shows pods that are on it
          const podTable = table(d, 'Name', 'Namespace', 'Ready', 'Status')[0]
          const onNode = s.nodePods.map((p) => `${p.metadata.namespace}/${p.metadata.name}`)
          const strangers = (podTable?.rows ?? []).map((r) => `${r[1]}/${r[0]}`).filter((x) => !onNode.includes(x))
          if (podTable?.total !== onNode.length || strangers.length) out.push(`pods on the node: drawer total ${podTable?.total ?? 'none'} (not on the node: ${strangers.join(', ') || 'none'}), node ${onNode.length}`)
          return out
        },
      }
    },
  },
  ...['num-web', 'num-nodeport'].map((name): Target => ({
    kind: 'Service', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'Service', name)
      const slices = (s.by.EndpointSlice ?? []).filter((e) => e.metadata.labels?.['kubernetes.io/service-name'] === name)
      const eps = slices.flatMap((e) => e.endpoints ?? [])
      const addrs = (ready: boolean): string[] => eps.filter((e: Obj) => (e.conditions?.ready ?? true) === ready).flatMap((e: Obj) => e.addresses).sort()
      const ports = o.spec.ports.map((p: Obj) => `${p.protocol} ${p.port}->${p.targetPort}${p.nodePort ? ` node:${p.nodePort}` : ''}`).join(', ')
      return {
        rows: {
          Type: o.spec.type, 'Cluster IP': o.spec.clusterIP, 'Session affinity': o.spec.sessionAffinity, 'Internal traffic policy': o.spec.internalTrafficPolicy,
          'External traffic policy': str(o.spec.externalTrafficPolicy), 'IP family policy': o.spec.ipFamilyPolicy, Summary: ports,
        },
        pairs: { Ready: String(eps.filter((e: Obj) => e.conditions?.ready ?? true).length), 'Not ready': String(eps.filter((e: Obj) => !(e.conditions?.ready ?? true)).length), Slices: String(slices.length) },
        counts: { 'Matching Pods': matching(s, o.spec.selector).length },
        more: (d) => {
          const out: string[] = []
          // the list of each, ten to a page: a page that holds them all is every address; past a page, its total is
          // their count and what it shows is theirs (number-check-hidden-rows reads every page)
          for (const [label, ready] of [['Ready addresses', true], ['Not ready addresses', false]] as const) {
            const want = addrs(ready)
            const list = d.addresses[label]
            const shown = [...(list?.shown ?? [])].sort()
            const same = !!list && (list.total === null
              ? shown.join(', ') === want.join(', ')
              : list.total === want.length && shown.length === Math.min(10, want.length) && shown.every((a) => want.includes(a)))
            if (!same) out.push(`${label}: drawer ${list ? `${shown.join(', ') || 'None'}${list.total !== null ? ` of ${list.total}` : ''}` : 'no list'}, EndpointSlices ${want.join(', ') || 'None'}`)
          }
          return out
        },
      }
    },
  })),
  {
    kind: 'Ingress', ref: `${NS}/num-ing`, want: (s) => {
      const o = one(s, 'Ingress', 'num-ing')
      const want = o.spec.rules.flatMap((r: Obj) => r.http.paths.map((p: Obj) => [p.path, p.pathType, `${p.backend.service.name}:${p.backend.service.port.number}`].join(' '))).sort()
      return {
        more: (d) => {
          const got = table(d, 'Path', 'Type', 'Backend').flatMap((t) => t.rows.map((r) => r.join(' '))).sort()
          return JSON.stringify(got) === JSON.stringify(want) ? [] : [`rules: drawer ${JSON.stringify(got)}, cluster ${JSON.stringify(want)}`]
        },
      }
    },
  },
  {
    kind: 'NetworkPolicy', ref: `${NS}/num-np`, want: (s) => {
      const o = one(s, 'NetworkPolicy', 'num-np')
      return { rows: { 'Policy types': o.spec.policyTypes.join(', ') }, counts: { 'Affected Pods': matching(s, o.spec.podSelector.matchLabels).length } }
    },
  },
  ...['data-num-db-0', 'num-unbound'].map((name): Target => ({
    kind: 'PersistentVolumeClaim', ref: `${NS}/${name}`, want: (s) => {
      const o = one(s, 'PersistentVolumeClaim', name)
      const usedBy = pods(s).filter((p) => (p.spec.volumes ?? []).some((v: Obj) => v.persistentVolumeClaim?.claimName === name)).length
      // kubectl describe: the volume's access modes once bound, none before; the requested ones apart
      const granted = o.spec.volumeName ? (o.status.accessModes ?? []).join(', ') : ''
      return {
        rows: {
          Status: o.status.phase, Capacity: str(o.status.capacity?.storage), Requested: o.spec.resources.requests.storage,
          'Access modes': str(granted || undefined), 'Requested access modes': o.spec.accessModes.join(', '),
          'StorageClass': str(o.spec.storageClassName), 'Volume mode': o.spec.volumeMode,
          'Volume name': str(o.spec.volumeName), 'Selected Node': str(o.metadata.annotations?.['volume.kubernetes.io/selected-node']),
        },
        ...(o.status.phase === 'Bound' ? { counts: { 'Used by Pods': usedBy } } : {}),
      }
    },
  })),
  {
    kind: 'ConfigMap', ref: `${NS}/num-cm`, want: (s) => {
      const o = one(s, 'ConfigMap', 'num-cm')
      const keys = Object.keys({ ...o.data, ...o.binaryData }).length
      return { rows: { 'Data keys': String(keys) }, counts: { Data: keys, 'Used by Pods': podsUsing(s, 'configMap', 'num-cm').length } }
    },
  },
  {
    kind: 'Secret', ref: `${NS}/num-secret`, want: (s) => {
      const o = one(s, 'Secret', 'num-secret')
      const keys = Object.keys(o.data ?? {}).length
      const sas = (s.by.ServiceAccount ?? []).filter((sa) => [...(sa.secrets ?? []), ...(sa.imagePullSecrets ?? [])].some((r: Obj) => r.name === 'num-secret')).length
      return { rows: { Type: o.type, 'Data keys': String(keys) }, counts: { Data: keys, 'Used by Pods': podsUsing(s, 'secret', 'num-secret').length, 'Used by ServiceAccounts': sas } }
    },
  },
  {
    kind: 'ServiceAccount', ref: `${NS}/num-sa`, want: (s) => {
      const o = one(s, 'ServiceAccount', 'num-sa')
      return { rows: { Secrets: String((o.secrets ?? []).length) }, counts: { 'Pods using this ServiceAccount': pods(s).filter((p) => p.spec.serviceAccountName === 'num-sa').length } }
    },
  },
  {
    kind: 'Role', ref: `${NS}/num-role`, want: (s) => {
      const o = one(s, 'Role', 'num-role')
      const refs = (s.by.RoleBinding ?? []).filter((rb) => rb.roleRef.kind === 'Role' && rb.roleRef.name === 'num-role').length
      return { rows: { 'Rules count': String(o.rules.length) }, counts: { 'Referenced by RoleBindings': refs } }
    },
  },
  {
    kind: 'RoleBinding', ref: `${NS}/num-rb`, want: (s) => {
      const o = one(s, 'RoleBinding', 'num-rb')
      const sas = o.subjects.filter((x: Obj) => x.kind === 'ServiceAccount' && (x.namespace ?? NS) === NS).map((x: Obj) => x.name)
      return {
        rows: { Kind: ['RoleBinding', o.roleRef.kind], Name: ['num-rb', o.roleRef.name], 'API group': o.roleRef.apiGroup },
        counts: { Subjects: o.subjects.length, 'Bound Pods via ServiceAccount subjects': pods(s).filter((p) => sas.includes(p.spec.serviceAccountName ?? 'default')).length },
      }
    },
  },
  {
    kind: 'HorizontalPodAutoscaler', ref: `${NS}/num-hpa`, want: (s) => {
      const o = one(s, 'HorizontalPodAutoscaler', 'num-hpa')
      const v = { min: String(o.spec.minReplicas), max: String(o.spec.maxReplicas), current: String(n(o.status.currentReplicas)), desired: String(n(o.status.desiredReplicas)) }
      return {
        rows: { 'Min replicas': v.min, 'Max replicas': v.max, 'Current replicas': v.current, 'Desired replicas': v.desired, Kind: o.spec.scaleTargetRef.kind, Name: ['num-hpa', o.spec.scaleTargetRef.name] },
        pairs: { Min: v.min, Max: v.max, Current: v.current, Desired: v.desired },
      }
    },
  },
  {
    kind: 'PodDisruptionBudget', ref: `${NS}/num-pdb`, want: (s) => {
      const o = one(s, 'PodDisruptionBudget', 'num-pdb')
      const st = o.status
      const v = { 'Current healthy': String(n(st.currentHealthy)), 'Desired healthy': String(n(st.desiredHealthy)), 'Disruptions allowed': String(n(st.disruptionsAllowed)), 'Expected Pods': String(n(st.expectedPods)) }
      return {
        rows: { 'Min available': str(o.spec.minAvailable), 'Max unavailable': str(o.spec.maxUnavailable), ...v },
        pairs: v,
        counts: { 'Protected Pods': matching(s, o.spec.selector.matchLabels).length },
      }
    },
  },
  {
    kind: 'ResourceQuota', ref: `${NS}/num-quota`, want: (s) => {
      const o = one(s, 'ResourceQuota', 'num-quota')
      const hard = o.status.hard
      const used = o.status.used
      const want = Object.keys(hard).sort().map((k) => [k, used[k], hard[k], `${Math.round((qty(used[k]) / qty(hard[k])) * 100)}%`])
      return {
        pairs: { Resources: String(Object.keys(o.spec.hard).length) },
        more: (d) => {
          const got = table(d, 'Resource', 'Used', 'Hard', 'Usage %')[0]?.rows ?? []
          return JSON.stringify(got) === JSON.stringify(want) ? [] : [`quota: drawer ${JSON.stringify(got)}, cluster ${JSON.stringify(want)}`]
        },
      }
    },
  },
  {
    kind: 'LimitRange', ref: `${NS}/num-limits`, want: (s) => {
      const o = one(s, 'LimitRange', 'num-limits')
      const lim = o.spec.limits[0]
      const want = Object.keys({ ...lim.min, ...lim.max, ...lim.default, ...lim.defaultRequest }).sort().map((k) => [k, str(lim.min?.[k]), str(lim.max?.[k]), str(lim.default?.[k]), str(lim.defaultRequest?.[k])])
      // no min or max, so no pod can be outside them
      return {
        pairs: { 'Limit types': String(o.spec.limits.length), 'Violating Pods': '0' },
        counts: { 'Violating Pods': 0 },
        more: (d) => {
          const got = (table(d, 'Resource', 'Min', 'Max', 'Default', 'Default request')[0]?.rows ?? []).slice().sort((a, b) => a[0].localeCompare(b[0]))
          return JSON.stringify(got) === JSON.stringify(want) ? [] : [`limits: drawer ${JSON.stringify(got)}, cluster ${JSON.stringify(want)}`]
        },
      }
    },
  },
]

// the second kind cluster, registered as default, read when the backend-usage test runs (null without it)
const B_CLUSTER = 'default'
const B_LABEL = 'kubeast.io/e2e=backend-usage'
const RUN = Date.now().toString(36)
let kubectlB: ((args: string, input?: string) => string) | null | undefined
function second(): ((args: string, input?: string) => string) | null {
  if (kubectlB !== undefined) return kubectlB
  try {
    const kcB = execSync(`kind get kubeconfig --name ${runKind('kubeast-b')}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    const kcBPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-number-drawers-b-')), 'kubeconfig')
    fs.writeFileSync(kcBPath, kcB, { mode: 0o600 })
    kubectlB = (args, input) => execSync(`kubectl --kubeconfig ${kcBPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  } catch {
    kubectlB = null
  }
  return kubectlB
}

// A value as a PromQL double-quoted string, the backslash first, then the quote, and a name a regular expression matches
// as itself: the drawer's and the server's rule (frontend utils/promString.ts, k8s-service promString)
const promString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The pods' matcher as the drawer writes it (serviceBackend.ts podNamesPattern) and the server for each of its matchers
// (backendPodPatterns): each name escaped, and the names that share the part before their last "-" (a workload's pods)
// written once with their ends grouped. The query writes it with promString.
function drawerPodPattern(names: string[]): string {
  const esc = escapeRegex
  const groups = new Map<string, string[]>()
  for (const name of [...new Set(names)].sort()) {
    const cut = name.lastIndexOf('-')
    const head = cut > 0 ? name.slice(0, cut + 1) : ''
    groups.set(head, [...(groups.get(head) ?? []), cut > 0 ? name.slice(cut + 1) : name])
  }
  return [...groups].map(([head, tails]) => (tails.length === 1 ? esc(head + tails[0]) : `${esc(head)}(${tails.map(esc).join('|')})`)).join('|')
}

test.describe('number check — drawers', () => {
  test.beforeAll(async () => {
    test.setTimeout(200_000)
    kubectl('apply -f -', FIXTURE)
    // settled as for the list check, and the quota has counted the pods
    const deadline = Date.now() + 150_000
    for (;;) {
      const s = await snapshot()
      const ready = (k: string, name: string) => n(one(s, k, name)?.status?.readyReplicas)
      const jobsDone = (s.by.Job ?? []).every((j) => j.spec.suspend || (j.status.conditions ?? []).some((c: Obj) => (c.type === 'Complete' || c.type === 'Failed') && c.status === 'True'))
      const crash = one(s, 'Pod', 'num-crash')?.status?.containerStatuses?.[0]?.restartCount ?? 0
      const quota = one(s, 'ResourceQuota', 'num-quota')?.status?.used ?? {}
      if (ready('Deployment', 'num-ready') === 3 && ready('StatefulSet', 'num-db') === 2 && jobsDone && crash >= 1 && quota['limits.cpu']) break
      if (Date.now() > deadline) throw new Error('fixture did not settle')
      await new Promise((r) => setTimeout(r, 2000))
    }
  })

  // the next spec (the list check) applies the same namespace: it must be gone, not terminating; the backend-usage
  // test's namespace on default goes too
  test.afterAll(() => {
    try {
      kubectlB?.(`delete namespace -l ${B_LABEL} --wait=false --ignore-not-found`)
    } finally {
      kubectl(`delete namespace ${NS} --wait=true --timeout=180s --ignore-not-found`)
    }
  })

  test('every drawer shows the numbers the cluster has', async ({ page }) => {
    test.setTimeout(600_000)
    for (const t of TARGETS) await test.step(`${t.kind}/${t.ref}`, async () => {
      // what the drawer must show, and the object's resourceVersion wherever the drawer shows it
      const want = (s: Snap): Want => {
        const o = t.kind === 'Node' ? s.node : t.kind === 'Namespace' ? s.namespace : one(s, t.kind, t.ref.split('/')[1])
        const w = t.want(s)
        // the events kubectl describe lists about it in the namespace — its kind, name and UID (a node's are recorded elsewhere)
        const about = (e: Obj) => e.involvedObject?.kind === t.kind && e.involvedObject?.name === o?.metadata.name && e.involvedObject?.uid === o?.metadata.uid
        const events = t.kind === 'Node' ? {} : { events: s.eventObjects.filter(about).length }
        return { ...w, ...events, ifShown: { 'Resource version': o?.metadata.resourceVersion ?? '', ...w.ifShown }, spans: { Created: since(o?.metadata.creationTimestamp), ...w.spans } }
      }
      // the cluster read before and after the drawer, so a value that moves (a crashing pod's restarts) matches one of them
      const diff = async () => {
        const before = await snapshot()
        const d = await readDrawer(page)
        const first = differences(d, want(before))
        return first.length ? differences(d, want(await snapshot())) : first
      }
      // a drawer shows the object as it was when it opened (it does not refresh): one that still differs after 20 s is
      // opened again, up to twice, so a value that moved meanwhile (a crashing pod restarting) is read anew
      let same = false
      for (let attempt = 0; attempt < 3 && !same; attempt++) {
        await page.goto(`/?cluster=self&detail=${encodeURIComponent(`${t.kind}/${t.ref}`)}`)
        await page.locator(DRAWER).last().waitFor({ timeout: 20_000 })
        same = await expect.poll(diff, { timeout: 20_000, intervals: [1000] }).toEqual([]).then(() => true, () => false)
      }
      if (!same) expect.soft(await diff(), `${t.kind}/${t.ref}`).toEqual([])
    })
  })

  test('a Service drawer sums the usage of exactly the pods of its ready endpoints', async ({ page }) => {
    test.setTimeout(120_000)
    const features = await (await page.request.get('/api/v1/cluster/features?cluster=self')).json()
    test.skip(features?.prometheus?.enabled === false || features?.prometheus?.namespaceLimited === true, 'the drawer reads no Prometheus on self')
    // the pods of num-web's ready endpoints, as its EndpointSlices name them
    const slices: Obj[] = JSON.parse(kubectl(`get endpointslices -n ${NS} -l kubernetes.io/service-name=num-web -o json`)).items
    const want = [...new Set(slices.flatMap((s) => (s.endpoints ?? [])
      .filter((e: Obj) => (e.conditions?.ready ?? true) && e.targetRef?.kind === 'Pod' && (e.targetRef.namespace ?? NS) === NS)
      .map((e: Obj) => String(e.targetRef.name))))].sort()
    expect(want.length, 'kubectl lists the ready pods of num-web').toBe(3)
    const others: string[] = JSON.parse(kubectl(`get pods -n ${NS} -o json`)).items.map((p: Obj) => String(p.metadata.name)).filter((p: string) => !want.includes(p))
    // the drawer's reads stood in: what each names is compared with kubectl, the cards with the answer
    const answer = { cpu: 12, memory: 5 * 1024 * 1024, pods: want.length }
    const asked: string[] = []
    const prometheus = /\/api\/v1\/cluster\/prometheus\/query(\?|$)/
    await page.route(prometheus, (route) => {
      const q = new URL(route.request().url()).searchParams.get('query') ?? ''
      if (!q.includes(`namespace="${NS}"`) || !q.includes('pod=~')) return route.fallback()
      asked.push(q)
      const value = q.startsWith('count(') ? answer.pods : q.includes('container_memory_working_set_bytes') ? answer.memory : answer.cpu
      return route.fulfill({ json: { available: true, results: [{ metric: {}, value }] } })
    })
    try {
      await page.goto(`/?cluster=self&detail=${encodeURIComponent(`Service/${NS}/num-web`)}`)
      const kindOf = (q: string) => (q.startsWith('count(') ? 'pods' : q.includes('container_memory_working_set_bytes') ? 'memory' : 'cpu')
      await expect.poll(() => [...new Set(asked.map(kindOf))].sort(), { timeout: 30_000 }).toEqual(['cpu', 'memory', 'pods'])
      // the pods of the namespace a query's pod=~ matcher takes (Prometheus anchors it; a PromQL string doubles a backslash)
      const taken = (q: string) => {
        const m = /pod=~"((?:[^"\\]|\\.)*)"/.exec(q)
        const re = new RegExp(`^(?:${(m?.[1] ?? '').replace(/\\\\/g, '\\')})$`)
        return [...want, ...others].filter((p) => re.test(p)).sort()
      }
      for (const q of asked) expect(taken(q), q).toEqual(want)
      const section = page.locator(DRAWER).last().getByRole('heading', { name: 'Backend Pod resource usage', exact: true }).locator('xpath=../..')
      const card = (label: string) => section.getByText(label, { exact: true }).locator('xpath=..')
      await expect(card('Total CPU')).toContainText('12.0m', { timeout: 20_000 })
      await expect(card('Total memory')).toContainText('5.0 MiB')
      await expect(card('Backing Pods').locator('div.text-lg')).toHaveText(`${want.length}`)
    } finally {
      await page.unroute(prometheus)
    }
  })

  // The sums the drawer reads from the server for a Service past one query: the same three queries over the same pods,
  // asked of Prometheus here directly at the same moment (a scrape between the two reads is asked again). Self has no
  // Prometheus, so this runs on default, whose Prometheus scrapes cAdvisor every 30 s (deploy/kind/second-cluster.yaml),
  // in a namespace of this run: a Service in front of three ready pause pods and an nginx pod its readiness probe never
  // passes — an endpoint, not a ready one, with series of its own that a wrong sum would add. The queries are written as
  // the drawer writes them, which is the server's text to the byte, so k8s-service answers both from one read of
  // Prometheus (its query cache, multicluster.queryCacheTTLSec): a new container's CPU rate moves with the moment it is
  // read (Prometheus extrapolates to the end of the window), and two reads of it apart would not agree to the digit.
  test('the server sums the usage of the pods of a Service\'s ready endpoints as the drawer\'s queries do', async ({ page }) => {
    test.setTimeout(600_000)
    const k = second()
    const clusters = await (await page.request.get('/api/v1/clusters')).json()
    const registered = (Array.isArray(clusters) ? clusters : clusters.items ?? []).some((c: Obj) => c.id === B_CLUSTER)
    test.skip(!k || !registered, `needs the second kind cluster (kubeast-b), registered as ${B_CLUSTER}`)
    const kb = k!
    const features = await (await page.request.get(`/api/v1/cluster/features?cluster=${B_CLUSTER}`)).json()
    test.skip(features?.prometheus?.enabled === false || features?.prometheus?.namespaceLimited === true, `the drawer reads no Prometheus on ${B_CLUSTER}`)
    const direct = async (query: string) => {
      const body = await (await page.request.get('/api/v1/cluster/prometheus/query', { params: { query, cluster: B_CLUSTER } })).json()
      return body?.results?.[0]?.value ?? null
    }
    const up = await (await page.request.get('/api/v1/cluster/prometheus/query', { params: { query: 'up', cluster: B_CLUSTER } })).json()
    test.skip(up?.available !== true, `no Prometheus answers for ${B_CLUSTER} (deploy/kind/second-cluster.yaml)`)

    const ns = `e2e-bkusage-${RUN}`
    const [labelKey, labelValue] = B_LABEL.split('=')
    kb(`delete namespace -l ${B_LABEL} --wait=false --ignore-not-found`)
    kb('apply -f -', JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: ns, labels: { [labelKey]: labelValue } } }))
    const app = { app: 'bku-web' }
    kb('apply -f -', JSON.stringify({
      apiVersion: 'v1', kind: 'List', items: [
        {
          apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'bku-web', namespace: ns },
          spec: {
            replicas: 3, selector: { matchLabels: { ...app, tier: 'ready' } },
            template: {
              metadata: { labels: { ...app, tier: 'ready' } },
              spec: { terminationGracePeriodSeconds: 0, containers: [{ name: 'app', image: 'registry.k8s.io/pause:3.10', imagePullPolicy: 'IfNotPresent' }] },
            },
          },
        },
        // nginx (on the node for the Prometheus basic-auth front), so its working set is not a pause pod's; nothing
        // listens on 8081
        {
          apiVersion: 'v1', kind: 'Pod', metadata: { name: 'bku-unready', namespace: ns, labels: { ...app, tier: 'unready' } },
          spec: {
            terminationGracePeriodSeconds: 0,
            containers: [{ name: 'app', image: 'nginx:1.31-alpine', imagePullPolicy: 'IfNotPresent', readinessProbe: { tcpSocket: { port: 8081 }, periodSeconds: 2 } }],
          },
        },
        { apiVersion: 'v1', kind: 'Service', metadata: { name: 'bku-web', namespace: ns }, spec: { selector: app, ports: [{ name: 'http', port: 80, targetPort: 80 }] } },
      ],
    }))
    kb(`rollout status deployment/bku-web -n ${ns} --timeout=120s`)
    kb(`wait --for=jsonpath='{.status.phase}'=Running pod/bku-unready -n ${ns} --timeout=60s`)
    // the pods of bku-web's ready (or not ready) endpoints, as its EndpointSlices name them
    const endpointPods = (ready: boolean) => {
      const slices: Obj[] = JSON.parse(kb(`get endpointslices -n ${ns} -l kubernetes.io/service-name=bku-web -o json`)).items
      return [...new Set(slices.flatMap((s) => (s.endpoints ?? [])
        .filter((e: Obj) => (e.conditions?.ready ?? true) === ready && e.targetRef?.kind === 'Pod' && (e.targetRef.namespace ?? ns) === ns)
        .map((e: Obj) => String(e.targetRef.name))))].sort()
    }
    await expect.poll(() => [endpointPods(true).length, endpointPods(false)], {
      timeout: 30_000, message: 'the EndpointSlices of bku-web name three ready pods and bku-unready not ready',
    }).toEqual([3, ['bku-unready']])
    const want = endpointPods(true)
    expect(want.length, 'kubectl lists the ready pods of bku-web').toBe(3)
    // a rate needs two samples: every pod's container has two in Prometheus, the not-ready one's too
    const every = `{namespace=${promString(ns)},pod=~${promString(drawerPodPattern([...want, 'bku-unready']))},container!="",container!="POD"}`
    await expect.poll(async () => [
      await direct(`count(count by(pod)(rate(container_cpu_usage_seconds_total${every}[5m])))`),
      await direct(`count(count by(pod)(container_memory_working_set_bytes${every}))`),
    ], {
      timeout: 240_000, intervals: [5000],
      message: `the Prometheus of ${B_CLUSTER} holds two cAdvisor samples of each of the four pods (scrape_interval 30s, deploy/kind/second-cluster.yaml)`,
    }).toEqual([4, 4])

    const server = async () => (await page.request.get(`/api/v1/cluster/namespaces/${ns}/services/bku-web/backend-usage`, { params: { cluster: B_CLUSTER } })).json()
    const first = await server()
    expect(first.available, `the server reads the Prometheus of ${B_CLUSTER}`).toBe(true)
    expect(first.pods).toBe(want.length)
    expect(first.queries).toBe(3)
    const pods = drawerPodPattern(want)
    const sel = `{namespace=${promString(ns)},pod=~${promString(pods)},container!="",container!="POD"}`
    const queries = [
      `sum(rate(container_cpu_usage_seconds_total${sel}[5m])) * 1000`,
      `sum(container_memory_working_set_bytes${sel})`,
      `count(count by(pod)(container_cpu_usage_seconds_total${sel}))`,
    ]
    let got: unknown[] = []
    await expect.poll(async () => {
      const [sums, ...asked] = await Promise.all([server(), ...queries.map(direct)])
      got = [sums.cpu_millicores, sums.memory_bytes, sums.pod_count]
      return JSON.stringify(got) === JSON.stringify(asked) ? 'same' : JSON.stringify({ server: got, prometheus: asked })
    }, { timeout: 90_000, intervals: [2000] }).toBe('same')
    // what agreed is the usage of the three ready pods, not two empty answers, and it leaves out the not-ready pod's
    // working set, which the four pods' sum holds
    const [cpu, memory, count] = got as [number | null, number | null, number | null]
    expect(count, 'the ready pods Prometheus has CPU series of').toBe(want.length)
    expect(typeof cpu, 'the CPU rate of the ready pods').toBe('number')
    expect(memory, 'the working set of the ready pods').toBeGreaterThan(0)
    expect(await direct(`sum(container_memory_working_set_bytes${every})`), 'the working set of the four pods').toBeGreaterThan(memory!)
  })
})
