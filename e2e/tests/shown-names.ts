// The names of the data a screen shows, and which of them a later text still holds: what a refusal must take down
// (ai-layers-every-screen.spec.ts). No browser.

const WORD = /[a-z0-9]+(?:[-.][a-z0-9]+)+/g

/** The hyphenated or dotted words of a text (a pod, a node, a workload, a namespace). */
export const wordsIn = (text: string): string[] => text.toLowerCase().match(WORD) ?? []

/**
 * The path of the read a stand-in's reason starts with (`[namespaces/shop-a/pods] e2e stand-in …`): the read's address,
 * not data. Only a bracket the stand-in wrote counts: one followed by ` e2e stand-in`, or by what is left of it where the
 * screen or a layer cut the text (at the end of the text, or before the quote, bracket or comma of the JSON or sentence it
 * stands in). A path has a `/`: a bracketed word of the data itself (`[shop-alpha]`), at the end of a text too, is a name.
 */
const STAND_IN = ' e2e stand-in'
const CUT = Array.from({ length: STAND_IN.length }, (_, i) => STAND_IN.slice(0, i + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const READ_PATHS = new RegExp(`\\[[A-Za-z0-9._-]*/[A-Za-z0-9._/-]*\\](?=${STAND_IN.replace('-', '\\-')}|(?:${CUT})?(?:…|\\.{3})?\\s*(?:$|["'}\\]\\\\,]))`, 'g')

// a time the console writes (2026-12-19, 2026-12-19T20:30:00Z), a decimal, an address or a version of digits alone
const isNumberOrTime = (word: string) => /^\d{4}-\d{2}-\d{2}/.test(word) || /^[\d.-]+$/.test(word)

/** The names of data in a text, less the words the console writes itself, the cluster's name, times and numbers. */
export function namesOf(text: string, cluster: string, consoleWords: ReadonlySet<string>): string[] {
  const own = new Set(cluster.toLowerCase().match(/[a-z0-9]+/g) ?? [])
  return [...new Set(wordsIn(text.replace(READ_PATHS, ' ')))]
    .filter((w) => w.length >= 7 && !isNumberOrTime(w) && !consoleWords.has(w) && !w.split(/[-.]/).every((p) => own.has(p)) && !/^e2e-/.test(w))
}

/** The names a later text still holds, read outside the paths of the reads its reasons name. */
export function namesHeld(names: readonly string[], text: string): string[] {
  const rest = text.toLowerCase().replace(READ_PATHS, ' ')
  return names.filter((n) => rest.includes(n))
}
