import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { DashboardPlanTable } from '@/components/DashboardPlanTable'
import { previewPath } from '@/utils/draftPreview'
import { turnUsageText } from '@/utils/turnUsage'
import type { DashboardEnvelope } from '../../model'
import { chipGridClass, chipShown } from '../../explore/metricChips'
import type { CachedNames } from '../../explore/source'
import { EXAMPLES, EXAMPLE_NEEDS, MAX_DRAFT_CHARS, failingPanels, fitPanels } from './draft'
import { useDashboardDraft } from './useDashboardDraft'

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
  const examples = EXAMPLES.filter((k) => chipShown(EXAMPLE_NEEDS[k], names))
  const fill = (k: string) => {
    setText(t(`dashboards.ai.draft.example.${k}`))
    field.current?.focus()
  }

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-hairline bg-slate-800 p-3" aria-label={t('dashboards.ai.draft.title')} data-testid="ai-draft">
      <h2 className="text-sm font-semibold text-ink">{t('dashboards.ai.draft.title')}</h2>
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
        {draft.card ? t('dashboards.ai.draft.followLabel') : t('dashboards.ai.draft.label')}
        <textarea
          ref={field}
          rows={3}
          maxLength={MAX_DRAFT_CHARS}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full min-w-0 resize-y rounded-lg border border-control bg-slate-700 px-2.5 py-1.5 text-xs text-ink placeholder-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-500 disabled:opacity-60"
          placeholder={draft.card ? t('dashboards.ai.draft.followPlaceholder') : t('dashboards.ai.draft.placeholder')}
          disabled={running}
          data-testid="ai-draft-text"
        />
      </label>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-slate-400">{t('dashboards.ai.draft.examples')}</span>
        <div className={`grid gap-2 ${chipGridClass(examples.length)}`} data-testid="ai-draft-examples">
          {examples.map((k) => (
            <button key={k} type="button" className="btn btn-secondary h-auto min-h-8 min-w-0 justify-start whitespace-normal py-1.5 text-left text-xs" onClick={() => fill(k)} disabled={running} data-testid={`ai-draft-example-${k}`}>
              {t(`dashboards.ai.draft.example.${k}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-secondary h-8 px-3 py-0 text-xs" onClick={() => void draft.start(text)} disabled={running || text.trim() === ''} data-testid="ai-draft-run">
          {draft.card ? t('dashboards.ai.draft.refine') : shown || draft.phase === 'failed' ? t('dashboards.ai.draft.again') : t('dashboards.ai.draft.run')}
        </button>
        <p className="text-xs text-slate-400">{t('dashboards.ai.draft.hint')}</p>
      </div>
      {scopeCluster !== '*' && scopeCluster !== cluster && <p className="text-xs text-slate-400" data-testid="ai-draft-cluster">{t('dashboards.ai.draft.cluster', { cluster })}</p>}

      {running && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
          <p role="status" data-testid="ai-draft-progress">
            {draft.queued ? t('dashboards.ai.draft.queued') : t('dashboards.ai.draft.progress', { step: t(`dashboards.ai.draft.step.${draft.step}`), count: draft.count })}
          </p>
          <button type="button" className="btn-row" onClick={draft.stop} data-testid="ai-draft-stop">{t('dashboards.ai.draft.stop')}</button>
        </div>
      )}

      {draft.error && (
        <div role="alert" className="text-xs text-notice-text-failed" data-testid="ai-draft-failed">
          <p>{t('dashboards.ai.draft.failed', { reason: draft.error })}</p>
          {draft.errorDetail && (
            <details>
              <summary className="cursor-pointer text-slate-300">{t('dashboards.ai.draft.detail')}</summary>
              <p className="[overflow-wrap:anywhere]" data-testid="ai-draft-failed-detail">{draft.errorDetail}</p>
            </details>
          )}
        </div>
      )}

      {shown && (
        <div className="flex flex-col gap-2" data-testid="ai-draft-result">
          {draft.say && <p className="text-sm text-ink [overflow-wrap:anywhere]" data-testid="ai-draft-say">{draft.say}</p>}
          {draft.plan && (
            <details open data-testid="ai-draft-plan">
              <summary className="cursor-pointer text-xs text-slate-300">{t('dashboards.ai.draft.plan')}</summary>
              <DashboardPlanTable plan={draft.plan} />
            </details>
          )}
          {!draft.card && <p className="text-xs text-slate-400" data-testid="ai-draft-nocard">{t('dashboards.ai.draft.noCard')}</p>}
          {draft.card && draft.kept === true && <p className="text-xs text-slate-400" data-testid="ai-draft-kept">{t('dashboards.ai.draft.kept')}</p>}
          {failing.length > 0 && (
            <p className="text-xs text-slate-300 [overflow-wrap:anywhere]" data-testid="ai-draft-why">{t('dashboards.ai.draft.why', { count: failing.length, panels: failing.join(', ') })}</p>
          )}
          {draft.cardReadFailed && (
            <button type="button" className="btn-row" onClick={draft.reread} data-testid="ai-draft-reread">{t('dashboards.ai.draft.reread')}</button>
          )}
          {failing.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-secondary h-8 px-3 py-0 text-xs" onClick={() => void draft.start(fitPanels(failing, (panels) => t('dashboards.ai.draft.dropFailed', { panels })))} data-testid="ai-draft-drop-failed">{t('dashboards.ai.draft.dropFailedButton')}</button>
            </div>
          )}
          {draft.card && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-secondary h-8 px-3 py-0 text-xs" onClick={() => void draft.use(onUse)} data-testid="ai-draft-use">{t('dashboards.ai.draft.use')}</button>
              <a className="btn-row" href={previewPath(draft.card.id)} target="_blank" rel="noopener noreferrer" title={t('dashboards.ai.draft.previewTitle')} data-testid="ai-draft-preview">{t('dashboards.ai.draft.preview')}</a>
              <button type="button" className="btn-row" onClick={() => void draft.discard()} data-testid="ai-draft-discard">{t('dashboards.ai.draft.discard')}</button>
            </div>
          )}
          {draft.sessionId && (
            <div>
              <button type="button" className="btn-row" onClick={() => navigate('/ai-chat', { state: { session: draft.sessionId } })} data-testid="ai-draft-continue">{t('dashboards.ai.draft.continueChat')}</button>
            </div>
          )}
          {usage && <p className="text-xs text-slate-400" title={usage.title} data-testid="ai-draft-usage">{usage.text}</p>}
        </div>
      )}
    </section>
  )
}
