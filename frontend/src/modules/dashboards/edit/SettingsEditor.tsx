import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { isImeKey } from '@/utils/ime'
import { Accordion } from '@/components/ui/Accordion'
import { Box } from '@/components/ui/Box'
import { Fieldset } from '@/components/ui/Field'
import { SearchInput } from '@/components/ui/SearchInput'
import { TagInput } from '@/components/ui/TagInput'
import { TextField, Textarea } from '@/components/ui/TextField'
import { QUICK_RANGES, calendarRanges, refreshChoices, refreshSeconds, resolveRange, zoneChoices } from '../timeRange'
import { ANNOTATION_LAYERS } from '../annotations'
import type { TeamRef } from '../model'
import type { FieldProblem, SettingsForm } from './draft'
import { FieldSelect, Segmented, Toggle } from './controls'
import { Field } from './fields'
import GrafanaAnnotationsList from './GrafanaAnnotationsList'
import { problemOf, problemText, tagLimitIssue, tagsOf } from './formText'
import { absoluteText, useZoneField, zoneLabel } from '../zoneTime'
import { Divider } from '@/components/ui/Divider'
import ScrollFog from '@/components/ui/ScrollFog'

export interface SettingsEditorProps {
  form: SettingsForm
  problems: FieldProblem[]
  onChange: (change: Partial<SettingsForm>) => void
  // a new dashboard's name follows its title until it is typed; an existing one's stays
  isNew: boolean
  // only its owner changes a dashboard's visibility and its cluster (the cluster is shown as text to anyone else)
  ownsIt: boolean
  clusters: { id: string; name: string }[]
  // the teams a dashboard may be shared with; none (no Teams set up, or the list is not read) offers no Team choice
  teamChoices?: TeamRef[]
  // there are more teams than the list holds: the field above it searches them
  teamMore?: boolean
  // the ids of the person's own teams, marked in the list
  teamMine?: number[]
  // asked to search the teams by name (Enter or leaving the field), never while typing; '' lists the first ones again
  onTeamSearch?: (q: string) => void
  // "Others can" (view only for others) is offered where the server has it; only the owner or an administrator changes it
  accessOffered?: boolean
  mayLock?: boolean
  // what "view only" does not cover (OpenLinks), drawn under the choice while it is on
  linkNotice?: ReactNode
  // the log and trace reads one refresh of the dashboard makes
  logReads?: number
  // false: the folder is shown and not changed (another's dashboard the person does not manage as shared)
  folderOpen?: boolean
  // the stored dashboard is shared and others do not see it
  hidden?: boolean
  // under the folder field and under "Private"
  folderNotes?: ReactNode
  privateNotes?: ReactNode
  // the button that opens who has the dashboard
  permissions?: ReactNode
}

// a person's log and trace reads a minute for a dashboard (the service's logReadsPerMinute, docs/dashboards.md)
const LOG_READS_A_MINUTE = 60

const CUSTOM = 'custom'
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

// The settings tab. What a person writes is the title, a description and the tags (tags as chips); the dashboard's
// name is made from the title, the time range opens from a list of the usual ones, and the refresh, time zone, cursor,
// cluster and visibility are choices. The name, the folder and a range of its own are under "More".
export default function SettingsEditor({ form, problems, onChange, isNew, ownsIt, clusters, teamChoices = [], teamMore = false, teamMine = [], onTeamSearch, accessOffered = false, mayLock = false, linkNotice, logReads = 0, folderOpen = true, hidden = false, folderNotes, privateNotes, permissions }: SettingsEditorProps) {
  const { t } = useTranslation()
  const span = resolveRange({ from: form.timeFrom, to: form.timeTo }, Date.now())
  const every = refreshSeconds(form.refresh, span ? span.toMs - span.fromMs : 0)
  const readsAMinute = every > 0 ? Math.round((logReads * 60) / every) : 0
  const p = (field: string) => problemOf(t, problems, field)
  // a time the dashboard's clocks skip is said with the zone, as the time picker says it
  const skipped = (field: string) => problems.some((x) => x.field === field && x.code === 'skipped')
  const rangeProblemOf = (field: string) => (skipped(field) ? problemText(t, 'skipped', zoneLabel(form.timezone, Date.now(), t('dashboards.view.zoneBrowser'))) : p(field))
  const clusterOptions = [{ id: '*', name: t('dashboards.list.anyCluster') }, ...clusters, ...(form.cluster !== '*' && !clusters.some((c) => c.id === form.cluster) ? [{ id: form.cluster, name: form.cluster }] : [])]
  const calendar = calendarRanges(Number(form.fiscalYear))
  const ranges = [...calendar, ...QUICK_RANGES]
  const quick = ranges.find((q) => q.from === form.timeFrom && q.to === form.timeTo)
  // "custom" is picked, or the range is one the list has no entry for
  const [custom, setCustom] = useState(false)
  const rangeValue = quick && !custom ? quick.key : CUSTOM
  const calendarKeys = new Set(calendar.map((q) => q.key))
  const rangeOptions = [...ranges.map((q) => ({ value: q.key, label: calendarKeys.has(q.key) ? t(`dashboards.view.calendar.${q.key}`) : t('dashboards.view.last', { span: q.key }) })), { value: CUSTOM, label: t('dashboards.edit.settings.customRange') }]
  const pickRange = (key: string) => {
    const q = ranges.find((r) => r.key === key)
    setCustom(key === CUSTOM)
    if (q) onChange({ timeFrom: q.from, timeTo: q.to })
  }
  const fromField = useZoneField(form.timeFrom, form.timezone, (timeFrom) => onChange({ timeFrom }))
  const toField = useZoneField(form.timeTo, form.timezone, (timeTo) => onChange({ timeTo }))
  const zones = zoneChoices(form.timezone)
  // a time held back because the old zone skips it is the moment the new zone's clock names
  const changeZone = (timezone: string) => onChange({
    timezone,
    ...(skipped('timeFrom') ? { timeFrom: absoluteText(form.timeFrom, timezone) } : {}),
    ...(skipped('timeTo') ? { timeTo: absoluteText(form.timeTo, timezone) } : {}),
  })
  // a dashboard that is already Team keeps the choice shown whatever the list says
  const teamOffered = teamChoices.length > 0 || form.visibility === 'team'
  // the teams picked stay on top however the search moves; the list under them is the answer's, at most what it holds
  const picked = new Set(form.teams.map((x) => x.id))
  const offered = teamChoices.filter((x) => !picked.has(x.id))
  const [teamQuery, setTeamQuery] = useState('')
  const toggleTeam = (team: TeamRef) => onChange({ teams: picked.has(team.id) ? form.teams.filter((x) => x.id !== team.id) : [...form.teams, team] })
  const teamLabel = (team: TeamRef) => (team.source === 'oidc' ? t('dashboards.teamSharing.ssoName', { name: team.name }) : team.name) + (teamMine.includes(team.id) ? ` ${t('dashboards.teamSharing.mine')}` : '')
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2" data-testid="settings-editor">
      <Field label={t('dashboards.edit.settings.title')} problem={p('title')} required>
        {(ids) => <TextField {...ids} value={form.title} maxLength={100} onChange={(e) => onChange({ title: e.target.value })} className="w-full min-w-0" data-testid="settings-title" />}
      </Field>
      <Field label={t('dashboards.edit.settings.tags')} hint={tagLimitIssue(form.tags) ? t(`dashboards.edit.settings.tagsOver.${tagLimitIssue(form.tags)}`) : t('dashboards.edit.settings.tagsHint')}>
        {(ids) => <TagInput {...ids} values={tagsOf(form.tags)} onChange={(tags) => onChange({ tags: tags.join(', ') })} removeLabel={(tag) => t('dashboards.edit.settings.removeTag', { tag })} placeholder={t('dashboards.edit.settings.addTag')} data-testid="settings-tags-input" />}
      </Field>
      <Field label={t('dashboards.edit.settings.description')} className="md:col-span-2">
        {(ids) => <Textarea mono {...ids} rows={2} value={form.description} onChange={(e) => onChange({ description: e.target.value })} className="w-full min-w-0" />}
      </Field>

      <Field label={t('dashboards.edit.settings.timeRange')} hint={t('dashboards.edit.settings.timeRangeHint', { from: form.timeFrom, to: form.timeTo })}>
        {(ids) => <FieldSelect ids={ids} value={rangeValue} onChange={pickRange} options={rangeOptions} testId="settings-range" />}
      </Field>
      <Field label={t('dashboards.view.autoRefresh')} problem={p('refresh')}>
        {(ids) => (
          <FieldSelect
            ids={ids}
            value={form.refresh}
            onChange={(v) => onChange({ refresh: v })}
            options={refreshChoices(form.refresh).map((r) => ({ value: r, label: r === 'auto' ? t('dashboards.view.refreshAuto', { interval: t('dashboards.edit.settings.autoByRange') }) : r ? t('dashboards.view.every', { interval: r }) : t('dashboards.view.refreshOff') }))}
            testId="settings-refresh"
          />
        )}
      </Field>
      {readsAMinute > LOG_READS_A_MINUTE && <p role="status" className="text-xs text-fg-warning-contrast md:col-span-2" data-testid="settings-log-rate">{t('dashboards.edit.settings.logRate', { reads: readsAMinute, limit: LOG_READS_A_MINUTE })}</p>}
      <Field label={t('dashboards.edit.settings.timezone')} hint={t('dashboards.edit.settings.timezoneHint')}>
        {(ids) => <FieldSelect ids={ids} value={form.timezone || 'browser'} onChange={(v) => changeZone(v === 'browser' ? '' : v)} options={zones.map((z) => ({ value: z, label: z === 'browser' ? t('dashboards.edit.settings.zoneBrowser') : z === 'utc' ? 'UTC' : z }))} testId="settings-timezone" />}
      </Field>
      <Toggle on={form.locked} onChange={(on) => onChange({ locked: on })} hint={t('dashboards.edit.settings.lockHint', 'Stops changes made by mistake. It is not a permission.')} testId="settings-lock">{t('dashboards.edit.settings.lock', 'Lock this dashboard')}</Toggle>
      <Field label={t('dashboards.edit.settings.weekStart')}>
        {(ids) => (
          <FieldSelect
            ids={ids}
            value={form.weekStart}
            onChange={(v) => onChange({ weekStart: v })}
            options={[{ value: '', label: t('dashboards.edit.settings.weekStartDefault') }, ...['saturday', 'sunday', 'monday'].map((d) => ({ value: d, label: d[0].toUpperCase() + d.slice(1) }))]}
            testId="settings-week-start"
          />
        )}
      </Field>
      <Field label={t('dashboards.edit.settings.fiscalYear')}>
        {(ids) => (
          <FieldSelect
            ids={ids}
            value={form.fiscalYear}
            onChange={(v) => onChange({ fiscalYear: v })}
            options={MONTHS.map((m, i) => ({ value: String(i), label: m }))}
            testId="settings-fiscal-year"
          />
        )}
      </Field>
      <Field label={t('dashboards.edit.settings.nowDelay')} hint={t('dashboards.edit.settings.nowDelayHint')} problem={p('nowDelay')}>
        {(ids) => <TextField {...ids} value={form.nowDelay} onChange={(e) => onChange({ nowDelay: e.target.value })} aria-invalid={!!p('nowDelay')} mono className="w-full min-w-0" data-testid="settings-now-delay" />}
      </Field>
      <Toggle on={form.hideTimePicker} onChange={(on) => onChange({ hideTimePicker: on })} hint={t('dashboards.edit.settings.hideTimePickerHint')} testId="settings-hide-time-picker">{t('dashboards.edit.settings.hideTimePicker')}</Toggle>
      <Field label={t('dashboards.edit.settings.cursorSync')}>
        {(ids) => (
          <FieldSelect
            ids={ids}
            value={form.cursorSync === 'none' ? '' : form.cursorSync}
            onChange={(v) => onChange({ cursorSync: v })}
            options={[
              { value: '', label: t('dashboards.edit.settings.cursorNone') },
              { value: 'shared', label: t('dashboards.edit.settings.cursorShared') },
              { value: 'sharedTooltip', label: t('dashboards.edit.settings.cursorTooltip') },
            ]}
            testId="settings-cursor"
          />
        )}
      </Field>

      <Box padding="sm" className="md:col-span-2">
        <Fieldset label={t('dashboards.edit.settings.annotations')} className="[&>div]:gap-3" data-testid="settings-annotations">
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.settings.annotationsHint')}</p>
        <Toggle on={form.annRollouts} onChange={(on) => onChange({ annRollouts: on })} testId="settings-ann-rollouts">{t('dashboards.edit.settings.annRollouts')}</Toggle>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label={t('dashboards.edit.settings.annEvents')}>
            {(ids) => (
              <FieldSelect ids={ids} value={form.annEvents} onChange={(v) => onChange({ annEvents: v as SettingsForm['annEvents'] })} testId="settings-ann-events"
                options={[
                  { value: 'none', label: t('dashboards.edit.settings.annEventsNone') },
                  { value: 'warning', label: t('dashboards.edit.settings.annEventsWarning') },
                  { value: 'all', label: t('dashboards.edit.settings.annEventsAll') },
                ]} />
            )}
          </Field>
          <Field label={t('dashboards.edit.settings.annNamespace')} hint={t('dashboards.edit.settings.annNamespaceHint')} problem={p('annNamespace')}>
            {(ids) => <TextField {...ids} value={form.annNamespace} maxLength={63} onChange={(e) => onChange({ annNamespace: e.target.value })} mono className="w-full min-w-0" data-testid="settings-ann-namespace" />}
          </Field>
        </div>
        <Field label={t('dashboards.edit.settings.annQueries')} hint={t('dashboards.edit.settings.annQueriesHint')} problem={p('annQueries')}>
          {(ids) => <Textarea mono {...ids} rows={3} value={form.annQueries} onChange={(e) => onChange({ annQueries: e.target.value })} className="w-full min-w-0" spellCheck={false} data-testid="settings-ann-queries" />}
        </Field>
        <div className="flex flex-col gap-1" role="group" aria-label={t('dashboards.edit.settings.annHidden')} data-testid="settings-ann-hidden">
          <span className="text-xs text-fg-neutral-muted">{t('dashboards.edit.settings.annHidden')}</span>
          <div className="flex flex-wrap gap-3">
            {ANNOTATION_LAYERS.map((k) => (
              <Toggle key={k} on={form.annHidden.includes(k)} onChange={(on) => onChange({ annHidden: ANNOTATION_LAYERS.filter((x) => (x === k ? on : form.annHidden.includes(x))) })} testId={`settings-ann-hidden-${k}`}>{t(`dashboards.edit.optv.${k}`)}</Toggle>
            ))}
          </div>
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.settings.annHiddenHint')}</p>
        </div>
        <GrafanaAnnotationsList list={form.grafana ?? []} onChange={(grafana) => onChange({ grafana })} problem={p('grafana')} />
        </Fieldset>
      </Box>

      <Field label={t('dashboards.list.colCluster')} hint={ownsIt ? t('dashboards.edit.settings.clusterHint') : t('dashboards.edit.settings.ownerOnly')}>
        {(ids) => (ownsIt
          ? <FieldSelect ids={ids} value={form.cluster} onChange={(v) => onChange({ cluster: v })} options={clusterOptions.map((c) => ({ value: c.id, label: c.name }))} testId="settings-cluster" />
          : <TextField {...ids} value={clusterOptions.find((c) => c.id === form.cluster)?.name ?? form.cluster} readOnly className="w-full min-w-0" data-testid="settings-cluster-kept" />)}
      </Field>
      <Fieldset label={t('dashboards.list.colVisibility')}>
        <Segmented
          label={t('dashboards.list.colVisibility')}
          value={form.visibility}
          disabled={!ownsIt}
          onChange={(v) => onChange({ visibility: v as SettingsForm['visibility'] })}
          options={[
            { value: 'private', label: t('dashboards.list.private'), testId: 'settings-visibility-private' },
            { value: 'shared', label: t('dashboards.list.shared'), testId: 'settings-visibility-shared' },
            ...(teamOffered ? [{ value: 'team', label: t('dashboards.teamSharing.team'), hint: t('dashboards.teamSharing.teamHint'), testId: 'settings-visibility-team' }] : []),
          ]}
        />
        {form.visibility === 'team' && (
          <fieldset className="mt-1 flex flex-col gap-1" data-testid="settings-teams" aria-describedby={p('teams') ? 'settings-teams-problem' : undefined}>
            <legend className="text-xs text-fg-neutral-muted">{t('dashboards.teamSharing.pick')}</legend>
            {onTeamSearch && (
              <SearchInput className="w-full" value={teamQuery} maxLength={100} placeholder={t('dashboards.teamSharing.search')} aria-label={t('dashboards.teamSharing.search')}
                onValueChange={setTeamQuery} onClear={() => onTeamSearch('')} onBlur={() => onTeamSearch(teamQuery.trim())}
                onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); onTeamSearch(teamQuery.trim()) } }} data-testid="settings-team-search" />
            )}
            <ScrollFog className="flex max-h-56 flex-col gap-1" data-testid="settings-team-list">
              {[...form.teams, ...offered].map((team) => (
                <Toggle key={team.id} on={picked.has(team.id)} disabled={!ownsIt} onChange={() => toggleTeam(team)} testId={`settings-team-${team.id}`}>{teamLabel(team)}</Toggle>
              ))}
            </ScrollFog>
            {teamMore && <p className="text-xs text-fg-neutral-muted" data-testid="settings-team-more">{t('dashboards.teamSharing.more')}</p>}
            {p('teams') && <p id="settings-teams-problem" role="alert" className="text-xs text-fg-critical">{p('teams')}</p>}
          </fieldset>
        )}
        {!ownsIt && <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.settings.ownerOnly')}</p>}
        {hidden && form.visibility === 'shared' && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="settings-hidden">{t('dashboards.folders.hidden')}</p>}
        {form.visibility === 'private' && privateNotes}
        {permissions}
        {accessOffered && form.visibility !== 'private' && (form.cluster === '*'
          ? <p className="text-xs text-fg-neutral-muted" data-testid="settings-access-every-cluster">{t('dashboards.viewOnly.everyCluster')}</p>
          : (
            <Fieldset label={t('dashboards.viewOnly.others')} hint={mayLock ? undefined : t('dashboards.viewOnly.whoChanges')}>
              <Segmented
                label={t('dashboards.viewOnly.others')}
                value={form.editAccess}
                disabled={!mayLock}
                testId="settings-access"
                onChange={(v) => onChange({ editAccess: v as SettingsForm['editAccess'] })}
                options={[
                  { value: 'inherit', label: t('dashboards.viewOnly.edit'), testId: 'settings-access-edit' },
                  { value: 'owner', label: t('dashboards.viewOnly.mark'), testId: 'settings-access-view' },
                ]}
              />
              {form.visibility === 'team' && form.editAccess === 'owner' && <p className="text-xs text-fg-neutral-muted" data-testid="settings-access-team">{t('dashboards.viewOnly.teamAdmins')}</p>}
              {form.editAccess === 'owner' && linkNotice}
            </Fieldset>
          ))}
      </Fieldset>

      <Accordion className="md:col-span-2" title={t('dashboards.edit.variables.more')} open={custom || !!p('name') || !!p('folder') || !!p('timeFrom') || !!p('timeTo') || undefined} data-testid="settings-more">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Divider className="col-span-full" />
          <Field label={t('dashboards.edit.settings.name')} problem={p('name')} required hint={isNew ? t('dashboards.edit.settings.nameHint') : t('dashboards.edit.settings.nameKept')}>
            {(ids) => <TextField {...ids} value={form.name} readOnly={!isNew} maxLength={63} onChange={(e) => onChange({ name: e.target.value })} mono className="w-full min-w-0" data-testid="settings-name" />}
          </Field>
          <div className="flex flex-col gap-1">
            <Field label={t('dashboards.edit.settings.folder')} problem={p('folder')} hint={folderOpen ? undefined : t('dashboards.viewOnly.whoChanges')}>
              {(ids) => <TextField {...ids} value={form.folder} readOnly={!folderOpen} maxLength={100} onChange={(e) => onChange({ folder: e.target.value })} className="w-full min-w-0" data-testid="settings-folder" />}
            </Field>
            {folderNotes}
          </div>
          {rangeValue === CUSTOM && (
            <>
              <Field label={t('dashboards.edit.settings.timeFrom')} problem={rangeProblemOf('timeFrom')} hint={t('dashboards.edit.settings.timeHint')}>
                {(ids) => <TextField {...ids} {...fromField.input} mono className="w-full min-w-0" />}
              </Field>
              <Field label={t('dashboards.edit.settings.timeTo')} problem={rangeProblemOf('timeTo')}>
                {(ids) => <TextField {...ids} {...toField.input} mono className="w-full min-w-0" />}
              </Field>
            </>
          )}
        </div>
      </Accordion>
    </div>
  )
}
