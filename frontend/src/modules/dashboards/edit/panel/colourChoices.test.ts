import { afterEach, describe, expect, it, vi } from 'vitest'
import i18next from 'i18next'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const lang = vi.hoisted(() => ({ current: 'en' }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: i18next.getFixedT(lang.current) }) }))

import en from '../../locales/en.json'
import ko from '../../locales/ko.json'
import { COLOR_TOKENS, type Panel } from '../../model'
import { panelForm } from '../draft'
import { blankOverride } from '../overrides'
import CustomDropdown from '@/components/CustomDropdown'
import { FieldSelect } from '../controls'
import { colourChoices } from './colourChoices'
import OverridesEditor from './OverridesEditor'
import OptionsPane from './OptionsPane'

await i18next.init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })

type El = { type: unknown; props: Record<string, unknown> }
type Choice = { value: string; label: string; swatch?: string }
const tokenId = /^(series-\d+|state-(ok|warn|crit|info)|neutral)$/

afterEach(() => {
  fakeUnmount()
  lang.current = 'en'
})

// The colour fields name a colour by its words and show it, not by the token id it is stored as.
describe('the colour choices', () => {
  it('names each token by its translated name and hue, with the colour as its swatch, in both languages', () => {
    for (const code of ['en', 'ko'] as const) {
      const t = i18next.getFixedT(code)
      const c = colourChoices(t)
      expect(c.map((x) => x.value)).toEqual([...COLOR_TOKENS])
      for (const x of c) {
        expect(x.label, `${code} ${x.value}`).not.toMatch(tokenId)
        expect(x.swatch, `${code} ${x.value}`).toBe(`var(--color-${x.value})`)
      }
      const words = (code === 'en' ? en : ko).dashboards.edit.colour
      expect(c.find((x) => x.value === 'series-2')?.label).toBe(`${words.series.replace('{{n}}', '2')} (${words.hue.violet})`)
      expect(c.find((x) => x.value === 'state-crit')?.label).toBe(`${words['state-crit']} (${words.hue.red})`)
    }
    expect(colourChoices(i18next.getFixedT('en')).find((x) => x.value === 'series-2')?.label).toBe('Series 2 (violet)')
  })

  it('names the info state by the hue it draws, the same as series 1', () => {
    const c = colourChoices(i18next.getFixedT('en'))
    expect(c.find((x) => x.value === 'state-info')?.label).toBe('Info (sky)')
    expect(c.find((x) => x.value === 'series-1')?.label).toBe('Series 1 (sky)')
    expect(colourChoices(i18next.getFixedT('ko')).find((x) => x.value === 'state-info')?.label).not.toContain(ko.dashboards.edit.colour.hue.blue)
  })

  it('gives series-2 and series-10 different colour names, and every label is its own', () => {
    const c = colourChoices(i18next.getFixedT('en'))
    const hue = (v: string) => /\((.*)\)$/.exec(c.find((x) => x.value === v)?.label ?? '')?.[1]
    expect(hue('series-2')).not.toBe(hue('series-10'))
    expect(new Set(c.map((x) => x.label)).size).toBe(c.length)
  })

  it('keeps a token it does not know as the chosen one, without a swatch', () => {
    const c = colourChoices(i18next.getFixedT('en'), 'purple')
    expect(c[c.length - 1]).toEqual({ value: 'purple', label: 'purple (as imported)' })
  })
})

const choicesOf = (root: unknown, label: string): Choice[] => {
  const field = (elementsOf(root, (p) => p.label === label) as El[])[0]
  expect(field, label).toBeDefined()
  const select = (field.props.children as (ids: object) => El)({})
  return select.props.options as Choice[]
}

describe('the dropdown behind the colour fields', () => {
  it('FieldSelect hands each choice swatch on to the dropdown, which draws it in the closed field and in the list', () => {
    const el = FieldSelect({ value: 'series-2', onChange: () => {}, options: colourChoices(i18next.getFixedT('en')) }) as unknown as El
    expect((el.props.options as { value: string; swatch?: string }[]).find((o) => o.value === 'series-2')?.swatch).toBe('var(--color-series-2)')
    expect(el.type).toBe(CustomDropdown)
  })
})

describe('the four colour fields', () => {
  const ownColour = (code: string) => (code === 'en' ? en : ko).dashboards.edit.ov.ownColor

  it('the override colour list shows names and swatches, after the series own colour', () => {
    const base = panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel)
    const form = { ...base, overrides: [{ ...blankOverride(), color: 'series-2' }] }
    const options = choicesOf(fakeRender(() => OverridesEditor({ form, update: () => {}, problem: () => undefined })), en.dashboards.edit.ov.color)
    expect(options[0].label).toBe(ownColour('en'))
    const colours = options.slice(1)
    expect(colours).toHaveLength(COLOR_TOKENS.length)
    for (const o of colours) {
      expect(o.label).not.toMatch(tokenId)
      expect(o.swatch).toMatch(/^var\(--color-/)
    }
  })

  it('the fixed colour, a threshold step and a value mapping list the same names and swatches', () => {
    const base = panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel)
    const form = {
      ...base,
      colorMode: 'fixed',
      colorToken: 'series-2',
      thresholds: true,
      steps: [{ value: '', color: 'state-ok' }],
      mappings: [{ kind: 'value', from: '', to: '', text: '', color: 'series-10' }],
    } as never
    const draw = () => fakeRender(() => OptionsPane({
      form, update: () => {}, problem: () => undefined, autoTitle: '', autoUnit: null, autoRange: null,
      place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
    }))
    const all = (elementsOf(draw(), (p) => typeof p.children === 'function') as El[])
      .map((f) => (f.props.children as (ids: object) => El)({}))
      .filter((e) => Array.isArray(e?.props?.options) && (e.props.options as Choice[]).some((o) => o.value === 'series-2'))
    expect(all.map((s) => s.props.value).sort()).toEqual(['series-10', 'series-2', 'state-ok'])
    for (const select of all) {
      const colours = (select.props.options as Choice[]).filter((o) => o.value !== '')
      expect(colours.length).toBeGreaterThanOrEqual(COLOR_TOKENS.length)
      for (const o of colours) {
        expect(o.label, o.value).not.toMatch(tokenId)
        expect(o.swatch, o.value).toBe(`var(--color-${o.value})`)
      }
    }
  })
})
