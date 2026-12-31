import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { Chip } from '@/components/ui/Chip'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { isLevelGroup, type Density, type Facet, type Field, type Pick } from './facets'
import { LINE_LEVELS, levelColour, type LineLevel } from './levels'
import type { Pin, PinKind, PinnedValue, PinWrite } from './pins'
import ScrollFog from '@/components/ui/ScrollFog'

/** The level density: how many lines there are of each level the answer holds; a press keeps or drops that level. */
export function DensityChips({ density, picks, onPick }: { density: Density; picks: Pick[]; onPick: (p: Pick) => void }) {
  const { t } = useTranslation()
  const chip = (level: LineLevel) => {
    const on = picks.some((p) => p.field === 'level' && p.value === level && !p.group && p.mode === 'include')
    return (
      <Chip key={level} size="tiny" selected={on} data-testid={`logs-density-${level}`}
        onClick={() => onPick({ field: 'level', value: level, mode: 'include' })}
        prefixIcon={<span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: levelColour(level) }} />}>
        {t(`dashboards.logView.density.${level}`, { count: density[level] ?? 0 })}
      </Chip>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="logs-density">
      {/* a picked level stays when a new read holds none of it, so it can be taken off */}
      {LINE_LEVELS.filter((l) => (density[l] ?? 0) > 0 || picks.some((p) => p.field === 'level' && p.value === l && !p.group)).map(chip)}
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
    if (out && !out.ok) setStatus(out.full ? t('dashboards.logView.pinsFull', { count: 50, defaultValue: 'At most {{count}} pins.' }) : out.reason)
    else setStatus('')
  }
  const missing = (pins?.labels ?? []).filter((f) => !facets.some((x) => x.field === f)).filter((f): f is Facet['field'] => ['level', 'namespace', 'pod', 'container', 'service'].includes(f))
  const groups: Facet[] = [...facets, ...missing.map((field) => ({ field, values: [], more: 0 }))]
  if (groups.length === 0 && !pins?.values.length && !pins?.failure) return <p className="text-xs text-fg-neutral-muted">{t('dashboards.logView.noFacets')}</p>
  const pinButton = (pin: Pin) => {
    if (!pins?.canWrite) return null
    const at = pins.isPinned(pin)
    const name = `${pin.field}${pin.value === undefined ? '' : `=${pin.value}`}`
    return at ? (
      <IconButton size="tiny" pressed aria-label={`${t('dashboards.logView.unpin', 'Unpin')}: ${name}`} data-testid="logs-pin-off" onClick={() => void press(at, pin, false)} icon="★" />
    ) : (
      <IconButton size="tiny" pressed={false} aria-label={`${t('dashboards.logView.pinMine', 'Pin for me')}: ${name}`} data-testid="logs-pin-on" onClick={() => setSharing(pin)} icon="☆" />
    )
  }
  return (
    <ScrollFog className="max-h-40 shrink-0 space-y-1 text-xs" data-testid="logs-facets">
      {(pins?.values.length || pins?.failure || pins?.loading) ? (
        <div data-testid="logs-pinned">
          <p className="text-fg-neutral-muted">{t('dashboards.logView.pinned', 'Pinned')}</p>
          {pins.failure && <p role="alert" className="text-fg-critical" data-testid="logs-pins-failed">{t('dashboards.logView.pinsFailed', { reason: pins.failure, defaultValue: 'The pins could not be read: {{reason}}' })}</p>}
          <ul className="flex flex-wrap gap-1">
            {pins.values.map((v) => {
              const mode = picks.find((p) => p.field === v.field && p.value === v.value && !!p.group === isLevelGroup(v.field, v.value))?.mode
              return (
                <li key={`${v.field}=${v.value}`}>
                  <Badge tone={mode === 'include' ? 'informative' : 'neutral'} className={`min-h-6 p-0${mode === 'exclude' ? ' line-through opacity-60' : ''}`}>
                    <ActionButton variant="ghost" size="tiny" pressed={mode === 'include'} data-testid="logs-pinned-keep" onClick={() => onPick({ field: v.field, value: v.value, mode: 'include', ...(isLevelGroup(v.field, v.value) ? { group: true } : {}) })}>
                      <span className="text-fg-neutral-muted">{t(`dashboards.logView.field.${v.field}`, v.field)}: </span>{isLevelGroup(v.field, v.value) ? t(`dashboards.logView.pinnedGroup.${v.value}`) : v.value} <span className="text-fg-neutral-muted">{v.count}</span>
                    </ActionButton>
                    {pinButton({ field: v.field, value: v.value })}
                  </Badge>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {sharing && (
        <Box padding="sm" className="flex flex-wrap items-center gap-2" role="group" data-testid="logs-pin-where">
          <ActionButton size="xsmall" data-testid="logs-pin-mine" onClick={() => void press('mine', sharing, true)}>{t('dashboards.logView.pinMine', 'Pin for me')}</ActionButton>
          <ActionButton size="xsmall" data-testid="logs-pin-shared" onClick={() => void press('shared', sharing, true)}>{t('dashboards.logView.pinShared', 'Pin for everyone on this cluster')}</ActionButton>
          <span className="text-fg-neutral-muted">{t('dashboards.logView.pinSharedHint', 'Everyone who reads this cluster\'s dashboards sees this value.')}</span>
        </Box>
      )}
      {status && <p role="status" className="text-fg-critical" data-testid="logs-pin-status">{status}</p>}
      {picks.length > 0 && <LinkButton className="min-h-6" onClick={onClear}>{t('dashboards.logView.clearPicks', { count: picks.length })}</LinkButton>}
      {groups.map((f) => (
        <div key={f.field}>
          <p className="text-fg-neutral-muted">{t(`dashboards.logView.field.${f.field}`)}{pinButton({ field: f.field })}</p>
          <ul className="flex flex-wrap gap-1">
            {f.values.map((v) => {
              const mode = picks.find((p) => p.field === f.field && p.value === v.value && !p.group)?.mode
              return (
                <li key={v.value}>
                  <Badge tone={mode === 'include' ? 'informative' : 'neutral'} className={`min-h-6 p-0${mode === 'exclude' ? ' line-through opacity-60' : ''}`}>
                    <ActionButton variant="ghost" size="tiny" pressed={mode === 'include'} data-testid="logs-facet-keep" onClick={() => onPick({ field: f.field, value: v.value, mode: 'include' })}>
                      {v.value} <span className="text-fg-neutral-muted">{v.count}</span>
                    </ActionButton>
                    <IconButton size="tiny" pressed={mode === 'exclude'} aria-label={t('dashboards.logView.dropValue', { value: v.value })} data-testid="logs-facet-drop"
                      onClick={() => onPick({ field: f.field, value: v.value, mode: 'exclude' })} icon="−" />
                    {pinButton({ field: f.field, value: v.value })}
                  </Badge>
                </li>
              )
            })}
            {f.more > 0 && <li className="px-1 text-fg-neutral-muted">{t('dashboards.logView.moreValues', { count: f.more })}</li>}
          </ul>
        </div>
      ))}
    </ScrollFog>
  )
}
