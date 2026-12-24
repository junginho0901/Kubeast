import { afterEach, describe, expect, it, vi } from 'vitest'

// The two screens of the variables whose behaviour was only held through pure functions, drawn in react-dom with a few DOM
// parts (renderTest.ts): a multi-value picker whose ticks come quickly one after another hands them on once, as one change,
// when it closes; and the variables editor's remove button takes out that row and no other.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { name?: string }) => (o?.name ? `${key}:${o.name}` : key) }) }))

import { createElement } from 'react'

import { mount, type Mounted } from './renderTest'
import ChoicePicker from './ChoicePicker'
import VariablesEditor from './edit/VariablesEditor'

let mounted: Mounted | undefined
afterEach(async () => {
  await mounted?.unmount()
  mounted = undefined
})

describe('a multi-value picker', () => {
  const options = [{ text: 'a', value: 'a' }, { text: 'b', value: 'b' }, { text: 'c', value: 'c' }]

  it('keeps every tick of quick ticks one after another and hands them on once when it closes', async () => {
    const onChange = vi.fn()
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options, value: ['a'], multi: true, onChange, testId: 'pick' })))
    await m.click(m.find('pick'))
    const buttons = () => m.findAll((n) => 'data-pick' in n.attributes || n.attributes['data-pick'] !== undefined)
    expect(buttons().length).toBe(3)
    const [, b, c] = buttons()
    await m.click(b)
    await m.click(c)
    expect(onChange).not.toHaveBeenCalled()
    await m.click(m.find('pick'))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect([...onChange.mock.calls[0][0]].sort()).toEqual(['a', 'b', 'c'])
  })

  it('takes a value off again with a second tick of it and hands on nothing when the pick is the value it had', async () => {
    const onChange = vi.fn()
    const m = (mounted = await mount(createElement(ChoicePicker, { label: 'pod', options, value: ['a'], multi: true, onChange, testId: 'pick' })))
    await m.click(m.find('pick'))
    const [, b] = m.findAll((n) => n.attributes['data-pick'] !== undefined)
    await m.click(b)
    await m.click(b)
    await m.click(m.find('pick'))
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('the variables editor', () => {
  it('takes out the variable of the row whose remove button was pressed and no other', async () => {
    const onChange = vi.fn()
    const variables = [{ name: 'a', kind: 'textbox' }, { name: 'b', kind: 'textbox' }, { name: 'c', kind: 'textbox' }]
    const m = (mounted = await mount(createElement(VariablesEditor, { variables, onChange, cluster: 'c1' } as never)))
    const removes = m.findAll((n) => n.attributes['data-testid'] === 'variable-remove')
    expect(removes.length).toBe(3)
    await m.click(removes[1])
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0].map((v: { name: string }) => v.name)).toEqual(['a', 'c'])
  })
})
