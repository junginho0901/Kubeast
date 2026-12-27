import { useState, useEffect, useDeferredValue, useCallback, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { searchSeed } from '@/components/goto/searchSeed'
import { Search, RefreshCw, AlertCircle, Database, AlertTriangle } from '@/components/ui/icons'
import { BetaTag } from '@/components/BetaTag'
import { ActionButton } from '@/components/ui/ActionButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import { ResultSection } from '@/components/ui/ResultSection'
import Select from '@/components/ui/Select'
import { api } from '@/services/api'
import ResourceTypePicker, { ResourceTypeOption } from '@/components/search/ResourceTypePicker'
import { NON_LISTABLE } from '@/components/search/nonListable'
import { flattenApiResources } from '@/components/search/apiResources'
import SearchQueryEditor from '@/components/search/SearchQueryEditor'
import SearchResultTable from '@/components/search/SearchResultTable'
import SearchExamples from '@/components/search/SearchExamples'
import SearchSettings from '@/components/search/SearchSettings'
import SavedSearches from '@/components/search/SavedSearches'
import type { SavedSearch } from '@/components/search/savedSearchStore'
import { rememberPrinterStatus, searchWithExpression, toSearchResult, SearchResult } from '@/components/search/searchEngine'
import { earlierItems, mergeStoppedList } from '@/components/search/searchReadGaps'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { searchLayer, searchShown, type Searched } from '@/components/search/searchShown'
import { useAIContext } from '@/hooks/useAIContext'
import { failureText } from '@/utils/failureText'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'
import { Callout } from '@/components/ui/Callout'
import { everyUntilRefused } from '@/services/queryDefaults'

const STORAGE_KEY_RESOURCES = 'advanced-search-resources'
const NO_RESULTS: SearchResult[] = []

export default function AdvancedSearch() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { currentCluster } = useCluster()
  // a grant limited to namespaces lists them in the order it names them (mergeStoppedList)
  const { clusterNamespaces } = usePermission()

  const [selectedResources, setSelectedResources] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_RESOURCES)
      if (stored) {
        const parsed = JSON.parse(stored) as string[]
        const cleaned = parsed.filter(r => !NON_LISTABLE.has(r))
        return new Set(cleaned.length > 0 ? cleaned : ['pods', 'deployments', 'services'])
      }
      return new Set(['pods', 'deployments', 'services'])
    } catch { return new Set(['pods', 'deployments', 'services']) }
  })

  const [rawQuery, setRawQuery] = useState('')

  const [namespace, setNamespace] = useState<string>('')
  const [maxItemsPerResource, setMaxItemsPerResource] = useState(10_000)
  const [refetchIntervalMs, setRefetchIntervalMs] = useState(0)

  const deferredQuery = useDeferredValue(rawQuery)

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_RESOURCES, JSON.stringify([...selectedResources]))
  }, [selectedResources])

  // An address from the Go to window (?q=, ?types=, ?namespace=) fills the page once each time it changes.
  const { search: addressSearch } = useLocation()
  // It fills when q, types or namespace of the address change, not when the drawer's `detail` is added or removed: a
  // search the person has edited since stays as edited.
  const seed = searchSeed(addressSearch)
  const seedKey = seed ? JSON.stringify([seed.q ?? null, seed.types ?? null, seed.namespace ?? null]) : ''
  useEffect(() => {
    const s = seedKey ? (JSON.parse(seedKey) as [string | null, string[] | null, string | null]) : null
    if (!s) return
    if (s[1]) setSelectedResources(new Set(s[1]))
    if (s[2] !== null) setNamespace(s[2])
    if (s[0] !== null) setRawQuery(s[0])
  }, [seedKey])

  // Fetch namespace list
  const { data: namespaces } = useQuery({
    queryKey: ['search-namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30_000,
  })

  // Fetch dynamic API resources for the picker
  const { data: apiResources } = useQuery({
    queryKey: ['search-api-resources'],
    queryFn: () => api.getApiResources(),
    staleTime: 120_000,
  })

  const extraResources = useMemo<ResourceTypeOption[]>(
    () => (Array.isArray(apiResources) ? flattenApiResources(apiResources) : []),
    [apiResources],
  )

  const resourceTypes = useMemo(() => [...selectedResources], [selectedResources])

  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => { abortRef.current?.abort() }
  }, [])

  // Fetch resources
  const searchKey = ['search-resources', currentCluster, resourceTypes.sort().join(','), namespace, maxItemsPerResource]
  const {
    data: fetchResult,
    isLoading: isLoadingResources,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: searchKey,
    queryFn: async ({ signal }) => {
      // the earlier read of this same search (cluster, namespace, types and limit), whose objects of a type stay when this read of the type fails
      const earlier = queryClient.getQueryData<{ byType?: Record<string, unknown[]> }>(searchKey)
      const byType: Record<string, unknown[]> = {}
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      signal?.addEventListener('abort', () => controller.abort())

      const items: Record<string, unknown>[] = []
      // loaded: the objects the list gave before it failed on a later page
      const errors: { type: string; error: string; loaded?: number; kept?: number }[] = []
      // the cluster refused Kubeast's credentials: the page says so in words, not only as a count of failed types
      let refused = ''
      const cut: { type: string; limit: number; remaining?: number }[] = []
      // ConfigMaps answered with parts of their values hidden: the search does not find what was hidden
      let hiddenConfigMaps = 0

      // every selected type on every read, so a type that failed once is tried and reported again
      const CONCURRENCY = 4
      for (let i = 0; i < resourceTypes.length; i += CONCURRENCY) {
        if (controller.signal.aborted) break
        const batch = resourceTypes.slice(i, i + CONCURRENCY)
        const fetches = batch.map(async (type) => {
          try {
            const resp = await api.searchResources(type, namespace || undefined, controller.signal, maxItemsPerResource)
            const extractItems = (obj: any): any[] => {
              if (Array.isArray(obj)) return obj
              if (obj && typeof obj === 'object') {
                const inner = obj.data && typeof obj.data === 'object' ? obj.data : obj
                if (Array.isArray(inner.items)) {
                  const listKind = (inner.kind as string) ?? ''
                  const itemKind = listKind.endsWith('List') ? listKind.slice(0, -4) : listKind
                  const apiVersion = (inner.apiVersion as string) ?? ''
                  const printed: unknown[] = Array.isArray(inner.printer_status) ? inner.printer_status : []
                  return inner.items.map((it: any, i: number) => {
                    const item = { ...it, kind: it.kind || itemKind, apiVersion: it.apiVersion || apiVersion }
                    if (typeof printed[i] === 'string') rememberPrinterStatus(item, printed[i] as string)
                    return item
                  })
                }
              }
              return []
            }
            const got = extractItems(resp)
            hiddenConfigMaps += resp?.hidden_configmaps ?? 0
            // the server ends a list that fails on a later page with truncated and error: a failure, not the limit
            if (resp?.error) {
              const was = earlierItems(earlier, type, String(resp.error))
              if (was) {
                // the pages just read stay, and so do the earlier objects of the type they did not repeat
                const merged = mergeStoppedList(got as Record<string, unknown>[], was as Record<string, unknown>[], clusterNamespaces)
                items.push(...merged.items)
                byType[type] = merged.items
                errors.push({ type, error: String(resp.error), loaded: got.length, kept: merged.kept })
              } else {
                items.push(...got)
                if (got.length > 0) byType[type] = got
                errors.push({ type, error: String(resp.error), loaded: got.length })
              }
            } else {
              items.push(...got)
              byType[type] = got
              if (resp?.truncated) cut.push({ type, limit: resp.limit, remaining: resp.remaining })
            }
          } catch (err: any) {
            if (err?.name === 'CanceledError' || err?.name === 'AbortError') return
            if (isClusterCredentialsRefused(err)) refused = failureText(err)
            const kept = earlierItems(earlier, type, err)
            if (kept) {
              items.push(...(kept as Record<string, unknown>[]))
              byType[type] = kept
              errors.push({ type, error: failureText(err), kept: kept.length })
            } else {
              errors.push({ type, error: failureText(err) })
            }
          }
        })
        await Promise.all(fetches)
      }

      // each type is cut to the limit by the server (`limit`), and two types of one Kind name are two lists; the
      // notices list the types in the order chosen, not in the order the answers came
      const order = (a: { type: string }, b: { type: string }) => resourceTypes.indexOf(a.type) - resourceTypes.indexOf(b.type)
      // what the read listed goes with it, so a search over it says which namespace and types its results come from
      return { refused, items, byType, errors: errors.sort(order), cut: cut.sort(order), hiddenConfigMaps, namespace, types: [...resourceTypes] }
    },
    enabled: resourceTypes.length > 0,
    staleTime: 30_000,
    refetchInterval: refetchIntervalMs > 0 ? everyUntilRefused(refetchIntervalMs) : false,
  })

  const items = useMemo(() => fetchResult?.items ?? [], [fetchResult])
  const fetchErrors = fetchResult?.errors ?? []
  const cutTypes = fetchResult?.cut ?? []
  const hiddenConfigMaps = fetchResult?.hiddenConfigMaps ?? 0

  // Strip managedFields for autocomplete perf
  const jsonItems = useMemo(() => {
    return items.map(it => {
      const copy = { ...it }
      const meta = copy.metadata as Record<string, unknown> | undefined
      if (meta) {
        const { managedFields: _, ...rest } = meta
        copy.metadata = rest
      }
      return copy
    })
  }, [items])

  // The last finished search, with the expression and the read it answers: until a search of the expression in the box
  // over the objects read now finishes, the page says it is searching instead of showing the results of the one before.
  const [searched, setSearched] = useState<Searched | null>(null)

  // an empty read is searched too: the expression is read before the objects, so one that cannot be read says why
  useEffect(() => {
    if (!deferredQuery.trim() || !fetchResult) return
    const cancelToken = { current: false }
    searchWithExpression(fetchResult.items, deferredQuery, cancelToken).then(({ results, timeMs, unreadable }) => {
      if (!cancelToken.current) {
        setSearched({ query: deferredQuery, over: fetchResult, namespace: fetchResult.namespace, types: fetchResult.types, results: results.map(toSearchResult), timeMs, unreadable })
      }
    })
    return () => { cancelToken.current = true }
  }, [deferredQuery, fetchResult])

  // the table draws behind the typing; the record is deferred whole, so its results never pass for another expression's
  const deferredSearched = useDeferredValue(searched)
  const shown = searchShown(deferredSearched, deferredQuery, fetchResult)
  const isSearching = shown.state === 'searching'
  const shownResults = shown.state === 'done' ? shown.results : NO_RESULTS

  // 플로팅 AI 위젯용 스냅샷 — the results with their own expression, namespace and types
  const aiSnapshot = useMemo(
    () => searchLayer(searched, rawQuery, { namespace, types: Array.from(selectedResources), read: fetchResult }),
    [searched, rawQuery, namespace, selectedResources, fetchResult],
  )

  useAIContext(aiSnapshot, [aiSnapshot])

  const handleExampleSelect = useCallback((types: string[], query: string) => {
    if (types.length > 0) {
      setSelectedResources(new Set(types))
    }
    setRawQuery(query)
  }, [])

  // A saved search brings back its expression, its resource types (the listable ones) and its namespace.
  const handleSavedLoad = useCallback((s: SavedSearch) => {
    const types = s.resources.filter((r) => !NON_LISTABLE.has(r))
    if (types.length > 0) setSelectedResources(new Set(types))
    setNamespace(s.namespace)
    setRawQuery(s.query)
  }, [])

  const showResults = shownResults.length > 0
  const showExamples = !deferredQuery.trim()

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] max-w-[1200px] mx-auto">
      {/* Header */}
      <PageHead
        className="items-center"
        title={
          <span className="flex items-center gap-3">
            <Search className="w-7 h-7 text-fg-neutral-muted" />
            {t('advancedSearch.title', 'Advanced Search')}
            <BetaTag label={t('common.beta', 'Beta')} size="md" />
          </span>
        }
        description={t('advancedSearch.subtitle', 'Search across Kubernetes resources using JavaScript expressions')}
        actions={
          <ActionButton loading={isFetching} onClick={() => refetch()} disabled={isFetching} prefixIcon={<RefreshCw className="w-4 h-4" />}>
            {t('advancedSearch.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      {/* Toolbar */}
      <div className="flex items-center gap-3 flex-wrap">
        <ResourceTypePicker
          selected={selectedResources}
          onChange={setSelectedResources}
          extraResources={extraResources}
        />

        <SearchSettings
          maxItemsPerResource={maxItemsPerResource}
          setMaxItemsPerResource={setMaxItemsPerResource}
          refetchIntervalMs={refetchIntervalMs}
          setRefetchIntervalMs={setRefetchIntervalMs}
        />

        {/* Namespace filter */}
        <Select
          size="small"
          className="min-w-48 max-w-xs"
          testId="advanced-search-namespace"
          value={namespace}
          onChange={setNamespace}
          options={[
            { value: '', label: t('advancedSearch.allNamespaces', 'All namespaces') },
            ...(namespaces ?? []).map(ns => ({ value: ns.name, label: ns.name })),
          ]}
        />

        <SavedSearches query={rawQuery} resources={selectedResources} namespace={namespace} onLoad={handleSavedLoad} />

        {/* Item count + errors */}
        <div className="ml-auto flex items-center gap-3 text-xs">
          <span className="flex items-center gap-1.5 text-fg-neutral-subtle">
            {(isLoadingResources || isFetching) ? (
              <ProgressCircle size={14} tone="brand" />
            ) : (
              <Database className="w-3.5 h-3.5" />
            )}
            {isLoadingResources ? (
              t('advancedSearch.loading', 'Loading resources…')
            ) : isFetching ? (
              t('advancedSearch.refreshing', 'Refreshing… ({{count}} loaded)', { count: items.length })
            ) : (
              t('advancedSearch.loaded', '{{count}} items loaded', { count: items.length })
            )}
          </span>
          {cutTypes.length > 0 && (
            <span
              className="flex items-center gap-1 text-fg-warning cursor-help"
              data-testid="search-truncated"
              title={cutTypes.map(c => `${c.type}: ${c.limit.toLocaleString('en-US')}${c.remaining ? ` (+${c.remaining.toLocaleString('en-US')})` : ''}`).join(', ')}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              {t('advancedSearch.truncated', '{{types}}: the first {{limit}} only: choose a namespace to search the rest', {
                types: cutTypes.map(c => c.type).join(', '),
                limit: cutTypes[0].limit.toLocaleString('en-US'),
              })}
            </span>
          )}
          {hiddenConfigMaps > 0 && (
            <span className="text-fg-neutral-subtle" data-testid="search-hidden">
              {t('advancedSearch.hiddenConfigMaps', { total: hiddenConfigMaps })}
            </span>
          )}
          {fetchErrors.length > 0 && (
            <span
              className="flex items-center gap-1 text-fg-warning cursor-help"
              data-testid="search-failed"
              title={fetchErrors.map(e => `${e.type}: ${e.loaded === undefined ? e.error : t('advancedSearch.stoppedAt', { count: e.loaded, error: e.error })}`).join(', ')}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              {t('advancedSearch.someErrors', '{{count}} failed', { count: fetchErrors.length })}
            </span>
          )}
          {fetchErrors.some(e => e.kept !== undefined) && (
            <span className="flex items-center gap-1 text-fg-warning" data-testid="search-stale">
              <AlertTriangle className="w-3.5 h-3.5" />
              {t('advancedSearch.stale', '{{types}}: not read again, showing the objects of the earlier read', {
                types: fetchErrors.filter(e => e.kept !== undefined).map(e => `${e.type} (${e.kept})`).join(', '),
              })}
            </span>
          )}
        </div>
      </div>

      {fetchResult?.refused && <Callout tone="critical" role="alert" data-testid="search-refused">{fetchResult.refused}</Callout>}

      {/* Query Editor (with Monaco autocomplete) */}
      <SearchQueryEditor
        value={rawQuery}
        onChange={setRawQuery}
        onClear={() => setRawQuery('')}
        isSearching={isSearching}
        resultCount={deferredQuery.trim() && shown.state !== 'unreadable' ? shownResults.length : null}
        totalCount={items.length}
        searchTimeMs={shown.state === 'done' ? shown.timeMs : null}
        items={jsonItems}
      />

      {/* Loading overlay */}
      {isLoadingResources && (
        <LoadingSection label={
          <>
            <span className="block">{t('advancedSearch.loadingData', 'Loading {{count}} resource types…', { count: resourceTypes.length })}</span>
            <span className="block text-xs">{t('advancedSearch.loadingHint', 'This may take a while if there are many resources.')}</span>
          </>
        } />
      )}

      {/* Results or Examples */}
      {!isLoadingResources && showResults && (
        <SearchResultTable results={shownResults} cut={cutTypes} failed={fetchErrors.map((e) => e.type)} />
      )}

      {!isLoadingResources && showExamples && (
        <SearchExamples onSelect={handleExampleSelect} />
      )}

      {/* The expression could not be read: why, in place of a count */}
      {!isLoadingResources && shown.state === 'unreadable' && (
        <ResultSection
          data-testid="search-unreadable"
          icon={<AlertTriangle className="text-fg-warning" />}
          title={t('advancedSearch.unreadable', 'The expression could not be read: {{reason}}', { reason: shown.reason })}
        />
      )}

      {/* No results message */}
      {!isLoadingResources && shown.state === 'done' && shown.results.length === 0 && (
        <ResultSection size="medium"
          icon={<AlertCircle />}
          title={t('advancedSearch.noResults', 'No resources match your query.')}
          description={t('advancedSearch.noResultsHint', 'Check your expression syntax or try a different query')}
        />
      )}

      {/* No resources selected */}
      {selectedResources.size === 0 && (
        <ResultSection icon={<Search />} title={t('advancedSearch.noResources', 'Select resource types to search')} />
      )}
    </PageShell>
  )
}
