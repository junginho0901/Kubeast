import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import Select from '@/components/ui/Select'
import { SelfNote } from '../panels/selfRead'
import type { Connections } from './useConnections'

// The button that reads the app's connections and the lines about what was read: why there is no button, that the read is audited,
// the failure (a refusal, the per-minute limit, another) with its reason, and what the answer is (a sample, cut, peers hidden).
// `zones` is the Zones and nodes tab's read, which also asks the server for the nodes.
export default function ConnectionsBar({ conn, zones = false }: { conn: Connections; zones?: boolean }) {
  const { t } = useTranslation()
  const a = conn.availability
  if (a.state === 'unknown') return null
  if (a.state !== 'ready') return <p className="text-xs text-fg-neutral-muted" data-testid="app-map-conn-off" data-reason={a.state}>{t(`dashboards.appMap.conn.off.${a.state}`)}</p>
  const set = conn.set
  return (
    <div className="flex flex-col gap-1" data-testid="app-map-conn">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {a.sources.length > 1 && (
          <Select size="xsmall" className="w-56" value={conn.source ?? a.sources[0]} onChange={(v) => conn.setSource(v === 'nfm' ? 'nfm' : 'hubble')} options={a.sources.map((s) => ({ value: s, label: t(`dashboards.appMap.conn.sources.${s}`) }))} ariaLabel={t('dashboards.appMap.conn.source')} testId="app-map-conn-source" />
        )}
        <ActionButton size="xsmall" onClick={() => conn.ask(zones)} loading={conn.pending} disabled={conn.pending} data-testid="app-map-conn-ask">{t(zones ? 'dashboards.appMap.conn.read' : 'dashboards.appMap.conn.show')}</ActionButton>
        <span className="text-xs text-fg-neutral-muted" data-testid="app-map-conn-audit">{t('dashboards.appMap.conn.audit')}</span>
        {conn.pick && <ActionButton size="xsmall" onClick={() => conn.setPick(null)} data-testid="app-map-conn-clear">{t('dashboards.appMap.conn.clear')}</ActionButton>}
      </div>
      {conn.pending && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="app-map-conn-reading">{t('dashboards.appMap.conn.reading')}</p>}
      {conn.failure && !conn.pending && <SelfNote tone={conn.failure.kind === 'limited' ? 'quiet' : 'failed'} text={t(`dashboards.appMap.conn.${conn.failure.kind}`, { reason: conn.failure.reason })} testId={`app-map-conn-${conn.failure.kind}`} />}
      {set && !conn.pending && !conn.failure && (
        <div className="flex flex-col gap-0.5 text-xs text-fg-neutral-muted" data-testid="app-map-conn-note">
          <p data-testid="app-map-conn-count">{set.conns.length === 0 ? t('dashboards.appMap.conn.empty') : t(set.unit === 'bytes' ? 'dashboards.appMap.conn.countRows' : 'dashboards.appMap.conn.count', { count: set.conns.length })}</p>
          {set.source === 'hubble' && <p data-testid="app-map-conn-sample">{t('dashboards.appMap.conn.sample')}</p>}
          {set.truncated && <p data-testid="app-map-conn-cut">{t('dashboards.appMap.conn.cut')}</p>}
          {set.redacted && <p data-testid="app-map-conn-redacted">{t('dashboards.appMap.conn.redacted')}</p>}
          {set.conns.length > 0 && !zones && <p>{t('dashboards.appMap.conn.hint')}</p>}
        </div>
      )}
    </div>
  )
}
