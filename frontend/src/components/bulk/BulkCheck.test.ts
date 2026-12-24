import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import { BulkBar, type BulkButton } from './BulkBar'
import { BulkCell, BulkHeadCell, type BulkColumn } from './BulkCheck'

// The check column and the bar above a list: a row the server refuses writes in cannot be chosen and says why, the most
// that can be chosen shuts the other boxes, a button the role lacks is shut with the reason, and the column holds a box so
// the Columns menu does not list it.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

type Row = { name: string }
const column = (over: Partial<BulkColumn<Row>> = {}): BulkColumn<Row> => ({
  isChosen: () => false,
  toggle: () => {},
  shutReason: () => undefined,
  page: { all: false, some: false, disabled: false, toggle: () => {} },
  label: (r) => `Choose shop/${r.name}`,
  ...over,
})
const page = (all: boolean, some: boolean, disabled: boolean): BulkColumn<Row>['page'] => ({ all, some, disabled, toggle: () => {} })

const html = (node: ReactElement) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, node))
const head = (c: BulkColumn<Row>) => html(createElement('table', null, createElement('thead', null, createElement('tr', null, createElement(BulkHeadCell as never, { column: c } as never)))))
const body = (c: BulkColumn<Row>, row: Row) => html(createElement('table', null, createElement('tbody', null, createElement('tr', null, createElement(BulkCell as never, { column: c, row } as never)))))

describe('the check column', () => {
  it('draws a box in the head with no text, so the Columns menu leaves the column out', () => {
    const out = head(column())
    expect(out).toContain('type="checkbox"')
    expect(out).toContain('data-testid="bulk-check-page"')
    expect(out.replace(/<[^>]+>/g, '').trim()).toBe('')
  })

  it('shuts a row the server refuses and says why, but never shuts a chosen row (it can always be dropped)', () => {
    const refused = column({ shutReason: () => 'Changes from the console are refused in this namespace.' })
    const shut = body(refused, { name: 'a' })
    expect(shut).toContain('disabled=""')
    expect(shut).toContain('title="Changes from the console are refused in this namespace."')
    const chosen = body(column({ ...refused, isChosen: () => true }), { name: 'a' })
    expect(chosen).not.toContain('disabled=""')
    expect(chosen).toContain('checked=""')
  })

  it('names each box for a screen reader by namespace/name', () => {
    expect(body(column(), { name: 'web' })).toContain('aria-label="Choose shop/web"')
  })

  it('draws the head box as the page: unchecked when only some of it is chosen, shut when no row can be chosen', () => {
    expect(head(column({ page: page(false, true, false) }))).not.toContain('checked=""')
    expect(head(column({ page: page(true, true, false) }))).toContain('checked=""')
    expect(head(column({ page: page(false, false, true) }))).toContain('disabled=""')
  })
})

describe('the bar above the list', () => {
  const buttons: BulkButton[] = [
    { action: 'restart', label: 'Restart', allowed: true },
    { action: 'scale', label: 'Scale', allowed: false, reason: 'Your role does not allow this.' },
  ]
  const bar = (count: number) => html(createElement(BulkBar, { count, buttons, onAction: () => {}, onClear: () => {} }))

  it('keeps its place with nothing chosen and lists no button', () => {
    const out = bar(0)
    expect(out).toContain('data-testid="bulk-bar"')
    expect(out).not.toContain('bulk-restart')
  })

  it('says how many, shuts a button the role lacks with the reason, and says when the most is reached', () => {
    const out = bar(50)
    expect(out).toContain('50 selected')
    expect(out).toContain('Up to 50 at a time')
    expect(out).toContain('title="Your role does not allow this."')
    const scale = /<button[^>]*data-testid="bulk-scale"[^>]*>/.exec(out)?.[0] ?? ''
    expect(scale).toContain('disabled=""')
    const restart = /<button[^>]*data-testid="bulk-restart"[^>]*>/.exec(out)?.[0] ?? ''
    expect(restart).not.toContain('disabled=""')
  })
})
