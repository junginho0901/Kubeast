import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '@/services/api'
import type { ResizeResult } from '@/services/api/types'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { useAIContext } from '@/hooks/useAIContext'
import { bytesToMiB, cpuToMillis, memoryToBytes } from '@/utils/resourceQuantity'
import { useWindowWrite } from '../useWindowWrite'

interface Props {
  namespace: string
  pod: string
  container: string
  requests?: { cpu?: string; memory?: string }
  onClose: () => void
}

// Pod → container → "Adjust resources": the container's requests on this one running pod, through the same resize
// call the Optimization table uses (kind Pod). The server keeps the QoS class and skips what needs a restart.
export default function ContainerResizeModal({ namespace, pod, container, requests, onClose }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o })
  const queryClient = useQueryClient()
  const send = useWindowWrite()
  const currentCpu = cpuToMillis(requests?.cpu)
  const currentMem = bytesToMiB(memoryToBytes(requests?.memory))
  const [cpu, setCpu] = useState(currentCpu === null ? '' : String(currentCpu))
  const [mem, setMem] = useState(currentMem === null ? '' : String(currentMem))
  const [result, setResult] = useState<ResizeResult | null>(null)

  const cpuN = cpu.trim() === '' ? null : Number(cpu)
  const memN = mem.trim() === '' ? null : Number(mem)
  const valid = (v: number | null) => v === null || (Number.isInteger(v) && v > 0)
  const cpuChanged = cpuN !== null && cpuN !== currentCpu
  const memChanged = memN !== null && memN !== currentMem
  const canSubmit = valid(cpuN) && valid(memN) && (cpuChanged || memChanged)

  const resize = useMutation({
    mutationFn: () =>
      send((cluster) => api.resizeOptimization(namespace, {
        kind: 'Pod', name: pod, container,
        ...(cpuChanged ? { cpu_request_m: cpuN as number } : {}),
        ...(memChanged ? { mem_request_bytes: (memN as number) * 1024 * 1024 } : {}),
      }, cluster)),
    onSuccess: (res) => {
      setResult(res)
      queryClient.invalidateQueries({ queryKey: ['pod-describe', namespace, pod] })
    },
  })
  const row = result?.pods[0]
  const errorText = (resize.error as any)?.response?.data?.detail ?? (resize.error as any)?.response?.data?.error ?? (resize.error as Error | null)?.message
  useAIContext({
    source: 'ContainerResizeModal',
    part: false,
    summary: `resource resize window — Pod ${namespace}/${pod}, container ${container}`,
    data: { action: 'resize', kind: 'Pod', namespace, name: pod, container, requests, result: row ? { result: row.result, reason: row.reason } : undefined, error: errorText },
  }, [namespace, pod, container, requests, row, errorText])

  return (
    <Dialog
      size="sm"
      title={tr('pods.resize.title', 'Adjust resources')}
      subtitle={`${pod} · ${container}`}
      onClose={onClose}
      busy={resize.isPending}
      testId="pod-resize-modal"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={resize.isPending} data-testid="pod-resize-close">
            {result ? tr('common.close', 'Close') : tr('common.cancel', 'Cancel')}
          </ActionButton>
          {!result && (
            <ActionButton size="small" variant="brandSolid" loading={resize.isPending} disabled={!canSubmit || resize.isPending} onClick={() => resize.mutate()} data-testid="pod-resize-submit">
              {tr('pods.resize.apply', 'Apply without restart')}
            </ActionButton>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-fg-neutral-muted">{tr('pods.resize.hint', 'Requests of this container on this pod only. The QoS class is kept and a resource whose policy needs a restart is skipped. The next rollout restores the template values.')}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('pods.resize.cpu', 'CPU request (m)')}>
            {(ids) => <TextField {...ids} mono inputMode="numeric" value={cpu} onChange={(e) => setCpu(e.target.value)} disabled={!!result} data-testid="pod-resize-cpu" />}
          </Field>
          <Field label={tr('pods.resize.memory', 'Memory request (MiB)')}>
            {(ids) => <TextField {...ids} mono inputMode="numeric" value={mem} onChange={(e) => setMem(e.target.value)} disabled={!!result} data-testid="pod-resize-memory" />}
          </Field>
        </div>
        {errorText && <p className="text-sm text-fg-critical-contrast" data-testid="pod-resize-error">{errorText}</p>}
        {result && (
          <p className="text-sm text-fg-neutral" data-testid="pod-resize-result" data-result={row?.result ?? 'error'}>
            {tr(`pods.resize.outcome.${row?.result ?? 'error'}`, row?.result ?? 'error')}
            {row ? (row.reason ? ` — ${row.reason}` : '') : ' — no-pod'}
          </p>
        )}
      </div>
    </Dialog>
  )
}
