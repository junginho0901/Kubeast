import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import type { TFunction } from 'i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { BACKTEST_RANGES, runBacktest, type BacktestAnswer } from './backtest'
import { backtestLines, rangeText } from './backtestText'
import { OPS, SEVERITIES, chatText, inputOf, noDataBlock, problems, ruleYaml, durationText, FOR_MAX_SECONDS, type Problem, type RuleInput, type RuleSeed } from './ruleDraft'

const FOR_CHOICES = [0, 60, 300, 600, 900, 1800] as const

const problemText = (t: TFunction, p: Problem): string => t(`dashboards.alerts.problem.${p.field}.${p.code}`)

// A drafted alert rule: the PrometheusRule written from a panel's query or a trace explorer service and a threshold, one try
// of it on a past range (one read, only when the button is pressed), and the hand-off to the AI chat, where the chat's own
// approval card is the one place the rule is applied. Nothing here writes to the cluster.
export default function RuleDraft({ seed, cluster, onClose }: { seed: RuleSeed; cluster: string; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [form, setForm] = useState<RuleInput>(() => inputOf(seed))
  const [range, setRange] = useState<number>(BACKTEST_RANGES[2])
  const [answer, setAnswer] = useState<{ form: RuleInput; range: number; value: BacktestAnswer } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [copied, setCopied] = useState<'' | 'done' | 'failed'>('')
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const set = (patch: Partial<RuleInput>) => { setForm((f) => ({ ...f, ...patch })); setCopied('') }
  const list = useMemo(() => problems(form), [form])
  const yaml = useMemo(() => ruleYaml(form), [form])
  const ok = list.length === 0
  const block = useMemo(() => noDataBlock(form.expr), [form.expr])
  // the past read stands for the form it was made from: an edit marks it old, and nothing is read again by itself
  const current = answer !== null && answer.range === range && JSON.stringify(answer.form) === JSON.stringify(form)

  const tryPast = async () => {
    if (!ok || busy) return
    abort.current?.abort()
    abort.current = new AbortController()
    setBusy(true)
    setFailed('')
    try {
      const value = await runBacktest(form, { cluster, rangeSeconds: range, now: Date.now(), signal: abort.current.signal })
      setAnswer({ form, range, value })
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: unknown } }; message?: string })
      const detail = d.response?.data?.detail
      if (!abort.current?.signal.aborted) setFailed((typeof detail === 'string' && detail.trim() ? detail.trim() : d.message || '').slice(0, 300))
    } finally {
      setBusy(false)
    }
  }

  const backtestText = (): string => (current && answer?.value.kind === 'ok' ? backtestLines(t, answer.value.result).slice(0, 2).join(' ') : '')
  const toChat = () => {
    navigate('/ai-chat', { state: { draft: chatText({ cluster, yaml, backtest: backtestText(), intro: t('dashboards.alerts.chatIntro'), ask: t('dashboards.alerts.chatAsk') }) } })
    onClose()
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(yaml)
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  const field = 'h-8 rounded-lg border border-control bg-slate-800 px-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400'
  const choice = 'min-h-8 rounded-lg border border-hairline bg-slate-800 px-2.5 text-xs text-ink hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-primary-400'
  const why = (f: Problem['field']) => list.filter((p) => p.field === f).map((p) => <p key={p.code} role="alert" className="text-xs text-notice-text-failed">{problemText(t, p)}</p>)

  return (
    <ModalFrame
      size="lg"
      body="scroll"
      title={t('dashboards.alerts.title')}
      onClose={onClose}
      testId="rule-draft"
      footerStart={copied === 'done' ? <span role="status">{t('dashboards.alerts.copied')}</span> : copied === 'failed' ? <span role="alert" className="text-notice-text-failed">{t('dashboards.alerts.copyFailed')}</span> : undefined}
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</button>
          <button type="button" className={modalButton.cancel} onClick={() => void copy()} disabled={!ok} data-testid="rule-copy">{t('dashboards.alerts.copy')}</button>
          <button type="button" className={modalButton.primary} onClick={toChat} disabled={!ok} data-testid="rule-to-chat">{t('dashboards.alerts.toChat')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2 text-sm">
        <p className="text-xs text-slate-400">{t('dashboards.alerts.hint')}</p>
        <label className="flex flex-col gap-1">
          <span className="font-medium text-ink">{t('dashboards.alerts.expr')}</span>
          <textarea className={`${field} h-auto min-h-16 py-1 font-mono text-xs`} value={form.expr} onChange={(e) => set({ expr: e.target.value })} data-testid="rule-expr" />
          {why('expr')}
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-medium text-ink">{t('dashboards.alerts.condition')}</legend>
            <div className="flex items-center gap-1.5">
              {OPS.map((o) => <button key={o} type="button" aria-pressed={form.op === o} className={choice} onClick={() => set({ op: o })} data-testid={`rule-op-${o}`}>{o}</button>)}
              <input
                type="number"
                step="any"
                aria-label={t('dashboards.alerts.threshold')}
                className={`${field} w-28`}
                value={form.threshold ?? ''}
                onChange={(e) => set({ threshold: e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? null : Number(e.target.value) })}
                data-testid="rule-threshold"
              />
            </div>
            {why('threshold')}
          </fieldset>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-medium text-ink">{t('dashboards.alerts.for')}</legend>
            <div className="flex flex-wrap items-center gap-1.5">
              {FOR_CHOICES.map((s) => <button key={s} type="button" aria-pressed={form.forSeconds === s} className={choice} onClick={() => set({ forSeconds: s })} data-testid={`rule-for-${s}`}>{s === 0 ? t('dashboards.alerts.atOnce') : durationText(s)}</button>)}
            </div>
            {form.forSeconds > FOR_MAX_SECONDS && why('for')}
          </fieldset>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-medium text-ink">{t('dashboards.alerts.severity')}</legend>
            <div className="flex items-center gap-1.5">
              {SEVERITIES.map((s) => <button key={s} type="button" aria-pressed={form.severity === s} className={choice} onClick={() => set({ severity: s })} data-testid={`rule-severity-${s}`}>{s}</button>)}
            </div>
          </fieldset>
        </div>
        <div className="flex flex-col gap-1" data-testid="rule-nodata-box">
          <button
            type="button"
            aria-pressed={form.noData}
            className={`${choice} self-start`}
            disabled={block !== null && !form.noData}
            onClick={() => set({ noData: !form.noData })}
            data-testid="rule-nodata"
          >
            {t('dashboards.alerts.noData')}
          </button>
          <span className="text-xs text-slate-400">{t('dashboards.alerts.noDataHint')}</span>
          {block !== null && !form.noData && <p role="status" className="text-xs text-slate-300" data-testid="rule-nodata-why">{t(`dashboards.alerts.problem.noData.${block}`)}</p>}
          {why('noData')}
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink">{t('dashboards.alerts.namespace')}</span>
            <input className={`${field} w-48`} value={form.namespace} onChange={(e) => set({ namespace: e.target.value.trim() })} data-testid="rule-namespace" />
            {why('namespace')}
          </label>
          <div className="flex flex-col gap-1">
            <span className="font-medium text-ink">{t('dashboards.alerts.selector')}</span>
            <div className="flex items-center gap-1.5">
              <input className={`${field} w-32`} aria-label={t('dashboards.alerts.selectorKey')} value={form.selectorKey} onChange={(e) => set({ selectorKey: e.target.value })} data-testid="rule-selector-key" />
              <span aria-hidden="true">=</span>
              <input className={`${field} w-40`} aria-label={t('dashboards.alerts.selectorValue')} value={form.selectorValue} onChange={(e) => set({ selectorValue: e.target.value })} data-testid="rule-selector-value" />
            </div>
            <span className="text-xs text-slate-400">{t('dashboards.alerts.selectorHint')}</span>
            {why('selector')}
          </div>
        </div>
        <section aria-label={t('dashboards.alerts.past')} className="flex flex-col gap-2 rounded-lg border border-hairline p-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-ink">{t('dashboards.alerts.past')}</span>
            {BACKTEST_RANGES.map((s) => <button key={s} type="button" aria-pressed={range === s} className={choice} onClick={() => setRange(s)} data-testid={`rule-range-${s}`}>{rangeText(t, s)}</button>)}
            <button type="button" className={modalButton.cancel} onClick={() => void tryPast()} disabled={!ok || busy} data-testid="rule-backtest">{busy ? t('dashboards.alerts.reading') : t('dashboards.alerts.tryPast')}</button>
          </div>
          <p className="text-xs text-slate-400">{t('dashboards.alerts.pastHint')}</p>
          {failed && <p role="alert" className="text-xs text-notice-text-failed" data-testid="rule-backtest-failed">{t('dashboards.alerts.btFailed', { reason: failed })}</p>}
          {answer && !failed && (
            <div data-testid="rule-backtest-result" data-current={current ? 'yes' : 'no'}>
              {!current && <p className="text-xs text-amber-300">{t('dashboards.alerts.btOld')}</p>}
              {answer.value.kind === 'unavailable' && <p className="text-xs">{t('dashboards.alerts.btUnavailable')}</p>}
              {answer.value.kind === 'invalid' && <p className="text-xs">{t('dashboards.alerts.btInvalid')}</p>}
              {answer.value.kind === 'ok' && (
                <ul className="list-none text-xs text-slate-300">
                  {backtestLines(t, answer.value.result).map((l, n) => <li key={n}>{l}</li>)}
                </ul>
              )}
            </div>
          )}
        </section>
        <div>
          <p className="mb-1 font-medium text-ink">{t('dashboards.alerts.yaml')}</p>
          <pre className="max-h-64 overflow-auto rounded-lg bg-slate-950/60 p-2 font-mono text-xs text-slate-200" data-testid="rule-yaml">{ok ? yaml : t('dashboards.alerts.yamlWaiting')}</pre>
        </div>
      </div>
    </ModalFrame>
  )
}
