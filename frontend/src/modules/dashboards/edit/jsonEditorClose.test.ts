import { afterEach, describe, expect, it, vi } from 'vitest'

// The JSON window: closing it asks before typed text is thrown away, and closes at once when nothing was typed.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/monaco/CodeEditor', async () => {
  const { createElement: h } = await import('react')
  return { default: (p: { value: string; onChange: (v: string) => void }) => h('textarea', { 'data-testid': 'text', value: p.value, onChange: (e: { target: { value: string } }) => p.onChange(e.target.value) }) }
})
vi.mock('@/components/ModalFrame', async () => {
  const { createElement: h } = await import('react')
  // the frame's own close is what Esc and a click outside call
  return { ModalFrame: (p: { onClose: () => void; children?: unknown; footer?: unknown }) => h('div', null, h('button', { 'data-testid': 'frame-close', onClick: p.onClose }), p.children as never, p.footer as never) }
})
vi.mock('../api', () => ({ dashboardsApi: {} }))

import { createElement } from 'react'

import { mount, type Mounted } from '../renderTest'
import { ConfirmContext } from '@/services/confirm'
import { blankDashboard } from './draft'
import JsonEditor from './JsonEditor'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

async function open(answer: boolean) {
  const seen = { asked: 0, closed: 0 }
  mounted = await mount(createElement(ConfirmContext.Provider, { value: async () => { seen.asked++; return answer } }, createElement(JsonEditor, { doc: blankDashboard('*'), onApply: () => {}, onClose: () => { seen.closed++ } })))
  return { m: mounted, seen }
}

describe('closing the JSON window', () => {
  it('asks nothing when the text was not changed', async () => {
    const { m, seen } = await open(false)
    await m.click(m.find('frame-close'))
    expect(seen).toEqual({ asked: 0, closed: 1 })
  })

  it('asks after typing, by Esc and by Cancel, and keeps the text when the answer is no', async () => {
    const { m, seen } = await open(false)
    await m.change(m.find('text'), '{ "typed": 1 }')
    await m.click(m.find('frame-close'))
    await m.click(m.find('json-cancel'))
    expect(seen).toEqual({ asked: 2, closed: 0 })
    expect(m.props(m.find('text')).value).toBe('{ "typed": 1 }')
  })

  it('closes after a yes', async () => {
    const { m, seen } = await open(true)
    await m.change(m.find('text'), 'x')
    await m.click(m.find('json-cancel'))
    expect(seen).toEqual({ asked: 1, closed: 1 })
  })
})
