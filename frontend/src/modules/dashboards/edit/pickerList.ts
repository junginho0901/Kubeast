export interface PickerItem {
  value: string
  label: string
  // dimmed words after the label (a metric's type), and a longer line under it (its help)
  hint?: string
  detail?: string
  // an id in small type after the label, and words at the row's right end
  code?: string
  aside?: string
  group?: string
  // a recommended item shows its reason as `detail` and goes first
  recommended?: boolean
}

// The most rows drawn at once: a list of thousands of metric names shows its first rows and says the search narrows it.
export const PICKER_ROWS = 100

/** The items whose label, hint or value hold every word typed (any case), the ones that begin with the first word first. */
export function filterPickerItems(items: PickerItem[], query: string): PickerItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return items
  const scored: { item: PickerItem; rank: number; at: number }[] = []
  items.forEach((item, at) => {
    const hay = `${item.label} ${item.value} ${item.hint ?? ''}`.toLowerCase()
    if (!words.every((w) => hay.includes(w))) return
    const first = item.label.toLowerCase()
    scored.push({ item, rank: first === words[0] ? 0 : first.startsWith(words[0]) ? 1 : 2, at })
  })
  return scored.sort((a, b) => a.rank - b.rank || a.at - b.at).map((s) => s.item)
}

/** Where the highlight goes for a key in a list of `count`: the arrows wrap, Home and End go to the ends. */
export function pickerMove(active: number, count: number, key: string): number {
  if (count <= 0) return 0
  if (key === 'ArrowDown') return (active + 1) % count
  if (key === 'ArrowUp') return (active - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return active
}

/** Brings the list's row with this id into view, after a key moved the highlight to it (its DOM focus stays in the box). */
export const showOption = (id: string): void => { if (typeof document !== 'undefined') document.getElementById?.(id)?.scrollIntoView?.({ block: 'nearest' }) }
