import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { parseChip } from './flowFilter'
import { isImeKey } from '@/utils/ime'

// Chips above the traffic view that narrow the lines already read (flowFilter.ts for the syntax). Enter adds the
// text as a chip, Backspace in the empty box takes the last one off; the chips live in the address.

export function FlowFilterBar({ chips, setChips }: { chips: string[]; setChips: (next: string[]) => void }) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState('')
  const add = () => {
    const c = parseChip(draft)
    if (!c) return
    if (!chips.includes(c.text)) setChips([...chips, c.text])
    setDraft('')
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-hairline bg-slate-800 px-3 py-1.5 text-xs" data-testid="flow-filter">
      <span className="text-slate-400">{t('resourceGraph.flowFilter.label', 'Filter lines')}</span>
      {chips.map((c) => (
        <span key={c} className="inline-flex items-center gap-1 rounded-full bg-slate-700 px-2.5 py-1 font-mono text-ink" data-testid="flow-filter-chip">
          {c}
          <button type="button" onClick={() => setChips(chips.filter((x) => x !== c))} className="btn-icon h-7 w-7 hit-area-40" aria-label={t('resourceGraph.flowFilter.remove', { defaultValue: 'Remove {{chip}}', chip: c })}>
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (isImeKey(e)) return
          if (e.key === 'Enter') {
            e.preventDefault()
            add()
          } else if (e.key === 'Backspace' && draft === '' && chips.length > 0) {
            setChips(chips.slice(0, -1))
          }
        }}
        placeholder={t('resourceGraph.flowFilter.placeholder', 'ns/name, ns/, 10.0.0.1, label:app=web, !from:ns/name')}
        aria-label={t('resourceGraph.flowFilter.input', 'Add a line filter')}
        className="field min-w-[220px] flex-1 max-w-md h-7"
        data-testid="flow-filter-input"
      />
    </div>
  )
}
