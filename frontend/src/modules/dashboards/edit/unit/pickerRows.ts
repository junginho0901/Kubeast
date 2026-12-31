// The rows of the unit list: with nothing typed, the suggested unit, the ones the dashboard already writes and a row
// a group, which opens that group's units; with words typed, every unit that holds them.

import { PREFIXES } from '@/utils/valueFormat'

import type { PickerItem } from '../pickerList'
import { groupedUnits, searchUnits, unitExample, unitInfo, UNITS, type UnitInfo } from './units'

const GROUP = 'group:'
export const BACK = 'back:'

export const openedGroup = (value: string): string | null => (value === BACK ? '' : value.startsWith(GROUP) ? value.slice(GROUP.length) : null)

const row = (u: UnitInfo, group?: string): PickerItem => ({ value: u.id, label: u.label, code: u.id, aside: unitExample(u), group })

export function unitRows({ query, group, auto, reason, used, back }: {
  query: string
  group: string
  auto?: string
  // why the suggested unit is suggested
  reason: string
  used: readonly string[]
  back: string
}): PickerItem[] {
  if (query.trim()) return searchUnits(query).map((u) => row(u))
  if (group) return [{ value: BACK, label: back }, ...UNITS.filter((u) => u.category === group).map((u) => row(u, group))]
  const suggested = auto ? unitInfo(auto) : undefined
  return [
    ...(suggested ? [{ ...row(suggested, 'auto'), detail: reason, recommended: true }] : []),
    ...used.flatMap((id) => (id === suggested?.id ? [] : [unitInfo(id)])).flatMap((u) => (u ? [row(u, 'used')] : [])),
    ...groupedUnits(UNITS).map((g): PickerItem => ({ value: `${GROUP}${g.category}`, label: g.category, aside: String(g.units.length), group: 'all' })),
  ]
}

/** Whether the typed words are a unit written by hand: one of the ways with a prefix, or words no unit holds. */
export function isOwnUnit(text: string): boolean {
  return PREFIXES.some((p) => text.startsWith(p) && text.length > p.length) || searchUnits(text).length === 0
}
