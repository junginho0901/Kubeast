/**
 * Whether a text answers what a person typed to find it: the typed text as it stands inside the text (any case), or else
 * every word of it (split at blanks) somewhere in the text, in any order. A typed text of no word matches everything.
 */
export function wordMatch(text: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (q === '') return true
  const t = text.toLowerCase()
  if (t.includes(q)) return true
  const words = q.split(/\s+/).filter(Boolean)
  return words.length > 1 && words.every((w) => t.includes(w))
}
