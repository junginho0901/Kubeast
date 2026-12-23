import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import { applySuggestion, contextAt, type QueryStore, type Suggestion } from './completion'
import {
  KIND_NAME, LANGUAGES, LANGUAGE_ID, MARKER_OWNER, THEME, themeOf, attachQueryBox, itemsAt, monarchOf, readSyntaxColours, registerQueryLanguages, setQueryMarkers, snippetFor, themeColours, themeRules, type LanguageDef,
} from './queryLanguages'
import { bindQueryKeys, boxHeight, editorHeight, enterRuns, KEY_MAP, LINE_HEIGHT, MAX_LINES, PAD } from './queryEditorRules'
import type { CompletionSource } from './source'

// The query editor without a browser: the Monarch rules read as monaco reads them (a small reader of the rule shapes
// used here), the edit a pick makes against the textarea box's, what is asked of the store and when, and the size and key rules.

// --- a reader of the rules: the first pattern that matches at the position, as Monarch takes it -----------------------

function tokens(def: LanguageDef, text: string): [string, string][] {
  const out: [string, string][] = []
  let at = 0
  while (at < text.length) {
    let hit = false
    for (const [re, tok] of def.tokenizer.root) {
      const sticky = new RegExp(re.source, def.ignoreCase ? 'iy' : 'y')
      sticky.lastIndex = at
      const m = sticky.exec(text)
      if (!m || m[0].length === 0) continue
      const word = m[0]
      const name = typeof tok === 'string' ? tok : (() => {
        const w = def.ignoreCase ? word.toLowerCase() : word
        if (def.keywords.includes(w) && '@keywords' in tok.cases) return tok.cases['@keywords']
        if (def.functions.includes(w) && '@functions' in tok.cases) return tok.cases['@functions']
        return tok.cases['@default']
      })()
      if (name !== 'white') out.push([word, name])
      at += word.length
      hit = true
      break
    }
    // Monarch takes a mark no rule names as one character with no token
    if (!hit) {
      out.push([text[at], ''])
      at += 1
    }
  }
  return out
}
const kinds = (store: QueryStore, text: string) => new Set(tokens(LANGUAGES[store], text).map(([, k]) => k))
const of = (store: QueryStore, text: string, word: string) => tokens(LANGUAGES[store], text).find(([w]) => w === word)?.[1]

describe('the Monarch rules colour a query in more than one colour (C27)', () => {
  it('PromQL: functions, keywords, strings, numbers, operators', () => {
    const q = 'sum by (pod) (rate(http_requests_total{job="api"}[5m])) > 0.5'
    expect(of('prometheus', q, 'sum')).toBe('function')
    expect(of('prometheus', q, 'rate')).toBe('function')
    expect(of('prometheus', q, 'by')).toBe('keyword')
    expect(of('prometheus', q, '"api"')).toBe('string')
    expect(of('prometheus', q, '5m')).toBe('number')
    expect(of('prometheus', q, '0.5')).toBe('number')
    expect(of('prometheus', q, '>')).toBe('operator')
    expect(of('prometheus', q, 'http_requests_total')).toBe('identifier')
    expect(of('prometheus', 'SUM BY (pod) (up)', 'BY')).toBe('keyword')
  })
  it('LogQL: a selector with a line filter and a metric', () => {
    const q = 'sum by (pod) (count_over_time({namespace="web"} |= "error" [5m]))'
    expect(of('loki', q, 'count_over_time')).toBe('function')
    expect(of('loki', q, '|=')).toBe('operator')
    expect(of('loki', q, '"error"')).toBe('string')
    expect(of('loki', q, 'by')).toBe('keyword')
    expect(kinds('loki', q).size).toBeGreaterThanOrEqual(4)
  })
  it('LogsQL: fields with dots, a pipe and a stats function', () => {
    const q = '{k8s.namespace.name="web"} error | stats by (k8s.pod.name) count()'
    expect(of('victorialogs', q, 'stats')).toBe('keyword')
    expect(of('victorialogs', q, 'count')).toBe('function')
    expect(of('victorialogs', q, '.namespace.name')).toBe('identifier')
    expect(of('victorialogs', q, '|')).toBe('operator')
    expect(kinds('victorialogs', q).size).toBeGreaterThanOrEqual(4)
  })
  it('TraceQL: scopes, attributes, durations, operators', () => {
    const q = '{ resource.service.name = "cart" && duration > 500ms } | rate() by (span.http.status_code)'
    expect(of('tempo', q, 'resource')).toBe('keyword')
    expect(of('tempo', q, '.service.name')).toBe('identifier')
    expect(of('tempo', q, '"cart"')).toBe('string')
    expect(of('tempo', q, '500ms')).toBe('number')
    expect(of('tempo', q, '&&')).toBe('operator')
    expect(of('tempo', q, 'rate')).toBe('function')
    expect(kinds('tempo', q).size).toBeGreaterThanOrEqual(5)
  })
  it('reads any text without a gap (an unknown mark is no error)', () => {
    for (const store of Object.keys(LANGUAGE_ID) as QueryStore[]) expect(() => tokens(LANGUAGES[store], 'a { "x" } 1 ~ ! # ?')).not.toThrow()
  })
  it('gives monaco the four languages by their ids, the patterns as written', () => {
    expect(LANGUAGE_ID).toEqual({ prometheus: 'promql', loki: 'logql', victorialogs: 'logsql', tempo: 'traceql' })
    for (const store of Object.keys(LANGUAGE_ID) as QueryStore[]) {
      const m = monarchOf(store)
      expect(m.tokenizer.root.length).toBeGreaterThan(4)
      expect(m.keywords.length).toBeGreaterThan(5)
      expect(m.functions.length).toBeGreaterThan(5)
    }
  })
})

describe('the theme reads the colour tokens (D2-10)', () => {
  const css: Record<string, string> = {
    '--color-syntax-keyword': '#6d28d9', '--color-syntax-function': '#0369a1', '--color-syntax-string': '#166534', '--color-syntax-number': '#9a3412', '--color-syntax-operator': '#9d174d',
    '--color-ink': '#1f2328', '--color-slate-800': 'oklch(27% 0.04 260)',
  }
  const c = readSyntaxColours((n) => css[n] ?? '')
  it('takes a hex token as it is and a colour monaco cannot read as the default one', () => {
    expect(c.keyword).toBe('#6d28d9')
    expect(c.ink).toBe('#1f2328')
    expect(c.ground).toBe('#111827')
    expect(c.selected).toBe('#202936')
  })
  it('reads the short form the built CSS writes, as six digits', () => {
    const built: Record<string, string> = { '--color-ink': '#000', '--color-slate-800': '#fff', '--color-slate-700': ' #EdF ' }
    const short = readSyntaxColours((n) => built[n] ?? '')
    expect([short.ink, short.ground, short.selected]).toEqual(['#000000', '#ffffff', '#EEddFF'])
    expect(themeColours(short)['editorSuggestWidget.background']).toBe('#ffffff')
    // the chosen row is written in the ink: the base theme's white is lost on a light selection
    expect(themeColours(short)['editorSuggestWidget.selectedForeground']).toBe('#000000')
  })
  it('colours the five tokens, and the words with no colour of their own in the ink', () => {
    const rules = Object.fromEntries(themeRules(c).map((r) => [r.token, r.foreground]))
    expect(rules.keyword).toBe('6d28d9')
    expect(rules.function).toBe('0369a1')
    expect(rules.string).toBe('166534')
    expect(rules.number).toBe('9a3412')
    expect(rules.operator).toBe('9d174d')
    for (const t of ['', 'identifier', 'variable', 'delimiter', 'comment']) expect(rules[t]).toBe('1f2328')
    expect(new Set(['keyword', 'function', 'string', 'number', 'operator'].map((k) => rules[k])).size).toBe(5)
  })
  it('keeps the box ground, so the input colour shows through', () => {
    expect(themeColours(c)['editor.background']).toBe('#00000000')
    expect(THEME).toEqual({ dark: 'kubeast-query', light: 'kubeast-query-light', hc: 'kubeast-query-hc' })
    expect(['default', 'dark', 'light', 'hc'].map(themeOf)).toEqual(['kubeast-query', 'kubeast-query', 'kubeast-query-light', 'kubeast-query-hc'])
  })
  it('has the syntax tokens in the index of the colours and in the contrast pairs', () => {
    const css2 = readFileSync(new URL('../../../index.css', import.meta.url), 'utf8')
    const pairs = readFileSync(new URL('../../../../scripts/token-pairs.json', import.meta.url), 'utf8')
    for (const k of ['keyword', 'function', 'string', 'number', 'operator']) {
      expect(css2.match(new RegExp(`--color-syntax-${k}:`, 'g'))?.length, k).toBe(3)
      expect(pairs).toContain(`"fg": "syntax-${k}"`)
    }
  })
  it('names a kind of monaco for each kind of suggestion', () => {
    expect(Object.keys(KIND_NAME).sort()).toEqual(['aggregation', 'duration', 'function', 'keyword', 'label', 'metric', 'stage', 'value'])
  })
})

describe('a pick is the edit the textarea box made (snippetFor)', () => {
  const metric = (label: string, insert = label, caret?: number): Suggestion => ({ kind: label.endsWith('()') ? 'function' : 'metric', label, insert, caret })
  const cases: [QueryStore, string, number, Suggestion][] = [
    ['prometheus', 'ra', 2, { kind: 'function', label: 'rate', insert: 'rate()', caret: 5 }],
    ['prometheus', 'rate(up[', 8, { kind: 'duration', label: '5m', insert: '5m' }],
    ['prometheus', 'up{jo', 5, { kind: 'label', label: 'job', insert: 'job' }],
    ['prometheus', 'up{job="ap"}', 10, { kind: 'value', label: 'api', insert: 'api' }],
    ['prometheus', 'up{job="ap', 10, { kind: 'value', label: 'a"pi', insert: 'a"pi' }],
    ['prometheus', 'sum by (po) (up)', 11, { kind: 'label', label: 'pod', insert: 'pod' }],
    ['loki', '{app="web"} |', 13, { kind: 'stage', label: '|= ""', insert: '|= ""', caret: 4 }],
    ['prometheus', 'ra(up)', 2, { kind: 'function', label: 'rate', insert: 'rate()', caret: 5 }],
  ]
  it.each(cases)('%s %j at %i', (store, text, at, s) => {
    const ctx = contextAt(store, text, at)
    if (!ctx) return
    const want = applySuggestion(text, ctx, s)
    const edit = snippetFor(text, ctx, s)
    // the snippet with its caret mark taken out, put over the range, is the text the box made, the caret where $0 is
    const flat = edit.snippet.replace('$0', '').replace(/\\([\\$}])/g, '$1')
    expect(text.slice(0, edit.from) + flat + text.slice(edit.to)).toBe(want.text)
    const before = edit.snippet.slice(0, edit.snippet.indexOf('$0')).replace(/\\([\\$}])/g, '$1')
    expect(edit.from + before.length).toBe(want.caret)
    expect(edit.text).toBe(want.text)
    expect(edit.caret).toBe(want.caret)
  })
  it('leaves a $ or a } of a name as text, not as a snippet part', () => {
    const ctx = contextAt('prometheus', 'up{job="x', 8)!
    const edit = snippetFor('up{job="x', ctx, { kind: 'value', label: 'a$b}', insert: 'a$b}' })
    expect(edit.snippet).toContain('a\\$b\\}')
  })
  it('keeps the metric name helper honest', () => {
    expect(metric('up').insert).toBe('up')
  })
})

describe('what the list asks of the store, and when (itemsAt)', () => {
  const source = (answer: Partial<{ items: Suggestion[]; failed: string }> = {}) => {
    const suggest = vi.fn(async () => ({ items: answer.items ?? [], failed: answer.failed }))
    return { suggest, src: { suggest } as unknown as CompletionSource }
  }
  const rate: Suggestion = { kind: 'function', label: 'rate', insert: 'rate()', caret: 5 }
  const irate: Suggestion = { kind: 'function', label: 'irate', insert: 'irate()', caret: 6 }

  it('asks after a word begun and puts the store\'s order in sortText', async () => {
    const { suggest, src } = source({ items: [rate, irate] })
    const got = await itemsAt({ store: 'prometheus', text: 'ra', offset: 2, source: src, force: false })
    expect(suggest).toHaveBeenCalledTimes(1)
    expect(got?.items.map((i) => i.label)).toEqual(['rate', 'irate'])
    expect(got?.items.map((i) => i.sortText)).toEqual(['0000', '0001'])
    expect(got?.items[0]).toMatchObject({ from: 0, to: 2, snippet: 'rate($0)', next: false })
  })
  it('asks nothing where nothing was typed, but when a person opens the list', async () => {
    const quiet = source({ items: [rate] })
    expect(await itemsAt({ store: 'prometheus', text: 'up ', offset: 3, source: quiet.src, force: false })).toBeNull()
    expect(quiet.suggest).not.toHaveBeenCalled()
    const asked = source({ items: [rate] })
    expect((await itemsAt({ store: 'prometheus', text: 'up ', offset: 3, source: asked.src, force: true }))?.items).toHaveLength(1)
    expect(asked.suggest).toHaveBeenCalledTimes(1)
  })
  it('asks after a mark that opens a place', async () => {
    const { suggest, src } = source({ items: [{ kind: 'label', label: 'job', insert: 'job' }] })
    const got = await itemsAt({ store: 'prometheus', text: 'up{', offset: 3, source: src, force: false })
    expect(suggest).toHaveBeenCalledTimes(1)
    // a label name taken at `{` goes on to its values
    expect(got?.items[0].next).toBe(true)
  })
  it('opens the list again for a label\'s values once its name is taken', async () => {
    const { src } = source({ items: [{ kind: 'label', label: 'job', insert: 'job' }] })
    const got = await itemsAt({ store: 'prometheus', text: 'up{jo', offset: 5, source: src, force: false })
    expect(got?.items[0].next).toBe(true)
  })
  it('says why the store\'s names could not be read, and still gives the language\'s words', async () => {
    const { src } = source({ items: [rate], failed: 'timeout' })
    const got = await itemsAt({ store: 'prometheus', text: 'ra', offset: 2, source: src, force: false })
    expect(got?.failed).toBe('timeout')
    expect(got?.items).toHaveLength(1)
  })
})

describe('the size and the keys of the box (C27)', () => {
  it('is 32 px with one line, grows a line at a time, stops at eight', () => {
    expect(editorHeight(30, 1)).toBe(PAD * 2 + LINE_HEIGHT)
    expect(boxHeight(editorHeight(30, 1))).toBe(32)
    expect(boxHeight(editorHeight(50, 1))).toBe(52)
    expect(boxHeight(editorHeight(70, 1))).toBe(72)
    expect(editorHeight(10 + 20 * 8, 1)).toBe(170)
    expect(editorHeight(10 + 20 * 20, 1)).toBe(10 + 20 * MAX_LINES)
    expect(editorHeight(0, 1)).toBe(30)
  })
  it('starts at two lines for the panel editors', () => {
    expect(boxHeight(editorHeight(30, 2))).toBe(52)
    expect(boxHeight(editorHeight(90, 2))).toBe(92)
  })
  it('runs on Enter except while an input method composes or the list is open', () => {
    expect(enterRuns({ composing: false, suggestVisible: false })).toBe(true)
    expect(enterRuns({ composing: true, suggestVisible: false })).toBe(false)
    expect(enterRuns({ composing: false, suggestVisible: true })).toBe(false)
    expect(enterRuns({ composing: true, suggestVisible: true })).toBe(false)
  })
  it('binds the keys the keys sentence says', () => {
    const say = readFileSync(new URL('../locales/en.json', import.meta.url), 'utf8')
    expect(say).toContain('Enter runs the query and Shift+Enter adds a line.')
    expect(KEY_MAP.map(([k]) => k)).toEqual(['Enter', 'Shift+Enter', 'Ctrl/Cmd+Enter', 'Ctrl+Space', 'Alt+Down'])
    const src = readFileSync(new URL('./QueryEditor.tsx', import.meta.url), 'utf8')
    expect(src).toContain('bindQueryKeys(editor, m,')
    expect(src).toContain('onDidCompositionStart')
    // addCommand binds a key for every editor on the page and cannot be taken back: the box uses none
    expect(src).not.toContain('addCommand')
    expect(src.match(/addCommand/g)).toBeNull()
  })

  // two editors, each with its own actions: what a key calls is the actions of the editor that has the focus
  const KEYS = { KeyCode: { Enter: 3, DownArrow: 18, Space: 10 }, KeyMod: { Shift: 1024, CtrlCmd: 2048, Alt: 512, WinCtrl: 256 } }
  const fakeEditor = () => {
    const live = new Map<string, { keybindings: number[]; keybindingContext?: string; run: () => void }>()
    const editor = {
      addAction: (a: { id: string; label: string; keybindings: number[]; keybindingContext?: string; run: () => void }) => {
        live.set(a.id, a)
        return { dispose: () => { live.delete(a.id) } }
      },
    }
    const press = (key: number) => { for (const a of live.values()) if (a.keybindings.includes(key)) a.run() }
    return { editor, live, press }
  }
  const handlers = () => ({ run: vi.fn(), suggest: vi.fn(), newline: vi.fn(), composing: vi.fn(() => false) })

  it('binds the keys as the editor\'s own actions: Enter only while the list is shut, and each key does its one thing', () => {
    const e = fakeEditor()
    const h = handlers()
    bindQueryKeys(e.editor, KEYS, h)
    expect(e.live.get('kubeast.query.run')?.keybindingContext).toBe('!suggestWidgetVisible')
    e.press(KEYS.KeyCode.Enter)
    expect(h.run).toHaveBeenCalledTimes(1)
    e.press(KEYS.KeyMod.Shift | KEYS.KeyCode.Enter)
    expect(h.newline).toHaveBeenCalledTimes(1)
    e.press(KEYS.KeyMod.CtrlCmd | KEYS.KeyCode.Enter)
    expect(h.run).toHaveBeenCalledTimes(2)
    e.press(KEYS.KeyMod.Alt | KEYS.KeyCode.DownArrow)
    e.press(KEYS.KeyMod.WinCtrl | KEYS.KeyCode.Space)
    e.press(KEYS.KeyMod.CtrlCmd | KEYS.KeyCode.Space)
    expect(h.suggest).toHaveBeenCalledTimes(3)
  })
  it('does not run on the Enter that ends a composing syllable', () => {
    const e = fakeEditor()
    const h = handlers()
    h.composing.mockReturnValue(true)
    bindQueryKeys(e.editor, KEYS, h)
    e.press(KEYS.KeyCode.Enter)
    expect(h.run).not.toHaveBeenCalled()
  })
  it('two editors do not share their keys: a key in one reaches that one\'s handlers only', () => {
    const a = fakeEditor()
    const b = fakeEditor()
    const ha = handlers()
    const hb = handlers()
    bindQueryKeys(a.editor, KEYS, ha)
    bindQueryKeys(b.editor, KEYS, hb)
    a.press(KEYS.KeyMod.Shift | KEYS.KeyCode.Enter)
    expect(ha.newline).toHaveBeenCalledTimes(1)
    expect(hb.newline).not.toHaveBeenCalled()
  })
  it('takes every key back when the box unmounts', () => {
    const e = fakeEditor()
    const h = handlers()
    const bound = bindQueryKeys(e.editor, KEYS, h)
    expect(e.live.size).toBe(4)
    bound.dispose()
    expect(e.live.size).toBe(0)
    e.press(KEYS.KeyCode.Enter)
    expect(h.run).not.toHaveBeenCalled()
  })
})

describe('the bundle: monaco comes in on first use only', () => {
  it('imports monaco-editor as a type alone in the Explore files, and the editor through the lazy component', () => {
    for (const f of ['QueryEditor.tsx', 'queryLanguages.ts', 'queryEditorRules.ts', 'ExplorePage.tsx']) {
      const s = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')
      for (const line of s.split('\n').filter((l) => /from 'monaco-editor/.test(l))) expect(line, `${f}: ${line}`).toMatch(/^import type /)
    }
    const editor = readFileSync(new URL('./QueryEditor.tsx', import.meta.url), 'utf8')
    expect(editor).toContain("from '@/components/monaco/CodeEditor'")
    expect(readFileSync(new URL('../../../components/monaco/CodeEditor.tsx', import.meta.url), 'utf8')).toContain("lazy(() => import('./MonacoEditor'))")
  })
})

describe('providers and markers (the place for the syntax check)', () => {
  const fakeMonaco = () => {
    const calls = { languages: [] as string[], providers: 0, signature: [] as string[], markers: [] as unknown[], provider: null as null | { provideCompletionItems: (...a: unknown[]) => Promise<{ suggestions: { label: string }[] }> } }
    const m = {
      languages: {
        register: ({ id }: { id: string }) => calls.languages.push(id),
        setMonarchTokensProvider: () => {},
        setLanguageConfiguration: () => {},
        registerCompletionItemProvider: (_ids: unknown, p: NonNullable<typeof calls.provider>) => { calls.providers += 1; calls.provider = p; return { dispose() {} } },
        registerSignatureHelpProvider: (id: string) => { calls.signature.push(id); return { dispose() {} } },
        CompletionItemKind: { Function: 1 }, CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      },
      editor: { defineTheme: () => {}, setModelMarkers: (...a: unknown[]) => calls.markers.push(a) },
    }
    return { m: m as unknown as Parameters<typeof registerQueryLanguages>[0], calls }
  }

  it('makes one completion provider for the four languages, however many boxes mount', () => {
    const { m, calls } = fakeMonaco()
    registerQueryLanguages(m, () => '#fff')
    registerQueryLanguages(m, () => '#fff')
    expect(calls.providers).toBe(1)
    // the function-argument help: one provider each for PromQL and LogQL, not one per box
    expect(calls.signature).toEqual(['promql', 'logql'])
    expect(calls.languages).toEqual(['promql', 'logql', 'logsql', 'traceql'])
  })

  it('the word lists hold what the languages\' documents list (approx_topk, the trace scope) and not what they do not', () => {
    expect(LANGUAGES.loki.functions).toContain('approx_topk')
    expect(LANGUAGES.loki.keywords).not.toContain('distinct')
    expect(LANGUAGES.tempo.keywords).toContain('trace')
    expect(LANGUAGES.tempo.keywords).not.toContain('parent')
    expect(LANGUAGES.tempo.tokenizer.root.some(([re]) => re.source.includes('~>'))).toBe(false)
  })

  it('sets the markers of a model under the one owner', () => {
    const { m, calls } = fakeMonaco()
    const model = {} as Parameters<typeof setQueryMarkers>[1]
    setQueryMarkers(m, model, [])
    expect(calls.markers).toEqual([[model, MARKER_OWNER, []]])
  })

  it('the one provider answers for the box of the model it is asked about, and for none once that box is let go', async () => {
    const { m, calls } = fakeMonaco()
    registerQueryLanguages(m, () => '#fff')
    const suggest = vi.fn(async () => ({ items: [{ kind: 'function', label: 'rate', insert: 'rate()', caret: 5 }] }))
    const failed = vi.fn()
    const off = attachQueryBox('inmemory://model/1', { store: () => 'prometheus', source: () => ({ suggest }) as unknown as CompletionSource, takeForce: () => false, failed })
    const model = (uri: string) => ({ uri: { toString: () => uri }, getValue: () => 'ra', getOffsetAt: () => 2, getPositionAt: (o: number) => ({ lineNumber: 1, column: o + 1 }) })
    const ask = (uri: string) => calls.provider!.provideCompletionItems(model(uri), { lineNumber: 1, column: 3 }, {}, { isCancellationRequested: false })

    expect((await ask('inmemory://model/1')).suggestions.map((s) => s.label)).toEqual(['rate'])
    expect(failed).toHaveBeenCalledWith('')
    // another model on the page is no box of ours
    expect((await ask('inmemory://model/2')).suggestions).toEqual([])
    expect(suggest).toHaveBeenCalledTimes(1)
    off()
    expect((await ask('inmemory://model/1')).suggestions).toEqual([])
    expect(suggest).toHaveBeenCalledTimes(1)
  })
})
