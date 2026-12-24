import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TraceFlame from './TraceFlame'
import { flameDurations, frameName, profileHref, spanFlameTree } from './spanFlame'
import type { TraceSpan } from './traceModel'

// The trace flame view and the profile link: the flame is the waterfall's own spans, the link is built from the span alone.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

const span = (id: string, parent: string | undefined, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan =>
  ({ spanId: id, parentSpanId: parent, name: `op-${id}`, service: 'svc', start: '2026-01-01T00:00:00.000Z', durationMs, ...extra })

describe('the flame tree of a trace', () => {
  it('weights a frame by the time of the span less its children, under the service and name', () => {
    const tree = spanFlameTree([span('a', undefined, 100), span('b', 'a', 30), span('c', 'a', 20)])
    expect(tree.total).toBe(100)
    const a = tree.children[0]
    expect(a.name).toBe('svc: op-a')
    expect(a.self).toBe(50)
    expect(a.children.map((c) => c.name).sort()).toEqual(['svc: op-b', 'svc: op-c'])
  })

  it('never draws a frame wider than its span when the children run at the same time', () => {
    const tree = spanFlameTree([span('a', undefined, 100), span('b', 'a', 80), span('c', 'a', 80), span('d', 'b', 80)])
    expect(tree.total).toBe(100)
    const a = tree.children[0]
    expect(a.total).toBe(100)
    expect(a.self).toBe(0)
    expect(a.children.map((c) => c.total)).toEqual([50, 50])
    // the grandchild fits under the scaled child
    expect(a.children[0].children[0].total).toBeCloseTo(50)
  })

  it('leaves the durations alone when the children fit', () => {
    const time = flameDurations([span('a', undefined, 100), span('b', 'a', 30), span('c', 'a', 20)])
    expect([...time.values()]).toEqual([100, 30, 20])
  })

  it('names a span with no service by its name alone and treats a span whose parent is missing as a root', () => {
    expect(frameName({ name: 'x' })).toBe('x')
    const tree = spanFlameTree([span('b', 'gone', 10, { service: undefined })])
    expect(tree.children.map((c) => c.name)).toEqual(['op-b'])
  })

  it('draws a rectangle per frame and says so when there is no time', () => {
    const html = draw(createElement(TraceFlame, { spans: [span('a', undefined, 100), span('b', 'a', 40)] }))
    expect(html).toContain('data-rects="3"')
    expect(draw(createElement(TraceFlame, { spans: [span('a', undefined, 0)] }))).toContain('trace-flame-none')
  })
})

describe('the link to the profiles screen', () => {
  it('carries the cluster, the service, the pod and the span time widened by 30 s each side, as epoch ms', () => {
    const href = profileHref(span('a', undefined, 250, { namespace: 'shop', pod: 'web-1' }), 'c2') ?? ''
    const q = new URLSearchParams(href.split('?')[1])
    expect(href.startsWith('/profiles?')).toBe(true)
    expect(q.get('cluster')).toBe('c2')
    expect(q.get('service')).toBe('svc')
    expect(Number(q.get('to')) - Number(q.get('from'))).toBe(250 + 60_000)
    expect(q.get('from')).toBe(String(Date.parse('2026-01-01T00:00:00.000Z') - 30_000))
    expect(q.get('pod')).toBe('web-1')
    // only what the screen reads
    expect(q.has('span')).toBe(false)
    expect(q.has('namespace')).toBe(false)
    // not the trace parameter, which would open the trace drawer again
    expect(q.has('trace')).toBe(false)
  })

  it('asks for at least a minute even for a span with no length, and leaves the cluster out when none is given', () => {
    const q = new URLSearchParams((profileHref(span('a', undefined, 0)) ?? '').split('?')[1])
    expect(Number(q.get('to')) - Number(q.get('from'))).toBeGreaterThanOrEqual(60_000)
    expect(q.has('cluster')).toBe(false)
  })

  it('is none for a span with no service or no readable start', () => {
    expect(profileHref(span('a', undefined, 5, { service: undefined }))).toBeNull()
    expect(profileHref(span('a', undefined, 5, { start: 'not a time' }))).toBeNull()
  })
})
