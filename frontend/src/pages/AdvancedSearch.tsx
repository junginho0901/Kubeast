import { useState, useEffect, useDeferredValue, useCallback, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { searchSeed } from '@/components/goto/searchSeed'
import { Search, RefreshCw, AlertCircle, Database, AlertTriangle, Loader2 } from 'lucide-react'
import { BetaTag } from '@/components/BetaTag'
import CustomDropdown from '@/components/CustomDropdown'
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
      const cut: { type: string; limit: number; remaining?: number }[] = []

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
      return { items, byType, errors: errors.sort(order), cut: cut.sort(order), namespace, types: [...resourceTypes] }
    },
    enabled: resourceTypes.length > 0,
    staleTime: 30_000,
    refetchInterval: refetchIntervalMs > 0 ? everyUntilRefused(refetchIntervalMs) : false,
  })

  const items = useMemo(() => fetchResult?.items ?? [], [fetchResult])
  const fetchErrors = fetchResult?.errors ?? []
  const cutTypes = fetchResult?.cut ?? []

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
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4 max-w-[1200px] mx-auto">
      {/* Header */}
      <div className="page-head items-center">
        <div>
          <h1 className="text-3xl font-semibold text-ink flex items-center gap-3">
            <Search className="w-7 h-7 text-slate-400" />
            {t('advancedSearch.title', 'Advanced Search')}
            <BetaTag label={t('common.beta', 'Beta')} size="md" />
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {t('advancedSearch.subtitle', 'Search across Kubernetes resources using JavaScript expressions')}
          </p>
        </div>
        <button
          onClick={() => refetch()}
          disabled={isFetching}
          className="btn btn-secondary flex items-center gap-2 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${isFetching ? 'animate-spin' : ''}`} />
          {t('advancedSearch.refresh', 'Refresh')}
        </button>
      </div>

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
        <CustomDropdown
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
          <span className="flex items-center gap-1.5 text-slate-500">
            {(isLoadingResources || isFetching) ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-primary-400" />
            ) : (
              <Database className="w-3.5 h-3.5" />
            )}
            {isLoadingResources ? (
              t('advancedSearch.loading', 'Loading resources...')
            ) : isFetching ? (
              t('advancedSearch.refreshing', 'Refreshing... ({{count}} loaded)', { count: items.length })
            ) : (
              t('advancedSearch.loaded', '{{count}} items loaded', { count: items.length })
            )}
          </span>
          {cutTypes.length > 0 && (
            <span
              className="flex items-center gap-1 text-amber-400 cursor-help"
              data-testid="search-truncated"
              title={cutTypes.map(c => `${c.type}: ${c.limit.toLocaleString('en-US')}${c.remaining ? ` (+${c.remaining.toLocaleString('en-US')})` : ''}`).join(', ')}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              {t('advancedSearch.truncated', '{{types}}: the first {{limit}} only — choose a namespace to search the rest', {
                types: cutTypes.map(c => c.type).join(', '),
                limit: cutTypes[0].limit.toLocaleString('en-US'),
              })}
            </span>
          )}
          {fetchErrors.length > 0 && (
            <span
              className="flex items-center gap-1 text-amber-400 cursor-help"
              data-testid="search-failed"
              title={fetchErrors.map(e => `${e.type}: ${e.loaded === undefined ? e.error : t('advancedSearch.stoppedAt', { count: e.loaded, error: e.error })}`).join(', ')}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              {t('advancedSearch.someErrors', '{{count}} failed', { count: fetchErrors.length })}
            </span>
          )}
          {fetchErrors.some(e => e.kept !== undefined) && (
            <span className="flex items-center gap-1 text-amber-400" data-testid="search-stale">
              <AlertTriangle className="w-3.5 h-3.5" />
              {t('advancedSearch.stale', '{{types}}: not read again, showing the objects of the earlier read', {
                types: fetchErrors.filter(e => e.kept !== undefined).map(e => `${e.type} (${e.kept})`).join(', '),
              })}
            </span>
          )}
        </div>
      </div>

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
        <div className="flex flex-col items-center justify-center gap-3 py-16">
          <Loader2 className="w-8 h-8 animate-spin text-primary-400" />
          <p className="text-sm text-slate-400">
            {t('advancedSearch.loadingData', 'Loading {{count}} resource types...', { count: resourceTypes.length })}
          </p>
          <p className="text-xs text-slate-400">
            {t('advancedSearch.loadingHint', 'This may take a moment for large clusters')}
          </p>
        </div>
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
        <div className="flex flex-col items-center gap-2 py-12 text-amber-400" data-testid="search-unreadable">
          <AlertTriangle className="w-8 h-8" />
          <p className="text-sm">{t('advancedSearch.unreadable', 'The expression could not be read: {{reason}}', { reason: shown.reason })}</p>
        </div>
      )}

      {/* No results message */}
      {!isLoadingResources && shown.state === 'done' && shown.results.length === 0 && (
        <div className="flex flex-col items-center gap-2 py-12 text-slate-500">
          <AlertCircle className="w-8 h-8" />
          <p className="text-sm">{t('advancedSearch.noResults', 'No resources match your query')}</p>
          <p className="text-xs text-slate-400">
            {t('advancedSearch.noResultsHint', 'Check your expression syntax or try a different query')}
          </p>
        </div>
      )}

      {/* No resources selected */}
      {selectedResources.size === 0 && (
        <div className="flex flex-col items-center gap-2 py-12 text-slate-500">
          <Search className="w-8 h-8" />
          <p className="text-sm">{t('advancedSearch.noResources', 'Select resource types to search')}</p>
        </div>
      )}
    </div>
  )
}
