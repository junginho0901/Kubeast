import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { ActionButton } from '@/components/ui/ActionButton'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { TextField, Textarea } from '@/components/ui/TextField'
import { SaveFailure } from '@/components/SaveFailure'
import { useConfirm } from '@/services/confirm'
import { alertingApi, type AlertingRule, type AlertingRuleCheck, type AlertingRuleObject, type AlertingSaved } from '@/services/api/alerting'
import { failureText } from '@/utils/failureText'
import { BACKTEST_RANGES, runExprBacktest, type BacktestAnswer } from '../backtest'
import { backtestLines, rangeText } from '../backtestText'
import { SEVERITIES } from '../ruleDraft'
import { emptyRule, formOf, inputOfForm, keepTyped, removedLabels, refusal, sameForm, secondsOf, unread, whyObject, withoutRule, MOST_RULES, type Refused, type RuleForm } from './ruleForm'
import { downloadYaml, refusedText } from './ruleText'
import { CheckResult } from './ruleWords'

const PAST = BACKTEST_RANGES[2]
// the object is not the one that was read: the same road as the server's 409
const CHANGED: Refused = { kind: 'stale', reason: 'conflict', detail: '', problems: [] }

export interface RuleEditProps {
  cluster: string
  // null: a new object
  target: { namespace: string; name: string } | null
  defaults: { namespace: string; labelKey: string; labelValue: string }
  writeTarget: string
  // unanswered: a write got no answer, so the list may be old
  onClose: (unanswered: boolean) => void
  // removed: label keys the person took out, which stay on the object
  onSaved: (saved: AlertingSaved, removed: string[]) => void
}

const newForm = (d: RuleEditProps['defaults']): RuleForm => ({
  namespace: d.namespace || 'monitoring', name: '', labels: d.labelKey ? `${d.labelKey}=${d.labelValue}` : '',
  rules: [emptyRule()], resourceVersion: '', source: 'screen', ruleKeys: [],
})

// One PrometheusRule object, written whole: its expression is edited as it stands. A save goes over the version that was
// read; where someone else saved meanwhile the typed values stay until the person says which to keep.
export default function RuleEditDialog({ cluster, target, defaults, writeTarget, onClose, onSaved }: RuleEditProps) {
  const { t } = useTranslation()
  const read = useQuery({
    queryKey: ['alerting-rule', cluster, target?.namespace, target?.name],
    queryFn: () => alertingApi.get(target!.namespace, target!.name, cluster),
    enabled: !!target,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const [draft, setDraft] = useState<{ saved: RuleForm; form: RuleForm } | null>(() => (target ? null : { saved: newForm(defaults), form: newForm(defaults) }))
  const [info, setInfo] = useState<Pick<AlertingRuleObject, 'origin' | 'editable' | 'unsupported'> | null>(null)
  if (target && !draft && read.data && read.isFetchedAfterMount && !read.isError) {
    const form = formOf(read.data.input)
    setDraft({ saved: form, form })
    setInfo(read.data)
  }
  const [refused, setRefused] = useState<Refused | null>(null)
  const [clashed, setClashed] = useState<string[]>([])
  const [note, setNote] = useState<'' | 'gone' | 'notSaved' | 'reread' | 'saved'>('')
  const [busy, setBusy] = useState<'' | 'save' | 'check' | 'download' | 'read'>('')
  const [failed, setFailed] = useState('')
  const [check, setCheck] = useState<{ body: string; value: AlertingRuleCheck } | null>(null)
  const [past, setPast] = useState<{ rule: number; expr: string; for: string; value: BacktestAnswer } | null>(null)
  const [trying, setTrying] = useState<number | null>(null)
  // a new object whose write got no answer keeps the address it was sent to: under another name there would be two
  const [pinned, setPinned] = useState<{ namespace: string; name: string } | null>(null)
  // the check said Prometheus will not read this: the next Save of the same body goes on
  const [held, setHeld] = useState('')
  const [unanswered, setUnanswered] = useState(false)
  // what the check said when it failed, kept for a save that then got no answer
  const [unchecked, setUnchecked] = useState('')
  const confirm = useConfirm()
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const form = draft?.form
  const stale = refused?.kind === 'stale' || refused?.kind === 'unknown'
  const locked = busy === 'save' || busy === 'read'
  const existing = !!form?.resourceVersion
  const body = form ? { ...inputOfForm(form), ...pinned } : null
  const dirty = !!draft && JSON.stringify(draft.form) !== JSON.stringify(draft.saved)
  // an object that was there before the window opened, and Kubeast may not write it
  const blockedObject = !!info && existing && !info.editable
  const canSave = writeTarget === 'direct' && !blockedObject && refused?.kind !== 'blocked'

  const set = (patch: Partial<RuleForm>) => {
    setDraft((d) => d && { ...d, form: { ...d.form, ...patch } })
    setRefused((r) => (r && (r.kind === 'stale' || r.kind === 'unknown' || r.kind === 'blocked') ? r : null))
  }
  const setRule = (i: number, patch: Partial<AlertingRule>) => set({ rules: form!.rules.map((r, n) => (n === i ? { ...r, ...patch } : r)) })

  const save = async (confirmDuplicate = false) => {
    if (!body || busy) return
    setBusy('save')
    setFailed('')
    setNote('')
    setUnchecked('')
    // read once more first, to say why before anything is sent: an object Argo CD took over meanwhile has a new resourceVersion, which the server refuses as changed
    if (body.resourceVersion) {
      try {
        const got = await alertingApi.get(body.namespace, body.name, cluster)
        if (!got.editable) setInfo(got)
        if (!got.editable || got.input.resourceVersion !== body.resourceVersion) {
          setRefused(got.editable ? CHANGED : null)
          setHeld('')
          setBusy('')
          return
        }
      } catch (e) {
        // nothing was sent, so this is never "it may have been saved"
        setHeld('')
        if ((e as { response?: { status?: number } }).response?.status === 404) setRefused(CHANGED)
        else setFailed(t('dashboards.rulesEdit.saveUnchecked', { reason: failureText(e) }))
        setBusy('')
        return
      }
    }
    // ask first whether Prometheus would read it, unless the check on screen is of this very body
    const asked = JSON.stringify(body)
    if (check?.body !== asked) {
      try {
        const value = await alertingApi.check(body, cluster)
        if (unread(value)) {
          setCheck({ body: asked, value })
          setHeld(asked)
          setRefused(null)
          setBusy('')
          return
        }
      } catch (e) {
        const r = refusal(e)
        if (r.problems.length) {
          setRefused(r)
          setBusy('')
          return
        }
        // a kind that is not unknown has the server's own sentence
        if (r.kind !== 'unknown') setUnchecked(r.detail)
      }
    }
    setHeld('')
    try {
      const saved = await alertingApi.put(confirmDuplicate ? { ...body, confirmDuplicate } : body, cluster)
      onSaved(saved, removedLabels(draft!.saved, draft!.form))
    } catch (e) {
      const r = refusal(e)
      if (r.kind === 'unknown') setUnanswered(true)
      if (r.kind === 'unknown' && !body.resourceVersion) setPinned({ namespace: body.namespace, name: body.name })
      // the name is pinned to the write that got no answer: "it exists" is that write arriving, to be read like a conflict
      setRefused((pinned || target) && r.kind === 'exists' ? { ...r, kind: 'stale' } : r)
      setBusy('')
    }
  }
  const readAgain = async (keep: boolean) => {
    if (!body || !draft || busy) return
    setBusy('read')
    setFailed('')
    try {
      const got = await alertingApi.get(body.namespace, body.name, cluster)
      const now = formOf(got.input)
      const merged = keep ? keepTyped(draft.saved, draft.form, now) : { form: now, clashed: [] }
      setDraft({ saved: now, form: merged.form })
      setInfo(got)
      setClashed(merged.clashed)
      setRefused(null)
      setNote(refused?.kind === 'unknown' && sameForm(draft.form, now) ? 'saved' : 'reread')
    } catch (e) {
      if ((e as { response?: { status?: number } }).response?.status === 404) {
        // nothing is there: a save from here on makes the object
        setDraft({ saved: { ...draft.saved, resourceVersion: '' }, form: { ...draft.form, resourceVersion: '' } })
        setInfo(null)
        setRefused(null)
        setNote(refused?.kind === 'unknown' && !existing ? 'notSaved' : 'gone')
      } else setFailed(failureText(e))
    } finally {
      setBusy('')
    }
  }
  const ask = async (what: 'check' | 'download') => {
    if (!body || busy) return
    setBusy(what)
    setFailed('')
    try {
      if (what === 'check') setCheck({ body: JSON.stringify(body), value: await alertingApi.check(body, cluster) })
      else downloadYaml(body.name, await alertingApi.export(body, cluster))
      setRefused((r) => (r?.kind === 'invalid' ? null : r))
    } catch (e) {
      const r = refusal(e)
      // a read that got no answer wrote nothing
      if (r.problems.length) setRefused(r)
      else setFailed(failureText(e))
    } finally {
      setBusy('')
    }
  }
  const tryPast = async (i: number) => {
    const rule = form!.rules[i]
    abort.current?.abort()
    abort.current = new AbortController()
    setFailed('')
    setTrying(i)
    try {
      const value = await runExprBacktest(rule.expr.trim(), secondsOf(rule.for), { cluster, rangeSeconds: PAST, now: Date.now(), signal: abort.current.signal })
      setPast({ rule: i, expr: rule.expr, for: rule.for, value })
    } catch (e) {
      if (!abort.current?.signal.aborted) setFailed(failureText(e))
    } finally {
      setTrying(null)
    }
  }
  // not while a write is on its way, and typed values are dropped only when the person says so
  const close = async () => {
    if (busy === 'save') return
    if (dirty && !(await confirm({ title: t('dashboards.rulesEdit.discardTitle'), message: t(unanswered ? 'dashboards.rulesEdit.discardUnknown' : 'dashboards.rulesEdit.discardMessage'), confirmLabel: t('dashboards.rulesEdit.discard'), danger: true }))) return
    onClose(unanswered)
  }

  const problem = (field: string): string | undefined => {
    const said = refused?.problems.filter((p) => p.field === field).map((p) => p.detail || p.code).join(' ')
    return said || (refused?.kind === 'exists' && field === 'name' ? t('dashboards.rulesEdit.refused.exists') : undefined)
  }
  const theirs = (key: string, value: string | undefined): string | undefined => (clashed.includes(key) ? t('dashboards.rulesEdit.theirs', { value: value || '-' }) : undefined)
  const fieldName = (key: string): string => {
    const [, n, field] = key.split('.')
    return field ? `${t('dashboards.rulesEdit.rule', { n: Number(n) + 1 })} ${t(`dashboards.rulesEdit.field.${field}`)}` : t(`dashboards.rulesEdit.field.${key}`)
  }
  const unplaced = refused?.problems.filter((p) => !/^(name|namespace|labels|rules\[\d+\]\.\w+)$/.test(p.field)) ?? []

  // why the write is in doubt, or was refused; also beside Save, which a scrolled body leaves in sight
  const why = refused ? [refusedText(t, refused), refused.kind === 'unknown' && unchecked ? t('dashboards.rulesEdit.checkFailed', { reason: unchecked }) : ''].filter(Boolean).join(' ') : ''

  const text = (i: number, key: 'alert' | 'summary' | 'description' | 'runbook' | 'for') => (
    <Field label={t(`dashboards.rulesEdit.field.${key}`)} problem={problem(`rules[${i}].${key}`)} hint={theirs(`rules.${i}.${key}`, draft?.saved.rules[i]?.[key])} announce className="min-w-0 flex-1">
      {(ids) => <TextField {...ids} size="small" readOnly={locked} value={form!.rules[i][key]} onChange={(e) => setRule(i, { [key]: e.target.value })} data-testid={`rule-edit-${key}-${i}`} />}
    </Field>
  )

  return (
    <Dialog
      size="lg"
      body="scroll"
      title={t(target ? 'dashboards.rulesEdit.editTitle' : 'dashboards.rulesEdit.newTitle')}
      onClose={() => void close()}
      busy={busy === 'save'}
      closeOnOverlayClick={!dirty}
      testId="rule-edit"
      footerStart={failed ? <SaveFailure text={failed} testId="rule-edit-failed" />
        : held !== '' && held === JSON.stringify(body) ? <SaveFailure text={t('dashboards.rulesEdit.unreadHeld')} testId="rule-edit-held" />
          : why ? <SaveFailure text={why} testId="rule-edit-refused" /> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={() => void close()} disabled={busy === 'save'} data-testid="rule-edit-close">{t('common.close', { defaultValue: 'Close' })}</ActionButton>
          <ActionButton size="small" className="hit-area-40" loading={busy === 'check'} onClick={() => void ask('check')} disabled={!body || !!busy} data-testid="rule-edit-check">{t('dashboards.rulesEdit.check')}</ActionButton>
          {writeTarget !== 'direct' && (
            <ActionButton size="small" variant="brandSolid" loading={busy === 'download'} onClick={() => void ask('download')} disabled={!body || !!busy} data-testid="rule-edit-download">{t('dashboards.rulesEdit.download')}</ActionButton>
          )}
          {writeTarget === 'direct' && refused?.kind === 'duplicate' && (
            <ActionButton size="small" onClick={() => void save(true)} disabled={!!busy} data-testid="rule-edit-anyway">{t('dashboards.rulesEdit.saveAnyway')}</ActionButton>
          )}
          {writeTarget === 'direct' && (
            <ActionButton size="small" variant="brandSolid" loading={busy === 'save'} onClick={() => void save()} disabled={!body || !canSave || stale || !!busy} data-testid="rule-edit-save">{t('dashboards.rulesEdit.save')}</ActionButton>
          )}
        </>
      )}
    >
      {!form && !read.isError && <LoadingSection size={24} label={t('dashboards.rulesEdit.readingOne')} />}
      {!form && read.isError && <ResultSection size="small" tone="critical" title={t('dashboards.rulesEdit.readFailed', { reason: failureText(read.error) })} />}
      {form && (
        <div className="flex flex-col gap-3 pb-2 text-sm">
          {blockedObject && info && (
            <p role="status" className="text-fg-warning-contrast" data-testid="rule-edit-blocked">
              {t(`dashboards.rulesEdit.why.${whyObject(info)}`, { field: info.unsupported })}
            </p>
          )}
          {stale && (
            <div className="flex flex-col gap-2 text-fg-critical-contrast" data-testid="rule-edit-stale">
              <p>{why}</p>
              <div className="flex flex-wrap gap-2">
                <ActionButton size="small" loading={busy === 'read'} onClick={() => void readAgain(true)} disabled={!!busy} data-testid="rule-edit-keep">{t('dashboards.rulesEdit.readKeep')}</ActionButton>
                <ActionButton size="small" onClick={() => void readAgain(false)} disabled={!!busy} data-testid="rule-edit-drop">{t('dashboards.rulesEdit.readDrop')}</ActionButton>
              </div>
            </div>
          )}
          {note && <p role="status" data-testid="rule-edit-note" className="text-fg-neutral">{t(`dashboards.rulesEdit.note.${note}`, { name: body ? `${body.namespace}/${body.name}` : '' })}</p>}
          {clashed.length > 0 && <p role="status" data-testid="rule-edit-clashed" className="text-fg-warning-contrast">{t('dashboards.rulesEdit.clashed', { fields: clashed.map(fieldName).join(', ') })}</p>}
          {unplaced.length > 0 && <p role="alert" className="text-fg-critical">{unplaced.map((p) => p.detail || p.code).join(' ')}</p>}
          {pinned && <p className="text-xs text-fg-neutral-muted" data-testid="rule-edit-pinned">{t('dashboards.rulesEdit.pinned', { name: `${pinned.namespace}/${pinned.name}` })}</p>}
          <div className="flex flex-wrap items-start gap-3">
            <Field label={t('dashboards.rulesEdit.field.namespace')} problem={problem('namespace')} announce className="w-48">
              {(ids) => <TextField {...ids} size="small" readOnly={locked || !!target || !!pinned} value={form.namespace} onChange={(e) => set({ namespace: e.target.value })} data-testid="rule-edit-namespace" />}
            </Field>
            <Field label={t('dashboards.rulesEdit.field.name')} problem={problem('name')} announce className="min-w-0 flex-1">
              {(ids) => <TextField {...ids} size="small" readOnly={locked || !!target || !!pinned} value={form.name} onChange={(e) => set({ name: e.target.value })} data-testid="rule-edit-name" />}
            </Field>
          </div>
          <Field label={t('dashboards.rulesEdit.field.labels')} hint={[theirs('labels', draft!.saved.labels), t(existing ? 'dashboards.rulesEdit.labelsKept' : 'dashboards.rulesEdit.labelsHint')].filter(Boolean).join(' ')} problem={problem('labels')} announce>
            {(ids) => <Textarea {...ids} size="small" mono rows={2} readOnly={locked} value={form.labels} onChange={(e) => set({ labels: e.target.value })} data-testid="rule-edit-labels" />}
          </Field>
          {clashed.includes('rules') && <p className="text-xs text-fg-warning-contrast">{t('dashboards.rulesEdit.theirRules', { names: draft!.saved.rules.map((r) => r.alert).join(', ') })}</p>}
          {form.rules.map((rule, i) => (
            <Fieldset key={i} label={t('dashboards.rulesEdit.rule', { n: i + 1 })}>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-start gap-3">{text(i, 'alert')}{text(i, 'for')}</div>
                <Field label={t('dashboards.rulesEdit.field.expr')} problem={problem(`rules[${i}].expr`)} hint={theirs(`rules.${i}.expr`, draft!.saved.rules[i]?.expr)} announce>
                  {(ids) => <Textarea {...ids} size="small" mono rows={3} readOnly={locked} value={rule.expr} onChange={(e) => setRule(i, { expr: e.target.value })} data-testid={`rule-edit-expr-${i}`} />}
                </Field>
                <Fieldset label={t('dashboards.rulesEdit.field.severity')} hint={theirs(`rules.${i}.severity`, draft!.saved.rules[i]?.severity)} problem={problem(`rules[${i}].severity`)}>
                  <ChipGroup>
                    {SEVERITIES.map((s) => <Chip key={s} size="tiny" disabled={locked} selected={rule.severity === s} onClick={() => setRule(i, { severity: s })} data-testid={`rule-edit-severity-${s}-${i}`}>{s}</Chip>)}
                  </ChipGroup>
                </Fieldset>
                <div className="flex flex-wrap items-start gap-3">{text(i, 'summary')}{text(i, 'description')}{text(i, 'runbook')}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <ActionButton size="small" progressWords loading={trying === i} onClick={() => void tryPast(i)} disabled={!rule.expr.trim() || trying !== null} data-testid={`rule-edit-past-${i}`}>{t('dashboards.rulesEdit.tryPast', { range: rangeText(t, PAST) })}</ActionButton>
                  {form.rules.length > 1 && <ActionButton size="small" disabled={locked} onClick={() => { set({ rules: form.rules.filter((_, n) => n !== i) }); setClashed((c) => withoutRule(c, i)); setPast(null) }} data-testid={`rule-edit-remove-${i}`}>{t('dashboards.rulesEdit.removeRule')}</ActionButton>}
                </div>
                {past?.rule === i && past.expr === rule.expr && past.for === rule.for && (
                  <ul className="list-none text-xs text-fg-neutral" data-testid="rule-edit-past-result">
                    {past.value.kind === 'ok' ? backtestLines(t, past.value.result).map((l, n) => <li key={n}>{l}</li>) : <li>{t(past.value.kind === 'unavailable' ? 'dashboards.alerts.btUnavailable' : 'dashboards.alerts.btInvalid')}</li>}
                  </ul>
                )}
              </div>
            </Fieldset>
          ))}
          {form.rules.length < MOST_RULES && <ActionButton size="small" className="self-start" disabled={locked} onClick={() => set({ rules: [...form.rules, emptyRule()] })} data-testid="rule-edit-add">{t('dashboards.rulesEdit.addRule')}</ActionButton>}
          {check && <CheckResult check={check.value} old={check.body !== JSON.stringify(body)} />}
        </div>
      )}
    </Dialog>
  )
}
