import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// The parts the time controls draw: the offset beside the range when the zone is not the browser's, the calendar names
// in the picker and the range label, and the Auto refresh with the interval it comes to. Run as React's hooks are
// faked (testing/fakeHooks.ts), no DOM.

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  const { fakeHooks } = await import('@/testing/fakeHooks')
  return { ...real, ...fakeHooks, default: { ...real, ...fakeHooks } }
})
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}|${JSON.stringify(opts)}` : key) }) }))
vi.mock('@/components/ui/Select', () => ({ default: () => null }))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => undefined }))
vi.mock('./screenHooks', () => ({ useAfter: () => false }))

import Select from '@/components/ui/Select'
import { afterEach } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'
import { utcOffsetSec } from './layout'
import RefreshControls from './RefreshControls'
import TimeRangePicker from './TimeRangePicker'
import { offsetText } from './timeRange'

afterEach(() => fakeUnmount())

const NOW = Date.UTC(2026, 11, 13, 10, 0, 0)
const noop = () => {}
const picker = (over: Partial<Parameters<typeof TimeRangePicker>[0]> = {}) =>
  fakeRender(() => TimeRangePicker({ range: { from: 'now-1h', to: 'now' }, timezone: '', nowMs: NOW, onRange: noop, onTimezone: noop, ...over }))

describe('the time range button', () => {
  it('shows the offset of a zone that is not the browser\'s, and none for the browser\'s own', () => {
    // a zone whose offset is not the one of the machine the test runs on
    const zone = utcOffsetSec('Asia/Seoul', NOW) === utcOffsetSec('browser', NOW) ? 'America/New_York' : 'Asia/Seoul'
    const other = picker({ timezone: zone })
    const badge = elementsOf(other, (p) => p['data-testid'] === 'dashboard-time-offset')
    expect(badge).toHaveLength(1)
    expect(textsOf(badge[0]).join('')).toBe(offsetText(utcOffsetSec(zone, NOW)))
    expect(textsOf(badge[0]).join('')).toMatch(/^UTC[+-]\d/)
    expect(elementsOf(picker({ timezone: 'browser' }), (p) => p['data-testid'] === 'dashboard-time-offset')).toHaveLength(0)
    expect(elementsOf(picker({ timezone: '' }), (p) => p['data-testid'] === 'dashboard-time-offset')).toHaveLength(0)
  })

  it('names a calendar range by its words, not as a custom range', () => {
    const tree = picker({ range: { from: 'now/d', to: 'now' } })
    const button = elementsOf(tree, (p) => p['data-testid'] === 'dashboard-time-range')[0]
    expect(textsOf(button).join('')).toContain('dashboards.view.calendar.todaySoFar')
    expect(String(button.props['aria-label'])).toContain('dashboards.view.calendar.todaySoFar')
  })

})

// a long range in Korean on a 390 px screen: the button stuck out of the page, so the page scrolled sideways, and a
// press that scrolled it closed the window as it opened
describe('the time range button on a narrow screen', () => {
  const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')

  it('may be narrower than its words, which are cut', () => {
    const tree = picker({ range: { from: '2026-12-27T11:49:00Z', to: '2026-12-27T12:02:00Z' } })
    const button = elementsOf(tree, (p) => p['data-testid'] === 'dashboard-time-range')[0]
    expect(String(button.props.className).split(' ')).toContain('max-w-full')
    const wrapper = tree as unknown as { props: { className?: string } }
    expect(String(wrapper.props.className).split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'max-w-full']))
    expect(css).toMatch(/\.page-head > :last-child:not\(:first-child\) \{[^}]*min-width: 0;/)
  })

  // Explore's controls sit in a box of their own inside the page head: that box too may be narrower than the button's words,
  // or it sticks out past the left margin (layout is not measured here, only the class)
  it('sits in an Explore toolbar that may be narrower than it', () => {
    const page = readFileSync(join(process.cwd(), 'src/modules/dashboards/explore/ExplorePage.tsx'), 'utf8')
    expect(page).toMatch(/className="[^"]*\bmin-w-0\b[^"]*" data-testid="explore-toolbar"/)
  })
})

describe('the picker\'s calendar list', () => {
  // the popup opens on a press of the range button; the state stays between renders until the test unmounts
  const opened = (timeOpts?: { fiscalYearStartMonth?: number }) => {
    const closed = picker({ timeOpts })
    const button = elementsOf(closed, (p) => p['data-testid'] === 'dashboard-time-range')[0]
    ;(button.props.onClick as () => void)()
    return picker({ timeOpts })
  }
  const calendarIds = (tree: unknown) => elementsOf(tree, (p) => String(p['data-testid'] ?? '').startsWith('dashboard-calendar-')).map((e) => String(e.props['data-testid']).slice('dashboard-calendar-'.length))

  it('lists the calendar ranges, and the fiscal ones only for a fiscal year that does not start in January', () => {
    expect(calendarIds(opened())).toEqual(expect.arrayContaining(['today', 'previousYear']))
    expect(calendarIds(opened())).not.toContain('thisFiscalYear')
    fakeUnmount()
    expect(calendarIds(opened({ fiscalYearStartMonth: 0 }))).not.toContain('thisFiscalYear')
    fakeUnmount()
    expect(calendarIds(opened({ fiscalYearStartMonth: 3 }))).toEqual(expect.arrayContaining(['thisFiscalYear', 'thisFiscalQuarterSoFar', 'previousFiscalYear']))
  })
})

describe('the refresh choice', () => {
  const options = (spanMs: number) => {
    const tree = fakeRender(() => RefreshControls({ refresh: 'auto', spanMs, paused: false, onRefresh: noop, onPause: noop, onNow: noop }))
    const dropdown = elementsOf(tree, (_p, type) => type === Select)[0]
    return dropdown.props.options as { value: string; label: string }[]
  }

  it('offers Auto, with the interval the range comes to in the unit that reads', () => {
    expect(options(24 * 3_600_000).find((o) => o.value === 'auto')?.label).toBe('dashboards.view.refreshAuto|{"interval":"15m"}')
    expect(options(365 * 24 * 3_600_000).find((o) => o.value === 'auto')?.label).toBe('dashboards.view.refreshAuto|{"interval":"1h"}')
    expect(options(3_600_000).find((o) => o.value === 'auto')?.label).toBe('dashboards.view.refreshAuto|{"interval":"30s"}')
  })
})
