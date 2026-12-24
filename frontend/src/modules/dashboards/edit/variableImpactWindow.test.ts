import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The window a variable's rename or removal opens (D8), run in react-dom with a few DOM parts (fakeDom.ts): it lists each place
// that reads the name, a rename's text places start ticked and a repeat's is held ticked, Confirm hands back what is ticked, a
// removal rewrites nothing, and a variable nothing reads is removed with no window. The frame's overlay (a portal with focus
// handling) is a plain wrapper here.

await vi.hoisted(async () => (await import('../panels/fakeDom')).installFakeDom())
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: unknown }) => children }))
// the variable's own form (its reads and pickers are another test's): a button that applies the variable under the name stage
vi.mock('./VariableEditor', async () => {
  const { createElement } = await import('react')
  return { default: ({ variable, onApply }: { variable: Record<string, unknown>; onApply: (v: Record<string, unknown>) => void }) => createElement('button', { type: 'button', 'data-testid': 'stub-apply', onClick: () => onApply({ ...variable, name: 'stage' }) }) }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Variable } from '../model'
import { byTestId, propsOf, walk, type FakeNode } from '../panels/fakeDom'
import VariablesEditor from './VariablesEditor'
import VariableImpactDialog from './VariableImpactDialog'
import { variableUses, type DocParts } from './variableImpact'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})
async function render(node: unknown) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  await act(async () => { root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, node as never))) })
}
const press = async (n: FakeNode | undefined) => { expect(n).toBeDefined(); await act(async () => { propsOf(n as FakeNode)['onClick']({ stopPropagation() {} }) }) }
const all = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)

const env: Variable = { name: 'env', kind: 'custom' } as Variable
const zone: Variable = { name: 'zone', kind: 'custom' } as Variable
const parts = (): DocParts => ({
  variables: [env, zone],
  layout: { rows: [] },
  links: [],
  panels: {
    p1: { kind: 'timeseries', title: 'CPU $env', queries: [{ refId: 'A', store: 'prometheus', expr: 'up{env="$env"}' }] },
    p2: { kind: 'timeseries', title: 'Per env', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], repeat: { variable: 'env' } },
  },
} as unknown as DocParts)

describe('the window of a variable that is removed', () => {
  it('lists each place that reads it, writes nothing on Cancel, and removes the variable on Remove', async () => {
    const changes: Variable[][] = []
    await render(createElement(VariablesEditor, { variables: [env, zone], onChange: (v: Variable[]) => changes.push(v), cluster: 'c', doc: parts() }))
    await press(all('variable-remove')[0])
    expect(byTestId(container, 'variable-impact')).toBeDefined()
    // the query, the title and the repeat
    expect(all('variable-impact-list')[0].childNodes).toHaveLength(3)
    expect(byTestId(container, 'variable-impact-blocking')).toBeDefined()
    expect(changes).toEqual([])
    await press(byTestId(container, 'variable-impact-cancel'))
    expect(byTestId(container, 'variable-impact')).toBeUndefined()
    expect(changes).toEqual([])
    await press(all('variable-remove')[0])
    await press(byTestId(container, 'variable-impact-confirm'))
    expect(changes).toEqual([[zone]])
    expect(byTestId(container, 'variable-impact')).toBeUndefined()
  })

  it('opens no window for a variable nothing reads, which is removed at once', async () => {
    const changes: Variable[][] = []
    await render(createElement(VariablesEditor, { variables: [env, zone], onChange: (v: Variable[]) => changes.push(v), cluster: 'c', doc: parts() }))
    await press(all('variable-remove')[1])
    expect(byTestId(container, 'variable-impact')).toBeUndefined()
    expect(changes).toEqual([[env]])
  })
})

describe('the window of a variable that is renamed', () => {
  const open = async (onConfirm: (chosen: ReadonlySet<string>) => void) => {
    const uses = variableUses('env', parts())
    await render(createElement(VariableImpactDialog, { mode: 'rename', name: 'env', to: 'stage', uses, onConfirm, onClose: () => {} }))
    return uses
  }

  it('starts with the text places ticked and the repeat held ticked, and hands back what is ticked', async () => {
    let got: ReadonlySet<string> | null = null
    const uses = await open((c) => { got = c })
    const boxes = all('variable-impact-use')
    expect(boxes).toHaveLength(3)
    expect(boxes.map((b) => b.attributes['disabled'] !== undefined)).toEqual([false, false, true])
    expect(byTestId(container, 'variable-impact-confirm')?.textContent).toContain('3')
    await press(byTestId(container, 'variable-impact-confirm'))
    const tick = uses.filter((u) => u.mode === 'tick').map((u) => u.id)
    expect([...(got as unknown as Set<string>)].sort()).toEqual([...tick].sort())
  })

  it('leaves a place out of the rewrite once its tick is taken off', async () => {
    let got: ReadonlySet<string> | null = null
    const uses = await open((c) => { got = c })
    await act(async () => { propsOf(all('variable-impact-use')[0])['onClick']() })
    expect(byTestId(container, 'variable-impact-confirm')?.textContent).toContain('2')
    await press(byTestId(container, 'variable-impact-confirm'))
    expect((got as unknown as Set<string>).size).toBe(uses.filter((u) => u.mode === 'tick').length - 1)
  })
})

describe('a variable renamed in the variables tab', () => {
  const rename = async () => {
    const changes: { vars: Variable[]; parts?: Pick<DocParts, 'panels' | 'layout' | 'links'> }[] = []
    await render(createElement(VariablesEditor, { variables: [env, zone], onChange: (vars: Variable[], parts?: Pick<DocParts, 'panels' | 'layout' | 'links'>) => changes.push({ vars, parts }), cluster: 'c', doc: parts() }))
    await press(all('variable-edit')[0])
    await press(byTestId(container, 'stub-apply'))
    return changes
  }

  it('opens the window before anything is written, and writes the ticked places and the repeat under the new name, with the ticked-off one as it was', async () => {
    const changes = await rename()
    expect(byTestId(container, 'variable-impact')).toBeDefined()
    expect(changes).toEqual([])
    // the query, the title and the repeat: take the title's tick off
    await act(async () => { propsOf(all('variable-impact-use')[1])['onClick']() })
    await press(byTestId(container, 'variable-impact-confirm'))
    expect(byTestId(container, 'variable-impact')).toBeUndefined()
    expect(changes).toHaveLength(1)
    expect(changes[0].vars.map((v) => v.name)).toEqual(['stage', 'zone'])
    const panels = changes[0].parts?.panels as unknown as Record<string, { title: string; queries: { expr: string }[]; repeat?: { variable: string } }>
    expect(panels.p1.queries[0].expr).toBe('up{env="$stage"}')
    expect(panels.p1.title).toBe('CPU $env')
    expect(panels.p2.repeat?.variable).toBe('stage')
  })

  it('writes nothing when Cancel is pressed', async () => {
    const changes = await rename()
    await press(byTestId(container, 'variable-impact-cancel'))
    expect(byTestId(container, 'variable-impact')).toBeUndefined()
    expect(changes).toEqual([])
  })
})
