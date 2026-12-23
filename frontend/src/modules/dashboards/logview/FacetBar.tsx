import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { tokenColor } from '../format'
import type { Density, Facet, Field, Pick } from './facets'
import type { Pin, PinKind, PinnedValue, PinWrite } from './pins'

/** The level density: how many of the lines are errors, warnings and others; a press keeps or drops that level. */
export function DensityChips({ density, picks, onPick }: { density: Density; picks: Pick[]; onPick: (p: Pick) => void }) {
  const { t } = useTranslation()
  const chip = (level: 'error' | 'warn' | 'other', color: string) => {
    const n = density[level]
    const on = picks.some((p) => p.field === 'level' && p.value === level && p.mode === 'include')
    return (
      <button key={level} type="button" disabled={n === 0} aria-pressed={on} data-testid={`logs-density-${level}`}
        className={`rounded-sm border border-hairline px-1.5 py-0.5 text-xs disabled:opacity-40${on ? ' bg-slate-700' : ''}`}
        onClick={() => onPick({ field: 'level', value: level, mode: 'include' })}>
        <span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
        {t(`dashboards.logView.density.${level}`, { count: n })}
      </button>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="logs-density">
      {chip('error', tokenColor('state-crit'))}
      {chip('warn', tokenColor('state-warn'))}
      {chip('other', tokenColor('neutral'))}
    </div>
  )
}

/** What the pinned group needs: the pinned values with their counts, the labels pinned whole, why the pins could not be read, and the pin buttons (none without a write). */
export interface PinsView {
  values: PinnedValue[]
  labels: Field[]
  failure: string
  loading: boolean
  canWrite: boolean
  onWrite: (kind: PinKind, pin: Pin, on: boolean) => Promise<PinWrite>
  // the pins already held, by value: which are pinned and by which set
  isPinned: (pin: Pin) => PinKind | null
}

/** The facets: each field the lines differ in, its values with their counts, each to keep or to drop; the pinned values on top and a pin button on each value. */
export function Facets({ facets, picks, onPick, onClear, pins }: { facets: Facet[]; picks: Pick[]; onPick: (p: Pick) => void; onClear: () => void; pins?: PinsView }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState('')
  const [sharing, setSharing] = useState<Pin | null>(null)
  const press = async (kind: PinKind, pin: Pin, on: boolean) => {
    const out = await pins?.onWrite(kind, pin, on)
    setSharing(null)
    if (out && !out.ok) setStatus(out.full ? t('dashboards.logView.pinsFull', { count: 50, defaultValue: 'At most {{count}} pins' }) : out.reason)
    else setStatus('')
  }
  const missing = (pins?.labels ?? []).filter((f) => !facets.some((x) => x.field === f)).filter((f): f is Facet['field'] => ['level', 'namespace', 'pod', 'container', 'service'].includes(f))
  const groups: Facet[] = [...facets, ...missing.map((field) => ({ field, values: [], more: 0 }))]
  if (groups.length === 0 && !pins?.values.length && !pins?.failure) return <p className="text-xs text-slate-400">{t('dashboards.logView.noFacets')}</p>
  const pinButton = (pin: Pin) => {
    if (!pins?.canWrite) return null
    const at = pins.isPinned(pin)
    const name = `${pin.field}${pin.value === undefined ? '' : `=${pin.value}`}`
    return at ? (
      <button type="button" className="px-1 text-primary-400" aria-pressed aria-label={`${t('dashboards.logView.unpin', 'Unpin')}: ${name}`} data-testid="logs-pin-off" onClick={() => void press(at, pin, false)}>★</button>
    ) : (
      <button type="button" className="px-1 text-slate-400 hover:text-slate-100" aria-pressed={false} aria-label={`${t('dashboards.logView.pinMine', 'Pin for me')}: ${name}`} data-testid="logs-pin-on" onClick={() => setSharing(pin)}>☆</button>
    )
  }
  return (
    <div className="max-h-40 shrink-0 space-y-1 overflow-auto text-xs" data-testid="logs-facets">
      {(pins?.values.length || pins?.failure || pins?.loading) ? (
        <div data-testid="logs-pinned">
          <p className="text-slate-400">{t('dashboards.logView.pinned', 'Pinned')}</p>
          {pins.failure && <p role="alert" className="text-notice-text-failed" data-testid="logs-pins-failed">{t('dashboards.logView.pinsFailed', { reason: pins.failure, defaultValue: 'The pins could not be read: {{reason}}' })}</p>}
          <ul className="flex flex-wrap gap-1">
            {pins.values.map((v) => {
              const mode = picks.find((p) => p.field === v.field && p.value === v.value)?.mode
              return (
                <li key={`${v.field}=${v.value}`} className={`flex items-center rounded-sm border border-hairline${mode === 'include' ? ' bg-slate-700' : mode === 'exclude' ? ' line-through opacity-60' : ''}`}>
                  <button type="button" className="px-1.5 py-0.5" aria-pressed={mode === 'include'} data-testid="logs-pinned-keep" onClick={() => onPick({ field: v.field, value: v.value, mode: 'include' })}>
                    <span className="text-slate-400">{t(`dashboards.logView.field.${v.field}`, v.field)}: </span>{v.value} <span className="text-slate-400">{v.count}</span>
                  </button>
                  {pinButton({ field: v.field, value: v.value })}
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {sharing && (
        <div className="flex flex-wrap items-center gap-2 rounded-sm border border-hairline p-1" role="group" data-testid="logs-pin-where">
          <button type="button" className="btn-row" data-testid="logs-pin-mine" onClick={() => void press('mine', sharing, true)}>{t('dashboards.logView.pinMine', 'Pin for me')}</button>
          <button type="button" className="btn-row" data-testid="logs-pin-shared" onClick={() => void press('shared', sharing, true)}>{t('dashboards.logView.pinShared', 'Pin for everyone on this cluster')}</button>
          <span className="text-slate-400">{t('dashboards.logView.pinSharedHint', 'Everyone who reads this cluster\'s dashboards sees this value.')}</span>
        </div>
      )}
      {status && <p role="status" className="text-notice-text-failed" data-testid="logs-pin-status">{status}</p>}
      {picks.length > 0 && <button type="button" className="text-primary-400 hover:underline" onClick={onClear}>{t('dashboards.logView.clearPicks', { count: picks.length })}</button>}
      {groups.map((f) => (
        <div key={f.field}>
          <p className="text-slate-400">{t(`dashboards.logView.field.${f.field}`)}{pinButton({ field: f.field })}</p>
          <ul className="flex flex-wrap gap-1">
            {f.values.map((v) => {
              const mode = picks.find((p) => p.field === f.field && p.value === v.value)?.mode
              return (
                <li key={v.value} className={`flex items-center rounded-sm border border-hairline${mode === 'include' ? ' bg-slate-700' : mode === 'exclude' ? ' line-through opacity-60' : ''}`}>
                  <button type="button" className="px-1.5 py-0.5" aria-pressed={mode === 'include'} data-testid="logs-facet-keep" onClick={() => onPick({ field: f.field, value: v.value, mode: 'include' })}>
                    {v.value} <span className="text-slate-400">{v.count}</span>
                  </button>
                  <button type="button" className="px-1 text-slate-400 hover:text-slate-100" aria-pressed={mode === 'exclude'} aria-label={t('dashboards.logView.dropValue', { value: v.value })} data-testid="logs-facet-drop"
                    onClick={() => onPick({ field: f.field, value: v.value, mode: 'exclude' })}>−</button>
                  {pinButton({ field: f.field, value: v.value })}
                </li>
              )
            })}
            {f.more > 0 && <li className="px-1 text-slate-400">{t('dashboards.logView.moreValues', { count: f.more })}</li>}
          </ul>
        </div>
      ))}
    </div>
  )
}
