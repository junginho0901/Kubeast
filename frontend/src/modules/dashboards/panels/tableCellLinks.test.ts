import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import TablePanel from './TablePanel'

// A table cell that names a Pod, Service, Node or Namespace is a link to the console's drawer for a person who may read
// that kind: the grants are read from the same queries the app uses, so this test seeds them (the other table tests draw
// with none, where no link is drawn).

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const clientWith = (matrix: Record<string, string[]>) => {
  const qc = new QueryClient()
  qc.setQueryData(['me'], { permissions_matrix: matrix })
  qc.setQueryData(['cluster-features', 'c1'], { modules: { enabled: ['dashboards'] } })
  return qc
}
const draw = (qc: QueryClient, panel: Panel, frames: object[], rowEnv: object = {}) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        ClusterContext.Provider,
        { value: { currentCluster: 'c1', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } as never },
        createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TablePanel, {
          panel, title: 'x', fromMs: 0, toMs: 1, cluster: 'c1',
          result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never,
          rowEnv: { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [], ...rowEnv },
        } as never))),
      ),
    ),
  )
const count = (html: string, part: string) => html.split(part).length - 1
const frame = (labels: Record<string, string>, v: number) => ({ refId: 'A', name: 'm', labels, times: [1, 2], values: [0, v] })
const table: Panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
const rows = [frame({ pod: 'web-1', namespace: 'apps' }, 1), frame({ pod: 'web-2', namespace: 'apps' }, 2)]

describe('a table of pods for a person who may read them', () => {
  const admin = { '*': ['*'] }

  it('draws the pod and namespace cells as links, one for each row and column, naming their kind', () => {
    const html = draw(clientWith(admin), table, rows)
    expect(count(html, 'data-testid="table-cell-link"')).toBe(4)
    expect(count(html, 'data-kind="Pod"')).toBe(2)
    expect(count(html, 'data-kind="Namespace"')).toBe(2)
    expect(count(html, 'class="link-button')).toBeGreaterThanOrEqual(4)
    expect(html).toContain('web-1')
  })

  it('draws no link for a person who holds no read grant, nor on a cluster other than the selected one', () => {
    expect(count(draw(clientWith({}), table, rows), 'table-cell-link')).toBe(0)
    expect(count(draw(clientWith({ other: ['*'] }), table, rows), 'table-cell-link')).toBe(0)
  })

  it('leaves the column that sets a variable to its own button and links the other', () => {
    const picks: Panel = { ...table, ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } } }
    const html = draw(clientWith(admin), picks, rows, { variableNames: ['pick'] })
    expect(count(html, 'data-testid="table-row-select"')).toBe(2)
    expect(count(html, 'data-kind="Pod"')).toBe(0)
    expect(count(html, 'data-kind="Namespace"')).toBe(2)
  })

  it('leaves a cell a link took out of the row\'s menu: no menu column for one with nothing else to list', () => {
    expect(count(draw(clientWith(admin), table, rows), 'table-row-menu')).toBeLessThan(count(draw(clientWith(admin), table, rows), 'table-cell-link'))
  })
})
