// The query editor's languages (Explore's Monaco query box): the Monarch rule of each store's language, the theme that
// reads the colour tokens, and the suggestions in the shape Monaco takes. Nothing here imports monaco-editor as a value
// (types only): the editor module is lazy-loaded by components/monaco/CodeEditor and hands its `monaco` to
// `registerQueryLanguages` in `beforeMount`, so this file adds no editor code to the first screen's bundle.
//
// The word lists are Explore's own (completion.ts: PromQL from Prometheus's parser, logsql.ts: LogsQL's documentation).
// LogQL's and TraceQL's lists are written from the languages' official documentation (grafana.com/docs/loki query ·
// grafana.com/docs/tempo traceql), documents only.

import type * as Monaco from 'monaco-editor'

import { LOGSQL_PIPES, LOGSQL_STATS_FUNCTIONS } from '../logsql'
import {
  PROMQL_AGGREGATIONS, PROMQL_FUNCTIONS, PROMQL_KEYWORDS, applySuggestion, contextAt, opensBy,
  type CompletionContext, type QueryStore, type Suggestion, type SuggestionKind,
} from './completion'
import { signatureAt, signatureView } from './queryCheck'
import type { CompletionSource } from './source'
import { traceqlItemsRead } from './traceqlCompletion'

export const LANGUAGE_ID: Record<QueryStore, string> = { prometheus: 'promql', loki: 'logql', victorialogs: 'logsql', tempo: 'traceql' }

const LOGQL_FUNCTIONS = [
  'absent_over_time', 'avg_over_time', 'bytes_over_time', 'bytes_rate', 'count_over_time', 'first_over_time',
  'last_over_time', 'max_over_time', 'min_over_time', 'quantile_over_time', 'rate', 'rate_counter', 'stddev_over_time',
  'stdvar_over_time', 'sum_over_time', 'avg', 'bottomk', 'count', 'max', 'min', 'sort', 'sort_desc', 'stddev', 'stdvar',
  'sum', 'topk', 'approx_topk', 'label_replace', 'vector', 'ip', 'duration', 'bytes', 'duration_seconds',
]
const LOGQL_KEYWORDS = [
  'by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'offset', 'bool', 'and', 'or', 'unless', 'json', 'logfmt',
  'pattern', 'regexp', 'unpack', 'line_format', 'label_format', 'decolorize', 'drop', 'keep', 'unwrap',
]

const TRACEQL_FUNCTIONS = [
  'rate', 'count_over_time', 'sum_over_time', 'avg_over_time', 'min_over_time', 'max_over_time', 'quantile_over_time',
  'histogram_over_time', 'compare', 'topk', 'bottomk', 'count', 'avg', 'max', 'min', 'sum', 'by', 'select', 'coalesce',
]
const TRACEQL_KEYWORDS = [
  'span', 'resource', 'trace', 'event', 'link', 'instrumentation', 'nil', 'true', 'false', 'duration', 'name', 'status',
  'kind', 'rootName', 'rootServiceName', 'traceDuration', 'childCount', 'statusMessage', 'error', 'ok', 'unset',
  'server', 'client', 'producer', 'consumer', 'internal', 'unspecified',
]

const LOGSQL_KEYWORDS = ['and', 'or', 'not', 'in', 'by', 'as', 'if', 'of', ...LOGSQL_PIPES]
const LOGSQL_FUNCTIONS = [...LOGSQL_STATS_FUNCTIONS]

// A Monarch rule is [pattern, token] where a token is a name or a switch on the word's list.
export type Rule = [RegExp, string | { cases: Record<string, string> }]

export interface LanguageDef {
  ignoreCase: boolean
  keywords: string[]
  functions: string[]
  brackets: { open: string; close: string; token: string }[]
  tokenizer: { root: Rule[] }
}

const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/
const WORD_RULE: Rule = [/[A-Za-z_][\w:]*/, { cases: { '@keywords': 'keyword', '@functions': 'function', '@default': 'identifier' } }]
const BRACKETS = [{ open: '{', close: '}', token: 'delimiter.curly' }, { open: '[', close: ']', token: 'delimiter.square' }, { open: '(', close: ')', token: 'delimiter.parenthesis' }]

const def = (keywords: string[], functions: string[], root: Rule[], ignoreCase = false): LanguageDef => ({
  ignoreCase, keywords, functions, brackets: BRACKETS, tokenizer: { root },
})

export const LANGUAGES: Record<QueryStore, LanguageDef> = {
  prometheus: def([...PROMQL_KEYWORDS], [...PROMQL_AGGREGATIONS, ...PROMQL_FUNCTIONS], [
    [/\s+/, 'white'],
    [/#.*$/, 'comment'],
    [STRING, 'string'],
    [/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:ms|s|m|h|d|w|y)?\b/, 'number'],
    [/\$__[A-Za-z_]+|\$\w+/, 'variable'],
    [WORD_RULE[0], WORD_RULE[1]],
    [/=~|!~|!=|==|<=|>=|[=<>+\-*/%^]/, 'operator'],
    [/[{}()[\],]/, 'delimiter'],
  ], true),
  loki: def(LOGQL_KEYWORDS, LOGQL_FUNCTIONS, [
    [/\s+/, 'white'],
    [/#.*$/, 'comment'],
    [STRING, 'string'],
    [/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:ns|us|ms|s|m|h|d|w|y|KB|MB|GB|B)?\b/, 'number'],
    [/\$__[A-Za-z_]+|\$\w+/, 'variable'],
    [WORD_RULE[0], WORD_RULE[1]],
    [/\|=|\|~|=~|!~|!=|==|<=|>=|\|\||[|=<>+\-*/%^]/, 'operator'],
    [/[{}()[\],]/, 'delimiter'],
  ]),
  victorialogs: def(LOGSQL_KEYWORDS, LOGSQL_FUNCTIONS, [
    [/\s+/, 'white'],
    [STRING, 'string'],
    [/\d+(?:\.\d+)?(?:ns|us|ms|s|m|h|d|w|y|KB|MB|GB|B)?\b/, 'number'],
    [/\.[A-Za-z_][\w.-]*/, 'identifier'],
    [WORD_RULE[0], WORD_RULE[1]],
    [/!=|<=|>=|[|:=<>~!+\-*/%^]/, 'operator'],
    [/[{}()[\],]/, 'delimiter'],
  ]),
  tempo: def(TRACEQL_KEYWORDS, TRACEQL_FUNCTIONS, [
    [/\s+/, 'white'],
    [STRING, 'string'],
    [/\d+(?:\.\d+)?(?:ns|us|ms|s|m|h|d)?\b/, 'number'],
    // an attribute path after the scope word (.service.name, resource.service.name) is a name, not a keyword each
    [/\.[A-Za-z_][\w.:-]*/, 'identifier'],
    [WORD_RULE[0], WORD_RULE[1]],
    [/&&|\|\||>>|&>>|=~|!~|!=|<=|>=|[|=<>!~+\-*/%^&]/, 'operator'],
    [/[{}()[\],]/, 'delimiter'],
  ]),
}

/** The Monarch language of a store, in the shape monaco takes (the patterns are kept as written). */
export function monarchOf(store: QueryStore) {
  const d = LANGUAGES[store]
  return { ignoreCase: d.ignoreCase, keywords: d.keywords, functions: d.functions, brackets: d.brackets, tokenizer: d.tokenizer }
}

// --- theme -----------------------------------------------------------------------------------------------------------

export interface SyntaxColours { keyword: string; function: string; string: string; number: string; operator: string; ink: string; ground: string; border: string; selected: string; selection: string }

// the fallback is the default mode's; a value that is not a hex colour (monaco cannot read oklch) is the fallback too.
// The built CSS shortens #ffffff to #fff: three digits are read and doubled, as monaco takes six
const FALLBACK: SyntaxColours = { keyword: '#c4b5fd', function: '#7dd3fc', string: '#86efac', number: '#fdba74', operator: '#f9a8d4', ink: '#ffffff', ground: '#111827', border: '#718096', selected: '#202936', selection: '#0284c7' }
const VARS: Record<keyof SyntaxColours, string> = {
  keyword: '--color-syntax-keyword', function: '--color-syntax-function', string: '--color-syntax-string', number: '--color-syntax-number', operator: '--color-syntax-operator',
  ink: '--color-ink', ground: '--color-slate-800', border: '--color-control', selected: '--color-slate-700', selection: '--color-primary-400',
}
const HEX = /^#(?:[0-9a-fA-F]{3}){1,2}$/
const long = (hex: string) => (hex.length === 4 ? hex.replace(/[0-9a-fA-F]/g, '$&$&') : hex)

/** The editor's colours as the page's tokens give them now (DESIGN.md: a library that takes a colour takes the token's hex). */
export function readSyntaxColours(read: (name: string) => string): SyntaxColours {
  const out = { ...FALLBACK }
  for (const k of Object.keys(VARS) as (keyof SyntaxColours)[]) {
    const v = read(VARS[k]).trim()
    if (HEX.test(v)) out[k] = long(v)
  }
  return out
}

const bare = (hex: string) => hex.replace('#', '')

/** The token rules of the theme: the five syntax tokens, the comment and the words with no colour of their own in the ink. */
export function themeRules(c: SyntaxColours): { token: string; foreground: string; fontStyle?: string }[] {
  return [
    { token: '', foreground: bare(c.ink) },
    { token: 'identifier', foreground: bare(c.ink) },
    { token: 'variable', foreground: bare(c.ink) },
    { token: 'delimiter', foreground: bare(c.ink) },
    { token: 'white', foreground: bare(c.ink) },
    { token: 'comment', foreground: bare(c.ink), fontStyle: 'italic' },
    { token: 'keyword', foreground: bare(c.keyword) },
    { token: 'function', foreground: bare(c.function) },
    { token: 'string', foreground: bare(c.string) },
    { token: 'number', foreground: bare(c.number) },
    { token: 'operator', foreground: bare(c.operator) },
  ]
}

export const THEME = { dark: 'kubeast-query', light: 'kubeast-query-light', hc: 'kubeast-query-hc' } as const

/** The theme of a colour mode: High contrast takes the black base of Monaco's hc-black. */
export const themeOf = (mode: string): (typeof THEME)[keyof typeof THEME] => (mode === 'light' ? THEME.light : mode === 'hc' ? THEME.hc : THEME.dark)

/** The theme colours: the box's own ground shows through (transparent), the list is a card. */
export function themeColours(c: SyntaxColours): Record<string, string> {
  return {
    'editor.background': '#00000000',
    'editor.foreground': c.ink,
    'editorGutter.background': '#00000000',
    'editorCursor.foreground': c.ink,
    'editor.selectionBackground': `${c.selection}40`,
    'editor.inactiveSelectionBackground': `${c.selection}26`,
    'editorBracketMatch.background': `${c.selection}33`,
    'editorBracketMatch.border': c.keyword,
    'editorSuggestWidget.background': c.ground,
    'editorSuggestWidget.foreground': c.ink,
    'editorSuggestWidget.border': c.border,
    'editorSuggestWidget.selectedBackground': c.selected,
    'editorSuggestWidget.selectedForeground': c.ink,
    'editorSuggestWidget.selectedIconForeground': c.ink,
    'editorSuggestWidget.focusHighlightForeground': c.function,
    'editorSuggestWidget.highlightForeground': c.function,
  }
}

const registered = new WeakSet<object>()

/** Registers the four languages and both themes once per monaco; called from `beforeMount`, and again to re-read the colours. */
export function registerQueryLanguages(m: typeof Monaco, read: (name: string) => string): void {
  if (!registered.has(m)) {
    registered.add(m)
    for (const store of Object.keys(LANGUAGE_ID) as QueryStore[]) {
      const id = LANGUAGE_ID[store]
      m.languages.register({ id })
      m.languages.setMonarchTokensProvider(id, monarchOf(store) as unknown as Monaco.languages.IMonarchLanguage)
      m.languages.setLanguageConfiguration(id, { brackets: [['{', '}'], ['[', ']'], ['(', ')']] })
    }
    registerProviders(m)
  }
  defineQueryThemes(m, read)
}

// --- the boxes on the page ---------------------------------------------------------------------------------------------

/** What one mounted query box gives the language-wide providers: they find it by its model's address. */
export interface QueryHandle {
  store: () => QueryStore
  source: () => CompletionSource
  /** true once for the next suggestion request when the person asked for the list (Alt+Down, Ctrl+Space) */
  takeForce: () => boolean
  failed: (reason: string) => void
}

const handles = new Map<string, QueryHandle>()

/** A box is found by its model's address while it is mounted; the returned function ends that. */
export function attachQueryBox(modelUri: string, handle: QueryHandle): () => void {
  handles.set(modelUri, handle)
  return () => { handles.delete(modelUri) }
}

/** The owner name of the markers a query box's model carries (`setModelMarkers(model, MARKER_OWNER, [...])`). */
export const MARKER_OWNER = 'kubeast-query'

/** Sets the markers (squiggles) of one query box's model; an empty list clears them. The syntax check calls this. */
export function setQueryMarkers(m: typeof Monaco, model: Monaco.editor.ITextModel, markers: Monaco.editor.IMarkerData[]): void {
  m.editor.setModelMarkers(model, MARKER_OWNER, markers)
}

// One completion provider for the four languages, made once with the languages (not one per box, which would leave a
// provider per mounted box on the page); it answers for the box whose model it is asked about.
function registerProviders(m: typeof Monaco): void {
  // the arguments of the function the caret is in (PromQL and LogQL share the function call's shape), also once per language
  for (const id of [LANGUAGE_ID.prometheus, LANGUAGE_ID.loki]) {
    m.languages.registerSignatureHelpProvider(id, {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [')'],
      provideSignatureHelp: (model, position) => {
        const place = signatureAt(model.getValue(), model.getOffsetAt(position))
        const view = place && signatureView(place)
        if (!view) return null
        return {
          value: {
            signatures: [{ label: view.label, parameters: view.parameters.map((label) => ({ label })) }],
            activeSignature: 0,
            activeParameter: view.active,
          },
          dispose: () => {},
        }
      },
    })
  }
  m.languages.registerCompletionItemProvider(Object.values(LANGUAGE_ID), {
    triggerCharacters: ['{', ',', '"', "'", '`', '=', '~', '(', '[', '|'],
    provideCompletionItems: async (model, position, _context, token) => {
      const box = handles.get(model.uri.toString())
      if (!box) return { suggestions: [] }
      const force = box.takeForce()
      const text = model.getValue()
      const got = await itemsAt({ store: box.store(), text, offset: model.getOffsetAt(position), source: box.source(), force })
      // a later keystroke made this answer old
      if (token.isCancellationRequested) return { suggestions: [] }
      box.failed(got?.failed ?? '')
      if (!got) return { suggestions: [] }
      return {
        suggestions: got.items.map((i) => {
          const a = model.getPositionAt(i.from)
          const b = model.getPositionAt(i.to)
          return {
            label: i.label,
            kind: m.languages.CompletionItemKind[KIND_NAME[i.kind]],
            detail: i.detail,
            filterText: i.filterText,
            sortText: i.sortText,
            insertText: i.snippet,
            insertTextRules: m.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column },
            command: i.next ? { id: 'editor.action.triggerSuggest', title: '' } : undefined,
          }
        }),
      }
    },
  })
}

export function defineQueryThemes(m: typeof Monaco, read: (name: string) => string): void {
  const c = readSyntaxColours(read)
  for (const [name, base] of [[THEME.dark, 'vs-dark'], [THEME.light, 'vs'], [THEME.hc, 'hc-black']] as const) {
    // a High contrast base draws chosen words in its own colour (black on the dark ground here): they take the ink
    // (its own focus and active outlines are orange: they take the list's accent)
    const colors = base === 'hc-black'
      ? { ...themeColours(c), 'editor.selectionForeground': c.ink, focusBorder: c.function, contrastActiveBorder: c.function, contrastBorder: c.border, 'editorHoverWidget.highlightForeground': c.function }
      : themeColours(c)
    m.editor.defineTheme(name, { base, inherit: true, rules: themeRules(c), colors })
  }
}

// --- suggestions in the shape monaco takes ---------------------------------------------------------------------------

/** The CompletionItemKind each of Explore's kinds is shown as (the enum's key names, so this file needs no monaco value). */
export const KIND_NAME: Record<SuggestionKind, keyof typeof Monaco.languages.CompletionItemKind> = {
  metric: 'Field', function: 'Function', aggregation: 'Function', keyword: 'Keyword', label: 'Property', value: 'Value', duration: 'Unit', stage: 'Operator',
}

const escapeSnippet = (s: string) => s.replace(/[\\$}]/g, '\\$&')

/**
 * The edit a pick makes as a snippet: the range of the text it replaces and the text with `$0` where the caret goes. It is
 * `applySuggestion` — the same text and caret the textarea box made — widened to take in the characters after the context
 * when the caret lands past them (a closed label value's quote).
 */
export function snippetFor(text: string, ctx: CompletionContext, s: Suggestion): { from: number; to: number; snippet: string; text: string; caret: number } {
  const next = applySuggestion(text, ctx, s)
  const tail = text.length - ctx.to
  let replacement = next.text.slice(ctx.from, next.text.length - tail)
  let to = ctx.to
  const at = next.caret - ctx.from
  if (at > replacement.length) {
    const extra = at - replacement.length
    replacement += text.slice(ctx.to, ctx.to + extra)
    to += extra
  }
  return { from: ctx.from, to, snippet: `${escapeSnippet(replacement.slice(0, at))}$0${escapeSnippet(replacement.slice(at))}`, text: next.text, caret: next.caret }
}

export interface EditorItem {
  label: string
  kind: SuggestionKind
  detail?: string
  filterText: string
  sortText: string
  from: number
  to: number
  snippet: string
  // a label name taken goes on to its values: the list opens again
  next: boolean
}

export interface ItemsAt {
  items: EditorItem[]
  failed?: string
}

/**
 * What the list holds at a caret, asked of the store only where the textarea box asked it: after a word begun or a mark
 * that opens a place (`opensBy`), or when a person opens it (`force`). Nothing else is read; a caller drops an answer a
 * later keystroke made old (the CancellationToken).
 */
export async function itemsAt(a: { store: QueryStore; text: string; offset: number; source: CompletionSource; force: boolean }): Promise<ItemsAt | null> {
  // TraceQL: the words and the attributes every store knows come from the text; the store's own names and values are
  // read (kept a minute) only at a scope typed, a value begun or a list a person opened
  if (a.store === 'tempo') return traceqlItemsRead(a.text, a.offset, a.force, a.source.traceNames)
  const ctx = contextAt(a.store, a.text, a.offset)
  if (!ctx) return null
  if (!a.force && !opensBy(ctx, a.text.charAt(a.offset - 1))) return null
  const answer = await a.source.suggest(ctx)
  const items = answer.items.map((s, i): EditorItem => {
    const edit = snippetFor(a.text, ctx, s)
    return {
      label: s.label, kind: s.kind, detail: s.detail, filterText: s.label, sortText: String(i).padStart(4, '0'),
      from: edit.from, to: edit.to, snippet: edit.snippet,
      next: contextAt(a.store, edit.text, edit.caret)?.kind === 'labelValue' && ctx.kind !== 'labelValue',
    }
  })
  return { items, failed: answer.failed }
}
