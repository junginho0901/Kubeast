// The names a link's address may hold, offered while it is typed: the dashboard's variables and the names a point, a row
// and the dashboard give (LINK_NAMES). Worked out from the text and the variable names alone; nothing is read.

import { LINK_NAMES, TABLE_LINK_NAMES } from '../../panels/dataLinks'

/** Whether an address names another cell of the row, which only a table row has. */
export const namesTableCells = (url: string): boolean => /\$\{__data\.fields/.test(url)

/** The `$` or `${` and the letters after it that end at the caret, or null where the caret is not in one. */
export function nameWordAt(text: string, caret: number): { start: number; prefix: string; braced: boolean } | null {
  const m = /\$(\{?)([\w.[\]"]*)$/.exec(text.slice(0, caret))
  return m ? { start: m.index, prefix: m[2], braced: m[1] === '{' } : null
}

/** The names that start with the prefix (case aside): the dashboard's variables first, then the built-in ones (the table's cells only for a table); at most 30. */
export function linkNameSuggestions(prefix: string, variableNames: readonly string[], table = false): string[] {
  const p = prefix.toLowerCase()
  const all = [...new Set([...variableNames, ...LINK_NAMES, ...(table ? TABLE_LINK_NAMES : [])])]
  return all.filter((n) => n.toLowerCase().startsWith(p)).slice(0, 30)
}

/** The text with the word before the caret (a `$` and what follows) replaced by `${name}`, and where the caret goes: before the `}` for a name that goes on after a dot. */
export function applyLinkName(text: string, caret: number, name: string): { text: string; caret: number } | null {
  const word = nameWordAt(text, caret)
  if (!word) return null
  // a `}` already standing after the caret closes the `${` being replaced
  const rest = word.braced && text.charAt(caret) === '}' ? text.slice(caret + 1) : text.slice(caret)
  const put = `\${${name}}`
  return { text: text.slice(0, word.start) + put + rest, caret: word.start + put.length - (name.endsWith('.') ? 1 : 0) }
}
