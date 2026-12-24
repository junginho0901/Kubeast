import { useRef } from 'react'
import PodExecTerminal from '@/components/PodExecTerminal'
import { useClusterView } from './ClusterViewContext'
import { FieldButton } from '@/components/ui/FieldButton'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { EditorFrame } from '@/components/ui/EditorFrame'

// Exec 탭의 본체 — container/shell 커스텀 dropdown + PodExecTerminal.
// PodExecTerminal 의 key 는 ns-name-container-command 조합으로 강제 remount (=
// container/shell 바꿀 때마다 새 세션). useClusterEffects 가 외부 클릭 close 처리.

export function PodExecPanel() {
  const {
    selectedPod,
    execContainer, setExecContainer,
    execCommand, setExecCommand,
    isExecContainerDropdownOpen, setIsExecContainerDropdownOpen,
    isExecShellDropdownOpen, setIsExecShellDropdownOpen,
    selectTab,
    tr,
  } = useClusterView()
  const containerRef = useRef<HTMLButtonElement>(null)
  const shellRef = useRef<HTMLButtonElement>(null)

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
      </div>
      <EditorFrame kind="terminal" className="flex-1 min-h-[400px]">
        <PodExecTerminal
          key={`${selectedPod.namespace}-${selectedPod.name}-${execContainer}-${execCommand}`}
          podName={selectedPod.name}
          namespace={selectedPod.namespace}
          container={execContainer}
          command={execCommand}
          onClose={() => selectTab('summary')}
        />
      </EditorFrame>
    </div>
  )
}
