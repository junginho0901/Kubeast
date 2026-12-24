import type { LucideIcon } from '@/components/ui/icons'
import { Stat } from '@/components/ui/Stat'
import type { ResourceType } from './types'

// Dashboard top Stats Grid — 6개 카드 (Namespaces / Pods / Services / Deployments
// / PVCs / Nodes). 클릭 시 onStatClick(resourceType) 로 모달 열기.
// JSX 분리만, 동작 변경 없음.

export interface StatItem {
  name: string
  resourceType: ResourceType
  value: number | string
  /** why the value is not a number (a kind the caller may not list) */
  title?: string
  icon: LucideIcon
}

interface Props {
  stats: StatItem[]
  onStatClick: (type: ResourceType) => void
}

export function StatsGrid({ stats, onStatClick }: Props) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
      {stats.map((stat) => (
        <Stat
          key={stat.name}
          data-testid={`stat-${stat.resourceType}`}
          onPress={() => onStatClick(stat.resourceType)}
          title={stat.title}
          label={
            <span className="flex items-start justify-between gap-2">
              {stat.name}
              <stat.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
            </span>
          }
          value={<span data-testid={`stat-value-${stat.resourceType}`}>{stat.value}</span>}
        />
      ))}
    </div>
  )
}
