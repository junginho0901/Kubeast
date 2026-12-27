import { describe, expect, it } from 'vitest'

import { FACTS_MAX, drawnOf, factsOf } from './facts'

const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

describe('the facts of a screen', () => {
  it('holds only what the screen passed', () => {
    expect(factsOf({})).toEqual({})
    expect(factsOf({ timeZone: 'Asia/Seoul', namespace: 'shop' })).toEqual({ time_zone: 'Asia/Seoul', namespace: 'shop' })
    expect(factsOf({ timeZone: 'utc' }).time_zone).toBe('UTC')
    expect(factsOf({ timeZone: '' }).time_zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(factsOf({ timeZone: 'browser' }).time_zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  it('names a cluster only when the words hold it whole', () => {
    const named = (text: string) => factsOf({ text, cluster: 'east-1', clusters: ['east-1', 'west.a', 'west'] }).clusters_named
    expect(named('errors in EAST-1 today')).toEqual([{ name: 'east-1', is: 'this' }])
    expect(named('west의 재시작')).toEqual([{ name: 'west', is: 'other' }])
    expect(named('restarts in west.a.')).toEqual([{ name: 'west.a', is: 'other' }])
    expect(named('northwest and east-10 and west-2')).toBeUndefined()
  })

  it('takes a cluster’s display name for the same cluster as its id', () => {
    const clusters = [{ id: 'prod-1', display_name: 'Blue' }, { id: 'prod-2', display_name: 'Green' }]
    const named = (text: string) => factsOf({ text, cluster: 'prod-1', clusters }).clusters_named
    expect(named('pods in Blue')).toEqual([{ name: 'Blue', is: 'this' }])
    expect(named('pods in Green and prod-1')).toEqual([{ name: 'prod-1', is: 'this' }, { name: 'Green', is: 'other' }])
  })

  it('counts what a panel drew: nothing of it is nothing said, never a zero', () => {
    expect(drawnOf({ series: 0, log_lines: 40, traces: 0 })).toEqual({ log_lines: 40 })
    expect(drawnOf({ spans: 12 })).toEqual({ spans: 12 })
    expect(drawnOf({ series: 0 })).toBeUndefined()
    expect(drawnOf(null)).toBeUndefined()
  })

  it('sends no names of a list that was not read', () => {
    const lists = factsOf({ lists: [{ of: 'labels', ref: 'B', state: 'ok', names: ['app', 'app', 'x'.repeat(201)] }, { of: 'variable:pod', state: 'failed', names: ['old'] }] }).lists
    expect(lists).toEqual([{ of: 'labels', ref: 'B', state: 'ok', names: ['app'] }, { of: 'variable:pod', state: 'failed' }])
  })

  it('numbers the filters and sends a value only when it was among the choices sent', () => {
    expect(factsOf({ filters: [
      { key: 'namespace', op: '=', value: 'shop', choices: ['shop'] },
      { key: 'pod', op: '!=|', value: 'secret-1', choices: ['other'], fixed: true },
      { key: 'app', op: '=~', value: 'a.*' },
    ] }).filters).toEqual([
      { n: 1, key: 'namespace', op: '=', value: 'shop', fixed: false },
      { n: 2, key: 'pod', op: '!=|', fixed: true },
      { n: 3, key: 'app', op: '=~', fixed: false },
    ])
  })

  it('cuts names from the end until 16 KiB, saying which list was cut', () => {
    const long = Array.from({ length: 900 }, (_, i) => `저장소_metric_name_${i}`)
    const facts = factsOf({ namespace: 'shop', lists: [{ of: 'metrics', ref: 'B', state: 'ok', names: long }, { of: 'labels', ref: 'B', state: 'ok', names: ['app'] }] })
    expect(size(facts)).toBeLessThanOrEqual(FACTS_MAX)
    expect(size(facts)).toBeGreaterThan(FACTS_MAX - 100)
    expect(facts.lists?.[0].cut).toBe(true)
    expect(facts.lists?.[0].names?.[0]).toBe(long[0])
    expect(facts.lists?.[1]).toEqual({ of: 'labels', ref: 'B', state: 'ok', names: ['app'] })
    expect(long).toHaveLength(900)
  })
})
