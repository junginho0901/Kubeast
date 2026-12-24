import { createElement, useState } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from './locales/en.json'
import TimeRangePicker from './TimeRangePicker'
import { runWindows } from './profiles/runWindows'
import { utcOffsetSec } from './layout'
import { formatTime, instantOfText, useZoneField } from './zoneTime'
import type { RangeText } from './timeRange'

// A range typed on a page that draws in a zone of its own leaves it as moments, so the address, a saved view, a saved
// dashboard and a link read it the same whoever opens them; a text already stored without an offset keeps meaning the
// reader's own clock.

const i18n = i18next.createInstance()
const before = process.env.TZ
beforeAll(async () => {
  process.env.TZ = 'Asia/Seoul'
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
afterAll(() => { process.env.TZ = before })
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null; vi.restoreAllMocks() })

const NOW = Date.parse('2026-12-01T12:00:00Z')

async function picker(range: RangeText, timezone: string) {
  const onRange = vi.fn()
  m = await mount(createElement(I18nextProvider, { i18n },
    createElement(TimeRangePicker, { range, timezone, nowMs: NOW, onRange, onTimezone: () => {} })))
  await m.click(m.find('dashboard-time-range'))
  await m.settle()
  return { view: m, onRange }
}
const field = (view: Mounted, id: string): unknown => view.props(view.find(id)).value
const apply = async (view: Mounted) => { await view.click(view.find('dashboard-time-apply')); await view.settle() }

describe('the time picker in a zone of its own', () => {
  it('takes what is typed as that zone and hands it on as a moment', async () => {
    const { view, onRange } = await picker({ from: 'now-1h', to: 'now' }, 'utc')
    await view.change(view.find('dashboard-time-from'), '2026-12-01 10:00')
    await view.change(view.find('dashboard-time-to'), '2026-12-01 11:00')
    await apply(view)
    expect(onRange).toHaveBeenCalledWith({ from: '2026-12-01T10:00:00Z', to: '2026-12-01T11:00:00Z' })
  })

  it('shows a held moment on the zone clock and keeps it as it is when it is not typed over', async () => {
    const held = { from: '2026-10-25T01:30:00Z', to: '2026-10-25T05:00:00Z' }
    const { view, onRange } = await picker(held, 'Europe/Berlin')
    expect(field(view, 'dashboard-time-from')).toBe('2026-10-25 02:30:00')
    await apply(view)
    expect(onRange).toHaveBeenCalledWith(held)
  })

  it('takes a typed doubled time as the earlier moment', async () => {
    const { view, onRange } = await picker({ from: 'now-1h', to: 'now' }, 'Europe/Berlin')
    await view.change(view.find('dashboard-time-from'), '2026-10-25 02:30')
    await apply(view)
    expect(onRange).toHaveBeenCalledWith({ from: '2026-10-25T00:30:00Z', to: 'now' })
  })

  it('refuses a time the zone skips and says so', async () => {
    const { view } = await picker({ from: 'now-1h', to: 'now' }, 'Europe/Berlin')
    await view.change(view.find('dashboard-time-from'), '2026-03-29 02:30')
    await view.settle()
    expect(view.props(view.find('dashboard-time-apply')).disabled).toBe(true)
    expect(view.find('dashboard-time-problem')?.textContent).toContain('Europe/Berlin')
  })

  it('hands on a time typed on the viewer clock as a moment too', async () => {
    const { view, onRange } = await picker({ from: 'now-1h', to: 'now' }, '')
    await view.change(view.find('dashboard-time-from'), '2026-12-01 10:00')
    await apply(view)
    expect(onRange).toHaveBeenCalledWith({ from: '2026-12-01T01:00:00Z', to: 'now' })
  })
})

describe('a range field outside the picker', () => {
  async function probe(initial: string, zone: string) {
    const held: string[] = []
    function Probe() {
      const [value, setValue] = useState(initial)
      const f = useZoneField(value, zone, (next) => { held.push(next); setValue(next) })
      return createElement('input', { ...f.input, 'data-testid': 'f' })
    }
    m = await mount(createElement(Probe))
    return { view: m, held }
  }
  const leave = async (view: Mounted, node: FakeNode | null) => {
    ;(view.props(node).onBlur as () => void)()
    await view.settle()
  }

  it('makes what was typed a moment when it is left, and shows it on the zone clock', async () => {
    const { view, held } = await probe('now-1h', 'utc')
    await view.change(view.find('f'), '2026-12-01 10:00')
    await view.settle()
    expect(field(view, 'f')).toBe('2026-12-01 10:00')
    await leave(view, view.find('f'))
    expect(held.at(-1)).toBe('2026-12-01T10:00:00Z')
    expect(field(view, 'f')).toBe('2026-12-01 10:00:00')
  })

  it('leaves a stored text alone when it is only looked at', async () => {
    const { view, held } = await probe('2026-12-01 10:00', 'utc')
    expect(field(view, 'f')).toBe('2026-12-01 01:00:00')
    await leave(view, view.find('f'))
    expect(held).toEqual([])
  })
})

describe('profiles ranges', () => {
  it('counts the second range in the zone as the first', () => {
    const input = { range: { from: 'now/d', to: 'now' }, tz: 'utc', compare: true, bFrom: 'now/d', bTo: 'now' }
    const { a, b } = runWindows(input, NOW)
    expect(b).toEqual(a)
    expect(a?.fromMs).toBe(Date.parse('2026-12-01T00:00:00Z'))
  })
})

describe('the offsets of a zone', () => {
  const direct = (zone: string, atMs: number): number => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(atMs))
    const at = (type: string) => Number(parts.find((p) => p.type === type)?.value)
    return Math.round((Date.UTC(at('year'), at('month') - 1, at('day'), at('hour'), at('minute'), at('second')) - Math.floor(atMs / 1000) * 1000) / 1000)
  }

  it('are those of the zone on both sides of each change', () => {
    // two changes of Europe/Berlin and one of Australia/Lord_Howe (half an hour), asked out of order
    const changes = [['Europe/Berlin', '2026-03-29T01:00:00Z'], ['Europe/Berlin', '2026-10-25T01:00:00Z'], ['Australia/Lord_Howe', '2026-10-03T15:30:00Z']] as const
    for (const [zone, iso] of changes) {
      for (const by of [7_200_000, -1000, 0, -7_200_000, 1000]) {
        const at = Date.parse(iso) + by
        expect(utcOffsetSec(zone, at), `${zone} ${iso} ${by}`).toBe(direct(zone, at))
      }
    }
    expect(instantOfText('2026-03-29 02:30', 'Europe/Berlin')).toBeNull()
    expect(instantOfText('2026-03-29 02:30', '')).toBe(Date.parse('2026-03-28T17:30:00Z'))
  })

  it('write 10,000 times of a zone without asking the zone for each', () => {
    const asked = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    for (let i = 0; i < 10_000; i += 1) formatTime(NOW - i * 15_000, 'America/New_York')
    // a span of a day is asked at its two ends
    expect(asked.mock.calls.length).toBeLessThan(20)
  })
})
