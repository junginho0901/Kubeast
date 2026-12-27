import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Field } from '@/components/ui/Field'
import { TextField, Textarea } from '@/components/ui/TextField'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { alertingApi, type AlertingRuleCheck } from '@/services/api/alerting'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'
import { inputOfDraft, refusal, unread, type Refused } from './rules/ruleForm'
import { downloadYaml, refusedText, warningText } from './rules/ruleText'
import { CheckResult } from './rules/ruleWords'
import { alertName, type RuleInput } from './ruleDraft'

/** What the window around must know before it closes. */
export interface DraftHold {
  busy: boolean
  typed: boolean
  saved: boolean
  mayDiscard: () => Promise<boolean>
}

// The save part of a panel's rule draft (alerting.mode b): the server checks the rule, and writes it or gives its yaml
// as the cluster's write target says. It makes new objects only; an object of the name already there is refused.
export default function RuleDraftSave({ form, ok, cluster, onHold, onDefaults }: {
  form: RuleInput
  ok: boolean
  cluster: string
  onHold: (hold: DraftHold | null) => void
  onDefaults: (defaults: { namespace: string; labelKey: string; labelValue: string }) => void
}) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const { has, clusterNamespaces } = usePermission()
  const here = useClusterFeatures().data?.alerting?.clusters?.[cluster]
  const target = here?.writeTarget
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [why, setWhy] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'check' | 'download' | 'read'>('')
  const [check, setCheck] = useState<{ body: string; value: AlertingRuleCheck } | null>(null)
  const [refused, setRefused] = useState<{ body: string; value: Refused } | null>(null)
  const [said, setSaid] = useState<{ body: string; text: string; there?: boolean } | null>(null)
  const [failed, setFailed] = useState('')

  // a new object whose write got no answer keeps the address it was sent to: under another name there would be two
  const [pinned, setPinned] = useState<{ namespace: string; name: string } | null>(null)
  const [held, setHeld] = useState('')
  const [savedOnce, setSavedOnce] = useState(false)
  // what the check said when it failed, kept for a save that then got no answer
  const [unchecked, setUnchecked] = useState('')
  const defaults = here?.ruleDefaults
  const filled = useRef(false)
  useEffect(() => {
    if (!defaults || filled.current) return
    filled.current = true
    onDefaults(defaults)
  }, [defaults, onDefaults])
  const typed = !!(name || why)
  // only where there is something to save here: an export or a reader's window closes as before
  const writes = target === 'direct' && cluster === currentCluster && !clusterNamespaces?.length && has('resource.alertrule.write')
  const unanswered = !!pinned
  useEffect(() => {
    // a right or target lost while a write is on its way still has to free the window
    if (!writes && busy !== 'save') return onHold(null)
    onHold({
      busy: busy === 'save', typed, saved: savedOnce && !unanswered,
      mayDiscard: () => confirm({ title: t('dashboards.rulesEdit.discardTitle'), message: t(unanswered ? 'dashboards.rulesEdit.discardUnknown' : 'dashboards.rulesEdit.discardMessage'), confirmLabel: t('dashboards.rulesEdit.discard'), danger: true }),
    })
  }, [writes, unanswered, busy, typed, savedOnce, onHold, confirm, t])

  // another cluster's window: a request would go to the cluster selected now
  if (cluster !== currentCluster) return null
  if (clusterNamespaces?.length || !has('resource.alertrule.write')) return <p className="text-xs text-fg-neutral-muted" data-testid="rule-save-nowrite">{t('dashboards.rulesEdit.noWrite')}</p>
  if (!target) return null

  const input = { ...inputOfDraft(form, name, why), ...pinned }
  const body = JSON.stringify(input)
  const off = !ok || !!busy
  // an answer stands for the rule it was about
  const no = refused && (refused.value.kind === 'unknown' || refused.body === body) ? refused.value : null
  const unknown = no?.kind === 'unknown'

  const run = async (what: 'check' | 'download' | 'save', confirmDuplicate = false) => {
    if (off) return
    setBusy(what)
    setFailed('')
    setSaid(null)
    setUnchecked('')
    try {
      if (what === 'check') setCheck({ body, value: await alertingApi.check(input, cluster) })
      else if (what === 'download') downloadYaml(input.name, await alertingApi.export(input, cluster))
      else {
        // ask first whether Prometheus would read it, unless the check on screen is of this very body
        if (check?.body !== body) {
          const value = await alertingApi.check(input, cluster).catch((e) => {
            const r = refusal(e)
            if (r.problems.length) throw e
            // a kind that is not unknown has the server's own sentence
            if (r.kind !== 'unknown') setUnchecked(r.detail)
            return undefined
          })
          if (value && unread(value)) {
            setCheck({ body, value })
            setHeld(body)
            setRefused(null)
            return
          }
        }
        setHeld('')
        const saved = await alertingApi.put(confirmDuplicate ? { ...input, confirmDuplicate } : input, cluster)
        setSavedOnce(true)
        setPinned(null)
        void queryClient.invalidateQueries({ queryKey: ['dashboards', 'alerting-rules', cluster] })
        setSaid({ body, there: true, text: [t(saved.loaded === 'yes' ? 'dashboards.rulesEdit.savedLoaded' : 'dashboards.rulesEdit.savedPending'), saved.warnings?.includes('duplicates_unchecked') ? warningText(t, 'duplicates_unchecked') : ''].filter(Boolean).join(' ') })
      }
      setRefused(null)
    } catch (e) {
      const value = refusal(e)
      if (what === 'save' && value.kind === 'unknown') {
        setPinned({ namespace: input.namespace, name: input.name })
        void queryClient.invalidateQueries({ queryKey: ['dashboards', 'alerting-rules', cluster] })
      }
      // the pinned name is the write that got no answer: "it exists" is that write arriving
      if (what === 'save' && pinned && value.kind === 'exists') {
        setSaid({ body, there: true, text: t('dashboards.rulesEdit.isThere') })
        setRefused(null)
        void queryClient.invalidateQueries({ queryKey: ['dashboards', 'alerting-rules', cluster] })
      } else if (what === 'save' || value.problems.length) setRefused({ body, value })
      else setFailed(failureText(e))
    } finally {
      setBusy('')
    }
  }
  const readAgain = async () => {
    setBusy('read')
    setFailed('')
    try {
      await alertingApi.get(input.namespace, input.name, cluster)
      setSaid({ body, there: true, text: t('dashboards.rulesEdit.isThere') })
      setRefused(null)
    } catch (e) {
      if ((e as { response?: { status?: number } }).response?.status === 404) {
        setSaid({ body, text: t('dashboards.rulesEdit.note.notSaved', { name: `${input.namespace}/${input.name}` }) })
        setRefused(null)
      } else setFailed(failureText(e))
    } finally {
      setBusy('')
    }
  }
  const saved = !!said?.there && said.body === body
  const problem = (field: RegExp) => no?.problems.filter((p) => field.test(p.field)).map((p) => p.detail || p.code).join(' ') || undefined

  return (
    <Box role="region" aria-label={t('dashboards.rulesEdit.saveTitle')} padding="none" className="flex flex-col gap-2 p-2" data-testid="rule-save">
      <span className="text-label-title text-fg-neutral">{t('dashboards.rulesEdit.saveTitle')}</span>
      <div className="flex flex-wrap items-start gap-3">
        <Field label={t('dashboards.rulesEdit.field.alert')} problem={problem(/^(name|rules\[0\]\.alert)$/) ?? (no?.kind === 'exists' ? t('dashboards.rulesEdit.refused.exists') : undefined)} announce className="w-64">
          {(ids) => <TextField {...ids} size="small" maxLength={64} readOnly={!!pinned || busy === 'save'} placeholder={alertName(form.title, form.expr)} value={name} onChange={(e) => setName(e.target.value)} data-testid="rule-save-name" />}
        </Field>
        <Field label={t('dashboards.rulesEdit.field.why')} problem={problem(/\.description$/)} announce className="min-w-0 flex-1">
          {(ids) => <Textarea {...ids} size="small" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} data-testid="rule-save-why" />}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton size="small" loading={busy === 'check'} onClick={() => void run('check')} disabled={off} data-testid="rule-save-check">{t('dashboards.rulesEdit.check')}</ActionButton>
        {target === 'direct' ? (
          <ActionButton size="small" variant="brandSolid" loading={busy === 'save'} onClick={() => void run('save')} disabled={off || unknown || saved} data-testid="rule-save-save">{t('dashboards.rulesEdit.save')}</ActionButton>
        ) : (
          <ActionButton size="small" variant="brandSolid" loading={busy === 'download'} onClick={() => void run('download')} disabled={off} data-testid="rule-save-download">{t('dashboards.rulesEdit.download')}</ActionButton>
        )}
        {no?.kind === 'duplicate' && <ActionButton size="small" onClick={() => void run('save', true)} disabled={off} data-testid="rule-save-anyway">{t('dashboards.rulesEdit.saveAnyway')}</ActionButton>}
        {unknown && <ActionButton size="small" loading={busy === 'read'} onClick={() => void readAgain()} disabled={!!busy} data-testid="rule-save-read">{t('dashboards.rulesEdit.readAgain')}</ActionButton>}
      </div>
      {no && no.kind !== 'exists' && <p role="alert" className="text-xs text-fg-critical" data-testid="rule-save-refused">{no.problems.length ? no.problems.map((p) => p.detail || p.code).join(' ') : refusedText(t, no)}</p>}
      {unknown && unchecked && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="rule-save-unchecked">{t('dashboards.rulesEdit.checkFailed', { reason: unchecked })}</p>}
      {failed && <p role="alert" className="text-xs text-fg-critical">{failed}</p>}
      {said && <p role="status" className="text-xs text-fg-neutral" data-testid="rule-save-said">{said.text}</p>}
      {check && <CheckResult check={check.value} old={check.body !== body} />}
      {held === body && !saved && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="rule-save-held">{t('dashboards.rulesEdit.unreadHeld')}</p>}
      {pinned && <p className="text-xs text-fg-neutral-muted" data-testid="rule-save-pinned">{t('dashboards.rulesEdit.pinned', { name: `${pinned.namespace}/${pinned.name}` })}</p>}
    </Box>
  )
}
