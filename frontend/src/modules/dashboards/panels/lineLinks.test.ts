import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import type { LineLinks } from '@/utils/signalLinks'
import type { LogSearchLine } from '@/services/api/types'
import { addDashboardsStrings } from '../strings'
import { lineLinkTargets } from './lineLinks'
import { lineEntries } from './lineEntries'

// A logs panel's line: its trace (①) opens in Kubeast's trace view when the pool reads the cluster's traces and the
// panel's cluster is the one selected, else at the configured address; its Pod's drawer (②) opens on the selected
// cluster only, for a namespace and pod that are Kubernetes names. Nothing of it is read.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const ID = 'ab12'.repeat(8)
const line = (over: Partial<LogSearchLine> = {}): LogSearchLine => ({ ts: '2026-12-04T10:00:00Z', namespace: 'apps', pod: 'web-1', container: 'app', line: 'GET / 200', ...over })
const view: LineLinks = {
  mode: 'auto',
  logToTrace: { on: true, view: true, labels: ['trace_id'], pattern: 'trace_id=(\\w+)', url: 'https://tempo.example.com/trace/{{traceId}}', placeholder: '{{traceId}}', idPattern: '^(?:[0-9a-f]{16}|[0-9a-f]{32})$' },
  logToPod: { on: true, namespaceLabel: 'k8s_namespace_name', podLabel: 'k8s_pod_name' },
}
const here = { cluster: 'kind-a', currentCluster: 'kind-a', search: '?from=now-1h' }

describe('a line of a logs panel', () => {
  it("opens its trace in Kubeast's view, keeping the address's query, and its Pod's drawer", () => {
    expect(lineLinkTargets(line({ traceId: ID.toUpperCase() }), view, here)).toEqual({ trace: { id: ID, search: `?from=now-1h&trace=${ID}` }, pod: { namespace: 'apps', pod: 'web-1' } })
    // the ID from the text, by the link's pattern
    expect(lineLinkTargets(line({ line: `paid trace_id=${ID} ok` }), view, here).trace?.id).toBe(ID)
  })

  it('of another cluster opens the trace at the address outside, with the ID encoded, and no drawer', () => {
    const t = lineLinkTargets(line({ traceId: ID }), view, { ...here, currentCluster: 'kind-b' })
    expect(t).toEqual({ trace: { id: ID, href: `https://tempo.example.com/trace/${ID}` } })
    // without Kubeast's view the address outside, on the same cluster too
    expect(lineLinkTargets(line({ traceId: ID }), { ...view, logToTrace: { ...view.logToTrace!, view: false } }, here).trace).toEqual({ id: ID, href: `https://tempo.example.com/trace/${ID}` })
  })

  it('without a trace ID, a namespace or a pod name has no such link; with the links off none', () => {
    for (const bad of ['not-an-id', '00000000000000000000000000000000', `${ID}x`]) {
      expect(lineLinkTargets(line({ traceId: bad, line: 'x' }), view, here).trace).toBeUndefined()
    }
    expect(lineLinkTargets(line({ namespace: 'Apps' }), view, here).pod).toBeUndefined()
    expect(lineLinkTargets(line({ pod: '../secrets' }), view, here).pod).toBeUndefined()
    // a line read without its labels: no drawer of a Pod named "undefined"
    expect(lineLinkTargets({ ts: 't', line: 'x' } as unknown as LogSearchLine, view, here).pod).toBeUndefined()
    expect(lineLinkTargets(line({ traceId: ID }), { mode: 'off' }, here)).toEqual({})
    // an address that is not http(s) is no link
    expect(lineLinkTargets(line({ traceId: ID }), { ...view, logToTrace: { ...view.logToTrace!, view: false, url: 'javascript:{{traceId}}' } }, here).trace).toBeUndefined()
  })

  it('gives its links as menu entries that say what they open', () => {
    const t = i18n.t.bind(i18n)
    const act = { trace: () => {}, pod: () => {} }
    const entries = lineEntries(lineLinkTargets(line({ traceId: ID }), view, here), act, t)
    expect(entries.map((e) => [e.testId, e.ariaLabel])).toEqual([
      ['logs-panel-trace', `Open the trace ${ID}`],
      ['logs-panel-pod', 'Open the Pod apps/web-1'],
    ])
    const out = lineEntries({ trace: { id: ID, href: `https://tempo.example.com/trace/${ID}` } }, act, t)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ testId: 'logs-panel-trace-out', href: `https://tempo.example.com/trace/${ID}`, newTab: true, ariaLabel: `Open the trace ${ID} in a new tab` })
    expect(lineEntries({}, act, t)).toEqual([])
  })
})
