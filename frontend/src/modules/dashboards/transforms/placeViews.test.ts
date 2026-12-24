// What fieldLookup, spatial and the geomap draw, without a browser: the two forms, a step card's reason, and the map's
// lines and its counts.

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { TransformRow } from '../edit/draft'
import { FieldLookupForm, SpatialForm } from '../edit/transforms/PlaceForms'
import TransformStepCard from '../edit/transforms/TransformStepCard'
import type { Panel, Transform } from '../model'
import type { PanelResult } from '../panels/common'
import { PANEL_BODIES } from '../panels/bodies'
import { runTransforms } from './index'
import { LineGeometry } from './geometry'
import { loadPlaces } from './places'
import type { Table } from './types'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  await loadPlaces(['countries'])
})
const draw = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, node))
const count = (html: string, s: string) => html.split(s).length - 1
const row = (id: string, options: object): TransformRow => ({ id, options: JSON.stringify(options), disabled: false })

describe('the forms', () => {
  const form = (Form: typeof SpatialForm, r: TransformRow) => draw(createElement(Form, { row: r, onChange: () => undefined, fields: ['cc'], input: [], refIds: [] }))

  it('asks fieldLookup for a field and a table', () => {
    const html = form(FieldLookupForm, row('fieldLookup', { lookupField: 'cc' }))
    expect(html).toContain('data-testid="xform-lookup-field"')
    expect(html).toContain('data-testid="xform-gazetteer"')
    expect(html).toContain('Countries')
  })

  it('asks Line builder for a source and a target, and the other operations for one place', () => {
    const builder = form(SpatialForm, row('spatial', { action: 'modify', modify: { op: 'lineBuilder' } }))
    for (const want of ['aria-label="Source"', 'aria-label="Target"', 'data-testid="xform-spatial-mode"', 'data-testid="xform-target-mode"']) expect(builder).toContain(want)
    const prepare = form(SpatialForm, row('spatial', { action: 'prepare' }))
    expect(prepare).not.toContain('xform-target-mode')
  })
})

describe('a step card', () => {
  const card = (options: Record<string, unknown>) => {
    const steps: Transform[] = [{ id: 'fieldLookup', options }]
    const input: Table[] = [{ refId: 'A', fields: [{ name: 'cc', type: 'string', values: ['KR'] }] }]
    return draw(createElement(TransformStepCard, { row: row('fieldLookup', options), at: 0, count: 1, run: runTransforms(input, steps), input, refIds: ['A'], onChange: () => undefined, onMove: () => undefined, onRemove: () => undefined }))
  }

  it('says why a step was not run, and no empty brackets before a field is chosen', () => {
    expect(card({})).toContain('no lookup field is chosen yet')
    expect(card({})).not.toContain('()')
    expect(card({ lookupField: 'nope' })).toContain('(nope)')
    expect(card({ lookupField: 'cc', gazetteer: 'public/maps/zips.json' })).toContain('has no table')
  })
})

describe('the geomap', () => {
  const Body = PANEL_BODIES.geomap
  const panel = (layer?: object) => ({ kind: 'geomap', ext: {}, options: layer ? { layers: [{ location: layer }] } : {} }) as unknown as Panel
  const show = (result: Partial<PanelResult>, p: Panel = panel()) =>
    draw(createElement(Body, { panel: p, title: '', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...result }, fromMs: 0, toMs: 1000, tableView: false }))
  const tables = (values: unknown[]): Table[] => [{ refId: 'A', fields: [{ name: 'Point', type: 'other', geo: true, values }] }]

  it('draws lines, and says how many rows are hidden under another marker', () => {
    const line = new LineGeometry([[1, 1], [2, 2]])
    const html = show({ tables: tables([line]) })
    expect(count(html, 'data-testid="geomap-line"')).toBe(1)
    const same = show({ tables: [{ refId: 'A', fields: [{ name: 'lat', type: 'number', values: [1, 1] }, { name: 'lon', type: 'number', values: [2, 2] }, { name: 'n', type: 'string', values: ['a', 'b'] }] }] })
    expect(same).toContain('1 row is at the same place as another')
    expect(html).not.toContain('geomap-hidden')
  })

  it('says why a layer cannot be read instead of that nothing has a place', () => {
    const series = [{ refId: 'A', name: 'x', labels: { cc: 'KR' }, times: [1], values: [1] }]
    const html = show({ frames: series }, panel({ mode: 'lookup', lookup: 'cc', gazetteer: 'public/maps/zips.json' }))
    expect(html).toContain('data-testid="geomap-not-read"')
    expect(html).toContain('has no table')
    expect(html).not.toContain('geomap-none')
  })
})
