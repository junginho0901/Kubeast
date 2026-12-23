import { useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

import { isImeKey } from '@/utils/ime'
import { inputClass, tagsOf } from './formText'

// The tags a field holds as one text of commas, as the chips they are: a word and Enter or a comma adds one, a chip's X removes it.
export default function TagInput({ value, onChange, ids, testId }: { value: string; onChange: (text: string) => void; ids?: { id: string; 'aria-describedby'?: string }; testId?: string }) {
  const { t } = useTranslation()
  const [word, setWord] = useState('')
  const tags = tagsOf(value)
  const add = (text: string) => {
    const next = [...new Set([...tags, ...tagsOf(text)])]
    setWord('')
    if (next.length !== tags.length) onChange(next.join(', '))
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // the Enter that ends a composition (Korean, Japanese, Chinese) is the IME's, not a tag's end
    if (isImeKey(e)) return
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      add(word)
    } else if (e.key === 'Backspace' && word === '' && tags.length > 0) {
      onChange(tags.slice(0, -1).join(', '))
    }
  }
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {tags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <li key={tag} className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-slate-700 pl-2 text-xs text-ink">
              {tag}
              <button type="button" className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400" aria-label={t('dashboards.edit.settings.removeTag', { tag })} onClick={() => onChange(tags.filter((x) => x !== tag).join(', '))}>
                <X aria-hidden className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input {...ids} type="text" value={word} onChange={(e) => setWord(e.target.value)} onKeyDown={onKey} onBlur={() => word.trim() && add(word)} placeholder={t('dashboards.edit.settings.addTag')} className={inputClass} data-testid={testId ? `${testId}-input` : undefined} />
    </div>
  )
}
