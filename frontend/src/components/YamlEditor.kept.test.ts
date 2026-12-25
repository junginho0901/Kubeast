import { mount } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import YamlEditor from './YamlEditor'

// An edit kept while its window was away: the editor starts in it, and says it and its end.

const editor = vi.hoisted(() => ({ value: '', change: null as null | ((v: string) => void) }))
vi.mock('@/components/monaco/CodeEditor', () => ({ default: (p: { value: string; onChange: (v: string) => void }) => { editor.value = p.value; editor.change = p.onChange; return null } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const LABELS = { title: 't', refresh: 'r', copy: 'c', edit: 'e', apply: 'APPLY', applying: 'a', cancel: 'x', loading: 'l', error: 'err', readonly: 'ro', editHint: 'h', applied: 'd', refreshing: 'f' }

describe('YamlEditor with a kept edit', () => {
  it('shows the kept text over the read one, sends the text it began from, and says when nothing is left', async () => {
    const said: unknown[] = []
    const onApply = vi.fn(async () => true)
    const view = await mount(createElement(YamlEditor, { value: 'a: 9', canEdit: true, isLoading: false, onApply, labels: LABELS,
      initialEdit: { text: 'a: 2', opened: 'a: 1' }, onEditChange: (e) => said.push(e) }))
    await view.settle()
    expect(editor.value).toBe('a: 2')
    expect(said.at(-1)).toEqual({ text: 'a: 2', opened: 'a: 1' })
    await act(async () => { editor.change!('a: 3') })
    expect(said.at(-1)).toEqual({ text: 'a: 3', opened: 'a: 1' })
    await act(async () => { editor.change!('a: 1') })
    expect(said.at(-1)).toBeNull()
    await act(async () => { editor.change!('a: 3') })
    const apply = view.findAll((n) => n.nodeName === 'BUTTON').find((b) => b.textContent === 'APPLY')
    await view.click(apply!)
    expect(onApply).toHaveBeenCalledWith('a: 3', 'a: 1')
    expect(said.at(-1)).toBeNull()
    await view.unmount()
  })
})
