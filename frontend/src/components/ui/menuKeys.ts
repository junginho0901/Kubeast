/** The item a key moves to in a menu (W3C APG Menu): arrows wrap, Home and End jump. null when the key moves nothing. */
export function menuStep(key: string, at: number, count: number): number | null {
  if (count === 0) return null
  if (key === 'ArrowDown') return at < 0 ? 0 : (at + 1) % count
  if (key === 'ArrowUp') return at < 0 ? count - 1 : (at - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/** The next item whose words start with what was typed; a single letter moves on from the current item. */
export function menuTypeahead(typed: string, words: string[], at: number): number | null {
  const want = typed.toLowerCase()
  const from = typed.length === 1 ? at + 1 : Math.max(at, 0)
  for (let i = 0; i < words.length; i++) {
    const n = (from + i) % words.length
    if (words[n].trim().toLowerCase().startsWith(want)) return n
  }
  return null
}
