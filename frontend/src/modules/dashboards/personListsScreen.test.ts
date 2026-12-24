import { mount, type Mounted } from '@/testing/renderTest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'

import { holdPerson } from '@/services/personStorage'
import QueryTools from './explore/builders/QueryTools'
import { browserStorage, loadHistory, recordRunInBrowser } from './explore/history'
import { loadRecent, saveRecent } from './timeRange'
import TimeRangePicker from './TimeRangePicker'

vi.mock('./explore/savedViews/SavedViewTools', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const local: Record<string, string> = {}
Object.assign(window, {
  localStorage: {
    getItem: (k: string) => local[k] ?? null,
    setItem: (k: string, v: string) => { local[k] = v },
    removeItem: (k: string) => { delete local[k] },
    key: (i: number) => Object.keys(local)[i] ?? null,
    get length() { return Object.keys(local).length },
  },
})
vi.stubGlobal('localStorage', window.localStorage)

const screens: Mounted[] = []
const draw = async (el: Parameters<typeof mount>[0]) => {
  const m = await mount(el)
  screens.push(m)
  return m
}
beforeEach(() => { for (const k of Object.keys(local)) delete local[k]; holdPerson('a') })
afterEach(async () => { for (const m of screens.splice(0)) await m.unmount() })

const earlier = { from: 'now-9d', to: 'now-8d' }
const applied = { from: 'now-3d', to: 'now-1d' }
const scope = { store: 'loki', cluster: 'c1', source: '' } as const

describe('a screen drawn before the list it keeps changed', () => {
  it('adds the applied time range to what another tab kept since', async () => {
    const m = await draw(createElement(TimeRangePicker, { range: applied, timezone: 'utc', nowMs: Date.UTC(2026, 0, 15), onRange: () => {}, onTimezone: () => {} }))
    saveRecent([earlier])
    await m.click(m.find('dashboard-time-range'))
    await m.click(m.find('dashboard-time-apply'))
    expect(loadRecent()).toEqual([applied, earlier])
  })

  it('stars a query without dropping what another tab ran since', async () => {
    recordRunInBrowser(scope, '{app="web"}', 1)
    const source = { scope: { cluster: 'c1', source: '' } } as Parameters<typeof QueryTools>[0]['source']
    const m = await draw(createElement(QueryTools, { store: 'loki', source, value: '', onChange: () => {} } as Parameters<typeof QueryTools>[0]))
    await m.click(m.find('explore-history-toggle'))
    recordRunInBrowser(scope, '{app="db"}', 2)
    await m.click(m.findAll((n) => n.attributes?.['aria-label'] === 'dashboards.explore.tools.star')[0] ?? null)
    expect(loadHistory(browserStorage()).map((e) => [e.query, e.starred]).sort()).toEqual([['{app="db"}', false], ['{app="web"}', true]])
  })
})
