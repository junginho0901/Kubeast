import { useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'

import { useObsSources } from '@/hooks/useObsSources'
import { cardinalityOffered } from '@/utils/obsSources'
import { useTsdb } from './useTsdb'
import { errorText } from './variableState'
import { failedNotice, useScreenNotice } from './screenNotices'

interface Count { name: string; value: number }
export interface TsdbAnswer {
  available?: boolean
  shared?: boolean
  status?: { series?: number; label_pairs?: number; series_by_metric: Count[]; values_by_label: Count[]; memory_by_label: Count[]; partial?: boolean }
}

function List({ title, rows, bytes }: { title: string; rows: Count[]; bytes?: boolean }) {
  return (
    <div>
      <p className="font-medium">{title}</p>
      <ul className="font-mono [overflow-wrap:anywhere]">{rows.map((r) => <li key={r.name}>{r.name}: {bytes ? `${(r.value / 1024).toFixed(0)} KiB` : r.value.toLocaleString()}</li>)}</ul>
    </div>
  )
}

/** Why a panel may be heavy: the metric and label names that hold the most series, shown when pressed. */
export default function Cardinality({ cluster }: { cluster: string }) {
  const { t } = useTranslation()
  const [asked, setAsked] = useState(false)
  const read = useTsdb(cluster, asked)
  const a = read.data
  useScreenNotice(`cardinality:${cluster}`, asked && read.isError ? failedNotice(read.error) : null)
  // no button where the cluster has no Prometheus, the answer is not known, or the grant is limited to namespaces
  const offered = cardinalityOffered(useObsSources(cluster))
  if (!offered) return null
  return (
    <div className="mt-2 flex flex-col gap-1" data-testid="cardinality">
      {/* the button stays after the press, so the keyboard focus is not dropped to the page */}
      <ActionButton size="xsmall" className={`self-start ${asked ? 'opacity-60' : ''}`} aria-disabled={asked} onClick={() => setAsked(true)} data-testid="cardinality-ask">{t('dashboards.cardinality.ask')}</ActionButton>
      {asked && read.isPending && <p>{t('dashboards.cardinality.reading')}</p>}
      {asked && read.isError && <p data-testid="cardinality-failed">{t('dashboards.cardinality.failed', { reason: errorText(read.error) })}</p>}
      {a?.available === false && <p data-testid="cardinality-none">{t('dashboards.cardinality.none')}</p>}
      {a?.available !== false && a?.shared && <p data-testid="cardinality-shared">{t('dashboards.cardinality.shared')}</p>}
      {a?.status && (
        <div data-testid="cardinality-rows">
          {a.status.partial && <p data-testid="cardinality-partial">{t('dashboards.cardinality.partial')}</p>}
          <p>{t('dashboards.cardinality.total', { series: a.status.series?.toLocaleString() ?? t('dashboards.cardinality.unknown'), pairs: a.status.label_pairs?.toLocaleString() ?? t('dashboards.cardinality.unknown') })}</p>
          <List title={t('dashboards.cardinality.byMetric')} rows={a.status.series_by_metric} />
          <List title={t('dashboards.cardinality.byLabel')} rows={a.status.values_by_label} />
          <List title={t('dashboards.cardinality.memory')} rows={a.status.memory_by_label} bytes />
        </div>
      )}
    </div>
  )
}
