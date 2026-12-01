import { useTranslation } from 'react-i18next'
import { Monitor } from 'lucide-react'

interface ModelEntry {
  count: number
  totalCapacity: number
  totalAllocatable: number
  totalUsed: number
}

interface Props {
  modelDistribution: Array<[string, ModelEntry]>
}

export default function GPUNodesModelDistribution({ modelDistribution }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  if (modelDistribution.length === 0) return null

  return (
    <div className="card shrink-0">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-ink">
          {tr('gpuNodes.modelDistribution', 'GPU model distribution')}
        </h2>
        <Monitor className="w-4 h-4 text-slate-400" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        {modelDistribution.map(([model, info]) => {
          // the share of the allocatable GPUs in use, as the dashboard's node bars
          const usedPct = info.totalAllocatable > 0
            ? Math.round((info.totalUsed / info.totalAllocatable) * 100)
            : 0
          return (
            <div key={model} className="min-w-0 border-t border-slate-700/50 pt-3" data-testid="gpu-nodes-model" data-model={model}>
              <div className="flex items-center justify-between text-sm text-ink">
                <span className="min-w-0 font-medium break-words">{model}</span>
                <span className="text-xs text-slate-400 ml-2 whitespace-nowrap">
                  {info.count === 1 ? tr('gpuNodes.nodeCountOne', '{{n}} node', { n: info.count }) : tr('gpuNodes.nodeCount', '{{n}} nodes', { n: info.count })}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                <div className="text-xs text-slate-400 flex items-center justify-between">
                  <span>{tr('gpuNodes.capacity', 'Capacity')}</span>
                  <span className="font-medium text-slate-200">{info.totalCapacity}</span>
                </div>
                <div className="text-xs text-slate-400 flex items-center justify-between">
                  <span>{tr('gpuNodes.allocatable', 'Allocatable')}</span>
                  <span className="font-medium text-slate-200">{info.totalAllocatable}</span>
                </div>
                <div className="text-xs text-slate-400 flex items-center justify-between">
                  <span>{tr('gpuNodes.stats.used', 'Used')}</span>
                  <span className="font-medium text-slate-200">{info.totalUsed} ({usedPct}%)</span>
                </div>
                <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${usedPct >= 80 ? 'bg-red-500' : usedPct >= 60 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                    style={{ width: `${Math.min(usedPct, 100)}%` }}
                  />
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
