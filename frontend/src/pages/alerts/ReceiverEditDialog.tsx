import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import { TextField, Textarea } from '@/components/ui/TextField'
import { SaveFailure } from '@/components/SaveFailure'
import { alertingReceiverApi, type AlertingReceiverList, type AlertingReceiverRow, type AlertingReceiverSaved } from '@/services/api/alerting'
import { useConfirm } from '@/services/confirm'
import { refusal, type Refused } from '@/utils/alertingAnswer'
import { failureText } from '@/utils/failureText'
import { samePerson } from '@/services/personStorage'
import {
  emptyReceiver, formOfRow, hasSecret, inputOfForm, keepTyped, sameForm, MATCH_TYPES, MOST_MATCHERS, MOST_RECEIVERS, newForm, ofType, RECEIVER_TYPES,
  removedLabels, storedOf, storedValue, type Part, type ReceiverFields, type ReceiverForm,
} from './receiverForm'
import { refusedText, whyText } from './receiverWords'

// the object is not the one that was read: the same road as the server's 409
const CHANGED: Refused = { kind: 'stale', reason: 'conflict', detail: '', problems: [] }

export interface ReceiverEditProps {
  cluster: string
  // null: a new object
  row: AlertingReceiverRow | null
  defaults: AlertingReceiverList['defaults']
  strategy: string
  // unanswered: a write got no answer, so the list may be old
  onClose: (unanswered: boolean) => void
  // the address of a new object whose write got no answer, told at once: the page may be reloaded from here
  onUnansweredCreate: (made: { namespace: string; name: string }) => void
  // removed: label keys the person took out, which stay on the object
  onSaved: (saved: AlertingReceiverSaved, removed: string[]) => void
}

interface Draft {
  saved: ReceiverForm
  form: ReceiverForm
  // the receivers of the object as it was read that hold a value in its Secret
  stored: ReceiverFields[]
}

const findRow = (list: AlertingReceiverList, namespace: string, name: string) => list.receivers.find((r) => r.namespace === namespace && r.name === name)

// One AlertmanagerConfig object, written whole. The list holds no single-object read, so the list is read again before a
// save and for "read again". A value typed here lives in this window alone.
export default function ReceiverEditDialog({ cluster, row, defaults, strategy, onClose, onUnansweredCreate, onSaved }: ReceiverEditProps) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const [draft, setDraft] = useState<Draft>(() => {
    const form = row ? formOfRow(row) : newForm(defaults)
    return { saved: form, form, stored: row ? storedOf(row) : [] }
  })
  // an object read again that may not be written
  const [blocked, setBlocked] = useState<AlertingReceiverRow | null>(null)
  const [refused, setRefused] = useState<Refused | null>(null)
  const [clashed, setClashed] = useState<Part[]>([])
  // receivers someone else added that the kept form does not hold: a save removes them and their values
  const [lost, setLost] = useState<string[]>([])
  const [note, setNote] = useState<'' | 'gone' | 'notSaved' | 'absent' | 'reread' | 'saved'>('')
  const [busy, setBusy] = useState<'' | 'save' | 'read'>('')
  const [failed, setFailed] = useState('')
  // a new object whose write got no answer keeps the address it was sent to: under another name there would be two
  const [pinned, setPinned] = useState<{ namespace: string; name: string } | null>(null)
  const [unanswered, setUnanswered] = useState(false)

  const { form, stored } = draft
  const stale = refused?.kind === 'stale' || refused?.kind === 'unknown'
  const locked = !!busy
  const existing = !!form.resourceVersion
  const address = pinned ?? { namespace: form.namespace.trim(), name: form.name.trim() }
  const dirty = JSON.stringify(draft.form) !== JSON.stringify(draft.saved)
  const canSave = !blocked && refused?.kind !== 'blocked' && !!address.namespace && !!address.name

  const set = (patch: Partial<ReceiverForm>) => {
    setDraft((d) => ({ ...d, form: { ...d.form, ...patch } }))
    setRefused((r) => (r && (r.kind === 'stale' || r.kind === 'unknown' || r.kind === 'blocked') ? r : null))
  }
  const setReceiver = (i: number, next: ReceiverFields) => set({ receivers: form.receivers.map((r, n) => (n === i ? next : r)) })
  const setMatcher = (i: number, patch: Partial<ReceiverForm['matchers'][number]>) => set({ matchers: form.matchers.map((m, n) => (n === i ? { ...m, ...patch } : m)) })

  const save = async () => {
    if (busy) return
    setBusy('save')
    setFailed('')
    setNote('')
    const same = samePerson()
    // read once more first, to say why before anything is sent: an object Argo CD took over meanwhile is not editable
    if (form.resourceVersion) {
      try {
        const list = await alertingReceiverApi.list(cluster)
        const got = findRow(list, address.namespace, address.name)
        // a cut list may leave the object out: the server still compares the version
        const moved = got ? got.editable && got.resourceVersion !== form.resourceVersion : !list.truncated
        if (got && !got.editable) setBlocked(got)
        if (moved || (got && !got.editable)) {
          setRefused(moved ? CHANGED : null)
          setBusy('')
          return
        }
      } catch (e) {
        // nothing was sent, so this is never "it may have been saved"
        setFailed(t('alertReceivers.saveUnchecked', { reason: failureText(e) }))
        setBusy('')
        return
      }
    }
    // the write would go with the session of whoever is signed in now
    if (!same()) {
      setFailed(t('alertReceivers.personChanged'))
      setBusy('')
      return
    }
    try {
      const saved = await alertingReceiverApi.put(address.namespace, address.name, inputOfForm(form, stored), cluster)
      onSaved(saved, removedLabels(draft.saved, form))
    } catch (e) {
      const r = refusal(e)
      if (r.kind === 'unknown') setUnanswered(true)
      if (r.kind === 'unknown' && !form.resourceVersion) {
        setPinned(address)
        onUnansweredCreate(address)
      }
      // the name is pinned to the write that got no answer: "it exists" is that write arriving, to be read like a conflict
      setRefused((pinned || row) && r.kind === 'exists' ? { ...r, kind: 'stale' } : r)
      setBusy('')
    }
  }
  const readAgain = async (keep: boolean) => {
    if (busy) return
    setBusy('read')
    setFailed('')
    try {
      const list = await alertingReceiverApi.list(cluster)
      const got = findRow(list, address.namespace, address.name)
      if (got?.editable) {
        const now = formOfRow(got)
        const merged = keep ? keepTyped(draft.saved, draft.form, now) : { form: now, clashed: [] }
        setDraft({ saved: now, form: merged.form, stored: storedOf(got) })
        setBlocked(null)
        setClashed(merged.clashed)
        const names = (f: ReceiverForm) => f.receivers.map((r) => r.name.trim())
        const mine = names(merged.form)
        const removed = names(draft.saved).filter((n) => !names(draft.form).includes(n))
        setLost(names(now).filter((n) => !mine.includes(n) && !removed.includes(n)))
        setRefused(null)
        setNote(refused?.kind === 'unknown' && sameForm(draft.form, now) ? 'saved' : 'reread')
      } else if (got) {
        setBlocked(got)
        setRefused(null)
      } else if (list.truncated) {
        setFailed(t('alertReceivers.cutAway'))
      } else {
        // nothing is there: a save from here on makes the object, with no stored value to keep
        setDraft((d) => ({ saved: { ...d.saved, resourceVersion: '' }, form: { ...d.form, resourceVersion: '' }, stored: [] }))
        setBlocked(null)
        setRefused(null)
        // a new object was never there: nothing is gone
        setNote(existing ? 'gone' : refused?.kind === 'unknown' ? 'notSaved' : 'absent')
      }
    } catch (e) {
      setFailed(failureText(e))
    } finally {
      setBusy('')
    }
  }
  // not while a write is on its way, and typed values are dropped only when the person says so
  const close = async () => {
    if (busy === 'save') return
    if (dirty && !(await confirm({ title: t('alertReceivers.discardTitle'), message: t(unanswered ? 'alertReceivers.discardUnknown' : 'alertReceivers.discardMessage'), confirmLabel: t('alertReceivers.discard'), danger: true }))) return
    onClose(unanswered)
  }

  const problem = (...fields: string[]): string | undefined => {
    const said = refused?.problems.filter((p) => fields.includes(p.field)).map((p) => p.detail || p.code).join(' ')
    return said || (refused?.kind === 'exists' && fields.includes('name') ? t('alertReceivers.refused.exists') : undefined)
  }
  const placed = /^(name|namespace|labels|route\.(receiver|groupBy|groupWait|groupInterval|repeatInterval|matchers(\[\d+\])?)|receivers\[\d+\]\.(name|secretValue|channel|to|from|smarthost|username))$/
  const gone = lost.filter((n) => !form.receivers.some((r) => r.name.trim() === n))
  const unplaced = refused?.problems.filter((p) => !placed.test(p.field)) ?? []

  const input = (i: number, key: 'name' | 'channel' | 'to' | 'from' | 'smarthost' | 'username') => (
    <Field required={key === 'from'} hint={key === 'from' ? t('alertReceivers.fromHint') : undefined} label={t(`alertReceivers.field.${key}`)} problem={problem(`receivers[${i}].${key}`)} announce className="min-w-0 flex-1">
      {(ids) => <TextField {...ids} size="small" readOnly={locked} value={form.receivers[i][key]} onChange={(e) => setReceiver(i, { ...form.receivers[i], [key]: e.target.value })} data-testid={`receiver-edit-${key}-${i}`} />}
    </Field>
  )
  const secret = (i: number) => {
    const r = form.receivers[i]
    const state = storedValue(r, stored)
    return (
      <Field
        label={t(`alertReceivers.secret.${r.type}`)}
        hint={state === 'keep' ? <span data-testid={`receiver-edit-stored-${i}`}>{t('alertReceivers.stored')}</span> : state === 'moved' ? <span data-testid={`receiver-edit-moved-${i}`}>{t('alertReceivers.moved')}</span> : undefined}
        problem={problem(`receivers[${i}].secretValue`)}
        announce
        className="min-w-0 flex-1"
      >
        {(ids) => <TextField {...ids} size="small" type="password" autoComplete="new-password" readOnly={locked} value={r.secret} onChange={(e) => setReceiver(i, { ...r, secret: e.target.value })} data-testid={`receiver-edit-secret-${i}`} />}
      </Field>
    )
  }
  const route = (key: 'groupBy' | 'groupWait' | 'groupInterval' | 'repeatInterval') => (
    <Field label={t(`alertReceivers.field.${key}`)} hint={key === 'groupBy' ? t('alertReceivers.groupByHint') : undefined} problem={problem(`route.${key}`)} announce className="min-w-0 flex-1">
      {(ids) => <TextField {...ids} size="small" readOnly={locked} value={form[key]} onChange={(e) => set({ [key]: e.target.value })} data-testid={`receiver-edit-${key}`} />}
    </Field>
  )

  return (
    <Dialog
      size="lg"
      body="scroll"
      title={t(row ? 'alertReceivers.editTitle' : 'alertReceivers.newTitle')}
      onClose={() => void close()}
      busy={busy === 'save'}
      closeOnOverlayClick={!dirty}
      testId="receiver-edit"
      footerStart={failed ? <SaveFailure text={failed} testId="receiver-edit-failed" />
        : refused ? <SaveFailure text={refusedText(t, refused)} testId="receiver-edit-refused" /> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={() => void close()} disabled={busy === 'save'} data-testid="receiver-edit-close">{t('common.close', { defaultValue: 'Close' })}</ActionButton>
          <ActionButton size="small" variant="brandSolid" loading={busy === 'save'} onClick={() => void save()} disabled={!canSave || stale || !!busy} data-testid="receiver-edit-save">{t('alertReceivers.save')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2 text-sm">
        {blocked && <p role="status" className="text-fg-warning-contrast" data-testid="receiver-edit-blocked">{whyText(t, blocked)}</p>}
        {stale && (
          <div className="flex flex-col gap-2 text-fg-critical-contrast" data-testid="receiver-edit-stale">
            <p>{refusedText(t, refused!)}</p>
            <div className="flex flex-wrap gap-2">
              <ActionButton size="small" loading={busy === 'read'} onClick={() => void readAgain(true)} disabled={!!busy} data-testid="receiver-edit-keep">{t('alertReceivers.readKeep')}</ActionButton>
              <ActionButton size="small" onClick={() => void readAgain(false)} disabled={!!busy} data-testid="receiver-edit-drop">{t('alertReceivers.readDrop')}</ActionButton>
            </div>
          </div>
        )}
        {note && <p role="status" data-testid="receiver-edit-note" className="text-fg-neutral">{t(`alertReceivers.note.${note}`, { name: `${address.namespace}/${address.name}` })}</p>}
        {clashed.length > 0 && <p role="status" data-testid="receiver-edit-clashed" className="text-fg-warning-contrast">{t('alertReceivers.clashed', { fields: clashed.map((c) => t(`alertReceivers.part.${c}`)).join(', ') })}</p>}
        {gone.length > 0 && <p role="status" data-testid="receiver-edit-lost" className="text-fg-critical-contrast">{t('alertReceivers.lost', { names: gone.join(', ') })}</p>}
        {unplaced.length > 0 && <p role="alert" className="text-fg-critical">{unplaced.map((p) => p.detail || p.code).join(' ')}</p>}
        {pinned && <p className="text-xs text-fg-neutral-muted" data-testid="receiver-edit-pinned">{t('alertReceivers.pinned', { name: `${pinned.namespace}/${pinned.name}` })}</p>}

        <div className="flex flex-wrap items-start gap-3">
          <Field label={t('alertReceivers.field.namespace')} problem={problem('namespace')} announce className="w-48">
            {(ids) => <TextField {...ids} size="small" readOnly={locked || !!row || !!pinned} value={form.namespace} onChange={(e) => set({ namespace: e.target.value })} data-testid="receiver-edit-namespace" />}
          </Field>
          <Field label={t('alertReceivers.field.object')} problem={problem('name')} announce className="min-w-0 flex-1">
            {(ids) => <TextField {...ids} size="small" readOnly={locked || !!row || !!pinned} value={form.name} onChange={(e) => set({ name: e.target.value })} data-testid="receiver-edit-object" />}
          </Field>
        </div>
        <p className="text-xs text-fg-neutral-muted" data-testid="receiver-edit-scope">{t(`alertReceivers.sees.${row?.scope ?? (strategy === 'OnNamespace' ? 'namespace' : strategy === 'None' ? 'all' : 'unknown')}`)}</p>
        <Field label={t('alertReceivers.field.labels')} hint={t(existing ? 'alertReceivers.labelsKept' : 'alertReceivers.labelsHint')} problem={problem('labels')} announce>
          {(ids) => <Textarea {...ids} size="small" mono rows={2} readOnly={locked} value={form.labels} onChange={(e) => set({ labels: e.target.value })} data-testid="receiver-edit-labels" />}
        </Field>

        {form.receivers.map((r, i) => (
          <Fieldset key={r.key} label={t('alertReceivers.receiver', { n: i + 1 })}>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-start gap-3">{input(i, 'name')}</div>
              <ChipGroup aria-label={t('alertReceivers.field.type')}>
                {RECEIVER_TYPES.map((type) => <Chip key={type} size="tiny" disabled={locked} selected={r.type === type} onClick={() => setReceiver(i, ofType(r, type))} data-testid={`receiver-edit-type-${type}-${i}`}>{type}</Chip>)}
              </ChipGroup>
              {r.type === 'email' ? (
                <>
                  <div className="flex flex-wrap items-start gap-3">{input(i, 'to')}{input(i, 'from')}</div>
                  <div className="flex flex-wrap items-start gap-3">{input(i, 'smarthost')}{input(i, 'username')}{hasSecret(r) && secret(i)}</div>
                </>
              ) : (
                <div className="flex flex-wrap items-start gap-3">{secret(i)}{r.type === 'slack' && input(i, 'channel')}</div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Checkbox checked={r.sendResolved} disabled={locked} onCheckedChange={(sendResolved) => setReceiver(i, { ...r, sendResolved })} label={t('alertReceivers.field.sendResolved')} data-testid={`receiver-edit-resolved-${i}`} />
                {form.receivers.length > 1 && <ActionButton size="small" disabled={locked} onClick={() => set({ receivers: form.receivers.filter((_, n) => n !== i), ...(form.receiver === r.key ? { receiver: '' } : {}) })} data-testid={`receiver-edit-remove-${i}`}>{t('alertReceivers.removeReceiver')}</ActionButton>}
              </div>
            </div>
          </Fieldset>
        ))}
        {form.receivers.length < MOST_RECEIVERS && <ActionButton size="small" className="self-start" disabled={locked} onClick={() => set({ receivers: [...form.receivers, emptyReceiver()] })} data-testid="receiver-edit-add">{t('alertReceivers.addReceiver')}</ActionButton>}

        <Fieldset label={t('alertReceivers.route')}>
          <div className="flex flex-col gap-2">
            {form.receivers.length > 1 && (
              <Fieldset label={t('alertReceivers.field.routeReceiver')} problem={problem('route.receiver')}>
                <ChipGroup>
                  {form.receivers.filter((r) => r.name.trim()).map((r) => <Chip key={r.key} size="tiny" disabled={locked} selected={form.receiver === r.key} onClick={() => set({ receiver: r.key })} data-testid={`receiver-edit-default-${r.name}`}>{r.name}</Chip>)}
                </ChipGroup>
              </Fieldset>
            )}
            {form.receivers.length === 1 && problem('route.receiver') && <p role="alert" className="text-fg-critical">{problem('route.receiver')}</p>}
            <div className="flex flex-wrap items-start gap-3">{route('groupBy')}</div>
            <div className="flex flex-wrap items-start gap-3">{route('groupWait')}{route('groupInterval')}{route('repeatInterval')}</div>
            {problem('route.matchers') && <p role="alert" className="text-fg-critical">{problem('route.matchers')}</p>}
            {form.matchers.map((m, i) => (
              <Fieldset key={i} label={t('alertReceivers.matcher', { n: i + 1 })} problem={problem(`route.matchers[${i}]`)}>
                <div className="flex flex-wrap items-center gap-2">
                  <TextField size="small" className="w-40" aria-label={t('alertReceivers.field.matcherName')} readOnly={locked} value={m.name} onChange={(e) => setMatcher(i, { name: e.target.value })} data-testid={`receiver-edit-matcher-name-${i}`} />
                  <ChipGroup aria-label={t('alertReceivers.field.matchType')}>
                    {MATCH_TYPES.map((type) => <Chip key={type} size="tiny" disabled={locked} selected={m.matchType === type} onClick={() => setMatcher(i, { matchType: type })} data-testid={`receiver-edit-match-${i}-${type}`}>{type}</Chip>)}
                  </ChipGroup>
                  <TextField size="small" className="w-56" aria-label={t('alertReceivers.field.matcherValue')} readOnly={locked} value={m.value} onChange={(e) => setMatcher(i, { value: e.target.value })} data-testid={`receiver-edit-matcher-value-${i}`} />
                  <ActionButton size="small" disabled={locked} onClick={() => set({ matchers: form.matchers.filter((_, n) => n !== i) })} data-testid={`receiver-edit-matcher-remove-${i}`}>{t('alertReceivers.removeMatcher')}</ActionButton>
                </div>
              </Fieldset>
            ))}
            {form.matchers.length < MOST_MATCHERS && <ActionButton size="small" className="self-start" disabled={locked} onClick={() => set({ matchers: [...form.matchers, { name: '', value: '', matchType: '=' }] })} data-testid="receiver-edit-matcher-add">{t('alertReceivers.addMatcher')}</ActionButton>}
            {strategy !== 'None' && form.matchers.some((m) => m.name.trim() === 'namespace') && (
              <p role="status" className="text-fg-warning-contrast" data-testid="receiver-edit-namespace-matcher">{t('alertReceivers.namespaceMatcher')}</p>
            )}
          </div>
        </Fieldset>
      </div>
    </Dialog>
  )
}
