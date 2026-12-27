// What the code can say of a query the AI put in, without asking the model: what came back, what it counts, what was
// changed, and what looks wrong with the answer. It never says the answer is right.

import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'

import type { QueryStore } from '../../explore/completion'
import type { PanelResult } from '../../panels/common'
import { runChecks, withLabel, type CheckResult, type Finding, type Fix } from './checks'
import { readParts, type QueryParts as Parts } from './parts'
import { QueryDiff } from './QueryDiff'
import { QueryParts } from './QueryParts'
import { resultFacts, spanText } from './resultLine'
import type { MetricMeta } from './tree'
import { readUnit } from './unitOf'

export interface CardRead {
  result: PanelResult | null
  loading: boolean
  // the store's words, when the read failed
  error?: string
  refused?: boolean
  unavailable?: boolean
  cancelled?: boolean
  gap?: boolean
  fromMs: number
  toMs: number
  // seconds between the points that were asked for
  stepSeconds?: number
}

export interface AnswerCardProps {
  store: QueryStore
  query: string
  // the query the change started from: what was added and taken out is shown
  before?: string
  // the read of this query on screen; none when it was not run
  read?: CardRead | null
  // why it was not run, in words
  notRun?: string
  meta?: MetricMeta
  // writes a query the code corrected
  onFix?: (query: string) => void
  // the label names to pick from when the grouping label is not in the result
  labels?: (parts: Parts | null) => Promise<string[]>
  onAiFix?: () => void
  actions?: ReactNode
}

const LABELS_SHOWN = 20

export function AnswerCard({ store, query, before, read, notRun, meta, onFix, labels, onAiFix, actions }: AnswerCardProps) {
  const { t } = useTranslation()
  const headId = useId()
  const [seen, setSeen] = useState<{ of: string; parts: Parts | null; unit: string } | null>(null)
  const [checked, setChecked] = useState<{ of: string; result: CheckResult } | null>(null)
  const [picking, setPicking] = useState<{ of: string; fix: Extract<Fix, { id: 'pickLabel' }>; names: string[] } | null>(null)
  const metaKey = JSON.stringify(meta ?? {})
  useEffect(() => {
    let live = true
    void Promise.all([readParts(store, query), readUnit(store, query, meta)]).then(([parts, unit]) => { if (live) setSeen({ of: query, parts, unit }) })
    return () => { live = false }
    // meta is read through its text
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, query, metaKey])
  const result = read && !read.loading ? read.result : null
  useEffect(() => {
    let live = true
    void runChecks({
      store, query, meta, frames: result?.frames, stepSeconds: read?.stepSeconds, infos: result?.infos,
      logs: result ? { count: result.logs.length, truncated: result.logsTruncated } : undefined,
    }).then((r) => { if (live) setChecked({ of: query, result: r }) })
    return () => { live = false }
    // the result is one object for one read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, query, result, read?.stepSeconds, metaKey])

  const unit = seen?.of === query ? seen.unit : ''
  const facts = read && !read.loading ? resultFacts(read, unit) : null
  const findings = checked?.of === query ? checked.result.findings : []
  let line = ''
  if (read?.loading) line = t('dashboards.aiCard.running')
  else if (facts) {
    const span = spanText(read!.toMs - read!.fromMs)
    if (facts.kind === 'unavailable') line = t('dashboards.panel.noPrometheus')
    const key = facts.atLimit ? 'tracesAtLimit' : facts.kind === 'empty' && facts.partial ? 'partialEmpty' : facts.missing ? 'warnedEmpty' : facts.kind
    line ||= t(`dashboards.aiCard.${key}`, { count: facts.count, span, reason: facts.error, names: facts.names, interpolation: { escapeValue: false } })
    if (facts.top) line += ` · ${t('dashboards.aiCard.top', { value: facts.top.value, name: facts.top.name, interpolation: { escapeValue: false } })}`
    if (facts.more > 0) line += ` · ${t('dashboards.aiCard.more', { count: facts.more })}`
    if (facts.partial && facts.kind !== 'empty') line += ` · ${t('dashboards.aiCard.partial')}`
    if (facts.warned && !facts.missing) line += ` · ${t('dashboards.aiCard.warned')}`
  } else if (notRun) line = t('dashboards.aiCard.notRun', { reason: notRun })

  const press = async (finding: Finding, fix: Fix) => {
    if (fix.id === 'aiFix') return onAiFix?.()
    if (fix.id !== 'pickLabel') return onFix?.(fix.query)
    const names = await labels?.(seen?.parts ?? null).catch(() => [])
    setPicking({ of: `${query} ${finding.code}`, fix, names: (names ?? []).filter((n) => n !== finding.params.label && !n.startsWith('__')).slice(0, LABELS_SHOWN) })
  }
  // the region is there empty first: text that comes with it is not read out
  const [said, setSaid] = useState('')
  useEffect(() => { setSaid(line) }, [line])
  const lineRef = useRef<HTMLParagraphElement>(null)
  // a pressed button that goes away takes the focus with it: it goes to the line that says what happened
  const keepFocus = (e: MouseEvent) => {
    const button = (e.target as HTMLElement).closest?.('button')
    if (button) setTimeout(() => { if (button.isConnected === false) lineRef.current?.focus() }, 0)
  }
  const offered = (fix: Fix) => (fix.id === 'aiFix' ? !!onAiFix : fix.id === 'pickLabel' ? !!onFix && !!labels : !!onFix)

  return (
    <section className="flex min-w-0 flex-col gap-1 rounded-md border border-stroke-neutral-weak p-2" aria-labelledby={headId} data-testid="ai-card" onClickCapture={keepFocus}>
      <h3 id={headId} className="sr-only">{t('dashboards.aiCard.title')}</h3>
      <p ref={lineRef} tabIndex={-1} role="status" className="text-sm text-fg-neutral wrap-anywhere" data-testid="ai-card-result">{said}</p>
      {findings.map((f) => (
        <div key={f.code} className="flex flex-wrap items-center gap-2" data-testid={`ai-card-check-${f.code}`}>
          <p role="status" className="text-xs text-fg-neutral-muted wrap-anywhere">{t(`dashboards.aiChecks.${f.code}`, { ...f.params, interpolation: { escapeValue: false } })}</p>
          {f.fixes.filter(offered).map((fix) => (
            <ActionButton key={fix.id} size="xsmall" onClick={() => void press(f, fix)} data-testid={`ai-card-fix-${fix.id}`}>{t(`dashboards.aiChecks.fix.${fix.id}`)}</ActionButton>
          ))}
          {picking?.of === `${query} ${f.code}` && (
            <div role="group" aria-label={t('dashboards.aiChecks.fix.pickLabel')} className="flex flex-wrap gap-1">
              {picking.names.length === 0 && <span className="text-xs text-fg-neutral-muted">{t('dashboards.aiCard.noLabels')}</span>}
              {picking.names.map((n) => <ActionButton key={n} size="xsmall" onClick={() => { setPicking(null); onFix?.(withLabel(query, picking.fix, n)) }}>{n}</ActionButton>)}
            </div>
          )}
        </div>
      ))}
      {checked?.of === query && checked.result.unchecked && <p className="text-xs text-fg-neutral-muted" data-testid="ai-card-unchecked">{t('dashboards.aiChecks.unchecked')}</p>}
      {result?.infos?.map((i) => <p key={i} className="text-xs text-fg-neutral-muted wrap-anywhere" data-testid="ai-card-info">{i}</p>)}
      {before !== undefined && before.trim() !== '' && <QueryDiff before={before} after={query} />}
      {seen?.of === query && <QueryParts parts={seen.parts} />}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </section>
  )
}
