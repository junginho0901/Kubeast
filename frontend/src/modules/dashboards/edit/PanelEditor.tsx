import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AssistButtons, AssistPanel } from '../ai/AssistParts'
import { changedKeys as fieldsThatDiffer, type Change, type EditorDraft } from '../ai/assist'
import { resolveQueries as resolveQueriesOf } from '../ai/resolveQueries'
import { AskNoteScope } from '../ai/AskNote'
import { useAssist } from '../ai/useAssist'
import type { PanelShown } from '../panelState'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
import { useConfirm } from '@/services/confirm'
import type { MetricInfo } from '../api'
import { contentToKeep, libraryPanelsApi, unlinked } from '../libraryPanels'
import { errorText } from '../variableState'
import type { LibraryRef, Panel, Query } from '../model'
import PanelFrame from '../PanelFrame'
import { fieldFor, type PanelResult } from '../panels/common'
import { panelTime } from '../timeCompare'
import { readsNoQueries } from '../panels/listKinds'
import { panelEditLayer } from '../screenLayers'
import { useLogStore } from '../useLogStore'
import { useObsSources } from '@/hooks/useObsSources'
import { applyPanelForm, panelForm, panelFormProblems, placeProblems, type FieldProblem, type PanelForm, type PlaceForm } from './draft'
import { brokenPreviewError, isBrokenPreview } from './brokenPreview'
import { problemOf } from './formText'
import { builderLayer, type BuilderMode } from './builder/builderLayer'
import { autoRange, autoTitle, autoUnit, filledBlanks, queryReads, withAutoUnit, withColumnUnits } from './panel/auto'
import { panelBodyWidth, useWidth } from '../screenHooks'
import LibrarySection from './LibrarySection'
import OptionsPane from './panel/OptionsPane'
import QueryCards from './panel/QueryCards'
import { heldSeriesCounts } from '../seriesCounts'
import { costLayer, queryCostOf } from './panel/queryCost'
import TransformsSection from './transforms/TransformsSection'
import { infoOf, runOf } from './transforms/transformInfo'
import { usePreview, type PreviewContext } from './panel/usePreview'
import { usePreviewReads } from './panel/usePreviewReads'
import { followKind } from './panel/readModes'
import ResultTable from './panel/ResultTable'
import type { PanelRequest } from '../queries'
import { EDITOR_PREVIEW_AUTO_READS, useBuilderSources } from './panel/useSources'
import Suggestions from './viz/Suggestions'
import { shapeOfResult } from './viz/shape'
import { suggestKinds, shapeLayer } from './viz/suggest'

export interface PanelEditorProps {
  // the panel's key, or none for a new panel
  panelKey: string | null
  panel: Panel
  place: PlaceForm
  // the sections a panel may go in, by their names
  sections: string[]
  // what the preview reads against: the dashboard's variables, time range and cluster
  context: PreviewContext
  // `ai`: what the AI help changed in this editing (still the AI's, the person has not changed it since) and the fields
  // the person changed themselves, for the dashboard's Save dialog to show
  onApply: (panel: Panel, place: PlaceForm, ai?: { changes: Change[]; touched: string[] }) => void
  onClose: () => void
  // buttons the editor's header holds for the AI to fill (made by the AI work; none yet)
  headerActions?: ReactNode
  // opened from "Fix with AI" on the view: the help's fix runs once, as soon as the preview shows an error or nothing
  autoFix?: boolean
  // opened from "Open suggestions" on a panel whose answer holds no number: the suggested kinds start open
  openSuggest?: boolean
}

// The queries a panel takes when its kind changes from text to one that reads: one, empty, on the kind's usual store
const KIND_AFTER_TEXT = (kind: string): Query[] => [{ refId: 'A', store: kind === 'traces' ? 'tempo' : 'prometheus', expr: '' }]

// The panel editor, whole screen: the panel as it will be drawn on top, its queries below it (a builder or code, A, B …)
// and its options at the side. A change shows at once in the preview — except a query, which is read when its card is
// left, on Ctrl+Enter or on Run, so typing and picking send nothing. Apply writes the panel into the draft; the
// dashboard is saved only by its Save.
export default function PanelEditor({ panelKey, panel, place: startPlace, sections, context, onApply, onClose, headerActions, autoFix, openSuggest }: PanelEditorProps) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const [form, setForm] = useState<PanelForm>(() => panelForm(panel))
  const [place, setPlace] = useState<PlaceForm>(startPlace)
  const [tried, setTried] = useState(false)
  // the queries the preview was read for; the form's queries move on while the person types
  const [committed, setCommitted] = useState<Query[]>(() => panelForm(panel).queries)
  const [modes, setModes] = useState<Record<string, BuilderMode>>({})
  const [infos, setInfos] = useState<Record<string, MetricInfo | null>>({})
  const [result, setResult] = useState<PanelResult | null>(null)
  // what the preview sends (the panel frame tells), for the cards' state and the Stop button
  const [sent, setSent] = useState<PanelRequest[]>([])
  const previewReads = usePreviewReads(sent)
  const start = useMemo(() => JSON.stringify([panelForm(panel), startPlace]), [panel, startPlace])
  const isNew = panelKey === null
  // the library panel this panel is, and the form as the library panel last held it (a change from it is what saving to
  // the library panel, or unlinking, is for)
  const [link, setLink] = useState<LibraryRef | null>(() => panel.libraryPanel ?? null)
  const [libraryBase, setLibraryBase] = useState(() => JSON.stringify(panelForm(panel)))
  const [linkProblem, setLinkProblem] = useState(false)
  // a link whose content was not read (missing, tooLarge) has no base to differ from: it is never saved to the library
  const libraryChanged = !!link && !link.missing && !link.tooLarge && JSON.stringify(form) !== libraryBase
  // a link whose content was not read has none in the form, and a dashboard save sends the link alone: what is typed
  // into the form would be dropped, so the panel is not applied with it
  const unreadLink = !!link && !!(link.missing || link.tooLarge)
  const unreadEdited = unreadLink && JSON.stringify(form) !== libraryBase
  const [unreadMessage, setUnreadMessage] = useState('')
  const dirty = JSON.stringify([form, place]) !== start || JSON.stringify(link) !== JSON.stringify(panel.libraryPanel ?? null)

  const heldQueries = useRef<Query[] | null>(null)
  // the AI help's time range for the preview alone: not part of the panel, never saved
  const [timeOverride, setTimeOverride] = useState<{ from: string; to: string } | null>(null)
  // "Show before the AI" (3-10): the draft as it was before the AI changed it, drawn in the preview alone; the draft is not changed
  const [beforeSnap, setBeforeSnap] = useState<EditorDraft | null>(null)
  const previewTime = beforeSnap?.time ?? timeOverride
  const previewContext = useMemo<PreviewContext>(() => (previewTime ? { ...context, time: previewTime } : context), [context, previewTime])
  const preview = usePreview(previewContext)
  // what the preview showed, as the panel tells it: for the AI help's fix button and its request
  const [told, setTold] = useState<PanelShown | null>(null)
  const onTell = useCallback((_name: string, shown: PanelShown | null) => setTold(shown), [])
  const logStore = useLogStore(preview.cluster || undefined) === 'victorialogs' ? 'victorialogs' : 'loki'
  const sources = useObsSources(preview.cluster || undefined)
  const { source, completion, sourceFor } = useBuilderSources(preview.cluster)

  const saved = useMemo(() => panelForm(panel), [panel])
  const problems: FieldProblem[] = [...panelFormProblems(form, saved), ...(isNew ? [] : placeProblems(place)).map((p) => ({ ...p, field: `place.${p.field}` }))]
  const shown = tried ? problems : []
  const p = (field: string) => problemOf(t, shown, field)
  const update = useCallback((change: Partial<PanelForm>) => setForm((f) => {
    const next = { ...f, ...change }
    // a text panel has no queries; the kind after it starts with one, as a new panel does
    if (change.kind && change.kind !== f.kind) {
      if (readsNoQueries(change.kind)) {
        // the queries it had come back if the person turns the panel to a kind that reads again
        if (f.queries.length > 0) heldQueries.current = f.queries
        next.queries = []
      } else if (next.queries.length === 0) next.queries = heldQueries.current ?? KIND_AFTER_TEXT(change.kind)
    }
    return next
  }), [])

  // the panel as the form now holds it, written for the preview and for the hints of the blank fields; a form that cannot be written yet (options that are not JSON) keeps its last good fields
  const written = useMemo(() => {
    try {
      return applyPanelForm(panel, form)
    } catch {
      return { ...panel, kind: form.kind, queries: form.queries }
    }
  }, [panel, form])
  // the preview draws a blank unit as the field says ("Auto: …"), and Apply writes that unit, so the saved panel is the picture; the dashboard's view never fills a blank unit itself
  const previewPanel = useMemo<Panel>(() => {
    if (beforeSnap) {
      // the same read as the draft's when its queries are the same (the kept answer), else one read on the press
      let base: Panel
      try {
        base = applyPanelForm(panel, beforeSnap.form)
      } catch {
        base = { ...panel, kind: beforeSnap.form.kind, queries: beforeSnap.form.queries }
      }
      return withAutoUnit({ ...base, queries: readsNoQueries(base.kind) ? base.queries : beforeSnap.form.queries.map((q) => ({ ...q, refId: q.refId.trim() })) })
    }
    return withAutoUnit({ ...written, queries: readsNoQueries(written.kind) ? written.queries : committed.map((q) => ({ ...q, refId: q.refId.trim() })) })
  }, [written, committed, beforeSnap, panel])
  const autoName = autoTitle(written)
  const auto = autoUnit(written)
  const [previewRef, previewWidth] = useWidth<HTMLElement>()
  // the reads' Auto values are those of the range the panel reads: the dashboard's with the panel's own relative time and shift written in
  const reads = useMemo(() => {
    if (!preview.ctx) return null
    const own = panelTime(written, preview.ctx.fromMs, preview.ctx.toMs, context.timezone)
    return queryReads(written, own.toMs - own.fromMs, panelBodyWidth(previewWidth))
  }, [written, preview.ctx, previewWidth, context.timezone])
  const seriesCounts = heldSeriesCounts(preview.cluster)
  const readSeconds = useMemo(() => {
    if (!preview.ctx) return 0
    const own = panelTime(written, preview.ctx.fromMs, preview.ctx.toMs, context.timezone)
    return Math.max(0, Math.round((own.toMs - own.fromMs) / 1000))
  }, [written, preview.ctx, context.timezone])
  const range = autoRange(result?.frames ?? [], form.unit || auto?.unit)
  const seriesNames = useMemo(() => [...new Set((result?.frames ?? []).map((f) => f.name))].slice(0, 50), [result])
  // the names a series is drawn under (display name and overrides written in), which is what a fill-down-to names; a name still holding a ${…} template is left out
  const displayNames = useMemo(() => [...new Set((result?.frames ?? []).map((f, i) => fieldFor(written, f, i).name))].filter((n) => !n.includes('${')).slice(0, 50), [result, written])
  const stale = JSON.stringify(committed) !== JSON.stringify(form.queries)
  const instant = form.queries.length > 0 && form.queries.every((q) => q.instant || q.hide)

  // a kind change moves an Auto card's read: instant for a table and a gauge, else a range
  const hasAuto = form.queries.some((q) => q.readAs === 'auto')
  useEffect(() => {
    setForm((f) => {
      const queries = followKind(f.queries, f.kind)
      return queries === f.queries ? f : { ...f, queries }
    })
  }, [form.kind, hasAuto])

  const commit = () => setCommitted((c) => (JSON.stringify(c) === JSON.stringify(form.queries) ? c : form.queries))
  // leaving a card reads the preview for queries that changed, up to a number of times; after that only Run and Ctrl+Enter read
  const leaves = useRef(0)
  const leave = () => {
    if (!stale || leaves.current >= EDITOR_PREVIEW_AUTO_READS) return
    leaves.current += 1
    commit()
  }
  const refresh = () => {
    commit()
    preview.refresh()
  }

  const suggested = useMemo(() => {
    const shape = shapeOfResult(result, { instant: instant || undefined })
    return shape ? suggestKinds(shape).map((s) => s.kind) : []
  }, [result, instant])

  // the AI help (S3): its actions fill this draft; the preview reads a changed query or range once, as a card left does
  const draft = useMemo<EditorDraft>(() => ({ form, place, time: timeOverride ?? context.time }), [form, place, timeOverride, context.time])
  const setDraft = useCallback((d: EditorDraft, reads: boolean) => {
    setForm(d.form)
    setPlace(d.place)
    setTimeOverride(d.time.from === context.time.from && d.time.to === context.time.to ? null : d.time)
    if (reads) setCommitted(d.form.queries)
  }, [context.time.from, context.time.to])
  const readWindow = useMemo(() => {
    if (!preview.ctx) return null
    const start = Math.floor(preview.ctx.fromMs / 1000)
    const end = Math.floor(preview.ctx.toMs / 1000)
    return end > start ? { start, end, step: Math.max(10, Math.ceil((end - start) / 300)) } : null
  }, [preview.ctx])
  // the queries as the preview reads them, the dashboard's variables and the range's own written in: the explanation reads
  // these (a query with $namespace or $__rate_interval is no query to a store); one that cannot be written (a textbox's value
  // stands) is sent empty and so not read
  const resolveQueries = useCallback((queries: Query[]): Query[] => {
    const ctx = preview.ctx
    return ctx ? resolveQueriesOf(written, ctx, queries) : queries
  }, [preview.ctx, written])
  // what the AI's transformation tasks are told, worked out from the answer already read when one is pressed
  const transformInfo = useCallback((step?: number) => infoOf(runOf(result, form.transforms, form.kind, form.queries), step, form.transforms),[result, form.transforms, form.kind, form.queries])
  const answerShape = result ? shapeOfResult(result, { instant: instant || undefined }) : null
  const broken = isBrokenPreview(told)
  const assist = useAssist({
    cluster: preview.cluster, scopeCluster: context.scopeCluster, dashboardId: context.dashboardId ?? '', draft, setDraft, suggested,
    error: brokenPreviewError(told), empty: told?.state === 'no_data',
    shape: answerShape ? shapeLayer(answerShape) : undefined,
    source, window: readWindow, panel: { title: form.title, unit: form.unit }, written, resolveQueries, transformInfo,
  })
  // what the AI changed is gone (undone, or the person changed it): the preview is the draft again
  if (beforeSnap && !assist.original) setBeforeSnap(null)
  const fixed = useRef(false)
  useEffect(() => {
    if (!autoFix || fixed.current || !broken || !assist.changes) return
    fixed.current = true
    void assist.run('fix_query')
  }, [autoFix, broken, assist])
  const changedKeys = useMemo(() => new Set(assist.held.map((c) => c.key)), [assist.held])
  const aiChangedList = useMemo(() => [...changedKeys], [changedKeys])
  // each query's expected read for the AI layer; the preview's status is a new object on every render, so the layer follows its text
  const queryCosts = form.queries.map((q) => costLayer(queryCostOf(q, previewReads.status?.[q.refId], readSeconds, reads?.maxDataPoints)))
  const costKey = JSON.stringify(queryCosts)
  useAIContext(
    panelEditLayer({
      isNew,
      kind: form.kind,
      suggested,
      queries: form.queries.map((q, i) => ({
        ref_id: q.refId,
        store: q.store || 'prometheus',
        ...(q.hide ? { hidden: true } : {}),
        ...((!q.store || q.store === 'prometheus') ? { builder: builderLayer(q.expr ?? '', modes[q.refId] ?? 'builder', infos[q.refId]?.type) } : {}),
        ...queryCosts[i],
      })),
      ...(result ? { shape: shapeLayer(shapeOfResult(result, { instant: instant || undefined })!) } : {}),
      auto: { ...(auto ? { unit: auto.unit } : {}), ...(autoName ? { title: autoName } : {}) },
      stale,
      ...(told ? { preview: { state: told.state, ...(told.reason ? { reason: told.reason } : {}) } } : {}),
      draft: { unit: form.unit, thresholds: form.thresholds ? form.steps.map((s) => (s.value === '' ? s.color : `${s.value}:${s.color}`)) : [], ...(timeOverride ? { time_override: `${timeOverride.from} → ${timeOverride.to}` } : {}) },
      aiChanged: aiChangedList,
    }),
    [isNew, form.kind, form.queries, form.unit, form.thresholds, form.steps, modes, infos, suggested, auto?.unit, autoName, stale, result, told, timeOverride, aiChangedList, costKey],
  )

  // Unlink keeps the panel as it is here. A link whose content a read left out (tooLarge) has none here, so its content
  // is read from the library panel first and the panel stays as that; when it cannot be read the link stays.
  const unlinkPanel = async () => {
    setLinkProblem(false)
    setUnreadMessage('')
    if (link?.tooLarge) {
      try {
        const content = await contentToKeep(libraryPanelsApi, link)
        const read = panelForm({ ...panel, ...content } as Panel)
        setForm(read)
        setCommitted(read.queries)
        setLibraryBase(JSON.stringify(read))
      } catch (err) {
        setUnreadMessage(t('dashboards.library.unlinkUnread', { reason: errorText(err) }))
        return
      }
    }
    setLink(null)
  }
  const apply = () => {
    setTried(true)
    if (problems.length > 0) return
    // a linked panel is the library panel's: a change is saved to it or the panel is unlinked, never kept on the dashboard alone
    if (unreadEdited) {
      setUnreadMessage(t('dashboards.library.unreadEdited'))
      return
    }
    if (link && libraryChanged) {
      setLinkProblem(true)
      return
    }
    if (link) {
      onApply({ ...applyPanelForm(panel, form), libraryPanel: link }, place)
      return
    }
    // a blank title takes the automatic one of a new panel, so it has a name; a saved panel's blank title stays blank, as the view draws it. A blank unit takes the one the preview drew
    // what the AI changed here goes along, for the Save dialog; `touched` are the fields this editing changed that the AI did not (the person's own)
    const final = withColumnUnits(applyPanelForm(panel, { ...form, ...filledBlanks(form, { isNew, title: autoName, unit: auto?.unit }) }))
    const held = new Set(assist.held.map((c) => c.key))
    const touched = [...fieldsThatDiffer({ form: panelForm(panel), place: startPlace, time: draft.time }, draft)].filter((k) => !held.has(k))
    onApply(unlinked(final), place, { changes: assist.held, touched })
  }
  const close = async () => {
    if (dirty && !(await confirm({ title: t('dashboards.edit.wb.discardTitle'), message: t('dashboards.edit.wb.discardMessage'), confirmLabel: t('dashboards.edit.wb.discard'), danger: true }))) return
    onClose()
  }
  const title = panelKey ? t('dashboards.edit.panel.editTitle', { title: panel.title || panelKey }) : t('dashboards.edit.panel.newTitle')
  // a text panel and the self-reading kinds have no queries to write or suggest a kind from
  const isText = readsNoQueries(form.kind)

  // the one-button AI helps below the editor's fields (title, cost, explain) work on the preview's cluster and this dashboard
  return (
    <AskNoteScope cluster={preview.cluster} dashboardId={context.dashboardId ?? ''}>
    <ModalOverlay onClose={() => void close()} closeOnOverlayClick={false}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex h-[calc(100vh-2rem)] w-full max-w-[1800px] flex-col rounded-xl border border-hairline bg-slate-900 shadow-xl"
        data-testid="panel-editor"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-hairline px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-ink">{title}</h2>
          {shown.length > 0 && <p role="alert" className="text-xs text-notice-text-failed" data-testid="panel-editor-problems">{t('dashboards.edit.fixFields', { count: shown.length })}</p>}
          <AssistButtons a={assist} broken={broken} />
          {headerActions}
          <button type="button" className="btn btn-secondary" onClick={() => void close()} data-testid="panel-editor-discard">{t('dashboards.edit.wb.discardChanges')}</button>
          <button type="button" className="btn btn-primary" onClick={apply} data-testid="panel-editor-apply">{t('dashboards.edit.apply')}</button>
          <button type="button" onClick={() => void close()} aria-label={t('common.close', { defaultValue: 'Close' })} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-700 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 hit-area-40">
            <X aria-hidden className="h-5 w-5" />
          </button>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
            <AssistPanel a={assist} source={source} seeBefore={!!beforeSnap} onSeeBefore={(on) => setBeforeSnap(on ? assist.original : null)} />
            <section ref={previewRef} className="h-[min(42vh,380px)] min-h-56 shrink-0" aria-label={t('dashboards.edit.wb.preview')} data-testid="panel-preview">
              {preview.ctx ? (
                <PanelFrame
                  name="preview"
                  panel={previewPanel}
                  title={form.title || autoName}
                  description={form.description || undefined}
                  ctx={preview.ctx}
                  timezone={context.timezone}
                  onRead={beforeSnap ? undefined : setResult}
                  onRequests={beforeSnap ? undefined : setSent}
                  tell={beforeSnap ? undefined : onTell}
                />
              ) : <p className="text-xs text-slate-400">{t('dashboards.variables.loading')}</p>}
            </section>

            {!isText && (
              <details className="rounded-xl border border-hairline bg-slate-800" open={isNew || openSuggest} data-testid="panel-suggest">
                <summary className="min-h-8 cursor-pointer select-none rounded-xl px-3 py-1.5 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-primary-400">{t('dashboards.edit.wb.suggest')}</summary>
                <div className="border-t border-hairline p-3">
                  <Suggestions panel={previewPanel} result={result} fromMs={preview.ctx?.fromMs ?? 0} toMs={preview.ctx?.toMs ?? 0} kind={form.kind} instant={instant || undefined} onPick={(kind) => update({ kind })} sources={sources} />
                </div>
              </details>
            )}

            {!isText && <ResultTable frames={result?.frames ?? []} />}

            {!isText && (
              <QueryCards
                status={previewReads.status}
                reading={previewReads.reading}
                onStop={previewReads.stop}
                kind={form.kind}
                queries={form.queries}
                onChange={(queries) => update({ queries })}
                cluster={preview.cluster}
                logStore={logStore}
                sources={sources}
                source={source}
                completion={completion}
                sourceFor={sourceFor}
                modes={modes}
                onMode={(refId, mode) => setModes((m) => ({ ...m, [refId]: mode }))}
                onMetric={(refId, info) => setInfos((m) => (m[refId] === info ? m : { ...m, [refId]: info }))}
                resolveQueries={resolveQueries}
                stale={stale}
                onRun={commit}
                onLeave={leave}
                onRefresh={refresh}
                problem={p}
                aiChanged={changedKeys}
                reads={reads}
                widthPx={panelBodyWidth(previewWidth)}
                rangeSec={readSeconds}
                seriesCounts={seriesCounts}
                maxPoints={form.maxDataPoints}
                onMaxPoints={(maxDataPoints) => update({ maxDataPoints })}
                time={{ from: form.timeFrom, shift: form.timeShift }}
                onTime={update}
              />
            )}

            {!isText && (
              <TransformsSection rows={form.transforms} onChange={(transforms) => update({ transforms })} queries={form.queries} kind={form.kind} result={result} aiChanged={changedKeys} assist={assist} problem={(field) => p(field) ?? ''} />
            )}

            {/* the library panel comes after the queries: the preview is followed by what the panel reads */}
            <LibrarySection
              link={link}
              written={written}
              changed={libraryChanged}
              cluster={context.scopeCluster}
              defaultName={form.title || autoName}
              onLink={(ref) => { setLink(ref); setLibraryBase(JSON.stringify(form)); setLinkProblem(false) }}
              onUnlink={unlinkPanel}
              onSaved={(ref) => { setLink(ref); setLibraryBase(JSON.stringify(form)); setLinkProblem(false) }}
            />
            {unreadMessage && <p role="alert" className="text-xs text-notice-text-failed" data-testid="library-unread-blocked">{unreadMessage}</p>}
            {linkProblem && <p role="alert" className="text-xs text-notice-text-failed" data-testid="library-apply-blocked">{t('dashboards.library.changed', { count: link?.uses ?? 0 })}</p>}
          </div>

          <OptionsPane
            sources={sources}
            form={form}
            update={update}
            problem={p}
            problemFields={shown.map((x) => x.field)}
            autoTitle={autoName}
            autoUnit={auto}
            autoRange={range}
            place={place}
            setPlace={setPlace}
            placeNumbers={!isNew}
            sections={sections}
            aiChanged={changedKeys}
            seriesNames={seriesNames}
            displayNames={displayNames}
            variableNames={context.variables.map((v) => v.name)}
          />
        </div>
      </div>
    </ModalOverlay>
    </AskNoteScope>
  )
}
