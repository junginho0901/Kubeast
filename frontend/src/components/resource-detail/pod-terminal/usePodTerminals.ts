import { useRef, useState } from 'react'
import { useDock } from '@/components/dock/DockContext'
import { useCluster } from '@/contexts/ClusterContext'

/** The Pod drawer's terminal choices: which container and shell are chosen, and the buttons that open a Dock window. */
export function usePodTerminals(pod: string, namespace: string) {
  const [execSelectContainer, setExecSelectContainer] = useState<string>('')
  const [execCommand, setExecCommand] = useState<string>('/bin/sh')
  const [isExecContainerOpen, setIsExecContainerOpen] = useState(false)
  const [isExecShellOpen, setIsExecShellOpen] = useState(false)
  const execContainerRef = useRef<HTMLButtonElement>(null)
  const execShellRef = useRef<HTMLButtonElement>(null)
  // Every button that opens a terminal comes through these: the window keeps the cluster selected now.
  const { currentCluster } = useCluster()
  const { openTerminal } = useDock()
  const openExec = (container: string) => { openTerminal(currentCluster, { mode: 'shell', namespace, pod, container, command: execCommand }) }
  const openAttach = (container: string) => { openTerminal(currentCluster, { mode: 'attach', namespace, pod, container }) }
  return {
    openExec, openAttach,
    execSelectContainer, setExecSelectContainer,
    execCommand, setExecCommand,
    isExecContainerOpen, setIsExecContainerOpen,
    isExecShellOpen, setIsExecShellOpen,
    execContainerRef, execShellRef,
  }
}
export type PodTerminalsState = ReturnType<typeof usePodTerminals>
