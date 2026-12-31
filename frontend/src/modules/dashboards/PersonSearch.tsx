import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { isImeKey } from '@/utils/ime'
import { grantsApi, type Person } from './folders'
import { errorText } from './variableState'

/** Finds one person by name or email, asked on Enter or the button, never while typing. */
export default function PersonSearch({ label, chosen, onChoose }: { label: string; chosen: Person | null; onChoose: (p: Person | null) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [asked, setAsked] = useState('')
  const people = useQuery({ queryKey: ['dashboards', 'people', asked], queryFn: ({ signal }) => grantsApi.people(asked, signal), enabled: asked.length >= 2, retry: false })
  const found = people.data ?? []
  const find = () => {
    const words = text.trim()
    onChoose(null)
    if (words === asked && words.length >= 2) void people.refetch()
    else setAsked(words)
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SearchInput
          size="small"
          className="min-w-0 flex-1"
          value={text}
          maxLength={100}
          placeholder={t('dashboards.permissions.searchPeople')}
          aria-label={label}
          onValueChange={setText}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); find() } }}
          data-testid="person-search"
        />
        <ActionButton size="small" onClick={find} data-testid="person-search-go">{t('dashboards.permissions.search')}</ActionButton>
      </div>
      {people.isError && <p role="alert" className="text-xs text-fg-critical">{t('dashboards.permissions.searchFailed', { reason: errorText(people.error) })}</p>}
      {asked.length === 1 && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.searchShort')}</p>}
      {people.data !== undefined && found.length === 0 && asked.length >= 2 && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.noneFound')}</p>}
      {found.length > 0 && (
        <div className="flex max-h-40 flex-col items-start gap-1 overflow-y-auto" role="group" aria-label={t('dashboards.permissions.found')}>
          {found.map((p) => (
            <ActionButton key={p.id} size="xsmall" pressed={chosen?.id === p.id} onClick={() => onChoose(p)} data-testid={`person-found-${p.id}`}>
              {p.email && p.email !== p.name ? `${p.name || p.email} (${p.email})` : p.name || p.email}
            </ActionButton>
          ))}
        </div>
      )}
    </div>
  )
}
