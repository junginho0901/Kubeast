import { ChevronDown, Check } from 'lucide-react'
import PodExecTerminal from '@/components/PodExecTerminal'
import { useClusterView } from './ClusterViewContext'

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
    execContainerDropdownRef, execShellDropdownRef,
    selectTab,
  } = useClusterView()

  if (!selectedPod) return null

  return (
    <div className="h-full flex flex-col">
      <div className="flex flex-wrap items-center gap-3 mb-2">
        {/* Container 커스텀 드롭다운 */}
        <div className="relative" ref={execContainerDropdownRef}>
          <button
            onClick={() => {
              setIsExecContainerDropdownOpen(!isExecContainerDropdownOpen)
              setIsExecShellDropdownOpen(false)
            }}
            aria-expanded={isExecContainerDropdownOpen}
            className="field flex items-center gap-2 min-w-[160px] justify-between h-8"
          >
            <span className="text-xs font-medium truncate">{execContainer || '-'}</span>
            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform motion-reduce:transition-none ${isExecContainerDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isExecContainerDropdownOpen && (
            <div className="menu absolute top-full left-0 mt-1 min-w-full w-max max-w-[min(24rem,90vw)] z-50 max-h-[200px] overflow-y-auto">
              {selectedPod.containers?.map((c: any) => (
                <button
                  key={c.name}
                  onClick={() => {
                    setExecContainer(c.name)
                    setIsExecContainerDropdownOpen(false)
                  }}
                  className="menu-item text-xs"
                >
                  <span className={execContainer === c.name ? 'font-bold whitespace-nowrap' : 'font-normal whitespace-nowrap'}>{c.name}</span>
                  {execContainer === c.name && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-primary-400" />}
                </button>
              ))}
            </div>
          )}
        </div>
        {/* Shell 커스텀 드롭다운 */}
        <div className="relative" ref={execShellDropdownRef}>
          <button
            onClick={() => {
              setIsExecShellDropdownOpen(!isExecShellDropdownOpen)
              setIsExecContainerDropdownOpen(false)
            }}
            aria-expanded={isExecShellDropdownOpen}
            className="field flex items-center gap-2 min-w-[120px] justify-between h-8"
          >
            <span className="text-xs font-medium">{execCommand}</span>
            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform motion-reduce:transition-none ${isExecShellDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isExecShellDropdownOpen && (
            <div className="menu absolute top-full left-0 mt-1 w-full z-50">
              {['/bin/sh', '/bin/bash', '/bin/ash', 'sh'].map((sh) => (
                <button
                  key={sh}
                  onClick={() => {
                    setExecCommand(sh)
                    setIsExecShellDropdownOpen(false)
                  }}
                  className="menu-item text-xs"
                >
                  <span className={execCommand === sh ? 'font-bold break-all' : 'font-normal break-all'}>{sh}</span>
                  {execCommand === sh && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-primary-400" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="terminal-frame flex-1 min-h-[400px]">
        <PodExecTerminal
          key={`${selectedPod.namespace}-${selectedPod.name}-${execContainer}-${execCommand}`}
          podName={selectedPod.name}
          namespace={selectedPod.namespace}
          container={execContainer}
          command={execCommand}
          onClose={() => selectTab('summary')}
        />
      </div>
    </div>
  )
}
