import { useTranslation } from 'react-i18next'
import { Monitor } from '@/components/ui/icons'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Card } from '@/components/ui/Card'
import { Divider } from '@/components/ui/Divider'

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
    <Card className="shrink-0">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-section-title text-fg-neutral">
          {tr('gpuNodes.modelDistribution', 'GPU model distribution')}
        </h2>
        <Monitor className="w-4 h-4 text-fg-neutral-muted" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {modelDistribution.map(([model, info]) => {
          // the share of the allocatable GPUs in use, as the dashboard's node bars
          const usedPct = info.totalAllocatable > 0
            ? Math.round((info.totalUsed / info.totalAllocatable) * 100)
            : 0
          return (
            <div key={model} className="min-w-0" data-testid="gpu-nodes-model" data-model={model}>
              <Divider tone="subtle" className="mb-3" />
              <div className="flex items-center justify-between text-sm text-fg-neutral">
                <span className="min-w-0 font-medium break-words">{model}</span>
                <span className="text-xs text-fg-neutral-muted ml-2 whitespace-nowrap">
                  {info.count === 1 ? tr('gpuNodes.nodeCountOne', '{{n}} node', { n: info.count }) : tr('gpuNodes.nodeCount', '{{n}} nodes', { n: info.count })}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                <div className="text-xs text-fg-neutral-muted flex items-center justify-between">
                  <span>{tr('gpuNodes.capacity', 'Capacity')}</span>
                  <span className="font-medium text-fg-neutral">{info.totalCapacity}</span>
                </div>
                <div className="text-xs text-fg-neutral-muted flex items-center justify-between">
                  <span>{tr('gpuNodes.allocatable', 'Allocatable')}</span>
                  <span className="font-medium text-fg-neutral">{info.totalAllocatable}</span>
                </div>
                <div className="text-xs text-fg-neutral-muted flex items-center justify-between">
                  <span>{tr('gpuNodes.stats.used', 'In use')}</span>
                  <span className="font-medium text-fg-neutral">{info.totalUsed} ({usedPct}%)</span>
                </div>
                <ProgressBar aria-label={`${model} ${tr('gpuNodes.stats.used', 'In use')}`} className="w-full h-2.5" value={usedPct} tone={usedPct >= 80 ? 'critical' : usedPct >= 60 ? 'warning' : 'brand'} />
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}
