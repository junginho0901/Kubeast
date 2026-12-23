import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { inputClass } from './formText'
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
    <ModalFrame
      size="sm"
      title={t('dashboards.edit.styles.title', { title: panelTitle })}
      onClose={onClose}
      testId="style-presets"
      footer={<button type="button" className={modalButton.cancel} onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</button>}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="style-preset-name" className="text-xs font-medium text-ink">{t('dashboards.edit.styles.saveAs')}</label>
          <div className="flex items-center gap-2">
            <input id="style-preset-name" type="text" value={name} maxLength={PRESET_NAME_MAX} onChange={(e) => setName(e.target.value)} className={inputClass} data-testid="style-preset-name" />
            <button type="button" className="btn btn-secondary" onClick={save} data-testid="style-preset-save">{t('dashboards.edit.styles.save')}</button>
          </div>
          <p className="text-xs text-slate-400">{t('dashboards.edit.styles.hint')}</p>
          {problem && <p role="alert" className="text-xs text-notice-text-failed">{problem}</p>}
        </div>
        {presets.length === 0
          ? <p className="text-xs text-slate-400" data-testid="style-presets-empty">{t('dashboards.edit.styles.none')}</p>
          : (
            <ul className="flex flex-col gap-1" data-testid="style-presets-list">
              {presets.map((p) => (
                <li key={p.name} className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-slate-800 px-3 py-1.5">
                  <span className="truncate text-sm text-ink">{p.name}<span className="ml-2 text-xs text-slate-400">{p.style.kind}</span></span>
                  <span className="flex shrink-0 gap-2">
                    <button type="button" className="btn-row" onClick={() => { onApply(p.style); onClose() }} data-testid="style-preset-apply">{t('dashboards.edit.styles.apply')}</button>
                    <button type="button" className="btn-row-danger" onClick={() => setPresets(deletePreset(personStorage, p.name))} data-testid="style-preset-delete">{t('dashboards.edit.styles.delete')}</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
      </div>
    </ModalFrame>
  )
}
