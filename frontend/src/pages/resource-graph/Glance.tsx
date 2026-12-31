// The small preview card shown to the right of a Resource graph node on hover or keyboard focus
//
// frontend/src/pages/ResourceGraph.tsx 의 Glance 함수를 컴포넌트로 추출.
// position is fixed to the viewport. The card's left 16px (before) is a strip that reaches the node's edge, so the card
// stays while the pointer moves from the node onto the card (WCAG 2.2 1.4.13 — useGlance).

import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { widthBesideSplit } from '@/components/ui/anchored'
import { LayerContext } from '@/hooks/menuLayer'
import HoverCard from '@/components/ui/HoverCard'
import type { ResourceGraphGroupName, ResourceGraphNode } from '@/services/api'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import { kindIcon, LABEL_GROUP_BYS, nodeColor, type GroupBy } from './constants'
import { appGroupHint, groupKeyOf } from './groupKey'
import { appSourceText, groupValue } from '@/utils/appNames'

interface Props {
  node: ResourceGraphNode | null
  // what the graph drawn is grouped by, and the applications of its answer
  groupBy?: GroupBy
  appNames?: Record<string, string>
  apps?: Record<string, ResourceGraphGroupName>
  position: { x: number; y: number; left?: number }
  onMouseEnter?: () => void
  onMouseLeave?: () => void
}

export function Glance({ node, groupBy, appNames, apps, position, onMouseEnter, onMouseLeave }: Props) {
  const { t } = useTranslation()
  const colorMode = baseColorMode(useColorMode())
  const onPage = useContext(LayerContext) === null
  if (!node) return null

  const borderColor = nodeColor(node, colorMode)
  // to the node's left when the widest card (300px) would leave the window on the right
  const leftEdge = position.left
  const flip = leftEdge !== undefined && typeof window !== 'undefined' && position.x + 16 + 300 > widthBesideSplit(leftEdge, onPage)
  const markKey = groupBy && (groupBy === 'app' || LABEL_GROUP_BYS.has(groupBy)) ? groupKeyOf(node, groupBy, '') : ''
  const appKey = groupBy === 'app' ? markKey : ''
  const hint = markKey ? appGroupHint(markKey, groupBy!) : undefined
  const app = appKey ? apps?.[appKey] : undefined

  return (
    <HoverCard
      interactive
      className={`fixed! z-200! p-4 text-sm min-w-[220px] max-w-[300px] before:absolute before:inset-y-0 before:w-4 ${flip ? 'before:-right-4' : 'before:-left-4'}`}
      style={flip ? { right: window.innerWidth - leftEdge! + 16, top: position.y - 10 } : { left: position.x + 16, top: position.y - 10 }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex items-center gap-2 mb-2">
        <span className="text-base">{kindIcon[node.kind] || '📄'}</span>
        <div className="min-w-0 flex-1">
          <div className="text-xs text-fg-neutral-muted">{node.group ? t('resourceGraph.group.title', { defaultValue: '{{kind}} group', kind: node.kind }) : node.kind}</div>
          <div className="text-sm font-semibold text-fg-neutral break-all">{node.group && node.kind === 'Pod' ? node.ownerName : node.name}</div>
        </div>
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: borderColor }} />
      </div>

      <div className="space-y-1.5 text-xs break-all">
        <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.status', 'Status')}</span><span className="text-fg-neutral">{node.status}</span></div>
        {node.ready && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.ready', 'Ready')}</span><span className="text-fg-neutral">{node.ready}</span></div>}
        {node.namespace && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.namespace', 'Namespace')}</span><span className="text-fg-neutral">{node.namespace}</span></div>}
        {node.nodeName && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.node', 'Node')}</span><span className="text-fg-neutral">{node.nodeName}</span></div>}
        {node.ownerKind && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.owner', 'Owner')}</span><span className="text-fg-neutral">{node.group ? `${node.ownerKind}/${node.ownerName}` : node.ownerKind}</span></div>}
        {node.group && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.members', 'In this box')}</span><span className="text-fg-neutral">{node.count}</span></div>}
        {node.group && (node.restarted ?? 0) > 0 && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.restarted', 'Restarted')}</span><span className="text-fg-neutral">{node.restarted}</span></div>}
        {node.instanceLabel && <div className="flex justify-between"><span className="text-fg-neutral-muted">{t('resourceGraph.glance.instance', 'instance')}</span><span className="text-fg-neutral">{node.instanceLabel}</span></div>}
        {appKey && <div className="flex justify-between gap-2"><span className="text-fg-neutral-muted">{t('resourceGraph.groupBy.app', 'Application')}</span><span className="text-fg-neutral" data-testid="glance-app">{groupValue(appKey, 'app', appNames)}{app && ` · ${appSourceText(app.source)}`}</span></div>}
        {hint && <p className="text-fg-neutral-muted break-normal">{hint}</p>}
      </div>
    </HoverCard>
  )
}
