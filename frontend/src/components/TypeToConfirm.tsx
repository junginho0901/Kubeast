import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

// "Type the name to confirm" field for deletes that are hard to undo.
export function TypeToConfirm({ expected, value, onChange }: { expected: string; value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation()
  return (
    <div className="mt-4">
      <label className="block text-xs font-semibold text-slate-400 mb-1" htmlFor="type-to-confirm">
        {t('common.typeToConfirm', { defaultValue: 'Type the name to confirm' })}
      </label>
      <p className="mb-2 font-mono text-sm text-ink break-all">{expected}</p>
      <input
        id="type-to-confirm"
        data-testid="type-to-confirm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder={expected}
        className="field w-full h-9 font-mono"
      />
    </div>
  )
}

export function WarningBox({ children, tone }: { children: ReactNode; tone?: 'caution' }) {
  return <p className={`callout ${tone === 'caution' ? 'callout-warning' : 'callout-critical'} mt-3 block [overflow-wrap:anywhere] whitespace-pre-line`}>{children}</p>
}
