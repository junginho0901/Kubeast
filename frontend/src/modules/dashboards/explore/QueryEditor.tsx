import { EditorFrame } from '@/components/ui/EditorFrame'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type * as MonacoApi from 'monaco-editor'

import CodeEditor, { type Monaco } from '@/components/monaco/CodeEditor'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import type { QueryStore } from './completion'
import { recordRunInBrowser } from './history'
import { CHECK_DEBOUNCE_MS, CHECK_LANG, checkQuery, loadParser, type QueryProblem } from './queryCheck'
import { LANGUAGE_ID, attachQueryBox, themeOf, defineQueryThemes, registerQueryLanguages, setQueryMarkers } from './queryLanguages'
import { LINE_HEIGHT, PAD, bindQueryKeys, boxHeight, editorHeight } from './queryEditorRules'
import type { CompletionSource } from './source'

interface Props {
  store: QueryStore
  value: string
  onChange: (text: string) => void
  onRun: () => void
  source: CompletionSource
  label: string
  // the text over an empty box: a sans lead and an example in the box's own font, so Korean never stands in monospace
  placeholderLead: string
  placeholderExample: string
  // the keys of the box, said with it to a screen reader (aria-describedby) and shown in the help popover
  hint: string
  testId?: string
  // lines the box starts at: 2 for the panel editors, 1 for Explore
  minLines?: 1 | 2
}

const colour = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name)
const FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'

// A query in Monaco, the editor the console's Advanced Search already loads on first use (components/monaco/CodeEditor):
// one 32 px line that grows a line at a time to eight. Enter runs, Shift+Enter adds a line, and the suggestions are the
// store's own (queryLanguages.itemsAt, asked at the same moments as the textarea box asked them). monaco-editor is
// imported nowhere here as a value, so the first screen's bundle does not hold it.
export default function QueryEditor({ store, value, onChange, onRun, source, label, placeholderLead, placeholderExample, hint, testId, minLines = 1 }: Props) {
  const { t } = useTranslation()
  const mode = useColorMode()
  const colorMode = baseColorMode(mode)
  const path = `kubeast-query-${useId().replace(/[^A-Za-z0-9]/g, '')}`
  const [content, setContent] = useState(0)
  const [focused, setFocused] = useState(false)
  const [failed, setFailed] = useState('')
  const [monaco, setMonaco] = useState<Monaco | null>(null)
  // what the editor's own callbacks must read now: they are made once, at mount
  const live = useRef({ store, source, onRun })
  live.current = { store, source, onRun }
  const forced = useRef(false)
  const composing = useRef(false)
  const detach = useRef<() => void>(() => {})
  const unbind = useRef<{ dispose: () => void }>({ dispose: () => {} })

  // the colours follow the mode: the tokens are read again when it changes
  useEffect(() => {
    if (!monaco) return
    defineQueryThemes(monaco as unknown as typeof MonacoApi, colour)
    monaco.editor.setTheme(themeOf(baseColorMode(mode)))
  }, [monaco, mode])
  useEffect(() => () => { detach.current(); unbind.current.dispose() }, [])

  // the syntax check: after a pause in typing the query is parsed in the browser (the parser is loaded on first use) and
  // the place it stops being valid is marked in the box and said under it; while the pause runs the box says it will check
  const model = useRef<MonacoApi.editor.ITextModel | null>(null)
  const [problems, setProblems] = useState<QueryProblem[]>([])
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    if (!monaco || !model.current) return
    const m = monaco as unknown as typeof MonacoApi
    const target = model.current
    const show = (found: QueryProblem[]) => {
      setProblems(found)
      setChecking(false)
      if (target.isDisposed()) return
      setQueryMarkers(m, target, found.map((p) => {
        const a = target.getPositionAt(p.from)
        const b = target.getPositionAt(p.to)
        return {
          severity: m.MarkerSeverity.Error,
          message: t(`dashboards.explore.check.${p.key}`, p.params),
          startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column,
        }
      }))
    }
    if (value.trim() === '') { show([]); return }
    setChecking(true)
    let live = true
    const timer = setTimeout(() => {
      const lang = CHECK_LANG[store]
      void loadParser(lang).then((parser) => { if (live) show(checkQuery(value, parser, lang)) })
    }, CHECK_DEBOUNCE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [monaco, value, store, t])
  // the parser of the store is fetched when the box opens, so the AI's proposals can be checked at once
  useEffect(() => { void loadParser(CHECK_LANG[store]) }, [store])
  useEffect(() => () => {
    const target = model.current
    if (monaco && target && !target.isDisposed()) setQueryMarkers(monaco as unknown as typeof MonacoApi, target, [])
  }, [monaco])

  const height = editorHeight(content, minLines)

  return (
    <div className="relative min-w-0 flex-1">
      <EditorFrame
        kind="field"
        className={focused ? 'outline-2 -outline-offset-1 outline-(--ui-focus)' : ''}
        height={boxHeight(height)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        data-testid={testId}
        data-value={value}
        data-store={store}
      >
        {!value && placeholderExample && (
          <div className="pointer-events-none absolute inset-x-3 top-0 flex h-8 items-center gap-1.5 overflow-hidden whitespace-nowrap text-sm text-fg-neutral-muted" aria-hidden>
            <span className="shrink-0">{placeholderLead}</span>
            <span className="min-w-0 truncate font-mono">{placeholderExample}</span>
          </div>
        )}
        <CodeEditor
          height={height}
          path={path}
          language={LANGUAGE_ID[store]}
          theme={themeOf(colorMode)}
          value={value}
          onChange={(v) => onChange(v ?? '')}
          loading={<div className="h-7.5 px-3 py-1.25 font-mono text-sm leading-5 text-fg-neutral">{value}</div>}
          beforeMount={(m) => registerQueryLanguages(m as unknown as typeof MonacoApi, colour)}
          onMount={(editor, m) => {
            setMonaco(m)
            const run = () => {
              const { source: s, store: st, onRun: go } = live.current
              if (s.scope) recordRunInBrowser({ store: st, cluster: s.scope.cluster, source: s.scope.source }, editor.getValue())
              go()
            }
            const suggest = () => {
              forced.current = true
              editor.trigger('kubeast', 'editor.action.triggerSuggest', {})
            }
            // the keys are this editor's own actions, taken back when the box unmounts (queryEditorRules.bindQueryKeys)
            unbind.current.dispose()
            unbind.current = bindQueryKeys(editor, m, { run, suggest, newline: () => editor.trigger('kubeast', 'type', { text: '\n' }), composing: () => composing.current })
            editor.onDidCompositionStart(() => { composing.current = true })
            editor.onDidCompositionEnd(() => { composing.current = false })
            editor.onDidContentSizeChange((size) => setContent(size.contentHeight))
            setContent(editor.getContentHeight())
            // the language-wide providers (made once, queryLanguages.registerProviders) find this box by its model
            model.current = editor.getModel()
            const uri = model.current?.uri.toString()
            detach.current()
            if (uri) {
              detach.current = attachQueryBox(uri, {
                store: () => live.current.store,
                source: () => live.current.source,
                takeForce: () => { const f = forced.current; forced.current = false; return f },
                failed: setFailed,
              })
            }
          }}
          options={{
            ariaLabel: label,
            minimap: { enabled: false },
            lineNumbers: 'off',
            glyphMargin: false,
            folding: false,
            lineDecorationsWidth: 12,
            lineNumbersMinChars: 0,
            renderLineHighlight: 'none',
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            matchBrackets: 'always',
            fixedOverflowWidgets: true,
            overviewRulerLanes: 0,
            overviewRulerBorder: false,
            hideCursorInOverviewRuler: true,
            scrollbar: { vertical: content > height ? 'auto' : 'hidden', horizontal: 'hidden', alwaysConsumeMouseWheel: false },
            automaticLayout: true,
            fontSize: 14,
            lineHeight: LINE_HEIGHT,
            fontFamily: FONT,
            padding: { top: PAD, bottom: PAD },
            quickSuggestions: { other: true, comments: false, strings: true },
            quickSuggestionsDelay: 200,
            suggestOnTriggerCharacters: true,
            wordBasedSuggestions: 'off',
            suggest: { showWords: false, preview: false },
            parameterHints: { enabled: true, cycle: false },
            hover: { enabled: 'off' },
            contextmenu: false,
            links: false,
            occurrencesHighlight: 'off',
            selectionHighlight: false,
            autoClosingBrackets: 'never',
            autoClosingQuotes: 'never',
            autoSurround: 'never',
            bracketPairColorization: { enabled: false },
            guides: { indentation: false },
            tabFocusMode: true,
            stickyScroll: { enabled: false },
          }}
        />
      </EditorFrame>
      <p className="sr-only">{hint}</p>
      {/* one line kept for the check's state, so "checking" and a problem never push what is below */}
      <div className="mt-1 h-[1rem] overflow-hidden text-xs leading-4" role="status">
        {checking
          ? <p className="truncate text-fg-neutral-muted" data-testid="explore-query-checking">{t('dashboards.explore.check.checking')}</p>
          : problems.length > 0 && (
            <p className="truncate text-fg-critical" data-testid="explore-query-problem">
              {t(`dashboards.explore.check.${problems[0].key}`, problems[0].params)}
            </p>
          )}
      </div>
      {failed && <p className="mt-1 text-xs text-fg-critical" data-testid="explore-suggestions-failed">{t('dashboards.explore.suggestionsFailed', { reason: failed })}</p>}
    </div>
  )
}
