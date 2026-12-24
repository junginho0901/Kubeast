import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Check, ChevronDown, HelpCircle } from 'lucide-react'

import { useDismiss } from '@/hooks/useDismiss'
import type { QueryStore } from '../completion'
import { browserStorage, forScope, loadHistory, saveHistory, toggleStar, type HistoryEntry } from '../history'
import type { CompletionSource } from '../source'
import { CTL } from '../controls'
import { POPOVER } from '../popover'
import SavedViewTools from '../savedViews/SavedViewTools'

interface Props {
  store: QueryStore
  source: CompletionSource
  value: string
  onChange: (text: string) => void
  // the keys of the query box and how the store draws a query: two lines of one help popover, from a button at the end of the row
  keys?: string
  hint?: string
  // premade queries (Traces): a menu whose pick is an address change
  presets?: Preset[]
}

export interface Preset {
  id: string
  label: string
  hint: string
  // an address change (Traces' premade queries); without one the pick writes `expr` into the query box (example queries)
  href?: string
  expr: string
}

type Open = '' | 'history' | 'keys' | 'presets'

// The premade queries: each is a link to the screen's address with that query, the one in the box marked with a check.
export function PresetMenu({ presets, value, onPick, onUse }: { presets: Preset[]; value: string; onPick: () => void; onUse?: (expr: string) => void }) {
  const row = 'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400'
  return (
    <ul id="explore-presets" className={`${POPOVER} flex flex-col gap-1`} data-testid="explore-presets">
      {presets.map((p) => {
        const here = value.trim() === p.expr
        const body = (
          <>
            <Check aria-hidden className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${here ? 'text-primary-400' : 'invisible'}`} />
            <span className="flex min-w-0 flex-col">
              <span className="text-sm text-ink">{p.label}</span>
              <span className="text-xs text-slate-400">{p.hint}</span>
            </span>
          </>
        )
        return (
          <li key={p.id}>
            {p.href ? (
              <Link to={p.href} replace onClick={onPick} className={row} aria-current={here ? 'true' : undefined} data-testid={`trace-tab-${p.id}`}>{body}</Link>
            ) : (
              <button type="button" onClick={() => { onUse?.(p.expr); onPick() }} className={row} aria-current={here ? 'true' : undefined} data-testid={`explore-example-${p.id}`}>{body}</button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

// The tools of Explore's query card, the left of its head row: the browser's history with its stars, the saved views and
// the keys of the box. All of them are closed until a button is pressed and read nothing before that, and each opens over
// what is under the row (a popover). The builder is the card's Code | Builder switch, not part of this row.
export default function QueryTools({ store, source, value, onChange, keys, hint, presets }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<Open>('')
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [starEmpty, setStarEmpty] = useState(false)
  const historyRef = useRef<HTMLDivElement>(null)
  const keysRef = useRef<HTMLDivElement>(null)
  const presetsRef = useRef<HTMLDivElement>(null)
  useDismiss(open === 'history', historyRef, (o) => { if (!o) setOpen('') })
  useDismiss(open === 'keys', keysRef, (o) => { if (!o) setOpen('') })
  useDismiss(open === 'presets', presetsRef, (o) => { if (!o) setOpen('') })
  const scope = source.scope ? { store, cluster: source.scope.cluster, source: source.scope.source } : null
  if (!scope && !keys && !hint && !presets?.length) return null

  const show = (what: Open) => {
    if (open === what) return setOpen('')
    if (what === 'history') {
      setEntries(loadHistory(browserStorage()))
      setStarEmpty(false)
    }
    setOpen(what)
  }
  const starCurrent = () => {
    if (value.trim() === '') return setStarEmpty(true)
    setStarEmpty(false)
    star(value, loadHistory(browserStorage()))
  }
  const star = (query: string, base: HistoryEntry[] = loadHistory(browserStorage())) => {
    if (!scope) return
    const next = toggleStar(base, scope, query, Date.now())
    saveHistory(browserStorage(), next)
    setEntries(next)
  }
  const mine = scope ? forScope(entries, scope) : { starred: [], recent: [] }
  const row = (e: HistoryEntry) => (
    <li key={`${e.starred}-${e.query}`} className="flex items-center gap-2 text-xs" data-testid="explore-history-row">
      <button type="button" className="shrink-0 text-slate-300 hover:text-ink" aria-pressed={e.starred} aria-label={t(e.starred ? 'dashboards.explore.tools.unstar' : 'dashboards.explore.tools.star')} onClick={() => star(e.query)}>{e.starred ? '★' : '☆'}</button>
      <button type="button" className="min-w-0 flex-1 truncate text-left font-mono text-ink hover:underline" title={e.query} onClick={() => onChange(e.query)}>{e.query}</button>
    </li>
  )

  return (
    <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-2" data-testid="explore-tools">
        {scope && (
          <div ref={historyRef} className="contents">
            <button type="button" className={CTL} aria-expanded={open === 'history'} aria-controls="explore-history" onClick={() => show('history')} data-testid="explore-history-toggle">
              {t('dashboards.explore.tools.history')}
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            </button>
            {open === 'history' && (
              <div id="explore-history" className={POPOVER} data-testid="explore-history">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <button type="button" className={CTL} onClick={starCurrent} data-testid="explore-star-current">{t('dashboards.explore.tools.starCurrent')}</button>
                  {starEmpty && <span className="text-xs text-slate-300" role="status" data-testid="explore-star-empty">{t('dashboards.explore.tools.starEmpty')}</span>}
                </div>
                <p className="mb-2 text-xs text-slate-400">{t('dashboards.explore.tools.historyNote')}</p>
                {mine.starred.length + mine.recent.length === 0 ? <p className="text-xs text-slate-400">{t('dashboards.explore.tools.historyEmpty')}</p> : (
                  <ul className="flex flex-col gap-1">{[...mine.starred, ...mine.recent].map(row)}</ul>
                )}
              </div>
            )}
          </div>
        )}
        {scope && <SavedViewTools store={store} source={source} value={value} />}
        {presets && presets.length > 0 && (
          <div ref={presetsRef} className="contents">
            <button type="button" className={CTL} aria-expanded={open === 'presets'} aria-controls="explore-presets" onClick={() => show('presets')} data-testid="explore-presets-toggle">
              {t('dashboards.explore.tools.presets')}
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            </button>
            {open === 'presets' && <PresetMenu presets={presets} value={value} onPick={() => setOpen('')} onUse={onChange} />}
          </div>
        )}
        {(keys || hint) && (
          <div ref={keysRef} className="contents">
            <button type="button" className={CTL} aria-expanded={open === 'keys'} aria-controls="explore-keys" onClick={() => show('keys')} data-testid="explore-keys-toggle">
              <HelpCircle aria-hidden className="h-3.5 w-3.5" />
              {t('dashboards.explore.tools.help')}
            </button>
            {open === 'keys' && (
              <div id="explore-keys" className={`${POPOVER} flex flex-col gap-2 text-xs text-ink`} data-testid="explore-keys">
                {hint && <p data-testid="explore-store-hint">{hint}</p>}
                <p data-testid="explore-grammar-help">{t(`dashboards.explore.check.grammar.${store}`)}</p>
                {keys && <p>{keys}</p>}
              </div>
            )}
          </div>
        )}
    </div>
  )
}
