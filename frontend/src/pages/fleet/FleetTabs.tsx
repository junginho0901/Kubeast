import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { Tabs } from '@/components/ui/Tabs'

export type FleetTab = 'overview' | 'resources'

/** Overview (one line per cluster) or Resources (one table of the chosen clusters' rows), kept in the address as ?tab=. */
export function FleetTabs({ value }: { value: FleetTab }) {
  const { t } = useTranslation()
  const [, setParams] = useSearchParams()
  const choose = (next: FleetTab) => setParams((prev) => {
    const out = new URLSearchParams(prev)
    if (next === 'overview') out.delete('tab')
    else out.set('tab', next)
    return out
  }, { replace: true })
  return (
    <Tabs
      value={value}
      onValueChange={choose}
      aria-label="Fleet"
      className="shrink-0"
      tabs={[
        { value: 'overview', label: t('fleet.tab.overview', { defaultValue: 'Overview' }), testId: 'fleet-tab-overview' },
        { value: 'resources', label: t('fleet.tab.resources', { defaultValue: 'Resources' }), testId: 'fleet-tab-resources' },
      ]}
    />
  )
}
