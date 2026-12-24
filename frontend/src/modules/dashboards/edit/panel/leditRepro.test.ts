import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../../strings'
import type { Override, Panel } from '../../model'
import { panelForm, panelFormProblems, type MappingRow } from '../draft'
import { overridesOf, overrideRows, type OverrideRow } from '../overrides'
import OverridesEditor from './OverridesEditor'
import { active, blank, choose } from './leditKit'

// The four defects the independent review reproduced (R1, R2a, R2b, R3), each as a test that fails on the code as reviewed and
// passes on the fixed code (logs/repro-before.log, logs/repro-after.log).

let i18n: typeof i18next
beforeAll(async () => {
  i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const NAME = 'up{instance="a:9100", job="node"}'
const row = (o: Override): OverrideRow => overrideRows([o])[0]

describe('R1: a series name with a comma survives an edit of another field of its by-names row', () => {
  const o: Override = { matcher: { kind: 'byNames', value: { mode: 'exclude', names: [NAME, 'other'] } }, set: { unit: 's' } }
  it('keeps the names as the list they were', () => {
    const out = overridesOf([o], [{ ...row(o), unit: 'ms' }]) as Override[]
    expect(out[0].matcher.value).toEqual({ mode: 'exclude', names: [NAME, 'other'] })
    expect(out[0].set.unit).toBe('ms')
  })
})

describe('R2: the mapping rows of an override are the editor\'s own rows, kept as typed', () => {
  const o: Override = { matcher: { kind: 'byName', value: 'a' }, set: { mappings: [{ type: 'value', options: { '1': { text: 'OK', index: 0 } } }] } }

  it('R2a: a second row with the same value is a problem to fix, not one more key that swallows the first', () => {
    const r = row(o)
    const added: MappingRow = { kind: 'value', from: '1', to: '', text: 'two', color: '' }
    const form = { ...panelForm({ kind: 'table', overrides: [o] } as Panel), overrides: [{ ...r, mappings: [...(r.mappings as MappingRow[]), added] }] }
    expect(panelFormProblems(form, panelForm({ kind: 'table', overrides: [o] } as Panel)).map((p) => `${p.field}:${p.code}`)).toContain('overrides.0.mappings.1.from:taken')
  })

  it('R2b: a range end typed as "1." or "-" stays in the box while it is typed', () => {
    const typed: MappingRow[] = [{ kind: 'range', from: '1.', to: '-', text: '', color: '' }]
    const form = panelForm({ kind: 'table', overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: {} }] } as Panel)
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(OverridesEditor, { form: { ...form, overrides: [{ ...form.overrides[0], mappings: typed }] }, update: () => undefined, problem: () => undefined })))
    expect(html).toContain('value="1."')
    expect(html).toContain('value="-"')
  })
})

describe('second review: N1 bar gauge sizes by direction, N2 names are trimmed once typed, N3 a row is judged against its own saved row', () => {
  it('N1: the bar gauge reads the least width only upright and the least height only lying or auto', () => {
    const manual = (dir: string) => choose(choose(blank('bargauge'), 'bargauge.sizing', 'manual'), 'value.orientation', dir)
    expect(active(manual('horizontal'), 'bargauge.minWidth')).toBe(false)
    expect(active(manual('auto'), 'bargauge.minWidth')).toBe(false)
    expect(active(manual('vertical'), 'bargauge.minWidth')).toBe(true)
    expect(active(manual('vertical'), 'bargauge.minHeight')).toBe(false)
    expect(active(manual('horizontal'), 'bargauge.minHeight')).toBe(true)
    expect(active(manual('auto'), 'bargauge.minHeight')).toBe(true)
    expect(active(blank('bargauge'), 'bargauge.minHeight')).toBe(false)
  })

  it('N2: a typed names text is cut at each line, an untouched one stays the list it was', () => {
    const o: Override = { matcher: { kind: 'byNames', value: { mode: 'include', names: ['x '] } }, set: {} }
    const typed = overridesOf([o], [{ ...row(o), value: 'a \n b\n\n' }]) as Override[]
    expect((typed[0].matcher.value as { names: string[] }).names).toEqual(['a', 'b'])
    const untouched = overridesOf([o], [{ ...row(o), unit: 's' }]) as Override[]
    expect((untouched[0].matcher.value as { names: string[] }).names).toEqual(['x '])
  })

  it('N3: removing an earlier override does not make an untouched imported mapping row a problem', () => {
    const o0: Override = { matcher: { kind: 'byName', value: 'a' }, set: {} }
    const o1: Override = { matcher: { kind: 'byName', value: 'b' }, set: { mappings: [{ type: 'regex', options: { pattern: '(?i)x', result: { text: 'x' } } }] } }
    const p = { kind: 'table', overrides: [o0, o1] } as Panel
    const saved = panelForm(p)
    expect(panelFormProblems({ ...saved, overrides: [saved.overrides[1]] }, saved)).toEqual([])
    // a row typed now is still judged, and a kind with no mapping column is not
    const typed = { ...saved.overrides[1], mappings: [{ kind: 'regex' as const, from: '(', to: '', text: '', color: '' }] }
    expect(panelFormProblems({ ...saved, overrides: [typed] }, saved).map((x) => `${x.field}:${x.code}`)).toEqual(['overrides.0.mappings.0.from:regexp'])
    expect(panelFormProblems({ ...saved, kind: 'stat', overrides: [typed] }, saved)).toEqual([])
  })
})

describe('R3: a row from before the hide, transform, links and mappings fields keeps what its override holds', () => {
  it('keeps hideFrom, transform, links and mappings when the row has no field for them', () => {
    const base: Override = { matcher: { kind: 'byName', value: 'a' }, set: { unit: 's', 'custom.hideFrom': { legend: true, tooltip: false, viz: false }, 'custom.transform': 'constant', links: [{ title: 't', url: 'u' }], mappings: [{ type: 'value', options: { '1': { text: 'x', index: 0 } } }] } }
    const old = { kind: 'byName', value: 'a', unit: 'ms', decimals: '', displayName: '', min: '', max: '', color: '', fillBelowTo: '', base } as unknown as OverrideRow
    const out = overridesOf([base], [old]) as Override[]
    expect(out[0].set['custom.hideFrom']).toEqual({ legend: true, tooltip: false, viz: false })
    expect(out[0].set['custom.transform']).toBe('constant')
    expect(out[0].set.links).toEqual([{ title: 't', url: 'u' }])
    expect(out[0].set.mappings).toEqual(base.set.mappings)
    expect(out[0].set.unit).toBe('ms')
  })
})
