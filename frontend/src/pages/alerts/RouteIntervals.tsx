import { useContext, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import HoverCard from '@/components/ui/HoverCard'
import { widthBesideSplit } from '@/components/ui/anchored'
import { LayerContext } from '@/hooks/menuLayer'
import { LinkButton } from '@/components/ui/LinkButton'
import type { IntervalState, TimeHold } from '@/services/api/alertInbox'
import { formatTime } from '@/utils/time'

// The time intervals of one route: whether they hold its notifications, as of the time the server worked it out, and
// each name with its definition on hover and keyboard focus. Nothing is worked out or read again here: once a change
// the server foresaw is past, the state is said to be old.

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

function useTr(): Tr {
  const { t } = useTranslation()
  return (key, fallback, opts) => t(`alertInbox.routing.interval.${key}`, { defaultValue: fallback, ...opts })
}

const HOLD_CLASS: Record<TimeHold['state'], string> = {
  held: 'text-fg-warning-contrast',
  not_held: 'text-fg-neutral',
  unknown: 'text-fg-neutral-muted',
}

function holdText(tr: Tr, state: TimeHold['state']) {
  if (state === 'held') return tr('held', 'held by time now')
  if (state === 'not_held') return tr('notHeld', 'not held by time')
  return tr('unknownHold', 'not known whether time holds it')
}

function noteText(tr: Tr, code?: string, note?: string, names?: string[]) {
  return code ? tr(`note_${code}`, note ?? '', { names: names?.join(', ') }) : note
}

export function IntervalDetail({ name, state, storeNow }: { name: string; state?: IntervalState; storeNow?: number }) {
  const tr = useTr()
  if (!state) return <span>{tr('noDefinition', 'No definition was given for {{name}}.', { name })}</span>
  // past the change the server foresaw, neither the state nor "changes at" still holds
  const passed = !!state.next_change && storeNow !== undefined && Date.parse(state.next_change) <= storeNow
  const nowText = passed ? tr('passedState', 'may have changed since it was read') : state.now === 'in' ? tr('in', 'inside it now') : state.now === 'out' ? tr('out', 'outside it now') : tr('unknown', 'not known')
  return (
    <>
      <span className="block font-medium">{name}: {nowText}</span>
      {(state.definition ?? []).map((p, i) => (
        <span key={i} className="mt-1 block font-mono">
          {p.times?.length ? <span className="block">times: {p.times.map((r) => `${r.start_time}-${r.end_time}`).join(', ')}</span> : null}
          {(['weekdays', 'days_of_month', 'months', 'years'] as const).map((k) => (p[k]?.length ? <span key={k} className="block">{k}: {p[k]?.join(', ')}</span> : null))}
          <span className="block">location: {p.location}</span>
          {p.local_time && <span className="block text-fg-neutral-muted">{tr('clock', 'clock there')}: {p.local_time}</span>}
        </span>
      ))}
      {state.definition?.length ? null : <span className="mt-1 block">{tr('noPeriod', 'No time is listed.')}</span>}
      {state.next_change && <span className="mt-1 block">{passed ? tr('wasToChange', 'was to change at {{time}}', { time: formatTime(state.next_change) }) : tr('nextChange', 'changes at {{time}}', { time: formatTime(state.next_change) })}</span>}
      {state.never_again && <span className="mt-1 block">{tr('never', 'it cannot be inside again')}</span>}
      {state.note && <span className="mt-1 block text-fg-neutral-muted">{noteText(tr, state.note_code, state.note)}</span>}
    </>
  )
}

function IntervalName({ name, state, storeNow }: { name: string; state?: IntervalState; storeNow?: number }) {
  const [at, setAt] = useState<{ top?: number; bottom?: number; left: number } | null>(null)
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  // the box takes no focus: the arrow keys on the name scroll it when it is longer than it can show
  const onKey = (e: KeyboardEvent) => {
    if (!at) return
    if (e.key === 'Escape') { e.stopPropagation(); setAt(null) }
    const step = e.key === 'ArrowDown' ? 40 : e.key === 'ArrowUp' ? -40 : 0
    if (step && box.current && box.current.scrollHeight > box.current.clientHeight) { e.preventDefault(); box.current.scrollTop += step }
  }
  // fixed to the window: the table scrolls sideways and would cut a box placed inside it. It touches the name, so the
  // pointer reaches it, and opens upwards in the lower half of the window.
  const onPage = useContext(LayerContext) === null
  const open = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.left, widthBesideSplit(r.left, onPage) - 328))
    setAt(r.top > window.innerHeight / 2 ? { bottom: window.innerHeight - r.top, left } : { top: r.bottom, left })
  }
  return (
    <span className="inline-block" onMouseEnter={(e) => open(e.currentTarget)} onMouseLeave={() => setAt(null)}>
      <LinkButton
        tone="neutral"
        className="inline-flex min-h-6 items-center break-all text-left underline decoration-dotted"
        aria-describedby={id}
        onFocus={(e) => open(e.currentTarget)}
        onBlur={() => setAt(null)}
        onKeyDown={onKey}
        data-testid="routing-interval-name"
      >
        {name}
      </LinkButton>
      <HoverCard interactive id={id} role="tooltip" hidden={!at} style={{ position: 'fixed', zIndex: 30, ...at }} className="w-80 max-w-[90vw] p-2 text-xs font-normal text-fg-neutral break-words" data-testid="routing-interval-detail">
        <div ref={box} className="max-h-[45vh] overflow-y-auto">
          <IntervalDetail name={name} state={state} storeNow={storeNow} />
        </div>
      </HoverCard>
    </span>
  )
}

export function RouteIntervals({ mute, active, hold, intervals, evaluatedAt, storeNow }: {
  mute?: string[]
  active?: string[]
  hold?: TimeHold
  intervals?: IntervalState[]
  evaluatedAt?: string
  storeNow?: number
}) {
  const { t } = useTranslation()
  const tr = useTr()
  if (!mute?.length && !active?.length) return <>-</>
  const list = (label: string, names: string[]) => (
    <span className="block">
      {label}: {names.map((n, i) => <span key={n}>{i > 0 ? ', ' : ''}<IntervalName name={n} state={intervals?.find((s) => s.name === n)} storeNow={storeNow} /></span>)}
    </span>
  )
  const used = [...(mute ?? []), ...(active ?? [])]
  // the first change foreseen for this route's intervals that is now past: what was worked out before it is old
  const passed = (intervals ?? [])
    .filter((s) => used.includes(s.name) && s.next_change && storeNow !== undefined && Date.parse(s.next_change) <= storeNow)
    .map((s) => s.next_change!)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  return (
    <>
      {mute?.length ? list(t('alertInbox.routing.mute', { defaultValue: 'mute' }), mute) : null}
      {active?.length ? list(t('alertInbox.routing.active', { defaultValue: 'active' }), active) : null}
      {hold && (passed
        ?<span className="block font-medium text-fg-neutral-muted" data-testid="routing-hold">{tr('passed', 'may have changed at {{time}}: read it again', { time: formatTime(passed) })}</span>
        : (
          <span className={`block font-medium ${HOLD_CLASS[hold.state]}`} data-testid="routing-hold">
            {holdText(tr, hold.state)}
            {hold.state !== 'not_held' && hold.by?.length ? ` (${hold.by.join(', ')})` : ''}
            {hold.source === 'store' ? ` · ${tr('byStore', 'as the store marked it')}` : ''}
          </span>
        ))}
      {hold && !passed && evaluatedAt && <span className="block text-fg-neutral-muted" data-testid="routing-hold-asof">{tr('asOf', 'as of {{time}}', { time: formatTime(evaluatedAt) })}</span>}
      {hold?.note && <span className="block text-fg-neutral-muted">{noteText(tr, hold.note_code, hold.note)}</span>}
      {hold?.store_note && <span className="block text-fg-neutral-muted">{noteText(tr, hold.store_note_code, hold.store_note, hold.marked_by)}</span>}
    </>
  )
}
