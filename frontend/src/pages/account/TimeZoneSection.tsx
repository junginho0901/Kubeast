import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock } from 'lucide-react'
import SuggestInput from '@/components/SuggestInput'
import { knownZone, setTimeZone, timeZoneKept, useTimeZone } from '@/utils/timeZonePref'
import { isImeKey } from '@/utils/ime'

// The viewer's own time zone for dashboards that set none: the browser's, UTC, or a region name. Kept in this browser.
export default function TimeZoneSection() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const mine = useTimeZone()
  const [typed, setTyped] = useState('')
  const regions = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []
  const choice = mine === '' ? 'browser' : mine === 'UTC' ? 'UTC' : 'region'
  const take = () => {
    if (knownZone(typed.trim())) { setTimeZone(typed.trim()); setTyped('') }
  }
  const options: Array<{ value: string; label: string }> = [
    { value: 'browser', label: tr('dashboards.view.zoneBrowser', 'Browser time') },
    { value: 'UTC', label: 'UTC' },
  ]
  return (
    <div className="card" data-testid="account-time-zone">
      <div className="mb-4 flex items-center gap-3">
        <div className="rounded-lg bg-slate-700/60 p-2"><Clock className="h-6 w-6 text-slate-300" /></div>
        <div>
          <h2 className="text-lg font-semibold text-ink">{tr('account.timeZone.title', 'Time zone')}</h2>
          <p className="text-sm text-slate-400">{tr('account.timeZone.hint', 'Dashboards that set no time zone of their own open in this one. Kept in this browser.')}</p>
        </div>
      </div>
      <div role="radiogroup" aria-label={tr('account.timeZone.title', 'Time zone')} className="inline-flex gap-1 rounded-lg border border-slate-700 bg-slate-900/40 p-1">
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={choice === o.value} data-testid={`time-zone-${o.value}`} onClick={() => setTimeZone(o.value === 'browser' ? '' : o.value)}
            className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${choice === o.value ? 'bg-primary-600 text-white' : 'text-slate-300 hover:bg-slate-700/50 hover:text-ink'}`}>
            {o.label}
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <SuggestInput
          value={typed}
          onChange={setTyped}
          suggestions={regions}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) take() }}
          placeholder={choice === 'region' ? mine : 'Asia/Seoul'}
          aria-label={tr('account.timeZone.title', 'Time zone')}
          className="h-9 w-64 rounded-lg border border-control bg-slate-900 px-3 text-sm text-ink"
          data-testid="time-zone-input"
        />
        <button type="button" className="btn btn-secondary" disabled={!knownZone(typed.trim())} onClick={take} data-testid="time-zone-save">{t('common.save', 'Save')}</button>
      </div>
      {choice === 'region' && <p className="mt-2 text-sm text-slate-300" data-testid="time-zone-current">{mine}</p>}
      {!timeZoneKept() && <p className="mt-2 text-sm text-notice-text-warning" role="status">{tr('account.timeZone.notKept', 'This browser does not keep it: it lasts until this tab closes.')}</p>}
    </div>
  )
}
