import { useTranslation } from 'react-i18next'
import { CheckCircle, ChevronDown, Terminal } from 'lucide-react'
import { ModalOverlay } from '@/components/ModalOverlay'
import PodExecTerminal from '@/components/PodExecTerminal'
import type { PodTerminalsState } from './usePodTerminals'
import { useCanI } from '@/hooks/useCanCreate'

/** What the pod says of a container the Attach button needs. */
export interface AttachInfo { name: string; stdin?: boolean; tty?: boolean; stdin_once?: boolean }

const SHELLS = ['/bin/sh', '/bin/bash', '/bin/ash', 'sh']

/** Container and shell choices with the Exec button (the drawer's badge row). The caller decides when it shows. */
export function PodTerminalPicker({ term, containerNames, className, containers, namespace, name }: { term: PodTerminalsState; containerNames: string[]; className: string; containers?: AttachInfo[]; namespace?: string; name?: string }) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, any>) => t(k, { defaultValue: fb, ...o })
  const {
    execSelectContainer, setExecSelectContainer, execCommand, setExecCommand,
    isExecContainerOpen, setIsExecContainerOpen, isExecShellOpen, setIsExecShellOpen,
    execContainerRef, execShellRef, setExecTarget, setAttachTarget,
  } = term
  const chosen = execSelectContainer || containerNames[0]
  const info = containers?.find((c) => c.name === chosen)
  // A container that closes its input when a terminal leaves would end with the window: not offered.
  const attachRefused = !!info && info.stdin === true && info.stdin_once === true
  // Attach is for a program that opened both input and a terminal (what Logs shows of any other is read from a file);
  // the cluster's answer for this pod's attach decides whether the button shows (pods/attach is not pods/exec)
  const attachOffered = !!info && info.stdin === true && info.tty === true
  const canAttach = useCanI('resource.pod.exec', 'create', namespace && name ? { group: '', resource: 'pods', subresource: 'attach', namespace, name } : undefined)
  return (
    <div className={className}>
      {/* Container 커스텀 드롭다운 */}
      <div className="relative" ref={execContainerRef}>
        <button
          onClick={() => { setIsExecContainerOpen(!isExecContainerOpen); setIsExecShellOpen(false) }}
          aria-expanded={isExecContainerOpen}
          className="h-8 max-w-full px-2.5 bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 transition-colors flex items-center gap-1.5 min-w-[120px] justify-between"
        >
          <span className="text-xs font-medium truncate">{execSelectContainer || containerNames[0]}</span>
          <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform motion-reduce:transition-none ${isExecContainerOpen ? 'rotate-180' : ''}`} />
        </button>
        {isExecContainerOpen && (
          <div className="absolute top-full left-0 mt-1 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50 max-h-[200px] overflow-y-auto">
            {containerNames.map((n: string) => (
              <button
                key={n}
                onClick={() => { setExecSelectContainer(n); setIsExecContainerOpen(false) }}
                className="w-full px-2.5 py-1.5 text-left text-xs text-ink hover:bg-slate-600 transition-colors flex items-center gap-1.5 first:rounded-t-lg last:rounded-b-lg"
              >
                {(execSelectContainer || containerNames[0]) === n && <CheckCircle className="w-3 h-3 text-primary-400 shrink-0" />}
                <span className={(execSelectContainer || containerNames[0]) === n ? 'font-medium' : ''}>{n}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {/* Shell 커스텀 드롭다운 */}
      <div className="relative" ref={execShellRef}>
        <button
          onClick={() => { setIsExecShellOpen(!isExecShellOpen); setIsExecContainerOpen(false) }}
          aria-expanded={isExecShellOpen}
          className="h-8 max-w-full px-2.5 bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 transition-colors flex items-center gap-1.5 min-w-[90px] justify-between"
        >
          <span className="text-xs font-medium">{execCommand}</span>
          <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform motion-reduce:transition-none ${isExecShellOpen ? 'rotate-180' : ''}`} />
        </button>
        {isExecShellOpen && (
          <div className="absolute top-full left-0 mt-1 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50">
            {SHELLS.map((sh) => (
              <button
                key={sh}
                onClick={() => { setExecCommand(sh); setIsExecShellOpen(false) }}
                className="w-full px-2.5 py-1.5 text-left text-xs text-ink hover:bg-slate-600 transition-colors flex items-center gap-1.5 first:rounded-t-lg last:rounded-b-lg"
              >
                {execCommand === sh && <CheckCircle className="w-3 h-3 text-primary-400 shrink-0" />}
                <span className={execCommand === sh ? 'font-medium' : ''}>{sh}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        onClick={() => setExecTarget(execSelectContainer || containerNames[0])}
        className="btn-row"
      >
        <Terminal className="w-3.5 h-3.5" />
        Exec
      </button>
      {attachOffered && canAttach && (
        <button
          onClick={() => setAttachTarget({ container: chosen })}
          disabled={attachRefused}
          title={attachRefused
            ? tr('attach.stdinOnce', 'This container closes its input when a terminal leaves, so attaching would end the program.')
            : undefined}
          data-testid="pod-attach-button"
          className="btn-row disabled:opacity-40"
        >
          <Terminal className="w-3.5 h-3.5" />
          Attach
        </button>
      )}
    </div>
  )
}

/** The terminal window, open while a container is chosen to exec into. */
export function PodTerminalWindow({ term, name, namespace }: { term: PodTerminalsState; name: string; namespace: string }) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, any>) => t(k, { defaultValue: fb, ...o })
  const { execTarget, setExecTarget, execCommand, attachTarget, setAttachTarget } = term
  if (attachTarget) {
    return (
      <ModalOverlay onClose={() => setAttachTarget(null)} label={tr('pod.attach.windowLabel', 'Attach {{name}}', { name })}>
        <div
          className="bg-slate-800 border border-hairline rounded-xl w-full max-w-4xl h-[70vh] overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <PodExecTerminal
            podName={name}
            namespace={namespace}
            container={attachTarget.container}
            mode="attach"
            onClose={() => setAttachTarget(null)}
          />
        </div>
      </ModalOverlay>
    )
  }
  if (!execTarget) return null
  return (
    <ModalOverlay onClose={() => setExecTarget(null)} label={tr('pod.exec.windowLabel', 'Exec {{name}}', { name })}>
      <div
        className="bg-slate-800 border border-hairline rounded-xl w-full max-w-4xl h-[70vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <PodExecTerminal
          podName={name}
          namespace={namespace}
          container={execTarget}
          command={execCommand}
          onClose={() => setExecTarget(null)}
        />
      </div>
    </ModalOverlay>
  )
}
