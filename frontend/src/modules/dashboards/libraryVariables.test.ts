import { describe, expect, it, vi } from 'vitest'

vi.mock('@/services/api/client', () => ({ client: {} }))

import { asLinks } from './libraryPanels'
import { definitionOf, libraryVersions, unlinkedVariable, variableFromLibrary, variablesReadBy, type LibraryVariableEnvelope } from './libraryVariables'
import type { Dashboard, Variable } from './model'
import { resolveVariables, toScope } from './variableState'
import { variableUses } from './edit/variableImpact'

const linked: Variable = {
  name: 'env', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'env', expr: 'up{ns="$ns"}' }, hide: 1,
  current: { text: 'prod', value: 'prod' }, libraryVariable: { id: 'lib1', name: 'env', version: 3, uses: 2 },
}
const doc = (variables: Variable[]) => ({ spec: { time: { from: 'now-1h', to: 'now' }, variables, panels: {}, layout: { items: [] } } }) as unknown as Dashboard

describe('library variables', () => {
  it('a save sends a linked variable as its link, also where no panel is linked', () => {
    const own: Variable = { name: 'ns', kind: 'custom', options: [{ text: 'a', value: 'a' }] }
    expect(asLinks(doc([own, linked])).spec.variables).toEqual([
      own,
      { name: 'env', kind: 'query', hide: 1, current: { text: 'prod', value: 'prod' }, libraryVariable: { id: 'lib1', version: 3 } },
    ])
    const plain = doc([own])
    expect(asLinks(plain)).toBe(plain)
  })

  it('takes the definition with the dashboard\'s own name, value and hide, and unlinking keeps it', () => {
    const entry = { id: 'lib1', name: 'env', version: 4, uses: 5, variable: { name: 'env', kind: 'textbox', ext: { query: 'x' } } } as unknown as LibraryVariableEnvelope
    const made = variableFromLibrary(entry, 'env_2', { hide: 2 })
    expect(made).toEqual({ name: 'env_2', kind: 'textbox', ext: { query: 'x' }, hide: 2, libraryVariable: { id: 'lib1', name: 'env', version: 4, uses: 5 } })
    expect(unlinkedVariable(made)).not.toHaveProperty('libraryVariable')
    expect(definitionOf(linked)).toEqual({ kind: 'query', store: 'prometheus', query: linked.query })
    expect(variablesReadBy(linked)).toEqual(['ns'])
  })

  it('the key of the values read moves with the library\'s version', () => {
    expect(libraryVersions([linked])).not.toBe(libraryVersions([{ ...linked, libraryVariable: { id: 'lib1', version: 4 } }]))
  })

  it('one that is missing has no value and an error, and asks nothing', async () => {
    const fetch = vi.fn()
    const [v] = await resolveVariables([{ name: 'env', kind: 'query', libraryVariable: { id: 'lib1', missing: true } }], {
      selections: { env: ['prod'] }, scopeCluster: 'c', selectedCluster: 'c', fromMs: 0, toMs: 1, builtIns: {}, clusters: [],
    }, fetch)
    expect(v).toMatchObject({ value: [], missing: true })
    expect(v.error).toBeTruthy()
    expect(toScope([v])[0].unread).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('a rename lists a linked variable\'s query and does not rewrite it', () => {
    const uses = variableUses('ns', { panels: {}, layout: { items: [] }, links: [], variables: [linked] })
    expect(uses.map((u) => [u.mode, u.key])).toEqual([['library', 'variable.library']])
  })
})
