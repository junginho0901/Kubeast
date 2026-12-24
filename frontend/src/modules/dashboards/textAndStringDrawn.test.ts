import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { resolveVariables, toScope, type ResolvedVariable } from './variableState'
import { interpolateText } from './variables'
import TextPanel from './panels/TextPanel'
import StatPanel from './panels/StatPanel'
import TablePanel from './panels/TablePanel'
import type { PanelResult } from './panels/common'
import type { Panel, Variable } from './model'

// What is left of drawing variables and string answers: a link address that is one variable is that value when it is a
// web address (and the encoded part of a longer address otherwise), and the value mappings of a field go over the text
// of a string answer as they go over a value.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const url: Variable = { name: 'url', kind: 'textbox', current: { text: '', value: '' } }

async function drawn(given: string, content: string): Promise<string> {
  const vars: ResolvedVariable[] = await resolveVariables([url], {
    fromMs: FROM, toMs: TO, clusters: [], scopeCluster: 'kind-a', selectedCluster: 'kind-a', selections: { url: [given] },
  }, async () => { throw new Error('a textbox reads no store') })
  const scope = { variables: toScope(vars), fromMs: FROM, toMs: TO, interval: '', intervalMs: 0 }
  const panel: Panel = { kind: 'text', options: { mode: 'markdown', content } }
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TextPanel, {
    panel, title: '', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: FROM, toMs: TO,
    writeText: (s: string) => interpolateText(s, scope),
  })))
}

describe('a link address of a text panel that is one variable', () => {
  it('is the value when the value is a web address', async () => {
    const html = await drawn('https://grafana.example.test/d/abc?orgId=1&x=a b', '[board]($url)')
    expect(html).toContain('href="https://grafana.example.test/d/abc?orgId=1&amp;x=a b"')
    expect(html).toContain('>board</a>')
  })

  it('stays one encoded part when the value is no web address', async () => {
    for (const given of ['javascript:alert(1)', '/relative/path', '//login.example.test', 'data:text/html,x', 'a b']) {
      const html = await drawn(given, '[x]($url)')
      expect(html, given).not.toMatch(/href="(javascript|data):/)
      expect(html, given).toContain(`href="${encodeURIComponent(given)}"`)
    }
  })

  it('stays one encoded part when the address holds more than the variable', async () => {
    const html = await drawn('https://login.example.test', '[x](https://grafana.example.test/go?to=$url)')
    expect(html).toContain('href="https://grafana.example.test/go?to=https%3A%2F%2Flogin.example.test"')
  })
})

describe('the value mappings over the text of a string answer', () => {
  const frame = { refId: 'A', name: '"build 7"', labels: {}, times: [1], values: [null], text: 'build 7', number: true as const }
  const result: PanelResult = { frames: [frame], moreSeries: 0, logs: [], logsTruncated: false }
  const mappings = [{ type: 'value', options: { 'build 7': { text: 'Release seven', color: 'green' } } }]
  const draw = (Kind: typeof StatPanel, panel: Panel) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'Build', result, fromMs: FROM, toMs: TO })))

  it('writes the mapped text in a stat panel, and the text itself where no mapping holds', () => {
    const mapped = draw(StatPanel, { kind: 'stat', title: 'Build', queries: [{ refId: 'A', expr: '"build 7"', instant: true }], fieldDefaults: { mappings } })
    expect(mapped).toContain('>Release seven</span>')
    expect(mapped).not.toContain('>build 7</span>')
    const plain = draw(StatPanel, { kind: 'stat', title: 'Build', queries: [{ refId: 'A', expr: '"build 7"', instant: true }], fieldDefaults: { mappings: [{ type: 'value', options: { other: { text: 'x' } } }] } })
    expect(plain).toContain('>build 7</span>')
  })

  it('writes the mapped text in a table panel', () => {
    const html = draw(TablePanel as typeof StatPanel, { kind: 'table', title: 'Build', queries: [{ refId: 'A', expr: '"build 7"', instant: true }], fieldDefaults: { mappings } })
    expect(html).toContain('>Release seven</td>')
  })
})
