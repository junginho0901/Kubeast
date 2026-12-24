// A recording rule drafted from a panel's query: the heavy expression becomes a PrometheusRule the person reads and,
// if they want it, applies themselves (the console's write tools and approval card, or kubectl). Nothing is sent or
// installed from here; the draft is text. The name follows Prometheus's level:metric:operations convention.

const KEYWORDS = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'bool', 'offset', 'and', 'or', 'unless', 'inf', 'nan', 'start', 'end'])
const NAME = /[a-zA-Z_:][a-zA-Z0-9_:]*/g

/** Whether the query is one a rule can hold: PromQL with no variable left in it. */
export function ruleable(kind: string, expr: string): boolean {
  return kind === 'prometheus' && expr.trim() !== '' && !expr.includes('$')
}

/** The name the convention gives: the labels it keeps, the metric, the operations, joined by colons. */
export function ruleName(expr: string): string {
  const plain = expr.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""').replace(/\{[^}]*\}/g, '')
  const grouping = /\b(?:by|without)\s*\(([^)]*)\)/.exec(plain)
  const by = grouping ? grouping[1].split(',').map((x) => x.trim()).filter(Boolean) : []
  // the label lists and the vector-matching clauses are not metrics or operations
  const text = plain.replace(/\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, ' ')
  const ops: string[] = []
  let metric = ''
  for (const m of text.matchAll(NAME)) {
    const word = m[0]
    if (KEYWORDS.has(word) || /^\d/.test(word)) continue
    if (text.slice(m.index + word.length).trimStart().startsWith('(')) ops.push(word)
    else if (!metric) metric = word
  }
  const level = by.length ? by.join('_') : 'all'
  return [level, metric || 'expr', ops.join('_') || 'raw'].join(':').replace(/[^a-zA-Z0-9_:]/g, '_')
}

/** The PrometheusRule (Prometheus Operator) holding the expression as one recording rule. */
export function recordingRuleYaml(expr: string): string {
  const record = ruleName(expr)
  const lines = [
    'apiVersion: monitoring.coreos.com/v1',
    'kind: PrometheusRule',
    'metadata:',
    `  name: kubeast-${record.replace(/[:_]/g, '-').toLowerCase().slice(0, 48).replace(/-+$/, '')}`,
    '  namespace: monitoring',
    'spec:',
    '  groups:',
    '    - name: kubeast.recording',
    '      interval: 1m',
    '      rules:',
    `        - record: ${record}`,
    '          expr: |-',
    ...expr.trim().split('\n').map((l) => `            ${l}`),
  ]
  return `${lines.join('\n')}\n`
}

// The lines a rule file the AI wrote may hold: one PrometheusRule with one recording rule, as recordingRuleYaml writes it, and
// nothing else (no comment, no alert, no other kind). The expression block is the last, and is the query as the screen sent it.
const RULE_LINES: { id: string; once: boolean; line: RegExp }[] = [
  { id: 'apiVersion', once: true, line: /^apiVersion: monitoring\.coreos\.com\/v1$/ },
  { id: 'kind', once: true, line: /^kind: PrometheusRule$/ },
  { id: 'metadata', once: true, line: /^metadata:$/ },
  { id: 'name', once: true, line: /^name: [a-z0-9][a-z0-9-]{0,62}$/ },
  { id: 'namespace', once: true, line: /^namespace: [a-z0-9][a-z0-9-]{0,62}$/ },
  { id: 'spec', once: true, line: /^spec:$/ },
  { id: 'groups', once: true, line: /^groups:$/ },
  { id: 'group', once: true, line: /^- name: [A-Za-z0-9_.:-]{1,63}$/ },
  { id: 'interval', once: true, line: /^interval: \d{1,4}[smh]$/ },
  { id: 'rules', once: true, line: /^rules:$/ },
  { id: 'record', once: true, line: /^- record: [A-Za-z_:][A-Za-z0-9_:]{0,200}$/ },
  { id: 'expr', once: true, line: /^expr: \|-?$/ },
]
const trimmedLines = (s: string): string => s.split('\n').map((l) => l.trim()).filter((l) => l !== '').join('\n')

/** Why a rule file the AI wrote is not shown: 'notRule' (a line outside the allowed ones, a kind other than one PrometheusRule, a second rule) or 'otherExpr' (its expression is not the query sent); null when it is fine. */
export function ruleDraftProblem(text: string, expr: string): 'notRule' | 'otherExpr' | null {
  const body = text.trim().replace(/^```(?:ya?ml)?[ \t]*\n/, '').replace(/\n```[ \t]*$/, '')
  const raw = body.split('\n').filter((l) => l.trim() !== '')
  const lines = raw.map((l) => l.trim())
  const indentOf = (l: string): number => l.length - l.trimStart().length
  const seen = new Set<string>()
  let at = 0
  for (; at < lines.length; at++) {
    const rule = RULE_LINES.find((r) => r.line.test(lines[at]))
    if (!rule || seen.has(rule.id)) return 'notRule'
    seen.add(rule.id)
    if (rule.id === 'expr') break
  }
  if (at >= lines.length || !['apiVersion', 'kind', 'record', 'expr'].every((id) => seen.has(id))) return 'notRule'
  // every line of the expression block is written deeper than `expr:`: a line of the query at the file's top level (a second
  // `kind:`) is no part of the block, whatever its text
  if (raw.slice(at + 1).some((l) => indentOf(l) <= indentOf(raw[at]))) return 'notRule'
  return lines.slice(at + 1).join('\n') === trimmedLines(expr) ? null : 'otherExpr'
}
