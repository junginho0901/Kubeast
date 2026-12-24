import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, HelpCircle } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { ListItem } from '@/components/ui/ListItem'
import Popover from '@/components/ui/Popover'
import type { QueryStore } from '../completion'
import { browserStorage, forScope, loadHistory, saveHistory, toggleStar, type HistoryEntry } from '../history'
import type { CompletionSource } from '../source'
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
  return (
    <ul id="explore-presets" className="flex flex-col gap-1" data-testid="explore-presets">
      {presets.map((p) => {
        const here = value.trim() === p.expr
        const check = <Check aria-hidden className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${here ? 'text-fg-brand' : 'invisible'}`} />
        return (
          <li key={p.id}>
            {p.href ? (
              <ListItem align="top" to={p.href} replace onClick={onPick} selected={here} data-testid={`trace-tab-${p.id}`} detail={p.hint} suffix={check}>{p.label}</ListItem>
            ) : (
              <ListItem align="top" onPress={() => { onUse?.(p.expr); onPick() }} aria-current={here ? 'true' : undefined} data-testid={`explore-example-${p.id}`} detail={p.hint} suffix={check}>{p.label}</ListItem>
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
  const historyRef = useRef<HTMLButtonElement>(null)
  const keysRef = useRef<HTMLButtonElement>(null)
  const presetsRef = useRef<HTMLButtonElement>(null)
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
      <IconButton size="tiny" pressed={e.starred} aria-label={t(e.starred ? 'dashboards.explore.tools.unstar' : 'dashboards.explore.tools.star')} onClick={() => star(e.query)} icon={e.starred ? '★' : '☆'} />
      <ListItem className="min-w-0 flex-1" title={e.query} onPress={() => onChange(e.query)}><span className="block truncate font-mono text-xs">{e.query}</span></ListItem>
    </li>
  )

  return (
    <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-2" data-testid="explore-tools">
        {scope && (
          <>
            <ActionButton ref={historyRef} size="xsmall" suffixIcon={<ChevronDown aria-hidden className="h-3.5 w-3.5" />} aria-expanded={open === 'history'} aria-controls="explore-history" onClick={() => show('history')} data-testid="explore-history-toggle">
              {t('dashboards.explore.tools.history')}
            </ActionButton>
            {open === 'history' && (
              <Popover anchorRef={historyRef} onClose={() => setOpen('')} aria-label={t('dashboards.explore.tools.history')} testId="explore-history" className="max-h-80 w-160 max-w-full p-3">
                <div id="explore-history">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <ActionButton size="xsmall" onClick={starCurrent} data-testid="explore-star-current">{t('dashboards.explore.tools.starCurrent')}</ActionButton>
                    {starEmpty && <span className="text-xs text-fg-neutral-muted" role="status" data-testid="explore-star-empty">{t('dashboards.explore.tools.starEmpty')}</span>}
                  </div>
                  <p className="mb-2 text-xs text-fg-neutral-muted">{t('dashboards.explore.tools.historyNote')}</p>
                  {mine.starred.length + mine.recent.length === 0 ? <p className="text-xs text-fg-neutral-muted">{t('dashboards.explore.tools.historyEmpty')}</p> : (
                    <ul className="flex flex-col gap-1">{[...mine.starred, ...mine.recent].map(row)}</ul>
                  )}
                </div>
              </Popover>
            )}
          </>
        )}
        {scope && <SavedViewTools store={store} source={source} value={value} />}
        {presets && presets.length > 0 && (
          <>
            <ActionButton ref={presetsRef} size="xsmall" suffixIcon={<ChevronDown aria-hidden className="h-3.5 w-3.5" />} aria-expanded={open === 'presets'} aria-controls="explore-presets" onClick={() => show('presets')} data-testid="explore-presets-toggle">
              {t('dashboards.explore.tools.presets')}
            </ActionButton>
            {open === 'presets' && (
              <Popover anchorRef={presetsRef} onClose={() => setOpen('')} aria-label={t('dashboards.explore.tools.presets')} className="max-h-80 w-160 max-w-full p-3">
                <PresetMenu presets={presets} value={value} onPick={() => setOpen('')} onUse={onChange} />
              </Popover>
            )}
          </>
        )}
        {(keys || hint) && (
          <>
            <ActionButton ref={keysRef} size="xsmall" prefixIcon={<HelpCircle aria-hidden className="h-3.5 w-3.5" />} aria-expanded={open === 'keys'} aria-controls="explore-keys" onClick={() => show('keys')} data-testid="explore-keys-toggle">
              {t('dashboards.explore.tools.help')}
            </ActionButton>
            {open === 'keys' && (
              <Popover anchorRef={keysRef} onClose={() => setOpen('')} aria-label={t('dashboards.explore.tools.help')} testId="explore-keys" className="max-h-80 w-160 max-w-full p-3">
                <div id="explore-keys" className="flex flex-col gap-2 text-xs text-fg-neutral">
                  {hint && <p data-testid="explore-store-hint">{hint}</p>}
                  <p data-testid="explore-grammar-help">{t(`dashboards.explore.check.grammar.${store}`)}</p>
                  {keys && <p>{keys}</p>}
                </div>
              </Popover>
            )}
          </>
        )}
    </div>
  )
}
