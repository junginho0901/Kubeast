import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { TransformRow } from '../draft'
import { optionsOf } from './transformEdit'
import { ConfigFromDataForm, HeatmapForm } from './TransformForms'

// The two forms of Create heatmap and Config from query results, drawn without a browser: the choosing parts and the text
// boxes are stood in for by records of their props, so a test can make the choice a person would and read what the form wrote.

const held = vi.hoisted(() => ({
  picks: [] as { label: string; value: string; onChange: (v: string) => void }[],
  texts: [] as { value: string; onCommit: (v: string) => void }[],
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
vi.mock('../controls', async () => {
  const { createElement: h } = await import('react')
  const pick = (p: { ariaLabel?: string; label?: string; value: string; onChange: (v: string) => void }) => {
    held.picks.push({ label: p.ariaLabel ?? p.label ?? '', value: p.value, onChange: p.onChange })
    return h('span', { 'data-pick': p.ariaLabel ?? p.label }, p.value)
  }
  return { FieldSelect: pick, Segmented: pick, Toggle: () => null }
})
vi.mock('./useSettledText', () => ({
  useSettledText: (value: string, onCommit: (v: string) => void) => {
    held.texts.push({ value, onCommit })
    return { text: value, setText: () => undefined, flush: () => undefined }
  },
}))

const rowOf = (options: object): TransformRow => ({ id: 'x', options: JSON.stringify(options), disabled: false })
const draw = (Form: typeof HeatmapForm, row: TransformRow, extra: object = {}) => {
  let wrote: TransformRow | null = null
  const html = renderToStaticMarkup(createElement(Form, { row, onChange: (r: TransformRow) => { wrote = r }, fields: [], ...extra }))
  return { html, wrote: () => wrote }
}

beforeEach(() => {
  held.picks.length = 0
  held.texts.length = 0
})

describe('the Create heatmap form', () => {
  it('writes the X Count value as a text under xBuckets', () => {
    const { html, wrote } = draw(HeatmapForm, rowOf({ xBuckets: { mode: 'count' } }))
    expect(html).toContain('xform-heatmap')
    held.texts[0].onCommit('2')
    expect(optionsOf(wrote() as TransformRow)).toEqual({ xBuckets: { mode: 'count', value: '2' } })
  })

  it('asks for a Y Size or Count only on a linear scale', () => {
    draw(HeatmapForm, rowOf({ yBuckets: { scale: { type: 'linear' } } }))
    expect(held.picks.map((p) => p.label)).toContain('dashboards.edit.xform.hmYBucket')
    held.picks.length = 0
    draw(HeatmapForm, rowOf({ yBuckets: { scale: { type: 'log', log: 10 } } }))
    expect(held.picks.filter((p) => p.label === 'dashboards.edit.xform.hmYBucket')).toHaveLength(0)
    const scale = held.picks.find((p) => p.label === 'dashboards.edit.xform.hmScale')
    expect(scale?.value).toBe('log')
  })

  it('a Symlog scale writes its linear threshold', () => {
    const { wrote } = draw(HeatmapForm, rowOf({ yBuckets: { scale: { type: 'symlog' } } }))
    held.texts[1].onCommit('10')
    expect(optionsOf(wrote() as TransformRow)).toEqual({ yBuckets: { scale: { type: 'symlog', linearThreshold: '10' } } })
  })
})

describe('the Config from query results form', () => {
  const input = [
    { refId: 'A', fields: [{ name: 'Time', type: 'time' as const, values: [] }, { name: 'Value', type: 'number' as const, values: [] }] },
    { refId: 'B', fields: [{ name: 'limit', type: 'number' as const, values: [] }] },
  ]
  const options = { configRefId: 'B', mappings: [{ fieldName: 'limit', handlerKey: 'max', reducerId: 'lastNotNull' }] }

  it('shows the config query and a mapping, and a change of Use as is written to that mapping', () => {
    const { html, wrote } = draw(ConfigFromDataForm, rowOf(options), { input, refIds: ['A', 'B'] })
    expect(html).toContain('xform-config')
    expect(held.picks.find((p) => p.label === 'dashboards.edit.xform.cfgQuery')?.value).toBe('B')
    held.picks.find((p) => p.label === 'dashboards.edit.xform.cfgUseAs')?.onChange('threshold1')
    expect(optionsOf(wrote() as TransformRow)).toEqual({ configRefId: 'B', mappings: [{ fieldName: 'limit', handlerKey: 'threshold1', reducerId: 'lastNotNull' }] })
  })

  it('says when the config query is not among the tables, and when Apply to is a way the console does not run', () => {
    const missing = draw(ConfigFromDataForm, rowOf({ configRefId: 'Z' }), { input, refIds: ['A', 'B'] })
    expect(missing.html).toContain('xform-config-noquery')
    const odd = draw(ConfigFromDataForm, rowOf({ configRefId: 'B', applyTo: { id: 'byWhat' } }), { input, refIds: ['A', 'B'] })
    expect(odd.html).toContain('xform-config-badapply')
  })

  it('writes a threshold colour under the mapping\'s handlerArguments', () => {
    const { wrote } = draw(ConfigFromDataForm, rowOf({ configRefId: 'B', mappings: [{ fieldName: 'limit', handlerKey: 'threshold1' }] }), { input, refIds: ['A', 'B'] })
    held.texts[0].onCommit('orange')
    const m = (optionsOf(wrote() as TransformRow)?.mappings as { handlerArguments: unknown }[])[0]
    expect(m.handlerArguments).toEqual({ threshold: { color: 'orange' } })
  })
})
