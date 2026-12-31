// The library variables: a variable's definition kept once that several dashboards use (dashboards-service,
// /api/v1/dashboards/library-variables). A dashboard stores the link with its own name, picked value and hide, and a
// read fills the definition in; a change saved to the library variable reaches every dashboard that uses it.

import { client } from '@/services/api/client'
import type { EditAccess, EditFacts } from './access'
import type { Dashboard, Variable, VariableRef } from './model'
import type { LibraryVisibility } from './libraryPanels'

export interface LibraryVariableRow extends EditFacts {
  // the person may give it another owner; an older service leaves it out
  can_transfer?: boolean
  id: string
  uid?: string
  name: string
  folder: string
  cluster: string
  kind: string
  visibility: LibraryVisibility
  owner_user_id: string
  version: number
  uses: number
  updated_at: string
}

export interface LibraryVariableEnvelope extends EditFacts {
  id: string
  uid?: string
  name: string
  folder: string
  cluster: string
  visibility: LibraryVisibility
  owner_user_id: string
  variable: Variable
  version: number
  uses: number
}

export interface LibraryVariableUses {
  uses: number
  items: Array<{ dashboard_id: string; title: string; folder: string; variable: string }>
  hidden: number
}

export interface LibraryVariableBody {
  name: string
  folder?: string
  uid?: string
  cluster: string
  visibility: LibraryVisibility
  variable: Variable
  // an update: the version the library variable was read at
  version?: number
  // named only when the person changes it: a server without "view only" refuses a field it does not know
  edit_access?: EditAccess
}

/** The kinds a library keeps (the server's model.LibraryVariableKinds). */
export const LIBRARY_VARIABLE_KINDS: readonly string[] = ['query', 'custom', 'interval', 'textbox', 'constant', 'switch', 'cluster', 'date', 'groupby']

const base = '/dashboards/library-variables'

export const libraryVariablesApi = {
  list: async ({ q, kind }: { q?: string; kind?: string } = {}, signal?: AbortSignal): Promise<{ items: LibraryVariableRow[]; more: boolean }> => {
    const params: Record<string, string> = {}
    if (q) params.q = q
    if (kind) params.kind = kind
    const { data } = await client.get(base, { params, signal })
    return data
  },
  get: async (id: string): Promise<LibraryVariableEnvelope> => (await client.get(`${base}/${encodeURIComponent(id)}`)).data,
  remove: async (id: string): Promise<void> => {
    await client.delete(`${base}/${encodeURIComponent(id)}`)
  },
  uses: async (id: string): Promise<LibraryVariableUses> => (await client.get(`${base}/${encodeURIComponent(id)}/uses`)).data,
  // POST: a dashboard.library_variable.create row
  create: async (body: LibraryVariableBody): Promise<LibraryVariableEnvelope> => (await client.post(base, body)).data,
  // PUT at the version it was read at: a dashboard.library_variable.update row; another save in between is a 409
  update: async (id: string, body: LibraryVariableBody): Promise<LibraryVariableEnvelope> => (await client.put(`${base}/${encodeURIComponent(id)}`, body)).data,
}

/** What a library variable holds of a variable: its definition, without the name, picked value, hide and link, which are the dashboard's own. */
export function definitionOf(v: Variable): Variable {
  const { name: _name, current: _current, hide: _hide, libraryVariable: _link, ...definition } = v
  return definition as Variable
}

/** The link as a read gives it back after a library variable is made or saved. */
export function variableRefOf(l: Pick<LibraryVariableEnvelope, 'id' | 'name' | 'version' | 'uses'>): VariableRef {
  return { id: l.id, name: l.name, version: l.version, uses: l.uses }
}

/** The variable a dashboard draws for a library variable it takes in: the definition, the dashboard's own name, value and hide, and the link. */
export function variableFromLibrary(l: LibraryVariableEnvelope, name: string, own?: Pick<Variable, 'current' | 'hide'>): Variable {
  return {
    ...definitionOf(l.variable),
    name,
    ...(own?.current !== undefined ? { current: own.current } : {}),
    ...(own?.hide ? { hide: own.hide } : {}),
    libraryVariable: variableRefOf(l),
  }
}

/** The variable as it stands without its link: the definition stays, the dashboard is saved with it as its own. */
export function unlinkedVariable(v: Variable): Variable {
  const { libraryVariable: _link, ...rest } = v
  return rest as Variable
}

/** A linked variable as a save sends it: the link with the dashboard's own name, kind, value and hide, no definition. */
export function variableAsLink(v: Variable): Variable {
  if (!v.libraryVariable) return v
  const { id, version } = v.libraryVariable
  return {
    name: v.name,
    kind: v.kind,
    ...(v.current !== undefined ? { current: v.current } : {}),
    ...(v.hide ? { hide: v.hide } : {}),
    libraryVariable: { id, ...(version ? { version } : {}) },
  }
}

/** The other variables a definition reads ($name, ${name}, [[name]]), the built-in ones ("__…") left out. */
export function variablesReadBy(v: Variable): string[] {
  const out = new Set<string>()
  for (const text of [v.query?.expr, v.regex, v.allValue]) {
    for (const m of (text ?? '').matchAll(/\$\{?([A-Za-z_]\w*)|\[\[([A-Za-z_]\w*)/g)) {
      const name = m[1] ?? m[2]
      if (!name.startsWith('__') && name !== v.name) out.add(name)
    }
  }
  return [...out]
}

/** The versions of the linked variables, for the key the values are read under: a library variable changes without the dashboard's version moving. */
export function libraryVersions(variables: Variable[]): string {
  return variables.map((v) => v.libraryVariable?.version ?? 0).join(',')
}

/**
 * A document that came as links (an AI draft's) with each linked variable's definition read, as the person, so that it
 * draws as the saved dashboard will. One that cannot be read says missing: nothing is asked for it. Missing with `unread`
 * is a read that failed, so that it is not said to be gone or refused.
 */
export async function fillLinkedVariables<D extends Pick<Dashboard, 'spec'>>(doc: D, get: (id: string) => Promise<LibraryVariableEnvelope> = libraryVariablesApi.get): Promise<D> {
  const variables = doc.spec.variables
  if (!Array.isArray(variables) || !variables.some((v) => v?.libraryVariable)) return doc
  const filled = await Promise.all(variables.map(async (v) => {
    if (!v?.libraryVariable) return v
    try {
      return variableFromLibrary(await get(v.libraryVariable.id), v.name, v)
    } catch (err) {
      const status = (err as { response?: { status?: number } } | null)?.response?.status
      return { ...variableAsLink(v), libraryVariable: { id: v.libraryVariable.id, missing: true, ...(status === 403 || status === 404 ? {} : { unread: true }) } }
    }
  }))
  return { ...doc, spec: { ...doc.spec, variables: filled } }
}
