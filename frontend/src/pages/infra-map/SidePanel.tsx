// The map as a list: what is selected, what has a problem, the namespaces, every Ingress, HTTPRoute, Service and node.
// It is what the keyboard and a screen reader read; the canvas adds nothing to it.
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Divider } from '@/components/ui/Divider'
import { LinkButton } from '@/components/ui/LinkButton'
import { ListHeader } from '@/components/ui/ListHeader'
import { ListItem } from '@/components/ui/ListItem'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import type { InfraMapModel, MapState } from './model'
import { greyCss } from './palette'
import { relatedTo, type Found, type Kind } from './view'

/** rows a list shows before "Show more", and how many more each press adds */
const ROWS = 100
const RELATED_ROWS = 30
const KIND_OF: Record<Exclude<Kind, 'entries'>, string> = { pods: 'Pod', nodes: 'Node', services: 'Service' }

const kindName = (model: InfraMapModel, f: Found) => (f.kind === 'entries' ? model.entries[f.index].kind : KIND_OF[f.kind])

function Rows({ rows, step, row }: { rows: Found[]; step: number; row: (f: Found) => ReactNode }) {
  const { t } = useTranslation()
  const [count, setCount] = useState(step)
  return (
    <>
      <ul>{rows.slice(0, count).map(row)}</ul>
      {rows.length > count && (
        <div className="px-4 py-2">
          <LinkButton size="sm" onClick={() => setCount(count + step)}>
            {t('infraMap.showMore', { defaultValue: 'Show more ({{count}} left)', count: rows.length - count })}
          </LinkButton>
        </div>
      )}
    </>
  )
}

const Count = ({ children }: { children: number }) => <span className="ml-1 font-medium text-fg-neutral-muted">{children}</span>

interface Props {
  model: InfraMapModel
  selected: Found | null
  onSelect: (found: Found | null) => void
  onNamespace: (namespace: string) => void
  podLinesLeft: number
  entryLinesLeft: number
}

export default function SidePanel({ model, selected, onSelect, onNamespace, podLinesLeft, entryLinesLeft }: Props) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()
  const dark = baseColorMode(useColorMode()) !== 'light'

  const states: Record<MapState, string> = {
    ok: t('infraMap.state.ok', { defaultValue: 'OK' }),
    warn: t('infraMap.state.warn', { defaultValue: 'Warning' }),
    error: t('infraMap.state.error', { defaultValue: 'Error' }),
    unknown: t('infraMap.state.unknown', { defaultValue: 'Unknown' }),
  }
  // OK wears no badge, but is still read
  const badge = (state: MapState) =>
    state === 'ok'
      ? <span className="sr-only">{states.ok}</span>
      : <Badge tone={state === 'error' ? 'critical' : state === 'warn' ? 'warning' : 'neutral'}>{states[state]}</Badge>

  const about = (f: Found): string => {
    if (f.kind === 'pods') {
      const p = model.pods[f.index]
      return [p.reason, t('infraMap.restarts', { defaultValue: '{{count}} restarts', count: p.restarts }), p.node || t('infraMap.notScheduled', { defaultValue: 'Not scheduled' })].join(' · ')
    }
    if (f.kind === 'nodes') return model.nodes[f.index].state === 'unknown'
      ? t('infraMap.nodeNotRead', { defaultValue: 'status not read' })
      : [model.nodes[f.index].status, model.nodes[f.index].zone].filter(Boolean).join(' · ')
    if (f.kind === 'services') {
      const why = model.services[f.index].why
      if (why === 'noPods') return t('infraMap.why.noPods', { defaultValue: 'No pod matches its selector' })
      if (why === 'externalName') return t('infraMap.why.externalName', { defaultValue: 'It sends to a name outside the cluster' })
      if (why === 'noSelector') return t('infraMap.why.noSelector', { defaultValue: 'It has no selector' })
      if (why === 'podsNotRead') return t('infraMap.why.podsNotRead', { defaultValue: 'The pods of this namespace were not read' })
      return t('infraMap.pods', { defaultValue: '{{count}} pods', count: model.services[f.index].pods.length })
    }
    const e = model.entries[f.index]
    return [
      e.hosts.join(', '),
      e.missing.length ? t('infraMap.missing', { defaultValue: 'Backend not found: {{names}}', names: e.missing.join(', ') }) : '',
      e.unseen.length ? t('infraMap.unseen', { defaultValue: 'Backend not read: {{names}}', names: e.unseen.join(', ') }) : '',
    ].filter(Boolean).join(' · ')
  }

  // the second line: what the object is and where
  const where = (f: Found) => {
    const o = model[f.kind][f.index]
    const place = 'namespace' in o ? o.namespace : model.nodes[f.index].zone
    return [kindName(model, f), place].filter(Boolean).join(' · ')
  }

  const row = (f: Found) => {
    const o = model[f.kind][f.index]
    return (
      <li key={o.id} className="min-w-0">
        <ListItem size="large" align="top" detail={where(f)} suffix={badge(o.state)} aria-current={selected?.kind === f.kind && selected.index === f.index ? 'true' : undefined} onPress={() => onSelect(f)}>
          <span className="line-clamp-2 [overflow-wrap:anywhere]" title={o.name}>{o.name}</span>
        </ListItem>
      </li>
    )
  }

  const problems: Found[] = []
  for (const state of ['error', 'warn'] as const) {
    for (const kind of ['nodes', 'entries', 'services', 'pods'] as const) {
      model[kind].forEach((o, index) => {
        if (o.state === state) problems.push({ kind, index })
      })
    }
  }

  // each namespace's pods, and the worst of its objects
  const namespaces = new Map<string, { pods: number; error: boolean; warn: boolean; unknown: boolean }>()
  for (const [list, counts] of [[model.pods, true], [model.services, false], [model.entries, false]] as const) {
    for (const o of list) {
      let n = namespaces.get(o.namespace)
      if (!n) namespaces.set(o.namespace, (n = { pods: 0, error: false, warn: false, unknown: false }))
      if (counts) n.pods++
      if (o.state !== 'ok') n[o.state] = true
    }
  }
  const sign = ({ error, warn, unknown }: { error: boolean; warn: boolean; unknown: boolean }) => {
    if (error || warn) return (
      <span className={`inline-flex w-2.5 justify-center text-xs font-bold leading-[1.375rem] ${error ? 'text-fg-critical' : 'text-fg-warning'}`}>
        <span aria-hidden="true">{error ? '✕' : '▲'}</span>
        <span className="sr-only">{states[error ? 'error' : 'warn']}</span>
      </span>
    )
    // the pale outlined square of the key under the map
    if (unknown) return (
      <>
        <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 rounded-sm border border-stroke-neutral-contrast" style={{ background: greyCss('unknown', dark) }} />
        <span className="sr-only">{states.unknown}</span>
      </>
    )
    return <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 rounded-sm bg-bg-neutral-solid-muted opacity-50" />
  }

  const current = selected ? model[selected.kind][selected.index] : null
  const related: Found[] = []
  if (selected) {
    const r = relatedTo(model, selected)
    for (const kind of ['nodes', 'entries', 'services', 'pods'] as const) {
      for (const index of r[kind]) if (kind !== selected.kind || index !== selected.index) related.push({ kind, index })
    }
  }

  return (
    <aside className="flex min-w-0 flex-col rounded-r4 border border-stroke-neutral-muted bg-bg-layer-default py-2 min-[820px]:max-h-[calc(100vh-180px-var(--app-bar-h,0px))] min-[820px]:w-80 min-[820px]:shrink-0 min-[820px]:self-start min-[820px]:overflow-y-auto" aria-label={t('infraMap.list', { defaultValue: 'Map as a list' })}>
      <div aria-live="polite">
      {selected && current && (
        <section className="shrink-0" data-testid="infra-map-selected">
          <div className="flex items-start gap-3 px-4 pt-2">
            <div className="min-w-0 flex-1">
              <h2 className="text-t6 font-bold text-fg-neutral [overflow-wrap:anywhere]">{current.name}</h2>
              <p className="text-t3 text-fg-neutral-muted [overflow-wrap:anywhere]">{where(selected)}</p>
            </div>
            {badge(current.state)}
          </div>
          {about(selected) && <p className="px-4 pt-2 text-sm text-fg-neutral [overflow-wrap:anywhere]">{about(selected)}</p>}
          <div className="flex flex-wrap items-center gap-3 px-4 py-2">
            <ActionButton
              size="small"
              onClick={() => open({ kind: kindName(model, selected), name: current.name, namespace: 'namespace' in current ? current.namespace : undefined })}
            >
              {t('infraMap.details', { defaultValue: 'Details' })}
            </ActionButton>
            {selected.kind === 'nodes' && (
              <LinkButton size="sm" to={`/cluster-view?node=${encodeURIComponent(current.name)}`} className="inline-flex items-center">Open Cluster View</LinkButton>
            )}
            <LinkButton size="sm" onClick={() => onSelect(null)}>{t('infraMap.deselect', { defaultValue: 'Deselect' })}</LinkButton>
          </div>
          {podLinesLeft > 0 && (
            <p className="px-4 pb-2 text-xs text-fg-neutral-muted">{t('infraMap.linesLeft', { defaultValue: '{{count}} pod lines are not drawn', count: podLinesLeft })}</p>
          )}
          {related.length > 0 && <Rows key={`${selected.kind}/${selected.index}`} rows={related} step={RELATED_ROWS} row={row} />}
          <Divider className="mx-4 my-2 !w-auto" />
        </section>
      )}
      </div>
      <section className="shrink-0" data-testid="infra-map-problems">
        <ListHeader as="h2" variant="boldSolid">{t('infraMap.problems', { defaultValue: 'Problems' })}<Count>{problems.length}</Count></ListHeader>
        {problems.length === 0 && <p className="px-4 pb-2 text-sm text-fg-neutral-muted">{t('infraMap.noProblems', { defaultValue: 'None in what was read' })}</p>}
        <Rows rows={problems} step={ROWS} row={row} />
      </section>
      <Divider className="mx-4 my-2 !w-auto" />
      <section className="shrink-0" data-testid="infra-map-namespaces">
        <ListHeader as="h2" variant="boldSolid">{t('infraMap.namespaces', { defaultValue: 'Namespaces' })}<Count>{namespaces.size}</Count></ListHeader>
        <ul>
          {[...namespaces].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => (
            <li key={name}>
              <ListItem
                size="large"
                align="top"
                prefix={<span className="inline-flex w-2.5 justify-center">{sign(n)}</span>}
                suffix={<span className="text-t3 text-fg-neutral-muted">{t('infraMap.pods', { defaultValue: '{{count}} pods', count: n.pods })}</span>}
                onPress={() => onNamespace(name)}
              >
                <span className="line-clamp-2 [overflow-wrap:anywhere]" title={name}>{name}</span>
              </ListItem>
            </li>
          ))}
        </ul>
      </section>
      <Divider className="mx-4 mt-2 !w-auto" />
      {(
        [
          ['entries', 'Ingresses, HTTPRoutes'],
          ['services', 'Services'],
          ['nodes', t('infraMap.nodes', { defaultValue: 'Nodes' })],
        ] as const
      ).filter(([kind]) => model[kind].length > 0).map(([kind, title], i, all) => (
          <div key={kind} className="shrink-0">
            {/* the part draws a line under itself: none under the last, which the card ends */}
            <Accordion variant="inline" className={i === all.length - 1 ? 'mx-4 !border-b-0' : 'mx-4'} title={<span className="font-bold">{title}<Count>{model[kind].length}</Count></span>} summaryProps={{ 'data-testid': `infra-map-list-${kind}` }}>
              <div className="-mx-4">
                <Rows rows={model[kind].map((_, index) => ({ kind, index }))} step={ROWS} row={row} />
              </div>
            </Accordion>
          </div>
      ))}
      {entryLinesLeft > 0 && (
        <p className="px-4 pt-2 text-xs text-fg-neutral-muted">{t('infraMap.entryLinesLeft', { defaultValue: 'Ingress and HTTPRoute lines not drawn: {{count}}', count: entryLinesLeft })}</p>
      )}
    </aside>
  )
}
