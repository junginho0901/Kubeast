import { describe, expect, it } from 'vitest'

// A shared query is read with the width of the panel it comes from, so the two panels send one request.

import { createElement } from 'react'

import { mount, type Mounted } from './renderTest'
import { panelRequests, requestKey, type PanelContext } from './queries'
import type { Panel } from './model'
import { sharedWidthSource } from './sharedQuery'
import { sharedWidthKey, usePublishWidth, useSharedWidth } from './sharedWidth'

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx = (hours: number, widthPx: number): PanelContext => ({
  cluster: 'kind-a', fromMs: TO - hours * 3_600_000, toMs: TO, widthPx, scope: { variables: [], fromMs: TO - hours * 3_600_000, toMs: TO }, utcOffsetSec: 0,
})
const shared = (from: string, kind = 'timeseries'): Panel => ({ kind, title: 'c', queries: [{ refId: 'A', expr: 'up', ext: { sharedFrom: { panel: from, refId: 'A' } } }] } as unknown as Panel)

describe('the width a shared query is read with', () => {
  it('names the one source panel, and none for a stat, a query of its own or two sources', () => {
    expect(sharedWidthSource(shared('a'))).toBe('a')
    expect(sharedWidthSource(shared('a', 'stat'))).toBeNull()
    expect(sharedWidthSource({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }] } as unknown as Panel)).toBeNull()
    expect(sharedWidthSource({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'x', ext: { sharedFrom: { panel: 'a', refId: 'A' } } }, { refId: 'B', expr: 'y', ext: { sharedFrom: { panel: 'b', refId: 'A' } } }] } as unknown as Panel)).toBeNull()
  })

  it('is the source panels width: two panels of two widths send one request', async () => {
    const seen: Array<number | undefined> = []
    const Source = ({ w }: { w: number }) => { usePublishWidth(sharedWidthKey('d', 'a'), w); return null }
    const Consumer = () => { seen.push(useSharedWidth(sharedWidthKey('d', sharedWidthSource(shared('a'))))); return null }
    const m: Mounted = await mount(createElement('div', null, createElement(Source, { w: 640 }), createElement(Consumer)))
    await m.settle()
    expect(seen.at(-1)).toBe(640)
    const own = panelRequests(shared('a'), ctx(6, 320))[0]
    const withSource = panelRequests(shared('a'), ctx(6, seen.at(-1) as number))[0]
    expect(requestKey(own)).not.toEqual(requestKey(withSource))
    expect(requestKey(withSource)).toEqual(requestKey(panelRequests(shared('a'), ctx(6, 640))[0]))
    await m.unmount()
  })
})
