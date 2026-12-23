// The whole-document JSON edit: the draft written as text, and text read back into a draft. The limits are the
// service's (1 MiB of body, 64 levels of JSON), so a text the service would refuse is said here before anything is sent.

import type { Dashboard, Problem } from '../model'

export const MAX_JSON_BYTES = 1 << 20
export const MAX_JSON_DEPTH = 64

const encoder = new TextEncoder()

/** The draft as text: two-space indent, keys in the order the document holds them. */
export function toText(doc: Dashboard): string {
  return JSON.stringify(doc, null, 2)
}

/** How many objects and arrays are open inside one another at the most; the document's own object counts as the first. */
export function jsonDepth(v: unknown): number {
  let deepest = 0
  const stack: Array<[unknown, number]> = [[v, 1]]
  while (stack.length > 0) {
    const [cur, depth] = stack.pop() as [unknown, number]
    if (cur === null || typeof cur !== 'object') continue
    if (depth > deepest) deepest = depth
    for (const child of Array.isArray(cur) ? cur : Object.values(cur)) stack.push([child, depth + 1])
  }
  return deepest
}

// `key` and `params` name the screen's words for a refusal (dashboards.edit.json.refuse.<key>); message is the English of it
export type TextProblem = Problem & { key: string; params?: Record<string, string> }
export type ReadResult = { ok: true; doc: Dashboard } | { ok: false; problems: TextProblem[] }

const MESSAGES = {
  tooLarge: 'is larger than 1 MiB',
  notJson: 'is not JSON: {reason}',
  notObject: 'is not a dashboard document: the text is not a JSON object',
  tooDeep: 'must not nest JSON more than 64 levels deep, the document\'s own object the first',
  grafana: 'is a Grafana dashboard: use Import on the Dashboards screen to bring it in',
  metadata: 'is not a dashboard document: it needs metadata with a title and a scope',
  tags: 'is not a dashboard document: metadata.tags must be a list',
  time: 'is not a dashboard document: it needs spec.time with from and to',
  panels: 'is not a dashboard document: spec.panels must hold panels, each with a kind',
  layout: 'is not a dashboard document: it needs spec.layout',
  lists: 'is not a dashboard document: spec.variables and spec.links must be lists',
  entries: 'is not a dashboard document: every entry of spec.layout.items, spec.layout.rows, spec.variables and spec.links must be an object',
}
type RefusalKey = keyof typeof MESSAGES

const refuse = (key: RefusalKey, params?: Record<string, string>): ReadResult => ({ ok: false, problems: [{ path: '', message: MESSAGES[key].replace('{reason}', params?.reason ?? ''), key, ...(params ? { params } : {}) }] })

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isListOrNone = (v: unknown): boolean => v === undefined || v === null || Array.isArray(v)
const holdsObjects = (v: unknown): boolean => !Array.isArray(v) || v.every(isObject)

// The parts the editor draws from: without one of them the screen would stop on an error instead of saying a problem.
function shapeProblem(doc: Record<string, unknown>): RefusalKey | '' {
  if ('schemaVersion' in doc || (Array.isArray(doc.panels) && !('spec' in doc))) return 'grafana'
  const meta = doc.metadata
  if (!isObject(meta) || typeof meta.title !== 'string' || !isObject(meta.scope)) return 'metadata'
  if (!isListOrNone(meta.tags)) return 'tags'
  const spec = doc.spec
  if (!isObject(spec) || !isObject(spec.time) || typeof spec.time.from !== 'string' || typeof spec.time.to !== 'string') return 'time'
  if (!isObject(spec.panels) || !Object.values(spec.panels).every((p) => isObject(p) && typeof p.kind === 'string')) return 'panels'
  const layout = spec.layout
  if (!isObject(layout) || !isListOrNone(layout.items) || !isListOrNone(layout.rows)) return 'layout'
  if (!isListOrNone(spec.variables) || !isListOrNone(spec.links)) return 'lists'
  const rows = Array.isArray(layout.rows) ? layout.rows : []
  if (![layout.items, layout.rows, spec.variables, spec.links, ...rows.map((r) => (isObject(r) ? r.items : undefined))].every(holdsObjects)) return 'entries'
  return ''
}

/**
 * The text as a draft. The dashboard's id and the version it was read at stay those of the draft (the service sets the
 * id, and a save asks for the version), so a text that changes them changes nothing there. Nothing here says the
 * document is valid; the service's check does, when it is asked.
 */
export function readText(text: string, current: Dashboard): ReadResult {
  if (encoder.encode(text).length > MAX_JSON_BYTES) return refuse('tooLarge')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    return refuse('notJson', { reason: e instanceof Error ? e.message : String(e) })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return refuse('notObject')
  if (jsonDepth(parsed) > MAX_JSON_DEPTH) return refuse('tooDeep')
  const wrong = shapeProblem(parsed as Record<string, unknown>)
  if (wrong) return refuse(wrong)
  const doc = parsed as Dashboard
  const metadata = { ...(doc.metadata ?? {}) } as Dashboard['metadata']
  const { id, version } = current.metadata
  if (id === undefined) delete metadata.id
  else metadata.id = id
  if (version === undefined) delete metadata.version
  else metadata.version = version
  return { ok: true, doc: { ...doc, metadata } }
}
