import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => undefined }) }))

import { act, createElement } from 'react'

import { mount, type Mounted } from './renderTest'
import { ValueMenu } from './panels/ValueMenu'
import VariablesBar from './VariablesBar'
import type { ResolvedVariable } from './variableState'

// The value menu's focus, its place inside a window and the scrolls that close it, and the Enter of an input method in the
// two text boxes of the variables row, drawn in react-dom with a few DOM parts (renderTest.ts).

let mounted: Mounted | undefined
afterEach(async () => {
  await mounted?.unmount()
  mounted = undefined
  vi.restoreAllMocks()
  delete (document as { elementFromPoint?: unknown }).elementFromPoint
})

type Listener = (e: { target: unknown }) => void
const listened = () => {
  const by: Record<string, Listener> = {}
  const keep = ((type: string, fn: Listener) => { by[type] = fn }) as never
  // the menu hears the scroll on the page and the resize on the window
  vi.spyOn(window, 'addEventListener').mockImplementation(keep)
  vi.spyOn(document, 'addEventListener').mockImplementation(keep)
  return by
}
const proto = () => Object.getPrototypeOf(document.createElement('div')) as { querySelectorAll?: () => unknown[] }
const menu = async (onClose: (restore: boolean) => void, more: object = {}) => {
  proto().querySelectorAll ??= () => []
  return (mounted = await mount(createElement(ValueMenu, {
    items: { chips: [], links: [] }, entries: [{ key: 'a', testId: 'a', label: 'a' }], anchor: { left: 5, right: 5, top: 5, bottom: 5 }, onClose, ...more,
  })))
}

describe('a value menu', () => {
  it('opened from a drawing stays open for a scroll elsewhere and closes for one that moves the drawing', async () => {
    const by = listened()
    const panel = document.createElement('div')
    const drawing = document.createElement('div')
    panel.appendChild(drawing)
    Object.assign(document, { elementFromPoint: () => drawing })
    const onClose = vi.fn()
    await menu(onClose)
    await act(async () => { by.scroll({ target: document.createElement('div') }) })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => { by.scroll({ target: panel }) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a scroll once the drawing it was opened from is off the page', async () => {
    const by = listened()
    const drawing = document.createElement('div')
    Object.assign(document, { elementFromPoint: () => drawing })
    const onClose = vi.fn()
    await menu(onClose)
    Object.defineProperty(drawing, 'isConnected', { configurable: true, value: false })
    await act(async () => { by.scroll({ target: document.createElement('div') }) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('gives the focus back when it is closed under the keys, and not otherwise', async () => {
    const by = listened()
    const onClose = vi.fn()
    const m = await menu(onClose)
    const list = m.findAll((n) => n.attributes.role === 'menu')[0]
    const before = Object.getOwnPropertyDescriptor(document, 'activeElement')
    try {
      Object.defineProperty(document, 'activeElement', { configurable: true, get: () => list })
      await act(async () => { by.resize({ target: null }) })
      expect(onClose).toHaveBeenLastCalledWith(true)
      Object.defineProperty(document, 'activeElement', { configurable: true, get: () => null })
      await act(async () => { by.resize({ target: null }) })
      expect(onClose).toHaveBeenLastCalledWith(false)
    } finally {
      if (before) Object.defineProperty(document, 'activeElement', before)
      else delete (document as { activeElement?: unknown }).activeElement
    }
  })

  it('is drawn inside the window that holds what opened it', async () => {
    const dialog = document.createElement('div')
    const opener = Object.assign(document.createElement('button'), { closest: () => dialog })
    await menu(() => undefined, { trigger: { current: opener } })
    expect((dialog as unknown as { childNodes: { attributes: Record<string, string> }[] }).childNodes.map((n) => n.attributes.role)).toEqual(['menu'])
  })
})

describe('the Enter that ends a composed word', () => {
  const composing = { key: 'Enter', keyCode: 229, nativeEvent: { isComposing: true } }
  const enter = { key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false } }
  const variable = (v: object) => v as unknown as ResolvedVariable
  const bar = async (v: object, onChange: (name: string, values: string[]) => void) => (mounted = await mount(createElement(VariablesBar, { variables: [variable(v)], onChange, foldUnused: false })))
  const down = async (m: Mounted, label: (n: Parameters<Parameters<Mounted['findAll']>[0]>[0]) => boolean, e: object) => {
    const props = m.props(m.findAll(label)[0]) as { onKeyDown: (e: object) => void }
    await act(async () => { props.onKeyDown(e) })
  }

  it('does not write a textbox variable', async () => {
    const onChange = vi.fn()
    const m = await bar({ name: 'q', label: 'q', kind: 'textbox', value: [''] }, onChange)
    const box = (n: { attributes: Record<string, string> }) => n.attributes['data-testid'] === 'dashboard-variable-q'
    await m.change(m.findAll(box)[0], 'abc')
    await down(m, box, composing)
    expect(onChange).not.toHaveBeenCalled()
    await down(m, box, enter)
    expect(onChange).toHaveBeenCalledWith('q', ['abc'])
  })

  it('does not add an ad hoc filter', async () => {
    const onChange = vi.fn()
    const m = await bar({ name: 'f', label: 'f', kind: 'adhoc', value: [], filters: [] }, onChange)
    const labelled = (l: string) => (n: { attributes: Record<string, string> }) => n.attributes['aria-label'] === l
    await m.change(m.findAll(labelled('dashboards.variables.adhocKey'))[0], 'a')
    await m.change(m.findAll(labelled('dashboards.variables.adhocValue'))[0], '1')
    await down(m, labelled('dashboards.variables.adhocValue'), composing)
    expect(onChange).not.toHaveBeenCalled()
    await down(m, labelled('dashboards.variables.adhocValue'), enter)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
