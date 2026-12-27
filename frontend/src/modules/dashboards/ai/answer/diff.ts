// The words one query adds to and takes from another. Past half of the words changed it is another query, and saying
// so reads better than a line of struck and inserted pieces.

export interface DiffPiece {
  op: 'same' | 'add' | 'del'
  text: string
}

export type QueryDiffResult = { kind: 'same' } | { kind: 'new' } | { kind: 'changed'; pieces: DiffPiece[] }

// a string, a word or number (dots and colons included), a two-character operator, spaces, or one character
const TOKEN = /"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`[^`]*`?|[\p{L}\p{N}_$.:]+|=~|!~|!=|==|>=|<=|\|=|\|~|&&|\|\||\s+|./gsu
const STRUCTURE = /^(?:\s+|[(){}[\],])$/
// past this many tokens on either side (after the equal ends are cut) the table is not worth its memory
const TABLE_MAX = 3000

const tokens = (s: string): string[] => s.match(TOKEN) ?? []

export function diffQuery(before: string, after: string): QueryDiffResult {
  const a = tokens(before)
  const b = tokens(after)
  const space = (t: string) => /^\s+$/.test(t)
  const x = a.filter((t) => !space(t))
  const y = b.filter((t) => !space(t))
  if (x.length === y.length && x.every((t, i) => t === y[i])) return { kind: 'same' }
  if (x.length === 0 || y.length === 0) return { kind: 'new' }

  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  if (am.length > TABLE_MAX || bm.length > TABLE_MAX) return { kind: 'new' }

  // the longest common subsequence of the middles
  const n = am.length
  const m = bm.length
  const table = new Uint16Array((n + 1) * (m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * (m + 1) + j] = am[i] === bm[j] ? table[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(table[(i + 1) * (m + 1) + j], table[i * (m + 1) + j + 1])
    }
  }
  const raw: DiffPiece[] = a.slice(0, head).map((text) => ({ op: 'same', text }))
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) {
      raw.push({ op: 'same', text: am[i] })
      i++
      j++
    } else if (j >= m || (i < n && table[(i + 1) * (m + 1) + j] >= table[i * (m + 1) + j + 1])) raw.push({ op: 'del', text: am[i++] })
    else raw.push({ op: 'add', text: bm[j++] })
  }
  for (const text of a.slice(a.length - tail)) raw.push({ op: 'same', text })

  const word = (p: DiffPiece) => !STRUCTURE.test(p.text)
  const gone = raw.filter((p) => p.op === 'del' && word(p)).length
  const added = raw.filter((p) => p.op === 'add' && word(p)).length
  const most = Math.max(x.filter((t) => !STRUCTURE.test(t)).length, y.filter((t) => !STRUCTURE.test(t)).length)
  if (Math.max(gone, added) > most / 2) return { kind: 'new' }

  // one run of removed text then one of added, with a space or a bracket between two changes taken into them
  const pieces: DiffPiece[] = []
  let del = ''
  let add = ''
  const flush = () => {
    if (del) pieces.push({ op: 'del', text: del })
    if (add) pieces.push({ op: 'add', text: add })
    del = add = ''
  }
  raw.forEach((p, k) => {
    if (p.op === 'del') del += p.text
    else if (p.op === 'add') add += p.text
    else if ((del || add) && /^\s+$/.test(p.text) && raw[k + 1] && raw[k + 1].op !== 'same') {
      if (del) del += p.text
      if (add) add += p.text
    } else {
      flush()
      const last = pieces[pieces.length - 1]
      if (last?.op === 'same') last.text += p.text
      else pieces.push({ op: 'same', text: p.text })
    }
  })
  flush()
  return { kind: 'changed', pieces }
}
