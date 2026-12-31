import { useCallback, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { RefreshCw } from '@/components/ui/icons'
import { BetaTag } from '@/components/BetaTag'
import { RefreshFailure } from '@/components/RefreshFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import Select from '@/components/ui/Select'
import { useAIContext } from '@/hooks/useAIContext'
import { useNamespaceParam } from '@/hooks/useNamespaceParam'
import { usePermission } from '@/hooks/usePermission'
import { api, isForbiddenError } from '@/services/api'
import { failureFields } from '@/utils/aiContext/readFailure'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import { failureText } from '@/utils/failureText'
import { formatTime } from '@/utils/time'
import InfraMapCanvas from './infra-map/InfraMapCanvas'
import { layoutInfraMap } from './infra-map/layout'
import { mapProblems, unreadLayers, type LayerRead, type MapOverLimit } from './infra-map/model'
import { pagePalette } from './infra-map/palette'
import { probe3d, type Probe } from './infra-map/probe'
import SidePanel from './infra-map/SidePanel'
import { buildMap, useInfraMap } from './infra-map/useInfraMap'
import { findSelected, linesOf, relatedTo, type Found } from './infra-map/view'

const OVER: Record<MapOverLimit['what'], string> = { pods: 'Pods', nodes: 'Nodes', services: 'Services', entries: 'Ingresses, HTTPRoutes' }

const MOST_PROBLEMS = 8

export default function InfraMap() {
  const { t } = useTranslation()
  const [namespaceParam, setNamespace] = useNamespaceParam({ multi: false })
  const namespace = namespaceParam === 'all' ? '' : namespaceParam
  const { clusterNamespaces } = usePermission()
  const { data: namespaces } = useQuery({ queryKey: ['namespaces'], queryFn: () => api.getNamespaces(), staleTime: 30000 })
  const { reads, error, retry, refresh, refreshing, failure, readAt } = useInfraMap(namespace, !clusterNamespaces)
  const [params, setParams] = useSearchParams()
  const [shown, setShown] = useState({ services: true, entries: true })

  // what the browser can draw, and whether a person asked for a slow 3D anyway
  const [probe, setProbe] = useState<Probe>(() => probe3d())
  const [anyway, setAnyway] = useState(false)
  const [lost, setLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const draws = probe === 'ok' || (probe === 'slow' && anyway)

  const map = useMemo(() => (reads ? buildMap(reads) : null), [reads])
  const model = map?.over.length ? null : (map?.model ?? null)
  const layout = useMemo(() => (model ? layoutInfraMap(model) : null), [model])
  const selectedId = params.get('selected') ?? ''
  const selected = useMemo(() => (model ? findSelected(model, selectedId) : null), [model, selectedId])
  const related = useMemo(() => (model && selected ? relatedTo(model, selected) : null), [model, selected])
  const lines = useMemo(() => (model ? linesOf(model, related, shown) : { lines: [], podLinesLeft: 0, entryLinesLeft: 0 }), [model, related, shown])
  const colorMode = useColorMode()
  // a colour that cannot be read takes the drawing away, not the list
  const palette = useMemo(() => {
    if (!draws) return null
    try {
      return pagePalette(baseColorMode(colorMode) !== 'light')
    } catch (e) {
      console.error(e)
      return null
    }
  }, [draws, colorMode])

  const select = useCallback(
    (found: Found | null) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          if (found && model) next.set('selected', model[found.kind][found.index].id)
          else next.delete('selected')
          return next
        },
        { replace: true },
      )
    },
    [model, setParams],
  )

  const count = (state: 'error' | 'warn') => (model ? (['nodes', 'pods', 'services', 'entries'] as const).reduce((n, k) => n + model[k].filter((o) => o.state === state).length, 0) : 0)
  const errors = count('error')
  const warnings = count('warn')
  // the chat is told which objects those are, the first ones where there are many
  const problems = model ? mapProblems(model) : []
  const named = problems.slice(0, MOST_PROBLEMS)
  const summary = model
    ? t('infraMap.summary', { defaultValue: '{{nodes}} nodes, {{pods}} pods, {{errors}} errors, {{warnings}} warnings', nodes: model.nodes.length, pods: model.pods.length, errors, warnings })
    : ''
  const notRead = (layer: string, read: LayerRead<unknown>) =>
    'failed' in read
      ? read.failed === 'forbidden'
        ? t('infraMap.layerForbidden', { defaultValue: '{{layer}}: you do not have permission to read them', layer })
        : t('infraMap.layerFailed', { defaultValue: '{{layer}}: could not be read', layer })
      : null
  const notes = reads
    ? [notRead('Nodes', reads.nodes), notRead('Services', reads.services), notRead('Ingresses', reads.ingresses), notRead('HTTPRoutes', reads.routes)].filter(Boolean)
    : []

  const errorTitle = !error ? '' : isForbiddenError(error)
    ? t('common.forbiddenEmpty', { defaultValue: 'You do not have permission to view {{resource}} in this cluster.', resource: 'pods' })
    : t('infraMap.readFailed', { defaultValue: 'Could not read the pods: {{reason}}', reason: failureText(error) })
  const overTitle = !map?.over.length ? '' : namespace
    ? t('infraMap.tooManyInNamespace', { defaultValue: 'Too many to draw in this namespace. Use Cluster View.' })
    : t('infraMap.tooMany', { defaultValue: 'Too many to draw. Choose a namespace, or use Cluster View.' })
  const overLines = (map?.over ?? []).map((o) => ({ what: o.what, text: t('infraMap.over', { defaultValue: '{{what}}: {{count}} (the map draws up to {{limit}})', what: OVER[o.what], count: o.count, limit: o.limit }) }))

  // the chat is told what the page says: the map, why there is none, or why nothing is drawn. ?selected= is sent only when it names an object of the map.
  const unread = reads ? unreadLayers(reads).join(', ') : ''
  const nodesUnread = !!reads && 'failed' in reads.nodes
  const at = `infra map · ${namespace || 'all namespaces'} · `
  useAIContext(
    error
      ? { source: 'base' as const, summary: `${at}${errorTitle}`, data: failureFields('', error) }
      : overTitle
        ? { source: 'base' as const, summary: `${at}${overTitle} ${overLines.map((l) => l.text).join(' · ')}`, data: { over: map?.over } }
        : model
          ? { source: 'base' as const, summary: `${at}${unread ? `not read, so not counted: ${unread} · ` : ''}${nodesUnread ? 'the node count is of the nodes the pods name · ' : ''}${summary}`, data: { selected: selected ? selectedId : null, errors, warnings, ...(named.length ? { problematic_items: named } : {}), ...(problems.length > named.length ? { problematic_scope: `the first ${named.length} only`, problematic_total: problems.length } : {}), ...(unread ? { not_read: unread } : {}) } }
          : null,
    [summary, unread, nodesUnread, namespace, selectedId, !!selected, errorTitle, overTitle, overLines.map((l) => l.text).join(), JSON.stringify(named), problems.length],
  )

  const openClusterView = <LinkButton size="sm" to="/cluster-view" className="inline-flex items-center">Open Cluster View</LinkButton>
  const description = t('infraMap.canvasLabel', { defaultValue: '3D map: {{summary}}. The list beside it has the same objects; Open Cluster View shows one node.', summary })

  return (
    <PageShell>
      <PageHead
        title="Infra Map"
        badge={<BetaTag label={t('common.beta', 'Beta')} size="md" />}
        description={t('infraMap.description', { defaultValue: 'Ingresses, Services, nodes and pods of the cluster in 3D. Read when the screen opens and on Refresh.' })}
        actions={
          <>
            <Select
              size="small"
              ariaLabel={t('infraMap.namespace', { defaultValue: 'Namespace' })}
              testId="infra-map-namespace"
              value={namespace || 'all'}
              onChange={(v) => setNamespace(v)}
              options={[
                { value: 'all', label: t('infraMap.allNamespaces', { defaultValue: 'All namespaces' }) },
                ...(namespaces ?? []).map((n) => ({ value: n.name, label: n.name })),
              ]}
            />
            <ActionButton onClick={() => void refresh()} loading={refreshing} prefixIcon={<RefreshCw className="w-4 h-4" />} data-testid="infra-map-refresh">
              {t('common.refresh', { defaultValue: 'Refresh' })}
            </ActionButton>
            {openClusterView}
          </>
        }
      />
      <RefreshFailure
        failure={failure}
        note={readAt ? t('infraMap.asOf', { defaultValue: 'Shown is what was read at {{time}}.', time: formatTime(new Date(readAt).toISOString()) }) : undefined}
      />
      {error ? (
        <Callout
          tone="critical"
          title={errorTitle}
          action={isForbiddenError(error) ? undefined : <ActionButton size="small" onClick={retry}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>}
        />
      ) : !map ? (
        <LoadingSection />
      ) : map.over.length > 0 || !model || !layout ? (
        <Callout tone="warning" title={overTitle} action={openClusterView} data-testid="infra-map-over">
          {overLines.map((l) => <p key={l.what}>{l.text}</p>)}
        </Callout>
      ) : (
        <>
          {notes.map((note) => <Callout key={note} tone="warning" title={note} />)}
          {probe === 'none' && (
            <Callout tone="warning" title={t('infraMap.noWebgl', { defaultValue: 'This browser cannot draw 3D. The list below has the same objects.' })} action={openClusterView} />
          )}
          {probe === 'slow' && !anyway && (
            <Callout
              tone="warning"
              title={t('infraMap.slow', { defaultValue: 'This browser would draw 3D without a graphics chip, which is slow.' })}
              action={<ActionButton size="small" onClick={() => setAnyway(true)}>{t('infraMap.openAnyway', { defaultValue: 'Open 3D anyway' })}</ActionButton>}
            />
          )}
          {draws && !palette && <Callout tone="warning" title={t('infraMap.noColours', { defaultValue: 'The page colours could not be read, so the map is not drawn.' })} />}
          {lost && (
            <Callout
              tone="warning"
              title={t('infraMap.lost', { defaultValue: 'The browser stopped the 3D drawing.' })}
              action={
                <ActionButton size="small" onClick={() => { setLost(false); setCanvasKey((k) => k + 1) }}>{t('infraMap.reloadMap', { defaultValue: 'Reload map' })}</ActionButton>
              }
            />
          )}
          <div className="flex min-w-0 flex-col gap-3 min-[820px]:flex-row">
            {draws && !lost && palette && (
              <InfraMapCanvas
                key={`${canvasKey}-${anyway}`}
                data={{ model, layout, palette, related, lines: lines.lines, shown }}
                selected={selected}
                label={description}
                strict={!anyway}
                onShown={setShown}
                onSelect={select}
                onUnavailable={() => (anyway ? setProbe('none') : setProbe('slow'))}
                onLost={() => setLost(true)}
              />
            )}
            <SidePanel
              model={model}
              selected={selected}
              onSelect={select}
              onNamespace={setNamespace}
              podLinesLeft={lines.podLinesLeft}
              entryLinesLeft={lines.entryLinesLeft}
            />
          </div>
        </>
      )}
    </PageShell>
  )
}
