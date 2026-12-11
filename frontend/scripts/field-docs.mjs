#!/usr/bin/env node
// Writes the field descriptions of Kubernetes' built-in kinds from the upstream OpenAPI document (Apache-2.0)
// into frontend/public/field-docs/: index.json (the kinds and the Kubernetes version) and one file per definition
// package. The console fetches them when a field's help is first asked for, so the first screen carries none of them.
//
//   node scripts/field-docs.mjs --swagger <swagger.json> --version 1.37 [--out <dir>]
//
// The document is the OpenAPI v2 document of a Kubernetes API server of that release, run with its default API set
// and nothing added (kubectl get --raw /openapi/v2; 1.37: a kind node of v1.37.0, sha256 9185521202161502270b45ed3828ba577690953bdddfb743a172a48b4e651ed0).
// Only the four upstream packages are kept: a custom resource installed in that cluster is left out, also one of a *.k8s.io group.
// Only descriptions and the type each field refers to are kept.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const UPSTREAM = ['io.k8s.api.', 'io.k8s.apimachinery.', 'io.k8s.apiextensions-apiserver.', 'io.k8s.kube-aggregator.']

const HERE = dirname(fileURLToPath(import.meta.url))

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--swagger') out.swagger = argv[++i]
    else if (a === '--version') out.version = argv[++i]
    else if (a === '--out') out.out = argv[++i]
    else throw new Error(`unknown argument ${a}`)
  }
  if (!out.swagger || !out.version) throw new Error('usage: field-docs.mjs --swagger <file> --version <x.y> [--out <dir>]')
  out.out ??= join(HERE, '..', 'public', 'field-docs')
  return out
}

const refOf = (s) => (typeof s?.$ref === 'string' ? s.$ref.replace('#/definitions/', '') : s?.allOf?.[0]?.$ref?.replace('#/definitions/', ''))

// a field: [description, referred type, '' | 'a' (a list of it) | 'm' (a map of it)]
function field(p) {
  let ref = refOf(p)
  let kind = ''
  if (!ref && p.type === 'array' && p.items) { ref = refOf(p.items); kind = 'a' }
  if (!ref && p.additionalProperties && typeof p.additionalProperties === 'object') { ref = refOf(p.additionalProperties); kind = 'm' }
  const entry = [(p.description ?? '').trim(), ref ?? '', ref ? kind : '']
  while (entry.length > 1 && entry[entry.length - 1] === '') entry.pop()
  return entry
}

export function build(swagger, version) {
  const defs = swagger.definitions
  const packages = new Map()
  const kinds = {}
  for (const [id, def] of Object.entries(defs)) {
    if (!UPSTREAM.some((u) => id.startsWith(u))) continue
    const dot = id.lastIndexOf('.')
    const pkg = id.slice(0, dot)
    const name = id.slice(dot + 1)
    const f = {}
    for (const [k, p] of Object.entries(def.properties ?? {})) {
      const e = field(p)
      if (e[0] || e[1]) f[k] = e
    }
    if (!def.description && Object.keys(f).length === 0) continue
    if (!packages.has(pkg)) packages.set(pkg, {})
    packages.get(pkg)[name] = { d: (def.description ?? '').trim(), f }
    for (const g of def['x-kubernetes-group-version-kind'] ?? []) {
      kinds[`${g.group ? `${g.group}/` : ''}${g.version}/${g.kind}`] = id
    }
  }
  return { index: { version, kinds: Object.fromEntries(Object.entries(kinds).sort()) }, packages }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = args(process.argv.slice(2))
  const { index, packages } = build(JSON.parse(readFileSync(a.swagger, 'utf8')), a.version)
  mkdirSync(a.out, { recursive: true })
  writeFileSync(join(a.out, 'index.json'), JSON.stringify(index) + '\n')
  for (const [pkg, types] of [...packages].sort()) writeFileSync(join(a.out, `${pkg}.json`), JSON.stringify(types) + '\n')
  console.log(`field-docs: ${Object.keys(index.kinds).length} kinds, ${packages.size} packages -> ${a.out}`)
}
