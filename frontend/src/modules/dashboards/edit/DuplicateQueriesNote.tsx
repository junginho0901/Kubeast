import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import type { Panel } from '../model'
import { duplicateQueries, type DuplicateQuery } from '../sharedQuery'

/**
 * The builder's check of a query written twice: each panel that repeats an earlier panel's query is named with the
 * panel it can share it with, and Share makes it that panel's query (sharedQuery.ts). It reads nothing.
 */
export default function DuplicateQueriesNote({ panels, onShare }: { panels: Record<string, Panel>; onShare: (d: DuplicateQuery) => void }) {
  const { t } = useTranslation()
  const dups = duplicateQueries(panels)
  if (dups.length === 0) return null
  const title = (key: string) => panels[key]?.title || key
  return (
    <Callout data-testid="duplicate-queries">
      <p className="text-fg-neutral">{t('dashboards.edit.shared.title', { count: dups.length })}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {dups.map((d) => (
          <li key={`${d.panel}/${d.refId}`} className="flex flex-wrap items-center gap-2 text-fg-neutral" data-testid="duplicate-query">
            <span>{t('dashboards.edit.shared.row', { panel: title(d.panel), refId: d.refId, of: title(d.of.panel), ofRefId: d.of.refId })}</span>
            <ActionButton size="xsmall" onClick={() => onShare(d)} data-testid="duplicate-query-share">{t('dashboards.edit.shared.share')}</ActionButton>
          </li>
        ))}
      </ul>
    </Callout>
  )
}
