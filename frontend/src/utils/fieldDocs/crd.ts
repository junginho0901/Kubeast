// Field descriptions of a custom resource, from the openAPIV3Schema of its CustomResourceDefinition as the console's
// user may read it (the object the generic JSON read gives). The object is turned into a map of field path to text as
// soon as it is read and dropped; nothing is shown when the definition cannot be read, holds no schema, or the field
// has no description.

import type { FieldDoc } from './resolve'

// field path (keys joined by SEP; a map's keys are '*', a list's items add no key) -> description, '' for a field with none
export type DocMap = Map<string, string>

export interface CrdSource {
  // the definition's name for a group and kind; null when it is not known or not readable
  nameOf(group: string, kind: string): Promise<string | null>
  // the descriptions of one served version of a definition; null when it cannot be read or holds no schema
  docs(name: string, version: string): Promise<DocMap | null>
}

type Node = Record<string, unknown>
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && !Array.isArray(v)

const SEP = '\u0001'
export const MAX_TEXT = 2000
export const MAX_ENTRIES = 2000

// the schema of one served version of a definition, or null
export function schemaOf(crd: unknown, version: string): Node | null {
  const versions = isNode(crd) && isNode(crd.spec) ? (crd.spec as Node).versions : null
  if (!Array.isArray(versions)) return null
  const hit = versions.find((v) => isNode(v) && v.name === version)
  const schema = isNode(hit) && isNode(hit.schema) ? hit.schema.openAPIV3Schema : null
  return isNode(schema) ? schema : null
}

// every field of the schema in document order, cut after `max` fields
export function docMapOf(schema: Node, max: number = MAX_ENTRIES): DocMap {
  const out: DocMap = new Map()
  const walk = (node: Node, path: string) => {
    if (out.size >= max) return
    while (isNode(node.items)) node = node.items
    const text = typeof node.description === 'string' ? node.description.trim() : ''
    out.set(path, text.slice(0, MAX_TEXT))
    const props = node.properties
    if (isNode(props)) {
      for (const [key, child] of Object.entries(props)) if (isNode(child)) walk(child, path ? path + SEP + key : key)
    }
    if (isNode(node.additionalProperties)) walk(node.additionalProperties, path ? path + SEP + '*' : '*')
  }
  walk(schema, '')
  return out
}

// the description at `path` (keys only), or of the kind itself for an empty path; a key of a map matches its '*'
export function describeInMap(map: DocMap, path: string[]): string | null {
  const find = (i: number, prefix: string): string | null => {
    if (i === path.length) return map.get(prefix) || null
    for (const seg of [path[i], '*']) {
      const key = prefix ? prefix + SEP + seg : seg
      if (map.has(key)) {
        const r = find(i + 1, key)
        if (r) return r
      }
    }
    return null
  }
  return find(0, '')
}

export async function describeCrdField(src: CrdSource, apiVersion: string, kind: string, path: string[], crdName?: string): Promise<FieldDoc | null> {
  const slash = apiVersion.lastIndexOf('/')
  if (slash < 1) return null
  const group = apiVersion.slice(0, slash)
  const version = apiVersion.slice(slash + 1)
  const name = crdName || (await src.nameOf(group, kind))
  if (!name) return null
  const map = await src.docs(name, version)
  const text = map ? describeInMap(map, path) : null
  return text ? { text, crd: name } : null
}

// a source that reads through two functions, keeping each CRD's descriptions (never the object) for the page's life, a failed read asked again next time
export function cachedCrdSource(list: () => Promise<{ name: string; group: string; kind: string }[]>, read: (name: string) => Promise<unknown>): CrdSource {
  let rows: Promise<{ name: string; group: string; kind: string }[] | null> | undefined
  const maps = new Map<string, Promise<DocMap | null>>()
  return {
    async nameOf(group, kind) {
      if (!rows) {
        rows = list().catch(() => null)
        void rows.then((r) => { if (!r) rows = undefined })
      }
      const r = await rows
      return r?.find((x) => x.group === group && x.kind === kind)?.name ?? null
    },
    docs(name, version) {
      const key = `${name}\u0000${version}`
      let p = maps.get(key)
      if (!p) {
        p = read(name).then((crd) => {
          const schema = schemaOf(crd, version)
          return schema ? docMapOf(schema) : null
        }, () => null)
        maps.set(key, p)
        void p.then((m) => { if (m === null) maps.delete(key) })
      }
      return p
    },
  }
}
