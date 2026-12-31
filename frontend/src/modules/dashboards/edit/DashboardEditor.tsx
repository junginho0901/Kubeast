import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Library, LayoutGrid, Plus, Redo2, Save, Undo2 } from '@/components/ui/icons'

import { api } from '@/services/api'
import { useConfirm } from '@/services/confirm'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'
import { Tabs } from '@/components/ui/Tabs'
import { TextField } from '@/components/ui/TextField'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useAIState } from '@/hooks/usePrometheusQuery'
import { getCurrentClusterID } from '@/services/clusterRef'
import { hasPermission, holdsOnAnyCluster, parsePermissions } from '@/utils/permissions'
import { useModulesOn } from '@/modules/useModulesOn'
import { mayAskLimits } from '../temporary'
import { dashboardsApi } from '../api'
import { changesDashboard, changesSomewhere, lockedOf, makesOn, managesOn, mayOnlyView, type EditAccess } from '../access'
import type { Dashboard, DashboardEnvelope, Panel, TeamRef, Variable } from '../model'
import { DASHBOARD_LOCKED, DASHBOARD_VIEW_ONLY, failureOf, MAX_MESSAGE, saveDashboard, type SaveOutcome } from '../writes'
import { changedElsewhere } from '../dashboardStale'
import { editLayer, unreadableState } from '../screenLayers'
import { useAIContext } from '@/hooks/useAIContext'
import { errorText } from '../variableState'
import { heldRead } from '@/utils/aiContext/readFailure'
import {
  applySettings, blankDashboard, blankPanel, copyOf, settingsForm, settingsProblems, slugOf, renamedDoc, renamedForm, type PlaceForm, type SettingsForm,
} from './draft'
import { clearDraft, draftKey, loadDraft, saveDraft } from './docHistory'
import { useDocHistory } from './useDocHistory'
import { useShortcuts } from '../useShortcuts'
import { isNaiveTime, keptRange, useShownZone } from '../zoneTime'
import { editSections } from './layoutEdit'
import { applyPanelTo, deletePanelFrom, duplicatePanelIn, newPlaceForm, placeFormOf } from './docOps'
import { ServiceProblems } from './fields'
import LayoutEditor from './LayoutEditor'
import StaleDraftNotice from './StaleDraftNotice'
import { SaveAiChanges } from '../ai/AssistParts'
import DraftBox from '../ai/draft/DraftBox'
import { metricNamesOfCache } from '../explore/source'
import { draftOffered, fixOffered, mergeDraft, overwrites, saveMessage } from '../ai/draft/draft'
import type { DraftCard } from '../ai/draft/useDashboardDraft'
import { useAiChanged, type AiApply } from '../ai/useAiChanged'
import DuplicateQueriesNote from './DuplicateQueriesNote'
import { shareDuplicate } from '../sharedQuery'
import { saveAsCopy } from '../provisioned'
import { trashApi } from '../trash'
import LibraryPicker from './LibraryPicker'
import PanelEditor from './PanelEditor'
import VariablesEditor, { type RenamedParts } from './VariablesEditor'
import SettingsEditor from './SettingsEditor'
import FolderNotes, { PrivateNotes } from './FolderNotes'
import PermissionsDialog from '../PermissionsDialog'
import { wideningMessage } from '../widening'
import OpenLinks from './OpenLinks'
import JsonEditor from './JsonEditor'
import TemporaryChoice from './TemporaryChoice'
import { unitsUsed } from './unit/units'
import './edit.css'
import { Divider } from '@/components/ui/Divider'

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
  // which AI draft's card each document of the Undo line came from ('' none), for the Save dialog (the save is the approval)
  const [cards] = useState(() => new WeakMap<Dashboard, string>())
  const history = useDocHistory<Dashboard>(() => {
    const first = kept ? kept.doc : envelope ? copyOf(envelope.dashboard) : blankDoc()
    if (kept?.ai) cards.set(first, kept.ai)
    return first
  }, (from, to) => {
    const card = cards.get(from)
    if (card !== undefined && !cards.has(to)) cards.set(to, card)
  })
  const doc = history.doc
  const setDoc = history.apply
  // the panel editor's table and log times are written in the dashboard's zone, as its axis is
  useShownZone(doc.spec.timezone ?? '')
  // the dates and times typed into the settings' range, as the fields gave them
  const typedTimes = useRef(new Set<string>())
  const [settings, setSettings] = useState<SettingsForm>(() => settingsForm(kept ? kept.doc : envelope ? envelope.dashboard : blankDoc(), kept?.visibility ?? envelope?.visibility ?? 'private', kept?.teams ?? envelope?.teams ?? [], kept?.editAccess ?? envelope?.edit_access ?? 'inherit'))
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
  const aiState = useAIState()
  const [message, setMessage] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [refusedViewOnly, setRefusedViewOnly] = useState(false)
  const [permissionsOpen, setPermissionsOpen] = useState(false)
  const savedAccess: EditAccess = envelope?.edit_access ?? 'inherit'
  const start = useRef(JSON.stringify([envelope?.dashboard ?? null, envelope?.visibility ?? 'private', envelope?.visibility === 'team' ? teamIdsOf(envelope.teams ?? []) : [], envelope?.edit_access ?? 'inherit']))
  const left = useRef(false)

  // a grant limited to namespaces holds write and changes no dashboard: no Save or Delete the service would refuse (a
  // new dashboard: while some cluster's grant may change dashboards, as the list offers New)
  // a locked dashboard takes no delete and a save only of the lock turned off in Settings (the service refuses any other with 409
  // dashboard_locked, told as locked): Save stays, as it is the one way to unlock from here; the Unlock button is on the dashboard's page
  // the service's can_edit is of the cluster the dashboard is on: a move to another is judged by the grant there
  const onItsCluster = !isNew && cluster === (envelope.dashboard.metadata.scope.cluster || '*') ? envelope : undefined
  // one closed to the person stays closed whatever cluster their draft names
  const viewOnly = !isNew && mayOnlyView(me.data, envelope, envelope.dashboard.metadata.scope.cluster || '*')
  const allowed = isNew ? changesSomewhere(me.data) : !viewOnly && changesDashboard(me.data, onItsCluster, cluster)
  const locked = !isNew && lockedOf(envelope?.dashboard)
  const mayChange = allowed
  const noSave = !me.data || allowed ? undefined : viewOnly ? 'view_only' : mayWrite ? 'namespaces_only' : 'no_write'
  // one kept from files is not saved here (its file is what is changed): a copy is, and it is deleted once its file is gone
  const provisioned = isNew ? undefined : envelope?.provisioned
  const mayDelete = !isNew && mayChange && (provisioned ? provisioned.missing : !locked)
  const ownsIt = isNew || envelope?.owner_user_id === me.data?.id
  // "view only": where the server answers it, turned on and off by the owner or an administrator
  const accessOffered = isNew || typeof envelope.can_edit === 'boolean'
  const mayLock = isNew || (allowed && (ownsIt || managesOn(me.data, cluster)))
  const mayCopyViewOnly = viewOnly && makesOn(me.data, cluster)
  // who has it and giving it: the service's can_manage
  const manages = !isNew && envelope.can_manage === true
  // another's name and folder are changed by those who manage it, while it is shared; a server with no can_manage judges the save alone
  const folderOpen = ownsIt || typeof envelope?.can_manage !== 'boolean' || (manages && envelope.visibility === 'shared')
  const dirty = isNew ? JSON.stringify(doc) !== JSON.stringify(blankDoc()) : JSON.stringify([doc, settings.visibility, settings.visibility === 'team' ? teamIdsOf(settings.teams) : [], settings.editAccess]) !== start.current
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
  // a dashboard with panels is changed by words where it may be saved, or saved as a copy
  const fixShown = mayChange && !locked && fixOffered({ dashboard: onItsCluster, ai: aiState, modulesOn: modulesOn.names, matrix, me: me.data, cluster: consoleCluster, panels: panelCount, dashboardCluster: cluster })
  // the card of the document on the screen: Undo and Redo move it with the document
  const aiDraft = panelCount > 0 ? cards.get(doc) || '' : ''
  const docNow = useRef(doc)
  docNow.current = doc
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
    else if (owner) setNotKept(!saveDraft(tabStorage(), draftId, { v: 1, base: doc.metadata.version ?? 0, doc: { ...doc, spec: { ...doc.spec, time: keptRange(doc.spec.time, typedTimes.current, doc.spec.timezone ?? '') } }, visibility: settings.visibility, teams: settings.teams, ...(settings.editAccess !== savedAccess ? { editAccess: settings.editAccess } : {}), ...(aiDraft ? { ai: aiDraft } : {}), owner }))
  }, [dirty, doc, settings.visibility, settings.teams, settings.editAccess, savedAccess, draftId, aiDraft, me.data?.id])

  // Undo and Redo go one change back or forward, whoever made it (the person's edits and the AI help's are one line);
  // the settings tab's form is read again from the document the step gave
  const step = (to: Dashboard) => setSettings((s) => settingsForm(to, s.visibility, s.teams, s.editAccess))
  const undoChange = () => { if (history.canUndo) step(history.undo()) }
  const redoChange = () => { if (history.canRedo) step(history.redo()) }
  useShortcuts('editor', { undo: undoChange, redo: redoChange, ...(mayChange && !provisioned ? { save: () => openSave() } : {}) }, !panelEdit && !saving && !picking)
  const discardRestored = () => {
    clearDraft(tabStorage(), draftId)
    const original = envelope ? copyOf(envelope.dashboard) : blankDoc()
    cards.set(original, '')
    setDoc(original)
    setSettings(settingsForm(original, envelope?.visibility ?? 'private', envelope?.teams ?? [], savedAccess))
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
    setSettings((s) => settingsForm(next, s.visibility, s.teams, s.editAccess))
    setJsonOpen(false)
  }
  const setLayout = (layout: Dashboard['spec']['layout']) => setDoc((d) => ({ ...d, spec: { ...d.spec, layout } }))
  const shareQuery = (dup: Parameters<typeof shareDuplicate>[1]) => setDoc((d) => ({ ...d, spec: { ...d.spec, panels: shareDuplicate(d.spec.panels, dup) } }))
  const setVariables = (variables: Variable[], parts?: RenamedParts) => {
    // the settings form holds the annotations too
    setSettings((s) => renamedForm(s, parts?.annotations))
    setDoc((d) => renamedDoc(d, variables, parts))
  }

  const editPanel = (key: string) => setPanelEdit({ key, panel: doc.spec.panels[key], place: placeFormOf(doc, key) })
  const addPanel = () => setPanelEdit({ key: null, panel: blankPanel('timeseries'), place: newPlaceForm(doc) })
  const applyPanel = (panel: Panel, place: PlaceForm, ai?: AiApply) => {
    const key = panelEdit?.key ?? null
    setDoc((d) => applyPanelTo(d, key, panel, place, envelope?.dashboard), ai ? 'ai' : 'person')
    // what the AI help changed stays until Save, which shows it (the editor's own marks go with the editor)
    aiChanged.carry(key, panel.title ?? '', ai)
    setPanelEdit(null)
  }
  const duplicatePanel = (key: string) => setDoc((d) => duplicatePanelIn(d, key, envelope?.dashboard))
  const deletePanel = async (key: string) => {
    const title = doc.spec.panels[key]?.title || key
    if (!(await confirm({ title: t('dashboards.edit.panel.deleteTitle'), message: t('dashboards.edit.panel.deleteMessage', { title }), confirmLabel: t('dashboards.edit.panel.deleteConfirm'), danger: true }))) return
    setDoc((d) => deletePanelFrom(d, key))
    aiChanged.drop(key)
  }

  // The AI draft's card was rejected when it came here: the document is the person's now, as one AI change (one Undo),
  // and the Save dialog is where it is approved. What the person chose in Settings stays (mergeDraft).
  const putDraft = (draft: DashboardEnvelope, approvalId: string, card: DraftCard) => {
    const before = docNow.current
    const merged = mergeDraft(before, draft.dashboard, card.origin)
    cards.set(merged, approvalId)
    setDoc(merged, 'ai')
    // a new dashboard takes the draft's "view only", which its plan shows; a saved one keeps what its owner chose
    setSettings((s) => settingsForm(merged, s.visibility, s.teams, isNew && draft.edit_access === 'owner' ? 'owner' : s.editAccess))
    setTab('layout')
  }
  // what the person changed while the AI was asked is written over only after they say so
  // A draft that did not start from the editor's document takes its spec's place whole: what the person had put into it before asking counts too.
  const specOf = (d: Dashboard) => JSON.stringify(applySettings(d, settingsForm(d, 'private', [])).spec)
  const lostBy = (card: DraftCard) => !!card.since && (overwrites(docNow.current, card.since, card.envelope.dashboard, card.origin)
    || (card.origin !== card.since && (!!envelope || specOf(docNow.current) !== specOf(blankDoc()))))
  const mayPutDraft = async (card: DraftCard) => !lostBy(card)
    || confirm({ title: t('dashboards.ai.draft.lostTitle'), message: t('dashboards.ai.draft.lostMessage'), confirmLabel: t('dashboards.ai.draft.lostConfirm'), danger: true })

  const openSave = () => {
    setOutcome(null)
    if (settingsIssues.length > 0) {
      setTab('settings')
      return
    }
    if (aiDraft && message === '') setMessage(saveMessage(aiDraft, (short) => t(isNew ? 'dashboards.ai.draft.saveMessage' : 'dashboards.ai.draft.saveMessageFix', { id: short })))
    setSaving(true)
  }
  const save = async () => {
    // an administrator outside the dashboard's teams sees it only while it is "view only"
    const losesIt = !ownsIt && envelope?.visibility === 'team' && savedAccess === 'owner' && settings.editAccess === 'inherit'
      && !(envelope.teams ?? []).some((x) => teamsHeld.data?.mine?.includes(x.id))
    if (losesIt && !(await confirm({ title: t('dashboards.viewOnly.loseTitle'), message: t('dashboards.viewOnly.loseMessage'), confirmLabel: t('dashboards.edit.save'), danger: true }))) return
    setBusy(true)
    const request = { id, dashboard: doc, visibility: settings.visibility, teams: teamIdsOf(settings.teams), ...(settings.editAccess !== savedAccess ? { editAccess: settings.editAccess } : {}), message: message.slice(0, MAX_MESSAGE), ...(isNew && temporary.data && temporaryHours ? { expiresInHours: temporaryHours } : {}) }
    let result = await saveDashboard(dashboardsApi, request)
    if (result.kind === 'widens') {
      const message = await wideningMessage(t, doc, cluster)
      if (!(await confirm({ title: t('dashboards.folders.widenTitle'), message, confirmLabel: t('dashboards.folders.widenConfirm'), danger: true }))) {
        setBusy(false)
        return
      }
      // the same version: a save that came in between is still a conflict
      result = await saveDashboard(dashboardsApi, { ...request, confirmWiden: true })
    }
    setBusy(false)
    if (result.kind === 'saved') {
      left.current = true
      clearDraft(tabStorage(), draftId)
      // away at once, without the version read before the save: the view reads the saved one itself
      queryClient.removeQueries({ queryKey: ['dashboards', 'one', result.envelope.dashboard.metadata.id] })
      navigate(losesIt ? '/dashboards' : `/dashboards/${encodeURIComponent(result.envelope.dashboard.metadata.id ?? '')}`)
      void queryClient.invalidateQueries({ queryKey: ['dashboards'] })
      return
    }
    if (result.kind === 'refused' && result.viewOnly) {
      // the draft stays; the read after it says "view only" to whoever leaves the editor
      setSaving(false)
      setRefusedViewOnly(true)
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', id] })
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
  const saveCopy = async () => {
    setBusy(true)
    setOutcome(null)
    const result = await saveAsCopy(dashboardsApi, doc)
    setBusy(false)
    if (result.kind !== 'saved') return setOutcome(result)
    left.current = true
    clearDraft(tabStorage(), draftId)
    navigate(`/dashboards/${encodeURIComponent(result.envelope.dashboard.metadata.id ?? '')}`)
    void queryClient.invalidateQueries({ queryKey: ['dashboards'] })
  }
  const deleteDashboard = async () => {
    setDeleteError('')
    const title = doc.metadata.title
    // how long Recently deleted keeps it is the installation's, which the trash's list says
    const days = provisioned ? await trashApi.list().then((l) => l.keep_days, () => undefined) : undefined
    const message = !provisioned ? t('dashboards.edit.deleteMessage', { title }) : days ? t('dashboards.provisioning.deleteMessage', { title, days }) : t('dashboards.provisioning.deleteMessageNoDays', { title })
    if (!(await confirm({ title: t('dashboards.edit.deleteTitle'), message, confirmLabel: t('dashboards.edit.deleteConfirm'), danger: true, typeToConfirm: envelope?.dashboard.metadata.title }))) return
    try {
      await dashboardsApi.remove(id ?? '')
      left.current = true
      clearDraft(tabStorage(), draftId)
      queryClient.removeQueries({ queryKey: ['dashboards', 'one', id] })
      navigate('/dashboards')
      void queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    } catch (err) {
      const code = failureOf(err).code
      if (code === DASHBOARD_VIEW_ONLY) void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', id] })
      setDeleteError(code === DASHBOARD_VIEW_ONLY ? t('dashboards.viewOnly.ask') : code === DASHBOARD_LOCKED ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : errorText(err))
    }
  }

  const tabName = (k: Tab) => (k === 'layout' ? t('dashboards.edit.tabLayout') : k === 'variables' ? t('dashboards.edit.tabVariables') : t('dashboards.edit.tabSettings'))

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3" data-testid="dashboard-editor">
      <LinkButton
        to={back}
        onClick={(e) => { e.preventDefault(); void leave() }}
        size="xs"
        className="w-fit"
        data-testid="editor-back"
      >
        {isNew ? t('dashboards.view.back') : t('dashboards.edit.backToDashboard')}
      </LinkButton>
      {/* basis-auto: the buttons take the next line before the title is cut */}
      <PageHead
        className="items-start [&>div:first-child]:min-w-0 [&>div:first-child]:basis-auto"
        title={(
          <span className="flex items-center gap-3">
            <LayoutGrid aria-hidden className="h-7 w-7 shrink-0 text-fg-neutral-muted" />
            <span className="truncate">{isNew ? t('dashboards.edit.newTitle') : t('dashboards.edit.title', { title: envelope?.dashboard.metadata.title })}</span>
          </span>
        )}
        description={(
          <span className="text-xs" data-testid="editor-state">
            {dirty ? t('dashboards.edit.unsaved') : isNew ? ' ' : t('dashboards.edit.atVersion', { version: envelope?.dashboard.metadata.version ?? 0 })}
          </span>
        )}
        actions={(
          <>
            <ActionButton onClick={undoChange} disabled={!history.canUndo} prefixIcon={<Undo2 aria-hidden className="h-4 w-4" />} title={t('dashboards.edit.undoHint')} data-testid="editor-undo" data-by={history.lastBy}>
              {t('dashboards.edit.undo')}
            </ActionButton>
            <ActionButton onClick={redoChange} disabled={!history.canRedo} prefixIcon={<Redo2 aria-hidden className="h-4 w-4" />} title={t('dashboards.edit.redoHint')} data-testid="editor-redo">
              {t('dashboards.edit.redo')}
            </ActionButton>
            {((mayChange && provisioned) || mayCopyViewOnly) && (
              <ActionButton variant="brandSolid" onClick={() => void saveCopy()} loading={busy} disabled={busy} data-testid="editor-save-copy">
                {t('dashboards.provisioning.saveAsCopy')}
              </ActionButton>
            )}
            {mayChange && !provisioned && (
              <ActionButton variant="brandSolid" onClick={openSave} prefixIcon={<Save aria-hidden className="h-4 w-4" />} data-testid="editor-save">
                {t('dashboards.edit.save')}
              </ActionButton>
            )}
          </>
        )}
      />
      {movedOn && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-xs text-fg-warning-contrast" data-testid="editor-changed-elsewhere">
          <span>{t('dashboards.view.changedElsewhereEditing')}</span>
          <ActionButton size="xsmall" onClick={() => void reloadMoved()} data-testid="editor-changed-reload">{t('dashboards.view.changedReload')}</ActionButton>
        </div>
      )}
      {readFailed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-fg-critical" data-testid="editor-read-failed">
          {t(gone ? 'dashboards.view.goneKept' : 'dashboards.view.readFailedKept', { reason: readFailed })}
          <ActionButton size="xsmall" onClick={onRetry}>{t('dashboards.view.readRetry')}</ActionButton>
        </p>
      )}
      {restored && dirty && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-xs text-fg-warning-contrast" data-testid="editor-restored">
          <span>{t(viewOnly ? 'dashboards.provisioning.draftHeld' : 'dashboards.edit.restored')}</span>
          <ActionButton size="xsmall" onClick={discardRestored} data-testid="editor-restored-discard">{t('dashboards.edit.restoredDiscard')}</ActionButton>
        </div>
      )}
      {!isNew && !keptMine && (doc.metadata.version ?? 0) < baseVersion && <StaleDraftNotice where="editor" draft={doc} saved={envelope.dashboard} onKeep={() => setKeptMine(true)} onTake={() => void takeSaved()} />}
      {notKept && dirty && <p role="alert" className="text-xs text-fg-critical" data-testid="editor-draft-not-kept">{t('dashboards.view.draftNotKept')}</p>}

      {provisioned && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="editor-provisioned">{provisioned.missing ? t('dashboards.provisioning.gone') : t('dashboards.provisioning.managedHint', { source: provisioned.source })}</p>}
      {viewOnly && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="editor-view-only">{t('dashboards.viewOnly.ask')}</p>}
      {refusedViewOnly && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs" data-testid="editor-view-only-refused">
          <p className="text-fg-critical">{t('dashboards.viewOnly.refused')}</p>
          {makesOn(me.data, cluster) && <ActionButton size="xsmall" loading={busy} disabled={busy} onClick={() => void saveCopy()} data-testid="editor-view-only-copy">{t('dashboards.provisioning.saveAsCopy')}</ActionButton>}
        </div>
      )}
      {(provisioned || viewOnly || refusedViewOnly) && outcome && outcome.kind !== 'saved' && <p role="alert" className="text-xs text-fg-critical" data-testid="editor-copy-failed">{t('dashboards.provisioning.copyFailed', { reason: outcome.kind === 'invalid' ? outcome.problems.map((p) => `${p.path}: ${p.message}`).join('; ') : outcome.reason })}</p>}
      {!provisioned && allowed && locked && <p className="text-xs text-fg-warning-contrast" data-testid="editor-locked">{t('dashboards.view.lockedHint', 'This dashboard is locked against changes. Anyone who may edit it can unlock it.')}</p>}
      {noSave === 'no_write' && <p className="text-xs text-fg-warning-contrast" data-testid="editor-no-write">{t('dashboards.edit.noWrite', { permission: WRITE })}</p>}
      {noSave === 'namespaces_only' && <p className="text-xs text-fg-warning-contrast" data-testid="editor-limited">{t('dashboards.edit.limited')}</p>}
      {teamsHeld.failure && <p role="alert" className="text-xs text-fg-critical" data-testid="dashboard-teams-refresh-failed">{t('dashboards.edit.teamsRefreshFailed', { reason: errorText(teamChoices.error) })}</p>}
      {teamChoices.isError && !teamsHeld.failure && <p role="alert" className="text-xs text-fg-critical" data-testid={unreadableState(failedStatusOf(teamChoices.error)) === 'refused' ? 'dashboard-teams-refused' : 'dashboard-teams-failed'}>{t(unreadableState(failedStatusOf(teamChoices.error)) === 'refused' ? 'dashboards.edit.teamsRefused' : 'dashboards.edit.teamsFailed', { reason: errorText(teamChoices.error) })}</p>}
      {limitsAgainFailed && <p role="alert" className="text-xs text-fg-critical" data-testid="dashboard-temporary-refresh-failed">{t('dashboards.edit.temporaryRefreshFailed', { reason: errorText(temporary.error) })}</p>}
      {limitsFailed && <p role="alert" className="text-xs text-fg-critical" data-testid={failedStatusOf(temporary.error) === 403 ? 'dashboard-temporary-refused' : 'dashboard-temporary-failed'}>{t(failedStatusOf(temporary.error) === 403 ? 'dashboards.edit.temporaryRefused' : 'dashboards.edit.temporaryFailed', { reason: errorText(temporary.error) })}</p>}
      {outcome?.kind === 'invalid' && <ServiceProblems problems={outcome.problems} title={t('dashboards.edit.invalid')} testId="editor-problems" />}
      {outcome?.kind === 'conflict' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs" data-testid="editor-conflict">
          <p className="text-fg-critical">{t('dashboards.edit.conflict', { reason: outcome.reason })}</p>
          <ActionButton size="xsmall" onClick={readAgain} data-testid="editor-read-again">{t('dashboards.edit.readAgain')}</ActionButton>
        </div>
      )}
      {settingsIssues.length > 0 && tab !== 'settings' && <p className="text-xs text-fg-warning-contrast">{t('dashboards.edit.settingsProblems')}</p>}

      {(draftShown || fixShown) && <DraftBox saved={!isNew} fix={fixShown} doc={doc} mayUse={mayPutDraft} cluster={consoleCluster} scopeCluster={cluster} names={metricNamesOfCache(queryClient.getQueriesData({ queryKey: ['dashboards', 'explore', 'metrics', consoleCluster, ''] }))} onUse={putDraft} />}
      {!draftShown && !!aiDraft && history.lastBy === 'ai' && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="ai-draft-loaded">{t('dashboards.ai.draft.loaded')}</p>}

      <Tabs
        activation="manual"
        aria-label={t('dashboards.edit.tabs')}
        value={tab}
        onValueChange={setTab}
        tabs={TABS.map((k) => ({ value: k, label: tabName(k), id: `dash-tab-${k}`, controls: `dash-panel-${k}`, testId: `editor-tab-${k}` }))}
      />

      <div role="tabpanel" id={`dash-panel-${tab}`} aria-labelledby={`dash-tab-${tab}`} className="flex flex-col gap-3 pt-1">
        {tab === 'layout' && (
          <>
            <div className="flex flex-wrap gap-2">
              <ActionButton onClick={addPanel} prefixIcon={<Plus aria-hidden className="h-4 w-4" />} data-testid="editor-add-panel">
                {t('dashboards.edit.panel.add')}
              </ActionButton>
              <ActionButton onClick={() => setPicking(true)} prefixIcon={<Library aria-hidden className="h-4 w-4" />} data-testid="editor-add-library-panel">
                {t('dashboards.library.add')}
              </ActionButton>
            </div>
            <DuplicateQueriesNote panels={doc.spec.panels ?? {}} onShare={shareQuery} />
            {Object.keys(doc.spec.panels ?? {}).length === 0
              ? (
                <Card className="flex flex-col items-center">
                  <ResultSection
                    size="small"
                    title={t('dashboards.view.noPanels')}
                    action={isNew && mayChange ? (
                      <div className="flex flex-wrap gap-2" data-testid="editor-start">
                        <ActionButton size="xsmall" onClick={() => void go('/dashboards?tab=templates')} data-testid="editor-start-templates">{t('dashboards.edit.startTemplates')}</ActionButton>
                        <ActionButton size="xsmall" onClick={() => void go('/dashboards/import')} data-testid="editor-start-import">{t('dashboards.edit.startImport')}</ActionButton>
                      </div>
                    ) : undefined}
                  />
                </Card>
              )
              : <LayoutEditor layout={doc.spec.layout} panels={panelSummaries} onLayout={setLayout} onEdit={editPanel} onDuplicate={duplicatePanel} onDelete={(k) => void deletePanel(k)} />}
          </>
        )}
        {tab === 'variables' && <VariablesEditor variables={doc.spec.variables ?? []} onChange={setVariables} cluster={cluster} doc={doc.spec} onOpenChange={setVariableWindow} />}
        {tab === 'settings' && (
          <>
            <SettingsEditor logReads={logReads} form={settings} problems={settingsIssues} onChange={changeSettings} isNew={isNew} ownsIt={ownsIt} clusters={clusterRows} teamChoices={teamsHeld.data?.teams ?? []} teamMore={teamsHeld.data?.more ?? false} teamMine={teamsHeld.data?.mine ?? []} onTeamSearch={setTeamSearch} accessOffered={accessOffered} mayLock={mayLock} folderOpen={folderOpen} hidden={!!envelope?.hidden_from_others}
              folderNotes={<FolderNotes document={{ ...doc, metadata: { ...doc.metadata, folder: settings.folder.trim() } }} visibility={settings.visibility} saved={envelope ? { folder: envelope.dashboard.metadata.folder ?? '', visibility: envelope.visibility } : undefined} ownsIt={ownsIt} />}
              privateNotes={(isNew || typeof envelope.can_manage === 'boolean') && <PrivateNotes given={manages ? id : undefined} />}
              permissions={manages && <ActionButton size="small" className="mt-2 self-start" onClick={() => setPermissionsOpen(true)} data-testid="settings-permissions">{t('dashboards.permissions.title')}</ActionButton>}
              linkNotice={<OpenLinks doc={doc} owner={(isNew ? me.data?.id : envelope.owner_user_id) ?? ''} />} />
            {mayChange && <div className="mt-4"><ActionButton size="xsmall" onClick={() => setJsonOpen(true)} data-testid="editor-json-open">{t('dashboards.edit.json.open')}</ActionButton></div>}
            {isNew && temporaryHeld.data && <TemporaryChoice hours={temporaryHours} maxHours={temporaryHeld.data.max_hours} onChange={setTemporaryHours} />}
            {mayDelete && (
              <div className="mt-4 flex flex-col gap-2">
                <Divider className="mb-2" />
                <div>
                  <ActionButton size="xsmall" variant="criticalWeak" onClick={() => void deleteDashboard()} data-testid="editor-delete">{t('dashboards.edit.delete')}</ActionButton>
                </div>
                {deleteError && <p role="alert" className="text-xs text-fg-critical">{t('dashboards.edit.deleteFailed', { reason: deleteError })}</p>}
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
            setDoc((d) => applyPanelTo(d, null, panel, newPlaceForm(d, panel.kind), envelope?.dashboard))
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
          usedUnits={unitsUsed(doc.spec.panels)}
          context={{ variables: doc.spec.variables ?? [], time: doc.spec.time, timezone: doc.spec.timezone, timeSpec: { weekStart: doc.spec.weekStart, fiscalYearStartMonth: doc.spec.fiscalYearStartMonth, nowDelay: doc.spec.nowDelay }, scopeCluster: cluster, dashboardId: id, savedDashboard: onItsCluster, title: doc.metadata.title }}
          onApply={applyPanel}
          onClose={() => setPanelEdit(null)}
        />
      )}

      {permissionsOpen && !isNew && <PermissionsDialog id={id!} title={envelope.dashboard.metadata.title} cluster={envelope.dashboard.metadata.scope.cluster || '*'} provisioned={!!provisioned} hidden={!!envelope.hidden_from_others} transferred={envelope.transferred_by} onClose={() => setPermissionsOpen(false)} />}

      {saving && (
        <Dialog
          size="sm"
          title={isNew ? t('dashboards.edit.saveNewTitle') : t('dashboards.edit.saveTitle')}
          onClose={() => setSaving(false)}
          busy={busy}
          testId="editor-save-dialog"
          footerStart={outcome && outcome.kind !== 'invalid' && outcome.kind !== 'conflict' && outcome.kind !== 'saved'
            ? <span role="alert" className="text-fg-critical" data-testid="editor-save-failed">{t('dashboards.edit.saveFailed', { reason: 'locked' in outcome && outcome.locked ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : outcome.reason })}</span>
            : undefined}
          footer={(
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setSaving(false)} disabled={busy}>{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
              <ActionButton size="small" variant="brandSolid" onClick={() => void save()} loading={busy} disabled={busy} data-testid="editor-save-confirm">{t('dashboards.edit.save')}</ActionButton>
            </>
          )}
        >
          {!!aiDraft && <p className="text-xs text-fg-neutral-muted" data-testid="save-ai-draft">{t(isNew ? 'dashboards.ai.draft.saveLine' : 'dashboards.ai.draft.saveLineFix', { count: panelCount })}</p>}
          <SaveAiChanges byPanel={aiChanged.byPanel} />
          <Field label={t('dashboards.edit.message')}>
            {(ids) => <TextField {...ids} value={message} maxLength={MAX_MESSAGE} onChange={(e) => setMessage(e.target.value)} className="w-full min-w-0" placeholder={t('dashboards.edit.messageHint')} data-testid="editor-message" />}
          </Field>
        </Dialog>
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
