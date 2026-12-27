import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import { waterfallStart } from './spanFilters'

const panel = (spanFilters: unknown) => ({ kind: "traces", options: { spanFilters } }) as Panel

describe('where a traces panel starts', () => {
  it('reads equal conditions as search words and the two switches', () => {
    expect(waterfallStart(panel({ serviceName: ['api'], serviceNameOperator: '=', spanName: ['GET /x'], tags: [{ key: 'http.status_code', operator: '=', value: '500' }], matchesOnly: true, criticalPathOnly: true }))).toEqual({
      query: 'service=api "GET /x" http.status_code=500',
      matchesOnly: true,
      criticalPath: true,
    })
  })

  it('leaves out a condition that is not equals and a list of several values', () => {
    expect(waterfallStart(panel({ serviceName: ['a', 'b'], spanName: ['x'], spanNameOperator: '!=', tags: [{ key: 'k', operator: '=~', value: 'v' }] }))).toEqual({
      notApplied: ['serviceName = a, b', 'spanName != x', 'k =~ v'],
    })
  })

  it('names a duration bound and the tags past the tenth as not applied, and nothing for an empty condition', () => {
    const tags = Array.from({ length: 11 }, (_, i) => ({ key: `k${i}`, value: 'v' }))
    expect(waterfallStart(panel({ from: '1s', fromOperator: '>=', to: '5s', tags }))?.notApplied).toEqual(['k10 = v', 'duration >= 1s', 'duration < 5s'])
    expect(waterfallStart(panel({ serviceNameOperator: '!=', serviceName: [], fromOperator: '>', tags: [{ id: 'x', operator: '=' }] }))).toBeUndefined()
  })

  it('names what a word search would read wrongly or not at all', () => {
    const notApplied = (f: unknown, write?: (s: string) => string) => waterfallStart(panel(f), write)?.notApplied
    expect(waterfallStart(panel({ matchesOnly: true, tags: [{ key: 'db.statement', operator: '=', value: 'select "a" from b' }] }))).toEqual({ matchesOnly: true, notApplied: ['db.statement = select "a" from b'] })
    expect(notApplied({ tags: [{ key: 'error', operator: '=' }] })).toEqual(['error ='])
    expect(waterfallStart(panel({ tags: [{ key: 'code', value: 500 }], from: 100 }))).toEqual({ query: 'code=500', notApplied: ['duration > 100'] })
    expect(notApplied({ from: '$min' }, () => '')).toBeUndefined()
    expect(notApplied({ query: 'abc', adhocFilters: [{ key: 'k' }], filters: [], other: '' })).toEqual(['query', 'adhocFilters'])
  })

  it('starts as before with no span filters', () => {
    expect(waterfallStart(panel(undefined))).toBeUndefined()
    expect(waterfallStart(panel({}))).toBeUndefined()
  })

  it('takes a value written as text as well as a list of one', () => {
    expect(waterfallStart(panel({ serviceName: 'api', spanName: 'GET /x', tags: [{ key: 'k', value: 'v' }] }))?.query).toBe('service=api "GET /x" k=v')
  })

  it('writes the dashboard\'s variables into the values, so a saved $service with "matches only" finds that service', () => {
    const write = (s: string) => s.replace('$service', 'api').replace('${tag}', 'prod')
    expect(waterfallStart(panel({ serviceName: '$service', matchesOnly: true, tags: [{ key: 'env', value: '${tag}' }] }), write)).toEqual({ query: 'service=api env=prod', matchesOnly: true })
    // a value that writes to nothing leaves no word
    expect(waterfallStart(panel({ serviceName: '$service' }), () => '')).toBeUndefined()
    // with no way to write them, the text stays as saved
    expect(waterfallStart(panel({ serviceName: '$service' }))?.query).toBe('service=$service')
  })
})
