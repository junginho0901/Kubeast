import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { Accordion } from '@/components/ui/Accordion'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Textarea } from '@/components/ui/TextField'
import { DashboardPlanTable } from '@/components/DashboardPlanTable'
import { useObsSources } from '@/hooks/useObsSources'
import { previewPath } from '@/utils/draftPreview'
import { turnUsageText } from '@/utils/turnUsage'
import { formatValue, formattedText } from '../../format'
import type { DashboardEnvelope } from '../../model'
import { chipGridClass, chipShown } from '../../explore/metricChips'
import type { CachedNames } from '../../explore/source'
import { EXAMPLES, EXAMPLE_NEEDS, MAX_DRAFT_CHARS, failingPanels, fitPanels } from './draft'
import { useDashboardDraft } from './useDashboardDraft'

// the view is not part of the editor's chunk, and the view loads the editor's parts the same way
const DraftPreviewPane = lazy(() => import('./draftPreviewPane'))

const writeValue = (value: number, unit: string) => formattedText(formatValue(value, unit))

// "AI로 만들기" on the new-dashboard screen, above the editor's tabs. An example only fills the box (no model call);
// "Make a draft" is the one press that calls the model, and its answer stays on this screen as a plan, a read-only
// preview link and one button that puts the draft into the editor. Nothing is saved here.

export interface DraftBoxProps {
  // the console's cluster, where the queries are checked, and the dashboard's own cluster setting
  cluster: string
  scopeCluster: string
  // what the cache already holds of the metric names (null: none read yet); an example is left out only when they are the whole list and lack what it needs
  names: CachedNames | null
  onUse: (envelope: DashboardEnvelope, approvalId: string) => void
}

export default function DraftBox({ cluster, scopeCluster, names, onUse }: DraftBoxProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const draft = useDashboardDraft()
  const sources = useObsSources(cluster, { metrics: false })
  const [text, setText] = useState('')
  const field = useRef<HTMLTextAreaElement | null>(null)
  const arrived = useRef(false)

  // a place that sends the person here (Coverage, an empty dashboard) fills or focuses the box once, and sends nothing
  useEffect(() => {
    if (arrived.current) return
    const state = location.state as { aiPrompt?: unknown; ai?: unknown } | null
    if (!state || (typeof state.aiPrompt !== 'string' && state.ai !== true)) return
    arrived.current = true
    if (typeof state.aiPrompt === 'string') setText(state.aiPrompt.slice(0, MAX_DRAFT_CHARS))
    field.current?.focus()
    navigate(location.pathname, { replace: true, state: null })
  }, [location, navigate])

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
  const examples = EXAMPLES.filter((k) => chipShown(EXAMPLE_NEEDS[k], names))
  const fill = (k: string) => {
    setText(t(`dashboards.ai.draft.example.${k}`))
    field.current?.focus()
  }

  return (
    <Callout tone="magic" role="region" aria-label={t('dashboards.ai.draft.title')} data-testid="ai-draft">
    <div className="flex flex-col gap-2">
      <h2 className="text-subsection-title text-fg-neutral">{t('dashboards.ai.draft.title')}</h2>
      <label className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
        {draft.card ? t('dashboards.ai.draft.followLabel') : t('dashboards.ai.draft.label')}
        <Textarea
          size="small"
          ref={field}
          rows={3}
          maxLength={MAX_DRAFT_CHARS}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full min-w-0 resize-y"
          placeholder={draft.card ? t('dashboards.ai.draft.followPlaceholder') : t('dashboards.ai.draft.placeholder')}
          disabled={running}
          data-testid="ai-draft-text"
        />
      </label>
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
      <div className="flex flex-wrap items-center gap-3">
        <ActionButton size="small" loading={running} onClick={() => void draft.start(text)} disabled={running || text.trim() === ''} data-testid="ai-draft-run">
          {draft.card ? t('dashboards.ai.draft.refine') : shown || draft.phase === 'failed' ? t('dashboards.ai.draft.again') : t('dashboards.ai.draft.run')}
        </ActionButton>
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.ai.draft.hint')}</p>
      </div>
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

      {draft.card && (
        <div data-testid="ai-draft-picture">
          <Suspense fallback={<LoadingSection size={24} label={t('dashboards.view.loading')} />}>
            <DraftPreviewPane key={draft.card.id} envelope={draft.card.envelope} />
          </Suspense>
        </div>
      )}

      {shown && (
        <div className="flex flex-col gap-2" data-testid="ai-draft-result">
          {draft.say && <p className="text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="ai-draft-say">{draft.say}</p>}
          {draft.plan && (
            <Accordion title={t('dashboards.ai.draft.plan')} open={!draft.card} data-testid="ai-draft-plan">
              <DashboardPlanTable plan={draft.plan} write={writeValue} />
            </Accordion>
          )}
          {!draft.card && <p className="text-xs text-fg-neutral-muted" data-testid="ai-draft-nocard">{t('dashboards.ai.draft.noCard')}</p>}
          {retry && (
            <div>
              <ActionButton size="small" onClick={() => void draft.start(retry)} data-testid="ai-draft-retry">{t('dashboards.ai.draft.retry')}</ActionButton>
            </div>
          )}
          {draft.card && draft.kept === true && <p className="text-xs text-fg-neutral-muted" data-testid="ai-draft-kept">{t('dashboards.ai.draft.kept')}</p>}
          {failing.length > 0 && (
            <p className="text-xs text-fg-neutral [overflow-wrap:anywhere]" data-testid="ai-draft-why">{t('dashboards.ai.draft.why', { count: failing.length, panels: failing.join(', ') })}</p>
          )}
          {draft.cardReadFailed && (
            <ActionButton size="xsmall" onClick={draft.reread} data-testid="ai-draft-reread">{t('dashboards.ai.draft.reread')}</ActionButton>
          )}
          {failing.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton size="small" onClick={() => void draft.start(fitPanels(failing, (panels) => t('dashboards.ai.draft.dropFailed', { panels })))} data-testid="ai-draft-drop-failed">{t('dashboards.ai.draft.dropFailedButton')}</ActionButton>
            </div>
          )}
          {draft.card && (
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton size="small" onClick={() => void draft.use(onUse)} data-testid="ai-draft-use">{t('dashboards.ai.draft.use')}</ActionButton>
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
    </Callout>
  )
}
