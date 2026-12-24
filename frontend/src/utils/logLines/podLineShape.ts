// The shape of one log line as tool-server's whole-log read makes it (`pod_log_shape.go` podLineShape with quoted values
// on): what varies between lines of one kind — numbers, UUIDs, IPv4 addresses, long hex words, short quoted values and
// e-mail addresses — written as <_>, spaces folded, 200 characters kept. The logs panel finds a line's level on this
// shape, as the AI log summary does (`logLevel.cases.json` holds the two to the same lines). It works on the line's
// UTF-8 bytes, as the Go code does, so a multi-byte character is never a word.

const QUOTE_MAX = 160
// the whole-log read takes this many bytes of a line for its shape
const SHAPE_BYTES = 2048
const SHAPE_CHARS = 200

const isDigit = (c: number): boolean => c >= 48 && c <= 57
const isHex = (c: number): boolean => isDigit(c) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70)
const isWord = (c: number): boolean => c === 95 || isDigit(c) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90)
const isEmailLocal = (c: number): boolean => isWord(c) || c === 46 || c === 37 || c === 43 || c === 45

const DOT = 46
const AT = 64
const DASH = 45
const COLON = 58
const SPACE = 32

function uuidAt(s: Uint8Array, i: number): boolean {
  if (s.length - i < 36) return false
  for (let k = 0; k < 36; k++) {
    const c = s[i + k]
    if (k === 8 || k === 13 || k === 18 || k === 23) {
      if (c !== DASH) return false
    } else if (!isHex(c)) return false
  }
  return i + 36 === s.length || !isWord(s[i + 36])
}

function ipAt(s: Uint8Array, i: number): number {
  let j = i
  for (let g = 0; g < 4; g++) {
    if (g > 0) {
      if (j >= s.length || s[j] !== DOT) return 0
      j++
    }
    let k = j
    while (k < s.length && isDigit(s[k])) k++
    const n = k - j
    if (n === 0 || n > 3) return 0
    j = k
  }
  if (j < s.length && s[j] === COLON) {
    let k = j + 1
    while (k < s.length && isDigit(s[k])) k++
    if (k > j + 1 && (k === s.length || !isWord(s[k]))) return k - i
  }
  if (j === s.length || !isWord(s[j])) return j - i
  return 0
}

function hexWord(word: Uint8Array): boolean {
  let w = word
  if (w.length > 2 && w[0] === 48 && (w[1] === 120 || w[1] === 88)) w = w.subarray(2)
  if (w.length < 8) return false
  let digit = false
  let letter = false
  for (const c of w) {
    if (isDigit(c)) digit = true
    else if (isHex(c)) letter = true
    else return false
  }
  return digit && letter
}

function emailAt(s: Uint8Array, i: number): number {
  let j = i
  while (j < s.length && isEmailLocal(s[j])) j++
  if (j === i || j >= s.length || s[j] !== AT) return 0
  let k = j + 1
  let dot = false
  while (k < s.length && (isWord(s[k]) || s[k] === DOT || s[k] === DASH)) {
    if (s[k] === DOT && k > j + 1) dot = true
    k++
  }
  while (k > j + 1 && (s[k - 1] === DOT || s[k - 1] === DASH)) k--
  if (!dot) return 0
  let hasDot = false
  for (let m = j + 1; m < k; m++) if (s[m] === DOT) hasDot = true
  return hasDot ? k - i : 0
}

// past the quote that closes the one opening at i (a backslash escapes one), 0 where none does; an apostrophe in a word opens none
function quoteEnd(s: Uint8Array, i: number): number {
  const q = s[i]
  if (q === 39 && i > 0 && isWord(s[i - 1])) return 0
  for (let k = i + 1; k < s.length; k++) {
    if (s[k] === 92) k++
    else if (s[k] === q) {
      if (q === 39 && k + 1 < s.length && isWord(s[k + 1])) continue
      return k + 1
    }
  }
  return 0
}

// the quoted value from i to end is one a shape leaves out: not a JSON key, not a value after ":" or "=", not a long text
function quoteMasked(s: Uint8Array, i: number, end: number): boolean {
  if (end - i - 2 > QUOTE_MAX) return false
  let b = i
  while (b > 0 && s[b - 1] === SPACE) b--
  if (b > 0 && (s[b - 1] === COLON || s[b - 1] === 61)) return false
  let a = end
  while (a < s.length && s[a] === SPACE) a++
  return a === s.length || s[a] !== COLON
}

const isSpaceByte = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 12 || c === 13

/** A line's shape, made over the first 2048 bytes as the whole-log read makes it. */
export function podLineShape(line: string): string {
  const all = new TextEncoder().encode(line)
  const s = all.length > SHAPE_BYTES ? all.subarray(0, SHAPE_BYTES) : all
  const out: number[] = []
  const mask = () => out.push(60, 95, 62)
  let space = false
  let closing = -1
  for (let i = 0; i < s.length; ) {
    const c = s[i]
    if (isSpaceByte(c)) {
      if (!space) out.push(SPACE)
      space = true
      i++
      continue
    }
    space = false
    if (c === 34 || c === 39) {
      if (i === closing) closing = -1
      else if (closing < 0) {
        const end = quoteEnd(s, i)
        if (end > 0) {
          if (quoteMasked(s, i, end)) {
            out.push(c)
            mask()
            out.push(c)
            i = end
            continue
          }
          closing = end - 1
        }
      }
    }
    if (!isWord(c) || (i > 0 && isWord(s[i - 1]))) {
      out.push(c)
      i++
      continue
    }
    const mail = emailAt(s, i)
    if (mail > 0) {
      mask()
      i += mail
      continue
    }
    if (uuidAt(s, i)) {
      mask()
      i += 36
      continue
    }
    const ip = ipAt(s, i)
    if (ip > 0) {
      mask()
      i += ip
      continue
    }
    let j = i
    while (j < s.length && isWord(s[j])) j++
    const word = s.subarray(i, j)
    if (hexWord(word)) mask()
    else {
      for (let k = 0; k < word.length; ) {
        if (!isDigit(word[k])) {
          out.push(word[k])
          k++
          continue
        }
        while (k < word.length && isDigit(word[k])) k++
        mask()
      }
    }
    i = j
  }
  const text = new TextDecoder().decode(Uint8Array.from(out)).trim()
  const chars = Array.from(text)
  return chars.length > SHAPE_CHARS ? `${chars.slice(0, SHAPE_CHARS).join('')}…` : text
}
