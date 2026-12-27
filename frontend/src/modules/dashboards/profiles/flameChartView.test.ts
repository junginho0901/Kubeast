import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useShownZone } from '../zoneTime'
import type { FlameChartAnswer } from './flamechart'
import FlameChartView from './FlameChartView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${o.count ?? Object.values(o).join('|')}` : key) }),
}))
vi.mock('../strings', () => ({}))

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

const answer: FlameChartAnswer = {
  type: 't', units: 'nanoseconds', from: 0, until: 1000, lanes: [{ labels: { thread_id: '7', node: 'n1' } }],
  names: ['main', 'work'], bars: [[0, 0, 0, 500_000_000, 0], [0, 1, 0, 250_000_000, 1]], truncated: false, barsCut: 0, lanesCut: 0,
}

async function draw(a: FlameChartAnswer, of = { type: 't', pod: 'web-0' }) {
  mounted = await mount(createElement(FlameChartView, { answer: a, of }))
  await mounted.settle()
  return mounted
}

describe('the drawing of a flame chart', () => {
  it('draws a lane and a bar for each one of the answer, with no notice on a whole answer', async () => {
    const m = await draw(answer)
    const lane = m.find('profiles-chart-lane')!
    expect(lane.textContent).toContain('node=n1 · thread_id=7')
    expect(lane.textContent).toContain('chartBar:main|')
    expect(lane.textContent).toContain('chartBar:work|')
    const bars: string[] = []
    const walk = (n: { nodeName: string; childNodes: unknown[] }) => {
      if (n.nodeName.toLowerCase() === 'rect') bars.push(n.nodeName)
      for (const c of n.childNodes) walk(c as { nodeName: string; childNodes: unknown[] })
    }
    walk(lane)
    expect(bars).toHaveLength(2)
    for (const id of ['profiles-chart-namespace-unknown', 'profiles-chart-lanes-cut', 'profiles-chart-bars-cut']) expect(m.find(id), id).toBeNull()
  })

  it('says how many lanes and bars were left out, and that the namespace is not known', async () => {
    const m = await draw({ ...answer, truncated: true, lanesCut: 3, barsCut: 9, namespaceUnknown: true })
    expect(m.find('profiles-chart-namespace-unknown')).not.toBeNull()
    expect(m.find('profiles-chart-lanes-cut')!.textContent).toBe('dashboards.profiles.chartLanesCut:3')
    expect(m.find('profiles-chart-bars-cut')!.textContent).toBe('dashboards.profiles.chartBarsCut:9')
  })
})

type Node = { nodeName: string; childNodes: Node[]; getAttribute?: (name: string) => string | null }
const all = (n: Node, name: string): Node[] => [...(n.nodeName.toLowerCase() === name ? [n] : []), ...Array.from(n.childNodes ?? []).flatMap((c) => all(c, name))]

describe('the names, the times and the widths of a flame chart', () => {
  it('writes a wide bar its name, names every bar for a screen reader and keeps one Tab stop', async () => {
    const m = await draw({ ...answer, lanes: [...answer.lanes, { labels: { thread_id: '8' } }], bars: [...answer.bars, [1, 0, 0, 1, 1]] })
    const chart = m.find('profiles-chart') as unknown as Node
    expect(all(chart, 'text').map((n) => (n as unknown as { textContent: string }).textContent)).toEqual(['main', 'work'])
    const bars = all(chart, 'g')
    expect(bars.map((g) => g.getAttribute!('aria-label'))).toEqual([
      'dashboards.profiles.chartBar:main|0 ns|500.0 ms', 'dashboards.profiles.chartBar:work|0 ns|250.0 ms', 'dashboards.profiles.chartBar:work|0 ns|1 ns',
    ])
    expect(bars.map((g) => g.getAttribute!('tabindex'))).toEqual(['0', '-1', '-1'])
  })

  it('says which Pod, type and times it is of, with the times under the lanes', async () => {
    const m = await draw({ ...answer, from: 0, until: 60_000 }, { type: 'parca:cpu', pod: 'web-0' })
    const of = m.find('profiles-chart-of')!.textContent!
    expect(of).toContain('web-0')
    expect(of).toContain('parca:cpu')
    expect(m.find('profiles-chart-axis')!.childNodes).toHaveLength(3)
  })

  it('draws a thread busy a tenth of the range as a tenth, however short its samples', async () => {
    const span = 900e9
    const bars = Array.from({ length: 1710 }, (_, i): [number, number, number, number, number] => [0, 0, Math.floor((i * span) / 1710), 52_600_000, 0])
    const m = await draw({ ...answer, from: 0, until: 900_000, bars })
    const chart = m.find('profiles-chart') as unknown as Node
    const width = Number(all(chart, 'svg')[0].getAttribute!('viewBox')!.split(' ')[2])
    const drawn = all(chart, 'rect').reduce((sum, r) => sum + Number(r.getAttribute!('width')), 0)
    expect(drawn / width).toBeCloseTo((1710 * 52_600_000) / span, 3)
  })

  it('says the store cut samples away', async () => {
    const m = await draw({ ...answer, truncated: true, trimmed: true })
    expect(m.find('profiles-chart-trimmed')).not.toBeNull()
  })
})

describe('what a drawn flame chart keeps up with', () => {
  it('draws its times again when the time zone changes', async () => {
    let choose: (zone: string) => void = () => undefined
    const of = { type: 't', pod: 'web-0' }
    const at = Date.UTC(2026, 0, 1)
    const dated = { ...answer, from: at, until: at + 1000 }
    const Page = () => {
      const [zone, setZone] = useState('utc')
      choose = setZone
      useShownZone(zone)
      return createElement(FlameChartView, { answer: dated, of })
    }
    mounted = await mount(createElement(Page))
    await mounted.settle()
    expect(mounted.find('profiles-chart-axis')!.textContent).toContain('2026-01-01 00:00:00')
    choose('Asia/Seoul')
    await mounted.settle()
    expect(mounted.find('profiles-chart-axis')!.textContent).toContain('2026-01-01 09:00:00')
  })

  it('writes how many bars each lane has, and how many were off the range', async () => {
    const m = await draw({ ...answer, truncated: true, barsOutside: 4 })
    expect(m.find('profiles-chart-lane')!.textContent).toContain('chartBarCount:2')
    expect(m.find('profiles-chart-bars-outside')!.textContent).toBe('dashboards.profiles.chartBarsOutside:4')
  })
})

const DAY = Date.UTC(2026, 0, 1)
// two lanes over 150 s in steps of 60 s, the last one 30 s long
const stepped: FlameChartAnswer = {
  ...answer, from: DAY, until: DAY + 150_000, stepMs: 60_000, lanes: [{ labels: { thread_id: '7' } }, { labels: { thread_id: '8' } }],
  bars: [[0, 0, 0, 500_000_000, 0], [0, 0, 60e9, 250_000_000, 1], [1, 0, 120e9, 1_000_000, 1]],
}

describe('a flame chart drawn in steps', () => {
  it('says so, draws a box for every step of every lane and names a bar by its step', async () => {
    const m = await draw(stepped)
    expect(m.find('profiles-chart-steps-note')!.textContent).toBe('dashboards.profiles.chartSteps:60')
    const chart = m.find('profiles-chart') as unknown as Node
    const boxes = all(chart, 'path')
    expect(boxes).toHaveLength(2)
    for (const box of boxes) expect(box.getAttribute!('d')!.match(/M/g)).toHaveLength(3)
    const labels = all(chart, 'g').map((g) => g.getAttribute!('aria-label'))
    expect(labels[0]).toContain('chartStepBar:main|500.0 ms|60|2026-01-01 ')
    expect(labels[1]).toContain('chartStepBar:work|250.0 ms|60|')
    expect(labels[2]).toContain('chartStepBar:work|1.0 ms|30|')
    expect(m.find('profiles-chart-lane')!.textContent).not.toContain('chartBar:')
  })

  it('draws no box, notice or button on an answer of every bar', async () => {
    const m = await draw(answer)
    expect(all(m.find('profiles-chart') as unknown as Node, 'path')).toHaveLength(0)
    expect(m.find('profiles-chart-steps-note')).toBeNull()
    await act(async () => { (m.props(m.findAll((n) => n.attributes?.role === 'img')[0]).onFocus as () => void)() })
    expect(m.find('profiles-chart-read-step')).toBeNull()
  })

  it('reads the step of the picked bar when its button is pressed, and not before', async () => {
    const onStep = vi.fn()
    mounted = await mount(createElement(FlameChartView, { answer: stepped, of: { type: 't', pod: 'web-0' }, onStep }))
    await mounted.settle()
    const bar = mounted.findAll((n) => n.attributes?.role === 'img')[1]
    await act(async () => { (mounted!.props(bar).onFocus as () => void)() })
    expect(onStep).not.toHaveBeenCalled()
    await mounted.click(mounted.find('profiles-chart-read-step'))
    expect(onStep.mock.calls).toEqual([[{ fromMs: DAY + 60_000, toMs: DAY + 120_000 }, 1]])
    // the button names the times alone, the day is in the line above it
    expect(mounted.find('profiles-chart-read-step')!.textContent).toMatch(/^dashboards\.profiles\.chartReadStep:\d\d:\d\d:\d\d\|\d\d:\d\d:\d\d$/)
  })

  it('writes a step shorter than a second to the millisecond, so that its two ends differ', async () => {
    mounted = await mount(createElement(FlameChartView, { answer: { ...answer, from: DAY, until: DAY + 250, stepMs: 100, bars: [[0, 0, 100e6, 1e6, 0]] }, of: { type: 't', pod: 'web-0' }, onStep: () => {} }))
    await mounted.settle()
    const bar = mounted.findAll((n) => n.attributes?.role === 'img')[0]
    await act(async () => { (mounted!.props(bar).onFocus as () => void)() })
    expect(mounted.find('profiles-chart-read-step')!.textContent).toMatch(/:\d\d\.100\|\d\d:\d\d:\d\d\.200$/)
    expect(String(mounted.props(bar)['aria-label'])).toMatch(/\.100$/)
  })

  it('says a bar longer than its step is the sum of its samples, and nothing of it otherwise', async () => {
    const m = await draw({ ...stepped, bars: [[0, 0, 0, 90e9, 0]] })
    expect(m.find('profiles-chart-step-over')).not.toBeNull()
    expect(all(m.find('profiles-chart') as unknown as Node, 'g')[0].getAttribute!('aria-label')).toContain('chartStepBarOver:main|90.00 s|60|')
    await mounted!.unmount()
    mounted = null
    expect((await draw(stepped)).find('profiles-chart-step-over')).toBeNull()
  })

  it('tells of time past a step from a hundredth of it on', async () => {
    const m = await draw({ ...stepped, bars: [[0, 0, 0, 60e9, 0], [0, 0, 60e9 - 1, 0.7e9, 1]] })
    expect(m.find('profiles-chart-step-over')).not.toBeNull()
    await mounted!.unmount()
    mounted = null
    expect((await draw({ ...stepped, bars: [[0, 0, 0, 60.5e9, 0]] })).find('profiles-chart-step-over')).toBeNull()
  })

  it('says how many levels were left out instead of bars', async () => {
    const m = await draw({ ...stepped, truncated: true, levelsCut: 4, barsCut: 90 })
    expect(m.find('profiles-chart-levels-cut')!.textContent).toBe('dashboards.profiles.chartLevelsCut:4')
    expect(m.find('profiles-chart-bars-cut')).toBeNull()
  })
})

describe('the picked bar of a flame chart', () => {
  const bars = (m: Mounted) => m.findAll((n) => n.attributes?.role === 'img')
  const focus = async (m: Mounted, i: number, scroll = vi.fn()) => {
    await act(async () => { (m.props(bars(m)[i]).onFocus as (e: unknown) => void)({ currentTarget: { scrollIntoView: scroll } }) })
    return scroll
  }

  it('is named on a line that stays at the foot of the screen, and is kept above it', async () => {
    const m = await draw(stepped)
    expect(m.find('profiles-chart-pick')).toBeNull()
    const scroll = await focus(m, 0)
    expect(String(m.props(m.find('profiles-chart-pick')).className)).toContain('sticky bottom-0')
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    expect((m.props(bars(m)[0]).style as { scrollMarginBottom: number }).scrollMarginBottom).toBeGreaterThan(80)
  })

  it('scrolls a long name in its own box, reachable by keyboard, with the button outside it', async () => {
    const m = await draw(stepped)
    await focus(m, 0)
    const text = m.find('profiles-chart-picked-scroll')!
    const props = m.props(text)
    expect(String(props.className)).toContain('max-h-20 min-w-0 overflow-y-auto')
    expect([props.tabIndex, props.role, props['aria-label']]).toEqual([0, 'region', 'dashboards.profiles.chartPicked'])
    expect(text.textContent).toContain('chartStepBar:main|')
    await mounted!.unmount()
    mounted = await mount(createElement(FlameChartView, { answer: stepped, of: { type: 't' }, onStep: vi.fn() }))
    await mounted.settle()
    await focus(mounted, 0)
    expect(mounted.find('profiles-chart-picked-scroll')!.textContent).not.toContain('chartReadStep')
    expect(String(mounted.props(mounted.find('profiles-chart-read-step')).className)).toContain('whitespace-normal!')
    // the next bar's name is read from its start
    const box = mounted.find('profiles-chart-picked-scroll') as unknown as { scrollTop: number }
    box.scrollTop = 40
    await focus(mounted, 1)
    expect(box.scrollTop).toBe(0)
  })

  it('leaves alone a focus the person has moved since', async () => {
    const first = await draw(stepped)
    const spy = vi.spyOn(Object.getPrototypeOf(first.container) as { focus: () => void }, 'focus')
    const elsewhere = first.container
    await first.unmount()
    Object.defineProperty(document, 'activeElement', { value: elsewhere, configurable: true })
    try {
      mounted = await mount(createElement(FlameChartView, { answer: stepped, of: { type: 't' }, focusAt: 2 }))
      await mounted.settle()
      expect(spy).not.toHaveBeenCalled()
    } finally {
      delete (document as unknown as { activeElement?: unknown }).activeElement
      spy.mockRestore()
    }
  })

  it('is focused again when the drawing is asked to', async () => {
    const first = await draw(stepped)
    const spy = vi.spyOn(Object.getPrototypeOf(first.container) as { focus: () => void }, 'focus')
    await first.unmount()
    mounted = await mount(createElement(FlameChartView, { answer: stepped, of: { type: 't' }, focusAt: 2 }))
    await mounted.settle()
    expect(spy.mock.contexts).toEqual([bars(mounted)[2]])
    spy.mockRestore()
  })
})

describe('a bar longer than the box it is in', () => {
  it('is drawn to the box’s end and no further', async () => {
    const m = await draw({ ...stepped, bars: [[0, 0, 0, 90e9, 0], [0, 0, 59e9, 30e9, 1]] })
    const chart = m.find('profiles-chart') as unknown as Node
    const width = Number(all(chart, 'svg')[0].getAttribute!('viewBox')!.split(' ')[2])
    const drawn = all(chart, 'rect').map((r) => Number(r.getAttribute!('width')))
    expect(drawn[0]).toBeCloseTo((60 / 150) * width, 6)
    expect(drawn[1]).toBeCloseTo((1 / 150) * width, 6)
    expect(all(chart, 'g')[0].getAttribute!('aria-label')).toContain('|90.00 s|')
    expect(m.find('profiles-chart-step-over')).not.toBeNull()
  })

  it('is told of too where bars shorter than a step reach past it together', async () => {
    const m = await draw({ ...stepped, bars: [[0, 0, 0, 50e9, 0], [0, 0, 50e9, 50e9, 1]] })
    expect(m.find('profiles-chart-step-over')).not.toBeNull()
    expect(all(m.find('profiles-chart') as unknown as Node, 'g')[1].getAttribute!('aria-label')).toContain('chartStepBar:work|')
  })
})
