import { useTranslation } from 'react-i18next'

import { CALCS, MODIFY_OPS, SPATIAL_ACTIONS } from '../../transforms/geo'
import { MODES } from '../../transforms/locate'
import { gazetteerOf } from '../../transforms/places'
import { FieldSelect } from '../controls'
import { optionsOf, patchOptions } from './transformEdit'
import type { FormProps } from './TransformForms'

// The forms of fieldLookup and spatial: their keys are not in Grafana's public documentation, so JSON by hand would not do.

type Opts = Record<string, unknown>
const rec = (v: unknown): Opts => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Opts) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

// The words Grafana's screen shows, in every language
const WORDS: Record<string, string> = {
  prepare: 'Prepare spatial field', calculate: 'Calculate value', modify: 'Transform', auto: 'Auto', coords: 'Coords', geohash: 'Geohash', lookup: 'Lookup',
  heading: 'Heading', distance: 'Distance', area: 'Area', asLine: 'As line', lineBuilder: 'Line builder',
}

const GAZETTEERS = [
  { kind: 'countries', value: 'public/gazetteer/countries.json', label: 'Countries' },
  { kind: 'usStates', value: 'public/gazetteer/usa-states.json', label: 'USA States' },
  { kind: 'airports', value: 'public/gazetteer/airports.geojson', label: 'Airports' },
]

function Choice({ label, value, options, onChange, testId }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; testId: string }) {
  // a value the list lacks (an imported dashboard's) stays shown as written
  const all = value && !options.some((o) => o.value === value) ? [{ value, label: value }, ...options] : options
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-fg-neutral">{label}</span>
      <FieldSelect size="small" value={value} onChange={onChange} ariaLabel={label} testId={testId} placeholder={label} options={all} />
    </div>
  )
}

const words = (ids: readonly string[]) => ids.map((v) => ({ value: v, label: WORDS[v] }))
const named = (fields: string[]) => fields.map((n) => ({ value: n, label: n }))

function GazetteerChoice({ value, onChange }: { value: unknown; onChange: (v: string) => void }) {
  const { t } = useTranslation()
  const g = gazetteerOf(value)
  const own = 'kind' in g ? GAZETTEERS.find((x) => x.kind === g.kind) : undefined
  return <Choice label={t('dashboards.edit.xform.lkGazetteer')} value={own ? own.value : str(value)} options={GAZETTEERS} onChange={onChange} testId="xform-gazetteer" />
}

export function FieldLookupForm({ row, onChange, fields }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  return (
    <div className="flex flex-col gap-2" data-testid="xform-fieldlookup">
      <Choice label={t('dashboards.edit.xform.lkField')} value={str(o.lookupField)} options={named(fields)} onChange={(v) => onChange(patchOptions(row, { lookupField: v }))} testId="xform-lookup-field" />
      <GazetteerChoice value={o.gazetteer} onChange={(v) => onChange(patchOptions(row, { gazetteer: v }))} />
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.xform.lkAbout')}</p>
    </div>
  )
}

// The choices of one location option: how its places are read and from which fields
function LocationFields({ location, set, fields, testId, label }: { location: Opts; set: (patch: Opts) => void; fields: string[]; testId: string; label: string }) {
  const { t } = useTranslation()
  const mode = str(location.mode) || 'auto'
  // no name chosen means the field is found by its usual names
  const fieldChoice = (key: string, name: string) => (
    <Choice label={name} value={str(location[key])} options={[{ value: '', label: t('dashboards.edit.xform.spByName') }, ...named(fields)]} onChange={(v) => set({ [key]: v || undefined })} testId={`${testId}-${key}`} />
  )
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={label || t('dashboards.edit.xform.spMode')}>
      {label && <p className="text-xs font-semibold text-fg-neutral">{label}</p>}
      <Choice label={t('dashboards.edit.xform.spMode')} value={mode} options={words(MODES)} onChange={(v) => set({ mode: v })} testId={`${testId}-mode`} />
      {mode === 'coords' && <>{fieldChoice('latitude', t('dashboards.edit.xform.spLat'))}{fieldChoice('longitude', t('dashboards.edit.xform.spLon'))}</>}
      {mode === 'geohash' && fieldChoice('geohash', t('dashboards.edit.xform.spGeohash'))}
      {mode === 'lookup' && <>{fieldChoice('lookup', t('dashboards.edit.xform.spLookup'))}<GazetteerChoice value={location.gazetteer} onChange={(v) => set({ gazetteer: v })} /></>}
    </div>
  )
}

export function SpatialForm({ row, onChange, fields }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const action = str(o.action) || 'prepare'
  const source = rec(o.source)
  const modify = rec(o.modify)
  const target = rec(modify.target)
  const op = str(modify.op)
  const builder = action === 'modify' && op === 'lineBuilder'
  const setSource = (patch: Opts) => onChange(patchOptions(row, { source: { ...source, ...patch } }))
  const setTarget = (patch: Opts) => onChange(patchOptions(row, { modify: { ...modify, target: { ...target, ...patch } } }))
  return (
    <div className="flex flex-col gap-2" data-testid="xform-spatial">
      <Choice label={t('dashboards.edit.xform.spAction')} value={action} options={words(SPATIAL_ACTIONS)} onChange={(v) => onChange(patchOptions(row, { action: v }))} testId="xform-spatial-action" />
      {action === 'calculate' && <Choice label={t('dashboards.edit.xform.spFunction')} value={str(rec(o.calculate).calc) || 'heading'} options={words(CALCS)} onChange={(v) => onChange(patchOptions(row, { calculate: { ...rec(o.calculate), calc: v } }))} testId="xform-spatial-calc" />}
      {action === 'modify' && <Choice label={t('dashboards.edit.xform.spOperation')} value={op} options={words(MODIFY_OPS)} onChange={(v) => onChange(patchOptions(row, { modify: { ...rec(o.modify), op: v } }))} testId="xform-spatial-op" />}
      <LocationFields location={source} set={setSource} fields={fields} testId="xform-spatial" label={builder ? 'Source' : ''} />
      {builder && <LocationFields location={target} set={setTarget} fields={fields} testId="xform-target" label="Target" />}
      <p className="text-xs text-fg-neutral-muted">{t(`dashboards.edit.xform.${action === 'calculate' ? 'spCalcAbout' : builder ? 'spLineAbout' : action === 'modify' ? 'spModifyAbout' : 'spPrepareAbout'}`)}</p>
    </div>
  )
}
