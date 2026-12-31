import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Fieldset } from '@/components/ui/Field'
import { SearchInput } from '@/components/ui/SearchInput'
import Select from '@/components/ui/Select'
import { isImeKey } from '@/utils/ime'
import { dashboardsApi } from './api'
import { Segmented } from './edit/controls'
import { EVERYONE, grantsApi, type PrincipalKind } from './folders'
import { errorText } from './variableState'

export interface Picked {
  kind: PrincipalKind
  principal: string
  name: string
  level: string
}

/** A person, a team or (for a folder's list) everyone, and a level: who is added. People are searched when asked (Enter or the button), never while typing. */
export default function PrincipalPicker({ levels, everyone = false, busy, onAdd }: {
  levels: readonly string[]
  everyone?: boolean
  busy: boolean
  // true: it was written, and the pick is cleared
  onAdd: (pick: Picked) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const [kind, setKind] = useState<PrincipalKind>('user')
  const [text, setText] = useState('')
  const [asked, setAsked] = useState('')
  const [chosen, setChosen] = useState<{ principal: string; name: string } | null>(null)
  const [level, setLevel] = useState(levels[0])
  const people = useQuery({ queryKey: ['dashboards', 'people', asked], queryFn: ({ signal }) => grantsApi.people(asked, signal), enabled: kind === 'user' && asked.length >= 2, retry: false })
  const teams = useQuery({ queryKey: ['dashboards', 'teams', kind === 'team' ? asked : ''], queryFn: () => dashboardsApi.teams(kind === 'team' ? asked : ''), enabled: kind === 'team', retry: false })
  const found = kind === 'user'
    ? (people.data ?? []).map((p) => ({ principal: p.id, name: p.name || p.email, detail: p.email }))
    : (teams.data?.teams ?? []).map((x) => ({ principal: String(x.id), name: x.name, detail: '' }))
  const search = kind === 'user' ? people : teams
  // "manage" is never everyone's
  const offered = levels.filter((l) => kind !== 'everyone' || l !== 'manage')
  const picked = kind === 'everyone' ? { principal: EVERYONE, name: t('dashboards.permissions.everyone') } : chosen
  const chooseKind = (k: string) => {
    setKind(k as PrincipalKind)
    setChosen(null)
    setText('')
    setAsked('')
    if (k === 'everyone' && level === 'manage') setLevel(levels[0])
  }
  // the same words again (a search that failed) are read again: the query key alone would not ask
  const find = () => {
    const words = text.trim()
    setChosen(null)
    if (words === asked && (kind === 'team' || words.length >= 2)) void search.refetch()
    else setAsked(words)
  }
  const send = async () => {
    if (picked && (await onAdd({ kind, ...picked, level }))) chooseKind('user')
  }
  return (
    <Fieldset label={t('dashboards.permissions.add')} data-testid="principal-picker">
      <div className="flex flex-col gap-2">
        <Segmented
          label={t('dashboards.permissions.kind')}
          value={kind}
          onChange={chooseKind}
          options={[
            { value: 'user', label: t('dashboards.permissions.person'), testId: 'principal-kind-user' },
            { value: 'team', label: t('dashboards.permissions.team'), testId: 'principal-kind-team' },
            ...(everyone ? [{ value: 'everyone', label: t('dashboards.permissions.everyone'), testId: 'principal-kind-everyone' }] : []),
          ]}
        />
        {kind !== 'everyone' && (
          <>
            <div className="flex items-center gap-2">
              <SearchInput
                size="small"
                className="min-w-0 flex-1"
                value={text}
                maxLength={100}
                placeholder={t(kind === 'user' ? 'dashboards.permissions.searchPeople' : 'dashboards.permissions.searchTeams')}
                aria-label={t(kind === 'user' ? 'dashboards.permissions.searchPeople' : 'dashboards.permissions.searchTeams')}
                onValueChange={setText}
                onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); find() } }}
                data-testid="principal-search"
              />
              <ActionButton size="small" onClick={find} data-testid="principal-search-go">{t('dashboards.permissions.search')}</ActionButton>
            </div>
            {search.isError && <p role="alert" className="text-xs text-fg-critical" data-testid="principal-search-failed">{t('dashboards.permissions.searchFailed', { reason: errorText(search.error) })}</p>}
            {kind === 'user' && asked.length === 1 && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.searchShort')}</p>}
            {search.data !== undefined && found.length === 0 && (kind === 'team' || asked.length >= 2) && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="principal-none">{t('dashboards.permissions.noneFound')}</p>}
            {found.length > 0 && (
              <div className="flex max-h-40 flex-col items-start gap-1 overflow-y-auto" role="group" aria-label={t('dashboards.permissions.found')}>
                {found.map((f) => (
                  <ActionButton key={f.principal} size="xsmall" pressed={chosen?.principal === f.principal} onClick={() => setChosen({ principal: f.principal, name: f.name })} data-testid={`principal-found-${f.principal}`}>
                    {f.detail && f.detail !== f.name ? `${f.name} (${f.detail})` : f.name}
                  </ActionButton>
                ))}
              </div>
            )}
          </>
        )}
        <div className="flex items-center gap-2">
          <Select size="small" ariaLabel={t('dashboards.permissions.level')} value={level} onChange={setLevel} options={offered.map((l) => ({ value: l, label: t(`dashboards.permissions.levels.${l}`) }))} testId="principal-level" />
          <ActionButton size="small" variant="brandSolid" disabled={!picked || busy} loading={busy} onClick={() => void send()} data-testid="principal-add">{t('dashboards.permissions.addButton')}</ActionButton>
        </div>
      </div>
    </Fieldset>
  )
}
