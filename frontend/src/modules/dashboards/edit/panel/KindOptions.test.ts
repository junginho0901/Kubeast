import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Panel } from '../../model'
import { panelForm } from '../draft'
import KindOptions from './KindOptions'
import OptionsPane from './OptionsPane'
import type { OptionKind } from './kindValues'

// The choices of the four distribution kinds write Grafana's option names into the options text, and the options pane
// holds them as a group of its own for exactly those kinds.

type El = { type: unknown; props: Record<string, unknown> }
afterEach(() => fakeUnmount())

function control(kind: OptionKind, options: string, testId: string) {
  const changes: string[] = []
  const tree = fakeRender(() => KindOptions({ kind, options, onChange: (o) => changes.push(o) }))
  const [found] = elementsOf(tree, (p) => p.testId === testId) as El[]
  return { found, changes }
}

describe('the kind options', () => {
  it('a switch writes the option under its Grafana name and takes it out again when back at the default', () => {
    const on = control('histogram', '', 'opt-combine')
    ;(on.found.props.onChange as (v: boolean) => void)(true)
    expect(JSON.parse(on.changes[0])).toEqual({ combine: true })
    const off = control('histogram', '{"combine":true,"bucketCount":10}', 'opt-combine')
    ;(off.found.props.onChange as (v: boolean) => void)(false)
    expect(JSON.parse(off.changes[0])).toEqual({ bucketCount: 10 })
  })

  it('a choice writes into a nested path and keeps the other options', () => {
    const layout = control('heatmap', '{"calculate":true}', 'opt-calculate')
    expect(layout.found.props.on).toBe(true)
    const pie = control('piechart', '{"displayLabels":["value"]}', 'opt-label-percent')
    ;(pie.found.props.onChange as (v: boolean) => void)(true)
    expect(JSON.parse(pie.changes[0])).toEqual({ displayLabels: ['value', 'percent'] })
    const bar = control('barchart', '', 'opt-orientation')
    ;(bar.found.props.onChange as (v: string) => void)('horizontal')
    expect(JSON.parse(bar.changes[0])).toEqual({ orientation: 'horizontal' })
  })

  it('the stacking and the heatmap colour scale write their Grafana names', () => {
    const stack = control('barchart', '', 'opt-stacking')
    ;(stack.found.props.onChange as (v: string) => void)('normal')
    expect(JSON.parse(stack.changes[0])).toEqual({ stacking: 'normal' })
    // the select sits in a Field, whose child is a function of the field ids
    const scaleSelect = (options: string) => {
      const changes: string[] = []
      const tree = fakeRender(() => KindOptions({ kind: 'heatmap', options, onChange: (o) => changes.push(o) }))
      const [field] = elementsOf(tree, (p) => p.label === 'dashboards.edit.opt.colorScale') as El[]
      const select = (field.props.children as (ids: unknown) => El)({})
      return { select, changes }
    }
    const scale = scaleSelect('')
    expect(scale.select.props.value).toBe('exponential')
    ;(scale.select.props.onChange as (v: string) => void)('linear')
    expect(JSON.parse(scale.changes[0])).toEqual({ color: { scale: 'linear' } })
    const back = scaleSelect('{"color":{"scale":"linear"}}')
    expect(back.select.props.value).toBe('linear')
    ;(back.select.props.onChange as (v: string) => void)('exponential')
    expect(back.changes[0]).toBe('')
  })

  it('waits while the options text is not JSON', () => {
    const tree = fakeRender(() => KindOptions({ kind: 'barchart', options: '{', onChange: () => {} }))
    expect(elementsOf(tree, (p) => p['data-testid'] === 'kind-options-wait')).toHaveLength(1)
  })

  it('the options pane has the group for these four kinds and for no other', () => {
    const groupsOf = (kind: string) => {
      const form = panelForm({ kind, queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel)
      const tree = fakeRender(() => OptionsPane({
        form, update: () => {}, problem: () => undefined, autoTitle: '', autoUnit: null, autoRange: null,
        place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
      }))
      const ids = (elementsOf(tree, (p) => typeof p['data-testid'] === 'string' && String(p['data-testid']).startsWith('panel-group-')) as El[]).map((e) => String(e.props['data-testid']))
      fakeUnmount()
      return ids
    }
    for (const k of ['heatmap', 'histogram', 'barchart', 'piechart']) expect(groupsOf(k)).toContain('panel-group-kindOptions')
    expect(groupsOf('timeseries')).not.toContain('panel-group-kindOptions')
  })
})
