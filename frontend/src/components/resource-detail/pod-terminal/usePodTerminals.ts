import { useRef, useState } from 'react'
import { useDismiss } from '@/hooks/useDismiss'

/** The container an Attach window is open on. */
export interface AttachTarget { container: string }

/** The Pod drawer's terminal state: which container and shell are chosen and which terminal window is open. */
export function usePodTerminals() {
  const [execTarget, setExecTarget] = useState<string | null>(null)
  // The Attach window: the container it is open on.
  const [attachTarget, setAttachTarget] = useState<AttachTarget | null>(null)
  const [execSelectContainer, setExecSelectContainer] = useState<string>('')
  const [execCommand, setExecCommand] = useState<string>('/bin/sh')
  const [isExecContainerOpen, setIsExecContainerOpen] = useState(false)
  const [isExecShellOpen, setIsExecShellOpen] = useState(false)
  const execContainerRef = useRef<HTMLDivElement>(null)
  const execShellRef = useRef<HTMLDivElement>(null)
  useDismiss(isExecContainerOpen, execContainerRef, setIsExecContainerOpen)
  useDismiss(isExecShellOpen, execShellRef, setIsExecShellOpen)
  return {
    execTarget, setExecTarget,
    attachTarget, setAttachTarget,
    execSelectContainer, setExecSelectContainer,
    execCommand, setExecCommand,
    isExecContainerOpen, setIsExecContainerOpen,
    isExecShellOpen, setIsExecShellOpen,
    execContainerRef, execShellRef,
  }
}
export type PodTerminalsState = ReturnType<typeof usePodTerminals>
