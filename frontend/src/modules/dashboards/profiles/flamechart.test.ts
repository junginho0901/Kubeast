import { describe, expect, it } from 'vitest'

import { flameChartBlock, flameChartFault, flameChartLanes, flameChartTooLarge, flameChartStep } from './flamechart'

const CPU = 'parca_agent:cpu:nanoseconds:cpu:nanoseconds:delta'

describe('flameChartBlock', () => {
  it('allows a delta type in nanoseconds with a pod over 15 minutes at most', () => {
    expect(flameChartBlock(CPU, 0, 15 * 60_000, 'web-0')).toBeNull()
  })
  it("allows Parca Agent's CPU type, a count of samples with a period in nanoseconds", () => {
    expect(flameChartBlock('parca_agent:samples:count:cpu:nanoseconds:delta', 0, 60_000, 'p')).toBeNull()
  })
  it('names what the server would refuse', () => {
    expect(flameChartBlock('parca_agent:samples:count:cpu:count:delta', 0, 60_000, 'p')).toBe('type')
    expect(flameChartBlock('memory:alloc_objects:count:space:bytes:delta', 0, 60_000, 'p')).toBe('type')
    expect(flameChartBlock('parca_agent:cpu:nanoseconds:cpu:nanoseconds', 0, 60_000, 'p')).toBe('type')
    expect(flameChartBlock('memory:alloc_space:bytes:space:bytes:delta', 0, 60_000, 'p')).toBe('type')
    expect(flameChartBlock(CPU, 0, 15 * 60_000 + 1, 'p')).toBe('range')
    expect(flameChartBlock(CPU, 0, 60_000, '  ')).toBe('pod')
  })
})

describe('flameChartTooLarge', () => {
  it('tells the server refusal of a range too large from another failure', () => {
    expect(flameChartTooLarge('answer too large — the outermost calls of this range do not fit in one flame chart: take a shorter time range')).toBe(true)
    expect(flameChartTooLarge('profile store: server unreachable')).toBe(false)
  })
})

describe('flameChartLanes', () => {
  it('gathers each lane bars with their names and depth', () => {
    const lanes = flameChartLanes({
      type: CPU, units: 'nanoseconds', from: 0, until: 1, truncated: false, barsCut: 0, lanesCut: 0,
      lanes: [{ labels: { thread_id: '12', node: 'n1' } }, { labels: { cpu: '0' } }],
      names: ['main', 'work'],
      bars: [[0, 0, 0, 30, 0], [1, 0, 5, 1, 0], [0, 1, 0, 10, 1]],
    })
    expect(lanes.map((l) => [l.name, l.depths, l.bars.map((b) => b.name)])).toEqual([
      ['node=n1 · thread_id=12', 2, ['main', 'work']],
      ['cpu=0', 1, ['main']],
    ])
  })
})

describe('flameChartFault', () => {
  it('tells the three ways a store answer cannot be drawn apart', () => {
    const shape = 'profile store: the answer is not in the expected shape: '
    expect(flameChartFault(`${shape}the store counted samples but sent no flame chart rows`)).toBe('NoRows')
    expect(flameChartFault(`${shape}a flame chart row's time is outside the range asked for, read as nanoseconds since the Unix epoch`)).toBe('Time')
    expect(flameChartFault(`${shape}the flame chart's amounts are not in nanoseconds`)).toBe('Unit')
    expect(flameChartFault(`${shape}this data cannot make a flame chart: stacks of one thread share a moment`)).toBe('SameTime')
    expect(flameChartFault('profile store: server unreachable')).toBeNull()
  })
})

describe('flameChartStep', () => {
  const a = { from: 1_000, until: 151_000, stepMs: 60_000 } as Parameters<typeof flameChartStep>[0]
  it('is the step a bar starts in, the last one as long as the range leaves it', () => {
    expect(flameChartStep(a, 0)).toEqual({ fromMs: 1_000, toMs: 61_000 })
    expect(flameChartStep(a, 60e9 - 1)).toEqual({ fromMs: 1_000, toMs: 61_000 })
    expect(flameChartStep(a, 60e9)).toEqual({ fromMs: 61_000, toMs: 121_000 })
    expect(flameChartStep(a, 149e9)).toEqual({ fromMs: 121_000, toMs: 151_000 })
  })
})
