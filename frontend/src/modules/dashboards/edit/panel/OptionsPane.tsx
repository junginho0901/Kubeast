import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Trash2 } from '@/components/ui/icons'

import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { Textarea, TextField } from '@/components/ui/TextField'

import { NO_AI_CHANGES } from '../../ai/assist'
import { AiMark } from '../../ai/changedMarks'
import { COLOR_TOKENS, DRAWN_KINDS, isDrawn } from '../../model'
import { colourChoices } from './colourChoices'
import { BY_NAME_MODE } from '../../format'
import type { LinkRow, MappingRow, PanelForm, PlaceForm } from '../draft'
import { FieldSelect, Segmented, Toggle } from '../controls'
import { Field } from '../fields'
import UnitPicker from '../unit/UnitPicker'
import type { UnitSuggestion } from '../unit/units'
import { shortNumber, type AutoRange } from './auto'
import { colourModesFor, POSITION_MODES } from './colourModes'
import KindOptions from './KindOptions'
import LinkUrlInput from './LinkUrlInput'
import KindOptionControls from './KindOptionControls'
import { hasKindOptions as hasDistributionOptions } from './kindValues'
import { hasKindOptions as hasSpecOptions } from './optionSpecs'
import OverridesEditor from './OverridesEditor'
import { kindsOffered } from './sourceChoices'
import type { ObsSources } from '@/utils/obsSources'
import { OPTION_DEFS, optionsFor } from './optionTable'
import ListKindOptions from './ListKindOptions'
import AskNote from '../../ai/AskNote'
import { isSelfRead } from '../../panels/listKinds'
import { ONE_CLICK_KINDS } from '../../panels/oneClick'
import { carriedUnread, changedCounts, changedTotal, defaultsPatch } from './optionsState'
import { Divider } from '@/components/ui/Divider'

const hasKindOptions = (kind: string) => hasDistributionOptions(kind) || hasSpecOptions(kind)

const TEXT_MODES = ['markdown', 'code', 'html']
// the languages a text panel in code mode colours its words as (a language the panel holds besides these stays as it came)
const CODE_LANGUAGES = ['json', 'yaml', 'sql', 'xml', 'html', 'markdown', 'shell', 'go', 'python', 'javascript', 'typescript']
// the controls the pane lays out itself, from the option table
const SERIES_BY = OPTION_DEFS.filter((d) => d.id === 'colour.seriesBy')
const SUBTITLE = OPTION_DEFS.filter((d) => d.id === 'panel.subtitle')

interface Props {
  // the sources of the cluster (useObsSources): a kind that reads a store the cluster lacks is not offered; none = every kind
  sources?: ObsSources
  form: PanelForm
  update: (change: Partial<PanelForm>) => void
  // the words of a field's problem, when the person has tried to apply
  problem: (field: string) => string | undefined
  // the fields that have a problem to show: the group holding one is open
  problemFields?: string[]
  // what the blank fields stand for
  autoTitle: string
  autoUnit: UnitSuggestion | null
  // the preview's last value reads as seconds under a date unit
  secondsAsDate?: boolean
  autoRange: AutoRange | null
  // the panel's place (none for a new panel, which takes its kind's size in the first free place)
  place: PlaceForm
  setPlace: (place: PlaceForm) => void
  placeNumbers: boolean
  sections: string[]
  // what the editor holds in the place of a section of its own
  extra?: ReactNode
  // the fields the AI changed in this draft (ai/assist.ts keys): the group holding one opens and says so
  aiChanged?: ReadonlySet<string>
  // the names of the series the preview read, for the options that pick one
  seriesNames?: string[]
  // the names the preview's series are drawn under (display names written in), for an override's fill down to
  displayNames?: string[]
  // the dashboard's variable names, offered as a node graph's namespace
  variableNames?: string[]
  // the units the dashboard's panels already write, listed first in the unit lists
  usedUnits?: readonly string[]
}

interface Group {
  id: string
  title: string
  // the words a search for this group matches besides its title
  words: string
  body: ReactNode
}

// The options of the panel beside its preview: grouped under headings, searchable, with each blank value saying what
// it stands for in dimmed words ("Auto: bytes") so an empty field is never a question.
// the fields a group holds, for opening it on a problem
// the AI help's changed-field key of each group that holds the field (a group not here is never marked)
const AI_KEY: Record<string, string> = { kind: 'kind', values: 'unit', thresholds: 'thresholds', place: 'size' }
const GROUP_FIELDS: Record<string, RegExp> = {
  values: /^(min|max|decimals)$/, links: /^links\./, kindOptions: /^options$/, thresholds: /^steps\./, mappings: /^mappings\./, advanced: /^options$/, place: /^place\./,
}

// the kinds whose rows, slices or bars a click can read a variable's value from
const ROW_SELECT_KINDS = ['table', 'piechart', 'barchart']

export default function OptionsPane({ sources, form, update, problem: p, problemFields = [], autoTitle, autoUnit, secondsAsDate, autoRange, place, setPlace, placeNumbers, sections, extra, aiChanged = NO_AI_CHANGES, seriesNames = [], displayNames = [], variableNames = [], usedUnits }: Props) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [changedOnly, setChangedOnly] = useState(false)
  const [resetAsk, setResetAsk] = useState(false)
  // the kind the panel had when the pane opened: a change from it says what the new kind does not read
  const [firstKind] = useState(form.kind)
  const carried = carriedUnread(form, firstKind, form.kind)
  const counts = changedCounts(form)
  const changedAll = changedTotal(form)
  const drawnKind = isDrawn(form.kind)
  const isText = form.kind === 'text'
  const rangeHint = (which: 'min' | 'max') => (autoRange ? t('dashboards.edit.wb.autoValue', { value: shortNumber(autoRange[which]) }) : t('dashboards.edit.wb.auto'))
  const tokenOptions = (current: string) => colourChoices(t, current)
  const setMapping = (i: number, change: Partial<MappingRow>) => update({ mappings: form.mappings.map((m, j) => (j === i ? { ...m, ...change } : m)) })

  // the field names in the language on the screen, so a search for "소수 자리" finds the group as "decimals" does
  const said = (...keys: string[]) => keys.map((k) => t(k)).join(' ')
  const groups: Group[] = []
  groups.push({
    id: 'panel', title: t('dashboards.edit.panel.general'), words: `title description name ${said('dashboards.edit.panel.title', 'dashboards.edit.panel.description')}`,
    body: (
      <div className="flex flex-col gap-3">
        <Field label={t('dashboards.edit.panel.title')} hint={form.title ? undefined : autoTitle ? t('dashboards.edit.wb.autoTitleHint') : undefined}>
          {(ids) => (
            <>
              <TextField size="small" {...ids} type="text" value={form.title} placeholder={autoTitle ? t('dashboards.edit.wb.autoValue', { value: autoTitle }) : t('dashboards.edit.wb.auto')} onChange={(e) => update({ title: e.target.value })} className="w-full min-w-0" data-testid="panel-title" />
              {form.kind !== 'text' && (
                <div className="mt-1">
                  <AskNote
                    request={() => ({ task: 'suggest_title', note: { kind: form.kind, unit: form.unit, current_title: form.title, auto_title: autoTitle }, panel: { kind: form.kind, title: form.title, unit: form.unit, queries: form.queries } })}
                    label={t('dashboards.ai.cells.suggestTitle')} testId="panel-title-ai"
                    onUse={(s) => update({ title: s.split('\n')[0].trim().replace(/^["']|["']$/g, '').slice(0, 200) })}
                  />
                </div>
              )}
            </>
          )}
        </Field>
        <Field label={t('dashboards.edit.panel.description')}>
          {(ids) => <Textarea size="small" mono {...ids} rows={2} value={form.description} onChange={(e) => update({ description: e.target.value })} className="w-full min-w-0" data-testid="panel-description" />}
        </Field>
        <KindOptionControls form={form} defs={SUBTITLE} update={update} />
      </div>
    ),
  })
  groups.push({
    id: 'kind', title: t('dashboards.edit.panel.kind'), words: 'visualization chart kind',
    body: (
      <div className="flex flex-col gap-2">
        <Field label={t('dashboards.edit.panel.kind')} hint={drawnKind ? undefined : t('dashboards.edit.panel.kindKept', { kind: form.kind })}>
          {(ids) => (
            <FieldSelect size="small"
              ids={ids}
              value={form.kind}
              disabled={!drawnKind}
              onChange={(k) => update({ kind: k })}
              options={[...(drawnKind ? [] : [{ value: form.kind, label: form.kind }]), ...(sources ? kindsOffered(sources, DRAWN_KINDS, form.kind) : DRAWN_KINDS).map((k) => ({ value: k, label: t(`dashboards.edit.wb.kind.${k}`) }))]}
              testId="panel-kind"
            />
          )}
        </Field>
        {carried.length > 0 && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="panel-carry-notice">{t('dashboards.edit.panel.carryNotice', { from: firstKind, to: form.kind, names: carried.join(', ') })}</p>}
      </div>
    ),
  })
  if (isSelfRead(form.kind)) {
    groups.push({
      id: 'list', title: t('dashboards.lists.edit.group'), words: 'list items count alert dashboard annotation event namespace service map graph issues checks severity',
      body: <ListKindOptions form={form} update={update} variableNames={variableNames} />,
    })
  } else if (isText) {
    groups.push({
      id: 'text', title: t('dashboards.edit.panel.text'), words: 'markdown html content',
      body: (
        <div className="flex flex-col gap-3">
          <Field label={t('dashboards.edit.panel.textMode')} hint={form.textMode === 'html' ? t('dashboards.panel.htmlAsText') : undefined}>
            {(ids) => <FieldSelect size="small" ids={ids} value={form.textMode} onChange={(m) => update({ textMode: m })} options={[...new Set([...TEXT_MODES, form.textMode])].map((m) => ({ value: m, label: m }))} />}
          </Field>
          {form.textMode === 'code' && (
            <Field label={t('dashboards.edit.panel.textLanguage')}>
              {(ids) => (
                <FieldSelect size="small"
                  ids={ids}
                  value={form.textLanguage}
                  onChange={(l) => update({ textLanguage: l })}
                  options={[{ value: '', label: t('dashboards.edit.panel.textLanguagePlain') }, ...[...new Set([...CODE_LANGUAGES, form.textLanguage])].filter(Boolean).map((l) => ({ value: l, label: l }))]}
                  testId="panel-text-language"
                />
              )}
            </Field>
          )}
          <Field label={t('dashboards.edit.panel.textContent')}>
            {(ids) => <Textarea size="small" mono {...ids} rows={8} value={form.textContent} onChange={(e) => update({ textContent: e.target.value })} className="w-full min-w-0" data-testid="panel-text" />}
          </Field>
        </div>
      ),
    })
  } else {
    groups.push({
      id: 'values', title: t('dashboards.edit.panel.values'), words: `unit minimum maximum decimals no value ${said('dashboards.edit.panel.unit', 'dashboards.edit.panel.min', 'dashboards.edit.panel.max', 'dashboards.edit.panel.decimals', 'dashboards.edit.panel.noValue')}`,
      body: (
        <div className="flex flex-col gap-3">
          <Field label={t('dashboards.edit.panel.unit')} hint={secondsAsDate ? t('dashboards.unit.looksLikeSeconds') : form.unit || !autoUnit ? undefined : t(`dashboards.unit.reason.${autoUnit.reason}`)}>
            {() => <UnitPicker value={form.unit} onChange={(unit) => update({ unit })} auto={autoUnit} used={usedUnits} testId="panel-unit" />}
          </Field>
          <Field label={t('dashboards.edit.panel.displayName')} hint={t('dashboards.edit.panel.displayNameHint')}>
            {(ids) => <TextField size="small" {...ids} type="text" value={form.displayName} placeholder={t('dashboards.edit.wb.auto')} onChange={(e) => update({ displayName: e.target.value })} className="w-full min-w-0" data-testid="panel-display-name" />}
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label={t('dashboards.edit.panel.min')} problem={p('min')}>
              {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={form.min} placeholder={rangeHint('min')} onChange={(e) => update({ min: e.target.value })} className="w-full min-w-0" data-testid="panel-min" />}
            </Field>
            <Field label={t('dashboards.edit.panel.max')} problem={p('max')}>
              {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={form.max} placeholder={rangeHint('max')} onChange={(e) => update({ max: e.target.value })} className="w-full min-w-0" data-testid="panel-max" />}
            </Field>
            <Field label={t('dashboards.edit.panel.decimals')} problem={p('decimals')} hint={t('dashboards.edit.panel.decimalsHint')}>
              {(ids) => <TextField size="small" {...ids} type="text" inputMode="numeric" value={form.decimals} placeholder={t('dashboards.edit.wb.auto')} onChange={(e) => update({ decimals: e.target.value })} className="w-full min-w-0" data-testid="panel-decimals" />}
            </Field>
          </div>
          <Field label={t('dashboards.edit.panel.noValue')}>
            {(ids) => <TextField size="small" {...ids} type="text" value={form.noValue} placeholder={t('dashboards.edit.wb.noValueAuto')} onChange={(e) => update({ noValue: e.target.value })} className="w-full min-w-0" />}
          </Field>
        </div>
      ),
    })
    groups.push({
      id: 'colours', title: t('dashboards.edit.panel.colours'), words: 'color colour palette fixed thresholds',
      body: (
        <div className="flex flex-col gap-3" data-testid="panel-colours">
          <Field label={t('dashboards.edit.panel.colourMode')}>
            {(ids) => (
              <FieldSelect size="small"
                ids={ids}
                value={form.colorMode}
                onChange={(m) => update({ colorMode: m })}
                options={[
                  { value: '', label: t('dashboards.edit.panel.colourDefault') },
                  ...[...new Set([...colourModesFor(form.kind), form.colorMode])].filter(Boolean).map((m) => ({
                    value: m,
                    label: m === 'palette-classic' ? t('dashboards.edit.panel.colourSeries') : m === BY_NAME_MODE ? t('dashboards.edit.panel.colourByName') : m === 'thresholds' ? t('dashboards.edit.panel.colourThresholds') : m === 'fixed' ? t('dashboards.edit.panel.colourFixed') : POSITION_MODES.includes(m) ? t(`dashboards.edit.panel.colourScheme.${m}`) : t('dashboards.edit.kept', { value: m }),
                  })),
                ]}
              />
            )}
          </Field>
          {form.kind === 'timeseries' && form.colorMode.startsWith('continuous-') && <KindOptionControls form={form} defs={SERIES_BY} update={update} />}
          {form.colorMode === 'fixed' && (
            <Field label={t('dashboards.edit.panel.colourToken')}>
              {(ids) => <FieldSelect size="small" ids={ids} value={form.colorToken || COLOR_TOKENS[0]} onChange={(v) => update({ colorToken: v })} options={tokenOptions(form.colorToken)} />}
            </Field>
          )}
        </div>
      ),
    })
    groups.push({
      id: 'thresholds', title: t('dashboards.edit.panel.useThresholds'), words: 'threshold steps limits warning critical',
      body: (
        <div className="flex flex-col gap-3">
          <Toggle on={form.thresholds} onChange={(on) => update({ thresholds: on })} testId="panel-thresholds">{t('dashboards.edit.panel.useThresholds')}</Toggle>
          {form.thresholds && (
            <div className="flex flex-col gap-2" data-testid="panel-steps">
              <Segmented
                label={t('dashboards.edit.panel.thresholdsMode')}
                value={form.thresholdsMode}
                onChange={(m) => update({ thresholdsMode: m })}
                options={[{ value: 'absolute', label: t('dashboards.edit.panel.absolute') }, { value: 'percentage', label: t('dashboards.edit.panel.percentage') }]}
              />
              {form.steps.map((s, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2" data-testid="panel-step">
                  {i === 0
                    ? <p className="pb-2 text-xs text-fg-neutral-muted">{t('dashboards.edit.panel.baseStep')}</p>
                    : (
                      <Field label={t('dashboards.edit.panel.stepValue', { n: i })} problem={p(`steps.${i}.value`)}>
                        {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={s.value} onChange={(e) => update({ steps: form.steps.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} className="w-full min-w-0" />}
                      </Field>
                    )}
                  <Field label={t('dashboards.edit.panel.stepColour', { n: i })}>
                    {(ids) => <FieldSelect size="small" ids={ids} value={s.color} onChange={(v) => update({ steps: form.steps.map((x, j) => (j === i ? { ...x, color: v } : x)) })} options={tokenOptions(s.color)} />}
                  </Field>
                  {i === 0 ? <span className="h-6 w-6" /> : (
                    <IconButton size="tiny" className="mb-1" aria-label={t('dashboards.edit.panel.removeStep', { n: i })} onClick={() => update({ steps: form.steps.filter((_, j) => j !== i) })} icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
                  )}
                </div>
              ))}
              <div>
                <ActionButton
                  size="xsmall"
                  onClick={() => {
                    // the next step starts ten above the last one, so adding a step asks for no typing
                    const last = Number(form.steps[form.steps.length - 1]?.value)
                    update({ steps: [...form.steps, { value: String(Number.isFinite(last) && form.steps.length > 1 ? last + 10 : autoRange ? Math.round(autoRange.max * 0.8) : 80), color: form.steps.length > 1 ? 'state-crit' : 'state-warn' }] })
                  }}
                  data-testid="panel-step-add"
                >
                  <Plus aria-hidden className="h-3.5 w-3.5" />
                  {t('dashboards.edit.panel.addStep')}
                </ActionButton>
              </div>
            </div>
          )}
        </div>
      ),
    })
    groups.push({
      id: 'mappings', title: t('dashboards.edit.wb.mappings'), words: `value mappings text up down ${said('dashboards.edit.wb.mapValue', 'dashboards.edit.wb.mapRange', 'dashboards.edit.wb.mapNull', 'dashboards.edit.wb.mapText', 'dashboards.edit.wb.mapColour')}`,
      body: (
        <div className="flex flex-col gap-2" data-testid="panel-mappings">
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.wb.mappingsHint')}</p>
          {form.mappings.map((m, i) => (
            <div key={i} className="grid grid-cols-[7rem_1fr_auto] items-end gap-2" data-testid="panel-mapping">
              <Field label={t('dashboards.edit.wb.mapKind')}>
                {(ids) => (
                  <FieldSelect size="small"
                    ids={ids}
                    value={m.kind}
                    onChange={(k) => setMapping(i, { kind: k as MappingRow['kind'] })}
                    options={[{ value: 'value', label: t('dashboards.edit.wb.mapValue') }, { value: 'range', label: t('dashboards.edit.wb.mapRange') }, { value: 'null', label: t('dashboards.edit.wb.mapNull') }, { value: 'regex', label: t('dashboards.edit.wb.mapRegex') }, { value: 'nan', label: t('dashboards.edit.wb.mapNaN') }, { value: 'nullnan', label: t('dashboards.edit.wb.mapNullNaN') }, { value: 'true', label: t('dashboards.edit.wb.mapTrue') }, { value: 'false', label: t('dashboards.edit.wb.mapFalse') }, { value: 'empty', label: t('dashboards.edit.wb.mapEmpty') }]}
                  />
                )}
              </Field>
              <div className="grid min-w-0 grid-cols-2 gap-2">
                {(m.kind === 'value' || m.kind === 'range' || m.kind === 'regex') && (
                  <Field label={m.kind === 'range' ? t('dashboards.edit.wb.mapFrom') : m.kind === 'regex' ? t('dashboards.edit.wb.mapPattern') : t('dashboards.edit.wb.mapValue')} problem={p(`mappings.${i}.from`)} hint={m.kind === 'regex' ? t('dashboards.edit.wb.mapPatternHint') : undefined}>
                    {(ids) => <TextField size="small" {...ids} type="text" inputMode={m.kind === 'regex' ? 'text' : 'decimal'} value={m.from} onChange={(e) => setMapping(i, { from: e.target.value })} className="w-full min-w-0" data-testid="panel-mapping-from" />}
                  </Field>
                )}
                {m.kind === 'range' && (
                  <Field label={t('dashboards.edit.wb.mapTo')} problem={p(`mappings.${i}.to`)}>
                    {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={m.to} onChange={(e) => setMapping(i, { to: e.target.value })} className="w-full min-w-0" />}
                  </Field>
                )}
                <Field label={t('dashboards.edit.wb.mapText')}>
                  {(ids) => <TextField size="small" {...ids} type="text" value={m.text} onChange={(e) => setMapping(i, { text: e.target.value })} className="w-full min-w-0" data-testid="panel-mapping-text" />}
                </Field>
                <Field label={t('dashboards.edit.wb.mapColour')}>
                  {(ids) => <FieldSelect size="small" ids={ids} value={m.color} onChange={(c) => setMapping(i, { color: c })} options={[{ value: '', label: t('dashboards.edit.wb.mapNoColour') }, ...tokenOptions(m.color)]} />}
                </Field>
              </div>
              <IconButton size="tiny" className="mb-1" aria-label={t('dashboards.edit.wb.mapRemove', { n: i + 1 })} onClick={() => update({ mappings: form.mappings.filter((_, j) => j !== i) })} icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
            </div>
          ))}
          <div>
            <ActionButton size="xsmall" onClick={() => update({ mappings: [...form.mappings, { kind: 'value', from: '1', to: '', text: '', color: 'state-ok' }] })} data-testid="panel-mapping-add">
              <Plus aria-hidden className="h-3.5 w-3.5" />
              {t('dashboards.edit.wb.mapAdd')}
            </ActionButton>
          </div>
        </div>
      ),
    })
    if (hasKindOptions(form.kind)) {
      groups.push({
        id: 'kindOptions', title: t('dashboards.edit.opt.title'), words: 'options heatmap histogram bar pie bucket orientation donut legend rows cells candles axis series merge show value',
        body: <KindOptions kind={form.kind} options={form.options} onChange={(options) => update({ options })} seriesNames={seriesNames} />,
      })
    }
    const kindDefs = optionsFor(form.kind)
    for (const g of [...new Set(kindDefs.map((d) => d.group))]) {
      const defs = kindDefs.filter((d) => d.group === g)
      groups.push({
        id: `opt-${g}`, title: t(`dashboards.edit.optGroup.${g}`), words: `${defs.map((d) => d.id).join(' ')} ${said(...defs.map((d) => `dashboards.edit.opt.${d.id}`))}`,
        body: <KindOptionControls form={form} defs={defs} update={update} />,
      })
    }
    groups.push({
      id: 'overrides', title: t('dashboards.edit.ov.title'), words: `overrides series unit colour name ${said('dashboards.edit.ov.unit', 'dashboards.edit.ov.color', 'dashboards.edit.ov.displayName')}`,
      body: <OverridesEditor form={form} update={update} problem={p} seriesNames={displayNames} usedUnits={usedUnits} />,
    })
    const setLink = (i: number, change: Partial<LinkRow>) => update({ links: form.links.map((l, j) => (j === i ? { ...l, ...change } : change.oneClick ? { ...l, oneClick: false } : l)) })
    const oneClickKind = ONE_CLICK_KINDS.includes(form.kind)
    groups.push({
      id: 'links', title: t('dashboards.edit.panel.links'), words: `link links url address data menu ${said('dashboards.edit.panel.linkTitle', 'dashboards.edit.panel.linkUrl')}`,
      body: (
        <div className="flex flex-col gap-2" data-testid="panel-links">
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.panel.linksHint')}</p>
          {form.links.map((l, i) => (
            <Card key={i} padding="sm" className="grid grid-cols-[1fr_auto] items-end gap-2" data-testid="panel-link">
              <div className="flex min-w-0 flex-col gap-2">
                <Field label={t('dashboards.edit.panel.linkTitle')}>
                  {(ids) => <TextField size="small" {...ids} type="text" value={l.title} onChange={(e) => setLink(i, { title: e.target.value })} className="w-full min-w-0" data-testid="panel-link-title" />}
                </Field>
                <Field label={t('dashboards.edit.panel.linkUrl')} problem={p(`links.${i}.url`)}>
                  {(ids) => <LinkUrlInput ids={ids} value={l.url} onChange={(url) => setLink(i, { url })} variableNames={variableNames} table={form.kind === 'table'} />}
                </Field>
                <Toggle on={l.newTab} onChange={(on) => setLink(i, { newTab: on })}>{t('dashboards.edit.panel.linkNewTab')}</Toggle>
                {oneClickKind && <Toggle on={l.oneClick} onChange={(on) => setLink(i, { oneClick: on })}>{t('dashboards.edit.panel.linkOneClick')}</Toggle>}
                {oneClickKind && l.oneClick && <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.panel.linkOneClickHint')}</p>}
              </div>
              <IconButton size="tiny" className="mb-1" aria-label={t('dashboards.edit.panel.linkRemove', { n: i + 1 })} onClick={() => update({ links: form.links.filter((_, j) => j !== i) })} icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
            </Card>
          ))}
          <div>
            <ActionButton size="xsmall" onClick={() => update({ links: [...form.links, { title: '', url: '', newTab: false, oneClick: false }] })} data-testid="panel-link-add">
              <Plus aria-hidden className="h-3.5 w-3.5" />
              {t('dashboards.edit.panel.linkAdd')}
            </ActionButton>
          </div>
        </div>
      ),
    })
    groups.push({
      id: 'frame', title: t('dashboards.edit.panel.frame'), words: 'transparent background border height fit content auto size',
      body: (
        <div className="flex flex-col gap-2">
          <Toggle on={form.transparent} onChange={(on) => update({ transparent: on })} testId="panel-transparent">{t('dashboards.edit.panel.transparent')}</Toggle>
          <Toggle on={form.autoHeight} onChange={(on) => update({ autoHeight: on })} hint={t('dashboards.edit.panel.autoHeightHint')} testId="panel-auto-height">{t('dashboards.edit.panel.autoHeight')}</Toggle>
        </div>
      ),
    })
    if (form.queries.length > 0) {
      groups.push({
        id: 'adhoc', title: t('dashboards.edit.panel.adhoc'), words: 'ad hoc filter exclude',
        body: <Toggle on={form.adhocExclude} onChange={(on) => update({ adhocExclude: on })} testId="panel-adhoc-exclude">{t('dashboards.edit.panel.adhocExclude')}</Toggle>,
      })
    }
    if (ROW_SELECT_KINDS.includes(form.kind) && variableNames.length > 0) {
      groups.push({
        id: 'rowSelect', title: t('dashboards.edit.panel.rowSelect'), words: `click row variable select ${said('dashboards.edit.panel.rowSelect')}`,
        body: (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="panel-row-select">
            <p className="text-xs text-fg-neutral-muted md:col-span-2">{t('dashboards.edit.panel.rowSelectHint')}</p>
            <Field label={t('dashboards.edit.panel.rowSelectVariable')}>
              {(ids) => (
                <FieldSelect size="small" ids={ids} value={form.rowVariable} onChange={(v) => update({ rowVariable: v })} testId="panel-row-variable"
                  options={[{ value: '', label: t('dashboards.edit.panel.rowSelectNone') }, ...variableNames.map((n) => ({ value: n, label: n }))]} />
              )}
            </Field>
            <Field label={t('dashboards.edit.panel.rowSelectColumn')}>
              {(ids) => <TextField size="small" mono {...ids} type="text" value={form.rowColumn} onChange={(e) => update({ rowColumn: e.target.value })} className="w-full min-w-0" data-testid="panel-row-column" />}
            </Field>
          </div>
        ),
      })
    }
    groups.push({
      id: 'advanced', title: t('dashboards.edit.wb.advanced'), words: 'options json',
      body: (
        <Field label={t('dashboards.edit.panel.options')} problem={p('options')} hint={t('dashboards.edit.panel.optionsHint')}>
          {(ids) => <Textarea size="small" mono {...ids} rows={5} value={form.options} onChange={(e) => update({ options: e.target.value })} className="w-full min-w-0" spellCheck={false} data-testid="panel-options" />}
        </Field>
      ),
    })
  }
  groups.push({
    id: 'place', title: t('dashboards.edit.panel.place'), words: 'section position size row',
    body: (
      <div className="grid grid-cols-2 gap-3" data-testid="panel-place">
        <Field label={t('dashboards.edit.panel.section')} className="col-span-2">
          {(ids) => <FieldSelect size="small" ids={ids} value={String(place.section)} onChange={(v) => setPlace({ ...place, section: Number(v) })} options={sections.map((name, i) => ({ value: String(i), label: name }))} testId="panel-section" />}
        </Field>
        {/* a new panel takes its kind's size in the first free place: nothing to type */}
        {placeNumbers && (['x', 'y', 'w', 'h'] as const).map((key) => (
          <Field key={key} label={t(`dashboards.edit.panel.${key}`)} problem={p(`place.${key}`)}>
            {(ids) => <TextField size="small" {...ids} type="text" inputMode="numeric" value={place[key]} onChange={(e) => setPlace({ ...place, [key]: e.target.value })} className="w-full min-w-0" data-testid={`panel-place-${key}`} />}
          </Field>
        ))}
      </div>
    ),
  })

  const words = search.trim().toLowerCase()
  const matched = words ? groups.filter((g) => `${g.title} ${g.words}`.toLowerCase().includes(words)) : groups
  const shown = changedOnly ? matched.filter((g) => (counts[g.id] ?? 0) > 0) : matched
  // the part of a group's title the search matched is marked; a group that matched by its field names only is not
  const marked = (title: string): ReactNode => {
    const at = words ? title.toLowerCase().indexOf(words) : -1
    if (at < 0) return title
    return <>{title.slice(0, at)}<mark className="bg-transparent font-semibold text-fg-brand">{title.slice(at, at + words.length)}</mark>{title.slice(at + words.length)}</>
  }
  return (
    <aside className="flex min-h-0 flex-col gap-3" aria-label={t('dashboards.edit.wb.options')} data-testid="panel-options-pane">
      <SearchInput size="small" className="shrink-0" value={search} onValueChange={setSearch} placeholder={t('dashboards.edit.wb.searchOptions')} aria-label={t('dashboards.edit.wb.searchOptions')} data-testid="panel-options-search" />
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <Toggle on={changedOnly} onChange={setChangedOnly} testId="panel-options-changed-only">{t('dashboards.edit.wb.changedOnly')}</Toggle>
        {resetAsk ? (
          <span className="flex items-center gap-2 text-xs text-fg-neutral-muted" role="group" data-testid="panel-options-reset-ask">
            {t('dashboards.edit.wb.resetAsk', { n: changedAll })}
            <ActionButton size="xsmall" variant="criticalWeak" onClick={() => { update(defaultsPatch(form)); setResetAsk(false) }} data-testid="panel-options-reset-yes">{t('dashboards.edit.wb.resetYes')}</ActionButton>
            <ActionButton size="xsmall" onClick={() => setResetAsk(false)}>{t('dashboards.edit.wb.resetNo')}</ActionButton>
          </span>
        ) : changedAll > 0 ? (
          <ActionButton size="xsmall" onClick={() => setResetAsk(true)} data-testid="panel-options-reset">{t('dashboards.edit.wb.resetAll')}</ActionButton>
        ) : null}
      </div>
      {words && <p className="shrink-0 text-xs text-fg-neutral-muted" role="status" data-testid="panel-options-count">{t('dashboards.edit.wb.searchCount', { n: matched.length, total: groups.length })}</p>}
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto pr-1">
        {shown.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="panel-options-none">{changedOnly && matched.length > 0 ? t('dashboards.edit.wb.nothingChanged') : t('dashboards.edit.wb.noOptions')}</p>}
        {shown.map((g) => (
          <Accordion key={g.id} open={!!words || changedOnly || g.id === 'panel' || g.id === 'values' || aiChanged.has(AI_KEY[g.id]) || problemFields.some((f) => GROUP_FIELDS[g.id]?.test(f))} data-testid={`panel-group-${g.id}`} data-ai-changed={aiChanged.has(AI_KEY[g.id]) ? 'true' : undefined} title={<span className="flex items-center gap-2">
              {marked(g.title)}
              {(counts[g.id] ?? 0) > 0 && <Badge aria-label={t('dashboards.edit.wb.changedCount', { n: counts[g.id] })} data-testid={`panel-group-count-${g.id}`}>{counts[g.id]}</Badge>}
              {aiChanged.has(AI_KEY[g.id]) && <AiMark />}
            </span>}>
            <Divider className="mb-3" />
            {g.body}
          </Accordion>
        ))}
        {extra}
      </div>
    </aside>
  )
}
