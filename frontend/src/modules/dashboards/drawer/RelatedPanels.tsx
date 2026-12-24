import { useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { RefreshCw } from '@/components/ui/icons'

import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import type { DrawerTabProps } from '@/modules/contract'
import PanelFrame from '../PanelFrame'
import { panelShownStore } from '../panelState'
import { describedAddresses, nodeAddresses, RELATED_RANGE_MS, relatedPanels } from './related'
import { relatedLayer } from './relatedLayer'

// The "Related panels" tab's content (10-3): the object's panels, each read once as the tab opens and once more for each
// press on "Read again". The tab is a chunk of its own and is mounted only while it is the tab shown, so a closed
// drawer, or another tab, reads nothing of it.
export default function RelatedPanels({ kind, name, namespace, cluster, rawJson }: DrawerTabProps) {
  const { t } = useTranslation()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [shown] = useState(panelShownStore)
  const told = useSyncExternalStore(shown.subscribe, shown.snapshot, shown.snapshot)
  // A Node's series are told apart by an address (node-exporter's instance is often <IP>:9100). The row may hold none (a
  // list's row), so the addresses come from the describe answer the Info tab reads under the same key: read once, and
  // from the cache when Info was open.
  const rowAddresses = useMemo(() => nodeAddresses(rawJson), [rawJson])
  const describe = useQuery({
    queryKey: ['cluster', 'nodes', 'describe', name],
    queryFn: () => api.describeNode(name),
    enabled: kind === 'Node' && rowAddresses.length === 0 && !!name,
  })
  const addresses = rowAddresses.length > 0 ? rowAddresses : describedAddresses(describe.data)
  const nodeWait = kind === 'Node' && addresses.length === 0
  const items = useMemo(
    () => (nodeWait ? [] : relatedPanels(kind, name, namespace, addresses.length ? { status: { addresses: addresses.map((address) => ({ type: 'InternalIP', address })) } } : rawJson)),
    [nodeWait, kind, name, namespace, addresses.join('|'), rawJson], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const fromMs = nowMs - RELATED_RANGE_MS
  const ctx = useMemo(() => ({
    cluster, fromMs, toMs: nowMs, screen: 'explore' as const,
    scope: { variables: [], fromMs, toMs: nowMs }, utcOffsetSec: 0,
  }), [cluster, fromMs, nowMs])
  const layer = useMemo(() => relatedLayer({ kind, name, namespace, cluster, fromMs, toMs: nowMs }, told), [kind, name, namespace, cluster, fromMs, nowMs, told])
  useAIContext(layer, [layer])

  if (nodeWait) {
    return <p className="text-xs text-fg-neutral-muted" data-testid="related-node-address">{describe.isLoading ? t('dashboards.panel.loading') : t('dashboards.related.noAddress')}</p>
  }
  if (items.length === 0) return null
  return (
    <section className="flex flex-col gap-3" aria-label={t('dashboards.related.label', { kind, name })} data-testid="related-panels">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-fg-neutral-muted" data-testid="related-range">{t('dashboards.related.range')}</p>
        <ActionButton size="xsmall" className="flex items-center gap-1.5" onClick={() => setNowMs(Date.now())} data-testid="related-refresh">
          <RefreshCw aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.related.refresh')}
        </ActionButton>
      </div>
      {items.map((it, i) => (
        <div key={`${i}-${it.title}`} className="h-[220px]" data-testid="related-panel">
          <PanelFrame name={`related-${i + 1}`} panel={it.panel} title={t(it.title)} ctx={ctx} tell={shown.tell} />
        </div>
      ))}
    </section>
  )
}
