import type { ReactNode } from 'react'

import { measuredLabels } from '@/utils/scrapeLabels'
import type { Link } from '../model'
import { navEntriesOf, type NavEntry, type NavEnv } from './valueNav'
import { chipsShown, consoleAllowed, labelChips, rowLinks, unfilledLinks, type ChipKind, type LabelChip, type LinkAccess, type LinkRow, type RowLink } from './dataLinks'
import { filterEntriesOf, variableEntriesOf, type FilterEntry, type RowFilterEnv, type VariableEntry, type VariableTarget } from './valueFilters'


// What a value's menu lists and how the keys move in it, worked out from the row alone (ValueMenu draws them).

/** What a row or a value gives the menu: the console chips the person may open and the data links they may follow. */
export interface ValueItems {
  // links whose address kept a name nothing filled: shown as text that cannot be pressed
  unfilled?: { title: string; name: string }[]
  chips: LabelChip[]
  links: RowLink[]
  // filters the row's labels can turn on or off, and variables they can set or put back (none where the view gives no environment for them)
  filters?: FilterEntry[]
  variables?: VariableEntry[]
  // where the value leads (Explore, a trace, Metrics): set only where the console's addresses are drawn
  nav?: NavEntry[]
  // opens the floating chat with a draft in its input: the last entry of a menu that has others, never a reason for a menu of its own
  ask?: () => void
}

export const NO_ITEMS: ValueItems = { chips: [], links: [] }

/** A function for a row's items: its row, its labels and the field's links. */
export type ItemsFor = (row: LinkRow, labels: Record<string, string>, links?: Link[]) => ValueItems

/** What a panel without the dashboard's environment (a preview, a picture) lists: nothing, read from nobody. */
export const NO_VALUE_LINKS: ItemsFor = () => NO_ITEMS

/** The chips in the order the menu lists them: the narrowest first. */
export const CHIP_ORDER: readonly ChipKind[] = ['Pod', 'Service', 'Node', 'Namespace']

export function orderChips(chips: LabelChip[]): LabelChip[] {
  const rank = (c: LabelChip) => CHIP_ORDER.indexOf(c.kind)
  return [...chips].sort((a, b) => rank(a) - rank(b))
}

export function itemCount(items: ValueItems): number {
  return items.chips.length + items.links.length + (items.unfilled?.length ?? 0) + (items.filters?.length ?? 0) + (items.variables?.length ?? 0) + (items.nav?.length ?? 0)
}

/** The items without the AI entry (a table row asks the AI from its own menu entry). */
export function withoutAsk(items: ValueItems): ValueItems {
  if (!items.ask) return items
  const rest = { ...items }
  delete rest.ask
  return rest
}

/** The one thing a stat tile opens without a menu: set only when the value has exactly one item. */
export function soleItem(items: ValueItems): { chip: LabelChip } | { link: RowLink } | null {
  if (itemCount(items) !== 1 || items.chips.length + items.links.length !== 1) return null
  return items.chips.length === 1 ? { chip: items.chips[0] } : { link: items.links[0] }
}

/** A row's items worked out from the row alone: the chips of its labels the person may open and the links written from it. Pure. */
export function valueItemsOf(args: {
  row: LinkRow
  labels: Record<string, string>
  links?: Link[]
  write: (text: string) => string
  writeAddress?: (text: string) => string
  cluster: string
  sameCluster: boolean
  access: LinkAccess
  severalClusters?: boolean
  filter?: RowFilterEnv
  variableTargets?: VariableTarget[]
  choose?: (name: string, values: string[]) => void
  nav?: NavEnv
  askAbout?: (labels: string, atMs?: number) => void
}): ValueItems {
  const { row, labels, links, write, writeAddress, cluster, sameCluster, access, filter, variableTargets, choose, nav, askAbout } = args
  // of several clusters, the console's drawers and addresses are those of `cluster` alone: a row of another (or of none it
  // can tell) gets no chip and no console address; `cluster` is the screen's own label, no filter for the store
  const several = args.severalClusters === true
  const here = sameCluster && (!several || labels.cluster === cluster)
  const linked = links?.length ? rowLinks(links, row, write, cluster, access, writeAddress) : []
  const shown = here || !several ? linked : linked.filter((l) => l.target.kind !== 'console')
  const unfilled = links?.length ? unfilledLinks(links, row, write, writeAddress) : []
  const chips = orderChips(chipsShown(labelChips(labels, here), cluster, access.has, access.grant))
  const own = several ? Object.fromEntries(Object.entries(labels).filter(([k]) => k !== 'cluster' && k !== 'exported_cluster')) : labels
  const filters = filter ? filterEntriesOf(own, filter) : []
  const variables = variableTargets?.length && choose ? variableEntriesOf(labels, variableTargets, choose) : []
  // the console's addresses follow the links' rule: the same cluster as the console, the module on, the Explore grant and no namespace limit
  const entries = nav && here && consoleAllowed(cluster, access) ? navEntriesOf(labels, row, nav, cluster) : []
  const at = row.valueTime === undefined ? NaN : Number(row.valueTime)
  const ask = askAbout ? () => askAbout(askLabelsOf(measuredLabels(labels)), Number.isFinite(at) ? at : undefined) : undefined
  return { chips, links: shown, ...(unfilled.length > 0 ? { unfilled } : {}), ...(filters.length > 0 ? { filters } : {}), ...(variables.length > 0 ? { variables } : {}), ...(entries.length > 0 ? { nav: entries } : {}), ...(ask ? { ask } : {}) }
}

/** The item a key moves the focus to: the index after `key` with `count` items and `current` focused (-1 when none), or null for a key the menu leaves alone. */
export function menuKeyTarget(key: string, count: number, current: number): number | null {
  if (count <= 0) return null
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/** The item that takes the focus when the menu opens: the first, or the last for a menu opened with ArrowUp; null with no item. */
export function startItem(start: 'first' | 'last', count: number): number | null {
  return count <= 0 ? null : start === 'last' ? count - 1 : 0
}

/** Whether a key closes the menu with the focus given back to its trigger (Escape, and Tab, which then moves on from the trigger); other keys leave it open. */
export function keyClosesToTrigger(key: string): boolean {
  return key === 'Escape' || key === 'Tab'
}

/** Whether a press at `target` is outside the menu: the trigger is not, its own click toggles the menu. */
export function pressIsOutside(target: Node, menu: { contains(n: Node): boolean } | null | undefined, trigger: { contains(n: Node): boolean } | null | undefined): boolean {
  return !(menu?.contains(target) || trigger?.contains(target))
}

/** Which item a trigger's key opens the menu on: Enter, Space and ArrowDown the first, ArrowUp the last; null for any other key. */
export function openKeyStart(key: string): 'first' | 'last' | null {
  if (key === 'Enter' || key === ' ' || key === 'ArrowDown') return 'first'
  if (key === 'ArrowUp') return 'last'
  return null
}

/** One more entry of a menu that is neither a chip nor a data link (a log line's trace, the copy of its address). */
export interface MenuEntry {
  key: string
  label: ReactNode
  testId: string
  title?: string
  ariaLabel?: string
  onSelect?: () => void
  href?: string
  newTab?: boolean
}

/** The names a question may take a label from: the label names of the raw answer's series that are also a shown, non-number column. A field a transformation made from a value (a number turned to text, a formatted time) is no label name, and a hidden column is not shown. */
export function askNamesOf(frames: readonly { labels: Record<string, string> }[], shown: readonly { label: string; numeric: boolean }[], labelColumns?: readonly string[]): Set<string> {
  // after transformations the frames come from tables and hold no labels: the result names the columns that were labels before them
  const raw = new Set(labelColumns ?? frames.flatMap((f) => Object.keys(f.labels)))
  return new Set(shown.filter((c) => !c.numeric && raw.has(c.label)).map((c) => c.label))
}

const ASK_LABELS_MAX = 8
const ASK_VALUE_MAX = 80

/** The labels of a row as `key=value, …` for a question to the AI: no values of the row, at most 8 labels of 80 characters each; '' when the row has none. */
export function askLabelsOf(labels: Record<string, string> | undefined, allowed?: ReadonlySet<string>): string {
  return Object.keys(labels ?? {})
    .filter((k) => !k.startsWith('__') && (labels?.[k] ?? '') !== '' && (!allowed || allowed.has(k)))
    .sort()
    .slice(0, ASK_LABELS_MAX)
    .map((k) => `${k}=${(labels?.[k] ?? '').slice(0, ASK_VALUE_MAX)}`)
    .join(', ')
}
