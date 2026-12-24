import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { ResultSection } from '@/components/ui/ResultSection'
import { Card } from '@/components/ui/Card'
import { TextField } from '@/components/ui/TextField'
import { deletePreset, PRESET_NAME_MAX, readPresets, savePreset, type PanelStyle, type StylePreset } from './panelClip'
import { personStorage } from '@/services/personStorage'

// The named looks of this browser: the panel's own look saved under a name, and each saved one written over the panel.
// Presets live in the browser (localStorage) and are not part of any dashboard.
export default function StylePresets({ panelTitle, style, onApply, onClose }: { panelTitle: string; style: PanelStyle; onApply: (style: PanelStyle) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [presets, setPresets] = useState<StylePreset[]>(() => readPresets(personStorage))
  const [name, setName] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const save = () => {
    const out = savePreset(personStorage, name, style)
    if (out.ok) {
      setPresets(out.presets)
      setName('')
      setProblem(null)
    } else setProblem(t(`dashboards.edit.styles.refused.${out.why}`))
  }
  return (
    <Dialog
      size="sm"
      title={t('dashboards.edit.styles.title', { title: panelTitle })}
      onClose={onClose}
      testId="style-presets"
      footer={<ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>}
    >
      <div className="flex flex-col gap-4">
        <Field label={t('dashboards.edit.styles.saveAs')} hint={t('dashboards.edit.styles.hint')} problem={problem ?? undefined} announce>
          {(ids) => (
            <div className="flex items-center gap-2">
              <TextField {...ids} value={name} maxLength={PRESET_NAME_MAX} onChange={(e) => setName(e.target.value)} className="w-full min-w-0" data-testid="style-preset-name" />
              <ActionButton onClick={save} data-testid="style-preset-save">{t('dashboards.edit.styles.save')}</ActionButton>
            </div>
          )}
        </Field>
        {presets.length === 0
          ? <ResultSection size="small" title={t('dashboards.edit.styles.none')} data-testid="style-presets-empty" />
          : (
            <ul className="flex flex-col gap-1" data-testid="style-presets-list">
              {presets.map((p) => (
                <Card as="li" key={p.name} padding="sm" className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm text-fg-neutral">{p.name}<span className="ml-2 text-xs text-fg-neutral-muted">{p.style.kind}</span></span>
                  <span className="flex shrink-0 gap-2">
                    <ActionButton size="xsmall" onClick={() => { onApply(p.style); onClose() }} data-testid="style-preset-apply">{t('dashboards.edit.styles.apply')}</ActionButton>
                    <ActionButton size="xsmall" variant="criticalWeak" onClick={() => setPresets(deletePreset(personStorage, p.name))} data-testid="style-preset-delete">{t('dashboards.edit.styles.delete')}</ActionButton>
                  </span>
                </Card>
              ))}
            </ul>
          )}
      </div>
    </Dialog>
  )
}
