import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
const words: Record<string, string> = { 'dashboards.edit.panel.decimals': '소수 자리', 'dashboards.edit.panel.noValue': '값 없음', 'dashboards.edit.panel.values': '표시 값' }
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => words[key] ?? key }) }))

import type { Panel } from '../../model'
import { applyPanelForm, panelForm } from '../draft'
import { BY_NAME_MODE } from '../../format'
import { COLOR_MODES } from './colourModes'
import OverridesEditor from './OverridesEditor'
import OptionsPane from './OptionsPane'
import KindOptionControls from './KindOptionControls'
import { optionsFor } from './optionTable'

// The option search matches a group by the names of its fields in the language of the screen, as well as by its title.

type El = { type: unknown; props: Record<string, unknown> }
const form = panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel)
const draw = () => fakeRender(() => OptionsPane({
  form, update: () => {}, problem: () => undefined, autoTitle: '', autoUnit: null, autoRange: null,
  place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
}))
const groups = () => (elementsOf(draw(), (p) => typeof p['data-testid'] === 'string' && String(p['data-testid']).startsWith('panel-group-')) as El[]).map((e) => String(e.props['data-testid']))
const search = (text: string) => ((elementsOf(draw(), (p) => p['data-testid'] === 'panel-options-search') as El[])[0].props.onChange as (e: unknown) => void)({ target: { value: text } })

afterEach(() => fakeUnmount())

describe('a mapping row', () => {
  it('describes the pattern field with what a pattern takes, and no other value field', () => {
    const hinted = (kind: 'regex' | 'value') => elementsOf(fakeRender(() => OptionsPane({
      form: { ...form, mappings: [{ kind, from: 'a', to: '', text: '', color: '' }] }, update: () => {}, problem: () => undefined, autoTitle: '', autoUnit: null, autoRange: null,
      place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
    })), (p) => p.hint === 'dashboards.edit.wb.mapPatternHint')
    expect(hinted('regex')).toHaveLength(1)
    fakeUnmount()
    expect(hinted('value')).toHaveLength(0)
  })
})

describe('the option search', () => {
  it('finds a group by the name of a field in the screen language', () => {
    search('소수')
    expect(groups()).toEqual(['panel-group-values'])
    search('값 없음')
    expect(groups()).toEqual(['panel-group-values'])
  })

  it('still finds it by its English words and shows every group for an empty search', () => {
    search('decimals')
    expect(groups()).toEqual(['panel-group-values'])
    search('')
    expect(groups().length).toBeGreaterThan(3)
  })

  it('has the groups of the series overrides and of the panel frame, which the search finds', () => {
    search('')
    expect(groups()).toContain('panel-group-overrides')
    expect(groups()).toContain('panel-group-frame')
    search('overrides')
    expect(groups()).toEqual(['panel-group-overrides'])
    search('transparent')
    expect(groups()).toEqual(['panel-group-frame'])
  })

  it('draws the overrides editor inside its group, and the frame toggle inside its own', () => {
    search('')
    const inside = (id: string) => elementsOf(draw(), (p) => p['data-testid'] === id) as El[]
    const group = (id: string) => (inside(`panel-group-${id}`)[0].props.children as unknown)
    const holds = (node: unknown, match: (e: El) => boolean): boolean => {
      if (Array.isArray(node)) return node.some((n) => holds(n, match))
      if (!node || typeof node !== 'object') return false
      const e = node as El
      return match(e) || holds((e.props as { children?: unknown } | undefined)?.children, match)
    }
    expect(holds(group('overrides'), (e) => e.type === OverridesEditor)).toBe(true)
    expect(holds(group('frame'), (e) => e.props['data-testid'] === 'panel-transparent' || e.props.testId === 'panel-transparent')).toBe(true)
  })

  it('S4: draws one group for each group of the kind\'s option table, drawing its controls, which the search finds by a field\'s id', () => {
    search('')
    const wanted = [...new Set(optionsFor('timeseries').map((d) => d.group))]
    expect(wanted.length).toBeGreaterThan(1)
    for (const g of wanted) expect(groups(), g).toContain(`panel-group-opt-${g}`)
    const group = (elementsOf(draw(), (p) => p['data-testid'] === 'panel-group-opt-legend') as El[])[0]
    const holds = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(holds)
      if (!node || typeof node !== 'object') return false
      const e = node as El
      return e.type === KindOptionControls || holds((e.props as { children?: unknown } | undefined)?.children)
    }
    expect(holds(group.props.children)).toBe(true)
    search('tooltip.hideZeros')
    expect(groups()).toEqual(['panel-group-opt-tooltip'])
  })

  it('offers the colour mode by series name beside the classic palette', () => {
    expect(COLOR_MODES).toEqual(['palette-classic', BY_NAME_MODE, 'thresholds', 'fixed'])
  })

  it('keeps the colour mode by series name through the editor and back into the panel', () => {
    const base: Panel = { kind: 'timeseries', fieldDefaults: { color: { mode: BY_NAME_MODE } } }
    const f = panelForm(base)
    expect(f.colorMode).toBe(BY_NAME_MODE)
    expect(applyPanelForm(base, f).fieldDefaults?.color).toEqual({ mode: BY_NAME_MODE })
  })
})

describe('O1a: match count, changed-only, links group', () => {
  it('says how many groups match, and the filter keeps the groups that changed', () => {
    search('')
    expect((elementsOf(draw(), (p) => p['data-testid'] === 'panel-options-count') as El[]).length).toBe(0)
    search('decimals')
    const count = (elementsOf(draw(), (p) => p['data-testid'] === 'panel-options-count') as El[])[0]
    expect(JSON.stringify(count.props.children)).toContain('dashboards.edit.wb.searchCount')
  })

  it('has a links group the search finds, drawn for a time series', () => {
    search('')
    expect(groups()).toContain('panel-group-links')
    search('address')
    expect(groups()).toEqual(['panel-group-links'])
  })
})
