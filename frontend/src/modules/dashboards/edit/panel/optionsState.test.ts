import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import { displayValue } from '../../format'
import { applyPanelForm, mappingRows, mappingsOf, panelForm, panelFormProblems } from '../draft'
import { overrideProblems, overrideRows } from '../overrides'
import { carriedUnread, changedCounts, changedTotal, defaultsPatch } from './optionsState'

const base: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel

describe('changed settings and the reset', () => {
  it('counts nothing for a blank panel and each set value for a set one', () => {
    expect(changedCounts(panelForm(base))).toEqual({})
    const f = { ...panelForm(base), unit: 'bytes', decimals: '2', displayName: 'Up', transparent: true }
    expect(changedCounts(f)).toMatchObject({ values: 3, frame: 1 })
    expect(changedTotal(f)).toBe(4)
  })

  it('puts the defaults back and leaves title, kind and queries', () => {
    const p: Panel = { ...base, title: 'T', fieldDefaults: { unit: 'bytes', links: [{ url: 'https://a.example' }], mappings: [{ type: 'special', options: { match: 'nan', result: { text: 'x' } } }] }, options: { legend: { showLegend: false } } }
    const f = panelForm(p)
    expect(changedTotal(f)).toBeGreaterThan(2)
    const out = applyPanelForm(p, { ...f, ...defaultsPatch(f) })
    expect(out.title).toBe('T')
    expect(out.fieldDefaults).toBeUndefined()
    expect(out.options).toBeUndefined()
  })
})

describe('the standard options', () => {
  it('judges decimals from 0 to 15, max under min and a link address', () => {
    const f = { ...panelForm(base), decimals: '16', min: '5', max: '1', links: [{ title: '', url: '', newTab: false, oneClick: false }, { title: '', url: 'javascript:1', newTab: false, oneClick: false }, { title: 'a', url: '/explore?cluster=c', newTab: true, oneClick: false }] }
    const codes = panelFormProblems(f).map((x) => `${x.field}:${x.code}`)
    expect(codes).toEqual(expect.arrayContaining(['decimals:decimalsMax', 'max:minMax', 'links.0.url:required', 'links.1.url:url']))
    expect(codes.some((c) => c.startsWith('links.2'))).toBe(false)
    expect(panelFormProblems({ ...panelForm(base), decimals: '15' })).toEqual([])
    expect(overrideProblems(overrideRows([{ matcher: { kind: 'byName', value: 'a' }, set: { decimals: 16 } }]))).toEqual([{ field: 'overrides.0.decimals', code: 'decimalsMax' }])
  })

  it('writes a display name and links, and takes them out when emptied', () => {
    const f = { ...panelForm(base), displayName: '${__field.labels.pod}', links: [{ title: 'Go', url: 'https://x.example/${__value.text}', newTab: true, oneClick: false }] }
    const out = applyPanelForm(base, f)
    expect(out.fieldDefaults).toEqual({ displayName: '${__field.labels.pod}', links: [{ title: 'Go', url: 'https://x.example/${__value.text}', newTab: true }] })
    const back = applyPanelForm(out, { ...panelForm(out), displayName: '', links: [] })
    expect(back.fieldDefaults).toBeUndefined()
  })

  it('writes a one-click link and reads it back, and writes nothing for one that is off', () => {
    const f = { ...panelForm(base), links: [{ title: '', url: 'https://x.example/a', newTab: false, oneClick: false }, { title: 'Go', url: 'https://x.example/b', newTab: false, oneClick: true }] }
    const out = applyPanelForm(base, f)
    expect(out.fieldDefaults?.links).toEqual([{ url: 'https://x.example/a' }, { title: 'Go', url: 'https://x.example/b', oneClick: true }])
    expect(panelForm(out).links.map((l) => l.oneClick)).toEqual([false, true])
  })

  it('reads and writes regex and special mappings in their place', () => {
    const original = [
      { type: 'regex', options: { pattern: '^5..$', result: { text: 'Server error' } } },
      { type: 'special', options: { match: 'nan', result: { text: 'n/a' } } },
      { type: 'special', options: { match: 'null+nan', result: { text: 'none' } } },
      { type: 'special', options: { match: 'other', result: { text: 'kept' } } },
    ]
    const rows = mappingRows(original)
    expect(rows.map((r) => [r.kind, r.from])).toEqual([['regex', '^5..$'], ['nan', ''], ['nullnan', '']])
    expect(mappingsOf(original, rows)).toEqual(original)
    const edited = mappingsOf(original, rows.map((r) => (r.kind === 'regex' ? { ...r, from: '^4..$' } : r)))
    expect((edited[0] as { options: { pattern: string } }).options.pattern).toBe('^4..$')
  })

  it('judges a regex mapping pattern', () => {
    const f = { ...panelForm(base), mappings: [{ kind: 'regex' as const, from: '(', to: '', text: 'x', color: '' }] }
    expect(panelFormProblems(f).map((x) => `${x.field}:${x.code}`)).toContain('mappings.0.from:regexp')
    // one that looks like /…/ and is not can never match; a plain one with a slash is a whole value and can
    const said = (from: string) => panelFormProblems({ ...f, mappings: [{ ...f.mappings[0], from }] }).map((x) => x.code)
    expect(said('/healthz')).toContain('regexp')
    expect(said('/health/')).not.toContain('regexp')
    expect(said('api/v1')).not.toContain('regexp')
  })

  it('draws a regex mapping on the value and a NaN mapping on NaN', () => {
    const field = { mappings: [{ type: 'regex', options: { pattern: '/^5.*/', result: { text: 'five' } } }, { type: 'special', options: { match: 'nan', result: { text: 'nan!' } } }] }
    expect(displayValue(503, field).text).toBe('five')
    expect(displayValue(NaN, field).text).toBe('nan!')
    expect(displayValue(404, field).text).toBe('404')
  })
})

describe('review fixes', () => {
  it('judges a link address as the value menu does', () => {
    const bad = { ...panelForm(base), links: [{ title: '', url: '/pods?ns=a', newTab: false, oneClick: false }, { title: '', url: 'https://x.example/${__value.text}', newTab: false, oneClick: false }] }
    expect(panelFormProblems(bad).map((x) => `${x.field}:${x.code}`)).toEqual(['links.0.url:url'])
  })

  it('counts the panel left out of the ad hoc filters, and the reset puts it back', () => {
    const f = { ...panelForm(base), adhocExclude: true }
    expect(changedCounts(f).adhoc).toBe(1)
    expect(changedTotal(f)).toBe(1)
    expect({ ...f, ...defaultsPatch(f) }.adhocExclude).toBe(false)
  })

  it('resets the click variable too', () => {
    const f = { ...panelForm({ ...base, kind: 'table' } as Panel), rowColumn: 'pod', rowVariable: 'pod' }
    expect(changedCounts(f).rowSelect).toBe(1)
    expect({ ...f, ...defaultsPatch(f) }).toMatchObject({ rowColumn: '', rowVariable: '' })
  })

  it('gives no carry notice for a kind with options of its own', () => {
    const f = { ...panelForm({ ...base, options: { mapping: 'manual', series: ['a'] } } as Panel), kind: 'xychart' }
    expect(carriedUnread(f, 'timeseries', 'xychart')).toEqual([])
  })
})

describe('what a change of kind leaves unread', () => {
  it('names the options keys the new kind has no control for', () => {
    const p: Panel = { ...base, options: { legend: { showLegend: true }, colWidth: 0.5, strange: 1 } }
    const f = { ...panelForm(p), kind: 'stat' }
    expect(carriedUnread(f, 'timeseries', 'stat')).toContain('strange')
    expect(carriedUnread(panelForm(p), 'timeseries', 'timeseries')).toEqual([])
  })
})
