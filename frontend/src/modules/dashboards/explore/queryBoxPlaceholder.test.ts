import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'
import type { CompletionSource } from './source'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }) }))
vi.mock('@/utils/colorMode', () => ({ useColorMode: () => 'dark', baseColorMode: (mode: string) => mode }))

import { EditorFrame } from '@/components/ui/EditorFrame'
import SearchQueryEditor from '@/components/search/SearchQueryEditor'
import QueryEditor from './QueryEditor'

// The placeholder of a query box is drawn behind Monaco: it is seen only while the frame is a field, whose rule makes
// the editor's ground transparent.
afterEach(() => fakeUnmount())

const frameOf = (tree: unknown) => elementsOf(tree, (_p, type) => type === EditorFrame)[0]
const classOf = (frame: { props: Record<string, unknown> }) => String((EditorFrame(frame.props) as { props: { className: string } }).props.className).split(' ')

describe('the placeholder of a query box', () => {
  it('has a rule that lets it show through the editor of a field', () => {
    const css = readFileSync(new URL('../../../ui-components.css', import.meta.url), 'utf8')
    expect(css).toMatch(/:is\(\.field, \[data-monaco-clear\]\) \.monaco-editor \{\s*--vscode-editor-background: transparent;/)
  })

  it('is in the Explore box, inside a field, while the box is empty', () => {
    const tree = fakeRender(() => QueryEditor({
      store: 'prometheus', value: '', onChange: () => {}, onRun: () => {}, source: { suggest: async () => ({ items: [] }) } as unknown as CompletionSource,
      label: 'Query', placeholderLead: 'PromQL query, e.g.', placeholderExample: 'rate(x[5m])', hint: 'h',
    }))
    const frame = frameOf(tree)
    expect(classOf(frame)).toContain('field')
    expect(textsOf(frame)).toEqual(expect.arrayContaining(['PromQL query, e.g.', 'rate(x[5m])']))
  })

  it('is in the Advanced Search box, inside a field, while the box is empty', () => {
    const frame = frameOf(fakeRender(() => SearchQueryEditor({ value: '', onChange: () => {}, onClear: () => {}, items: [] } as unknown as Parameters<typeof SearchQueryEditor>[0])))
    expect(classOf(frame)).toContain('field')
    expect(textsOf(frame)).toContain('Search resources by JavaScript expression…')
  })
})
