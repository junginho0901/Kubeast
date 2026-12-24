import { useTranslation } from 'react-i18next'
import { ChevronDown, Terminal } from '@/components/ui/icons'
import { DialogOverlay } from '@/components/ui/Dialog'
import { Menu, MenuItem } from '@/components/ui/Menu'
import PodExecTerminal from '@/components/PodExecTerminal'
import type { PodTerminalsState } from './usePodTerminals'
import { useCanI } from '@/hooks/useCanCreate'
import { ActionButton } from '@/components/ui/ActionButton'
import { DialogSurface } from '@/components/ui/DialogSurface'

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
      <div>
        <ActionButton
          ref={execContainerRef}
          aria-haspopup="menu"
          onClick={() => { setIsExecContainerOpen(!isExecContainerOpen); setIsExecShellOpen(false) }}
          aria-expanded={isExecContainerOpen}
          size="xsmall" className="max-w-full min-w-[120px] justify-between"
        >
          <span className="text-xs font-medium truncate">{execSelectContainer || containerNames[0]}</span>
          <ChevronDown className={`w-3 h-3 text-fg-neutral-muted transition-transform motion-reduce:transition-none ${isExecContainerOpen ? 'rotate-180' : ''}`} />
        </ActionButton>
        {isExecContainerOpen && (
          <Menu aria-label={t('workloadActions.image.container', { defaultValue: 'Container' })} anchorRef={execContainerRef} onClose={() => setIsExecContainerOpen(false)}>
            {containerNames.map((n: string) => (
              <MenuItem key={n} checked={chosen === n} onSelect={() => setExecSelectContainer(n)}>{n}</MenuItem>
            ))}
          </Menu>
        )}
      </div>
      {/* Shell 커스텀 드롭다운 */}
      <div>
        <ActionButton
          ref={execShellRef}
          aria-haspopup="menu"
          onClick={() => { setIsExecShellOpen(!isExecShellOpen); setIsExecContainerOpen(false) }}
          aria-expanded={isExecShellOpen}
          size="xsmall" className="max-w-full min-w-[90px] justify-between"
        >
          <span className="text-xs font-medium">{execCommand}</span>
          <ChevronDown className={`w-3 h-3 text-fg-neutral-muted transition-transform motion-reduce:transition-none ${isExecShellOpen ? 'rotate-180' : ''}`} />
        </ActionButton>
        {isExecShellOpen && (
          <Menu aria-label="Shell" anchorRef={execShellRef} onClose={() => setIsExecShellOpen(false)}>
            {SHELLS.map((sh) => (
              <MenuItem key={sh} checked={execCommand === sh} onSelect={() => setExecCommand(sh)}>{sh}</MenuItem>
            ))}
          </Menu>
        )}
      </div>
      <ActionButton
        onClick={() => setExecTarget(execSelectContainer || containerNames[0])}
        size="xsmall"
      >
        <Terminal className="w-3.5 h-3.5" />
        Exec
      </ActionButton>
      {attachOffered && canAttach && (
        <ActionButton
          onClick={() => setAttachTarget({ container: chosen })}
          disabled={attachRefused}
          title={attachRefused
            ? tr('attach.stdinOnce', 'This container closes its input when a terminal leaves, so attaching would end the program.')
            : undefined}
          data-testid="pod-attach-button"
          size="xsmall"
        >
          <Terminal className="w-3.5 h-3.5" />
          Attach
        </ActionButton>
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
      <DialogOverlay onClose={() => setAttachTarget(null)} label={tr('pod.attach.windowLabel', 'Attach {{name}}', { name })}>
        <DialogSurface
          className="w-full max-w-4xl h-[70vh] overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <PodExecTerminal
            podName={name}
            namespace={namespace}
            container={attachTarget.container}
            mode="attach"
            onClose={() => setAttachTarget(null)}
          />
        </DialogSurface>
      </DialogOverlay>
    )
  }
  if (!execTarget) return null
  return (
    <DialogOverlay onClose={() => setExecTarget(null)} label={tr('pod.exec.windowLabel', 'Exec {{name}}', { name })}>
      <DialogSurface
        className="w-full max-w-4xl h-[70vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <PodExecTerminal
          podName={name}
          namespace={namespace}
          container={execTarget}
          command={execCommand}
          onClose={() => setExecTarget(null)}
        />
      </DialogSurface>
    </DialogOverlay>
  )
}
