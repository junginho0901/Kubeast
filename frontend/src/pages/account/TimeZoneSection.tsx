import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock } from '@/components/ui/icons'
import SuggestInput from '@/components/ui/SuggestInput'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { SectionHead } from '@/components/ui/SectionHead'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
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
    <Card data-testid="account-time-zone">
      <div className="mb-4 flex items-center gap-3">
        <Callout className="p-2"><Clock className="h-5 w-5 text-fg-neutral-muted" /></Callout>
        <SectionHead
          title={tr('account.timeZone.title', 'Time zone')}
          description={tr('account.timeZone.hint', 'Dashboards that set no time zone of their own open in this one. Kept in this browser.')}
        />
      </div>
      <SegmentedControl
        aria-label={tr('account.timeZone.title', 'Time zone')}
        semantics="radio"
        value={choice}
        onValueChange={(v) => setTimeZone(v === 'browser' ? '' : v)}
        options={options.map((o) => ({ ...o, testId: `time-zone-${o.value}` }))}
      />
      <div className="mt-3 flex items-center gap-2">
        <SuggestInput
          value={typed}
          onChange={setTyped}
          suggestions={regions}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) take() }}
          placeholder={choice === 'region' ? mine : 'Asia/Seoul'}
          aria-label={tr('account.timeZone.title', 'Time zone')}
          size="small"
          className="w-64"
          data-testid="time-zone-input"
        />
        <ActionButton size="small" disabled={!knownZone(typed.trim())} onClick={take} data-testid="time-zone-save">{t('common.save', 'Save')}</ActionButton>
      </div>
      {choice === 'region' && <p className="mt-2 text-sm text-fg-neutral" data-testid="time-zone-current">{mine}</p>}
      {!timeZoneKept() && <p className="mt-2 text-sm text-fg-warning-contrast" role="status">{tr('account.timeZone.notKept', 'This browser does not keep it: it lasts until this tab closes.')}</p>}
    </Card>
  )
}
