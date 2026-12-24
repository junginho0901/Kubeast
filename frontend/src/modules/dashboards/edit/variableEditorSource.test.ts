import { afterEach, describe, expect, it, vi } from 'vitest'

// A query or group-by variable may read a metrics store the cluster names: the form offers the choice while there is
// one to make, saves it as a panel's query does (the default store as none) and reads the names from the store picked.

const asked = vi.hoisted(() => ({ from: [] as string[], values: [] as string[], applied: [] as { source?: string }[], choices: 2 }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/components/ModalFrame', async () => {
  const { createElement: h } = await import('react')
  return { ModalFrame: (p: { children?: unknown; footer?: unknown }) => h('div', null, p.children as never, p.footer as never) }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('../ai/VariableAiDraft', () => ({ default: () => null }))
vi.mock('./controls', async () => {
  const { createElement: h } = await import('react')
  return {
    FieldSelect: (p: { testId?: string; value: string; onChange: (v: string) => void }) => h('button', { 'data-testid': p.testId, 'data-value': p.value, onClick: () => p.onChange('long') }),
    Toggle: () => null,
  }
})
vi.mock('@/hooks/useObsSources', () => ({
  useObsSources: () => ({
    metrics: { state: 'on', choices: [{ name: 'main', default: true }, { name: 'long', default: false }].slice(0, asked.choices) },
    logs: { state: 'on', choices: [{ name: 'l1', default: true }, { name: 'l2', default: false }] },
  }),
}))
vi.mock('./panel/useSources', () => {
  const source = (name: string) => ({
    labelNames: async () => { asked.from.push(name); return { items: ['pod'], truncated: false } },
    metrics: async () => ({ items: [], truncated: false }),
    labelValues: async () => { asked.values.push(name); return { items: [], truncated: false } },
  })
  return { useBuilderSources: () => ({ source: source('default'), completion: {}, sourceFor: (name: string) => ({ source: source(name), completion: {} }) }) }
})

import { createElement } from 'react'

import { mount, type Mounted } from '../renderTest'
import type { Variable } from '../model'
import VariableEditor from './VariableEditor'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(asked, { from: [], values: [], applied: [], choices: 2 })
})

const open = async (variable: Variable) => {
  mounted = await mount(createElement(VariableEditor, { variable, otherNames: [], cluster: 'c1', onApply: (v: Variable) => { asked.applied.push(v) }, onClose: () => {} }))
  await mounted.settle()
  return mounted
}
const groupby: Variable = { name: 'by', kind: 'groupby', options: [{ text: 'pod', value: 'pod' }], multi: true }

describe('the metrics store of a variable', () => {
  it('is saved by name, and the label names are read from it', async () => {
    const m = await open(groupby)
    expect(m.props(m.find('variable-source'))['data-value']).toBe('main')
    await m.click(m.find('variable-source'))
    await m.click(m.find('variable-group-read'))
    await m.settle()
    expect(asked.from).toEqual(['long'])
    await m.click(m.find('variable-editor-apply'))
    expect(asked.applied.map((v) => v.source)).toEqual(['long'])
  })

  it('is not offered to a variable of the log store', async () => {
    const m = await open({ name: 'ns', kind: 'query', store: 'loki', query: { fn: 'label_values', label: 'namespace' } })
    expect(m.find('variable-source')).toBeNull()
  })

  it('reads the label names and the values again from another store picked after they were read', async () => {
    const m = await open({ name: 'pod', kind: 'query', query: { fn: 'label_values', label: 'pod' } })
    await m.settle()
    expect(asked.values).toEqual(['default'])
    await m.click(m.find('variable-source'))
    await m.settle()
    expect(asked.values).toEqual(['default', 'long'])
  })

  it('keeps the names of two stores apart', async () => {
    const m = await open(groupby)
    await m.click(m.find('variable-group-read'))
    await m.settle()
    await m.click(m.find('variable-source'))
    await m.settle()
    expect(asked.from).toEqual(['default', 'long'])
  })

  it('is not offered while the cluster names one store', async () => {
    asked.choices = 1
    const m = await open(groupby)
    expect(m.find('variable-source')).toBeNull()
    await m.click(m.find('variable-editor-apply'))
    expect(asked.applied.map((v) => v.source)).toEqual([undefined])
  })
})
