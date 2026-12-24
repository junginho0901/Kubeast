import { afterEach, describe, expect, it, vi } from 'vitest'

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { CompletionSource } from './source'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/utils/colorMode', () => ({ useColorMode: () => 'dark', baseColorMode: (mode: string) => mode }))

import QueryEditor from './QueryEditor'

// The box's keys are its editor's own actions; the disposables addAction gives back must be disposed when the box
// unmounts, or the keys stay on the page for every editor after it.
afterEach(() => fakeUnmount())

describe('the query box at unmount', () => {
  it('disposes each of the four key actions it added', () => {
    const disposed = vi.fn()
    const addAction = vi.fn(() => ({ dispose: disposed }))
    const editor = {
      addAction,
      getModel: () => ({ uri: { toString: () => 'inmemory://model/unmount' } }),
      getValue: () => '',
      getContentHeight: () => 30,
      onDidCompositionStart: () => {},
      onDidCompositionEnd: () => {},
      onDidContentSizeChange: () => {},
      trigger: () => {},
    }
    const m = { KeyCode: { Enter: 3, DownArrow: 18, Space: 10 }, KeyMod: { Shift: 1024, CtrlCmd: 2048, Alt: 512, WinCtrl: 256 } }

    const tree = fakeRender(() => QueryEditor({
      store: 'prometheus', value: '', onChange: () => {}, onRun: () => {}, source: { suggest: async () => ({ items: [] }) } as unknown as CompletionSource,
      label: 'Query', placeholderLead: 'a', placeholderExample: 'b', hint: 'h',
    }))
    const code = elementsOf(tree, (props) => typeof props.onMount === 'function')[0]
    ;(code.props.onMount as (e: unknown, m: unknown) => void)(editor, m)
    expect(addAction).toHaveBeenCalledTimes(4)
    expect(disposed).not.toHaveBeenCalled()

    fakeUnmount()
    expect(disposed).toHaveBeenCalledTimes(4)
  })
})
