import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { CONTACT_KINDS, contactFieldsOf, contactFormOf, type ContactForm } from '@/components/alertEngine/notifyModel'
import { SaveFailure } from '@/components/SaveFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { alertNotifyApi, type ContactPoint } from '@/services/api/alertEngine'
import { changedByOther } from '@/components/alertEngine/model'
import { failureText } from '@/utils/failureText'

export default function ContactPointWindow({ point, secretNames, onClose }: { point?: ContactPoint; secretNames: string[]; onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const clusters = useClusterList()
  const [form, setForm] = useState<ContactForm>(() => ({ ...contactFormOf(point), secretName: point?.secret_name ?? secretNames[0] ?? '' }))
  const set = (patch: Partial<ContactForm>) => setForm((f) => ({ ...f, ...patch }))
  const save = useMutation({
    mutationFn: () => (point ? alertNotifyApi.updateContactPoint(point.id, point.version, contactFieldsOf(form)) : alertNotifyApi.createContactPoint(contactFieldsOf(form))),
    onSuccess: onClose,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['alert-engine'] }),
  })
  const complete = !!form.name.trim() && !!form.secretName && (form.allClusters || form.clusters.length > 0)
    && (form.kind !== 'telegram' || !!form.chatId.trim()) && (form.kind !== 'email' || (!!form.from.trim() && !!form.to.trim()))

  const input = (key: 'name' | 'chatId' | 'from' | 'to', label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(ids) => <TextField {...ids} size="small" value={form[key]} onChange={(e) => set({ [key]: e.target.value })} data-testid={`engine-contact-${key}`} />}
    </Field>
  )

  return (
    <Dialog
      title={point ? t('alertEngine.contacts.windowTitle') : t('alertEngine.contacts.new')}
      size="md"
      body="scroll"
      onClose={onClose}
      busy={save.isPending}
      closeOnOverlayClick={false}
      testId="engine-contact-window"
      footerStart={save.error ? <SaveFailure text={changedByOther(save.error) ? `${failureText(save.error)}. ${t('alertEngine.edit.changed')}` : failureText(save.error)} /> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={save.isPending}>{t('alertEngine.close')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" loading={save.isPending} disabled={!complete} onClick={() => save.mutate()} data-testid="engine-contact-save">{t('alertEngine.save')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2 text-sm">
        {input('name', t('alertEngine.col.name'))}
        {/* another kind is another destination: it is made anew */}
        <Select size="small" label={t('alertEngine.col.kind')} value={form.kind} disabled={!!point} onChange={(kind) => set({ kind })} options={CONTACT_KINDS.map((k) => ({ value: k, label: k }))} />
        <Select size="small" label={t('alertEngine.col.secret')} value={form.secretName} onChange={(secretName) => set({ secretName })} options={secretNames.map((n) => ({ value: n, label: n }))} />
        <p className="text-xs text-fg-neutral-muted">{t('alertEngine.contacts.secretHint')}</p>
        {form.kind === 'telegram' && input('chatId', 'chatId')}
        {form.kind === 'email' && input('from', t('alertEngine.contacts.from'))}
        {form.kind === 'email' && input('to', t('alertEngine.contacts.to'), t('alertEngine.event.listHint'))}
        {form.kind === 'pagerduty' && (
          <Select size="small" label="severity" value={form.severity} onChange={(severity) => set({ severity })}
            options={['', 'info', 'warning', 'error', 'critical'].map((v) => ({ value: v, label: v || t('alertEngine.contacts.fromAlert') }))} />
        )}
        <Checkbox checked={form.allClusters} onCheckedChange={(allClusters) => set({ allClusters })} label={t('alertEngine.contacts.allClusters')} />
        {!form.allClusters && (
          <Fieldset label={t('alertEngine.col.clusters')}>
            <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
              {(clusters.data ?? []).map((c) => (
                <Checkbox key={c.id} checked={form.clusters.includes(c.id)} onCheckedChange={(on) => set({ clusters: on ? [...form.clusters, c.id] : form.clusters.filter((id) => id !== c.id) })} label={c.display_name || c.id} />
              ))}
            </div>
          </Fieldset>
        )}
        <Checkbox checked={form.watchdog} onCheckedChange={(watchdog) => set({ watchdog })} label={t('alertEngine.contacts.watchdog')} />
      </div>
    </Dialog>
  )
}
