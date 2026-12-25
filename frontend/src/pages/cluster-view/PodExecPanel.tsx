import { useRef, useState } from 'react'
import { useDock } from '@/components/dock/DockContext'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterView } from './ClusterViewContext'
import { ActionButton } from '@/components/ui/ActionButton'
import { FieldButton } from '@/components/ui/FieldButton'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { Terminal } from '@/components/ui/icons'

// Exec 탭의 본체 — container/shell 커스텀 dropdown + Exec 단추. 터미널은 Dock 창으로 열린다.

export function PodExecPanel() {
  const {
    selectedPod,
    execContainer, setExecContainer,
    execCommand, setExecCommand,
    isExecContainerDropdownOpen, setIsExecContainerDropdownOpen,
    isExecShellDropdownOpen, setIsExecShellDropdownOpen,
    closeDetailModal,
    tr,
  } = useClusterView()
  const containerRef = useRef<HTMLButtonElement>(null)
  const shellRef = useRef<HTMLButtonElement>(null)
  const { currentCluster } = useCluster()
  // the cluster the tab was opened on
  const [clusterId] = useState(currentCluster)
  const { openTerminal } = useDock()

  if (!selectedPod) return null

  return (
    <div className="h-full flex flex-col">
      <div className="flex flex-wrap items-center gap-3 mb-2">
        <div className="min-w-[160px]">
          <FieldButton
            ref={containerRef}
            size="small"
            open={isExecContainerDropdownOpen}
            onClick={() => {
              setIsExecContainerDropdownOpen(!isExecContainerDropdownOpen)
              setIsExecShellDropdownOpen(false)
            }}
            value={execContainer || '-'}
          />
          {isExecContainerDropdownOpen && (
            <Menu aria-label={tr('clusterView.logs.containerLabel', 'Container')} anchorRef={containerRef} onClose={() => setIsExecContainerDropdownOpen(false)} className="min-w-40 max-w-[min(24rem,90vw)]">
              {selectedPod.containers?.map((c: any) => (
                <MenuItem key={c.name} checked={execContainer === c.name} onSelect={() => setExecContainer(c.name)}>
                  {c.name}
                </MenuItem>
              ))}
            </Menu>
          )}
        </div>
        <div className="min-w-[120px]">
          <FieldButton
            ref={shellRef}
            size="small"
            open={isExecShellDropdownOpen}
            onClick={() => {
              setIsExecShellDropdownOpen(!isExecShellDropdownOpen)
              setIsExecContainerDropdownOpen(false)
            }}
            value={execCommand}
          />
          {isExecShellDropdownOpen && (
            <Menu aria-label="Shell" anchorRef={shellRef} onClose={() => setIsExecShellDropdownOpen(false)} className="w-[120px]">
              {['/bin/sh', '/bin/bash', '/bin/ash', 'sh'].map((sh) => (
                <MenuItem key={sh} checked={execCommand === sh} onSelect={() => setExecCommand(sh)}>
                  {sh}
                </MenuItem>
              ))}
            </Menu>
          )}
        </div>
        <ActionButton
          size="xsmall"
          onClick={() => {
            if (openTerminal(clusterId, { mode: 'shell', namespace: selectedPod.namespace, pod: selectedPod.name, container: execContainer, command: execCommand })) closeDetailModal()
          }}
        >
          <Terminal className="w-3.5 h-3.5" />
          Exec
        </ActionButton>
      </div>
    </div>
  )
}
