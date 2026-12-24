import { useState, useId } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Toggle } from './controls'
import type { Use } from './variableImpact'

// What a rename or a removal reaches: each place that reads the variable, listed. For a rename the places that are only
// text can be left out of the rewrite; a repeat or a show rule names the variable and is always rewritten (the service
// refuses a save that names a variable no longer there); a linked library panel's text is changed in the library. A
// removal rewrites nothing: it says what will read a name that no longer exists, and that a repeat or a show rule
// naming it keeps the save from going through.
export default function VariableImpactDialog({ mode, name, to, uses, onConfirm, onClose }: { mode: 'rename' | 'remove'; name: string; to?: string; uses: Use[]; onConfirm: (chosen: ReadonlySet<string>) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(uses.filter((u) => u.mode === 'tick').map((u) => u.id)))
  const questionId = useId()
  const toggle = (id: string) => setChosen((c) => {
    const next = new Set(c)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const rename = mode === 'rename'
  const blocking = uses.some((u) => u.mode === 'required')
  const rewritten = uses.filter((u) => u.mode === 'required' || chosen.has(u.id)).length
  const word = (u: Use) => t(`dashboards.edit.variables.impact.where.${u.key}`, u.params)
  return (
    <Dialog
      size="md"
      body="scroll"
      alert={!rename}
      describedBy={rename ? undefined : questionId}
      title={rename ? t('dashboards.edit.variables.impact.renameTitle', { name, to }) : t('dashboards.edit.variables.impact.removeTitle', { name })}
      onClose={onClose}
      testId="variable-impact"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} data-testid="variable-impact-cancel">{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton size="small" variant={rename ? 'brandSolid' : 'criticalSolid'} onClick={() => onConfirm(rename ? chosen : new Set())} data-testid="variable-impact-confirm">
            {rename ? t('dashboards.edit.variables.impact.rename', { count: rewritten }) : t('dashboards.edit.variables.impact.remove')}
          </ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2">
        <p id={questionId} className="text-sm text-fg-neutral">{rename ? t('dashboards.edit.variables.impact.renameBody', { count: uses.length, name }) : t('dashboards.edit.variables.impact.removeBody', { count: uses.length, name })}</p>
        {blocking && <p className="text-xs text-fg-warning-contrast" data-testid="variable-impact-blocking">{rename ? t('dashboards.edit.variables.impact.requiredRename') : t('dashboards.edit.variables.impact.requiredRemove')}</p>}
        <ul className="flex flex-col gap-1.5" data-testid="variable-impact-list">
          {uses.map((u) => (
            <li key={u.id} className="flex items-center gap-2 text-sm text-fg-neutral" data-use-mode={u.mode}>
              {rename && u.mode !== 'library' && <Toggle on={u.mode === 'required' || chosen.has(u.id)} disabled={u.mode === 'required'} onChange={() => toggle(u.id)} testId="variable-impact-use"><span className="sr-only">{word(u)}</span></Toggle>}
              <span>{word(u)}</span>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}
