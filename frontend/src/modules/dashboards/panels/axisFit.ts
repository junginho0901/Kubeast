// Sizes the drawn text of a chart's axis from what the labels hold and the room the panel has, so each draws the same way
// whatever it is given: pure numbers, no measuring of the page.

const CHAR_PX = 7
const LABEL_PAD_PX = 8

/** The width of a row-name column in characters: the longest label shown, held between `min` and `max` (the rest is cut at the end). */
export function axisChars(labels: string[], min = 2, max = 18): number {
  let longest = 0
  for (const l of labels) longest = Math.max(longest, [...l].length)
  return Math.min(max, Math.max(min, longest))
}

/** The pixels a label of this text takes at the axis' type size. */
export function labelPx(text: string): number {
  return [...text].length * CHAR_PX + LABEL_PAD_PX
}

/** Every how-manyth label fits its slot: 1 when the slot is as wide as the label (or the width is not known yet). */
export function labelStride(widestLabelPx: number, slotPx: number): number {
  if (!(slotPx > 0) || !(widestLabelPx > 0)) return 1
  return Math.max(1, Math.ceil(widestLabelPx / slotPx))
}

/** Moment labels (`YYYY-MM-DD HH:MM:SS`) without what they all share: the date when it is one day, else the year. */
export function shortTimeLabels(labels: string[]): string[] {
  const parts = labels.map((l) => /^(\d{4})-(\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(l))
  if (labels.length === 0 || parts.some((p) => p === null)) return labels
  const rows = parts as RegExpExecArray[]
  const oneDay = rows.every((p) => p[1] === rows[0][1] && p[2] === rows[0][2])
  return rows.map((p) => (oneDay ? p[3] : `${p[2]} ${p[3].slice(0, 5)}`))
}

// a row's text is one line of text-xs (16 px) and its ⋯ button's box (24 px, -my-1) is 16 px of the row's height, so a row is never under 16
const ROW_MIN_PX = 16
const ROW_MAX_PX = 20

/** The least height a row of a rows list may take so that `rows` rows with `gap` between them fit `availablePx`, held between 16 and 20; 20 when the room is not known. */
export function rowMinPx(availablePx: number | undefined, rows: number, gap = 4): number {
  if (availablePx === undefined || !(availablePx > 0) || rows < 1) return ROW_MAX_PX
  const each = Math.floor((availablePx - gap * (rows - 1)) / rows)
  return Math.min(ROW_MAX_PX, Math.max(ROW_MIN_PX, each))
}

/** How many px the rows list is taller than its room (0 when it fits): `rows` rows at `rowMinPx(room, rows)` with `gap` between them, in a room of `roomPx` (the list's content height, its padding already taken). */
export function rowsOverflowPx(roomPx: number, rows: number, gap = 4): number {
  return Math.max(0, rows * rowMinPx(roomPx, rows, gap) + gap * (rows - 1) - roomPx)
}
