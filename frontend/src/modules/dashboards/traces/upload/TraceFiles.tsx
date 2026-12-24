import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatTime } from '../../zoneTime'
import { formattedText, formatValue } from '../../format'
import type { TraceAnswer } from '../traceModel'
import { TraceWaterfall } from '../TraceWaterfall'
import { TRACE_SPANS_ASKED } from '../waterfallWindow'
import TraceDiffTable from '../diff/TraceDiffTable'
import TraceInsights from '../TraceInsights'
import { waterfallOf } from '../waterfall'
import FilePicker from '../../edit/FilePicker'
import { Toggle } from '../../edit/controls'
import { togglePick } from '../scatter/scatterModel'
import { MAX_FILE_BYTES, parseTraceFile, type TraceFileResult } from './parseTraceFile'

interface Loaded {
  key: string
  file: string
  trace: TraceAnswer
}

/** A line a file that holds more traces than are shown, saying how many it holds. */
export function CutNotices({ results }: { results: TraceFileResult[] }) {
  const { t } = useTranslation()
  return (
    <>
      {results.filter((r) => r.cutTraces > 0).map((r, i) => (
        <p key={`cut/${i}`} className="text-slate-400" role="status" data-testid="trace-files-cut">
          {t('dashboards.traces.files.cutTraces', { file: r.file, total: r.traces.length + r.cutTraces, count: r.traces.length })}
        </p>
      ))}
    </>
  )
}

// Trace files opened in the browser: each is read here by FileReader's text(), parsed (parseTraceFile.ts) and drawn
// with the same waterfall, comparison and tables as a trace read from the store. Nothing is sent: no request, no
// chat layer (this component never gives the floating chat what it holds). A file that is wrong is named with its line.
export default function TraceFiles() {
  const { t } = useTranslation()
  const [results, setResults] = useState<TraceFileResult[]>([])
  const [picks, setPicks] = useState<string[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const loaded = useMemo<Loaded[]>(() => results.flatMap((r, i) => r.traces.map((trace, j) => ({ key: `${i}/${j}/${trace.traceId}`, file: r.file, trace }))), [results])
  const byKey = useMemo(() => new Map(loaded.map((l) => [l.key, l])), [loaded])
  const onFiles = async (files: File[]) => {
    const out: TraceFileResult[] = []
    for (const f of files) {
      // a file over the limit is refused before it is read
      const text = f.size > MAX_FILE_BYTES ? '' : await f.text()
      out.push(parseTraceFile(f.name, text, f.size))
    }
    setResults((prev) => [...prev, ...out])
  }
  const [pa, pb] = picks.map((k) => byKey.get(k)?.trace)
  const openTrace = open ? byKey.get(open)?.trace : undefined
  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="trace-files">
      <p className="text-slate-400" data-testid="trace-files-note">{t('dashboards.traces.files.note')}</p>
      <div className="flex items-center gap-2">
        <FilePicker accept=".json,.jsonl,.ndjson,application/json" onFiles={(files) => void onFiles(files)} label={t('dashboards.traces.files.pick')} testId="trace-files-input" />
        {results.length > 0 && (
          <button type="button" className="rounded-sm px-2 py-1 text-slate-300 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400" onClick={() => { setResults([]); setPicks([]); setOpen(null) }} data-testid="trace-files-clear">
            {t('dashboards.traces.files.clear')}
          </button>
        )}
      </div>
      {results.flatMap((r, i) => r.errors.map((er, j) => (
        <p key={`${i}/${j}`} className="text-notice-text-failed" role="alert" data-testid="trace-files-error">
          {er.line > 0 ? t('dashboards.traces.files.errorLine', { file: r.file, line: er.line, reason: t(`dashboards.traces.files.errors.${er.code}`) }) : t('dashboards.traces.files.errorFile', { file: r.file, reason: t(`dashboards.traces.files.errors.${er.code}`) })}
        </p>
      )))}
      <CutNotices results={results} />
      {loaded.length > 0 && (
        <table className="w-full text-left" data-testid="trace-files-table">
          <caption className="sr-only">{t('dashboards.traces.files.caption', { count: loaded.length })}</caption>
          <thead className="bg-slate-800 text-slate-400">
            <tr>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.files.compareHead')}</th>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.files.file')}</th>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.traceId')}</th>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.start')}</th>
              <th scope="col" className="px-1 py-0.5 text-right font-medium">{t('dashboards.traces.duration')}</th>
              <th scope="col" className="px-1 py-0.5 text-right font-medium">{t('dashboards.traces.files.spans')}</th>
              <th scope="col" className="px-1 py-0.5 font-medium" />
            </tr>
          </thead>
          <tbody className="text-slate-100">
            {loaded.map((l) => {
              const fall = waterfallOf(l.trace)
              return (
                <tr key={l.key} className="border-t border-hairline" data-testid="trace-files-row">
                  <td className="px-1 py-1">
                    <Toggle on={picks.includes(l.key)} onChange={() => setPicks((p) => togglePick(p, l.key))} testId="trace-files-pick"><span className="sr-only">{t('dashboards.traces.files.pickTrace', { id: l.trace.traceId.slice(0, 16) })}</span></Toggle>
                  </td>
                  <td className="px-1 py-1">{l.file}</td>
                  <td className="px-1 py-1 font-mono">{l.trace.traceId.slice(0, 16)}</td>
                  <td className="px-1 py-1 whitespace-nowrap">{fall.startMs > 0 ? formatTime(fall.startMs) : '-'}</td>
                  <td className="px-1 py-1 text-right font-mono">{formattedText(formatValue(fall.durationMs, 'ms'))}</td>
                  <td className="px-1 py-1 text-right font-mono">{l.trace.total}</td>
                  <td className="px-1 py-1">
                    <button type="button" className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400" aria-expanded={open === l.key} onClick={() => setOpen((o) => (o === l.key ? null : l.key))} data-testid="trace-files-open">
                      {t(open === l.key ? 'dashboards.traces.files.hide' : 'dashboards.traces.files.show')}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {openTrace && <div className="h-[50vh] min-h-0" data-testid="trace-files-waterfall"><TraceWaterfall trace={openTrace} cluster="" maxSpans={TRACE_SPANS_ASKED} /></div>}
      {pa && pb && <TraceDiffTable a={pa} b={pb} />}
      {loaded.length > 0 && <TraceInsights traces={loaded.map((l) => l.trace)} />}
    </div>
  )
}
