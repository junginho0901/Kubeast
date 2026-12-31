// The library panels: a panel kept once that several dashboards use (dashboards-service, /api/v1/dashboards/library-panels).
// A dashboard stores the link (panel.libraryPanel.id) and reads the library panel's content; a change saved to the
// library panel reaches every dashboard that uses it. The calls are the person's, and each write leaves an audit row.

import { client } from '@/services/api/client'
import type { EditAccess, EditFacts } from './access'
import { variableAsLink } from './libraryVariables'
import type { Dashboard, LibraryRef, Panel } from './model'

export type LibraryVisibility = 'private' | 'shared'

export interface LibraryPanelRow extends EditFacts {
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

export interface LibraryPanelEnvelope extends EditFacts {
  id: string
  uid?: string
  name: string
  folder: string
  cluster: string
  visibility: LibraryVisibility
  owner_user_id: string
  panel: Panel
  version: number
  uses: number
}

export interface LibraryUses {
  uses: number
  items: Array<{ dashboard_id: string; title: string; folder: string; panel: string }>
  hidden: number
}

export interface LibraryBody {
  name: string
  folder?: string
  uid?: string
  cluster: string
  visibility: LibraryVisibility
  panel: Panel
  // an update: the version the library panel was read at
  version?: number
  // named only when the person changes it: a server without "view only" refuses a field it does not know
  edit_access?: EditAccess
}

const base = '/dashboards/library-panels'

export const libraryPanelsApi = {
  list: async ({ q, kind }: { q?: string; kind?: string } = {}, signal?: AbortSignal): Promise<{ items: LibraryPanelRow[]; more: boolean }> => {
    const params: Record<string, string> = {}
    if (q) params.q = q
    if (kind) params.kind = kind
    const { data } = await client.get(base, { params, signal })
    return data
  },
  get: async (id: string): Promise<LibraryPanelEnvelope> => (await client.get(`${base}/${encodeURIComponent(id)}`)).data,
  uses: async (id: string): Promise<LibraryUses> => (await client.get(`${base}/${encodeURIComponent(id)}/uses`)).data,
  // POST: a dashboard.library_panel.create row
  create: async (body: LibraryBody): Promise<LibraryPanelEnvelope> => (await client.post(base, body)).data,
  // PUT at the version it was read at: a dashboard.library_panel.update row; another save in between is a 409
  update: async (id: string, body: LibraryBody): Promise<LibraryPanelEnvelope> => (await client.put(`${base}/${encodeURIComponent(id)}`, body)).data,
  // DELETE: 409 while dashboards use it
  remove: async (id: string): Promise<void> => {
    await client.delete(`${base}/${encodeURIComponent(id)}`)
  },
}

/**
 * The panel's content saved to its library panel at the version the panel was read at (link.version), not the latest:
 * a change another person saved since is a 409 and nothing is overwritten. The name, folder, cluster and visibility
 * stay as the library panel has them.
 */
export async function saveToLibrary(
  api: Pick<typeof libraryPanelsApi, 'get' | 'update'>,
  link: LibraryRef,
  content: Panel,
): Promise<LibraryPanelEnvelope> {
  // the content of a link that was not read (missing, tooLarge) is not the form's to replace
  if (link.missing || link.tooLarge) throw new Error('the library panel was not read: its content is not saved over')
  const current = await api.get(link.id)
  return api.update(link.id, { name: current.name, folder: current.folder, uid: current.uid, cluster: current.cluster,
    visibility: current.visibility, panel: content, version: link.version ?? current.version })
}

/**
 * The content an unlinked panel keeps. A read left a link's content out when it was too large, so the panel in the
 * editor has none and is read from the library panel now; any other link's panel already holds it (null). A failed
 * read throws, and the link stays.
 */
export async function contentToKeep(api: Pick<typeof libraryPanelsApi, 'get'>, link: LibraryRef): Promise<Panel | null> {
  return link.tooLarge ? contentOf((await api.get(link.id)).panel) : null
}

/** What a library panel holds of a panel: its content, without the link, repeat and show rule, which are the dashboard's own. */
export function contentOf(panel: Panel): Panel {
  const { libraryPanel: _link, repeat: _repeat, show: _show, ...content } = panel
  return content as Panel
}

/** The panel a dashboard draws for a library panel it takes in: the library panel's content and the link. */
export function panelFromLibrary(l: LibraryPanelEnvelope): Panel {
  return { ...l.panel, libraryPanel: { id: l.id, name: l.name, version: l.version, uses: l.uses } }
}

/** The panel as it stands without its link: the content stays, the dashboard is saved with it as its own panel. */
export function unlinked(panel: Panel): Panel {
  const { libraryPanel: _link, ...rest } = panel
  return rest as Panel
}

/**
 * The document as a save sends it: a linked panel is its link alone (kind, link with the version it was read at, and the
 * dashboard's own repeat and show rule), and so is a linked variable (name, kind, link, picked value, hide). The
 * library's content, which a read filled in, is never sent back, so the body stays what the dashboard stores.
 */
export function asLinks(doc: Dashboard): Dashboard {
  const panels = doc.spec.panels ?? {}
  const variables = doc.spec.variables
  const linkedPanel = Object.values(panels).some((p) => p.libraryPanel)
  const linkedVariable = !!variables?.some((v) => v.libraryVariable)
  if (!linkedPanel && !linkedVariable) return doc
  const out: Record<string, Panel> = {}
  for (const [key, p] of Object.entries(panels)) {
    out[key] = p.libraryPanel
      ? {
          kind: p.kind,
          libraryPanel: { id: p.libraryPanel.id, ...(p.libraryPanel.version ? { version: p.libraryPanel.version } : {}) },
          ...(p.repeat ? { repeat: p.repeat } : {}),
          ...(p.show ? { show: p.show } : {}),
        }
      : p
  }
  return { ...doc, spec: { ...doc.spec, ...(linkedPanel ? { panels: out } : {}), ...(linkedVariable ? { variables: variables!.map(variableAsLink) } : {}) } }
}

export interface LinkedPanel {
  key: string
  id: string
  name: string
  uses: number
  missing: boolean
}

/** The panels of a dashboard that are library panels', in the order of their names. */
export function linkedPanels(doc: Pick<Dashboard, 'spec'>): LinkedPanel[] {
  return Object.entries(doc.spec.panels ?? {})
    .filter(([, p]) => p.libraryPanel)
    .map(([key, p]) => ({ key, id: p.libraryPanel!.id, name: p.libraryPanel!.name ?? '', uses: p.libraryPanel!.uses ?? 0, missing: !!p.libraryPanel!.missing }))
    .sort((a, b) => a.key.localeCompare(b.key))
}

/** The link as a read gives it back after a library panel is made or saved. */
export function refOf(l: Pick<LibraryPanelEnvelope, 'id' | 'name' | 'version' | 'uses'>): LibraryRef {
  return { id: l.id, name: l.name, version: l.version, uses: l.uses }
}

/** What the service answers a delete of a library panel in use: how many dashboards use it, else null. */
export function inUseCount(err: unknown): number | null {
  const e = err as { response?: { status?: number; data?: { uses?: unknown } } }
  return e?.response?.status === 409 && typeof e.response.data?.uses === 'number' ? e.response.data.uses : null
}
