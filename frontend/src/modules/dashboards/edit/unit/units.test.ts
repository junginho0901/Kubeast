import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { formatValue } from '@/utils/valueFormat'
import { groupedUnits, searchUnits, suggestUnit, unitExample, unitInfo, UNITS } from './units'

describe('the unit list', () => {
  it('holds only units the panels know how to write', () => {
    for (const u of UNITS) {
      // String writes the number as it is
      if (u.id === 'none' || u.id === 'string') continue
      expect(formatValue(1234.5, u.id), u.id).not.toEqual(formatValue(1234.5, 'none'))
    }
  })

  it('lists each unit once, in a category', () => {
    expect(new Set(UNITS.map((u) => u.id)).size).toBe(UNITS.length)
    expect(groupedUnits(UNITS).flatMap((g) => g.units)).toHaveLength(UNITS.length)
    expect(groupedUnits(UNITS).map((g) => g.category)).toEqual([
      'Misc', 'Acceleration', 'Angle', 'Area', 'Computation', 'Concentration', 'Currency', 'Data', 'Data rate', 'Date & time', 'Energy', 'Flow', 'Force',
      'Hash rate', 'Mass', 'Length', 'Pressure', 'Radiation', 'Rotational Speed', 'Temperature', 'Time', 'Throughput', 'Velocity', 'Volume', 'Boolean',
    ])
  })

  it('shows each with its value written', () => {
    expect(unitExample(unitInfo('bytes')!)).toBe('1.50 MiB')
    expect(unitExample(unitInfo('percentunit')!)).toBe('42%')
    expect(unitExample(unitInfo('ms')!)).toBe('1.50 s')
  })
})

describe('searching units', () => {
  it('finds by id, by name and by every word', () => {
    expect(searchUnits('byte').map((u) => u.id)).toEqual(['bytes', 'decbytes', 'kbytes', 'deckbytes', 'mbytes', 'decmbytes', 'gbytes', 'decgbytes', 'tbytes', 'dectbytes', 'pbytes', 'decpbytes', 'binBps', 'Bps', 'KiBs', 'KBs', 'MiBs', 'MBs', 'GiBs', 'GBs', 'TiBs', 'TBs', 'PiBs', 'PBs'])
    expect(searchUnits('sec iec').map((u) => u.id)).toEqual(['binBps', 'binbps'])
    expect(searchUnits('ΜS')).toEqual([])
    expect(searchUnits('MILLI').map((u) => u.id)).toEqual(['ppm', 'currencymBTC', 'mwatt', 'mamph', 'mamp', 'mvolt', 'mohm', 'mhenry', 'flowmlpm', 'massmg', 'lengthmm', 'pressurembar', 'radmsv', 'ms', 'mlitre'])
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
  it('are units of the table', () => {
    const python = readFileSync(resolve(__dirname, '../../../../../../services/ai-service/app/services/ai/screen_assist.py'), 'utf8')
    const block = /^UNIT_IDS = \(([\s\S]*?)^\)/m.exec(python)![1]
    const told = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1])
    expect(told.length).toBeGreaterThan(30)
    expect(told.filter((id) => !unitInfo(id))).toEqual([])
    // the AI help is told these of the table's units: one put in or out of them, or added to the table, is decided here
    expect(told).toEqual([
      'none', 'short', 'percent', 'percentunit', 'ns', 'µs', 'ms', 's', 'm', 'h', 'd', 'bytes', 'decbytes', 'kbytes', 'mbytes', 'bits', 'decbits',
      'binBps', 'Bps', 'binbps', 'bps', 'reqps', 'ops', 'rps', 'wps', 'iops', 'cps', 'pps', 'eps', 'locale', 'hertz', 'celsius',
    ])
    expect(UNITS).toHaveLength(251)
  })
})
