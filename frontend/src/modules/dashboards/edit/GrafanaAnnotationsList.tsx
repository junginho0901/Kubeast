import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { IconButton } from '@/components/ui/IconButton'
import { Plus, Trash2 } from '@/components/ui/icons'
import { TextField, Textarea } from '@/components/ui/TextField'
import { editAnnotation, isBuiltInAnnotation, isGrafanaOwn, newAnnotation } from '../grafanaAnnotations'
import type { Annotation } from '../model'
import { FieldSelect, Toggle } from './controls'
import { Field } from './fields'
import { colourChoices } from './panel/colourChoices'

// The product names of the stores, as they are written in every language.
const STORE_NAMES = [{ value: 'prometheus', label: 'Prometheus' }, { value: 'loki', label: 'Loki' }, { value: 'victorialogs', label: 'VictoriaLogs' }]

/**
 * The annotations the dashboard keeps from Grafana (spec.annotations), edited: name, store, expression, colour and
 * whether it starts on. Grafana's built-in one stays as it is and is not listed; every other key of an entry stays too.
 */
export default function GrafanaAnnotationsList({ list, onChange, problem }: { list: Annotation[]; onChange: (list: Annotation[]) => void; problem?: string }) {
  const { t } = useTranslation()
  const set = (at: number, change: Parameters<typeof editAnnotation>[1]) => onChange(list.map((a, i) => (i === at ? editAnnotation(a, change) : a)))
  return (
    <div className="flex flex-col gap-2" data-testid="settings-grafana-annotations">
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.grafanaAnnotations.settingsHint')}</p>
      {list.map((a, i) => (isBuiltInAnnotation(a.ext) ? null : (
        <Box key={i} padding="sm" className="flex flex-col gap-2" data-testid="settings-grafana-annotation">
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            <Field label={t('dashboards.grafanaAnnotations.name')} problem={a.name.trim() ? undefined : problem}>
              {(ids) => <TextField {...ids} value={a.name} maxLength={200} onChange={(e) => set(i, { name: e.target.value })} className="w-full min-w-0" />}
            </Field>
            <Field label={t('dashboards.grafanaAnnotations.store')}>
              {(ids) => <FieldSelect ids={ids} value={isGrafanaOwn(a) ? '' : a.store ?? ''} onChange={(v) => set(i, { store: v })} options={isGrafanaOwn(a) ? [{ value: '', label: t('dashboards.grafanaAnnotations.grafanaOwn') }, ...STORE_NAMES] : STORE_NAMES} />}
            </Field>
            <Field label={t('dashboards.grafanaAnnotations.colour')}>
              {(ids) => <FieldSelect ids={ids} value={a.color || 'state-info'} onChange={(v) => set(i, { color: v })} options={colourChoices(t, a.color)} />}
            </Field>
          </div>
          <Field label={t('dashboards.grafanaAnnotations.expr')}>
            {(ids) => <Textarea mono {...ids} rows={2} value={a.expr ?? ''} onChange={(e) => set(i, { expr: e.target.value })} className="w-full min-w-0" spellCheck={false} />}
          </Field>
          <div className="flex items-center justify-between gap-2">
            <Toggle on={a.enable} onChange={(on) => set(i, { enable: on })}>{t('dashboards.grafanaAnnotations.startsOn')}</Toggle>
            <IconButton icon={<Trash2 aria-hidden className="h-4 w-4" />} aria-label={t('dashboards.grafanaAnnotations.remove', { name: a.name, interpolation: { escapeValue: false } })} onClick={() => onChange(list.filter((_, j) => j !== i))} />
          </div>
        </Box>
      )))}
      <div>
        <ActionButton prefixIcon={<Plus aria-hidden className="h-4 w-4" />} onClick={() => onChange([...list, newAnnotation(t('dashboards.grafanaAnnotations.newName'))])} data-testid="settings-grafana-annotation-add">
          {t('dashboards.grafanaAnnotations.add')}
        </ActionButton>
      </div>
    </div>
  )
}
