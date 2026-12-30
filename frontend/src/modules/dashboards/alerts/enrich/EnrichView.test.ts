import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import moduleEn from '../../locales/en.json'
import moduleKo from '../../locales/ko.json'
import { addDashboardsStrings } from '../../strings'
import EnrichView from './EnrichView'
import { enrichKindOf, enrichTarget, type EnrichKind } from './kinds'
import { jobFact, jobPods, nodeFact, podFact } from './facts'
import type { EnrichReads, Part } from './useEnrich'

// What the alert window's context shows from what the reads gave: words from the alert name alone, the rest only from
// reads that answered, and nothing for what the person may not read.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const idle: Part<never> = { state: 'idle' }
const ok = <T,>(data: T): Part<T> => ({ state: 'ok', data })
const none: EnrichReads = { allowed: true, otherCluster: false, logContainer: '', pod: idle, logs: idle, usage: idle, node: idle, nodeEvents: idle, nodeUsage: idle, job: idle, jobPods: idle }

function draw(alertname: string, labels: Record<string, string>, reads: Partial<EnrichReads>, annotations: Record<string, string> = {}, lng = 'en') {
  const kind = enrichKindOf(alertname) as EnrichKind
  const alert = { id: 'a1', cluster: 'c1', namespace: labels.namespace ?? '', alertname, labels, starts_at: '2026-12-11T00:00:00Z', resolved_at: null, status: 'firing', annotations }
  void i18n.changeLanguage(lng)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(EnrichView, { alert, kind, target: enrichTarget(kind, labels), reads: { ...none, ...reads }, onChooseContainer: () => {} })))
}

const crashPod = podFact({
  name: 'api-1', node_name: 'n1',
  containers: [{
    name: 'app', restart_count: 12, ready: false,
    state: { waiting: { reason: 'CrashLoopBackOff' } },
    last_state: { terminated: { exit_code: 137, reason: 'OOMKilled' } },
    resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '500m', memory: '256Mi' } },
  }],
  events: [{ type: 'Warning', reason: 'BackOff', message: 'Back-off restarting failed container', count: 30, last_timestamp: '2026-12-11T00:30:00Z' }],
})
const labels = { namespace: 'web', pod: 'api-1', container: 'app' }

describe('the alert window\'s context', () => {
  it('shows the meaning and the first thing to do from the alert name alone, with no read', () => {
    const html = draw('KubePodCrashLooping', labels, { allowed: false })
    expect(html).toContain('data-testid="enrich-meaning"')
    expect(html).toContain('data-testid="enrich-action"')
    expect(html).not.toContain('enrich-state')
    expect(html).not.toContain('enrich-events')
    expect(html).not.toContain('enrich-usage')
  })

  it('writes the state line, the events, the earlier log and the use from the reads of a crash loop', () => {
    const html = draw('KubePodCrashLooping', labels, {
      pod: ok(crashPod), logContainer: 'app', logs: ok('boot ok\nfatal: cannot open /etc/app.conf\n'),
      usage: ok({ name: 'api-1', cpu: '250m', memory: '200Mi' }), node: ok(nodeFact({ name: 'n1', allocated_resources: [{ resource: 'cpu', requests: '1 (25%)', limits: '2 (50%)' }] })),
    }, { runbook_url: 'https://runbooks.example.com/crash' })
    expect(html).toContain('Pod api-1')
    expect(html).toContain('in CrashLoopBackOff and has restarted 12 times')
    expect(html).toContain('exit code 137 (OOMKilled)')
    expect(html).toContain('Back-off restarting failed container')
    expect(html).toContain('fatal: cannot open /etc/app.conf')
    expect(html).toContain('data-testid="enrich-usage"')
    expect(html).toContain('data-testid="enrich-usage-request-line"')
    expect(html).toContain('data-testid="enrich-usage-limit-line"')
    // one button for each bar; the graph itself is not drawn, so nothing is read before it is pressed
    expect(html.match(/data-testid="enrich-usage-graph-button"/g)).toHaveLength(2)
    expect(html).toContain('Usage graph')
    expect(html).not.toContain('data-testid="enrich-usage-graph"')
    expect(html).not.toContain('enrich-usage-graph-loading')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('78%')
    expect(html).toContain('data-testid="enrich-node"')
    expect(html).toContain('href="https://runbooks.example.com/crash"')
  })

  it('says events were cut only where the answer held more than it shows', () => {
    const ev = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'Warning', reason: 'R', message: `m${i}`, count: 1, last_timestamp: `2026-12-11T00:${String(10 + i).padStart(2, '0')}:00Z` }))
    const withEvents = (n: number) => podFact({ name: 'api-1', node_name: 'n1', containers: [{ name: 'app', restart_count: 1, state: { waiting: { reason: 'CrashLoopBackOff' } } }], events: ev(n) })
    expect(draw('KubePodCrashLooping', labels, { pod: ok(withEvents(6)) })).not.toContain('enrich-events-cut')
    expect(draw('KubePodCrashLooping', labels, { pod: ok(withEvents(7)) })).toContain('enrich-events-cut')
  })

  it('counts the log\'s lines before the empty ones are left out', () => {
    const forty = Array.from({ length: 40 }, (_, i) => (i % 20 === 5 ? '' : `line ${i}`)).join('\n') + '\n'
    expect(draw('KubePodCrashLooping', labels, { pod: ok(crashPod), logContainer: 'app', logs: ok(forty) })).toContain('enrich-logs-cut')
  })

  it('says the log is cut where it holds as many lines as were asked for, and not before', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')
    const cut = draw('KubePodCrashLooping', labels, { pod: ok(crashPod), logContainer: 'app', logs: ok(lines(40)) })
    expect(cut).toContain('data-testid="enrich-logs-cut"')
    expect(draw('KubePodCrashLooping', labels, { pod: ok(crashPod), logContainer: 'app', logs: ok(lines(5)) })).not.toContain('enrich-logs-cut')
  })

  it('draws a runbook that is no http(s) address as text, never as a link', () => {
    const html = draw('KubePodCrashLooping', labels, { allowed: false }, { runbook_url: 'javascript:alert(1)' })
    expect(html).toContain('data-testid="enrich-runbook"')
    expect(html).not.toContain('href="javascript:')
  })

  it('draws no runbook line without the annotation', () => {
    expect(draw('KubePodCrashLooping', labels, { allowed: false })).not.toContain('enrich-runbook')
  })

  it('says which reads the person may not make', () => {
    const html = draw('KubePodCrashLooping', labels, { pod: { state: 'forbidden' }, node: { state: 'forbidden' } })
    expect(html).not.toContain('enrich-unreadable')
    expect(html).toContain('The Pod: no permission to read it.')
    expect(html).toContain('The node: no permission to read it.')
    expect(html).not.toContain('enrich-events')
  })

  it('says so of a Job\'s Pods and a node\'s use too', () => {
    const job = draw('KubeJobFailed', { namespace: 'batch', job_name: 'nightly-1' }, { jobPods: { state: 'forbidden' } })
    expect(job).toContain('The Job&#x27;s Pods: no permission to read it.')
    expect(draw('KubeJobFailed', { namespace: 'batch', job_name: 'nightly-1' }, { jobPods: { state: 'failed', reason: 'upstream timeout' } })).toContain('upstream timeout')
    expect(draw('KubeNodeNotReady', { node: 'n1' }, { nodeUsage: { state: 'forbidden' } })).toContain('The node&#x27;s use: no permission to read it.')
    const unmeasured = draw('KubeNodeNotReady', { node: 'n1' }, { nodeUsage: { state: 'no-metrics' } })
    expect(unmeasured).toContain('There is no usage reading for this node now.')
    expect(unmeasured).not.toContain('for this Pod')
  })

  it('says what could not be read, and that the Pod is gone when it is', () => {
    expect(draw('KubePodCrashLooping', labels, { pod: { state: 'failed', reason: 'upstream timeout' } })).toContain('upstream timeout')
    const gone = draw('KubePodCrashLooping', labels, { pod: { state: 'gone' } })
    expect(gone).toContain('no longer in the cluster')
  })

  it('writes a node alert from the node, its events and its use', () => {
    const html = draw('KubeNodeNotReady', { node: 'n1' }, {
      node: ok(nodeFact({ name: 'n1', status: 'NotReady', conditions: [{ type: 'Ready', status: 'Unknown', reason: 'NodeStatusUnknown' }], allocated_resources: [{ resource: 'memory', requests: '1Gi (10%)', limits: '2Gi (20%)' }] })),
      nodeEvents: ok([{ type: 'Warning', reason: 'NodeNotReady', message: 'Node n1 status is now: NodeNotReady', count: 1, last_timestamp: '2026-12-11T00:30:00Z' }]),
      nodeUsage: ok({ cpu: '40%', memory: '55%' }),
    })
    expect(html).toContain('Node n1 is NotReady')
    expect(html).toContain('Node n1 status is now: NodeNotReady')
    expect(html).toContain('CPU 40%')
  })

  it('writes a failed Job from the Job and its Pods', () => {
    const html = draw('KubeJobFailed', { namespace: 'batch', job_name: 'nightly-1' }, {
      job: ok(jobFact({ name: 'nightly-1', failed: 4, backoff_limit: 3, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }] })),
      jobPods: ok(jobPods([{ name: 'nightly-1-x', created_at: '2026-12-11T00:10:00Z', status: 'Error', restart_count: 0 }])),
    })
    expect(html).toContain('Job nightly-1 ended as failed (BackoffLimitExceeded)')
    expect(html).toContain('nightly-1-x')
  })

  it('draws the same in Korean from the Korean catalog', () => {
    const html = draw('KubePodCrashLooping', labels, { pod: ok(crashPod), logContainer: '' }, {}, 'ko')
    expect(html).toContain('무슨 뜻인가')
    expect(html).toContain('CrashLoopBackOff 상태입니다. 12번 재시작했습니다')
  })

  it('says the alert is of another cluster and draws no read\'s answer', () => {
    const html = draw('KubePodCrashLooping', labels, { allowed: false, otherCluster: true })
    expect(html).toContain('data-testid="enrich-other-cluster"')
    expect(html).toContain('Select that cluster')
    expect(html).toContain('data-testid="enrich-meaning"')
    expect(draw('KubePodCrashLooping', labels, { allowed: false })).not.toContain('enrich-other-cluster')
  })

  it('says why a Pod or Job holds no events that were not read, and "none" only when there are none', () => {
    const why = 'reading the events took too long; open this again in a moment'
    const none = moduleEn.dashboards.alertEnrich.eventsNone
    const job = { namespace: 'batch', job_name: 'nightly-1' }
    for (const [alert, at, reads] of [
      ['KubePodCrashLooping', labels, (extra: object) => ({ pod: ok(podFact({ name: 'api-1', containers: [{ name: 'app', restart_count: 1, state: { waiting: { reason: 'CrashLoopBackOff' } } }], ...extra })) })],
      ['KubeJobFailed', job, (extra: object) => ({ job: ok(jobFact({ name: 'nightly-1', failed: 1, ...extra })) })],
    ] as const) {
      const unread = draw(alert, at, reads({ events_error: why }))
      expect(unread, alert).toContain(`The events could not be read: ${why}`)
      expect(unread, alert).not.toContain(none)
      const quiet = draw(alert, at, reads({ events: [] }))
      expect(quiet, alert).toContain(none)
      expect(quiet, alert).not.toContain('enrich-unreadable')
    }
  })

  it('has a catalog name for every part a read can fail in', () => {
    for (const lng of [moduleEn, moduleKo]) {
      const parts = lng.dashboards.alertEnrich.parts
      expect(Object.keys(parts).sort()).toEqual(['events', 'job', 'jobPods', 'logs', 'node', 'nodeEvents', 'nodeUsage', 'pod', 'usage'])
    }
  })
})
