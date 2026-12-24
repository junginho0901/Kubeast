import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import { autoRange, autoTitle, autoUnit, filledBlanks, shortNumber, withAutoUnit } from './auto'

const panel = (expr: string, extra: Partial<Panel> = {}): Panel => ({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr }], ...extra })

describe('autoUnit', () => {
  it('takes the unit a metric name suggests when the unit is blank', () => {
    expect(autoUnit(panel('node_memory_MemAvailable_bytes'))?.unit).toBe('bytes')
    expect(autoUnit(panel('rate(node_network_receive_bytes_total[5m])'))?.unit).toBe('binBps')
  })
  it('says nothing for a unit that is set, a kind without numbers, or two queries', () => {
    expect(autoUnit(panel('x_bytes', { fieldDefaults: { unit: 'short' } }))).toBeNull()
    expect(autoUnit(panel('x_bytes', { kind: 'logs' }))).toBeNull()
    const two = panel('x_bytes')
    two.queries!.push({ refId: 'B', store: 'prometheus', expr: 'y_seconds' })
    expect(autoUnit(two)).toBeNull()
  })
  it('leaves a hidden query and another store alone', () => {
    expect(autoUnit(panel('x_bytes', { queries: [{ refId: 'A', store: 'loki', expr: '{app="x"}' }] }))).toBeNull()
    expect(autoUnit(panel('x_bytes', { queries: [{ refId: 'A', store: 'prometheus', expr: 'x_bytes', hide: true }] }))).toBeNull()
  })
})

describe('autoUnit leaves a query that changes the scale or holds a moment without a unit', () => {
  it.each([
    'container_memory_working_set_bytes / 1024 / 1024',
    'node_filesystem_avail_bytes / node_filesystem_size_bytes',
    'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m]))) * 1000',
    'rate(node_network_receive_bytes_total[5m]) * 8',
    'process_start_time_seconds',
    'node_memory_MemTotal_bytes * 100',
  ])('%s', (expr) => {
    expect(autoUnit(panel(expr))).toBeNull()
  })
  it('keeps the unit of a plain query, of a number added, and of a ratio times 100', () => {
    expect(autoUnit(panel('node_memory_MemAvailable_bytes + 1'))?.unit).toBe('bytes')
    expect(autoUnit(panel('node_memory_utilization_ratio * 100'))?.unit).toBe('percent')
  })
})

describe('the dashboard view', () => {
  it('draws a blank unit as it is: PanelFrame never fills one in', () => {
    const src = readFileSync(resolve(__dirname, '../../PanelFrame.tsx'), 'utf8')
    expect(src).not.toMatch(/withAutoUnit|autoUnit/)
  })
})

describe('filledBlanks (what Apply writes)', () => {
  it('gives a new panel its automatic title and a blank unit the drawn one', () => {
    expect(filledBlanks({ title: ' ', unit: '' }, { isNew: true, title: 'Node cpu', unit: 'bytes' })).toEqual({ title: 'Node cpu', unit: 'bytes' })
  })
  it('leaves a saved panel\'s blank title blank, and a chosen title and unit as they are', () => {
    expect(filledBlanks({ title: '', unit: '' }, { isNew: false, title: 'Node cpu' })).toEqual({ title: '', unit: '' })
    expect(filledBlanks({ title: 'Mine', unit: 'ms' }, { isNew: true, title: 'Node cpu', unit: 'bytes' })).toEqual({ title: 'Mine', unit: 'ms' })
  })
})

describe('withAutoUnit', () => {
  it('writes the automatic unit into a blank one for drawing, and leaves the stored panel alone', () => {
    const p = panel('node_memory_MemAvailable_bytes')
    expect(withAutoUnit(p).fieldDefaults?.unit).toBe('bytes')
    expect(p.fieldDefaults).toBeUndefined()
  })
  it('returns the very panel when there is nothing to add', () => {
    const p = panel('up')
    expect(withAutoUnit(p)).toBe(p)
  })
})

describe('autoTitle', () => {
  it('makes a title of the metric name', () => {
    expect(autoTitle(panel('node_cpu_seconds_total'))).toBe('Node cpu seconds')
    expect(autoTitle(panel('sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="x"}[5m]))'))).toBe('Container cpu usage seconds')
  })
  it('is blank for a query that names no metric', () => {
    expect(autoTitle(panel(''))).toBe('')
    expect(autoTitle(panel('{app="x"}', { queries: [{ refId: 'A', store: 'loki', expr: '{app="x"}' }] }))).toBe('')
  })
})

describe('autoRange', () => {
  it('is the range of the values, or the unit\'s own for a percent', () => {
    expect(autoRange([{ values: [3, null, 9, 1] }])).toEqual({ min: 1, max: 9 })
    expect(autoRange([{ values: [3, 9] }], 'percent')).toEqual({ min: 0, max: 100 })
    expect(autoRange([{ values: [0.2] }], 'percentunit')).toEqual({ min: 0, max: 1 })
    expect(autoRange([{ values: [null] }])).toBeNull()
  })
  it('writes numbers short', () => {
    expect(shortNumber(0)).toBe('0')
    expect(shortNumber(1234.5678)).toBe('1230')
    expect(shortNumber(0.123456)).toBe('0.123')
  })
})
