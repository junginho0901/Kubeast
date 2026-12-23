import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import AskNote from '../../ai/AskNote'
import { traceDiffNote } from '../../ai/notes'
import { formattedText, formatValue } from '../../format'
import type { TraceAnswer } from '../traceModel'
import { diffTraces } from './traceDiff'

const ms = (v: number | undefined) => (v === undefined ? '-' : formattedText(formatValue(v, 'ms')))

// Two traces already read, side by side: a row a span path with its time in each and the change, the biggest first.
// The state is a word, never a colour alone. Nothing here reads more.
export default function TraceDiffTable({ a, b }: { a: TraceAnswer; b: TraceAnswer }) {
  const { t } = useTranslation()
  const diff = useMemo(() => diffTraces(a, b), [a, b])
  const short = (id: string) => id.slice(0, 16)
  return (
    <div className="flex min-h-0 flex-col gap-2 text-xs" data-testid="trace-diff">
      <dl className="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-0.5">
        <dt />
        <dd className="font-mono text-slate-300" data-testid="trace-diff-a">{t('dashboards.traces.compare.sideA', { id: short(a.traceId) })}</dd>
        <dd className="font-mono text-slate-300" data-testid="trace-diff-b">{t('dashboards.traces.compare.sideB', { id: short(b.traceId) })}</dd>
        <dt className="text-slate-400">{t('dashboards.traces.compare.duration')}</dt>
        <dd>{ms(diff.a.durationMs)}</dd>
        <dd>{ms(diff.b.durationMs)}</dd>
        <dt className="text-slate-400">{t('dashboards.traces.compare.spans')}</dt>
        <dd>{diff.a.spans}</dd>
        <dd>{diff.b.spans}</dd>
        <dt className="text-slate-400">{t('dashboards.traces.compare.errors')}</dt>
        <dd>{diff.a.errors}</dd>
        <dd>{diff.b.errors}</dd>
        <dt className="text-slate-400">{t('dashboards.traces.compare.services')}</dt>
        <dd>{diff.a.services.join(', ') || '-'}</dd>
        <dd>{diff.b.services.join(', ') || '-'}</dd>
      </dl>
      <p data-testid="trace-diff-summary">
        {diff.biggest
          ? t('dashboards.traces.compare.biggest', { path: diff.biggest.path, delta: ms(Math.abs(diff.biggest.deltaMs)), dir: t(`dashboards.traces.compare.dir.${diff.biggest.deltaMs > 0 ? 'slower' : 'faster'}`) })
          : t('dashboards.traces.compare.noChange')}
        {' '}{t('dashboards.traces.compare.only', { a: diff.onlyA, b: diff.onlyB })}
      </p>
      <AskNote request={() => ({ task: 'compare_traces', note: traceDiffNote(diff) })} label={t('dashboards.ai.cells.compareTraces')} testId="trace-diff-ai" />
      <p className="text-slate-400" data-testid="trace-compare-why">{t('dashboards.traces.compare.whyTwo')}</p>
      <div className="max-h-[45vh] overflow-auto" data-list-bounded>
        <table className="w-full text-left">
          <caption className="sr-only">{t('dashboards.traces.compare.caption', { count: diff.rows.length })}</caption>
          <thead className="sticky top-0 bg-slate-800 text-slate-400">
            <tr>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.compare.span')}</th>
              <th scope="col" className="px-1 py-0.5 text-right font-medium">A</th>
              <th scope="col" className="px-1 py-0.5 text-right font-medium">B</th>
              <th scope="col" className="px-1 py-0.5 text-right font-medium">{t('dashboards.traces.compare.change')}</th>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.compare.state')}</th>
            </tr>
          </thead>
          <tbody className="text-slate-100">
            {diff.rows.map((r) => (
              <tr key={r.path} className="border-t border-hairline" data-testid="trace-diff-row" data-state={r.state}>
                <td className="px-1 py-1" style={{ paddingLeft: `${0.25 + Math.min(r.depth, 12) * 0.75}rem` }}>
                  <span className="text-slate-400">{r.service}</span> {r.name}
                </td>
                <td className="px-1 py-1 text-right font-mono">{ms(r.a?.durationMs)}{r.countA > 1 && <span className="text-slate-400" title={t('dashboards.traces.compare.countOf', { count: r.countA })} data-testid="trace-diff-count-a"> ×{r.countA}</span>}</td>
                <td className="px-1 py-1 text-right font-mono">{ms(r.b?.durationMs)}{r.countB > 1 && <span className="text-slate-400" title={t('dashboards.traces.compare.countOf', { count: r.countB })} data-testid="trace-diff-count-b"> ×{r.countB}</span>}</td>
                <td className="px-1 py-1 text-right font-mono">{r.a && r.b ? `${r.deltaMs > 0 ? '+' : r.deltaMs < 0 ? '-' : ''}${ms(Math.abs(r.deltaMs))}` : '-'}</td>
                <td className="px-1 py-1">{t(`dashboards.traces.compare.states.${r.state}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
