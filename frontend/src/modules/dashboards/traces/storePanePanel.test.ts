import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TracesPanel from '../panels/TracesPanel'
import type { Panel } from '../model'
import TraceWaterfall from './TraceWaterfall'
import { storeOfPanel } from './storeRank'
import type { TraceAnswer } from './traceModel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const trace: TraceAnswer = { traceId: 'ab12', spans: [{ spanId: 'a', name: 'op', service: 'svc', start: '2026-01-01T00:00:00Z', durationMs: 5 }], total: 1, hidden: 0, errors: 0, truncated: false }
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

describe('the store a traces panel compares with (SZ-G6)', () => {
  it('is the one store its queries name, the default store when none does, and none when they differ', () => {
    expect(storeOfPanel([{ source: 'tempo-b' }])).toEqual({ source: 'tempo-b' })
    expect(storeOfPanel([{ source: 'tempo-b' }, { source: 'tempo-b' }])).toEqual({ source: 'tempo-b' })
    expect(storeOfPanel([{}])).toBeUndefined()
    expect(storeOfPanel([{ source: 'a' }, { source: 'b' }])).toBeNull()
    expect(storeOfPanel([{ source: 'a' }, {}])).toBeNull()
    expect(storeOfPanel([{ source: 'a' }, { source: 'b', hide: true }])).toEqual({ source: 'a' })
  })
  it('draws the button for a panel naming one store and the reason, not the button, for two', () => {
    const panel = (queries: object[]) => ({ kind: 'traces', queries } as unknown as Panel)
    const one = draw(createElement(TracesPanel, { panel: panel([{ refId: 'A', source: 'tempo-b' }]), title: 'x', result: { trace } as never, fromMs: 0, toMs: 1, cluster: 'k' }))
    expect(one).not.toContain('trace-store-mixed')
    const two = draw(createElement(TraceWaterfall, { trace, cluster: 'k', openSpanId: 'a', store: storeOfPanel([{ source: 'a' }, { source: 'b' }]) }))
    expect(two).toContain('data-testid="trace-store-mixed"')
    expect(two).not.toContain('data-testid="trace-store-compare"')
    const own = draw(createElement(TraceWaterfall, { trace, cluster: 'k', openSpanId: 'a', store: storeOfPanel([{ source: 'a' }]) }))
    expect(own).toContain('data-testid="trace-store-compare"')
    expect(own).not.toContain('trace-store-mixed')
  })
  it('draws no button or reason for a trace read from a file', () => {
    const html = draw(createElement(TraceWaterfall, { trace: { ...trace, source: 'file' }, cluster: '', openSpanId: 'a' }))
    expect(html).not.toContain('trace-store-compare')
    expect(html).not.toContain('trace-store-mixed')
  })
})
