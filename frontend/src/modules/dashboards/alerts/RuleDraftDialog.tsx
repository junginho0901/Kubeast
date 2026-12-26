import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import type { TFunction } from 'i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import { TextField, Textarea } from '@/components/ui/TextField'
import type { DraftHold } from './RuleDraftSave'
import { BACKTEST_RANGES, runBacktest, type BacktestAnswer } from './backtest'
import { backtestLines, rangeText } from './backtestText'
import { OPS, SEVERITIES, chatText, inputOf, noDataBlock, problems, ruleYaml, durationText, FOR_MAX_SECONDS, type Problem, type RuleInput, type RuleSeed } from './ruleDraft'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

const RuleDraftSave = lazy(() => import('./RuleDraftSave'))

const FOR_CHOICES = [0, 60, 300, 600, 900, 1800] as const

const problemText = (t: TFunction, p: Problem): string => t(`dashboards.alerts.problem.${p.field}.${p.code}`)

// A drafted alert rule: the PrometheusRule written from a panel's query or a trace explorer service and a threshold, one try
// of it on a past range (one read, only when the button is pressed), and the hand-off to the AI chat, where the chat's own
// approval card is the one place the AI applies it. With `save` (alerting.mode b) the window can also write the rule
// itself (RuleDraftSave); without it nothing here writes to the cluster.
export default function RuleDraft({ seed, cluster, onClose, save = false }: { seed: RuleSeed; cluster: string; onClose: () => void; save?: boolean }) {
  const { t } = useTranslation()
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const navigate = useNavigate()
  const [form, setForm] = useState<RuleInput>(() => inputOf(seed))
  const [range, setRange] = useState<number>(BACKTEST_RANGES[2])
  const [answer, setAnswer] = useState<{ form: RuleInput; range: number; value: BacktestAnswer } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [copied, setCopied] = useState<'' | 'failed'>('')
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const [edited, setEdited] = useState(false)
  // what the save part holds: a write on its way, or typed values not written
  const [hold, setHold] = useState<DraftHold | null>(null)
  const set = (patch: Partial<RuleInput>) => { setForm((f) => ({ ...f, ...patch })); setCopied(''); setEdited(true) }
  // the cluster's saved defaults, over the draft's own while the person has not touched them
  const prefill = useCallback((d: { namespace: string; labelKey: string; labelValue: string }) => setForm((f) => ({
    ...f,
    ...(d.namespace && f.namespace === inputOf(seed).namespace ? { namespace: d.namespace } : {}),
    ...(d.labelKey && !f.selectorKey && !f.selectorValue ? { selectorKey: d.labelKey, selectorValue: d.labelValue } : {}),
  })), [seed])
  const writing = !!hold?.busy
  const unsaved = !!hold && !hold.saved && (edited || hold.typed)
  const close = async () => {
    if (writing) return
    if (unsaved && !(await hold.mayDiscard())) return
    onClose()
  }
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
      setCopied('')
      tell({ message: t('dashboards.alerts.copied'), testId: 'rule-copied' })
    } catch {
      setCopied('failed')
    }
  }

  const why = (f: Problem['field']): string | undefined => list.filter((p) => p.field === f).map((p) => problemText(t, p)).join(' ') || undefined

  return (
    <Dialog
      size="lg"
      body="scroll"
      title={t('dashboards.alerts.title')}
      onClose={() => void close()}
      busy={writing}
      closeOnOverlayClick={!writing && !unsaved}
      testId="rule-draft"
      footerStart={copied === 'failed' ? <span role="alert" className="text-fg-critical">{t('dashboards.alerts.copyFailed')}</span> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={() => void close()} disabled={writing} data-testid={save ? 'rule-close' : undefined}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
          <ActionButton size="small" className="hit-area-40" onClick={() => void copy()} disabled={!ok} data-testid="rule-copy">{t('dashboards.alerts.copy')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" onClick={toChat} disabled={!ok || writing} data-testid="rule-to-chat">{t('dashboards.alerts.toChat')}</ActionButton>
        </>
      )}
    >
      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
      <div className="flex flex-col gap-3 pb-2 text-sm">
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.alerts.hint')}</p>
        <Field label={t('dashboards.alerts.expr')} problem={why('expr')}>
          {(ids) => <Textarea {...ids} size="small" mono rows={3} value={form.expr} onChange={(e) => set({ expr: e.target.value })} data-testid="rule-expr" />}
        </Field>
        <div className="flex flex-wrap items-start gap-3">
          <Fieldset label={t('dashboards.alerts.condition')} problem={why('threshold')}>
            <ChipGroup className="min-h-9">
              {OPS.map((o) => <Chip key={o} size="tiny" selected={form.op === o} onClick={() => set({ op: o })} data-testid={`rule-op-${o}`}>{o}</Chip>)}
              <TextField
                size="small"
                type="number"
                step="any"
                aria-label={t('dashboards.alerts.threshold')}
                className="w-28"
                value={form.threshold ?? ''}
                onChange={(e) => set({ threshold: e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? null : Number(e.target.value) })}
                data-testid="rule-threshold"
              />
            </ChipGroup>
          </Fieldset>
          <Fieldset label={t('dashboards.alerts.for')} problem={form.forSeconds > FOR_MAX_SECONDS ? why('for') : undefined}>
            <ChipGroup className="min-h-9">
              {FOR_CHOICES.map((s) => <Chip key={s} size="tiny" selected={form.forSeconds === s} onClick={() => set({ forSeconds: s })} data-testid={`rule-for-${s}`}>{s === 0 ? t('dashboards.alerts.atOnce') : durationText(s)}</Chip>)}
            </ChipGroup>
          </Fieldset>
          <Fieldset label={t('dashboards.alerts.severity')}>
            <ChipGroup className="min-h-9">
              {SEVERITIES.map((s) => <Chip key={s} size="tiny" selected={form.severity === s} onClick={() => set({ severity: s })} data-testid={`rule-severity-${s}`}>{s}</Chip>)}
            </ChipGroup>
          </Fieldset>
        </div>
        <div className="flex flex-col gap-1" data-testid="rule-nodata-box">
          <Chip
            size="tiny"
            selected={form.noData}
            className="self-start"
            disabled={block !== null && !form.noData}
            onClick={() => set({ noData: !form.noData })}
            data-testid="rule-nodata"
          >
            {t('dashboards.alerts.noData')}
          </Chip>
          <span className="text-xs text-fg-neutral-muted">{t('dashboards.alerts.noDataHint')}</span>
          {block !== null && !form.noData && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="rule-nodata-why">{t(`dashboards.alerts.problem.noData.${block}`)}</p>}
          {why('noData') && <p role="alert" className="text-xs text-fg-critical">{why('noData')}</p>}
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <Field label={t('dashboards.alerts.namespace')} problem={why('namespace')} className="w-48">
            {(ids) => <TextField {...ids} size="small" value={form.namespace} onChange={(e) => set({ namespace: e.target.value.trim() })} data-testid="rule-namespace" />}
          </Field>
          <Fieldset label={t('dashboards.alerts.selector')} hint={t('dashboards.alerts.selectorHint')} problem={why('selector')}>
            <div className="flex items-center gap-1.5">
              <TextField size="small" className="w-32" aria-label={t('dashboards.alerts.selectorKey')} value={form.selectorKey} onChange={(e) => set({ selectorKey: e.target.value })} data-testid="rule-selector-key" />
              <span aria-hidden="true">=</span>
              <TextField size="small" className="w-40" aria-label={t('dashboards.alerts.selectorValue')} value={form.selectorValue} onChange={(e) => set({ selectorValue: e.target.value })} data-testid="rule-selector-value" />
            </div>
          </Fieldset>
        </div>
        <Box role="region" aria-label={t('dashboards.alerts.past')} padding="none" className="flex flex-col gap-2 p-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-label-title text-fg-neutral">{t('dashboards.alerts.past')}</span>
            {BACKTEST_RANGES.map((s) => <Chip key={s} size="tiny" selected={range === s} onClick={() => setRange(s)} data-testid={`rule-range-${s}`}>{rangeText(t, s)}</Chip>)}
            <ActionButton size="small" progressWords loading={busy} onClick={() => void tryPast()} disabled={!ok || busy} data-testid="rule-backtest">{busy ? t('dashboards.alerts.reading') : t('dashboards.alerts.tryPast')}</ActionButton>
          </div>
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.alerts.pastHint')}</p>
          {failed && <p role="alert" className="text-xs text-fg-critical" data-testid="rule-backtest-failed">{t('dashboards.alerts.btFailed', { reason: failed })}</p>}
          {answer && !failed && (
            <div data-testid="rule-backtest-result" data-current={current ? 'yes' : 'no'}>
              {!current && <p className="text-xs text-fg-warning-contrast">{t('dashboards.alerts.btOld')}</p>}
              {answer.value.kind === 'unavailable' && <p className="text-xs">{t('dashboards.alerts.btUnavailable')}</p>}
              {answer.value.kind === 'invalid' && <p className="text-xs">{t('dashboards.alerts.btInvalid')}</p>}
              {answer.value.kind === 'ok' && (
                <ul className="list-none text-xs text-fg-neutral">
                  {backtestLines(t, answer.value.result).map((l, n) => <li key={n}>{l}</li>)}
                </ul>
              )}
            </div>
          )}
        </Box>
        <div>
          <p className="mb-1 font-medium text-fg-neutral">{t('dashboards.alerts.yaml')}</p>
          <Box padding="none">
            <pre className="max-h-64 overflow-auto p-2 font-mono text-xs text-fg-neutral" data-testid="rule-yaml">{ok ? yaml : t('dashboards.alerts.yamlWaiting')}</pre>
          </Box>
        </div>
        {save && <Suspense fallback={null}><RuleDraftSave form={form} ok={ok} cluster={cluster} onHold={setHold} onDefaults={prefill} /></Suspense>}
      </div>
    </Dialog>
  )
}
