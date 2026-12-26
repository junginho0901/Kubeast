import { mount, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FlameChartAnswer } from './flamechart'
import FlameChartView from './FlameChartView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { count?: number }) => (o?.count === undefined ? key : `${key}:${o.count}`) }),
}))
vi.mock('../strings', () => ({}))

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

const answer: FlameChartAnswer = {
  type: 't', units: 'nanoseconds', from: 0, until: 1000, lanes: [{ labels: { thread_id: '7', node: 'n1' } }],
  names: ['main', 'work'], bars: [[0, 0, 0, 500_000_000, 0], [0, 1, 0, 250_000_000, 1]], truncated: false, barsCut: 0, lanesCut: 0,
}

async function draw(a: FlameChartAnswer) {
  mounted = await mount(createElement(FlameChartView, { answer: a }))
  await mounted.settle()
  return mounted
}

describe('the drawing of a flame chart', () => {
  it('draws a lane and a bar for each one of the answer, with no notice on a whole answer', async () => {
    const m = await draw(answer)
    const lane = m.find('profiles-chart-lane')!
    expect(lane.textContent).toContain('node=n1 · thread_id=7')
    expect(lane.textContent).toContain('main · ')
    expect(lane.textContent).toContain('work · ')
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
