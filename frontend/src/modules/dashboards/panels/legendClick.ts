// What a click on a time series legend does to the series shown: the state table the legend's buttons use. Pure: it
// reads nothing and draws nothing; the panel turns the choice into the hidden indexes uPlot's setSeries takes, and keeps
// it nowhere. A choice is held by series identity (name and labels), not by place, so a refreshed answer that drops or
// adds series keeps the series the person chose.

/** Series from this count on get a search box above the legend. */
export const LEGEND_SEARCH_FROM = 9

/**
 * The person's choice. `only`: just these series are shown (a click on a name), the others, new ones too, stay hidden;
 * else `off` are the series hidden one by one (Ctrl or Cmd, a colour mark).
 */
export interface LegendPick {
  only: ReadonlySet<string> | null
  off: ReadonlySet<string>
}

export const ALL_SHOWN: LegendPick = { only: null, off: new Set() }

/** A series' identity: its name and labels; a second series with the same identity gets the next number. */
export function seriesKeys(series: ReadonlyArray<{ name: string; labels?: Record<string, string> }>): string[] {
  const seen = new Map<string, number>()
  return series.map((s) => {
    const labels = s.labels ? Object.keys(s.labels).sort().map((k) => [k, s.labels?.[k]]) : []
    const base = JSON.stringify([s.name, labels])
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n === 0 ? base : `${base}#${n}`
  })
}

const shown = (pick: LegendPick, key: string) => (pick.only ? pick.only.has(key) : !pick.off.has(key))

/**
 * What is drawn of a choice: while none of the series chosen to be shown is in the answer now (they dropped out, or an
 * instance label changed), every series is drawn and not an empty plot; the choice itself stays, so it applies again
 * when they come back.
 */
function drawn(pick: LegendPick, keys: readonly string[]): LegendPick {
  const only = pick.only
  return only && only.size > 0 && !keys.some((k) => only.has(k)) ? ALL_SHOWN : pick
}

/** The indexes of the series that are hidden now. */
export function hiddenOf(pick: LegendPick, keys: readonly string[]): Set<number> {
  const seen = drawn(pick, keys)
  const out = new Set<number>()
  keys.forEach((k, i) => { if (!shown(seen, k)) out.add(i) })
  return out
}

/**
 * A click on a colour mark, or on a name with Ctrl or Cmd: that series shown or hidden, no other. Whether all are shown
 * again is judged on the legend's own rows (`inLegend`), as a name click does, and then every series is drawn again.
 */
export function legendToggle(was: LegendPick, keys: readonly string[], index: number, inLegend?: ReadonlySet<string>): LegendPick {
  const pick = drawn(was, keys)
  const key = keys[index]
  if (key === undefined) return was
  if (pick.only) {
    const only = new Set(pick.only)
    if (only.has(key)) only.delete(key)
    else only.add(key)
    return keys.every((k) => only.has(k) || (inLegend !== undefined && !inLegend.has(k))) ? ALL_SHOWN : { only, off: pick.off }
  }
  const off = new Set(pick.off)
  if (off.has(key)) off.delete(key)
  else off.add(key)
  return { only: null, off }
}

/**
 * A click on a series name. Alone: with that series the only one shown (of those drawn now) it brings all back, else it
 * keeps that one alone, every other series hidden, those an override left out of the legend (`inLegend` names the rest) too.
 * Whether all are shown again is judged on the legend's own rows. With Ctrl or Cmd (multi): it shows or hides that series and no other.
 */
export function legendNameClick(was: LegendPick, keys: readonly string[], index: number, multi: boolean, inLegend?: ReadonlySet<string>): LegendPick {
  if (multi) return legendToggle(was, keys, index, inLegend)
  const pick = drawn(was, keys)
  const key = keys[index]
  if (key === undefined) return was
  const visible = keys.filter((k) => shown(pick, k) && (!inLegend || inLegend.has(k)))
  if (visible.length === 1 && visible[0] === key) return ALL_SHOWN
  return { only: new Set([key]), off: new Set() }
}

/** The "N / M" of the search box: the rows that are shown on the plot and match the search, of all the series. */
export function legendCount(hidden: ReadonlySet<number>, matches: readonly number[], total: number): { n: number; of: number } {
  return { n: matches.filter((i) => !hidden.has(i)).length, of: total }
}

/** What the floating chat is told of the legend: how many series are shown of all, never a name or a value. */
export function legendVisibleTold(hidden: ReadonlySet<number>, total: number): { shown: number; of: number } | undefined {
  let gone = 0
  for (const i of hidden) if (i >= 0 && i < total) gone++
  return gone === 0 ? undefined : { shown: total - gone, of: total }
}

/** Whether a click on Invert would change anything: some series of the legend's own rows is hidden (else the plot would be left empty). */
export function canInvert(was: LegendPick, keys: readonly string[], inLegend: ReadonlySet<string>): boolean {
  const pick = drawn(was, keys)
  return keys.some((k) => inLegend.has(k) && !shown(pick, k))
}

/**
 * A click on Invert: the legend's own rows (`inLegend`, those an override hid from the drawing or the legend are not in it) that are shown get
 * hidden and the hidden ones shown, whatever the search box says. A series outside `inLegend` keeps the state it has. With every row shown it
 * changes nothing (it would draw nothing).
 */
export function legendInvert(was: LegendPick, keys: readonly string[], inLegend: ReadonlySet<string>): LegendPick {
  if (!canInvert(was, keys, inLegend)) return was
  const pick = drawn(was, keys)
  const off = new Set<string>()
  for (const k of keys) {
    const on = shown(pick, k)
    if (inLegend.has(k) ? on : !on) off.add(k)
  }
  return { only: null, off }
}

/** How the legend is ordered, for the floating chat: the column (its calculation's name, or "name") and the direction, never a value. */
export function legendSortedTold(sort: { key: 'name' | number; desc: boolean } | null | undefined, calcs: readonly string[]): string | undefined {
  if (!sort) return undefined
  const column = sort.key === 'name' ? 'name' : calcs[sort.key]
  return column === undefined ? undefined : `${column} ${sort.desc ? 'desc' : 'asc'}`
}
