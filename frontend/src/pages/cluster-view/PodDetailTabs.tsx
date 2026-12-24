import { FileCode, Shield, Terminal } from '@/components/ui/icons'
import { useClusterView } from './ClusterViewContext'
import { pickMainContainer, type DetailTab } from './types'
import { Tabs, type TabItem } from '@/components/ui/Tabs'

// 6 탭 버튼 (Summary / Logs / Describe / RBAC / Manifest / Exec).
// Logs / Exec 클릭 시 메인 컨테이너 자동 선택. Exec 은 그 pod 의 터미널이 열릴 때만 노출 (useCanExecPod).

interface Props {
  canExec: boolean
}

export function PodDetailTabs({ canExec }: Props) {
  const {
    tr,
    selectedPod,
    activeTab,
    selectTab,
    setSelectedContainer,
    setExecContainer,
  } = useClusterView()

  if (!selectedPod) return null

  const handleClickLogs = () => {
    const main = pickMainContainer(selectedPod)
    if (main) setSelectedContainer(main)
    selectTab('logs')
  }

  const handleClickExec = () => {
    const main = selectedPod.containers?.[0]?.name || ''
    setExecContainer(main)
    selectTab('exec')
  }

  const tabs: TabItem<DetailTab>[] = [
    { value: 'summary', label: tr('clusterView.tabs.summary', 'Summary') },
    { value: 'logs', icon: <Terminal className="w-4 h-4" />, label: tr('clusterView.tabs.logs', 'Logs') },
    { value: 'describe', icon: <FileCode className="w-4 h-4" />, label: tr('clusterView.tabs.describe', 'Describe') },
    { value: 'rbac', icon: <Shield className="w-4 h-4" />, label: tr('clusterView.tabs.rbac', 'RBAC') },
    { value: 'manifest', icon: <FileCode className="w-4 h-4" />, label: tr('clusterView.tabs.manifest', 'Manifest') },
    ...(canExec ? [{ value: 'exec' as const, icon: <Terminal className="w-4 h-4" />, label: tr('clusterView.tabs.exec', 'Exec') }] : []),
  ]

  return (
    <Tabs
      activation="manual"
      aria-label={selectedPod.name}
      className="shrink-0"
      value={activeTab}
      onValueChange={(tab) => (tab === 'logs' ? handleClickLogs() : tab === 'exec' ? handleClickExec() : selectTab(tab))}
      tabs={tabs}
    />
  )
}
