import { useMemo } from 'react'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation } from 'react-i18next'

import { formatValue } from '@/utils/netEnds'
import { tokenColor } from '../format'
import { SelfNote } from '../panels/selfRead'
import type { Connections } from './useConnections'
import { COL_W, GAP, zonesLayout, zonesView, type ZoneBox } from './zones'

// DM1: the app's pods on the left, by zone and node, the peers on the right, a line for each pair that talked. A line that crosses
// zones is drawn dashed in the warning colour and said in words (never by colour alone); one whose zones are not both known is
// drawn plain and said to be unknown. Hubble's zones come from the nodes' labels, which a grant limited to namespaces cannot read.
export default function ZonesView({ conn, dir, setDir }: { conn: Connections; dir: 'out' | 'in'; setDir: (d: 'out' | 'in') => void }) {
  const { t } = useTranslation()
  const set = conn.set
  const hubble = set?.source === 'hubble'
  const { conns, stats } = useMemo(() => zonesView(set, conn.zoneMap?.zones ?? null, dir), [set, conn.zoneMap, dir])
  const layout = useMemo(() => zonesLayout(conns, t('dashboards.appMap.zones.outside'), { cluster: t('dashboards.appMap.zones.clusterPart'), unknown: t('dashboards.appMap.zones.notKnown') }), [conns, t])
  if (!set) return <p className="text-sm text-fg-neutral-muted" data-testid="app-map-zones-idle">{t('dashboards.appMap.zones.idle')}</p>
  const zoneRefused = hubble && conn.zoneMap?.refused
  return (
    <div className="flex flex-col gap-3" data-testid="app-map-zones" data-source={set.source}>
      {hubble ? (
        <SegmentedControl className="self-start" aria-label={t('dashboards.appMap.zones.direction')} value={dir} onValueChange={setDir} options={(['out', 'in'] as const).map((d) => ({ value: d, label: t(`dashboards.appMap.zones.dir.${d}`), testId: `app-map-zones-dir-${d}` }))} />
      ) : <p className="text-xs text-fg-neutral-muted" data-testid="app-map-zones-nodir">{t('dashboards.appMap.zones.noDirection')}</p>}
      {zoneRefused && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-zones-refused">{t('dashboards.appMap.zones.nodesRefused')}</p>}
      {hubble && !!conn.zoneMap?.failed && <p className="text-xs text-fg-critical" data-testid="app-map-zones-failed">{t('dashboards.appMap.zones.nodesFailed', { reason: conn.zoneMap.failed })}</p>}
      {hubble && !conn.zoneMap?.zones && !zoneRefused && conn.zoneMap === null && <p className="text-xs text-fg-neutral-muted">{t('dashboards.appMap.zones.nodesNotRead')}</p>}
      {stats && conns.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <p className="text-sm text-fg-neutral" data-testid="app-map-zones-summary">
            {stats.percent === null ? t('dashboards.appMap.zones.noneKnown') : stats.unit === 'bytes' ? t('dashboards.appMap.zones.bytes', { percent: stats.percent }) : t('dashboards.appMap.zones.connections', { crossed: stats.crossed, known: stats.known })}
          </p>
          {stats.unknown > 0 && stats.percent !== null && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-zones-unknown">{stats.unit === 'bytes' ? t('dashboards.appMap.zones.unknownBytes', { unknown: formatValue(stats.unknown, 'Bytes'), total: formatValue(stats.total, 'Bytes') }) : t('dashboards.appMap.zones.unknownConnections', { unknown: stats.unknown, total: stats.total })}</p>}
          {hubble && <p className="text-xs text-fg-neutral-muted">{t('dashboards.appMap.conn.sample')}</p>}
        </div>
      )}
      {conns.length === 0 ? <SelfNote tone="quiet" text={t('dashboards.appMap.zones.empty')} testId="app-map-zones-empty" /> : (
        <div className="overflow-auto" data-testid="app-map-zones-scroller">
          <svg role="img" aria-label={t('dashboards.appMap.zones.summary', { lines: layout.lines.length })} viewBox={`-4 -4 ${layout.width + 8} ${layout.height + 8}`} style={{ width: layout.width + 8, height: layout.height + 8, minWidth: '100%' }} data-testid="app-map-zones-svg">
            <g fill="none">
              {layout.lines.map((l) => (
                <path key={l.key} d={`M${l.x1},${l.y1} C${l.x1 + GAP / 2},${l.y1} ${l.x2 - GAP / 2},${l.y2} ${l.x2},${l.y2}`} stroke={tokenColor(l.crossed ? 'state-warn' : 'neutral')} strokeWidth={Math.min(4, 1 + Math.log10(l.weight + 1))} strokeDasharray={l.crossed ? '6 4' : l.crossed === null ? '1 4' : undefined} strokeLinecap="round" data-testid="app-map-zones-line" data-crossed={l.crossed === null ? 'unknown' : String(l.crossed)}>
                  <title>{`${l.from} → ${l.to}: ${t(l.crossed === null ? 'dashboards.appMap.zones.lineUnknown' : l.crossed ? 'dashboards.appMap.zones.lineCrossed' : 'dashboards.appMap.zones.lineSame')}`}</title>
                </path>
              ))}
            </g>
            <Side zones={layout.own} />
            <Side zones={layout.peer} />
          </svg>
        </div>
      )}
      <ul className="sr-only" data-testid="app-map-zones-list">
        {layout.lines.map((l) => <li key={l.key}>{`${l.from} → ${l.to}: ${t(l.crossed === null ? 'dashboards.appMap.zones.lineUnknown' : l.crossed ? 'dashboards.appMap.zones.lineCrossed' : 'dashboards.appMap.zones.lineSame')}`}</li>)}
      </ul>
    </div>
  )
}

const WIDTH = COL_W

function Side({ zones }: { zones: ZoneBox[] }) {
  const { t } = useTranslation()
  return (
    <g>
      {zones.map((z) => (
        <g key={`${z.x}|${z.name}`} data-testid="app-map-zone" data-zone={z.name}>
          <rect x={z.x} y={z.y} width={WIDTH} height={z.h} rx={12} fill="none" stroke={tokenColor('neutral')} strokeDasharray="4 3" />
          <text x={z.x + 8} y={z.y + 14} fontSize={11} className="fill-fg-neutral-muted">{z.name === '' ? t('dashboards.appMap.zones.zoneUnknown') : z.name}</text>
          {z.nodes.map((n) => (
            <g key={n.name} data-testid="app-map-zone-node">
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={8} className="fill-bg-layer-default" stroke={tokenColor('neutral')} />
              <text x={n.x + 6} y={n.y + 14} fontSize={11} className="fill-fg-neutral-muted">{n.name === '' ? t('dashboards.appMap.zones.nodeUnknown') : n.name}</text>
              {n.pods.map((p) => <text key={p.key} x={p.x} y={p.y + 12} fontSize={11} className="fill-fg-neutral" data-testid="app-map-zone-pod">{p.label.length > 31 ? `${p.label.slice(0, 30)}…` : p.label}</text>)}
              {n.hiddenPods > 0 && <text x={n.x + 12} y={n.hiddenY + 12} fontSize={11} className="fill-fg-neutral-muted">{t('dashboards.appMap.zones.morePods', { count: n.hiddenPods })}</text>}
            </g>
          ))}
          {z.hiddenNodes > 0 && <text x={z.x + 12} y={z.hiddenY + 12} fontSize={11} className="fill-fg-neutral-muted" data-testid="app-map-zone-more">{t('dashboards.appMap.zones.moreNodes', { count: z.hiddenNodes })}</text>}
        </g>
      ))}
    </g>
  )
}
