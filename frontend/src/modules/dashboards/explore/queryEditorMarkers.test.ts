import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'
import type { PanelResult } from '../panels/common'
import { loadParser } from './queryCheck'
import type { CompletionSource } from './source'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
// one t for every render, as react-i18next gives: the check's effect lists t as a dependency
vi.mock('react-i18next', () => { const t = (key: string) => key; return { useTranslation: () => ({ t }) } })
vi.mock('@/utils/colorMode', () => ({ useColorMode: () => 'dark', baseColorMode: (mode: string) => mode }))

import QueryEditor from './QueryEditor'
import SyntaxOfEmpty from './SyntaxOfEmpty'

// The syntax check's effects in the box (GR-K9 marker set and cleared, LS-K3 the "checking" line) and the line under an
// empty result (HX-K4), run through the hook harness with a fake monaco.
const MARKERS = 'kubeast-query'

function setup() {
  const setModelMarkers = vi.fn()
  const model = { isDisposed: () => false, getPositionAt: (o: number) => ({ lineNumber: 1, column: o + 1 }), uri: { toString: () => 'inmemory://model/markers' } }
  const editor = {
    addAction: () => ({ dispose: () => {} }),
    getModel: () => model,
    getValue: () => '',
    getContentHeight: () => 30,
    onDidCompositionStart: () => {},
    onDidCompositionEnd: () => {},
    onDidContentSizeChange: () => {},
    trigger: () => {},
  }
  const m = {
    KeyCode: { Enter: 3, DownArrow: 18, Space: 10 }, KeyMod: { Shift: 1024, CtrlCmd: 2048, Alt: 512, WinCtrl: 256 },
    MarkerSeverity: { Error: 8 }, editor: { setModelMarkers, setTheme: () => {}, defineTheme: () => {} },
  }
  return { setModelMarkers, editor, m }
}

const render = (value: string) => fakeRender(() => QueryEditor({
  store: 'prometheus', value, onChange: () => {}, onRun: () => {}, source: { suggest: async () => ({ items: [] }) } as unknown as CompletionSource,
  label: 'Query', placeholderLead: 'a', placeholderExample: 'b', hint: 'h',
}))

const ids = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id).length

describe('the query box markers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '#888888' }))
  })
  afterEach(() => { fakeUnmount(); vi.useRealTimers(); vi.unstubAllGlobals() })

  it('says it is checking while the pause runs, then marks where the query stops and says it, and clears the markers at unmount', async () => {
    await loadParser('promql')
    const { setModelMarkers, editor, m } = setup()
    let tree = render('sum(')
    const code = elementsOf(tree, (props) => typeof props.onMount === 'function')[0]
    ;(code.props.onMount as (e: unknown, m: unknown) => void)(editor, m)
    tree = render('sum(')
    expect(ids(tree, 'explore-query-checking')).toBe(1)
    expect(ids(tree, 'explore-query-problem')).toBe(0)

    await vi.advanceTimersByTimeAsync(300)
    tree = render('sum(')
    expect(ids(tree, 'explore-query-checking')).toBe(0)
    expect(textsOf(tree)).toContain('dashboards.explore.check.unclosed')
    const last = setModelMarkers.mock.calls[setModelMarkers.mock.calls.length - 1]
    expect(last[1]).toBe(MARKERS)
    expect(last[2]).toMatchObject([{ severity: 8, message: 'dashboards.explore.check.unclosed', startLineNumber: 1, startColumn: 4, endLineNumber: 1, endColumn: 5 }])

    fakeUnmount()
    const final = setModelMarkers.mock.calls[setModelMarkers.mock.calls.length - 1]
    expect(final[1]).toBe(MARKERS)
    expect(final[2]).toEqual([])
  })

  it('shows no problem and sets no marker for a valid query and clears them for a blank one', async () => {
    await loadParser('promql')
    const { setModelMarkers, editor, m } = setup()
    let tree = render('up')
    const code = elementsOf(tree, (props) => typeof props.onMount === 'function')[0]
    ;(code.props.onMount as (e: unknown, m: unknown) => void)(editor, m)
    render('up')
    await vi.advanceTimersByTimeAsync(300)
    tree = render('up')
    expect(ids(tree, 'explore-query-problem')).toBe(0)
    expect(ids(tree, 'explore-query-checking')).toBe(0)
    expect(setModelMarkers.mock.calls[setModelMarkers.mock.calls.length - 1][2]).toEqual([])

    tree = render('')
    expect(ids(tree, 'explore-query-checking')).toBe(0)
    expect(setModelMarkers.mock.calls[setModelMarkers.mock.calls.length - 1][2]).toEqual([])
  })
})

describe('the line under an empty result', () => {
  afterEach(() => fakeUnmount())
  const empty = { frames: [], logs: [] } as unknown as PanelResult
  const rows = { frames: [], logs: [{ ts: 1, line: 'x' }] } as unknown as PanelResult
  const line = (expr: string, result: PanelResult) => fakeRender(() => SyntaxOfEmpty({ store: 'prometheus', expr, result }))

  it('names the place for a query that does not parse and shows nothing for a valid one or a result with rows', async () => {
    await loadParser('promql')
    line('sum(', empty)
    await vi.waitFor(() => expect(ids(line('sum(', empty), 'explore-empty-syntax')).toBe(1))
    expect(textsOf(line('sum(', empty)).join(' ')).toContain('dashboards.explore.check.unclosed')
    fakeUnmount()

    line('up', empty)
    await new Promise((r) => setTimeout(r, 20))
    expect(line('up', empty)).toBeNull()
    fakeUnmount()

    line('sum(', rows)
    await new Promise((r) => setTimeout(r, 20))
    expect(line('sum(', rows)).toBeNull()
  })
})
