import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'

import SearchPicker from './SearchPicker'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const items = Array.from({ length: 30 }, (_, i) => ({ value: `m${i}`, label: `metric_${i}` }))

async function show(extra: Record<string, unknown> = {}) {
  const shown: string[] = []
  ;(document as unknown as { getElementById: (id: string) => unknown }).getElementById = (id) => ({ scrollIntoView: () => shown.push(id) })
  mounted = await mount(createElement(SearchPicker, { items, value: '', onPick: () => undefined, placeholder: 'p', searchPlaceholder: 'search', ariaLabel: 'Metric', emptyText: 'none', testId: 'pick', ...extra }))
  const m = mounted
  await m.click(m.find('pick'))
  const input = () => m.find('pick-search') as FakeNode
  const press = (key: string) => act(async () => { (m.props(input()).onKeyDown as (e: object) => void)({ key, preventDefault: () => undefined }) })
  const active = () => String(m.props(input())['aria-activedescendant'] ?? '').replace(/^.*-o/, '')
  return { m, shown, press, active, input }
}

describe('the searchable list by keyboard', () => {
  it('brings the highlighted row into view on the arrows, Home and End', async () => {
    const { shown, press, active } = await show()
    await press('ArrowDown')
    await press('ArrowDown')
    await press('End')
    expect(shown.map((id) => id.replace(/^.*-o/, ''))).toEqual(['1', '2', '29'])
    expect(active()).toBe('29')
  })

  it('names its button with the picked value, not the field alone', async () => {
    const { m } = await show({ value: 'm3' })
    expect(m.find('pick')?.attributes['aria-label']).toBe('Metric: metric_3')
  })

  it('opens again on the first row with an empty search', async () => {
    const onSearch = vi.fn()
    const { m, press, active, input } = await show({ onSearch, remote: true })
    await m.change(input(), 'metric')
    await press('ArrowDown')
    await press('Enter')
    expect(onSearch).toHaveBeenLastCalledWith('')
    await m.click(m.find('pick'))
    expect(active()).toBe('0')
  })

  it('stays open after a row that opens other rows, and closes after another', async () => {
    const onPick = vi.fn()
    const { m, press } = await show({ onPick, keeps: (value: string) => value === 'm0' })
    await press('Enter')
    expect(onPick).toHaveBeenLastCalledWith('m0')
    expect(m.find('pick-search')).toBeTruthy()
    await press('ArrowDown')
    await press('Enter')
    expect(onPick).toHaveBeenLastCalledWith('m1')
    expect(m.find('pick-search')).toBeFalsy()
  })
})
