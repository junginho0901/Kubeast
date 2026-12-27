import { Card } from '@/components/ui/Card'
import { ListItem } from '@/components/ui/ListItem'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ActionButton } from '@/components/ui/ActionButton'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UseQueryResult } from '@tanstack/react-query'

import { errorText } from '../variableState'
import { statusOf } from '../panelState'
import { tokenColor } from '../format'
import { SelfNote } from '../panels/selfRead'
import { ValueMenu, type Anchor } from '../panels/ValueMenu'
import type { MenuEntry } from '../panels/valueItems'
import { peersOfBox, relatedOf, unplacedCount, type Conn, type Pick } from './connections'
import type { Connections } from './useConnections'
import { connectionsUnread, dropsUnread, mergedByName } from '../panels/nodeGraph'
import { CutNote } from '../panels/graphNotes'
import { APP_SIDE_MAX, appId, appMapAddress, appMapView, drawerAddress, peerText, serviceMapAddress, type AppMapAnswer, type AppMapView as View, type AppPeer, type AppPod, type AppSide } from './appMap'
import { StoreWarnings } from '@/components/StoreWarnings'

const NO_ITEMS = { chips: [], links: [] }

interface Props {
  cluster: string
  namespace: string
  kind: string
  name: string
  range: string
  read: UseQueryResult<AppMapAnswer>
  // the connections of the app's pods, once a person pressed Show connections (the pod highlight)
  conn?: Connections
}

// what a held pod lights: the pods and peers it really had a connection with, the rest dimmed
interface Held { conns: readonly Conn[]; rel: ReturnType<typeof relatedOf>; hold: (p: Pick | null) => void; pin: (p: Pick) => void; pinned: Pick | null }

/** The three columns: who calls the app, the app with its pods, whom it calls. Every number is the Resource Graph's, as the Service map reads it. */
export default function AppMapView({ cluster, namespace, kind, name, range, read, conn }: Props) {
  const { t } = useTranslation()
  const [hover, setHover] = useState<Pick | null>(null)
  const view = useMemo(() => (read.data ? appMapView(read.data, appId(kind, namespace, name)) : null), [read.data, kind, namespace, name])
  if (read.error) {
    const refused = statusOf(read.error) === 403
    const reason = errorText(read.error)
    return (
      <SelfNote tone="failed" text={t(refused ? 'dashboards.lists.refused' : 'dashboards.lists.failed', { reason })} testId={refused ? 'app-map-refused' : 'app-map-error'}>
        {!refused && <ActionButton size="xsmall" onClick={() => void read.refetch()} data-testid="app-map-retry">{t('dashboards.issue.retry')}</ActionButton>}
      </SelfNote>
    )
  }
  if (!view) return <LoadingSection size={24} label={t('dashboards.panel.loading')} testId="app-map-loading" />
  if (!view.graph.app) return <SelfNote tone="quiet" text={t('dashboards.appMap.missing', { kind, name, namespace })} testId="app-map-missing" />
  const { calls } = view
  const set = conn?.set ?? null
  const held: Held | null = set && conn ? { conns: set.conns, rel: relatedOf(set.conns, hover ?? conn.pick), hold: setHover, pin: (p) => conn.setPick(conn.pick && conn.pick.side === p.side && conn.pick.key === p.key ? null : p), pinned: conn.pick } : null
  const boxIds = new Set([...view.callers.peers, ...view.callees.peers].map((p) => p.id))
  return (
    <div className="flex flex-col gap-3" data-testid="app-map" onKeyDown={(e) => { if (e.key === 'Escape' && (hover || conn?.pick)) { setHover(null); conn?.setPick(null) } }}>
      {!calls.available && <SelfNote tone="quiet" text={t(`dashboards.lists.graph.reason.${calls.reason || 'off'}`, { defaultValue: t('dashboards.lists.graph.reason.failed') })} testId="app-map-unavailable" />}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]" data-testid="app-map-columns">
        <Side kind="callers" side={view.callers} readable={calls.available} partial={view.unread.length > 0} noConnections={connectionsUnread(calls)} cut={!!calls.truncated} cluster={cluster} range={range} held={held} />
        <Middle view={view} namespace={namespace} held={held} />
        <Side kind="callees" side={view.callees} readable={calls.available} partial={view.unread.length > 0} noConnections={connectionsUnread(calls)} cut={!!calls.truncated} cluster={cluster} range={range} held={held} />
      </div>
      {set && set.conns.length > 0 && unplacedCount(set.conns, boxIds) > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-unplaced">{t('dashboards.appMap.conn.unplaced', { count: unplacedCount(set.conns, boxIds) })}</p>}
      {view.self > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-self">{t('dashboards.appMap.self', { count: view.self })}</p>}
      {view.unread.map((s) => <p key={s.source} className="text-xs text-fg-neutral-muted" data-testid="app-map-source-note">{t(`dashboards.lists.graph.source.${s.reason}`, { source: s.source, defaultValue: t('dashboards.lists.graph.source.failed', { source: s.source }) })}</p>)}
      {connectionsUnread(calls) && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-connections-note">{t('dashboards.lists.graph.connectionsUnread')}</p>}
      {dropsUnread(calls) && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-drops-note">{t('dashboards.lists.graph.dropsUnread')}</p>}
      <StoreWarnings warnings={calls.warnings} />
      {mergedByName(calls) && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-merged-note">{t('dashboards.lists.graph.mergedByName')}</p>}
      {calls.available && calls.truncated && <CutNote shown={calls.edges.length} total={calls.edges_total} more={calls.edges_total > calls.edges.length} testId="app-map-cut" />}
    </div>
  )
}

function Side({ kind, side, readable, partial, noConnections, cut, cluster, range, held }: { kind: 'callers' | 'callees'; side: AppSide; readable: boolean; partial: boolean; noConnections: boolean; cut: boolean; cluster: string; range: string; held: Held | null }) {
  const { t } = useTranslation()
  const [all, setAll] = useState(false)
  const shown = all ? side.peers : side.peers.slice(0, APP_SIDE_MAX)
  const more = side.peers.length - shown.length
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={t(`dashboards.appMap.${kind}`)} data-testid={`app-map-${kind}`} data-count={side.peers.length}>
      <h2 className="text-subsection-title text-fg-neutral-muted">{t(`dashboards.appMap.${kind}`)}</h2>
      {side.peers.length === 0 && (
        <p className="text-xs text-fg-neutral-muted" data-testid={`app-map-${kind}-none`}>
          {!readable ? t('dashboards.appMap.notRead') : cut ? t('dashboards.appMap.noneCut') : partial ? t('dashboards.appMap.noneRead') : noConnections ? t('dashboards.appMap.noneNoConnections') : side.unmatched > 0 ? t('dashboards.appMap.noneUnmatched') : t(`dashboards.appMap.${kind}None`)}
        </p>
      )}
      {shown.map((p) => <PeerBox key={p.id} peer={p} cluster={cluster} range={range} kind={kind} held={held} />)}
      {more > 0 && <ActionButton size="xsmall" className="self-start" onClick={() => setAll(true)} data-testid={`app-map-${kind}-more`}>{t('dashboards.appMap.more', { count: more })}</ActionButton>}
      {all && side.peers.length > APP_SIDE_MAX && <ActionButton size="xsmall" className="self-start" onClick={() => setAll(false)} data-testid={`app-map-${kind}-fewer`}>{t('dashboards.appMap.fewer')}</ActionButton>}
    </section>
  )
}

function PeerBox({ peer, cluster, range, kind, held }: { peer: AppPeer; cluster: string; range: string; kind: 'callers' | 'callees'; held: Held | null }) {
  const { t } = useTranslation()
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const label = peer.unnamed ? t('dashboards.appMap.unnamed') : peer.label
  const lit = !held?.rel || held.rel.peer.has(peer.id)
  const entries = useMemo<MenuEntry[]>(() => {
    const out: MenuEntry[] = []
    if (peer.centerable) out.push({ key: 'center', label: t('dashboards.appMap.menu.center'), testId: 'app-map-menu-center', href: appMapAddress({ namespace: peer.namespace, kind: peer.kind, name: peer.label, cluster, range }) })
    if (peer.centerable) out.push({ key: 'drawer', label: t('dashboards.appMap.menu.drawer'), testId: 'app-map-menu-drawer', href: drawerAddress(peer.kind, peer.namespace, peer.label) })
    if (peer.namespace) out.push({ key: 'servicemap', label: t('dashboards.lists.graph.menu.serviceMap', { namespace: peer.namespace }), testId: 'app-map-menu-servicemap', href: serviceMapAddress(peer.namespace, cluster) })
    return out
  }, [peer, cluster, range, t])
  const open = () => {
    const r = button.current?.getBoundingClientRect()
    if (r) setAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
  }
  return (
    <>
      <button ref={button} type="button" disabled={entries.length === 0} aria-haspopup={entries.length ? 'menu' : undefined} onClick={open} className="tile flex min-w-0 flex-col gap-1 px-3 py-2 text-sm disabled:cursor-default" style={{ opacity: lit ? 1 : 0.35 }} data-testid="app-map-peer" data-direction={kind} data-token={peer.token} data-failing={peer.failing ? 'true' : undefined}>
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block w-6 shrink-0 rounded-full" style={{ height: peer.width * 2, background: tokenColor(peer.token) }} data-testid="app-map-line" />
          <span className="min-w-0 truncate font-medium text-fg-neutral" title={label}>{peer.failing ? '! ' : ''}{label}</span>
        </span>
        <span className="text-xs text-fg-neutral-muted">{peerText(t, peer)}</span>
      </button>
      {held && <PeerPods peerId={peer.id} held={held} />}
      {anchor && <ValueMenu items={NO_ITEMS} entries={entries} anchor={anchor} header={label} listTestId="app-map-menu" trigger={button} onClose={(restore) => { setAnchor(null); if (restore) button.current?.focus() }} />}
    </>
  )
}

function Middle({ view, namespace, held }: { view: View; namespace: string; held: Held | null }) {
  const { t } = useTranslation()
  const [all, setAll] = useState(false)
  const app = view.graph.app
  const pods = view.graph.pods
  const shown = all ? pods : pods.slice(0, APP_SIDE_MAX)
  const more = pods.length - shown.length
  if (!app) return null
  return (
    <Card as="section" padding="sm" className="flex min-w-0 flex-col gap-2" aria-label={app.name} data-testid="app-map-center" data-health={app.health}>
      <div className="min-w-0">
        <h2 className="truncate text-card-title text-fg-neutral" title={app.name}>{app.name}</h2>
        <p className="text-xs text-fg-neutral-muted">{[app.kind, namespace, app.status, app.ready].filter(Boolean).join(' · ')}</p>
      </div>
      <h3 className="text-label-title text-fg-neutral-muted">{t('dashboards.appMap.pods', { count: pods.length })}</h3>
      {pods.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="app-map-pods-none">{t(view.graph.podsForbidden ? 'dashboards.appMap.podsForbidden' : 'dashboards.appMap.podsNone')}</p>}
      <ul className="flex flex-col gap-1" data-testid="app-map-pods">
        {shown.map((p) => <PodRow key={p.name} pod={p} held={held} />)}
      </ul>
      {more > 0 && <ActionButton size="xsmall" className="self-start" onClick={() => setAll(true)} data-testid="app-map-pods-more">{t('dashboards.appMap.more', { count: more })}</ActionButton>}
      {all && pods.length > APP_SIDE_MAX && <ActionButton size="xsmall" className="self-start" onClick={() => setAll(false)} data-testid="app-map-pods-fewer">{t('dashboards.appMap.fewer')}</ActionButton>}
    </Card>
  )
}

const isPinned = (held: Held, side: Pick['side'], key: string): boolean => held.pinned?.side === side && held.pinned.key === key

function PodRow({ pod, held }: { pod: AppPod; held: Held | null }) {
  const token = pod.health === 'error' ? 'state-crit' : pod.health === 'warn' ? 'state-warn' : 'neutral'
  const lit = !held?.rel || held.rel.own.has(pod.name)
  const body = (
    <>
      <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: tokenColor(token) }} />
      <span className="min-w-0 truncate text-fg-neutral" title={pod.name}>{pod.name}</span>
      <span className="shrink-0 text-fg-neutral-muted">{pod.status}</span>
    </>
  )
  if (!held) return <li className="flex min-w-0 items-center gap-2 text-xs" data-testid="app-map-pod" data-health={pod.health}>{body}</li>
  const pick: Pick = { side: 'own', key: pod.name }
  return (
    <li className="min-w-0" data-testid="app-map-pod" data-health={pod.health} data-lit={lit ? 'true' : 'false'} style={{ opacity: lit ? 1 : 0.35 }}>
      <ListItem selected={isPinned(held, 'own', pod.name)} className="min-h-6 min-w-0 gap-2 px-1 py-0 text-xs" onPointerEnter={() => held.hold(pick)} onPointerLeave={() => held.hold(null)} onFocus={() => held.hold(pick)} onBlur={() => held.hold(null)} onPress={() => held.pin(pick)} data-testid="app-map-pod-button"><span className="flex min-w-0 items-center gap-2">{body}</span></ListItem>
    </li>
  )
}

/** The pods of a peer box that had a connection with the app: the ones to hold to see which of the app's pods they talked to. */
function PeerPods({ peerId, held }: { peerId: string; held: Held }) {
  const { t } = useTranslation()
  const [all, setAll] = useState(false)
  const peers = peersOfBox(held.conns, peerId)
  if (peers.length === 0) return null
  const shown = all ? peers : peers.slice(0, APP_SIDE_MAX)
  return (
    <ul className="flex flex-col gap-0.5 pl-3" data-testid="app-map-peer-pods">
      {shown.map((p) => {
        const lit = !held.rel || held.rel.peer.has(p.key)
        const pick: Pick = { side: 'peer', key: p.key }
        return (
          <li key={p.key} style={{ opacity: lit ? 1 : 0.35 }} data-lit={lit ? 'true' : 'false'}>
            <ListItem selected={isPinned(held, 'peer', p.key)} className="min-h-6 min-w-0 gap-2 px-1 py-0 text-xs" onPointerEnter={() => held.hold(pick)} onPointerLeave={() => held.hold(null)} onFocus={() => held.hold(pick)} onBlur={() => held.hold(null)} onPress={() => held.pin(pick)} data-testid="app-map-peer-pod">
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 truncate text-fg-neutral" title={p.label}>{p.label}</span>
                <span className="shrink-0 text-fg-neutral-muted">{p.count}</span>
              </span>
            </ListItem>
          </li>
        )
      })}
      {peers.length > shown.length && <li><ActionButton size="xsmall" onClick={() => setAll(true)} data-testid="app-map-peer-pods-more">{t('dashboards.appMap.more', { count: peers.length - shown.length })}</ActionButton></li>}
    </ul>
  )
}
