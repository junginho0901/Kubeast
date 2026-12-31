import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A variable renamed in the variables tab while an annotation reads it: the window of the rename to the document and the
// settings form, with the functions the editor writes them with. Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('../panels/fakeDom')).installFakeDom())
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: unknown }) => children }))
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
import type { Dashboard, Variable } from '../model'
import { byTestId, propsOf, walk, type FakeNode } from '../panels/fakeDom'
import { applySettings, blankDashboard, renamedDoc, renamedForm, settingsForm } from './draft'
import VariablesEditor, { type RenamedParts } from './VariablesEditor'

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

const env = { name: 'env', kind: 'custom' } as Variable
const dashboard = (): Dashboard => {
  const d = blankDashboard()
  d.metadata.title = 't'
  d.spec.variables = [env]
  d.spec.annotations = [{ name: 'Deploys', store: 'prometheus', expr: 'up{env="$env"}', enable: true, ext: { target: { expr: 'up{env="$env"}' } } }]
  return d
}

async function rename(d: Dashboard, untick: boolean) {
  const got: { vars: Variable[]; parts?: RenamedParts }[] = []
  await render(createElement(VariablesEditor, { variables: [env], onChange: (vars: Variable[], parts?: RenamedParts) => got.push({ vars, parts }), cluster: 'c', doc: d.spec }))
  await press(all('variable-edit')[0])
  await press(byTestId(container, 'stub-apply'))
  if (untick) await act(async () => { propsOf(all('variable-impact-use')[0])['onClick']() })
  await press(byTestId(container, 'variable-impact-confirm'))
  return got[0]
}

describe('a variable renamed while an annotation reads it', () => {
  it('writes the new name in the document and the settings form, and a later setting keeps it', async () => {
    const d = dashboard()
    const form = settingsForm(d, 'private')
    const { vars, parts } = await rename(d, false)
    const next = renamedDoc(d, vars, parts)
    expect(next.spec.annotations?.[0].expr).toBe('up{env="$stage"}')
    expect(next.spec.annotations?.[0].ext?.target).toEqual({ expr: 'up{env="$stage"}' })
    const after = renamedForm(form, parts?.annotations)
    const coloured = applySettings(next, { ...after, grafana: after.grafana?.map((a) => ({ ...a, color: 'state-ok' })) })
    expect(coloured.spec.annotations?.[0].expr).toBe('up{env="$stage"}')
  })

  it('leaves the annotation as it was where its tick is taken off', async () => {
    const { parts } = await rename(dashboard(), true)
    expect(parts?.annotations?.[0].expr).toBe('up{env="$env"}')
  })
})
