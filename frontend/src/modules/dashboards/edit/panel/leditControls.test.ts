import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../../strings'
import type { Panel } from '../../model'
import { panelForm, type PanelForm } from '../draft'
import KindOptionControls from './KindOptionControls'
import ListKindOptions from './ListKindOptions'
import { isActive, optionsFor, OPTION_DEFS } from './optionTable'
import { ALL_KINDS, blank, choose } from './leditKit'

// L: every control the option table promises is drawn by the pane's control component, for each kind, in both languages, with
// the words the table names; and the list kinds' new switches are in the pane.

const make = async (lng: 'en' | 'ko') => {
  const i = i18next.createInstance()
  await i.use(initReactI18next).init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i)
  return i
}
let langs: Record<'en' | 'ko', typeof i18next>
beforeAll(async () => {
  langs = { en: await make('en'), ko: await make('ko') }
})
const qc = new QueryClient()
const draw = (lng: 'en' | 'ko', node: unknown, props: object) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n: langs[lng] }, createElement(node as never, props as never))))

// a form for each kind with every switch the `when` rules wait on turned on, so each control is there to be drawn
const open = (kind: string): { panel: Panel; form: PanelForm } => {
  let panel = blank(kind)
  const ons: [string, string | boolean][] = [
    ['draw.style', 'bars'], ['draw.stack', 'normal'], ['axis.scale', 'log'], ['table.footer', true], ['table.cell', 'gauge'], ['logs.details', true], ['stat.textMode', 'value_and_name'],
    ['stat.percentChange', true], ['value.values', true], ['value.orientation', 'vertical'], ['gauge.sizing', 'manual'], ['bargauge.sizing', 'manual'], ['pie.values', true],
  ]
  for (const [id, v] of ons) {
    const def = OPTION_DEFS.find((d) => d.id === id)
    if (def && (def.kinds as string[]).includes(kind)) panel = choose(panel, id, v)
  }
  return { panel, form: panelForm(panel) }
}

describe('the pane draws a control for every option of a kind', () => {
  for (const lng of ['en', 'ko'] as const) {
    for (const kind of ALL_KINDS) {
      const defs = optionsFor(kind)
      if (defs.length === 0) continue
      it(`${kind} in ${lng}`, () => {
        const { form } = open(kind)
        const html = draw(lng, KindOptionControls, { form, defs, update: () => undefined })
        for (const d of defs.filter((x) => isActive(form, x))) expect(html, `${d.id} has its control`).toContain(`data-testid="opt-${d.id}"`)
        // no word is left as the key it was looked up by
        expect(html).not.toMatch(/dashboards\.edit\./)
      })
    }
  }

  it('hides a control whose switch is off and draws it once the switch is on', () => {
    const closed = draw('en', KindOptionControls, { form: panelForm(blank('table')), defs: optionsFor('table'), update: () => undefined })
    expect(closed).not.toContain('data-testid="opt-table.cellMode"')
    expect(closed).not.toContain('data-testid="opt-table.countRows"')
    const form = panelForm(choose(choose(blank('table'), 'table.cell', 'color-background'), 'table.footer', true))
    const opened = draw('en', KindOptionControls, { form, defs: optionsFor('table'), update: () => undefined })
    expect(opened).toContain('data-testid="opt-table.cellMode"')
    expect(opened).toContain('data-testid="opt-table.cellRow"')
    expect(opened).toContain('data-testid="opt-table.countRows"')
  })

  it('draws the dashboard list link switches and the annotations list window', () => {
    const dash = draw('en', ListKindOptions, { form: panelForm(blank('dashlist')), update: () => undefined, variableNames: [] })
    expect(dash).toContain('data-testid="list-dash-keep-time"')
    expect(dash).toContain('data-testid="list-dash-include-vars"')
    expect(dash).toContain('Include current time range')
    const anno = draw('ko', ListKindOptions, { form: panelForm(blank('annolist')), update: () => undefined, variableNames: [] })
    expect(anno).toContain('data-testid="list-anno-before"')
    expect(anno).toContain('data-testid="list-anno-after"')
    expect(anno).toContain('앞 시간')
  })
})
