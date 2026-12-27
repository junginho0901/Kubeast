import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { ActionButton } from '@/components/ui/ActionButton'
import { Chip } from '@/components/ui/Chip'
import { LinkButton } from '@/components/ui/LinkButton'
import { Flame } from '@/components/ui/icons'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import Select from '@/components/ui/Select'
import SuggestInput from '@/components/ui/SuggestInput'
import { Table, TableBody, TableHead, Td, Th } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { isImeKey } from '@/utils/ime'
import { useObsSources } from '@/hooks/useObsSources'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import '../strings'
import { profileApi, type ProfileFilter, type ProfileSeriesAnswer } from '../api'
import { dashboardQueries } from '../queries'
import { validZone, resolveRange } from '../timeRange'
import FlameChartView from './FlameChartView'
import FlameView from './FlameView'
import { flameChartBlock, flameChartFault, flameChartTooLarge } from './flamechart'
import RangeStrip from './RangeStrip'
import TimeRangePicker from '../TimeRangePicker'
import { readProfilesAddress, writeProfilesAddress } from './address'
import { profileFailure } from './failure'
import { profilesLayer } from './layer'
import { runWindows } from './runWindows'
import { isSkippedTime, useShownZone, useZoneField, zoneLabel } from '../zoneTime'
import { withLabelValue } from './split'
import { FieldSelect, Toggle } from '../edit/controls'
import { deleteFilterPreset, FILTER_PRESET_NAME_MAX, readFilterPresets, saveFilterPreset, type FilterPreset } from './filterPresets'
import {
  changedFunctions, diffTrees, functionRows, groupTree, invertTree, labelDraft, labelPairs, labelsWith, priorRange, rangeParams, sandwichOf, treeOfRender, TREE_NODES_MAX, typeParts, unitText, percent,
  type RenderAnswer,
} from './model'
import { personStorage } from '@/services/personStorage'

const DEFAULT_RANGE = { from: 'now-1h', to: 'now' }
// the label lists are read after the person stops typing for this long, and kept this long
export const LABEL_DEBOUNCE_MS = 250
export const LABEL_STALE_MS = 60_000
const READ_STALE_MS = 60_000

type View = 'table' | 'flame' | 'both'

/** `value` after it has stood still for `ms`: what a read of a typed word waits for. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, ms])
  return v
}

interface Applied {
  nowMs: number
  filter: ProfileFilter
  a: { fromMs: number; toMs: number }
  b: { fromMs: number; toMs: number } | null
  // the press asked for a second range and it was no range
  bBad?: boolean
  // the second profile of a comparison of two values of one label (b is then the first range again); unset: the second range's
  bFilter?: ProfileFilter
  // the label and the two values that bFilter and filter were read with: what the screen and the chat say was compared
  values?: { by: string; a: string; b: string }
}

interface SplitRun {
  filter: ProfileFilter
  by: string
  win: { fromMs: number; toMs: number }
}

// a failed read's status as the layer says it (403 for a refusal)
function classifiedStatus(err: unknown): number | undefined {
  const f = classifyReadFailure(err)
  return f.refused ? 403 : f.status
}

// the type list's failure as the layer says it: the answer's status and the server's reason, which the screen shows too
function typesFailure(err: unknown): { status?: number; reason: string } {
  return { status: classifiedStatus(err), reason: classifyReadFailure(err).reason }
}

// The Profiles screen: one profile type of the cluster's store over a range as a table, a flame graph or both, searchable,
// by self or total time, turned upside down or grouped by package, with a function's sandwich, and compared with a
// second range. Nothing is read until Run: the type list on opening, then one render (two to compare) per Run; the label
// completions wait 250 ms after the last key and are kept a minute.
export default function ProfilesView() {
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  // a link or a reload names the screen's choices (nothing is read until Run)
  const [fromAddress] = useState(() => readProfilesAddress(params))
  const { currentCluster: cluster } = useCluster()
  const obs = useObsSources()
  const choices = obs.profiles.choices
  const [source, setSource] = useState(fromAddress.source)
  // a store an address names counts only while the cluster lists it; any other is the default
  const sourceListed = choices.some((c) => c.name === source)
  const store = (sourceListed ? source : '') || choices.find((c) => c.default)?.name || choices[0]?.name || ''
  const sourceArg = choices.length > 1 ? store : undefined
  const range = { from: params.get('from') ?? DEFAULT_RANGE.from, to: params.get('to') ?? DEFAULT_RANGE.to }
  const [nowMs, setNowMs] = useState(() => Date.now())
  const resolved = resolveRange(range, nowMs, params.get('tz') ?? '')
  const typesRange = resolved ? rangeParams(resolved.fromMs, resolved.toMs) : null

  const types = useQuery({
    queryKey: ['dashboards', 'profiles', 'types', cluster, sourceArg ?? '', typesRange?.start, typesRange?.end],
    queryFn: () => dashboardQueries.run(() => profileApi.types(cluster as string, typesRange as { start: string; end: string }, sourceArg)),
    enabled: !!cluster && !!typesRange,
    staleTime: LABEL_STALE_MS,
    retry: false,
  })

  const [type, setType] = useState(fromAddress.type)
  const typeList = types.data?.types ?? []
  const typeListed = typeList.some((x) => x.id === type)
  const chosenType = (typeListed ? type : '') || (typeList.find((x) => x.id.startsWith('process_cpu:'))?.id ?? typeList[0]?.id ?? '')
  // a link to the screen (a span's "Profiles for this span") names the service and pod to start from
  const [service, setService] = useState(fromAddress.service)
  const [pod, setPod] = useState(fromAddress.pod)
  const [labelText, setLabelText] = useState('')
  const [labels, setLabels] = useState<string[]>(fromAddress.labels)
  // the named filters of this browser: saved from the fields above, and filling them again (Run is what reads)
  const [presets, setPresets] = useState<FilterPreset[]>(() => readFilterPresets(personStorage))
  const [presetName, setPresetName] = useState('')
  const [presetProblem, setPresetProblem] = useState<'name' | 'empty' | 'full' | 'storage' | null>(null)
  const savePreset = () => {
    // a label typed and not yet added is part of the filter the person sees
    const typed = labelsWith(labels, labelText)
    const out = saveFilterPreset(personStorage, presetName, { service, pod, labels: typed })
    if (out.ok) {
      setLabels(typed)
      if (labelPairs(labelText).bad.length === 0) setLabelText('')
      setPresets(out.presets)
      setPresetName('')
      setPresetProblem(null)
    } else setPresetProblem(out.why)
  }
  const applyPreset = (p: FilterPreset) => {
    setService(p.service)
    setPod(p.pod)
    setLabels(p.labels)
    setPresetProblem(null)
  }
  const [view, setView] = useState<View>(fromAddress.view)
  const [valueMode, setValueMode] = useState<'self' | 'total'>(fromAddress.valueMode)
  const [inverted, setInverted] = useState(fromAddress.inverted)
  const [grouped, setGrouped] = useState(fromAddress.grouped)
  const [search, setSearch] = useState(fromAddress.search)
  const [compare, setCompare] = useState(fromAddress.compare)
  const [bFrom, setBFrom] = useState(fromAddress.bFrom)
  const [bTo, setBTo] = useState(fromAddress.bTo)
  const zone = params.get('tz') ?? ''
  useShownZone(zone)
  const bFromField = useZoneField(bFrom, zone, setBFrom)
  const bToField = useZoneField(bTo, zone, setBTo)
  // a second range naming a time the page's clocks skip is not read
  const bFromSkipped = compare && isSkippedTime(bFrom, zone)
  const bToSkipped = compare && isSkippedTime(bTo, zone)
  const [applied, setApplied] = useState<Applied | null>(null)
  const [sandwich, setSandwich] = useState('')
  // the flame chart read, made when its button is pressed
  // `whole` is the range that was read before one step of it, `back` the bar picked there; `focusAt` the bar to focus once drawn
  const [chartRun, setChartRun] = useState<{ filter: ProfileFilter; win: { fromMs: number; toMs: number }; range: string; whole?: { fromMs: number; toMs: number }; back?: number; focusAt?: number } | null>(null)
  // a step's button goes away with its drawing, so the focus moves to the way back
  const wholeRef = useRef<HTMLButtonElement>(null)
  const focusWhole = useRef(false)
  useEffect(() => {
    if (!focusWhole.current || !chartRun?.whole) return
    focusWhole.current = false
    wholeRef.current?.focus()
  }, [chartRun])
  // kept the same across draws: the chart is memoized, and thousands of bars are not drawn again for a typed letter
  const readStep = useCallback((win: { fromMs: number; toMs: number }, at: number) => {
    focusWhole.current = true
    setChartRun((run) => run && { filter: run.filter, range: run.range, win, whole: run.whole ?? run.win, back: run.whole ? run.back : at })
  }, [])
  // the split: the label, the read made when Split is pressed, and the two values picked to compare (read nothing until pressed)
  const [splitBy, setSplitBy] = useState(fromAddress.splitBy)
  const [labelsWanted, setLabelsWanted] = useState(false)
  const [splitRun, setSplitRun] = useState<SplitRun | null>(null)
  const [picked, setPicked] = useState<string[]>(fromAddress.valueA && fromAddress.valueB ? [fromAddress.valueA, fromAddress.valueB] : [])

  // the choices are kept in the address as they change (the history entry is replaced, not added to)
  // the typed words wait for a pause as the label completions do; a store or type the lists do not hold is left out once they are read
  const addrService = useDebounced(service, LABEL_DEBOUNCE_MS)
  const addrPod = useDebounced(pod, LABEL_DEBOUNCE_MS)
  const addrSearch = useDebounced(search, LABEL_DEBOUNCE_MS)
  const addrBFrom = useDebounced(bFrom, LABEL_DEBOUNCE_MS)
  const addrBTo = useDebounced(bTo, LABEL_DEBOUNCE_MS)
  const addrSplitBy = useDebounced(splitBy, LABEL_DEBOUNCE_MS)
  const addrSource = choices.length === 0 || sourceListed ? source : ''
  const addrType = typeList.length === 0 || typeListed ? type : ''
  useEffect(() => {
    const next = writeProfilesAddress(params, { source: addrSource, type: addrType, service: addrService, pod: addrPod, labels, view, valueMode, inverted, grouped, search: addrSearch, compare, bFrom: addrBFrom, bTo: addrBTo, splitBy: addrSplitBy, valueA: picked.length === 2 ? picked[0] : '', valueB: picked.length === 2 ? picked[1] : '' })
    if (next.toString() !== params.toString()) setParams(next, { replace: true })
  }, [params, setParams, addrSource, addrType, addrService, addrPod, labels, view, valueMode, inverted, grouped, addrSearch, compare, addrBFrom, addrBTo, addrSplitBy, picked])

  const draft = labelDraft(useDebounced(labelText, LABEL_DEBOUNCE_MS))
  const completingValue = draft.value !== null && draft.name !== ''
  const completionOn = !!cluster && !!typesRange && draft.name !== '' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(draft.name)
  const names = useQuery({
    queryKey: ['dashboards', 'profiles', 'labels', cluster, sourceArg ?? '', typesRange?.start, chosenType],
    queryFn: () => dashboardQueries.run(() => profileApi.labels(cluster as string, typesRange as { start: string; end: string }, undefined, sourceArg, chosenType)),
    enabled: completionOn && !completingValue && !!chosenType,
    staleTime: LABEL_STALE_MS,
    retry: false,
  })
  const values = useQuery({
    queryKey: ['dashboards', 'profiles', 'labelValues', cluster, sourceArg ?? '', draft.name, typesRange?.start, chosenType],
    queryFn: () => dashboardQueries.run(() => profileApi.labels(cluster as string, typesRange as { start: string; end: string }, draft.name, sourceArg, chosenType)),
    enabled: completionOn && completingValue && !!chosenType,
    staleTime: LABEL_STALE_MS,
    retry: false,
  })
  // the label names of the split box: read once when the box is first used, and kept a minute
  const splitNames = useQuery({
    queryKey: ['dashboards', 'profiles', 'labels', cluster, sourceArg ?? '', typesRange?.start, chosenType],
    queryFn: () => dashboardQueries.run(() => profileApi.labels(cluster as string, typesRange as { start: string; end: string }, undefined, sourceArg, chosenType)),
    enabled: !!cluster && !!typesRange && labelsWanted && !!chosenType,
    staleTime: LABEL_STALE_MS,
    retry: false,
  })
  const series = useQuery<ProfileSeriesAnswer>({
    queryKey: ['dashboards', 'profiles', 'series', cluster, splitRun?.filter, splitRun?.by, splitRun?.win],
    queryFn: ({ signal }) => dashboardQueries.run(() => profileApi.series(cluster as string, (splitRun as SplitRun).filter, (splitRun as SplitRun).by, rangeParams((splitRun as SplitRun).win.fromMs, (splitRun as SplitRun).win.toMs), signal)),
    enabled: !!cluster && !!splitRun,
    staleTime: READ_STALE_MS,
    retry: false,
  })
  // only a Parca store answers a flame chart
  const hasChart = choices.find((c) => c.name === store)?.kind === 'parca'
  const chartBlock = resolved ? flameChartBlock(chosenType, resolved.fromMs, resolved.toMs, pod) : 'range'
  const chart = useQuery({
    queryKey: ['dashboards', 'profiles', 'flamechart', cluster, chartRun?.filter, chartRun?.win],
    queryFn: ({ signal }) => dashboardQueries.run(() => profileApi.flamechart(cluster as string, chartRun!.filter, rangeParams(chartRun!.win.fromMs, chartRun!.win.toMs), signal)),
    enabled: !!cluster && !!chartRun && hasChart,
    staleTime: READ_STALE_MS,
    retry: false,
  })
  const rangeKey = `${range.from} ${range.to} ${zone}`
  const chartReason = chart.isError ? (profileFailure([chart.error]) ?? '') : ''
  const readChart = () => {
    const win = runWindows({ range, tz: zone, compare: false, bFrom: '', bTo: '' }, Date.now()).a
    if (win) setChartRun({ filter: filterNow(), win, range: rangeKey })
  }
  // the completion list in use, when its read failed
  const completion = completionOn ? (completingValue ? values : names) : null
  const suggestions = useMemo(() => {
    if (completingValue) return (values.data?.labels ?? []).filter((v) => v.startsWith(draft.value ?? '')).slice(0, 20).map((v) => `${draft.name}=${v}`)
    return (names.data?.labels ?? []).filter((n) => n.startsWith(draft.name)).slice(0, 20)
  }, [completingValue, values.data, names.data, draft.name, draft.value])

  const aRead = useQuery({
    queryKey: ['dashboards', 'profiles', 'render', cluster, applied?.filter, applied?.a],
    queryFn: () => dashboardQueries.run(() => profileApi.render(cluster as string, (applied as Applied).filter, rangeParams((applied as Applied).a.fromMs, (applied as Applied).a.toMs))),
    enabled: !!cluster && !!applied,
    staleTime: READ_STALE_MS,
    retry: false,
  })
  const bRead = useQuery({
    queryKey: ['dashboards', 'profiles', 'render', cluster, applied?.bFilter ?? applied?.filter, applied?.b],
    queryFn: () => dashboardQueries.run(() => profileApi.render(cluster as string, (applied as Applied).bFilter ?? (applied as Applied).filter, rangeParams((applied as Applied).b!.fromMs, (applied as Applied).b!.toMs))),
    enabled: !!cluster && !!applied?.b,
    staleTime: READ_STALE_MS,
    retry: false,
  })

  const [treeA, fullA] = useMemo(() => {
    let full = false
    return [aRead.data ? treeOfRender(aRead.data, () => { full = true }) : null, full] as const
  }, [aRead.data])
  const [treeB, fullB] = useMemo(() => {
    let full = false
    return [bRead.data ? treeOfRender(bRead.data, () => { full = true }) : null, full] as const
  }, [bRead.data])
  const shaped = (tree: typeof treeA) => (tree ? (grouped ? groupTree(tree) : tree) : null)
  const shownA = useMemo(() => shaped(treeA), [treeA, grouped]) // eslint-disable-line react-hooks/exhaustive-deps
  const shownB = useMemo(() => shaped(treeB), [treeB, grouped]) // eslint-disable-line react-hooks/exhaustive-deps
  const diff = useMemo(() => (applied?.b && shownA && shownB ? diffTrees(shownA, shownB) : null), [applied?.b, shownA, shownB])
  const flameTree = useMemo(() => {
    const base = diff ? diff.tree : shownA
    return base && inverted && !diff ? invertTree(base) : base
  }, [diff, shownA, inverted])
  const rows = useMemo(() => (shownA ? functionRows(shownA) : null), [shownA])
  const bRows = useMemo(() => (shownB ? functionRows(shownB) : null), [shownB])
  const sand = useMemo(() => (shownA && sandwich ? sandwichOf(shownA, sandwich) : null), [shownA, sandwich])
  const units = aRead.data?.units

  const filterNow = (): ProfileFilter => {
    // a label typed and not yet added is part of the filter the person sees
    const pairs = labelPairs(labelsWith(labels, labelText).join('\n')).ok
    return { type: chosenType, ...(service.trim() ? { service: service.trim() } : {}), ...(pod.trim() ? { pod: pod.trim() } : {}), ...(pairs.length ? { labels: pairs } : {}), ...(sourceArg ? { source: sourceArg } : {}) }
  }
  // a chart read with other choices than the ones on screen is not left to read as theirs
  const chartStale = !!chartRun && (chartRun.range !== rangeKey || JSON.stringify(filterNow()) !== JSON.stringify(chartRun.filter))
  const chartFault = flameChartFault(chartReason)
  const setAddress = (values: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(values)) next.set(key, value)
    setParams(next, { replace: true })
  }
  // as the other query screens do: the range goes to the address, and a profile and a split list on screen are read again
  // over it (a flame chart stays its button's: it says its choices have changed)
  const chooseRange = (next: { from: string; to: string }) => {
    const now = Date.now()
    // the router writes the address in a transition: in one with it, the old range is not read once more at the new moment
    startTransition(() => {
      setNowMs(now)
      setAddress(next)
    })
    const win = runWindows({ range: next, tz: zone, compare: false, bFrom: '', bTo: '' }, now).a
    if (!win) return
    if (splitRun) setSplitRun({ ...splitRun, win })
    if (!applied) return
    setSandwich('')
    setApplied({ ...applied, nowMs: now, a: win, b: applied.values ? win : applied.b })
  }
  const run = () => {
    if (!chosenType) return
    const now = Date.now()
    // Enter in a range field runs before the field is left
    const windows = runWindows({ range, tz: zone, compare, bFrom: bFromField.commit(), bTo: bToField.commit() }, now)
    if (!windows.a || bFromSkipped || bToSkipped) return
    setSandwich('')
    setApplied({ nowMs: now, filter: filterNow(), a: windows.a, b: windows.b, bBad: windows.bBad })
    if (labelText && labelPairs(labelText).bad.length === 0) addLabel()
  }
  // Split: one read of the profile by the chosen label over the first range (pressed, never on its own)
  const split = () => {
    if (!chosenType || !splitBy) return
    const win = runWindows({ range, tz: params.get('tz') ?? '', compare: false, bFrom: '', bTo: '' }, Date.now()).a
    if (!win) return
    setPicked([])
    setSplitRun({ filter: filterNow(), by: splitBy, win })
  }
  const pick = (value: string) => setPicked((p) => (p.includes(value) ? p.filter((v) => v !== value) : [...p.slice(-1), value]))
  // Compare the two: the same range read twice, with the label set to each value. A comparison of values and one of
  // ranges are not made together, so the range comparison is turned off.
  const compareValues = () => {
    if (!chosenType || !splitBy || picked.length !== 2) return
    const win = (splitRun?.by === splitBy ? splitRun.win : null) ?? runWindows({ range, tz: params.get('tz') ?? '', compare: false, bFrom: '', bTo: '' }, Date.now()).a
    if (!win) return
    const base = splitRun?.by === splitBy ? splitRun.filter : filterNow()
    setCompare(false)
    setSandwich('')
    setApplied({ nowMs: Date.now(), filter: withLabelValue(base, splitBy, picked[0]), bFilter: withLabelValue(base, splitBy, picked[1]), values: { by: splitBy, a: picked[0], b: picked[1] }, a: win, b: win })
  }
  const toggleCompare = () => {
    if (!compare && resolved && !bFrom) {
      const p = priorRange(resolved.fromMs, resolved.toMs)
      setBFrom(new Date(p.fromMs).toISOString())
      setBTo(new Date(p.toMs).toISOString())
    }
    setCompare(!compare)
  }
  const addLabel = () => {
    setLabels(labelsWith(labels, labelText))
    setLabelText('')
  }

  const bCompareBad = compare && !!applied?.bBad
  const failed = aRead.isError || bRead.isError
  const failure = profileFailure([aRead.error, bRead.error]) ?? ''
  const reading = aRead.isFetching || bRead.isFetching

  // names and states only to the floating chat, never a number
  const top = (rows?.rows ?? []).slice(0, 5).map((r) => r.name)
  const typesFail = types.isError ? typesFailure(types.error) : null
  const runFail = failed ? { status: classifiedStatus(aRead.isError ? aRead.error : bRead.error), reason: failure } : undefined
  const valueCompare = !!applied?.b && !!applied.bFilter
  const changed = useMemo(() => (applied?.b && rows && bRows && shownA && shownB ? changedFunctions(rows.rows, shownA.total, bRows.rows, shownB.total) : undefined), [applied?.b, rows, bRows, shownA, shownB])
  const splitItems = series.data?.items ?? []
  // a picked value the list read does not hold
  const splitGone = splitRun && series.data ? picked.filter((v) => !splitItems.some((it) => it.value === v)) : []
  const splitState = !splitRun ? undefined
    : series.isError ? 'failed' as const
      : !series.data ? 'reading' as const
        : series.data.noTotals ? 'no_totals' as const
          : splitItems.length === 0 ? 'empty' as const : 'ok' as const
  const splitFail = series.isError ? { status: classifiedStatus(series.error), reason: profileFailure([series.error]) ?? '' } : undefined
  const layerState = profilesLayer({
    applied: !!applied, cluster, type: applied?.filter.type ?? '', typeName: typeParts(applied?.filter.type ?? '').name, compare: !!applied?.b,
    reading, failed, failure: runFail, rangeBad: !resolved, compareBad: bCompareBad, hasData: !!aRead.data, hasTree: !!shownA, cut: !!aRead.data?.cut || fullA, functions: rows?.all ?? 0, top,
    types: typesFail ? { failed: typesFail } : types.data && typeList.length === 0 ? { none: true } : undefined,
    compareBy: valueCompare ? 'value' : 'range', compareValues: valueCompare ? applied?.values : undefined, changed,
    split: splitState && splitRun ? { by: splitRun.by, state: splitState, failed: splitFail, count: splitItems.length, more: splitItems.length > 0 && (series.data?.more ?? 0) > 0, picked } : undefined,
  })
  useAIContext(layerState, [layerState.summary, JSON.stringify(layerState.data.failed ?? null), top.join('\n'), cluster, types.error, JSON.stringify([layerState.data.split ?? null, layerState.data.grew ?? null, layerState.data.shrank ?? null, layerState.data.compare_values ?? null])])

  const answer: RenderAnswer | undefined = aRead.data

  return (
    <div className="mx-auto flex w-full max-w-[1800px] flex-col gap-3 pb-16" data-testid="profiles-screen">
      <PageHead
        className="items-start"
        title={(
          <>
            <Flame aria-hidden className="mr-3 inline h-7 w-7 align-middle text-fg-neutral-muted" />
            <span className="align-middle">{t('dashboards.signal.profilesTitle')}</span>
          </>
        )}
        description={t('dashboards.signal.profilesSubtitle')}
        actions={<TimeRangePicker range={range} timezone={validZone(zone) ? zone : ''} nowMs={nowMs} onRange={chooseRange} onTimezone={(tz) => setAddress({ tz })} />}
      />
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); run() }}>
        {choices.length > 1 && (
          <div className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
            <span>{t('dashboards.profiles.store')}</span>
            <Select
              size="small"
              className="w-44"
              value={store}
              onChange={(v) => { setSource(v); setType('') }}
              options={choices.map((c) => ({ value: c.name, label: c.displayName || c.name }))}
              ariaLabel={t('dashboards.profiles.store')}
              testId="profiles-store"
            />
          </div>
        )}
        <div className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
          <span>{t('dashboards.profiles.type')}</span>
          <Select
            size="small"
            className="w-64"
            value={chosenType}
            onChange={setType}
            options={typeList.map((x) => ({ value: x.id, label: `${x.name || typeParts(x.id).name}${x.sampleType ? ` · ${x.sampleType}` : ''}` }))}
            ariaLabel={t('dashboards.profiles.type')}
            testId="profiles-type"
          />
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
          {t('dashboards.profiles.service')}
          <TextField size="small" value={service} maxLength={200} onChange={(e) => setService(e.target.value)} data-testid="profiles-service" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
          {t('dashboards.profiles.pod')}
          <TextField size="small" value={pod} maxLength={200} onChange={(e) => setPod(e.target.value)} data-testid="profiles-pod" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-fg-neutral">
          {t('dashboards.profiles.label')}
          <SuggestInput size="small" className="w-full min-w-0" aria-label={t('dashboards.profiles.label')} suggestions={suggestions} listTestId="profiles-label-options" value={labelText} maxLength={200} onChange={setLabelText} onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); addLabel() } }} placeholder="name=value" data-testid="profiles-label" />
        </label>
        <ActionButton size="small" onClick={addLabel} data-testid="profiles-label-add">{t('dashboards.profiles.addLabel')}</ActionButton>
        <ActionButton type="submit" variant="brandSolid" size="small" disabled={!chosenType || !resolved || bFromSkipped || bToSkipped} data-testid="profiles-run">{t('dashboards.profiles.run')}</ActionButton>
      </form>
      {completion?.isError && <p role="alert" className="text-xs text-fg-critical" data-testid="profiles-label-failed">{t('dashboards.profiles.labelsFailed', { reason: profileFailure([completion.error]) ?? '' })}</p>}
      {labels.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-xs" data-testid="profiles-labels">
          {labels.map((l) => <li key={l}><Chip size="tiny" onRemove={() => setLabels(labels.filter((x) => x !== l))} removeLabel={t('dashboards.profiles.removeLabel', { label: l })}>{l}</Chip></li>)}
        </ul>
      )}
      <section className="flex flex-wrap items-end gap-2 text-xs" aria-label={t('dashboards.profiles.presets.title')} data-testid="profiles-presets">
        <label className="flex flex-col gap-1 font-semibold text-fg-neutral">
          {t('dashboards.profiles.presets.name')}
          <TextField size="small" value={presetName} maxLength={FILTER_PRESET_NAME_MAX} onChange={(e) => setPresetName(e.target.value)} data-testid="profiles-preset-name" />
        </label>
        <ActionButton size="small" onClick={savePreset} data-testid="profiles-preset-save">{t('dashboards.profiles.presets.save')}</ActionButton>
        {presets.length > 0 && (
          <ul className="flex flex-wrap gap-2" data-testid="profiles-preset-list">
            {presets.map((p) => (
              <li key={p.name} className="flex items-center gap-1">
                <ActionButton size="small" title={[p.service && `service=${p.service}`, p.pod && `pod=${p.pod}`, ...p.labels].filter(Boolean).join(' · ')} onClick={() => applyPreset(p)} data-testid="profiles-preset-apply">{p.name}</ActionButton>
                <ActionButton size="small" variant="criticalWeak" onClick={() => setPresets(deleteFilterPreset(personStorage, p.name))} aria-label={t('dashboards.profiles.presets.delete', { name: p.name })} data-testid="profiles-preset-delete">×</ActionButton>
              </li>
            ))}
          </ul>
        )}
        {presetProblem && <span role="alert" className="text-fg-critical" data-testid="profiles-preset-problem">{t(`dashboards.profiles.presets.refused.${presetProblem}`)}</span>}
      </section>
      <section className="flex flex-col gap-2 text-xs" aria-label={t('dashboards.profiles.splitBy')} data-testid="profiles-split">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-40 flex-col gap-1 font-semibold text-fg-neutral" onFocusCapture={() => setLabelsWanted(true)}>
            {t('dashboards.profiles.splitBy')}
            <FieldSelect size="small"
              ariaLabel={t('dashboards.profiles.splitBy')}
              value={splitBy}
              onChange={(v) => { setSplitBy(v); setSplitRun(null); setPicked([]) }}
              options={[{ value: '', label: '' }, ...Array.from(new Set([...(splitNames.data?.labels ?? []), ...(splitBy ? [splitBy] : [])])).map((n) => ({ value: n, label: n }))]}
              testId="profiles-split-by"
            />
          </div>
          <ActionButton size="small" disabled={!chosenType || !splitBy || !resolved} onClick={split} data-testid="profiles-split-run">{t('dashboards.profiles.split')}</ActionButton>
          <ActionButton size="small" disabled={!chosenType || !splitBy || picked.length !== 2 || !resolved} onClick={compareValues} data-testid="profiles-split-compare">{t('dashboards.profiles.compareValues')}</ActionButton>
          {splitBy && picked.length !== 2 && <span className="text-fg-neutral-muted" data-testid="profiles-pick-two">{t('dashboards.profiles.pickTwo')}</span>}
          {splitBy && picked.length > 0 && <span className="text-fg-neutral-muted" data-testid="profiles-picked">{picked.map((v) => `${splitBy}=${v}`).join(' · ')}</span>}
        </div>
        {((splitNames.isFetching && !splitNames.data) || (labelsWanted && types.isFetching && !types.data)) && <p className="text-fg-neutral-muted" data-testid="profiles-split-names-reading">{t('dashboards.profiles.reading')}</p>}
        {splitNames.isError && <p role="alert" className="text-fg-critical" data-testid="profiles-split-names-failed">{t('dashboards.profiles.labelsFailed', { reason: profileFailure([splitNames.error]) ?? '' })}</p>}
        {splitNames.data?.truncated && <p className="text-fg-neutral-muted" data-testid="profiles-split-names-cut">{t('dashboards.profiles.namesCut', { count: splitNames.data.labels.length })}</p>}
        {splitRun && !series.data && !series.isError && <p className="text-fg-neutral-muted" data-testid="profiles-split-reading">{t('dashboards.profiles.reading')}</p>}
        {series.isError && <p role="alert" className="text-fg-critical" data-testid="profiles-split-failed">{t('dashboards.profiles.failed', { reason: splitFail?.reason ?? '' })}</p>}
        {splitRun && series.data && splitItems.length === 0 && <p className="text-fg-neutral-muted" data-testid="profiles-split-empty">{t('dashboards.profiles.empty')}</p>}
        {splitGone.length > 0 && <p role="status" className="text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="profiles-split-gone">{t('dashboards.profiles.splitGone', { values: splitGone.join(', ') })}</p>}
        {series.data?.noTotals && <p className="text-fg-neutral-muted" data-testid="profiles-split-no-totals">{t('dashboards.profiles.splitNoTotals')}</p>}
        {splitItems.length > 0 && (
          <ul className="flex flex-col gap-1" data-testid="profiles-split-list" data-list-bounded="at most 50 values of one read">
            {splitItems.map((it) => (
              <li key={it.value}>
                <div className="flex items-center gap-2">
                  <Toggle on={picked.includes(it.value)} disabled={it.value === ''} onChange={() => pick(it.value)} testId="profiles-split-pick">
                    <span className="[overflow-wrap:anywhere]">{it.value === '' ? t('dashboards.profiles.splitNoValue', { by: splitRun?.by ?? splitBy, defaultValue: '(no {{by}})' }) : it.value}</span>
                  </Toggle>
                  {!series.data?.noTotals && <span className="tabular-nums text-fg-neutral-muted">{it.pct}%</span>}
                </div>
              </li>
            ))}
            {(series.data?.more ?? 0) > 0 && <li className="text-fg-neutral-muted" data-testid="profiles-split-cut">{t('dashboards.profiles.splitCut', { count: splitItems.length })}</li>}
          </ul>
        )}
      </section>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <SegmentedControl aria-label={t('dashboards.profiles.view')} value={view} onValueChange={setView} data-testid="profiles-view"
          options={(['table', 'flame', 'both'] as View[]).map((v) => ({ value: v, label: t(`dashboards.profiles.view_${v}`), testId: `profiles-view-${v}` }))} />
        <SegmentedControl aria-label={t('dashboards.profiles.value')} value={valueMode} onValueChange={setValueMode} data-testid="profiles-value"
          options={(['total', 'self'] as const).map((v) => ({ value: v, label: t(`dashboards.profiles.value_${v}`), testId: `profiles-value-${v}` }))} />
        <Toggle on={inverted} onChange={setInverted} testId="profiles-invert">{t('dashboards.profiles.invert')}</Toggle>
        <Toggle on={grouped} onChange={setGrouped} testId="profiles-group">{t('dashboards.profiles.group')}</Toggle>
        <Toggle on={compare} onChange={toggleCompare} testId="profiles-compare">{t('dashboards.profiles.compare')}</Toggle>
        <SearchInput size="small" className="w-full" value={search} onValueChange={setSearch} aria-label={t('dashboards.profiles.search')} placeholder={t('dashboards.profiles.search')} data-testid="profiles-search" />
      </div>
      {hasChart && (
        <section className="flex flex-col gap-2 text-xs" aria-label={t('dashboards.profiles.chart')} data-testid="profiles-chart-section">
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton size="small" disabled={!resolved || !!chartBlock} onClick={readChart} data-testid="profiles-chart-run">{t('dashboards.profiles.chart')}</ActionButton>
            {chartRun?.whole && <ActionButton ref={wholeRef} size="small" onClick={() => setChartRun({ filter: chartRun.filter, range: chartRun.range, win: chartRun.whole!, focusAt: chartRun.back })} data-testid="profiles-chart-whole">{t('dashboards.profiles.chartWhole')}</ActionButton>}
            {chartBlock && <span className="text-fg-neutral-muted" data-testid="profiles-chart-blocked">{t(`dashboards.profiles.chartNeeds${chartBlock === 'type' ? 'Type' : chartBlock === 'pod' ? 'Pod' : 'Range'}`)}</span>}
          </div>
          {chart.isFetching && <p className="text-fg-neutral-muted">{t('dashboards.profiles.reading')}</p>}
          {chart.isError && <p role="alert" className="text-fg-critical" data-testid="profiles-chart-failed">{flameChartTooLarge(chartReason) ? t('dashboards.profiles.chartTooLarge') : chartFault ? t(`dashboards.profiles.chart${chartFault}`) : t('dashboards.profiles.failed', { reason: chartReason })}</p>}
          {chart.data && chartStale && <p role="status" className="text-fg-neutral-muted" data-testid="profiles-chart-stale">{t('dashboards.profiles.chartStale')}</p>}
          {chart.data?.trimmed && chart.data.lanes.length === 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-trimmed">{t('dashboards.profiles.chartTrimmed')}</p>}
          {chart.data && !chart.data.trimmed && chart.data.lanes.length === 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-empty">{t('dashboards.profiles.chartEmpty')}</p>}
          {chart.data && !chart.isError && chart.data.lanes.length > 0 && <FlameChartView key={JSON.stringify([chartRun!.filter, chartRun!.win])} answer={chart.data} of={chartRun!.filter} onStep={readStep} focusAt={chartRun!.focusAt} />}
        </section>
      )}
      {resolved && (
        <RangeStrip
          fromMs={resolved.fromMs}
          toMs={resolved.toMs}
          picked={compare && bFrom && bTo ? { fromMs: Date.parse(bFrom), toMs: Date.parse(bTo) } : null}
          onPick={(win) => { setBFrom(new Date(win.fromMs).toISOString()); setBTo(new Date(win.toMs).toISOString()); setCompare(true) }}
        />
      )}
      {compare && (
        <div className="flex flex-wrap items-end gap-2 text-xs" data-testid="profiles-b-range">
          <label className="flex flex-col gap-1 font-semibold text-fg-neutral">{t('dashboards.profiles.bFrom')}<TextField size="small" {...bFromField.input} aria-invalid={bFromSkipped} data-testid="profiles-b-from" /></label>
          <label className="flex flex-col gap-1 font-semibold text-fg-neutral">{t('dashboards.profiles.bTo')}<TextField size="small" {...bToField.input} aria-invalid={bToSkipped} data-testid="profiles-b-to" /></label>
          {(bFromSkipped || bToSkipped) && <span role="status" className="text-fg-critical" data-testid="profiles-b-problem">{t('dashboards.view.problem.skipped', { zone: zoneLabel(zone, Date.now(), t('dashboards.view.zoneBrowser')) })}</span>}
          <span className="text-fg-neutral-muted">{valueCompare && applied?.values ? t('dashboards.profiles.compareNoteValue', { value: `${applied.values.by}=${applied.values.b}`, other: `${applied.values.by}=${applied.values.a}`, defaultValue: "Each function's share of its own profile is compared with {{other}}. Red: more in {{value}}. Blue: less." }) : t('dashboards.profiles.compareNote')}</span>
        </div>
      )}
      {types.isError && <ResultSection size="small" tone="critical" title={t('dashboards.profiles.typesFailed', { reason: typesFail?.reason })} data-testid="profiles-types-failed" />}
      {types.data && typeList.length === 0 && <ResultSection size="small" title={t('dashboards.profiles.noTypes')} data-testid="profiles-no-types" />}
      {bCompareBad && <p role="alert" className="text-sm text-fg-critical" data-testid="profiles-b-bad">{t('dashboards.profiles.bBad')}</p>}
      {!resolved && <p role="alert" className="text-sm text-fg-critical" data-testid="profiles-range-bad">{t('dashboards.profiles.rangeBad')}</p>}
      {failed && <ResultSection size="small" tone="critical" title={t('dashboards.profiles.failed', { reason: failure })} data-testid="profiles-failed" />}
      {reading && <LoadingSection size={24} label={t('dashboards.profiles.reading')} testId="profiles-reading" />}
      {applied && !reading && !failed && aRead.data && !shownA && <ResultSection size="small" title={t('dashboards.profiles.empty')} data-testid="profiles-empty" />}
      {answer?.cut && <p className="text-xs text-fg-neutral-muted" data-testid="profiles-cut">{t('dashboards.profiles.cut', { count: answer.levelsCut ?? 0 })}</p>}
      {(fullA || (!!applied?.b && fullB)) && <p className="text-xs text-fg-neutral-muted" data-testid="profiles-nodes-cut">{t('dashboards.profiles.nodesCut', { count: TREE_NODES_MAX })}</p>}
      {shownA && flameTree && !failed && (
        <div className="flex flex-col gap-3">
          {(view === 'flame' || view === 'both') && (
            <FlameView tree={flameTree} units={units} search={search} valueMode={valueMode} diff={diff} compared={valueCompare ? applied?.values : undefined} onPick={setSandwich} />
          )}
          {(view === 'table' || view === 'both') && rows && (
            <FunctionTable rows={rows.rows} all={rows.all} total={shownA.total} bRows={diff && bRows ? bRows.rows : null} bTotal={shownB?.total ?? 0} units={units} mode={valueMode} search={search} onPick={setSandwich} picked={sandwich} />
          )}
          {sand && (
            <section className="flex flex-col gap-2" data-testid="profiles-sandwich">
              <h2 className="text-subsection-title text-fg-neutral">{t('dashboards.profiles.sandwich', { name: sandwich, total: unitText(sand.total, units), self: unitText(sand.self, units) })}</h2>
              <h3 className="text-label-title text-fg-neutral-muted">{t('dashboards.profiles.callers')}</h3>
              <FlameView tree={sand.callers} units={units} search="" valueMode="total" testId="profiles-callers" />
              <h3 className="text-label-title text-fg-neutral-muted">{t('dashboards.profiles.callees')}</h3>
              <FlameView tree={sand.callees} units={units} search="" valueMode="total" testId="profiles-callees" />
              <ActionButton size="xsmall" className="self-start" onClick={() => setSandwich('')} data-testid="profiles-sandwich-close">{t('dashboards.profiles.closeSandwich')}</ActionButton>
            </section>
          )}
        </div>
      )}
    </div>
  )
}

function FunctionTable({ rows, all, total, bRows, bTotal, units, mode, search, onPick, picked }: {
  rows: { name: string; self: number; total: number }[]
  all: number
  total: number
  bRows: { name: string; self: number; total: number }[] | null
  bTotal: number
  units?: string
  mode: 'self' | 'total'
  search: string
  onPick: (name: string) => void
  picked: string
}) {
  const { t } = useTranslation()
  const needle = search.trim().toLowerCase()
  const bByName = useMemo(() => new Map((bRows ?? []).map((r) => [r.name, r])), [bRows])
  const sorted = useMemo(() => [...rows].sort((a, b) => (mode === 'self' ? b.self - a.self : b.total - a.total)), [rows, mode])
  const shown = needle ? sorted.filter((r) => r.name.toLowerCase().includes(needle)) : sorted
  return (
    <div className="overflow-x-auto" data-testid="profiles-table" data-list-bounded="at most 500 functions of one read">
      <Table size="compact" className="text-left text-sm">
        <TableHead className="text-xs">
          <tr>
            <Th>{t('dashboards.profiles.colFunction')}</Th>
            <Th align="right">{t('dashboards.profiles.colSelf')}</Th>
            <Th align="right">{t('dashboards.profiles.colTotal')}</Th>
            {bRows && <Th align="right">{t('dashboards.profiles.colChange')}</Th>}
          </tr>
        </TableHead>
        <TableBody divided={false}>
          {shown.map((r) => {
            const b = bByName.get(r.name)
            const d = bRows ? (bTotal > 0 ? (b?.total ?? 0) / bTotal : 0) - (total > 0 ? r.total / total : 0) : 0
            return (
              <tr key={r.name} className={picked === r.name ? 'bg-bg-layer-default/40' : undefined} data-testid="profiles-row">
                <Td><LinkButton tone="neutral" className="text-fg-neutral min-h-6 text-left" onClick={() => onPick(r.name)} data-testid="profiles-pick">{r.name}</LinkButton></Td>
                <Td align="right" className="tabular-nums">{unitText(r.self, units)} · {percent(r.self, total)}</Td>
                <Td align="right" className="tabular-nums">{unitText(r.total, units)} · {percent(r.total, total)}</Td>
                {bRows && <Td align="right" className="tabular-nums">{d >= 0 ? '+' : ''}{(d * 100).toFixed(2)}</Td>}
              </tr>
            )
          })}
        </TableBody>
      </Table>
      {all > rows.length && <p className="mt-1 text-xs text-fg-neutral-muted" data-testid="profiles-table-more">{t('dashboards.profiles.tableMore', { count: all - rows.length })}</p>}
    </div>
  )
}
