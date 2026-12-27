import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { formatValue } from '../../format'
import { groupedUnits, searchUnits, suggestUnit, unitExample, unitInfo, UNITS } from './units'

describe('the unit list', () => {
  it('holds only units the panels know how to write', () => {
    for (const u of UNITS) {
      if (u.id === 'none') continue
      expect(formatValue(1234.5, u.id), u.id).not.toEqual(formatValue(1234.5, 'none'))
    }
  })

  it('lists each unit once, in a category', () => {
    expect(new Set(UNITS.map((u) => u.id)).size).toBe(UNITS.length)
    expect(groupedUnits(UNITS).flatMap((g) => g.units)).toHaveLength(UNITS.length)
    expect(groupedUnits(UNITS).map((g) => g.category)).toEqual(['misc', 'time', 'data', 'dataRate', 'throughput', 'other'])
  })

  it('shows each with its value written', () => {
    expect(unitExample(unitInfo('bytes')!)).toBe('1.50 MiB')
    expect(unitExample(unitInfo('percentunit')!)).toBe('42%')
    expect(unitExample(unitInfo('ms')!)).toBe('1.50 s')
  })
})

describe('searching units', () => {
  it('finds by id, by name and by every word', () => {
    expect(searchUnits('byte').map((u) => u.id)).toEqual(['bytes', 'decbytes', 'kbytes', 'mbytes', 'binBps', 'Bps'])
    expect(searchUnits('sec iec').map((u) => u.id)).toEqual(['binBps', 'binbps'])
    expect(searchUnits('ΜS')).toEqual([])
    expect(searchUnits('MILLI').map((u) => u.id)).toEqual(['ms'])
  })

  it('lists them all for an empty search', () => {
    expect(searchUnits('  ')).toHaveLength(UNITS.length)
  })
})

describe('the unit a metric suggests', () => {
  const ops = (...ids: string[]) => ids.map((id) => ({ id }))
  it.each([
    ['node_memory_MemFree_bytes', [], 'bytes'],
    ['container_memory_usage_bytes', ops('sum'), 'bytes'],
    ['http_request_duration_seconds', ops('avg'), 's'],
    ['http_request_duration_seconds_bucket', ops('rate', 'sum', 'histogram_quantile'), 's'],
    ['node_network_receive_bytes_total', ops('rate'), 'binBps'],
    ['node_network_receive_bytes_total', ops('increase'), 'bytes'],
    ['http_requests_total', ops('rate'), 'ops'],
    ['http_requests_total', ops('increase'), 'short'],
    ['container_cpu_usage_seconds_total', ops('rate', 'sum'), 'short'],
    ['container_cpu_usage_seconds_total', [], 's'],
    ['cpu_ratio', [], 'percentunit'],
    ['node_cpu_utilization', [], 'percentunit'],
    ['disk_used_percent', [], 'percent'],
    ['room_celsius', [], 'celsius'],
    ['kube_pod_info', ops('count'), 'short'],
    ['x_total', ops('rate'), 'ops'],
  ])('%s with %j is %s', (metric, operations, unit) => {
    expect(suggestUnit({ metric, operations })?.unit).toBe(unit)
  })

  it('writes a ratio times 100 as a percent', () => {
    expect(suggestUnit({ metric: 'cpu_ratio', operations: [{ id: 'scalar', params: ['*', '100'] }] })?.unit).toBe('percent')
  })

  it('takes the unit the store keeps for a metric before its name', () => {
    expect(suggestUnit({ metric: 'x', unit: 'seconds' })).toEqual({ unit: 's', reason: 'metadata' })
    expect(suggestUnit({ metric: 'x', unit: 'ratio' })?.unit).toBe('percentunit')
  })

  it('suggests nothing for a name that says nothing', () => {
    expect(suggestUnit({ metric: 'up' })).toBeNull()
    expect(suggestUnit({ metric: 'x', unit: 'furlongs' })).toBeNull()
  })

  it('suggests only units the list holds', () => {
    for (const m of ['a_bytes', 'a_seconds', 'a_milliseconds', 'a_ratio', 'a_percent', 'a_celsius', 'a_hertz', 'a_bytes_total', 'a_seconds_total', 'a_total']) {
      for (const o of [[], ops('rate'), ops('increase')]) {
        const s = suggestUnit({ metric: m, operations: o })
        if (s) expect(unitInfo(s.unit), `${m} ${o.length}`).toBeDefined()
      }
    }
  })
})

describe('the units the AI help is told', () => {
  it('are the picker’s own', () => {
    const python = readFileSync(resolve(__dirname, '../../../../../../services/ai-service/app/services/ai/screen_assist.py'), 'utf8')
    const block = /^UNIT_IDS = \(([\s\S]*?)^\)/m.exec(python)![1]
    expect([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(UNITS.map((u) => u.id).sort())
  })
})
