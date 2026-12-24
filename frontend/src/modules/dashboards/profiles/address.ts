import { labelPairs } from './model'

const MAX = 200

/** The service and pod a link to the screen names (`?service=`, `?pod=`): the first value of each, as the fields take it. */
export function addressFilter(params: Pick<URLSearchParams, 'get'>): { service: string; pod: string } {
  const take = (key: string) => (params.get(key) ?? '').trim().slice(0, MAX)
  return { service: take('service'), pod: take('pod') }
}

/** What the Profiles screen keeps in its address, so a link or a reload opens the same choices (nothing is read until Run). */
export interface ProfilesAddress {
  source: string
  type: string
  service: string
  pod: string
  labels: string[]
  view: 'table' | 'flame' | 'both'
  valueMode: 'self' | 'total'
  inverted: boolean
  grouped: boolean
  search: string
  compare: boolean
  bFrom: string
  bTo: string
  // the label the profile is split by, and the two of its values picked to compare (nothing is read until they are pressed)
  splitBy: string
  valueA: string
  valueB: string
}

export const PROFILES_ADDRESS_KEYS = ['psrc', 'ptype', 'service', 'pod', 'plabel', 'pview', 'pval', 'pinv', 'pgrp', 'pq', 'pcmp', 'pbfrom', 'pbto', 'pby', 'pa', 'pb'] as const

const MAX_LABELS = 10

/** The screen's choices an address names; anything it does not name, or names wrongly, is the screen's own default. */
export function readProfilesAddress(params: Pick<URLSearchParams, 'get' | 'getAll'>): ProfilesAddress {
  const take = (key: string) => (params.get(key) ?? '').trim().slice(0, MAX)
  const view = params.get('pview')
  const bFrom = take('pbfrom')
  const bTo = take('pbto')
  return {
    source: take('psrc'),
    type: take('ptype'),
    ...addressFilter(params),
    // split as the label box splits (commas and new lines), so a read label is one a Run would send
    labels: labelPairs(params.getAll('plabel').map((l) => l.slice(0, MAX)).join('\n')).ok.filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=./.test(l)).slice(0, MAX_LABELS),
    view: view === 'table' || view === 'flame' ? view : 'both',
    valueMode: params.get('pval') === 'self' ? 'self' : 'total',
    inverted: params.get('pinv') === '1',
    grouped: params.get('pgrp') === '1',
    search: take('pq'),
    // a comparison without its second range would only fail at Run
    compare: params.get('pcmp') === '1' && !!bFrom && !!bTo,
    bFrom,
    bTo,
    ...splitOf(params),
  }
}

/** The label to split by (a label name) and, with it, the two values picked; values with no label are left out. */
function splitOf(params: Pick<URLSearchParams, 'get'>): { splitBy: string; valueA: string; valueB: string } {
  const by = (params.get('pby') ?? '').trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(by)) return { splitBy: '', valueA: '', valueB: '' }
  const a = (params.get('pa') ?? '').slice(0, MAX)
  const b = (params.get('pb') ?? '').slice(0, MAX)
  // two different values or none: one value is no pair
  return a && b && a !== b ? { splitBy: by, valueA: a, valueB: b } : { splitBy: by, valueA: '', valueB: '' }
}

/** The address with the screen's choices put in it: the ones that are the default are left out, other parameters (`from`, `to`, `tz`) stay. */
export function writeProfilesAddress(current: Pick<URLSearchParams, 'toString'>, state: ProfilesAddress): URLSearchParams {
  const next = new URLSearchParams(current.toString())
  for (const key of PROFILES_ADDRESS_KEYS) next.delete(key)
  const put = (key: string, value: string) => { if (value) next.set(key, value.slice(0, MAX)) }
  put('psrc', state.source)
  put('ptype', state.type)
  put('service', state.service.trim())
  put('pod', state.pod.trim())
  for (const l of state.labels.slice(0, MAX_LABELS)) next.append('plabel', l)
  if (state.view !== 'both') next.set('pview', state.view)
  if (state.valueMode === 'self') next.set('pval', 'self')
  if (state.inverted) next.set('pinv', '1')
  if (state.grouped) next.set('pgrp', '1')
  put('pq', state.search)
  if (state.compare && state.bFrom && state.bTo) {
    next.set('pcmp', '1')
    put('pbfrom', state.bFrom)
    put('pbto', state.bTo)
  }
  if (state.splitBy) {
    next.set('pby', state.splitBy.slice(0, MAX))
    if (state.valueA && state.valueB && state.valueA !== state.valueB) {
      next.set('pa', state.valueA.slice(0, MAX))
      next.set('pb', state.valueB.slice(0, MAX))
    }
  }
  return next
}
