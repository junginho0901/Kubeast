import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { Accordion } from '@/components/ui/Accordion'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Textarea } from '@/components/ui/TextField'
import { DashboardPlanTable } from '@/components/DashboardPlanTable'
import { namesLine } from '@/components/dashboardPlan'
import { useObsSources } from '@/hooks/useObsSources'
import { previewPath } from '@/utils/draftPreview'
import { turnUsageText } from '@/utils/turnUsage'
import type { Dashboard, DashboardEnvelope } from '../../model'
import { chipGridClass, chipShown } from '../../explore/metricChips'
import type { CachedNames } from '../../explore/source'
import { EXAMPLES, EXAMPLE_NEEDS, MAX_DRAFT_CHARS, failingPanels, fitPanels } from './draft'
import { useDashboardDraft, type DraftCard } from './useDashboardDraft'

// the view is not part of the editor's chunk, and the view loads the editor's parts the same way
const DraftPreviewPane = lazy(() => import('./draftPreviewPane'))

// "AI로 만들기" on the new-dashboard screen, above the editor's tabs. An example only fills the box (no model call);
// "Make a draft" is the one press that calls the model, and its answer stays on this screen as a plan, a read-only
// preview link and one button that puts the draft into the editor. Nothing is saved here.
// On a dashboard that has panels it is "Change with the AI": folded, no examples, and the words change the editor's document.

export interface DraftBoxProps {
  // the console's cluster, where the queries are checked, and the dashboard's own cluster setting
  cluster: string
  scopeCluster: string
  // what the cache already holds of the metric names (null: none read yet); an example is left out only when they are the whole list and lack what it needs
  names: CachedNames | null
  onUse: (envelope: DashboardEnvelope, approvalId: string, card: DraftCard) => void
  // asked before a draft is put in: false leaves the editor and the card as they are
  mayUse?: (card: DraftCard) => Promise<boolean>
  // the editor's document, and whether it has panels the words change
  doc?: Dashboard
  fix?: boolean
  // the draft changes a saved dashboard: who may change it stays as saved, so the plan and the preview say nothing of it
  saved?: boolean
}

export default function DraftBox({ cluster, scopeCluster, names, onUse, mayUse, doc, fix = false, saved = false }: DraftBoxProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const draft = useDashboardDraft()
  const sources = useObsSources(cluster, { metrics: false })
  const [text, setText] = useState('')
  const field = useRef<HTMLTextAreaElement | null>(null)
  const arrived = useRef(false)
  const [opened, setOpened] = useState(false)
  const wantsFocus = useRef(false)

  // a place that sends the person here (Coverage, an empty dashboard) fills or focuses the box once, and sends nothing
  useEffect(() => {
    if (arrived.current) return
    const state = location.state as { aiPrompt?: unknown; ai?: unknown } | null
    if (!state || (typeof state.aiPrompt !== 'string' && state.ai !== true)) return
    arrived.current = true
    if (typeof state.aiPrompt === 'string') setText(state.aiPrompt.slice(0, MAX_DRAFT_CHARS))
    // a folded box is opened first: nothing inside it takes the focus before that
    if (fix) {
      wantsFocus.current = true
      setOpened(true)
    } else field.current?.focus()
    navigate(location.pathname, { replace: true, state: null })
  }, [location, navigate, fix])
  useEffect(() => {
    if (!opened || !wantsFocus.current) return
    wantsFocus.current = false
    field.current?.focus()
  }, [opened])
  const press = (words: string) => {
    setOpened(true)
    void (doc ? draft.start(words, doc) : draft.start(words))
  }
  const put = () => void (mayUse ? draft.use(onUse, mayUse) : draft.use(onUse))

  const running = draft.phase === 'running'
  const usage = turnUsageText(t, draft.usage)
  const shown = draft.phase === 'done'
  // the reasons are those of this turn's plan; a kept card (the turn made none) shows the earlier draft's own plan
  const noNewCard = !draft.card || draft.kept === true
  const failing = noNewCard ? failingPanels(draft.turnPlan ?? draft.plan) : []
  // a card's first arrival empties the box once, so the next words are what to change in it
  const cardId = draft.card?.id ?? null
  const cleared = useRef<string | null>(null)
  useEffect(() => {
    if (!cardId || cleared.current === cardId) return
    cleared.current = cardId
    setText('')
  }, [cardId])
  // a turn that ended with no card at all (none made, kept or still being read) on a cluster with something to draw from
  const retry = shown && !draft.card && !draft.waiting && !draft.cardReadFailed && draft.request
    && ![sources.metrics, sources.logs, sources.traces].every((s) => s.state === 'off')
    ? draft.request : ''
  // the same words would be refused again, at the model's cost
  const resend = draft.hiddenRefused.length === 0 ? retry : ''
  // a refused place by the title the screen's own document gives its panel, else by its id or the variable's name
  const panels = (draft.card?.raw ?? doc)?.spec?.panels
  const refusedNames = [...new Set(draft.hiddenRefused.map((path) => {
    const [kind, name] = path.split('/')
    return kind === 'panels' ? (panels?.[name]?.title || name) : kind === 'variables' ? name : path
  }))].join(', ')
  const examples = EXAMPLES.filter((k) => chipShown(EXAMPLE_NEEDS[k], names))
  const fill = (k: string) => {
    setText(t(`dashboards.ai.draft.example.${k}`))
    field.current?.focus()
  }

  const body = (
    <div className="flex flex-col gap-2">
      {!fix && <h2 className="text-subsection-title text-fg-neutral">{t('dashboards.ai.draft.title')}</h2>}
      <label className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
        {draft.card ? t('dashboards.ai.draft.followLabel') : fix ? t('dashboards.ai.draft.fixLabel') : t('dashboards.ai.draft.label')}
        <Textarea
          size="small"
          ref={field}
          rows={3}
          maxLength={MAX_DRAFT_CHARS}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full min-w-0 resize-y"
          placeholder={draft.card || fix ? t('dashboards.ai.draft.followPlaceholder') : t('dashboards.ai.draft.placeholder')}
          disabled={running}
          data-testid="ai-draft-text"
        />
      </label>
      {!fix && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-fg-neutral-muted">{t('dashboards.ai.draft.examples')}</span>
          <div className={`grid gap-2 ${chipGridClass(examples.length)}`} data-testid="ai-draft-examples">
            {examples.map((k) => (
              <ActionButton key={k} variant="ghost" size="xsmall" className="h-auto min-h-8 rounded-lg px-2.5! text-xs! min-w-0 justify-start whitespace-normal bg-bg-layer-default text-left hover:bg-bg-layer-default-pressed" onClick={() => fill(k)} disabled={running} data-testid={`ai-draft-example-${k}`}>
                {t(`dashboards.ai.draft.example.${k}`)}
              </ActionButton>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <ActionButton size="small" loading={running} onClick={() => press(text)} disabled={running || text.trim() === ''} data-testid="ai-draft-run">
          {draft.card ? t('dashboards.ai.draft.refine') : fix ? t('dashboards.ai.draft.fixRun') : shown || draft.phase === 'failed' ? t('dashboards.ai.draft.again') : t('dashboards.ai.draft.run')}
        </ActionButton>
        <p className="text-xs text-fg-neutral-muted">{fix ? t('dashboards.ai.draft.fixHint') : t('dashboards.ai.draft.hint')}</p>
      </div>
      {draft.tooBig && <p role="alert" className="text-xs text-fg-critical" data-testid="ai-draft-too-big">{t('dashboards.ai.draft.tooBig')}</p>}
      {scopeCluster !== '*' && scopeCluster !== cluster && <p className="text-xs text-fg-neutral-muted" data-testid="ai-draft-cluster">{t('dashboards.ai.draft.cluster', { cluster })}</p>}

      {running && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-fg-neutral">
          <p role="status" data-testid="ai-draft-progress">
            {draft.queued ? t('dashboards.ai.draft.queued') : t('dashboards.ai.draft.progress', { step: t(`dashboards.ai.draft.step.${draft.step}`), count: draft.count })}
          </p>
          <ActionButton size="xsmall" onClick={draft.stop} data-testid="ai-draft-stop">{t('dashboards.ai.draft.stop')}</ActionButton>
        </div>
      )}

      {draft.error && (
        <div role="alert" className="text-xs text-fg-critical" data-testid="ai-draft-failed">
          <p>{t('dashboards.ai.draft.failed', { reason: draft.error })}</p>
          {draft.errorDetail && (
            <Accordion title={t('dashboards.ai.draft.detail')} className="mt-1">
              <p className="[overflow-wrap:anywhere]" data-testid="ai-draft-failed-detail">{draft.errorDetail}</p>
            </Accordion>
          )}
        </div>
      )}

      {shown && draft.card && (
        <div className="flex flex-col items-start gap-2">
          {draft.hiddenGone.length > 0 && (
            <p className="text-xs text-fg-warning-contrast [overflow-wrap:anywhere]" data-testid="ai-draft-hidden-gone">{t('aiChat.plan.hiddenGone', { panels: namesLine(t, draft.hiddenGone) })}</p>
          )}
          {draft.kept === true && <p className="text-xs text-fg-neutral-muted" data-testid="ai-draft-kept">{t('dashboards.ai.draft.kept')}</p>}
          <ActionButton size="small" onClick={put} data-testid="ai-draft-use">{t('dashboards.ai.draft.use')}</ActionButton>
        </div>
      )}

      {draft.card && (
        <div data-testid="ai-draft-picture">
          <Suspense fallback={<LoadingSection size={24} label={t('dashboards.view.loading')} />}>
            <DraftPreviewPane key={draft.card.id} envelope={saved ? { ...draft.card.envelope, edit_access: undefined } : draft.card.envelope} />
          </Suspense>
        </div>
      )}

      {shown && (
        <div className="flex flex-col gap-2" data-testid="ai-draft-result">
          {draft.say && <p className="text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="ai-draft-say">{draft.say}</p>}
          {draft.plan && (
            <Accordion title={t('dashboards.ai.draft.plan')} open={!draft.card} data-testid="ai-draft-plan">
              <DashboardPlanTable plan={saved ? { ...draft.plan, fields: draft.plan.fields.filter((f) => f.field !== 'edit_access') } : draft.plan} cardless />
            </Accordion>
          )}
          {saved && draft.plan?.fields.some((f) => f.field === 'edit_access') && (
            <p className="text-xs text-fg-warning-contrast" data-testid="ai-draft-access-in-settings">{t('dashboards.viewOnly.inSettings', { tab: t('dashboards.edit.tabSettings') })}</p>
          )}
          {!draft.card && <p className="text-xs text-fg-neutral-muted" data-testid="ai-draft-nocard">{t('dashboards.ai.draft.noCard')}</p>}
          {draft.hiddenRefused.length > 0 && (
            <p className="text-xs text-fg-warning-contrast [overflow-wrap:anywhere]" data-testid="ai-draft-hidden-refused">{t('dashboards.ai.draft.hiddenValue', { panels: refusedNames })}</p>
          )}
          {resend && (
            <div>
              <ActionButton size="small" onClick={() => press(resend)} data-testid="ai-draft-retry">{fix ? t('dashboards.ai.draft.fixRetry') : t('dashboards.ai.draft.retry')}</ActionButton>
            </div>
          )}
          {failing.length > 0 && (
            <p className="text-xs text-fg-neutral [overflow-wrap:anywhere]" data-testid="ai-draft-why">{t('dashboards.ai.draft.why', { count: failing.length, panels: failing.join(', ') })}</p>
          )}
          {draft.cardReadFailed && (
            <ActionButton size="xsmall" onClick={draft.reread} data-testid="ai-draft-reread">{t('dashboards.ai.draft.reread')}</ActionButton>
          )}
          {failing.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton size="small" onClick={() => press(fitPanels(failing, (panels) => t('dashboards.ai.draft.dropFailed', { panels })))} data-testid="ai-draft-drop-failed">{t('dashboards.ai.draft.dropFailedButton')}</ActionButton>
            </div>
          )}
          {draft.card && (
            <div className="flex flex-wrap items-center gap-2">
              <LinkActionButton size="xsmall" href={previewPath(draft.card.id)} target="_blank" rel="noopener noreferrer" title={t('dashboards.ai.draft.previewTitle')} data-testid="ai-draft-preview">{t('dashboards.ai.draft.preview')}</LinkActionButton>
              <ActionButton size="xsmall" onClick={() => void draft.discard()} data-testid="ai-draft-discard">{t('dashboards.ai.draft.discard')}</ActionButton>
            </div>
          )}
          {draft.sessionId && (
            <div>
              <ActionButton size="xsmall" onClick={() => navigate('/ai-chat', { state: { session: draft.sessionId } })} data-testid="ai-draft-continue">{t('dashboards.ai.draft.continueChat')}</ActionButton>
            </div>
          )}
          {usage && <p className="text-xs text-fg-neutral-muted" title={usage.title} data-testid="ai-draft-usage">{usage.text}</p>}
        </div>
      )}
    </div>
  )
  if (fix) {
    return (
      <Accordion title={t('dashboards.ai.draft.fixTitle')} open={opened} onOpenChange={setOpened} data-testid="ai-fix">
        {body}
      </Accordion>
    )
  }
  return (
    <Callout tone="magic" role="region" aria-label={t('dashboards.ai.draft.title')} data-testid="ai-draft">
      {body}
    </Callout>
  )
}
