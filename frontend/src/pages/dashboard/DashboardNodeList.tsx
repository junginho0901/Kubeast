// Dashboard "Nodes" card — compact information rows (status icon /
// name / version / roles / IP / status badges as the Nodes list draws them).
// Click a card to open the node detail drawer (handled by the parent). Nodes
// that are not Ready come first, then cordoned ones, and the card shows at
// most SHOWN; the Nodes page lists them all.

import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { CheckCircle, Info, XCircle } from '@/components/ui/icons'
import { LinkButton } from '@/components/ui/LinkButton'
import { ListItem } from '@/components/ui/ListItem'

import { nodeCordoned, nodeReadiness, nodeStatusBadge, nodeStatusParts } from '@/utils/nodeStatus'
import ScrollFog from '@/components/ui/ScrollFog'

const SHOWN = 8

const attention = (status?: string) => (nodeReadiness(status) !== 'Ready' ? 0 : nodeCordoned(status) ? 1 : 2)

interface Props {
  nodes: any[]
  onNodeClick: (node: any) => void
}

export function DashboardNodeList({ nodes, onNodeClick }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const empty = tr('common.empty', '-')

  if (!Array.isArray(nodes) || nodes.length === 0) return null
  const shown = [...nodes].sort((a, b) => attention(a.status) - attention(b.status)).slice(0, SHOWN)

  return (
    <Card>
      <div className="flex items-center justify-between gap-4 mb-4">
        <h2 className="text-section-title text-fg-neutral">{tr('dashboard.nodes.title', 'Nodes')}</h2>
        {nodes.length > SHOWN && (
          <LinkButton to="/cluster/nodes" data-testid="dashboard-nodes-all" size="sm">
            {tr('dashboard.nodes.viewAll', 'View all {{count}} nodes', { count: nodes.length })}
          </LinkButton>
        )}
      </div>
      <ScrollFog className="divide-y divide-stroke-neutral-muted max-h-[400px]">
        {shown.map((node) => (
          <ListItem
            key={node.name}
            onPress={() => onNodeClick(node)}
          >
            <div className="grid w-full min-w-0 grid-cols-1 items-center gap-x-6 gap-y-2 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.8fr)_auto]">
            <div className="flex items-start gap-2 min-w-0">
              {nodeReadiness(node.status) === 'Ready' ? (
                <CheckCircle className="w-4 h-4 text-fg-positive shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-fg-critical shrink-0 mt-0.5" />
              )}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-fg-neutral truncate" title={node.name}>
                  {node.name}
                </p>
              </div>
              <Info className="w-4 h-4 text-fg-neutral-muted shrink-0" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-1 min-w-0 [&>p]:min-w-0 [&>p]:[overflow-wrap:anywhere]">
              <p className="text-xs text-fg-neutral-muted">
                <span className="font-medium">{tr('dashboard.nodeCard.versionLabel', 'Version')}:</span> {node.version || empty}
              </p>
              {node.roles && node.roles.length > 0 && (
                <p className="text-xs text-fg-neutral-muted">
                  <span className="font-medium">{tr('dashboard.nodeCard.rolesLabel', 'Roles')}:</span> {node.roles.join(', ')}
                </p>
              )}
              {node.internal_ip && (
                <p className="text-xs text-fg-neutral-muted">
                  <span className="font-medium">{tr('dashboard.nodeCard.ipLabel', 'IP')}:</span> {node.internal_ip}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-y-1" data-testid="dashboard-node-status">
              {nodeStatusParts(node.status).map((part) => (
                <Badge key={part} tone={nodeStatusBadge(part)} className="mr-1 last:mr-0">{part}</Badge>
              ))}
            </div>
            </div>
          </ListItem>
        ))}
      </ScrollFog>
    </Card>
  )
}
