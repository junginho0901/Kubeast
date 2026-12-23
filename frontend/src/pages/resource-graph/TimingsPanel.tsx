import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { subscribeTimings, timingStats, type TimingKind } from './graphTimings'

const KINDS: [TimingKind, string, string][] = [
  ['read', 'resourceGraph.timings.read', 'Read'],
  ['layout', 'resourceGraph.timings.layout', 'Layout'],
  ['draw', 'resourceGraph.timings.draw', 'Draw'],
]

const ms = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`

// The Resource Graph's own timings: the server read, the layout and the drawing, from this tab's memory.
export function TimingsPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const [, tick] = useState(0)
  useEffect(() => subscribeTimings(() => tick((n) => n + 1)), [])
  return (
    <div className="absolute right-3 top-3 z-20 w-[min(26rem,calc(100%-24px))] max-h-[calc(100%-24px)] overflow-y-auto rounded-lg border border-hairline bg-slate-800 p-3 text-xs shadow-sm" role="region" aria-label={t('resourceGraph.timings.title', 'Performance')} data-testid="graph-timings">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-medium text-ink">{t('resourceGraph.timings.title', 'Performance')}</h2>
        <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:text-ink" aria-label={t('common.close', 'Close')}><X className="h-3.5 w-3.5" /></button>
      </div>
      {KINDS.map(([kind, key, label]) => {
        const s = timingStats(kind)
        return (
          <section key={kind} className="mb-3" data-testid={`timings-${kind}`}>
            <h3 className="font-medium text-slate-300">{t(key, label)}</h3>
            {s.count === 0 ? <p className="text-slate-500">–</p> : (
              <>
                <p className="tabular-nums text-slate-400">{t('resourceGraph.timings.summary', { defaultValue: '{{n}} runs · mean {{mean}} · min {{min}} · max {{max}}', n: s.count, mean: ms(s.mean), min: ms(s.min), max: ms(s.max) })}</p>
                <ul className="mt-1 space-y-0.5 tabular-nums text-slate-400">
                  {s.recent.map((r, i) => (
                    <li key={i}>{ms(r.ms)} · {r.nodes} / {r.edges}{r.cached ? ` · ${t('resourceGraph.timings.cached', 'from memory')}` : ''}</li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )
      })}
    </div>
  )
}
