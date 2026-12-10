// Field descriptions of a custom resource, from the openAPIV3Schema of its CustomResourceDefinition as the console's
// user may read it (the object the generic JSON read gives). Nothing is shown when the definition cannot be read, holds
// no schema, or the field has no description.

import type { FieldDoc } from './resolve'

export interface CrdSource {
  // the definition's name for a group and kind; null when it is not known or not readable
  nameOf(group: string, kind: string): Promise<string | null>
  // the definition object; null when it cannot be read
  get(name: string): Promise<unknown | null>
}

type Node = Record<string, unknown>
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && !Array.isArray(v)

const MAX_TEXT = 2000

// the schema of one served version of a definition, or null
export function schemaOf(crd: unknown, version: string): Node | null {
  const versions = isNode(crd) && isNode(crd.spec) ? (crd.spec as Node).versions : null
  if (!Array.isArray(versions)) return null
  const hit = versions.find((v) => isNode(v) && v.name === version)
  const schema = isNode(hit) && isNode(hit.schema) ? hit.schema.openAPIV3Schema : null
  return isNode(schema) ? schema : null
}

// the description at `path` (keys only; a list's items are stepped through, a map's key is a key of the map), or of the
// kind itself for an empty path
export function describeSchemaPath(schema: Node, path: string[]): string | null {
  let node: Node = schema
  for (const key of path) {
    while (isNode(node.items)) node = node.items
    const props = node.properties
    if (isNode(props) && isNode(props[key])) node = props[key] as Node
    else if (isNode(node.additionalProperties)) node = node.additionalProperties
    else return null
  }
  const text = typeof node.description === 'string' ? node.description.trim() : ''
  return text ? text.slice(0, MAX_TEXT) : null
}

export async function describeCrdField(src: CrdSource, apiVersion: string, kind: string, path: string[], crdName?: string): Promise<FieldDoc | null> {
  const slash = apiVersion.lastIndexOf('/')
  if (slash < 1) return null
  const group = apiVersion.slice(0, slash)
  const version = apiVersion.slice(slash + 1)
  const name = crdName || (await src.nameOf(group, kind))
  if (!name) return null
  const schema = schemaOf(await src.get(name), version)
  if (!schema) return null
  const text = describeSchemaPath(schema, path)
  return text ? { text, crd: name } : null
}

// a source that reads through two functions, each answer kept for the page's life, a failed one asked again next time
export function cachedCrdSource(list: () => Promise<{ name: string; group: string; kind: string }[]>, read: (name: string) => Promise<unknown>): CrdSource {
  let rows: Promise<{ name: string; group: string; kind: string }[] | null> | undefined
  const objects = new Map<string, Promise<unknown | null>>()
  return {
    async nameOf(group, kind) {
      if (!rows) {
        rows = list().catch(() => null)
        void rows.then((r) => { if (!r) rows = undefined })
      }
      const r = await rows
      return r?.find((x) => x.group === group && x.kind === kind)?.name ?? null
    },
    get(name) {
      let p = objects.get(name)
      if (!p) {
        p = read(name).catch(() => null)
        objects.set(name, p)
        void p.then((o) => { if (o === null) objects.delete(name) })
      }
      return p
    },
  }
}
