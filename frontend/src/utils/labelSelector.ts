// The label selector syntax as the server reads it (apimachinery labels.Parse), so a condition is judged before it is
// sent. labelSelector.cases.json holds texts both readers are tested with.

export type LabelOp = '=' | '!=' | 'in' | 'notin' | 'exists' | '!' | '>' | '<'
export interface LabelCondition { key: string; op: LabelOp; values: string[] }
export interface LabelProblem { bad: 'form' | 'paren' | 'name' | 'value'; text: string }
export type SelectorRead = { conditions: LabelCondition[]; problem?: undefined } | { conditions?: undefined; problem: LabelProblem }

interface Token { kind: string; text: string; at: number }

const SPACE = ' \t\r\n'
const SPECIAL = '=!(),<>'

function scan(text: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (SPACE.includes(c)) { i++; continue }
    if (SPECIAL.includes(c)) {
      const two = text.slice(i, i + 2)
      const sign = two === '==' || two === '!=' ? two : c
      tokens.push({ kind: sign, text: sign, at: i })
      i += sign.length
      continue
    }
    let end = i
    while (end < text.length && !SPACE.includes(text[end]) && !SPECIAL.includes(text[end])) end++
    const word = text.slice(i, end)
    tokens.push({ kind: word === 'in' || word === 'notin' ? word : 'word', text: word, at: i })
    i = end
  }
  tokens.push({ kind: 'end', text: '', at: text.length })
  return tokens
}

const NAME = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/
const SUBDOMAIN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/
const isName = (s: string) => s.length <= 63 && NAME.test(s)
const isKey = (s: string) => {
  const parts = s.split('/')
  if (parts.length === 1) return isName(parts[0])
  return parts.length === 2 && parts[0].length <= 253 && SUBDOMAIN.test(parts[0]) && isName(parts[1])
}
const isValue = (s: string) => s === '' || isName(s)
/** what `>` and `<` take: digits of an int64 (a sign would not be a label value) */
const isInteger = (s: string) => {
  if (!/^[0-9]+$/.test(s)) return false
  const digits = s.replace(/^0+(?=.)/, '')
  return digits.length < 19 || (digits.length === 19 && digits <= '9223372036854775807')
}

const isWord = (t: Token) => t.kind === 'word' || t.kind === 'in' || t.kind === 'notin'

export function readSelector(text: string): SelectorRead {
  const tokens = scan(text)
  let at = 0
  const next = () => tokens[at++]
  const peek = () => tokens[at]
  const unclosed = text.split('(').length > text.split(')').length
  const wrong = (bad: LabelProblem['bad'] = 'form', what = text): SelectorRead => ({ problem: unclosed ? { bad: 'paren', text } : { bad, text: what } })

  const conditions: LabelCondition[] = []
  if (peek().kind === 'end') return { conditions }
  for (;;) {
    let token = next()
    const not = token.kind === '!'
    if (not) token = next()
    if (!isWord(token)) return wrong()
    const key = token.text
    if (!isKey(key)) return wrong('name', key)
    let condition: LabelCondition
    if (peek().kind === 'end' || peek().kind === ',') {
      condition = { key, op: not ? '!' : 'exists', values: [] }
    } else {
      if (not) return wrong()
      const op = next().kind
      if (op === 'in' || op === 'notin') {
        if (next().kind !== '(') return wrong()
        const values: string[] = []
        // a list holds words and commas; where a comma has no word beside it, the empty value is meant
        if (peek().kind === ')') { next(); values.push('') } else {
          for (;;) {
            const t = next()
            if (isWord(t)) {
              values.push(t.text)
              if (peek().kind === ')') break
              if (peek().kind !== ',') return wrong()
            } else if (t.kind === ',') {
              if (values.length === 0) values.push('')
              if (peek().kind === ')') { values.push(''); break }
              if (peek().kind === ',') values.push('')
            } else return wrong()
          }
          next()
        }
        const bad = values.find((v) => !isValue(v))
        if (bad !== undefined) return wrong('value', bad)
        condition = { key, op, values: [...new Set(values)] }
      } else if (op === '=' || op === '==' || op === '!=' || op === '>' || op === '<') {
        let value = ''
        if (peek().kind !== 'end' && peek().kind !== ',') {
          const t = next()
          if (!isWord(t)) return wrong('value', text.slice(t.at).split(',')[0].trim())
          value = t.text
        }
        if (!isValue(value) || ((op === '>' || op === '<') && !isInteger(value))) return wrong('value', value)
        condition = { key, op: op === '==' ? '=' : op, values: [value] }
      } else return wrong()
    }
    conditions.push(condition)
    const after = next().kind
    if (after === 'end') return { conditions }
    if (after !== ',') return wrong()
    if (!isWord(peek()) && peek().kind !== '!') return wrong()
  }
}

/** A condition as it is written in the address and on its chip. */
export function writeCondition({ key, op, values }: LabelCondition): string {
  if (op === 'exists') return key
  if (op === '!') return `!${key}`
  if (op === 'in' || op === 'notin') return `${key} ${op} (${values.join(', ')})`
  return `${key}${op}${values[0]}`
}
