import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { FieldSelect, Segmented, Toggle } from './edit/controls'
import { Field } from './edit/fields'
import { inputClass, problemOf } from './edit/formText'
import KindOptionControls from './edit/panel/KindOptionControls'
import { readPresets } from './edit/panelClip'
import UnitPicker from './edit/unit/UnitPicker'
import type { Panel } from './model'
import { patchWithPreset, presetsFor, quickEditApply, quickEditChanged, quickEditForm, quickEditOptionDefs, quickEditProblems, type QuickPatch, type QuickSave } from './quickEdit'
import { personStorage } from '@/services/personStorage'

interface Props {
  panel: Panel
  title: string
  // what the person had typed before the dashboard was read again at a newer version
  initial?: QuickPatch
  // the fields the newer panel changed too, which keep the other person's value and are said here
  clashed?: string[]
  // the panel as the fields would draw it (the view draws that one panel again, no new read), or null once they are not valid or the window is closed
  onPreview: (panel: Panel | null) => void
  // writes the panel into the dashboard through the dashboard's own save
  onSave: (panel: Panel) => Promise<QuickSave>
  // reads the dashboard again at its newer version; with a patch the window comes back with it laid over the newer panel, with none it is dropped
  onReadAgain: (patch: QuickPatch | null) => void
  onClose: () => void
}

// The view's quick edit of one panel: unit, range, thresholds, legend, tooltip and a saved look, judged by the panel editor's rule and its controls, saved as the panel editor saves.
export default function QuickEditDialog({ panel, title, initial, clashed, onPreview, onSave, onReadAgain, onClose }: Props) {
  const { t } = useTranslation()
  const [patch, setPatch] = useState<QuickPatch>(initial ?? {})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const form = useMemo(() => quickEditForm(panel, patch), [panel, patch])
  const problems = useMemo(() => quickEditProblems(panel, patch), [panel, patch])
  const next = useMemo(() => quickEditApply(panel, patch), [panel, patch])
  const changed = quickEditChanged(panel, patch)
  const presets = useMemo(() => presetsFor(panel, readPresets(personStorage)), [panel])
  const defs = useMemo(() => quickEditOptionDefs(panel.kind), [panel.kind])
  const p = (field: string) => problemOf(t, problems, field)
  const update = (change: QuickPatch) => setPatch((cur) => ({ ...cur, ...change }))
  useEffect(() => { onPreview(problems.length === 0 && changed ? next : null) }, [problems, changed, next, onPreview])
  useEffect(() => () => onPreview(null), [onPreview])
  const save = async () => {
    setBusy(true)
    const out = await onSave(next)
    setBusy(false)
    if (out.kind === 'saved') onClose()
    else if (out.kind === 'conflict') setConflict(out.reason)
    else setFailed(out.reason)
  }
  return (
    <ModalFrame
      size="sm"
      title={t('dashboards.quick.edit.title', { title })}
      onClose={onClose}
      busy={busy}
      testId="quick-edit-dialog"
      footerStart={failed ? <span role="alert" className="text-notice-text-failed">{t('dashboards.edit.saveFailed', { reason: failed })}</span> : undefined}
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose} disabled={busy}>{t('common.cancel', { defaultValue: 'Cancel' })}</button>
          <button type="button" className={modalButton.primary} onClick={() => void save()} disabled={busy || !!conflict || problems.length > 0 || !changed} data-testid="quick-edit-save">{busy ? t('dashboards.edit.saving') : t('dashboards.edit.save')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs text-slate-400">{t('dashboards.quick.edit.hint')}</p>
        {conflict && (
          <div role="alert" className="flex flex-col gap-2 text-xs" data-testid="quick-edit-conflict">
            <p className="text-notice-text-failed">{t('dashboards.edit.conflict', { reason: conflict })}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-secondary" onClick={() => onReadAgain(patch)} data-testid="quick-edit-read-keep">{t('dashboards.quick.edit.readKeep')}</button>
              <button type="button" className="btn btn-secondary" onClick={() => onReadAgain(null)} data-testid="quick-edit-read-drop">{t('dashboards.quick.edit.readDrop')}</button>
            </div>
          </div>
        )}
        {clashed && clashed.length > 0 && (
          <p role="status" className="text-xs text-notice-text-warning" data-testid="quick-edit-clashed">{t('dashboards.quick.edit.clashed', { names: clashed.join(', ') })}</p>
        )}
        {presets.length === 0 && <p className="text-xs text-slate-400" data-testid="quick-edit-presets-empty">{t('dashboards.quick.edit.noPresets')}</p>}
        {presets.length > 0 && (
          <Field label={t('dashboards.quick.edit.preset')} hint={t('dashboards.quick.edit.presetHint')}>
            {(ids) => (
              <FieldSelect
                ids={ids}
                value=""
                onChange={(name) => { const hit = presets.find((x) => x.name === name); if (hit) setPatch((cur) => ({ ...cur, ...patchWithPreset(panel, cur, hit.style) })) }}
                options={presets.map((x) => ({ value: x.name, label: x.name }))}
                placeholder={t('dashboards.quick.edit.presetPick')}
                testId="quick-edit-preset"
              />
            )}
          </Field>
        )}
        <Field label={t('dashboards.edit.panel.unit')}>
          {() => <UnitPicker value={form.unit} onChange={(unit) => update({ unit })} auto={null} testId="quick-edit-unit" />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('dashboards.edit.panel.min')} problem={p('min')}>
            {(ids) => <input {...ids} type="text" inputMode="decimal" value={form.min} placeholder={t('dashboards.edit.wb.auto')} onChange={(e) => update({ min: e.target.value })} className={inputClass} data-testid="quick-edit-min" />}
          </Field>
          <Field label={t('dashboards.edit.panel.max')} problem={p('max')}>
            {(ids) => <input {...ids} type="text" inputMode="decimal" value={form.max} placeholder={t('dashboards.edit.wb.auto')} onChange={(e) => update({ max: e.target.value })} className={inputClass} data-testid="quick-edit-max" />}
          </Field>
        </div>
        <Toggle on={form.thresholds} onChange={(on) => update({ thresholds: on })} testId="quick-edit-thresholds">{t('dashboards.edit.panel.useThresholds')}</Toggle>
        {form.thresholds && (
          <div className="flex flex-col gap-2" data-testid="quick-edit-steps">
            <Segmented
              label={t('dashboards.edit.panel.thresholdsMode')}
              value={form.thresholdsMode}
              onChange={(m) => update({ thresholdsMode: m })}
              options={[{ value: 'absolute', label: t('dashboards.edit.panel.absolute') }, { value: 'percentage', label: t('dashboards.edit.panel.percentage') }]}
            />
            {form.steps.map((s, i) => i > 0 && (
              <Field key={i} label={t('dashboards.edit.panel.stepValue', { n: i })} problem={p(`steps.${i}.value`)}>
                {(ids) => <input {...ids} type="text" inputMode="decimal" value={s.value} onChange={(e) => update({ steps: form.steps.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} className={inputClass} data-testid={`quick-edit-step-${i}`} />}
              </Field>
            ))}
          </div>
        )}
        {defs.length > 0 && (
          <div data-testid="quick-edit-options">
            <KindOptionControls form={form} defs={defs} update={update} />
          </div>
        )}
      </div>
    </ModalFrame>
  )
}
