import { describe, expect, it } from 'vitest'

import { queryOptionExtras, queryOptions, variableFocusCss } from './variableState'

describe('variableFocusCss', () => {
  it('dims every panel and lifts the ones in reach', () => {
    const css = variableFocusCss(['p1', 'p2'])
    expect(css).toContain('[data-focus-var] [data-panel]{opacity:.3;pointer-events:none')
    expect(css).toContain('[data-focus-var] [data-panel="p1"],[data-focus-var] [data-panel="p2"]{opacity:1')
  })

  it('leaves out a name that could break out of the selector', () => {
    expect(variableFocusCss(['a"],body{x:y}'])).not.toContain('body')
  })
})

const fixed = [{ text: 'Everything', value: 'all-things' }, { text: 'b', value: 'b' }]

describe('static options of a query variable', () => {
  it('reads them and their order from the ext an import keeps', () => {
    expect(queryOptionExtras({ staticOptions: fixed, staticOptionsOrder: 'after', regexApplyTo: 'text' })).toEqual({ staticOptions: fixed, staticOptionsOrder: 'after', regexApplyTo: 'text' })
    expect(queryOptionExtras(undefined)).toEqual({})
    expect(queryOptionExtras({ staticOptionsOrder: 'sideways', regexApplyTo: 1 })).toEqual({})
  })

  it('puts them before the query results by default, and drops a value the query also gave', () => {
    const got = queryOptions(['z', 'b', 'a'], undefined, 1, queryOptionExtras({ staticOptions: fixed }))
    expect(got.map((o) => o.value)).toEqual(['all-things', 'a', 'b', 'z'])
    expect(got.filter((o) => o.value === 'b')).toHaveLength(1)
  })

  it('puts them after the query results', () => {
    const got = queryOptions(['z', 'a'], undefined, 1, { staticOptions: fixed, staticOptionsOrder: 'after' })
    expect(got.map((o) => o.value)).toEqual(['a', 'z', 'all-things', 'b'])
  })

  it('sorts them in with the query results', () => {
    const got = queryOptions(['z', 'a'], undefined, 1, { staticOptions: fixed, staticOptionsOrder: 'sorted' })
    expect(got.map((o) => o.text)).toEqual(['Everything', 'a', 'b', 'z'])
  })

  it('leaves the value as the store gave it when the regex is applied to the text', () => {
    expect(queryOptions(['node-1'], 'node-(\\d)', 0, { regexApplyTo: 'text' })).toEqual([{ text: '1', value: 'node-1' }])
    expect(queryOptions(['node-1'], 'node-(\\d)', 0, { regexApplyTo: 'value' })).toEqual([{ text: '1', value: '1' }])
  })
})
