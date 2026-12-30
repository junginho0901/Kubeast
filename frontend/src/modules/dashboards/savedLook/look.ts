// The text of one baseline file: each document's look, a variant written as its difference from the document it was
// made from.

import type { Panel } from '../model'
import { lookOf, type Draw } from './render'

export interface LookDoc {
  name: string
  panel: Panel
  draw?: Draw
  // the earlier document of the same file this one is written against
  against?: string
}

// a place in a panel and the value written there; no value takes the key out
export type Change = [string[]] | [string[], unknown]

/** A document as documents.json keeps it: its panel whole, or what differs from the document it is written against. */
export type KeptDoc = ({ name: string; panel: Panel } | { name: string; against: string; changes: Change[] }) & { draw?: Draw }

const isBag = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function changesOf(from: unknown, to: unknown, path: string[], out: Change[]): Change[] {
  if (isBag(from) && isBag(to)) {
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      if (to[key] === undefined) { if (from[key] !== undefined) out.push([[...path, key]]) }
      else changesOf(from[key], to[key], [...path, key], out)
    }
  } else if (JSON.stringify(from) !== JSON.stringify(to)) out.push([path, to])
  return out
}

export function keep(docs: LookDoc[]): KeptDoc[] {
  const panels = new Map(docs.map((d) => [d.name, d.panel]))
  return docs.map((d) => ({ ...(d.against ? { name: d.name, against: d.against, changes: changesOf(panels.get(d.against), d.panel, [], []) } : { name: d.name, panel: d.panel }), ...(d.draw ? { draw: d.draw } : {}) }))
}

export function unkeep(kept: KeptDoc[]): LookDoc[] {
  const panels = new Map<string, Panel>()
  return kept.map((k) => {
    if ('panel' in k) {
      panels.set(k.name, k.panel)
      return k
    }
    const panel = structuredClone(panels.get(k.against)!) as unknown as Record<string, unknown>
    for (const change of k.changes) {
      const [path] = change
      let at = panel
      for (const key of path.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>
      if (change.length === 1) delete at[path[path.length - 1]]
      else at[path[path.length - 1]] = structuredClone(change[1])
    }
    return { name: k.name, against: k.against, panel: panel as unknown as Panel, ...(k.draw ? { draw: k.draw } : {}) }
  })
}

/** `kept` with the documents of `made` that are new by name, as documents.json keeps them. A document already kept is
 * never changed: one made differently under the same name is refused, so that a saved look is not drawn from something
 * else without saying. */
export function addDocuments(kept: Record<string, KeptDoc[]>, made: Record<string, LookDoc[]>): Record<string, KeptDoc[]> {
  const out: Record<string, KeptDoc[]> = Object.fromEntries(Object.entries(kept).map(([file, docs]) => [file, [...docs]]))
  const whole = (d: LookDoc) => JSON.stringify([d.panel, d.draw ?? null])
  for (const [file, docs] of Object.entries(made)) {
    const have = new Map(unkeep(kept[file] ?? []).map((d) => [d.name, whole(d)]))
    const written = keep(docs)
    for (const [i, doc] of docs.entries()) {
      const old = have.get(doc.name)
      if (old === undefined) (out[file] ??= []).push(written[i])
      else if (old !== whole(doc)) throw new Error(`${file}: "${doc.name}" is kept differently; a kept document is not changed`)
    }
  }
  return out
}

/** documents.json: one document a line, so a diff of it shows the documents that changed. */
export function documentsText(all: Record<string, KeptDoc[]>): string {
  const files = Object.entries(all).map(([file, docs]) => `${JSON.stringify(file)}: [\n${docs.map((d) => JSON.stringify(d)).join(',\n')}\n]`)
  return `{\n${files.join(',\n')}\n}\n`
}

/** The lines taken out of and put into `from` to get `to` (Myers), with the line of `from` each run starts at. */
export function diffLines(from: string[], to: string[]): string[] {
  let start = 0
  while (start < from.length && start < to.length && from[start] === to[start]) start++
  let end = 0
  while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++
  const a = from.slice(start, from.length - end)
  const b = to.slice(start, to.length - end)
  const trace: Map<number, number>[] = []
  let v = new Map<number, number>([[1, 0]])
  let found = -1
  for (let d = 0; found < 0 && d <= a.length + b.length; d++) {
    trace.push(v)
    const next = new Map(v)
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (next.get(k - 1) ?? -1) < (next.get(k + 1) ?? -1)) ? next.get(k + 1) ?? 0 : (next.get(k - 1) ?? 0) + 1
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++
      next.set(k, x)
      if (x >= a.length && x - k >= b.length) { found = d; break }
    }
    v = next
  }
  const edits: { at: number; line: string }[] = []
  let x = a.length
  let y = b.length
  for (let d = found; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    const down = k === -d || (k !== d && (prev.get(k - 1) ?? -1) < (prev.get(k + 1) ?? -1))
    const pk = down ? k + 1 : k - 1
    const px = prev.get(pk) ?? 0
    const py = px - pk
    if (down) edits.push({ at: px, line: `+ ${b[py]}` })
    else edits.push({ at: px, line: `- ${a[px]}` })
    x = px
    y = py
  }
  edits.reverse()
  const out: string[] = []
  let last = -2
  for (const e of edits) {
    if (e.at > last + 1) out.push(`@@ ${start + e.at + 1}`)
    out.push(e.line)
    last = e.at
  }
  return out
}

/** The text of a set of documents, and the names of the variants that draw exactly what their base draws. */
export async function textOf(docs: LookDoc[]): Promise<{ text: string; unchanged: string[] }> {
  const unchanged: string[] = []
  const full = new Map<string, string[]>()
  const out: string[] = []
  for (const doc of docs) {
    const lines = (await lookOf(doc.panel, doc.draw)).split('\n')
    if (!doc.against) {
      full.set(doc.name, lines)
      out.push(`### ${doc.name}`, ...lines)
      continue
    }
    const diff = diffLines(full.get(doc.against)!, lines)
    if (diff.length === 0) unchanged.push(doc.name)
    out.push(`### ${doc.name} (against ${doc.against})`, ...diff)
  }
  return { text: shortClasses(out).join('\n') + '\n', unchanged }
}

// a class list is most of the text of a drawing and the same few are written over and over: each long one is written once,
// at the end of the file, under a name made from its letters (so a changed class shows as a changed name and its list)
function shortClasses(lines: string[]): string[] {
  const names = new Map<string, string>()
  const short = lines.map((l) => l.replace(/ class="([^"]{24,})"/g, (_, list: string) => {
    let h = 2166136261
    for (let i = 0; i < list.length; i++) h = Math.imul(h ^ list.charCodeAt(i), 16777619)
    const name = `@${(h >>> 0).toString(16).padStart(8, '0')}`
    names.set(name, list)
    return ` class="${name}"`
  }))
  return [...short, '### classes', ...[...names.keys()].sort().map((n) => `${n} ${names.get(n)}`)]
}
