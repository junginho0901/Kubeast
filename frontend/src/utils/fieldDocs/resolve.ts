// Field descriptions of Kubernetes' built-in kinds, from public/field-docs (frontend/scripts/field-docs.mjs, made from
// the upstream OpenAPI document). They are fetched when a help is first asked for, never with the first screen, and
// nothing is shown when they cannot be read: no help text, no mark.

export interface DocsIndex {
  version: string
  kinds: Record<string, string>
}

// a field: [description, the type it refers to, '' | 'a' (a list of it) | 'm' (a map of it)]
export type DocField = [string, string?, string?]
export interface TypeDoc {
  d: string
  f: Record<string, DocField>
}

export interface DocsSource {
  index(): Promise<DocsIndex | null>
  pkg(name: string): Promise<Record<string, TypeDoc> | null>
}

export interface FieldDoc {
  text: string
  // the Kubernetes version of a built-in kind's text
  version?: string
  // the CustomResourceDefinition a custom resource's text comes from
  crd?: string
}

export function fetchSource(base: string = `${import.meta.env.BASE_URL}field-docs/`): DocsSource {
  const cache = new Map<string, Promise<unknown>>()
  const read = <T,>(file: string, ok: (v: unknown) => v is T): Promise<T | null> => {
    let p = cache.get(file) as Promise<T | null> | undefined
    if (!p) {
      p = fetch(`${base}${file}`, { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((v) => (ok(v) ? v : null))
        .catch(() => null)
      cache.set(file, p)
    }
    return p
  }
  const isObject = (v: unknown): v is Record<string, never> => !!v && typeof v === 'object' && !Array.isArray(v)
  return {
    index: () => read('index.json', (v): v is DocsIndex => isObject(v) && typeof (v as Record<string, unknown>).version === 'string' && isObject((v as Record<string, unknown>).kinds)),
    pkg: (name) => read(`${name}.json`, (v): v is Record<string, TypeDoc> => isObject(v)),
  }
}

let shared: DocsSource | undefined
export const defaultSource = (): DocsSource => (shared ??= fetchSource())

const split = (id: string): [string, string] => {
  const dot = id.lastIndexOf('.')
  return [id.slice(0, dot), id.slice(dot + 1)]
}

// describeField is the description of the field at `path` (keys only, a list's items and a map's keys left out by
// the caller's path or here) of a kind, or of the kind itself for an empty path; null where nothing is written.
export async function describeField(src: DocsSource, apiVersion: string, kind: string, path: string[]): Promise<FieldDoc | null> {
  const index = await src.index()
  let id: string | undefined = index?.kinds[`${apiVersion}/${kind}`]
  if (!index || !id) return null
  const typeOf = async (typeId: string): Promise<TypeDoc | null> => {
    const [pkg, name] = split(typeId)
    return (await src.pkg(pkg))?.[name] ?? null
  }
  let skipKey = false
  for (let i = 0; i < path.length; i++) {
    if (skipKey) {
      skipKey = false
      continue
    }
    const type = await typeOf(id)
    const field: DocField | undefined = type?.f[path[i]]
    if (!field) return null
    if (i === path.length - 1) return field[0] ? { text: field[0], version: index.version } : null
    if (!field[1]) return null
    id = field[1]
    skipKey = field[2] === 'm'
  }
  const type = await typeOf(id)
  return type?.d ? { text: type.d, version: index.version } : null
}
