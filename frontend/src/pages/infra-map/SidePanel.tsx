// The map as a list: what is selected, what has a problem, the namespaces, every Ingress, HTTPRoute, Service and node,
// and which layers are drawn.
// It is what the keyboard and a screen reader read; the canvas adds nothing to it.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { LinkButton } from '@/components/ui/LinkButton'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { namespaceSeries, type InfraMapModel, type MapState } from './model'
import { relatedTo, type Found, type Kind } from './view'

/** rows a list shows before "Show more", and how many more each press adds */
const ROWS = 100
const RELATED_ROWS = 30
const KIND_OF: Record<Exclude<Kind, 'entries'>, string> = { pods: 'Pod', nodes: 'Node', services: 'Service' }
const TONE: Record<MapState, string> = { ok: 'text-fg-neutral-muted', unknown: 'text-fg-neutral-muted', warn: 'text-fg-warning', error: 'text-fg-critical' }

const kindName = (model: InfraMapModel, f: Found) => (f.kind === 'entries' ? model.entries[f.index].kind : KIND_OF[f.kind])

function Rows({ rows, step, row }: { rows: Found[]; step: number; row: (f: Found) => React.ReactNode }) {
  const { t } = useTranslation()
  const [count, setCount] = useState(step)
  return (
    <>
      <ul className="flex flex-col gap-1">{rows.slice(0, count).map(row)}</ul>
      {rows.length > count && (
        <LinkButton size="sm" onClick={() => setCount(count + step)}>
          {t('infraMap.showMore', { defaultValue: 'Show more ({{count}} left)', count: rows.length - count })}
        </LinkButton>
      )}
    </>
  )
}

interface Props {
  model: InfraMapModel
  selected: Found | null
  onSelect: (found: Found | null) => void
  onNamespace: (namespace: string) => void
  shown: { services: boolean; entries: boolean }
  onShown: (shown: { services: boolean; entries: boolean }) => void
  podLinesLeft: number
  entryLinesLeft: number
}

export default function SidePanel({ model, selected, onSelect, onNamespace, shown, onShown, podLinesLeft, entryLinesLeft }: Props) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()

  const states: Record<MapState, string> = {
    ok: t('infraMap.state.ok', { defaultValue: 'OK' }),
    warn: t('infraMap.state.warn', { defaultValue: 'Warning' }),
    error: t('infraMap.state.error', { defaultValue: 'Error' }),
    unknown: t('infraMap.state.unknown', { defaultValue: 'Unknown' }),
  }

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

  const row = (f: Found) => {
    const o = model[f.kind][f.index]
    return (
      <li key={o.id} className="min-w-0">
        <LinkButton tone="neutral" size="sm" className="max-w-full text-left break-all" aria-current={selected?.kind === f.kind && selected.index === f.index ? 'true' : undefined} onClick={() => onSelect(f)}>
          {kindName(model, f)} {'namespace' in o ? `${o.namespace}/` : ''}{o.name}
        </LinkButton>{' '}
        <span className={`text-xs ${TONE[o.state]}`}>{states[o.state]}</span>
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

  const namespaces = new Map<string, number>()
  for (const p of model.pods) namespaces.set(p.namespace, (namespaces.get(p.namespace) ?? 0) + 1)
  for (const s of model.services) if (!namespaces.has(s.namespace)) namespaces.set(s.namespace, 0)

  const current = selected ? model[selected.kind][selected.index] : null
  const related: Found[] = []
  if (selected) {
    const r = relatedTo(model, selected)
    for (const kind of ['nodes', 'entries', 'services', 'pods'] as const) {
      for (const index of r[kind]) if (kind !== selected.kind || index !== selected.index) related.push({ kind, index })
    }
  }

  return (
    <aside className="flex min-w-0 flex-col gap-4 min-[820px]:max-h-[calc(100vh-200px-var(--app-bar-h,0px))] min-[820px]:w-80 min-[820px]:overflow-y-auto" aria-label={t('infraMap.list', { defaultValue: 'Map as a list' })}>
      <div aria-live="polite" className="empty:-mb-4">
      {selected && current && (
        <section className="rounded-r4 border border-stroke-neutral-muted bg-bg-layer-default p-3" data-testid="infra-map-selected">
          <h2 className="text-sm font-bold text-fg-neutral break-all">{kindName(model, selected)} {current.name}</h2>
          {'namespace' in current && <p className="text-xs text-fg-neutral-muted break-all">{current.namespace}</p>}
          <p className={`text-sm ${TONE[current.state]}`}>{states[current.state]}</p>
          <p className="text-sm text-fg-neutral break-all">{about(selected)}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <ActionButton
              size="small"
              onClick={() => open({ kind: kindName(model, selected), name: current.name, namespace: 'namespace' in current ? current.namespace : undefined })}
            >
              {t('infraMap.details', { defaultValue: 'Details' })}
            </ActionButton>
            {selected.kind === 'nodes' && (
              <LinkButton size="sm" to={`/cluster-view?node=${encodeURIComponent(current.name)}`}>Open Cluster View</LinkButton>
            )}
            <LinkButton size="sm" onClick={() => onSelect(null)}>{t('infraMap.deselect', { defaultValue: 'Deselect' })}</LinkButton>
          </div>
          {podLinesLeft > 0 && (
            <p className="mt-2 text-xs text-fg-neutral-muted">{t('infraMap.linesLeft', { defaultValue: '{{count}} pod lines are not drawn', count: podLinesLeft })}</p>
          )}
          {related.length > 0 && (
            <div className="mt-2">
              <Rows key={`${selected.kind}/${selected.index}`} rows={related} step={RELATED_ROWS} row={row} />
            </div>
          )}
        </section>
      )}
      </div>
      <section data-testid="infra-map-problems">
        <h2 className="mb-1 text-sm font-bold text-fg-neutral">{t('infraMap.problems', { defaultValue: 'Problems' })} ({problems.length})</h2>
        {problems.length === 0 && <p className="text-sm text-fg-neutral-muted">{t('infraMap.noProblems', { defaultValue: 'None in what was read' })}</p>}
        <Rows rows={problems} step={ROWS} row={row} />
      </section>
      <section data-testid="infra-map-namespaces">
        <h2 className="mb-1 text-sm font-bold text-fg-neutral">{t('infraMap.namespaces', { defaultValue: 'Namespaces' })}</h2>
        <ul className="flex flex-col gap-1">
          {[...namespaces].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, count]) => (
            <li key={name} className="flex items-center gap-2">
              <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: `var(--color-series-${namespaceSeries(name)})` }} />
              <LinkButton tone="neutral" size="sm" className="min-w-0 text-left break-all" onClick={() => onNamespace(name)}>{name}</LinkButton>
              <span className="text-xs text-fg-neutral-muted">{t('infraMap.pods', { defaultValue: '{{count}} pods', count })}</span>
            </li>
          ))}
        </ul>
      </section>
      {(
        [
          ['entries', 'Ingresses, HTTPRoutes'],
          ['services', 'Services'],
          ['nodes', t('infraMap.nodes', { defaultValue: 'Nodes' })],
        ] as const
      ).map(([kind, title]) =>
        model[kind].length === 0 ? null : (
          <Accordion key={kind} variant="inline" title={`${title} (${model[kind].length})`} summaryProps={{ 'data-testid': `infra-map-list-${kind}` }}>
            <div className="mt-1">
              <Rows rows={model[kind].map((_, index) => ({ kind, index }))} step={ROWS} row={row} />
            </div>
          </Accordion>
        ),
      )}
      {entryLinesLeft > 0 && (
        <p className="text-xs text-fg-neutral-muted">{t('infraMap.entryLinesLeft', { defaultValue: 'Ingress and HTTPRoute lines not drawn: {{count}}', count: entryLinesLeft })}</p>
      )}
      <section className="flex flex-col gap-1">
        <h2 className="text-sm font-bold text-fg-neutral">{t('infraMap.layers', { defaultValue: 'Layers' })}</h2>
        <Checkbox label="Services" checked={shown.services} onCheckedChange={(services) => onShown({ ...shown, services })} />
        <Checkbox label="Ingresses, HTTPRoutes" checked={shown.entries} onCheckedChange={(entries) => onShown({ ...shown, entries })} />
      </section>
    </aside>
  )
}
