import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LinkButton } from '@/components/ui/LinkButton'
import type { AnalysisBand } from './bands'
import { worstFirst, type HealthSegment, type Severity } from './health'
import { formatTime } from '../../zoneTime'

/** The words a screen reader gets for the bands the canvas shows. */
export function AnalysisBandsNote({ bands }: { bands: AnalysisBand[] }) {
  const { t } = useTranslation()
  if (bands.length === 0) return null
  const names = [...new Set(bands.map((b) => b.series))]
  return <span data-testid="analysis-bands-note">{` ${t('dashboards.analysis.bandsSummary', { count: bands.length, series: names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '') })}`}</span>
}

const SEVERITY_KEY: Record<Severity, string> = {
  ok: 'dashboards.analysis.health.levelOk',
  warn: 'dashboards.analysis.health.levelWarn',
  crit: 'dashboards.analysis.health.levelCrit',
  none: 'dashboards.analysis.health.levelNone',
}
const SEVERITY_CLASS: Record<Severity, string> = {
  ok: 'bg-state-ok/50',
  warn: 'bg-state-warn/70',
  crit: 'bg-state-crit/70',
  none: 'bg-bg-neutral-solid-muted/30',
}
const clock = (s: number): string => formatTime(s * 1000)
// the question written for the AI carries the zone with the time
const utcClock = (s: number): string => new Date(s * 1000).toISOString().replace('T', ' ').slice(0, 19) + 'Z'

/**
 * The health strip of a panel: one cell per stretch, as wide as its time. Pressing a cell hands its two times to `onPick`
 * (the view shows that stretch); a stretch past a limit has an Investigate button that only fills the chat draft through
 * `ask`. Nothing is read or asked here.
 */
export function HealthStrip({ segments, title, onPick, ask, selected }: {
  segments: HealthSegment[]
  title: string
  // the cell shown as chosen when the caller keeps it; otherwise the strip keeps it
  selected?: number | null
  onPick?: (range: { from: number; to: number }) => void
  ask?: (text: string) => void
}) {
  const { t } = useTranslation()
  const [own, setOpen] = useState<number | null>(null)
  const open = selected !== undefined ? selected : own
  if (segments.length === 0) return null
  const start = segments[0].from
  const span = Math.max(1, segments[segments.length - 1].to - start)
  const worst = worstFirst(segments, 1)[0]
  const bad = segments.filter((s) => s.level > 0).length
  const named = (s: HealthSegment) => (s.series ? ` (${s.series})` : '')
  const picked = open !== null ? segments[open] : undefined
  return (
    <div data-testid="health-strip" className="mt-2.5 mb-1.5">
      <div role="list" aria-label={t('dashboards.analysis.health.title')} className="flex h-3 w-full">
        {segments.map((s, i) => (
          <button
            key={`${s.from}-${i}`}
            role="listitem"
            type="button"
            data-severity={s.severity}
            aria-pressed={open === i}
            title={t('dashboards.analysis.health.segment', { level: t(SEVERITY_KEY[s.severity]), from: clock(s.from), to: clock(s.to), series: named(s) })}
            aria-label={t('dashboards.analysis.health.segment', { level: t(SEVERITY_KEY[s.severity]), from: clock(s.from), to: clock(s.to), series: named(s) })}
            className={`relative h-full min-w-[2px] first:rounded-l-full last:rounded-r-full after:w-full ${SEVERITY_CLASS[s.severity]} ${open === i ? 'outline-2 -outline-offset-2 outline-(--ui-fg)' : ''}`}
            style={{ flexGrow: Math.max(0.001, s.to - s.from) / span, flexBasis: 0 }}
            onClick={() => { setOpen(i); onPick?.({ from: s.from, to: s.to }) }}
          />
        ))}
      </div>
      <span data-testid="health-summary" className="sr-only">
        {bad === 0 ? t('dashboards.analysis.health.allOk') : t('dashboards.analysis.health.summary', { count: bad, from: clock(worst.from) })}
      </span>
      {picked && picked.level > 0 && ask && (
        <LinkButton
          size="xs"
          data-testid="health-investigate"
          className="mt-1 block"
          onClick={() => ask(t('dashboards.analysis.health.investigateDraft', { title, level: t(SEVERITY_KEY[picked.severity]), from: utcClock(picked.from), to: utcClock(picked.to), series: named(picked), interpolation: { escapeValue: false } }))}
        >
          {t('dashboards.analysis.health.investigate')}
        </LinkButton>
      )}
    </div>
  )
}
