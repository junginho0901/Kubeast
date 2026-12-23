// ANSI colour codes in a log line (a CLI's "ESC[31m"), read as data: the line becomes text pieces with a tone and a bold
// flag, never HTML. Only the colour codes (SGR, "ESC[...m") are used; every other escape sequence (cursor moves, erase,
// title and link strings, a lone ESC) is dropped, so a line cannot move, clear or retitle anything, and no line text
// is ever put into the page as markup.

export type AnsiTone = 'crit' | 'warn' | 'ok' | 'a' | 'b' | 'c'

export interface AnsiPiece {
  text: string
  tone?: AnsiTone
  bold?: boolean
}

// CSI: ESC [ params intermediates final; OSC and the other string sequences end at BEL or ESC \; two-letter escapes
// eslint-disable-next-line no-control-regex -- the escape character is what this reads
const ESCAPE =/\x1b(?:\[([0-?]*)[ -/]*([@-~])|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_]|.)/gs
// the C1 control for CSI some terminals write, and lone control characters that move the cursor
const C1_CSI = /\x9b[0-?]*[ -/]*[@-~]/g
// eslint-disable-next-line no-control-regex -- the control characters are what this removes
const CONTROLS =/[\x00-\x08\x0b-\x1f\x7f]/g

const TONES: Record<number, AnsiTone> = { 1: 'crit', 2: 'ok', 3: 'warn', 4: 'a', 5: 'b', 6: 'c' }

/** The line without its escape sequences and control characters (what is copied and downloaded). */
export function stripAnsi(line: string): string {
  return line.replace(ESCAPE, '').replace(C1_CSI, '').replace(CONTROLS, '')
}

/** The line as pieces with the colour each was written in; a line with no escape is one piece. */
export function ansiPieces(line: string): AnsiPiece[] {
  if (!line.includes('\x1b') && !line.includes('\x9b')) return [{ text: line.replace(CONTROLS, '') }]
  const out: AnsiPiece[] = []
  let tone: AnsiTone | undefined
  let bold = false
  let last = 0
  const push = (text: string) => {
    const t = text.replace(C1_CSI, '').replace(CONTROLS, '')
    if (t) out.push({ text: t, ...(tone ? { tone } : {}), ...(bold ? { bold } : {}) })
  }
  for (const m of line.matchAll(ESCAPE)) {
    push(line.slice(last, m.index))
    last = m.index + m[0].length
    if (m[2] !== 'm') continue
    const codes = (m[1] || '0').split(';').map((s) => (s === '' ? 0 : Number(s)))
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (!Number.isFinite(c)) continue
      if (c === 0) { tone = undefined; bold = false }
      else if (c === 1) bold = true
      else if (c === 22) bold = false
      else if ((c >= 30 && c <= 36) || (c >= 90 && c <= 96)) tone = TONES[c % 10 === 0 ? 0 : c % 10]
      else if (c === 39) tone = undefined
      // 38 and 48 take a colour of their own (5;n or 2;r;g;b): skip the numbers they own, use none of them
      else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0
    }
  }
  push(line.slice(last))
  return out
}
