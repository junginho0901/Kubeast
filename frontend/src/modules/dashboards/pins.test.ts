import { describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import type { Panel } from './model'
import { panelRequests, type PanelContext } from './queries'
import type { PanelResult } from './panels/common'
import { PIN_MARK, PIN_MAX, mergePins, pinnedRequests, pinsOf } from './pins'

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx: PanelContext = {
  cluster: 'c', fromMs: TO - 3_600_000, toMs: TO, widthPx: 600,
  scope: { variables: [{ name: 'pod', kind: 'query', value: ['a'], text: ['a'], options: ['a', 'b', 'c'] }], fromMs: TO - 3_600_000, toMs: TO },
  utcOffsetSec: 0,
}
const panel = (pins: unknown): Panel => ({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'rate(m{pod="$pod"}[5m])' }, { refId: 'B', expr: 'up{pod="$pod"}' }], ext: { pins } })

describe('values pinned for comparison', () => {
  it('reads the pins: a variable, at most six values, each once', () => {
    expect(pinsOf(panel({ variable: 'pod', values: ['a', 'b', 'a'] }))).toEqual({ variable: 'pod', values: ['a', 'b'] })
    expect(pinsOf(panel({ variable: 'pod', values: Array.from({ length: 9 }, (_, i) => `p${i}`) }))?.values).toHaveLength(PIN_MAX)
    expect(pinsOf(panel({ variable: 'pod', values: [] }))).toBeNull()
    expect(pinsOf({ kind: 'timeseries' })).toBeNull()
  })

  it('sends the panel\'s queries once for each pinned value, with that value written in: at most (1 + pins) times its own', () => {
    const p = panel({ variable: 'pod', values: ['b', 'c'] })
    const own = panelRequests(p, ctx)
    const pinned = pinnedRequests(p, ctx, own)
    expect(pinned).toHaveLength(own.length * 2)
    const named = pinnedRequests(p, { ...ctx, screen: 'dashboard' }, panelRequests(p, { ...ctx, screen: 'dashboard' }))
    expect(named.every((r) => r.kind !== 'skipped' && r.origin === 'dashboard/timeseries')).toBe(true)
    const exprs = pinned.flatMap((r) => (r.kind === 'prometheus' ? [r.refId + ' ' + r.expr] : []))
    expect(exprs).toContain(`A${PIN_MARK}0 rate(m{pod="b"}[5m])`)
    expect(exprs).toContain(`B${PIN_MARK}1 up{pod="c"}`)
    expect(own.length + pinned.length).toBeLessThanOrEqual((1 + PIN_MAX) * own.length)
  })

  it('escapes a pinned value for a regex as the chosen value of the same variable is', () => {
    const multi: PanelContext = { ...ctx, scope: { ...ctx.scope, variables: [{ name: 'pod', kind: 'query', multi: true, value: ['z'], text: ['z'], options: ['/a(b)'] }] } }
    const p: Panel = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up{pod=~"$pod"}' }], ext: { pins: { variable: 'pod', values: ['/a(b)'] } } }
    const pinned = pinnedRequests(p, multi, panelRequests(p, multi))
    // ( and ) are written with two backslashes inside the quoted string: the string reader takes one, the regex the other
    expect(pinned.map((r) => (r.kind === 'prometheus' ? r.expr : ''))).toEqual(['up{pod=~"/a\\\\(b\\\\)"}'])
  })

  it('sends none for a variable the dashboard has not, a panel with no pins or one with no request of its own', () => {
    const own = panelRequests(panel({ variable: 'nope', values: ['x'] }), ctx)
    expect(pinnedRequests(panel({ variable: 'nope', values: ['x'] }), ctx, own)).toEqual([])
    expect(pinnedRequests(panel(undefined), ctx, own)).toEqual([])
    expect(pinnedRequests(panel({ variable: 'pod', values: ['b'] }), ctx, [])).toEqual([])
  })

  it('names each pinned series by its value and puts it with its query', () => {
    const r: PanelResult = {
      frames: [
        { refId: 'A', name: 'cpu', labels: {}, times: [1], values: [1] },
        { refId: `A${PIN_MARK}1`, name: 'cpu', labels: {}, times: [1], values: [2] },
      ],
      moreSeries: 0, logs: [], logsTruncated: false,
    }
    const out = mergePins(r, { variable: 'pod', values: ['b', 'c'] })
    expect(out.frames.map((f) => [f.refId, f.name])).toEqual([['A', 'cpu'], ['A', 'cpu [c]']])
  })
})
