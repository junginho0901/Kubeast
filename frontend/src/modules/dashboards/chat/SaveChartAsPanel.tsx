import { lazy, Suspense, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LayoutGrid } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { useCluster } from '@/contexts/ClusterContext'
import { useKnownClusters } from '@/hooks/useKnownClusters'
import { usePermission } from '@/hooks/usePermission'
import type { ChatChartQuery } from '@/utils/chatChart'
import '../strings'
import { CHAT_PANEL_PREFIX, chatPanelOf, chatPanelTitle } from './chatPanel'

const AddToDashboardDialog = lazy(() => import('../explore/AddToDashboardDialog'))

const WRITE = 'resource.dashboard.write'
// the layer of the chat graph's own window (components/ChatChart), above the floating chat's
const CHAT_WINDOW_LAYER = 1400

// "Save as panel" under a chat graph whose query is known (utils/chatChart chartQueryOf): the query and its window go
// to a dashboard of the cluster the chat's conversation was started on (the cluster the console has selected while
// that is not known), through the dashboards API as Explore's "Add to dashboard" does — the same window, the same
// create and update with their permission check and dashboard.dashboard.create or .update row, no route of its own.
// When the console has another cluster selected, the window names the conversation's and says so. A graph whose query
// ran on another cluster than the conversation's (the console's cluster changed while the chat stayed open: each
// question runs on the cluster selected then) is not saved there: in place of the button a line names the cluster it ran
// on and says to open a chat there. For a graph whose result names no cluster, the window says that and names the
// cluster it saves to, unless the person has only one. Shown to whoever holds resource.dashboard.write on that cluster with a grant not
// limited to namespaces (the service's rule). The floating chat's page layer is told nothing of it.
export default function SaveChartAsPanel({ query, sessionCluster }: { query: ChatChartQuery; sessionCluster: string | null }) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const cluster = sessionCluster || currentCluster
  const { has, namespacesOn } = usePermission()
  const clusters = useKnownClusters()
  const [open, setOpen] = useState(false)
  // a graph whose result names no cluster may have been read on another one, where the person has more than one
  const note = !query.cluster && clusters?.length !== 1
    ? t('dashboards.chatPanel.clusterUnknown', { cluster })
    : currentCluster && cluster !== currentCluster ? t('dashboards.chatPanel.otherCluster', { cluster, selected: currentCluster }) : undefined
  const mayWrite = useCallback((c: string) => has(WRITE, c) && !(namespacesOn(c)?.length), [has, namespacesOn])

  // a read narrowed to one namespace would be saved as a panel of the whole cluster (a panel query has no namespace): no button
  if (query.namespace) return null
  if (cluster && query.cluster && query.cluster !== cluster) {
    if (!mayWrite(query.cluster)) return null
    return (
      <span className="text-xs text-fg-neutral-muted" data-testid="chat-chart-save-panel-elsewhere">
        {t('dashboards.chatPanel.ranElsewhere', { ran: query.cluster, chat: cluster })}
      </span>
    )
  }
  if (!cluster || !mayWrite(cluster)) return null
  return (
    <>
      <ActionButton size="xsmall" className="shrink-0" onClick={() => setOpen(true)} data-testid="chat-chart-save-panel" prefixIcon={<LayoutGrid aria-hidden className="h-3.5 w-3.5" />}>
        {t('dashboards.chatPanel.button')}
      </ActionButton>
      {open && (
        <Suspense fallback={null}>
          <AddToDashboardDialog
            panel={chatPanelOf(query)}
            cluster={cluster}
            note={note}
            range={query.range}
            defaultTitle={chatPanelTitle(query)}
            mayWrite={mayWrite}
            onClose={() => setOpen(false)}
            texts={{
              title: t('dashboards.chatPanel.title'),
              subtitle: t('dashboards.chatPanel.subtitle'),
              save: t('dashboards.chatPanel.save'),
              adding: t('dashboards.chatPanel.saving'),
              versionMessage: t('dashboards.chatPanel.versionMessage'),
            }}
            prefix={CHAT_PANEL_PREFIX}
            testId="chat-panel"
            zIndex={CHAT_WINDOW_LAYER}
          />
        </Suspense>
      )}
    </>
  )
}
