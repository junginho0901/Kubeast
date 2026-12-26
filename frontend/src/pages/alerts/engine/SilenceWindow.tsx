import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { parseMatcher } from '@/components/alertEngine/notifyModel'
import { SaveFailure } from '@/components/SaveFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import { TextField, Textarea } from '@/components/ui/TextField'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { alertEngineApi, alertEngineRecordApi } from '@/services/api/alertEngine'
import { announceCreated } from '@/services/createdNoticeStore'
import { failureText } from '@/utils/failureText'

const HOURS = [1, 4, 24, 72, 168]

// A new silence of one cluster. The cluster is the one the window was opened on and goes with the write.
// `exporterPod` is the alert's `pod` when it is the exporter's own.
export default function SilenceWindow({ cluster, initial = '', exporterPod, onClose }: { cluster: string; initial?: string; exporterPod?: string; onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const clusters = useKnownClusters()
  const [conditions, setConditions] = useState(initial)
  const [hours, setHours] = useState(4)
  const [comment, setComment] = useState('')
  // an Alertmanager contact point is handed every alert: no silence of the engine holds that back
  const status = useQuery({ queryKey: ['alert-engine', 'status'], queryFn: alertEngineApi.status, retry: false })
  const lines = conditions.split('\n').filter((l) => l.trim())
  const matchers = lines.map(parseMatcher)
  const bad = lines.find((_, i) => !matchers[i])
  const save = useMutation({
    mutationFn: () => alertEngineRecordApi.createSilence({ cluster_id: cluster, matchers: matchers.flatMap((m) => (m ? [m] : [])), duration_minutes: hours * 60, comment: comment.trim() }),
    onSuccess: (made) => {
      announceCreated(window.location.pathname, [{ kind: 'Silence', name: made.id }])
      onClose()
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['alert-engine'] }),
  })
  return (
    <Dialog
      title={t('alertEngine.silences.new')}
      subtitle={t('alertEngine.silences.windowAbout', { cluster: clusterLabel(clusters, cluster) })}
      size="md"
      onClose={onClose}
      busy={save.isPending}
      closeOnOverlayClick={false}
      testId="engine-silence-window"
      footerStart={save.error ? <SaveFailure text={failureText(save.error)} /> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={save.isPending}>{t('alertEngine.close')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" loading={save.isPending} disabled={!lines.length || !!bad || !comment.trim()} onClick={() => save.mutate()} data-testid="engine-silence-save">{t('alertEngine.save')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2 text-sm">
        {status.data?.alertmanager_contact && <p className="text-xs text-fg-neutral-muted" data-testid="engine-silence-alertmanager">{t('alertEngine.silences.alertmanagerStill')}</p>}
        <Field label={t('alertEngine.col.conditions')} hint={t('alertEngine.policy.matchersHint')} problem={bad ? t('alertEngine.policy.badMatcher', { line: bad }) : undefined}>
          {(ids) => <Textarea {...ids} size="small" mono rows={3} value={conditions} onChange={(e) => setConditions(e.target.value)} data-testid="engine-silence-conditions" />}
        </Field>
        {exporterPod && matchers.some((m) => m?.name === 'pod' && m.value === exporterPod) && (
          <p className="text-xs text-fg-warning-contrast" data-testid="engine-silence-exporter-pod">{t('alertInbox.silence.exporterPod')}</p>
        )}
        <Fieldset label={t('alertEngine.silences.duration')}>
          <ChipGroup selection="radio">
            {HOURS.map((h) => <Chip key={h} size="tiny" selected={hours === h} onClick={() => setHours(h)}>{t('alertEngine.silences.hours', { count: h })}</Chip>)}
          </ChipGroup>
        </Fieldset>
        <Field label={t('alertEngine.silences.comment')}>
          {(ids) => <TextField {...ids} size="small" maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} data-testid="engine-silence-comment" />}
        </Field>
      </div>
    </Dialog>
  )
}
