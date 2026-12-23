import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Library, LayoutGrid, Plus, Redo2, Save, Undo2 } from 'lucide-react'

import { api } from '@/services/api'
import { useConfirm } from '@/services/confirm'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useAIState } from '@/hooks/usePrometheusQuery'
import { getCurrentClusterID } from '@/services/clusterRef'
import { hasPermission, holdsOnAnyCluster, parsePermissions } from '@/utils/permissions'
import { useModulesOn } from '@/modules/useModulesOn'
import { mayAskLimits } from '../temporary'
import { dashboardsApi } from '../api'
import { changesOn, changesSomewhere, lockedOf } from '../access'
import type { Dashboard, DashboardEnvelope, Panel, TeamRef, Variable } from '../model'
import { DASHBOARD_LOCKED, failureOf, MAX_MESSAGE, saveDashboard, type SaveOutcome } from '../writes'
import { changedElsewhere } from '../dashboardStale'
import { editLayer, unreadableState } from '../screenLayers'
import { useAIContext } from '@/hooks/useAIContext'
import { errorText } from '../variableState'
import { heldRead } from '@/utils/aiContext/readFailure'
import {
  applySettings, blankDashboard, blankPanel, copyOf, settingsForm, settingsProblems, slugOf, type PlaceForm, type SettingsForm,
} from './draft'
import { clearDraft, draftKey, loadDraft, saveDraft } from './docHistory'
import { useDocHistory } from './useDocHistory'
import { useShortcuts } from '../useShortcuts'
import { isNaiveTime, keptRange, useShownZone } from '../zoneTime'
import { editSections } from './layoutEdit'
import { applyPanelTo, deletePanelFrom, duplicatePanelIn, newPlaceForm, placeFormOf } from './docOps'
import { ServiceProblems } from './fields'
import { inputClass } from './formText'
import LayoutEditor from './LayoutEditor'
import StaleDraftNotice from './StaleDraftNotice'
import { SaveAiChanges } from '../ai/AssistParts'
import DraftBox from '../ai/draft/DraftBox'
import { tabTarget } from '../panels/roving'
import { metricNamesOfCache } from '../explore/source'
import { draftOffered, mergeDraft, saveMessage } from '../ai/draft/draft'
import { useAiChanged, type AiApply } from '../ai/useAiChanged'
import DuplicateQueriesNote from './DuplicateQueriesNote'
import { shareDuplicate } from '../sharedQuery'
import LibraryPicker from './LibraryPicker'
import PanelEditor from './PanelEditor'
import VariablesEditor from './VariablesEditor'
import SettingsEditor from './SettingsEditor'
import JsonEditor from './JsonEditor'
import TemporaryChoice from './TemporaryChoice'
import './edit.css'

const WRITE = 'resource.dashboard.write'
const TABS = ['layout', 'variables', 'settings'] as const
const TYPED = new Set(['title', 'name', 'description', 'folder', 'timeFrom', 'timeTo', 'nowDelay', 'annNamespace', 'annQueries'])
type Tab = typeof TABS[number]

interface PanelEdit {
  key: string | null
  panel: Panel
  place: PlaceForm
}

// The dashboard editor: a draft of the document in three tabs — the layout (the panels on the grid, moved with the
// pointer, the keyboard or numbers, and the panel editor), the variables and the settings — saved as one new version
// with an optional note. Nothing reaches the service before Save: it checks the document first (no audit row), then
// writes it at the version it was read at, so another save in between is said and not overwritten.
// the ids of teams, in order, for what the editor compares and sends
const failedStatusOf = (e: unknown): number | undefined => (e as { response?: { status?: number } } | null)?.response?.status
const teamIdsOf = (teams: TeamRef[]): number[] => teams.map((x) => x.id).sort((a, b) => a - b)

export default function DashboardEditor({ envelope, latest, readFailed = '', gone = false, onRetry, onHold }: {
  envelope: DashboardEnvelope | null
  // the newest read (envelope is the one edited), why the last read failed, and who holds the editor on its version
  latest?: DashboardEnvelope
  readFailed?: string
  gone?: boolean
  onRetry?: () => void
  onHold?: (envelope: DashboardEnvelope | null) => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const clusters = useClusterList()
  // the teams to share with, asked while the editor is open; a failed or empty answer offers no Team choice
  // by name once the person asks (Enter or leaving the field), never while they type
  const [teamSearch, setTeamSearch] = useState('')
  const teamChoices = useQuery({ queryKey: ['dashboards', 'teams', teamSearch], queryFn: () => dashboardsApi.teams(teamSearch), retry: false, staleTime: 60_000, placeholderData: (kept) => kept })
  // a refusal after the list was read takes the choices down; another failure keeps them and says the list could not be read again
  const teamsHeld = heldRead(teamChoices)
  const isNew = !envelope
  const id = envelope?.dashboard.metadata.id
  // an unsaved draft kept in this tab by a reload or a crash comes back as the draft, one made on an earlier version
  // with that said: the person keeps it or takes the saved one (a save of it is refused as a conflict)
  const draftId = draftKey(id)
  const baseVersion = envelope?.dashboard.metadata.version ?? 0
  const [kept] = useState(() => loadDraft<Dashboard>(tabStorage(), draftId, null, me.data?.id))
  const [restored, setRestored] = useState(kept !== null)
  const [keptMine, setKeptMine] = useState(false)
  const [notKept, setNotKept] = useState(false)
  const [variableWindow, setVariableWindow] = useState(false)
  const history = useDocHistory<Dashboard>(() => (kept ? kept.doc : envelope ? copyOf(envelope.dashboard) : blankDoc()))
  const doc = history.doc
  const setDoc = history.apply
  // the panel editor's table and log times are written in the dashboard's zone, as its axis is
  useShownZone(doc.spec.timezone ?? '')
  // the dates and times typed into the settings' range, as the fields gave them
  const typedTimes = useRef(new Set<string>())
  const [settings, setSettings] = useState<SettingsForm>(() => settingsForm(kept ? kept.doc : envelope ? envelope.dashboard : blankDoc(), kept?.visibility ?? envelope?.visibility ?? 'private', kept?.teams ?? envelope?.teams ?? []))
  const [nameTyped, setNameTyped] = useState(!isNew)
  const [tab, setTab] = useState<Tab>(isNew ? 'settings' : 'layout')
  const [panelEdit, setPanelEdit] = useState<PanelEdit | null>(null)
  const [picking, setPicking] = useState(false)
  const [jsonOpen, setJsonOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null)
  const matrix = useMemo(() => parsePermissions(me.data?.permissions_matrix), [me.data])
  const cluster = doc.metadata.scope.cluster || '*'
  const mayWrite = isNew ? holdsOnAnyCluster(matrix, WRITE) : hasPermission(matrix, WRITE, cluster)
  // a new dashboard that ends by itself: the hours it lasts, asked only while the service has temporary dashboards on and of a person who may write one
  const [temporaryHours, setTemporaryHours] = useState<number | null>(null)
  const modulesOn = useModulesOn()
  const asksLimits = mayAskLimits(isNew, modulesOn, mayWrite)
  const temporary = useQuery({ queryKey: ['dashboards', 'temporary'], queryFn: dashboardsApi.temporaryLimits, enabled: asksLimits, retry: false, staleTime: 5 * 60_000 })
  const temporaryHeld = heldRead(temporary)
  const limitsAgainFailed = asksLimits && !!temporaryHeld.failure
  const limitsFailed = asksLimits && temporary.isError && !temporaryHeld.failure
  // what the AI help changed in each panel, kept past the panel editor's Apply for the Save dialog
  const aiChanged = useAiChanged()
  // the AI draft put into this editor: its card, kept for the Save dialog (the save is the approval)
  const [aiDraft, setAiDraft] = useState<{ id: string } | null>(() => (kept?.ai ? { id: kept.ai } : null))
  const aiState = useAIState()
  const [message, setMessage] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const start = useRef(JSON.stringify([envelope?.dashboard ?? null, envelope?.visibility ?? 'private', envelope?.visibility === 'team' ? teamIdsOf(envelope.teams ?? []) : []]))
  const left = useRef(false)
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>())

  // a grant limited to namespaces holds write and changes no dashboard: no Save or Delete the service would refuse (a
  // new dashboard: while some cluster's grant may change dashboards, as the list offers New)
  // a locked dashboard takes no delete and a save only of the lock turned off in Settings (the service refuses any other with 409
  // dashboard_locked, told as locked): Save stays, as it is the one way to unlock from here; the Unlock button is on the dashboard's page
  const allowed = isNew ? changesSomewhere(me.data) : changesOn(me.data, cluster)
  const locked = !isNew && lockedOf(envelope?.dashboard)
  const mayChange = allowed
  const noSave = !me.data || allowed ? undefined : mayWrite ? 'namespaces_only' : 'no_write'
  const mayDelete = !isNew && mayChange && !locked
  const ownsIt = isNew || envelope?.owner_user_id === me.data?.id
  const dirty = isNew ? JSON.stringify(doc) !== JSON.stringify(blankDoc()) : JSON.stringify([doc, settings.visibility, settings.visibility === 'team' ? teamIdsOf(settings.teams) : []]) !== start.current
  const holding = dirty || panelEdit !== null || jsonOpen || saving || variableWindow
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the envelope is the one edited since the hold began
  useEffect(() => { onHold?.(holding ? envelope : null) }, [holding])
  const movedOn = !!envelope && !!latest && changedElsewhere(envelope, latest)
  const clusterRows = (clusters.data ?? []).map((c) => ({ id: c.id, name: c.display_name || c.id }))
  const sections = useMemo(() => editSections(doc.spec.layout), [doc.spec.layout])
  const sectionNames = sections.map((s) => (s.row ? s.row.title || t('dashboards.view.row') : t('dashboards.edit.layout.top')))
  const panelSummaries = useMemo(() => Object.fromEntries(Object.entries(doc.spec.panels ?? {}).map(([k, p]) => [k, { title: p.title ?? '', kind: p.kind }])), [doc.spec.panels])
  const settingsIssues = settingsProblems(settings, envelope?.dashboard.spec.time)
  const panelCount = Object.keys(doc.spec.panels ?? {}).length
  // the reads of one refresh that count against a person's minute of log and trace reads
  const logReads = Object.values(doc.spec.panels ?? {}).flatMap((p) => p.queries ?? []).filter((q) => !q.hide && ['loki', 'victorialogs', 'tempo'].includes(q.store ?? '')).length
  const consoleCluster = getCurrentClusterID()
  const draftShown = draftOffered({ ai: aiState, modulesOn: modulesOn.names, matrix, me: me.data, cluster: consoleCluster, panels: panelCount })
  // the draft stays in the editor's mind only while its panels are there (Undo can take them out)
  const fromDraft = aiDraft !== null && panelCount > 0
  useEffect(() => { if (aiDraft && panelCount === 0) setAiDraft(null) }, [aiDraft, panelCount])
  // the floating chat is told the draft: which dashboard, its panels by title and kind, unsaved changes and the last save's answer
  useAIContext(
    editLayer({
      isNew, id: id ?? '', title: doc.metadata.title, cluster, version: envelope?.dashboard.metadata.version, dirty, tab,
      panels: Object.values(doc.spec.panels ?? {}).map((p) => ({ title: p.title ?? '', kind: p.kind })), variables: (doc.spec.variables ?? []).length,
      unread: { ...(teamChoices.isError && !teamsHeld.failure ? { teams: teamChoices.error } : {}), ...(teamsHeld.failure ? { teamsRefresh: teamChoices.error } : {}), ...(limitsFailed ? { temporary: temporary.error } : {}), ...(limitsAgainFailed ? { temporaryRefresh: temporary.error } : {}) },
      ...(noSave ? { noSave } : {}),
      ...(outcome ? { saved: { kind: outcome.kind, ...('reason' in outcome ? { reason: outcome.reason } : {}), ...(outcome.kind === 'invalid' ? { problems: outcome.problems.length } : {}) } } : {}),
    }),
    [isNew, id, doc, cluster, envelope, dirty, tab, outcome, teamChoices.isError, teamChoices.error, !!teamsHeld.failure, limitsFailed, limitsAgainFailed, temporary.error, noSave],
  )

  // the draft is kept in this tab while it holds changes, and dropped once it is saved, left or thrown away
  useEffect(() => {
    if (left.current) return
    // a draft that names no owner would be offered to whoever signs in next: none is kept until the person is known
    const owner = me.data?.id
    if (!dirty) clearDraft(tabStorage(), draftId)
    // a range still being typed when the tab is read again would come back read on the viewer's clock
    else if (owner) setNotKept(!saveDraft(tabStorage(), draftId, { v: 1, base: doc.metadata.version ?? 0, doc: { ...doc, spec: { ...doc.spec, time: keptRange(doc.spec.time, typedTimes.current, doc.spec.timezone ?? '') } }, visibility: settings.visibility, teams: settings.teams, ...(aiDraft ? { ai: aiDraft.id } : {}), owner }))
  }, [dirty, doc, settings.visibility, settings.teams, draftId, aiDraft, me.data?.id])

  // Undo and Redo go one change back or forward, whoever made it (the person's edits and the AI help's are one line);
  // the settings tab's form is read again from the document the step gave
  const step = (to: Dashboard) => setSettings((s) => settingsForm(to, s.visibility, s.teams))
  const undoChange = () => { if (history.canUndo) step(history.undo()) }
  const redoChange = () => { if (history.canRedo) step(history.redo()) }
  useShortcuts('editor', { undo: undoChange, redo: redoChange, ...(mayChange ? { save: () => openSave() } : {}) }, !panelEdit && !saving && !picking)
  const discardRestored = () => {
    clearDraft(tabStorage(), draftId)
    const original = envelope ? copyOf(envelope.dashboard) : blankDoc()
    setDoc(original)
    setSettings(settingsForm(original, envelope?.visibility ?? 'private', envelope?.teams ?? []))
    setRestored(false)
  }

  // the saved version in place of a draft made on an earlier one, after a question
  const takeSaved = async () => {
    if (await confirm({ title: t('dashboards.edit.live.discardTitle'), message: t('dashboards.edit.live.discardMessage'), confirmLabel: t('dashboards.edit.live.discardConfirm'), danger: true })) discardRestored()
  }

  // a reload or a closed tab asks first while the draft holds changes
  useEffect(() => {
    if (!dirty) return
    const onUnload = (e: BeforeUnloadEvent) => {
      if (left.current) return
      e.preventDefault()
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [dirty])

  const back = isNew ? '/dashboards' : `/dashboards/${encodeURIComponent(id ?? '')}`
  const go = async (path: string) => {
    if (dirty && !(await confirm({ title: t('dashboards.edit.leaveTitle'), message: t('dashboards.edit.leaveMessage'), confirmLabel: t('dashboards.edit.leave'), danger: true }))) return
    left.current = true
    clearDraft(tabStorage(), draftId)
    navigate(path)
  }
  const leave = () => go(back)

  const changeSettings = (change: Partial<SettingsForm>) => {
    if (change.name !== undefined) setNameTyped(true)
    for (const time of [change.timeFrom, change.timeTo]) if (time !== undefined && isNaiveTime(time)) typedTimes.current.add(time)
    const next = { ...settings, ...change }
    if (isNew && !nameTyped && change.title !== undefined) next.name = slugOf(change.title)
    setSettings(next)
    // the letters typed into one field are one Undo step
    const fields = Object.keys(change)
    const typed = fields.length === 1 && TYPED.has(fields[0]) ? `settings.${fields[0]}` : undefined
    setDoc((d) => applySettings(d, next), 'person', typed)
  }

  const applyJson = (next: Dashboard) => {
    setDoc(next)
    setSettings((s) => settingsForm(next, s.visibility, s.teams))
    setJsonOpen(false)
  }
  const setLayout = (layout: Dashboard['spec']['layout']) => setDoc((d) => ({ ...d, spec: { ...d.spec, layout } }))
  const shareQuery = (dup: Parameters<typeof shareDuplicate>[1]) => setDoc((d) => ({ ...d, spec: { ...d.spec, panels: shareDuplicate(d.spec.panels, dup) } }))
  const setVariables = (variables: Variable[], parts?: Pick<Dashboard['spec'], 'panels' | 'layout' | 'links'>) => setDoc((d) => {
    const spec: Dashboard['spec'] = { ...d.spec, variables, ...(parts ?? {}) }
    if (parts && !parts.links) delete spec.links
    if (variables.length === 0) delete spec.variables
    return { ...d, spec }
  })

  const editPanel = (key: string) => setPanelEdit({ key, panel: doc.spec.panels[key], place: placeFormOf(doc, key) })
  const addPanel = () => setPanelEdit({ key: null, panel: blankPanel('timeseries'), place: newPlaceForm(doc) })
  const applyPanel = (panel: Panel, place: PlaceForm, ai?: AiApply) => {
    const key = panelEdit?.key ?? null
    setDoc((d) => applyPanelTo(d, key, panel, place), ai ? 'ai' : 'person')
    // what the AI help changed stays until Save, which shows it (the editor's own marks go with the editor)
    aiChanged.carry(key, panel.title ?? '', ai)
    setPanelEdit(null)
  }
  const duplicatePanel = (key: string) => setDoc((d) => duplicatePanelIn(d, key))
  const deletePanel = async (key: string) => {
    const title = doc.spec.panels[key]?.title || key
    if (!(await confirm({ title: t('dashboards.edit.panel.deleteTitle'), message: t('dashboards.edit.panel.deleteMessage', { title }), confirmLabel: t('dashboards.edit.panel.deleteConfirm'), danger: true }))) return
    setDoc((d) => deletePanelFrom(d, key))
    aiChanged.drop(key)
  }

  // The AI draft's card was rejected when it came here: the document is the person's now, as one AI change (one Undo),
  // and the Save dialog is where it is approved. What the person chose in Settings stays (mergeDraft).
  const putDraft = (draft: DashboardEnvelope, approvalId: string) => {
    const merged = mergeDraft(doc, draft.dashboard)
    setDoc(merged, 'ai')
    setSettings((s) => settingsForm(merged, s.visibility, s.teams))
    setTab('layout')
    setAiDraft({ id: approvalId })
  }

  const openSave = () => {
    setOutcome(null)
    if (settingsIssues.length > 0) {
      setTab('settings')
      return
    }
    if (aiDraft && fromDraft && message === '') setMessage(saveMessage(aiDraft.id, (short) => t('dashboards.ai.draft.saveMessage', { id: short })))
    setSaving(true)
  }
  const save = async () => {
    setBusy(true)
    const result = await saveDashboard(dashboardsApi, { id, dashboard: doc, visibility: settings.visibility, teams: teamIdsOf(settings.teams), message: message.slice(0, MAX_MESSAGE), ...(isNew && temporary.data && temporaryHours ? { expiresInHours: temporaryHours } : {}) })
    setBusy(false)
    if (result.kind === 'saved') {
      left.current = true
      clearDraft(tabStorage(), draftId)
      // away at once, without the version read before the save: the view reads the saved one itself
      queryClient.removeQueries({ queryKey: ['dashboards', 'one', result.envelope.dashboard.metadata.id] })
      navigate(`/dashboards/${encodeURIComponent(result.envelope.dashboard.metadata.id ?? '')}`)
      void queryClient.invalidateQueries({ queryKey: ['dashboards'] })
      return
    }
    setOutcome(result)
    if (result.kind === 'invalid' || result.kind === 'conflict') setSaving(false)
  }
  // the saved document takes the screen; at the same version the editor is not made again, so it is put back here
  const readAgain = () => {
    discardRestored()
    setOutcome(null)
    onHold?.(null)
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', id] })
  }
  const reloadMoved = async () => {
    if (dirty && !(await confirm({ title: t('dashboards.edit.live.discardTitle'), message: t('dashboards.edit.live.discardMessage'), confirmLabel: t('dashboards.edit.live.discardConfirm'), danger: true }))) return
    readAgain()
  }
  const deleteDashboard = async () => {
    setDeleteError('')
    const title = doc.metadata.title
    if (!(await confirm({ title: t('dashboards.edit.deleteTitle'), message: t('dashboards.edit.deleteMessage', { title }), confirmLabel: t('dashboards.edit.deleteConfirm'), danger: true, typeToConfirm: envelope?.dashboard.metadata.title }))) return
    try {
      await dashboardsApi.remove(id ?? '')
      left.current = true
      clearDraft(tabStorage(), draftId)
      queryClient.removeQueries({ queryKey: ['dashboards', 'one', id] })
      navigate('/dashboards')
      void queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    } catch (err) {
      setDeleteError(failureOf(err).code === DASHBOARD_LOCKED ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : errorText(err))
    }
  }

  // the tabs: arrows, Home and End move between them (APG Tabs, automatic activation)
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const to = e.altKey || e.ctrlKey || e.metaKey ? null : tabTarget(e.key, TABS.indexOf(tab), TABS.length)
    const next = to === null ? null : TABS[to]
    if (!next) return
    e.preventDefault()
    setTab(next)
    tabRefs.current.get(next)?.focus()
  }
  const tabName = (k: Tab) => (k === 'layout' ? t('dashboards.edit.tabLayout') : k === 'variables' ? t('dashboards.edit.tabVariables') : t('dashboards.edit.tabSettings'))

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 p-6" data-testid="dashboard-editor">
      <Link
        to={back}
        onClick={(e) => { e.preventDefault(); void leave() }}
        className="w-fit rounded-sm text-xs text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
        data-testid="editor-back"
      >
        {isNew ? t('dashboards.view.back') : t('dashboards.edit.backToDashboard')}
      </Link>
      <div className="page-head items-start">
        <div className="min-w-0">
          <h1 className="flex items-center gap-3 text-3xl font-medium text-ink">
            <LayoutGrid aria-hidden className="h-7 w-7 shrink-0 text-slate-400" />
            <span className="truncate">{isNew ? t('dashboards.edit.newTitle') : t('dashboards.edit.title', { title: envelope?.dashboard.metadata.title })}</span>
          </h1>
          <p className="mt-1 text-xs text-slate-400" data-testid="editor-state">
            {dirty ? t('dashboards.edit.unsaved') : isNew ? ' ' : t('dashboards.edit.atVersion', { version: envelope?.dashboard.metadata.version ?? 0 })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={undoChange} disabled={!history.canUndo} className="btn btn-secondary flex items-center gap-2" title={t('dashboards.edit.undoHint')} data-testid="editor-undo" data-by={history.lastBy}>
            <Undo2 aria-hidden className="h-4 w-4" />
            {t('dashboards.edit.undo')}
          </button>
          <button type="button" onClick={redoChange} disabled={!history.canRedo} className="btn btn-secondary flex items-center gap-2" title={t('dashboards.edit.redoHint')} data-testid="editor-redo">
            <Redo2 aria-hidden className="h-4 w-4" />
            {t('dashboards.edit.redo')}
          </button>
          {mayChange && (
            <button type="button" onClick={openSave} className="btn btn-primary flex items-center gap-2" data-testid="editor-save">
              <Save aria-hidden className="h-4 w-4" />
              {t('dashboards.edit.save')}
            </button>
          )}
        </div>
      </div>
      {movedOn && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-xs text-notice-text-warning" data-testid="editor-changed-elsewhere">
          <span>{t('dashboards.view.changedElsewhereEditing')}</span>
          <button type="button" className="btn-row" onClick={() => void reloadMoved()} data-testid="editor-changed-reload">{t('dashboards.view.changedReload')}</button>
        </div>
      )}
      {readFailed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-notice-text-failed" data-testid="editor-read-failed">
          {t(gone ? 'dashboards.view.goneKept' : 'dashboards.view.readFailedKept', { reason: readFailed })}
          <button type="button" className="btn-row" onClick={onRetry}>{t('dashboards.view.readRetry')}</button>
        </p>
      )}
      {restored && dirty && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-xs text-notice-text-warning" data-testid="editor-restored">
          <span>{t('dashboards.edit.restored')}</span>
          <button type="button" className="btn-row" onClick={discardRestored} data-testid="editor-restored-discard">{t('dashboards.edit.restoredDiscard')}</button>
        </div>
      )}
      {!isNew && !keptMine && (doc.metadata.version ?? 0) < baseVersion && <StaleDraftNotice where="editor" draft={doc} saved={envelope.dashboard} onKeep={() => setKeptMine(true)} onTake={() => void takeSaved()} />}
      {notKept && dirty && <p role="alert" className="text-xs text-notice-text-failed" data-testid="editor-draft-not-kept">{t('dashboards.view.draftNotKept')}</p>}

      {allowed && locked && <p className="text-xs text-notice-text-warning" data-testid="editor-locked">{t('dashboards.view.lockedHint', 'This dashboard is locked against changes. Anyone who may edit it can unlock it.')}</p>}
      {noSave === 'no_write' && <p className="text-xs text-notice-text-warning" data-testid="editor-no-write">{t('dashboards.edit.noWrite', { permission: WRITE })}</p>}
      {noSave === 'namespaces_only' && <p className="text-xs text-notice-text-warning" data-testid="editor-limited">{t('dashboards.edit.limited')}</p>}
      {teamsHeld.failure && <p role="alert" className="text-xs text-notice-text-failed" data-testid="dashboard-teams-refresh-failed">{t('dashboards.edit.teamsRefreshFailed', { reason: errorText(teamChoices.error) })}</p>}
      {teamChoices.isError && !teamsHeld.failure && <p role="alert" className="text-xs text-notice-text-failed" data-testid={unreadableState(failedStatusOf(teamChoices.error)) === 'refused' ? 'dashboard-teams-refused' : 'dashboard-teams-failed'}>{t(unreadableState(failedStatusOf(teamChoices.error)) === 'refused' ? 'dashboards.edit.teamsRefused' : 'dashboards.edit.teamsFailed', { reason: errorText(teamChoices.error) })}</p>}
      {limitsAgainFailed && <p role="alert" className="text-xs text-notice-text-failed" data-testid="dashboard-temporary-refresh-failed">{t('dashboards.edit.temporaryRefreshFailed', { reason: errorText(temporary.error) })}</p>}
      {limitsFailed && <p role="alert" className="text-xs text-notice-text-failed" data-testid={failedStatusOf(temporary.error) === 403 ? 'dashboard-temporary-refused' : 'dashboard-temporary-failed'}>{t(failedStatusOf(temporary.error) === 403 ? 'dashboards.edit.temporaryRefused' : 'dashboards.edit.temporaryFailed', { reason: errorText(temporary.error) })}</p>}
      {outcome?.kind === 'invalid' && <ServiceProblems problems={outcome.problems} title={t('dashboards.edit.invalid')} testId="editor-problems" />}
      {outcome?.kind === 'conflict' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs" data-testid="editor-conflict">
          <p className="text-notice-text-failed">{t('dashboards.edit.conflict', { reason: outcome.reason })}</p>
          <button type="button" className="btn-row" onClick={readAgain} data-testid="editor-read-again">{t('dashboards.edit.readAgain')}</button>
        </div>
      )}
      {settingsIssues.length > 0 && tab !== 'settings' && <p className="text-xs text-notice-text-warning">{t('dashboards.edit.settingsProblems')}</p>}

      {draftShown && <DraftBox cluster={consoleCluster} scopeCluster={cluster} names={metricNamesOfCache(queryClient.getQueriesData({ queryKey: ['dashboards', 'explore', 'metrics', consoleCluster, ''] }))} onUse={putDraft} />}
      {!draftShown && fromDraft && history.lastBy === 'ai' && <p role="status" className="text-xs text-slate-300" data-testid="ai-draft-loaded">{t('dashboards.ai.draft.loaded')}</p>}

      <div role="tablist" aria-label={t('dashboards.edit.tabs')} className="flex gap-1 border-b border-hairline">
        {TABS.map((k) => (
          <button
            key={k}
            ref={(el) => { if (el) tabRefs.current.set(k, el); else tabRefs.current.delete(k) }}
            type="button"
            role="tab"
            id={`dash-tab-${k}`}
            aria-selected={tab === k}
            aria-controls={`dash-panel-${k}`}
            tabIndex={tab === k ? 0 : -1}
            onClick={() => setTab(k)}
            onKeyDown={onTabKey}
            className="dash-edit-tab -mb-px min-h-8 rounded-t-md border-b-2 border-transparent px-3 py-1.5 text-sm text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400 aria-selected:border-primary-400 aria-selected:text-ink"
            data-testid={`editor-tab-${k}`}
          >
            {tabName(k)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`dash-panel-${tab}`} aria-labelledby={`dash-tab-${tab}`} className="flex flex-col gap-3 pt-1">
        {tab === 'layout' && (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-primary flex items-center gap-2 text-sm" onClick={addPanel} data-testid="editor-add-panel">
                <Plus aria-hidden className="h-4 w-4" />
                {t('dashboards.edit.panel.add')}
              </button>
              <button type="button" className="btn btn-secondary flex items-center gap-2 text-sm" onClick={() => setPicking(true)} data-testid="editor-add-library-panel">
                <Library aria-hidden className="h-4 w-4" />
                {t('dashboards.library.add')}
              </button>
            </div>
            <DuplicateQueriesNote panels={doc.spec.panels ?? {}} onShare={shareQuery} />
            {Object.keys(doc.spec.panels ?? {}).length === 0
              ? (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-sm text-slate-400">{t('dashboards.view.noPanels')}</p>
                  {isNew && mayChange && (
                    <div className="flex flex-wrap gap-2" data-testid="editor-start">
                      <button type="button" className="btn-row" onClick={() => void go('/dashboards?tab=templates')} data-testid="editor-start-templates">{t('dashboards.edit.startTemplates')}</button>
                      <button type="button" className="btn-row" onClick={() => void go('/dashboards/import')} data-testid="editor-start-import">{t('dashboards.edit.startImport')}</button>
                    </div>
                  )}
                </div>
              )
              : <LayoutEditor layout={doc.spec.layout} panels={panelSummaries} onLayout={setLayout} onEdit={editPanel} onDuplicate={duplicatePanel} onDelete={(k) => void deletePanel(k)} />}
          </>
        )}
        {tab === 'variables' && <VariablesEditor variables={doc.spec.variables ?? []} onChange={setVariables} cluster={cluster} doc={doc.spec} onOpenChange={setVariableWindow} />}
        {tab === 'settings' && (
          <>
            <SettingsEditor logReads={logReads} form={settings} problems={settingsIssues} onChange={changeSettings} isNew={isNew} ownsIt={ownsIt} clusters={clusterRows} teamChoices={teamsHeld.data?.teams ?? []} teamMore={teamsHeld.data?.more ?? false} teamMine={teamsHeld.data?.mine ?? []} onTeamSearch={setTeamSearch} />
            {mayChange && <div className="mt-4"><button type="button" className="btn-row" onClick={() => setJsonOpen(true)} data-testid="editor-json-open">{t('dashboards.edit.json.open')}</button></div>}
            {isNew && temporaryHeld.data && <TemporaryChoice hours={temporaryHours} maxHours={temporaryHeld.data.max_hours} onChange={setTemporaryHours} />}
            {mayDelete && (
              <div className="mt-4 flex flex-col gap-2 border-t border-hairline pt-4">
                <div>
                  <button type="button" className="btn-row-danger" onClick={() => void deleteDashboard()} data-testid="editor-delete">{t('dashboards.edit.delete')}</button>
                </div>
                {deleteError && <p role="alert" className="text-xs text-notice-text-failed">{t('dashboards.edit.deleteFailed', { reason: deleteError })}</p>}
              </div>
            )}
          </>
        )}
      </div>

      {jsonOpen && <JsonEditor doc={doc} onApply={applyJson} onClose={() => setJsonOpen(false)} />}

      {picking && (
        <LibraryPicker
          onClose={() => setPicking(false)}
          onPick={(panel) => {
            setDoc((d) => applyPanelTo(d, null, panel, newPlaceForm(d, panel.kind)))
            setPicking(false)
          }}
        />
      )}

      {panelEdit && (
        <PanelEditor
          panelKey={panelEdit.key}
          panel={panelEdit.panel}
          place={panelEdit.place}
          sections={sectionNames}
          context={{ variables: doc.spec.variables ?? [], time: doc.spec.time, timezone: doc.spec.timezone, timeSpec: { weekStart: doc.spec.weekStart, fiscalYearStartMonth: doc.spec.fiscalYearStartMonth, nowDelay: doc.spec.nowDelay }, scopeCluster: cluster, dashboardId: id, title: doc.metadata.title }}
          onApply={applyPanel}
          onClose={() => setPanelEdit(null)}
        />
      )}

      {saving && (
        <ModalFrame
          size="sm"
          title={isNew ? t('dashboards.edit.saveNewTitle') : t('dashboards.edit.saveTitle')}
          onClose={() => setSaving(false)}
          busy={busy}
          testId="editor-save-dialog"
          footerStart={outcome && outcome.kind !== 'invalid' && outcome.kind !== 'conflict' && outcome.kind !== 'saved'
            ? <span role="alert" className="text-notice-text-failed" data-testid="editor-save-failed">{t('dashboards.edit.saveFailed', { reason: 'locked' in outcome && outcome.locked ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : outcome.reason })}</span>
            : undefined}
          footer={(
            <>
              <button type="button" className={modalButton.cancel} onClick={() => setSaving(false)} disabled={busy}>{t('common.cancel', { defaultValue: 'Cancel' })}</button>
              <button type="button" className={modalButton.primary} onClick={() => void save()} disabled={busy} data-testid="editor-save-confirm">{busy ? t('dashboards.edit.saving') : t('dashboards.edit.save')}</button>
            </>
          )}
        >
          {fromDraft && <p className="text-xs text-slate-300" data-testid="save-ai-draft">{t('dashboards.ai.draft.saveLine', { count: panelCount })}</p>}
          <SaveAiChanges byPanel={aiChanged.byPanel} />
          <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
            {t('dashboards.edit.message')}
            <input type="text" value={message} maxLength={MAX_MESSAGE} onChange={(e) => setMessage(e.target.value)} className={inputClass} placeholder={t('dashboards.edit.messageHint')} data-testid="editor-message" />
          </label>
        </ModalFrame>
      )}
    </div>
  )

}

// The tab's own storage, which a browser may refuse (private windows, a policy): no draft is kept then.
function tabStorage(): Storage | undefined {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

// A new dashboard starts on the cluster its viewer picks ("*"), the service's default for one with no cluster.
const blankDoc = () => blankDashboard('*')
