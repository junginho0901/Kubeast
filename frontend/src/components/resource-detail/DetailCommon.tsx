import { Children, type ComponentProps, type ReactNode, type HTMLAttributes, type ThHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { useAIContext } from '@/hooks/useAIContext'
import { useHoverTip } from '@/hooks/useHoverTip'
import { FieldDocHint } from '@/components/ui/Tooltip'
import { Badge, StatusBadge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { TagGroup } from '@/components/ui/TagGroup'
import { ValueChip } from '@/components/ui/ValueChip'
import { TONE_TEXT } from '@/components/ui/badgeTone'
import type { LabelValues } from './detailLabel'
import { fmtRel } from './detailFormat'
import { usePagination } from './usePagination'
import { useDetailLabel, useDetailSection } from './useDetailLabel'
import { TipBox } from '@/components/ui/Tooltip'
import { conditionTone } from '@/components/ui/badgeTone'

/* ── Shared UI primitives for resource detail views ── */

// Table header whose string child goes through the detail label catalog
// (see useDetailLabel: descriptive labels in Korean, Kubernetes names unchanged).
export function Th({ children, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  const dl = useDetailLabel()
  return <th {...rest}>{typeof children === 'string' ? dl(children) : children}</th>
}

// Drawer text through the same catalog: <Tx>No data</Tx>, or with placeholders
// <Tx text="Showing first {{n}} of {{total}}" values={{ n, total }} />.
export function Tx({ children, text, values }: { children?: string; text?: string; values?: LabelValues }) {
  const dl = useDetailLabel()
  return <>{dl(text ?? children ?? '', values)}</>
}

// Placeholder for an empty list or section ("없음" in Korean); an empty cell shows "-".
export function NoneText({ className = 'text-fg-neutral-muted text-xs' }: { className?: string }) {
  const dl = useDetailLabel()
  return <span className={className}>{dl('None')}</span>
}

type SectionResultProps = Omit<ComponentProps<typeof ResultSection>, 'title' | 'tone' | 'size' | 'icon'>

// A drawer section's own state at the drawer's height: the read on its way, failed, or nothing to show.
export function SectionLoading({ label, testId = 'section-loading', className = '' }: { label?: ReactNode; testId?: string; className?: string }) {
  const dl = useDetailLabel()
  return <LoadingSection size={24} label={label ?? dl('Loading...')} testId={testId} className={`py-3 ${className}`} />
}

export function SectionFailed({ children, className = '', ...rest }: SectionResultProps) {
  return <ResultSection {...rest} size="small" tone="critical" title={children} className={`items-start px-0 text-left ${className}`} />
}

export function SectionEmpty({ children, className = '', ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  const dl = useDetailLabel()
  return <p {...rest} className={`text-xs text-fg-neutral-muted ${className}`}>{children ?? dl('None')}</p>
}

// What a drawer says in place of its object when the caller may not see it (403) or it is gone (404) — the same
// notice for every kind, whether the drawer or the kind's own view read it; the floating chat is told the same.
export function ObjectUnreadable({ kind, name, namespace, notFound = false }: { kind: string; name: string; namespace?: string; notFound?: boolean }) {
  const { t } = useTranslation()
  useAIContext({
    source: 'DetailUnreadable',
    summary: `${kind} ${namespace ? `${namespace}/` : ''}${name} — ${notFound ? 'not found (may have been deleted)' : 'no permission to view'}`,
    data: { kind, name, namespace, unreadable: notFound ? 'not_found' : 'forbidden' },
  }, [kind, name, namespace, notFound])
  return (
    <Callout tone="warning" data-testid="detail-unreadable">
      {notFound
        ? t('common.objectNotFound', { defaultValue: 'This object does not exist; it may have been deleted.' })
        : t('common.objectForbidden', { defaultValue: 'You are not allowed to see this object.' })}
    </Callout>
  )
}

// titleValues fill {{placeholders}} in the title ("Used by Pods ({{n}})").
export function InfoSection({ title, titleValues, children, actions }: { title: string; titleValues?: LabelValues; children: ReactNode; actions?: ReactNode }) {
  const ds = useDetailSection()
  return (
    <div data-detail-section="" className="border-t border-stroke-neutral-muted pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p className="text-lg font-semibold text-fg-neutral">{ds(title, titleValues)}</p>
        {actions}
      </div>
      {children}
    </div>
  )
}

// Values are data and stay as they are, except the Yes / No the views print for booleans.
const isYesNo = (v: unknown): v is 'Yes' | 'No' => v === 'Yes' || v === 'No'

// asIs keeps a label someone else named (a CRD's printer column) as written, untranslated.
// field: where Kubernetes documents the row's field (a built-in kind's apiVersion and kind, the dotted path in its
// object); its text shows beside the label only when it was read.
export function InfoRow({ label, value, asIs, field }: { label: string; value: ReactNode; asIs?: boolean; field?: { apiVersion: string; kind: string; path: string; crd?: string } }) {
  const dl = useDetailLabel()
  return (
    <div data-detail-row="" className="grid grid-cols-1 md:grid-cols-[140px_minmax(0,1fr)] md:items-baseline gap-1 text-sm text-fg-neutral">
      <span className="text-xs text-fg-neutral-muted shrink-0 break-words">{asIs ? label : dl(label)}{field && <FieldDocHint {...field} />}</span>
      <span className="min-w-0 text-fg-neutral font-medium break-all">{isYesNo(value) ? dl(value) : typeof value === 'string' ? value.trim() || '-' : typeof value === 'number' ? value : value ?? '-'}</span>
    </div>
  )
}

export function InfoGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm text-fg-neutral">{children}</div>
}

export { StatusBadge }

const SUMMARY_TONE = { green: 'positive', amber: 'warning', red: 'critical', default: 'neutral' } as const

export function SummaryBadge({ label, value, color }: { label: string; value: string | number; color?: keyof typeof SUMMARY_TONE }) {
  const dl = useDetailLabel()
  return (
    <span data-summary-badge="" className={`inline-flex items-center gap-1 py-0.5 text-xs font-medium tabular-nums ${color && color !== 'default' ? TONE_TEXT[SUMMARY_TONE[color]] : 'text-fg-neutral'}`}>
      {dl(label)}: {isYesNo(value) ? dl(value) : value}
    </span>
  )
}

// A yes/no beside the summary badges: plain text, since a boolean is Yes/No text, not a badge
export function SummaryText({ label, value }: { label: string; value: string }) {
  const dl = useDetailLabel()
  return (
    <span data-summary-text="" className="inline-flex items-center gap-1 py-0.5 text-xs font-medium text-fg-neutral">
      {dl(label)}: {isYesNo(value) ? dl(value) : value}
    </span>
  )
}

// The summary badges and yes/no texts on one line.
export function SummaryRow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <TagGroup size="t2" className={`flex ${className}`} items={Children.toArray(children).map((label) => ({ label }))} />
}

// A tag's whole key and value show under it on hover and on keyboard focus (useHoverTip); its padding joins it to the
// tag, so the pointer can move onto it. Screen readers read the tag's own text, which is never cut.
export function KeyValueTags({ data, emptyText = 'None' }: { data?: Record<string, string>; emptyText?: string }) {
  const dl = useDetailLabel()
  const tip = useHoverTip<string>()
  const entries = data ? Object.entries(data) : []
  if (entries.length === 0) return <span className="text-fg-neutral-muted text-xs">{dl(emptyText)}</span>
  return (
    <div className="flex flex-wrap gap-2 text-xs text-fg-neutral">
      {entries.map(([key, value]) => (
        <ValueChip
          key={`${key}=${value}`}
          data-detail-tag=""
          tabIndex={0}
          onMouseEnter={() => tip.enter(key)}
          // a tag drawn under a resting pointer has had no mouseenter
          onMouseMove={() => tip.enter(key)}
          onMouseLeave={tip.leave}
          onFocus={() => tip.focus(key)}
          onBlur={tip.blur}
          className="relative items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stroke-focus-ring"
        >
          <span className="font-mono text-fg-neutral max-w-[160px] truncate">{key}</span>
          <span className="mx-1 text-fg-neutral-muted" aria-hidden="true">:</span>
          <span className="max-w-[260px] truncate">{value}</span>
          <span aria-hidden="true" data-detail-tag-tip="" className={`absolute left-0 top-full z-20 w-max max-w-[min(520px,calc(100vw-4rem))] pt-1 ${tip.shown === key ? 'block' : 'hidden'}`}>
            <TipBox className="block wrap-break-word">{`${key}: ${value}`}</TipBox>
          </span>
        </ValueChip>
      ))}
    </div>
  )
}

export function ConditionsTable({ conditions, podPhase }: { conditions: any[]; podPhase?: string }) {
  if (!conditions || conditions.length === 0) return <SectionEmpty />
  // A status that lags its spec reads true for an older generation; most kinds' conditions have no such field.
  const generationOf = (c: any) => c.observedGeneration ?? c.observed_generation
  const withGeneration = conditions.some((c: any) => generationOf(c) != null)
  return (
    <div className="overflow-x-auto">
      <Table size="dense" fixed className="min-w-[640px]" data-list-bounded="conditions of one object, one per type">
        <TableHead>
          <tr>
            <Th className={`text-left py-2 ${withGeneration ? 'w-[21%]' : 'w-[26%]'}`}>Type</Th>
            <Th className="text-left py-2 w-[12%]">Status</Th>
            <Th className={`text-left py-2 ${withGeneration ? 'w-[15%]' : 'w-[17%]'}`}>Reason</Th>
            <Th className={`text-left py-2 ${withGeneration ? 'w-[26%]' : 'w-[31%]'}`}>Message</Th>
            {withGeneration && <Th className="text-left py-2 w-[12%]">Observed generation</Th>}
            <Th className="text-left py-2 w-[14%]">Last transition</Th>
          </tr>
        </TableHead>
        <TableBody>
          {conditions.map((c: any, idx: number) => (
            <tr key={`${c.type}-${idx}`} className="text-fg-neutral">
              <td className="py-2 pr-2 font-medium break-all whitespace-normal align-top">{c.type || '-'}</td>
              <td className="py-2 pr-2 whitespace-nowrap align-top"><StatusBadge status={c.status} tone={conditionTone(c.type || '', c.status, c.reason, podPhase)} /></td>
              <td className="py-2 pr-2 wrap-break-word whitespace-normal align-top">{c.reason || '-'}</td>
              <td className="py-2 pr-2 wrap-break-word whitespace-normal align-top">{c.message || '-'}</td>
              {withGeneration && <td className="py-2 pr-2 whitespace-nowrap align-top">{generationOf(c) ?? '-'}</td>}
              <td className="py-2 pr-2 whitespace-nowrap align-top">{fmtRel(c.lastTransitionTime || c.last_transition_time)}</td>
            </tr>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

// Every event, ten to a page (kubectl describe lists them all)
export function EventsTable({ events }: { events: any[] }) {
  const { items: paged, page, nav } = usePagination(Array.isArray(events) ? events : [], 10)
  if (!events || events.length === 0) return <SectionEmpty />
  const badge = (type?: string | null) => {
    const t = (type || '').toLowerCase()
    if (t.includes('warning')) return 'warning'
    if (t.includes('error') || t.includes('failed')) return 'critical'
    return 'informative'
  }
  return (
    <div className="overflow-x-auto">
      <Table size="dense" fixed className="min-w-[620px]">
        <TableHead>
          <tr>
            <Th className="text-left py-2 w-[12%]">Type</Th>
            <Th className="text-left py-2 w-[18%]">Reason</Th>
            <Th className="text-left py-2 w-[44%]">Message</Th>
            <Th className="text-left py-2 w-[14%]">Last seen</Th>
            <Th className="text-left py-2 w-[12%]">Count</Th>
          </tr>
        </TableHead>
        <TableBody>
          {paged.map((e: any, idx: number) => (
            <tr key={`${e.reason}-${(page - 1) * 10 + idx}`} className="text-fg-neutral">
              <td className="py-2 pr-2"><Badge tone={badge(e.type)}>{e.type || '-'}</Badge></td>
              <td className="py-2 pr-2 align-top"><span className="block wrap-break-word whitespace-normal">{e.reason || '-'}</span></td>
              <td className="py-2 pr-2 align-top"><span className="block wrap-break-word whitespace-normal">{e.message || '-'}</span></td>
              <td className="py-2 pr-2">{fmtRel(e.last_timestamp || e.lastTimestamp || e.first_timestamp || e.firstTimestamp)}</td>
              <td className="py-2 pr-2">{e.count ?? 1}</td>
            </tr>
          ))}
        </TableBody>
      </Table>
      {nav}
    </div>
  )
}

// Every drawer's Events section, drawn with or without events: the events ("None" when there are none), "Loading..."
// until they come, and otherwise that they could not be read (the describe's events_error) — never "None" unread.
export function EventsSection({ events, error, loading, title = 'Events' }: { events: unknown; error?: unknown; loading?: boolean; title?: string }) {
  const dl = useDetailLabel()
  const reason = typeof error === 'string' ? error.trim() : ''
  let body: ReactNode
  // events beside a reason are the ones read before (keepEvents)
  if (Array.isArray(events)) body = (
    <>
      {reason && <Callout tone="warning" role="alert" data-testid="events-read-before" className="mb-2">{dl('Could not read the events again: {{error}}. Showing the events read before.', { error: reason })}</Callout>}
      <EventsTable events={events} />
    </>
  )
  else if (loading) body = <SectionLoading />
  else body = <SectionFailed>{reason ? dl('Could not load the events: {{error}}', { error: reason }) : dl('Could not load the events.')}</SectionFailed>
  return <InfoSection title={title}>{body}</InfoSection>
}

export function UsageCard({ label, value, percent, color }: { label: string; value: string; percent: number; color: string }) {
  const dl = useDetailLabel()
  return (
    <div className="border-l border-stroke-neutral-muted px-4 py-2">
      <p className="text-xs text-fg-neutral-muted">{dl(label)}</p>
      <p className="text-base text-fg-neutral mt-1">{value}</p>
      <div data-usage-track="" className="mt-3 w-full h-2.5 bg-bg-layer-default rounded-full overflow-hidden">
        <div className="h-full rounded-full" style={{ width: `${Math.min(Math.max(percent, 0), 100)}%`, backgroundColor: color }} />
      </div>
    </div>
  )
}
