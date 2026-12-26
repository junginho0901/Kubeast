import { Package, ArrowUpRight } from '@/components/ui/icons'
import { Badge } from '@/components/ui/Badge'
import { TagGroup } from '@/components/ui/TagGroup'
import { useDetailLabel } from './useDetailLabel'
import { extractHelmRelease } from './utils'
import { useCluster } from '@/contexts/ClusterContext'

// HelmReleaseBadge surfaces the owning Helm release on any resource
// that was installed via Helm. Placed in the drawer header so users
// can jump from "why is this pod here?" to the Helm detail page in
// one click.
export function HelmReleaseBadge({ rawJson }: { rawJson: Record<string, unknown> | null | undefined }) {
  const dl = useDetailLabel()
  const { currentCluster } = useCluster()
  const rel = extractHelmRelease(rawJson)
  if (!rel) return null
  const to = `/helm/releases/${encodeURIComponent(rel.namespace)}/${encodeURIComponent(rel.name)}${currentCluster ? `?cluster=${encodeURIComponent(currentCluster)}` : ''}`
  return (
    <Badge
      to={to}
      tone="brand"
      wrap
      className="mt-1.5 flex-wrap gap-1.5"
      title={dl('Helm release {{release}}', { release: `${rel.namespace}/${rel.name}` })}
      icon={<Package />}
    >
      <TagGroup size="t2" items={[{ label: <>Helm <span className="font-medium">{rel.name}</span></>, tone: 'brand' }, { label: rel.namespace }]} />
      <ArrowUpRight className="w-3 h-3 shrink-0" />
    </Badge>
  )
}
