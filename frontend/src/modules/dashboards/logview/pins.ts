// Pinned log filters: a value, or a whole label, kept so the filter list always shows it, with 0 lines when the lines read
// hold none. A set of pins is a saved view of the logs signal (dashboards-service) whose state is {"pins": [...]} and whose
// title says whether it is the person's own or shared with everyone who reads the cluster; a person keeps one of each per
// cluster. Pure parts here; the reads and writes take the saved views' client as an argument.

import type { LogSearchLine } from '@/services/api/types'
import { levelGroup, type LineLevel } from './levels'
import { isLevelGroup, valueOf, type Field } from './facets'

export interface Pin {
  field: Field
  // no value pins the label: its group is always shown
  value?: string
}

export type PinKind = 'mine' | 'shared'

export interface PinSet {
  id: string
  kind: PinKind
  pins: Pin[]
  // the caller's own set (only those are changed by the pin buttons)
  own: boolean
}

export const MAX_PINS = 50
export const PINS_STALE_MS = 60_000

export interface PinItem {
  id: string
  owner_user_id: string
  visibility: 'private' | 'shared'
  state: { pins?: Pin[] }
}

/** The sets of a list: the caller's own private one and the shared ones (the caller's first), as the service lists them. */
export function setsOf(items: PinItem[], me: string): { mine?: PinSet; shared: PinSet[] } {
  const out: { mine?: PinSet; shared: PinSet[] } = { shared: [] }
  for (const it of items) {
    const set: PinSet = { id: it.id, kind: it.visibility === 'shared' ? 'shared' : 'mine', pins: it.state?.pins ?? [], own: it.owner_user_id === me }
    if (it.visibility === 'private') { if (it.owner_user_id === me) out.mine = set } else out.shared.push(set)
  }
  return out
}

export interface PinnedValue {
  field: Field
  value: string
  count: number
  kind: PinKind
}

/** The pinned values to show on top, each with how many of the lines read carry it (0 when none), the person's own before the shared, no value twice. */
export function pinnedValues(sets: { mine?: PinSet; shared: PinSet[] }, lines: LogSearchLine[], levels: LineLevel[]): PinnedValue[] {
  const seen = new Set<string>()
  const out: PinnedValue[] = []
  // each pinned field is counted over the lines once, whatever the number of pins on it
  const counts = new Map<Field, Map<string, number>>()
  const countsOf = (field: Field) => {
    let c = counts.get(field)
    if (!c) {
      c = new Map()
      lines.forEach((l, i) => { const v = valueOf(l, levels[i] ?? 'other', field); if (v !== undefined) c!.set(v, (c!.get(v) ?? 0) + 1) })
      counts.set(field, c)
    }
    return c
  }
  const countOf = (field: Field, value: string) => (isLevelGroup(field, value) ? levels.filter((l) => levelGroup(l) === value).length : (countsOf(field).get(value) ?? 0))
  for (const set of [...(sets.mine ? [sets.mine] : []), ...sets.shared]) {
    for (const p of set.pins) {
      if (p.value === undefined) continue
      const key = `${p.field}\u0000${p.value}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ field: p.field, value: p.value, count: countOf(p.field, p.value), kind: set.kind })
    }
  }
  return out
}

/** The labels pinned whole: their group is shown even where the lines hold one value or none. */
export function pinnedLabels(sets: { mine?: PinSet; shared: PinSet[] }): Field[] {
  const out: Field[] = []
  for (const set of [...(sets.mine ? [sets.mine] : []), ...sets.shared]) for (const p of set.pins) if (p.value === undefined && !out.includes(p.field)) out.push(p.field)
  return out
}

/** Whether the pin buttons are given: the person may write the cluster's saved views, holds no namespace limit, and is known (a press before that would not find their own set and would make a second one). */
export const canWritePins = (permitted: boolean, namespaceLimited: boolean, userId: string) => permitted && !namespaceLimited && userId !== ''

export const samePin = (a: Pin, b: Pin) => a.field === b.field && (a.value ?? null) === (b.value ?? null)

/** The pins of a set after pinning or unpinning one; null when it would pass MAX_PINS. */
export function withPin(pins: Pin[], pin: Pin, on: boolean): Pin[] | null {
  const rest = pins.filter((p) => !samePin(p, pin))
  if (!on) return rest
  return rest.length + 1 > MAX_PINS ? null : [...rest, pin]
}

export const pinTitle = (kind: PinKind) => `log-pins:${kind === 'shared' ? 'shared' : 'private'}`

interface PinsApi {
  pinsList: (cluster: string, signal?: AbortSignal) => Promise<{ items: PinItem[] }>
  create: (body: { cluster: string; signal: string; title: string; visibility: 'private' | 'shared'; state: unknown }) => Promise<unknown>
  update: (id: string, body: { state: unknown }) => Promise<unknown>
  remove: (id: string) => Promise<void>
}

export type PinWrite = { ok: true } | { ok: false; reason: string; full?: boolean }

/** One press on a pin button: the sets are read again, the pin added or taken off, and the set written (made when there was none, removed when it is empty). The later of two presses at once wins. */
export async function writePin(api: PinsApi, cluster: string, me: string, kind: PinKind, pin: Pin, on: boolean): Promise<PinWrite> {
  try {
    const { items } = await api.pinsList(cluster)
    const own = items.find((it) => it.owner_user_id === me && it.visibility === (kind === 'shared' ? 'shared' : 'private'))
    const next = withPin(own?.state?.pins ?? [], pin, on)
    if (next === null) return { ok: false, reason: '', full: true }
    if (!own) {
      if (next.length > 0) await api.create({ cluster, signal: 'logs', title: pinTitle(kind), visibility: kind === 'shared' ? 'shared' : 'private', state: { pins: next } })
    } else if (next.length === 0) await api.remove(own.id)
    else await api.update(own.id, { state: { pins: next } })
    return { ok: true }
  } catch (err) {
    const e = err as { response?: { data?: { detail?: string } }; message?: string }
    return { ok: false, reason: e?.response?.data?.detail ?? e?.message ?? String(err) }
  }
}
