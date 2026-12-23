import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { filter?: string }) => (o?.filter ? `${key}:${o.filter}` : key) }) }))

import { act, createElement } from 'react'

import { mount, type FakeNode, type Mounted } from './renderTest'
import ChoicePicker from './ChoicePicker'
import VariablesBar from './VariablesBar'
import { resolveVariables, type VariableContext } from './variableState'
import type { Variable } from './model'

// The opened picker and the ad hoc chips, drawn in react-dom with a few DOM parts (renderTest.ts): a long list that is
// closed and opened again starts at its top, the select all and clear buttons, the line that says a list was cut, and a
// chip that is edited while another is taken off.

let mounted: Mounted | undefined
afterEach(async () => {
  await mounted?.unmount()
  mounted = undefined
})

const many = Array.from({ length: 300 }, (_, i) => ({ text: `v${i}`, value: `v${i}` }))
const rowsDrawn = (m: Mounted) => m.findAll((n) => n.attributes['data-idx'] !== undefined).map((n) => Number(n.attributes['data-idx']))
const listOf = (m: Mounted) => m.findAll((n) => n.attributes['aria-label'] === 'pod' && n.attributes.role !== undefined)[0]

describe('a long list', () => {
  it('starts at its top when it is opened again after it was scrolled', async () => {
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options: many, value: ['v0'], onChange: () => {}, testId: 'pick' })))
    await m.click(m.find('pick'))
    expect(Math.min(...rowsDrawn(m))).toBe(0)
    const props = m.props(listOf(m)) as { onScroll: (e: unknown) => void }
    await act(async () => { props.onScroll({ currentTarget: { scrollTop: 28 * 150 } }) })
    expect(Math.min(...rowsDrawn(m))).toBeGreaterThan(100)
    await m.click(m.find('pick'))
    await m.click(m.find('pick'))
    expect(Math.min(...rowsDrawn(m))).toBe(0)
    expect(m.find('pick')).not.toBeNull()
  })
})

describe('the arrow keys in a long list', () => {
  // the fake nodes have no selectors, focus or dataset: these few stand in for them, and are taken off again after
  const proto = (m: Mounted) => Object.getPrototypeOf(m.container) as Record<string, unknown>
  const saved: Array<[Record<string, unknown>, string, PropertyDescriptor | undefined]> = []
  const put = (target: Record<string, unknown>, key: string, d: PropertyDescriptor) => {
    saved.push([target, key, Object.getOwnPropertyDescriptor(target, key)])
    Object.defineProperty(target, key, { configurable: true, ...d })
  }
  afterEach(() => {
    for (const [target, key, was] of saved.splice(0).reverse()) {
      if (was) Object.defineProperty(target, key, was)
      else delete target[key]
    }
  })

  it('reach every row, the last ten included, and go round from the last row to the first', async () => {
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options: many.slice(0, 200), value: [], onChange: () => {}, testId: 'pick' })))
    const focused: string[] = []
    const nearest: string[] = []
    const walk = (n: FakeNode, pred: (x: FakeNode) => boolean, out: FakeNode[]) => {
      if (pred(n)) out.push(n)
      for (const c of n.childNodes) walk(c, pred, out)
    }
    const find = (self: FakeNode, selector: string): FakeNode[] => {
      const idx = /^\[data-idx="(\d+)"\]$/.exec(selector)?.[1]
      const out: FakeNode[] = []
      walk(self, (n) => (idx !== undefined ? n.attributes?.['data-idx'] === idx : n.attributes?.['data-pick'] !== undefined), out)
      return out
    }
    const p = proto(m)
    put(p, 'querySelectorAll', { value(this: FakeNode, s: string) { return find(this, s) } })
    put(p, 'querySelector', { value(this: FakeNode, s: string) { return find(this, s)[0] ?? null } })
    put(p, 'dataset', { get(this: FakeNode) { return { idx: this.attributes['data-idx'] } } })
    put(p, 'focus', { value(this: FakeNode) { focused.push(this.attributes['data-idx']) } })
    put(p, 'scrollIntoView', { value(this: FakeNode) { nearest.push(this.attributes['data-idx']) } })
    await m.click(m.find('pick'))
    const press = async (from: number, key: string) => {
      const row = m.findAll((n) => n.attributes['data-idx'] === String(from))[0]
      expect(row, `row ${from} is drawn`).toBeDefined()
      ;(document as unknown as { activeElement: unknown }).activeElement = row
      const keydown = (m.props(listOf(m)) as { onKeyDown: (e: unknown) => void }).onKeyDown
      await act(async () => { keydown({ key, preventDefault() {} }) })
    }
    // up from the first row goes round to the last, which is drawn once the list is scrolled to it
    await press(0, 'ArrowUp')
    expect(focused.at(-1)).toBe('199')
    // the last rows are drawn and the scroll position does not move any more: each arrow still moves the focus
    await press(199, 'ArrowUp')
    expect(focused.at(-1)).toBe('198')
    expect(nearest.at(-1)).toBe('198')
    await press(190, 'ArrowDown')
    expect(focused.at(-1)).toBe('191')
    await press(198, 'ArrowDown')
    expect(focused.at(-1)).toBe('199')
    // down from the last row goes round to the first
    await press(199, 'ArrowDown')
    expect(focused.at(-1)).toBe('0')
  })
})

describe('a multi-value picker', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ text: x, value: x }))

  it('ticks every listed value with Select all and hands them on once when it closes', async () => {
    const onChange = vi.fn()
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options: five, value: ['a'], multi: true, onChange, testId: 'pick' })))
    await m.click(m.find('pick'))
    await m.click(m.find('choice-select-all'))
    expect(onChange).not.toHaveBeenCalled()
    await m.click(m.find('pick'))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect([...onChange.mock.calls[0][0]].sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('takes every listed value off with Clear', async () => {
    const onChange = vi.fn()
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options: five, value: ['a', 'b'], multi: true, onChange, testId: 'pick' })))
    await m.click(m.find('pick'))
    await m.click(m.find('choice-select-none'))
    await m.click(m.find('pick'))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('says a cut list is cut, and says nothing for a whole one', async () => {
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options: five, value: ['a'], multi: true, cutAt: 200, allowCustom: true, onChange: () => {}, testId: 'pick' })))
    await m.click(m.find('pick'))
    expect(m.find('choice-cut')?.textContent).toContain('dashboards.variables.cutShown')
    await m.render(createElement(ChoicePicker, { label: 'pod', options: five, value: ['a'], multi: true, onChange: () => {}, testId: 'pick' }))
    expect(m.find('choice-cut')).toBeNull()
  })
})

describe('an ad hoc chip being edited', () => {
  const ctx: VariableContext = { fromMs: 0, toMs: 1, clusters: [], scopeCluster: 'c1', selectedCluster: 'c1', selections: {} }
  const read = async (chips: string[]) => resolveVariables([{ name: 'f', kind: 'adhoc' } as Variable], { ...ctx, selections: { f: chips } }, async () => [])
  const byLabel = (m: Mounted, label: string): FakeNode => m.findAll((n) => n.attributes['aria-label'] === label)[0]

  it('is still the chip that was pressed when another chip is taken off meanwhile', async () => {
    const onChange = vi.fn()
    const bar = (variables: Awaited<ReturnType<typeof read>>) => createElement(VariablesBar, { variables, onChange })
    const m = (mounted = await mount(bar(await read(['a|=|1', 'b|=|2', 'c|=|3']))))
    await m.click(m.findAll((n) => n.attributes['data-testid'] === 'adhoc-chip-edit')[1])
    await m.click(byLabel(m, 'dashboards.variables.adhocRemove:a = 1'))
    expect(onChange).toHaveBeenLastCalledWith('f', ['b|=|2', 'c|=|3'])
    await m.render(bar(await read(['b|=|2', 'c|=|3'])))
    await m.change(byLabel(m, 'dashboards.variables.adhocValue'), '9')
    await m.click(m.find('adhoc-add'))
    expect(onChange).toHaveBeenLastCalledWith('f', ['b|=|9', 'c|=|3'])
  })
})
