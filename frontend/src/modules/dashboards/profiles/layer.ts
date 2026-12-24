export type ProfilesState = 'reading' | 'failed' | 'empty' | 'ok'

export interface ProfilesLayerInput {
  applied: boolean
  cluster: string | null | undefined
  type: string
  typeName: string
  compare: boolean
  reading: boolean
  failed: boolean
  // the failed Run's status and the reason the screen shows
  failure?: { status?: number; reason: string }
  hasData: boolean
  hasTree: boolean
  cut: boolean
  functions: number
  top: string[]
  // the type list the screen opens on: its read failed (status and reason as the server gave them), or came back with none
  types?: { failed?: { status?: number; reason: string }; none?: boolean }
  // the notices the screen shows beside the choices: the range could not be read, a compare range could not be read
  rangeBad?: boolean
  compareBad?: boolean
  // what the compare compares: two ranges of one profile, or two values of one label over one range (the names the person picked)
  compareBy?: 'range' | 'value'
  compareValues?: { by: string; a: string; b: string }
  // the functions whose share grew most and shrank most from the first profile to the second: names, never a number
  changed?: { grew: string[]; shrank: string[] }
  // the split of the profile by a label: the state of its read and what the person picked
  split?: SplitLayer
}

export interface SplitLayer {
  by: string
  state: 'reading' | 'failed' | 'empty' | 'ok' | 'no_totals'
  failed?: { status?: number; reason: string }
  // how many values the list has, and the (at most two) values the person picked
  count: number
  // the store has more values than the list holds (the screen says "the largest N values")
  more?: boolean
  picked: string[]
}

/**
 * What the floating chat is told of the Profiles screen: names and states, never a number. A read in flight, a failed
 * one and an empty answer say so (the chat must not read an old table as this one), a cut answer says the table ranks
 * a trimmed tree, and the function count is the whole count, not the rows drawn.
 */
export function profilesLayer(i: ProfilesLayerInput): { source: 'base'; summary: string; data: Record<string, unknown> } {
  // the notices that stand beside the choices before and after a Run
  const t = i.types
  const notices = {
    ...(t?.failed ? { types_failed: t.failed } : {}),
    ...(t?.none ? { types_none: true } : {}),
    ...(i.rangeBad ? { range_bad: true } : {}),
    ...(i.compareBad ? { compare_range_bad: true } : {}),
  }
  const noticeText = [t?.failed ? 'the profile types could not be read' : t?.none ? 'no profile types' : '', i.rangeBad ? 'the time range could not be read' : '', i.compareBad ? 'the compare range could not be read' : ''].filter(Boolean).join(' · ')
  const split = i.split ? { split: { by: i.split.by, state: i.split.state, ...(i.split.state === 'failed' && i.split.failed ? { failed: i.split.failed } : {}), values: i.split.count, ...(i.split.more ? { more: true } : {}), ...(i.split.picked.length ? { picked: i.split.picked.slice(0, 2) } : {}) } } : {}
  const splitText = i.split ? ` · split by ${i.split.by}: ${i.split.state === 'failed' && i.split.failed ? `failed: ${i.split.failed.reason}` : i.split.state === 'no_totals' ? 'values only, no shares' : i.split.state}${i.split.more ? `; the largest ${i.split.count} values, the store has more` : ''}` : ''
  if (!i.applied) {
    // before a Run the screen shows the choices, and a note when the type list could not be read or is empty
    return {
      source: 'base',
      summary: `profiles · ${noticeText || 'not run yet'}${splitText}`,
      data: { screen: 'profiles', cluster: i.cluster, state: 'not_run', ...notices, ...split },
    }
  }
  const state: ProfilesState = i.failed ? 'failed' : i.reading ? 'reading' : i.hasData && !i.hasTree ? 'empty' : 'ok'
  const compared = i.compare && i.compareBy ? { compare_by: i.compareBy, ...(i.compareBy === 'value' && i.compareValues ? { compare_values: i.compareValues } : {}) } : {}
  const head = { screen: 'profiles', cluster: i.cluster, type: i.type, compare: i.compare, state, ...compared, ...(state === 'failed' && i.failure ? { failed: i.failure } : {}), ...notices, ...split }
  const tail = `${noticeText ? ` · ${noticeText}` : ''}${splitText}`
  if (state !== 'ok') return { source: 'base', summary: `profiles · ${i.typeName} · ${state}${state === 'failed' && i.failure ? `: ${i.failure.reason}` : ''}${tail}`, data: head }
  return {
    source: 'base',
    summary: `profiles · ${i.typeName} · ${i.functions} functions${i.cut ? ' · deepest levels cut' : ''}${tail}`,
    data: { ...head, cut: i.cut, top: i.top.slice(0, 5), ...(i.compare && i.changed ? { grew: i.changed.grew.slice(0, 5), shrank: i.changed.shrank.slice(0, 5) } : {}) },
  }
}
