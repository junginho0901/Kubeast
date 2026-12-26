import { describe, expect, it } from 'vitest'
import pageSource from '@/pages/AdvancedSearch.tsx?raw'
import { searchWithExpression, toSearchResult, type SearchResult } from './searchEngine'
import { searchLayer, searchShown, type Searched } from './searchShown'

// Advanced Search runs an expression over the objects it read, a moment after it is typed. Until that search ends, the
// results of the expression before stay what they were: theirs, not the new expression's.

const result = (name: string, namespace = 'shop'): SearchResult => ({ kind: 'Pod', name, namespace, status: 'Running', raw: { apiVersion: 'v1' } })
const readOf = (namespace: string) => ({ items: [{ metadata: { name: 'web' } }, { metadata: { name: 'db' } }], namespace, types: ['pods'] })
const shopRead = readOf('shop')
const searchedOf = (query: string, read = shopRead, results = [result('web')]): Searched => ({
  query, over: read, namespace: read.namespace, types: read.types, results, timeMs: 3,
})
const RUNNING = "status.phase === 'Running'"
const PENDING = "status.phase === 'Pending'"

describe('what Advanced Search shows', () => {
  it('is the results of the expression in the box, over the objects read now', () => {
    expect(searchShown(searchedOf(RUNNING), RUNNING, shopRead)).toEqual({ state: 'done', results: [result('web')], timeMs: 3 })
  })

  it('is searching, not the results of the expression before, until the new one is searched', () => {
    expect(searchShown(searchedOf(RUNNING), PENDING, shopRead)).toEqual({ state: 'searching' })
    expect(searchShown(null, PENDING, shopRead)).toEqual({ state: 'searching' })
  })

  it('is searching again over a new read of the objects (another namespace, a refresh)', () => {
    expect(searchShown(searchedOf(RUNNING), RUNNING, readOf('payments'))).toEqual({ state: 'searching' })
  })

  it('is why the expression could not be read, not 0 results, until another expression is searched', () => {
    const unreadable = { ...searchedOf('!!data', shopRead, []), unreadable: 'Unexpected operator' }
    expect(searchShown(unreadable, '!!data', shopRead)).toEqual({ state: 'unreadable', reason: 'Unexpected operator' })
    expect(searchShown(unreadable, 'data != null', shopRead)).toEqual({ state: 'searching' })
    expect(searchShown(unreadable, '!!data', readOf('payments'))).toEqual({ state: 'searching' })
  })

  it('is nothing with an empty box or nothing read to search', () => {
    expect(searchShown(searchedOf(RUNNING), '  ', shopRead)).toEqual({ state: 'idle' })
    expect(searchShown(searchedOf(RUNNING), RUNNING, undefined)).toEqual({ state: 'idle' })
    expect(searchShown(searchedOf(RUNNING), RUNNING, { items: [] })).toEqual({ state: 'idle' })
    const empty = { items: [], namespace: 'empty', types: ['pods'] }
    expect(searchShown(searchedOf(RUNNING, empty, []), RUNNING, empty)).toEqual({ state: 'idle' })
  })

  it('is why the expression could not be read over a read that listed nothing, not nothing', async () => {
    const empty = { items: [], namespace: 'empty', types: ['pods'] }
    const searchedOver = async (query: string): Promise<Searched> => {
      const { results, timeMs, unreadable } = await searchWithExpression(empty.items, query, { current: false })
      return { query, over: empty, namespace: 'empty', types: ['pods'], results: results.map(toSearchResult), timeMs, unreadable }
    }
    expect(searchShown(await searchedOver('status.phase =='), 'status.phase ==', empty)).toEqual({ state: 'unreadable', reason: 'Expected expression after == at character 15' })
    expect(searchShown(await searchedOver('!!data'), '!!data', empty)).toEqual({ state: 'unreadable', reason: 'Unexpected operator' })
    expect(searchShown(await searchedOver('spec.x && !!data'), 'spec.x && !!data', empty)).toEqual({ state: 'unreadable', reason: 'Unexpected operator' })
    // an expression whose form is computed stays nothing: there is no object to search
    expect(searchShown(await searchedOver('data != null'), 'data != null', empty)).toEqual({ state: 'idle' })
    expect(searchShown(await searchedOver('spec.x > 1'), 'spec.x > 1', empty)).toEqual({ state: 'idle' })
  })
})

describe('what Advanced Search tells the floating chat', () => {
  const now = (namespace: string, read: Parameters<typeof searchLayer>[2]['read']) => ({ namespace, types: ['pods'], read })

  it('gives the results with the expression they answer, and the one in the box as still searched', () => {
    const data = searchLayer(searchedOf(RUNNING), PENDING, now('shop', shopRead))?.data as Record<string, any>
    expect(data.query).toBe(RUNNING)
    expect(data.total).toBe(1)
    expect(data.top_results.map((r: { name: string }) => r.name)).toEqual(['web'])
    expect(data.searching).toEqual({ query: PENDING, namespace: 'shop', selected_resource_types: ['pods'] })
  })

  it('gives the namespace the results were found in, not the one picked since', () => {
    const data = searchLayer(searchedOf(RUNNING), RUNNING, now('payments', undefined))?.data as Record<string, any>
    expect(data.namespace).toBe('shop')
    expect(data.searching).toEqual({ query: RUNNING, namespace: 'payments', selected_resource_types: ['pods'] })
  })

  it('says nothing is under way once the results answer the box', () => {
    const data = searchLayer(searchedOf(RUNNING), RUNNING, now('shop', shopRead))?.data as Record<string, any>
    expect(data).toMatchObject({ query: RUNNING, namespace: 'shop', total: 1 })
    expect(data.searching).toBeUndefined()
  })

  it('gives no earlier result for a read that listed nothing, and nothing for an empty box', () => {
    expect(searchLayer(searchedOf(RUNNING), PENDING, now('empty', { items: [] }))?.data).toEqual({
      query: PENDING, namespace: 'empty', selected_resource_types: ['pods'], total: 0, by_kind: {}, top_results: [],
    })
    expect(searchLayer(searchedOf(RUNNING), '', now('shop', shopRead))).toBeNull()
    expect(searchLayer(null, PENDING, now('shop', shopRead))?.data).toEqual({ query: PENDING, namespace: 'shop', selected_resource_types: ['pods'], searching: true })
  })

  it('says why the expression in the box could not be read, with no count', () => {
    const unreadable = { ...searchedOf('!!data', shopRead, []), unreadable: 'Unexpected operator' }
    const layer = searchLayer(unreadable, '!!data', now('shop', shopRead))
    expect(layer?.summary).toBe('advanced search — query: "!!data" expression not readable: Unexpected operator')
    expect(layer?.data).toEqual({ query: '!!data', namespace: 'shop', selected_resource_types: ['pods'], expression_unreadable: 'Unexpected operator' })
  })

  it('says why the expression could not be read beside the types the read failed or cut, as the toolbar does', () => {
    const gappedRead = { ...shopRead, errors: [{ type: 'services', error: 'services is forbidden' }], cut: [{ type: 'pods', limit: 2, remaining: 5 }] }
    const unreadable = { ...searchedOf('!!data', gappedRead, []), unreadable: 'Unexpected operator' }
    const layer = searchLayer(unreadable, '!!data', { namespace: 'shop', types: ['pods', 'services'], read: gappedRead })
    expect(layer?.summary).toBe('advanced search · kinds failed: 1 (services) · kinds read only up to the first 2: pods — query: "!!data" expression not readable: Unexpected operator')
    expect(layer?.data).toEqual({
      query: '!!data', namespace: 'shop', selected_resource_types: ['pods', 'services'], expression_unreadable: 'Unexpected operator',
      complete: false, failed_types: [{ type: 'services', reason: 'services is forbidden' }], cut_types: [{ type: 'pods', first: 2, of: 7 }],
    })
  })

  it('says why the expression could not be read over a read that listed nothing, with no 0', () => {
    const failedRead = { items: [], namespace: '', types: ['pods'], errors: [{ type: 'pods', error: 'pods is forbidden' }], cut: [] }
    const unreadable = { ...searchedOf('status.phase ==', failedRead, []), unreadable: 'Expected expression after == at character 15' }
    const layer = searchLayer(unreadable, 'status.phase ==', { namespace: '', types: ['pods'], read: failedRead })
    expect(layer?.summary).toBe('advanced search · kinds failed: 1 (pods) — query: "status.phase ==" expression not readable: Expected expression after == at character 15')
    expect(layer?.data).toEqual({
      query: 'status.phase ==', selected_resource_types: ['pods'], expression_unreadable: 'Expected expression after == at character 15',
      complete: false, failed_types: [{ type: 'pods', reason: 'pods is forbidden' }], cut_types: undefined,
    })
    expect(layer?.data).not.toHaveProperty('total')
  })

  it('tells no 0 for an expression that could not be read while another is searched', () => {
    const unreadable = { ...searchedOf('!!data', shopRead, []), unreadable: 'Unexpected operator' }
    expect(searchLayer(unreadable, 'data != null', now('shop', shopRead))?.data).toEqual({
      query: 'data != null', namespace: 'shop', selected_resource_types: ['pods'], searching: true,
    })
  })

  it('says the types the read failed when every list failed, not a complete 0', () => {
    const failedRead = { items: [], errors: [{ type: 'pods', error: 'pods is forbidden' }, { type: 'services', error: 'etcdserver: request timed out' }], cut: [] }
    const layer = searchLayer(null, RUNNING, { namespace: '', types: ['pods', 'services'], read: failedRead })
    expect(layer?.summary).toBe(`advanced search 0 results · kinds failed: 2 (pods, services) — query: "${RUNNING}"`)
    expect(layer?.data).toMatchObject({
      total: 0, complete: false,
      failed_types: [{ type: 'pods', reason: 'pods is forbidden' }, { type: 'services', reason: 'etcdserver: request timed out' }],
    })
  })

  it('says the types cut or failed in the read the results went over, and in the read still searched', () => {
    const cutRead = { ...shopRead, errors: [], cut: [{ type: 'pods', limit: 2, remaining: 5 }] }
    const done = searchLayer(searchedOf(RUNNING, cutRead), RUNNING, now('shop', cutRead))
    expect(done?.summary).toContain(' · kinds read only up to the first 2: pods')
    expect(done?.data).toMatchObject({ total: 1, complete: false, cut_types: [{ type: 'pods', first: 2, of: 7 }] })
    const failedRead = { ...shopRead, errors: [{ type: 'services', error: 'timed out', loaded: 0 }], cut: [] }
    expect(searchLayer(null, RUNNING, now('shop', failedRead))?.data).toMatchObject({
      searching: true, complete: false, failed_types: [{ type: 'services', reason: 'timed out', read_before_failure: 0 }],
    })
  })

  it('is what the page shows and tells', () => {
    // a read that listed nothing is searched too, so an expression that cannot be read says why there
    expect(pageSource).toContain('if (!deferredQuery.trim() || !fetchResult) return')
    expect(pageSource).toContain('const shown = searchShown(deferredSearched, deferredQuery, fetchResult)')
    expect(pageSource).toContain("searchLayer(searched, rawQuery, { namespace, types: Array.from(selectedResources), read: fetchResult })")
    expect(pageSource).toContain('<SearchResultTable results={shownResults} cut={cutTypes} failed={fetchErrors.map((e) => e.type)} />')
    expect(pageSource).toContain("shown.state === 'unreadable' && (")
    expect(pageSource).toContain("t('advancedSearch.unreadable', 'The expression could not be read: {{reason}}', { reason: shown.reason })")
    expect(pageSource).toContain("resultCount={deferredQuery.trim() && shown.state !== 'unreadable' ? shownResults.length : null}")
    expect(pageSource).toContain("shown.state === 'done' && shown.results.length === 0 && (")
  })
})

describe('the summary of a long expression', () => {
  it('keeps what the read left out within the 300 characters the chat keeps', () => {
    const query = `metadata.name === '${'x'.repeat(320)}'`
    const read = { ...shopRead, errors: [{ type: 'services', error: 'timed out' }], cut: [{ type: 'pods', limit: 2, remaining: 5 }] }
    for (const layer of [searchLayer(searchedOf(query, read), query, { namespace: '', types: ['pods'], read }), searchLayer(null, query, { namespace: '', types: ['pods'], read })]) {
      expect(layer?.summary.slice(0, 300)).toContain('kinds failed: 1 (services)')
      expect(layer?.summary.slice(0, 300)).toContain('kinds read only up to the first 2: pods')
    }
  })
})

describe('searchLayer with no expression typed', () => {
  it('tells the kinds whose list failed, as the toolbar does, and nothing when the read is whole', () => {
    const failed = { items: [], namespace: '', types: ['pods'], errors: [{ type: 'pods', error: 'pods is forbidden' }], cut: [] }
    const layer = searchLayer(null, '', { namespace: '', types: ['pods'], read: failed })
    expect(layer?.summary).toContain('kinds failed: 1 (pods)')
    expect(layer?.data).toMatchObject({ complete: false, failed_types: [{ type: 'pods', reason: 'pods is forbidden' }] })
    expect(searchLayer(null, '', { namespace: '', types: ['pods'], read: { items: [], errors: [], cut: [] } })).toBeNull()
  })
})
