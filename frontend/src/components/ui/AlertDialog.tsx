// Shaped after SEED alert-dialog (@seed-design/css 3.7.1, Apache-2.0).
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from '@/services/confirm'
import { useCluster } from '@/contexts/ClusterContext'
import { getCurrentClusterID } from '@/services/clusterRef'
import { useAIContext } from '@/hooks/useAIContext'
import { Dialog } from './Dialog'
import { modalButton } from '../modalStyles'
import { EXIT_MS, usePresence } from './usePresence'

interface Request {
  options: ConfirmOptions
  cluster: string
  resolve: (ok: boolean) => void
  id: number
}

// The window asks about an object of the cluster it opened on, and the write after it goes to the cluster selected when
// it is sent: a switch while it is open (Back, a link) closes it as Cancel does.
export default function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null)
  // answered and animating away
  const [answered, setAnswered] = useState(false)
  const next = useRef(0)
  // the question still waiting for its answer: a second one ends it as Cancel does
  const waiting = useRef<((ok: boolean) => void) | null>(null)
  const confirm = useCallback<ConfirmFn>((options) => new Promise((resolve) => {
    waiting.current?.(false)
    waiting.current = resolve
    setAnswered(false)
    setRequest({ options, cluster: getCurrentClusterID(), resolve, id: ++next.current })
  }), [])
  const { currentCluster } = useCluster()
  const { present } = usePresence(!!request && !answered, EXIT_MS.dialog)
  useLayoutEffect(() => {
    if (!request || request.cluster === currentCluster) return
    request.resolve(false)
    setRequest(null)
  }, [request, currentCluster])
  useLayoutEffect(() => {
    const signal = request?.options.signal
    if (!request || !signal) return
    const cancel = () => {
      request.resolve(false)
      setRequest(null)
    }
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel)
    return () => signal.removeEventListener('abort', cancel)
  }, [request])
  const done = (ok: boolean) => {
    request?.resolve(ok)
    setAnswered(true)
  }
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && present && <ConfirmDialog key={request.id} options={request.options} open={!answered} onDone={done} />}
    </ConfirmContext.Provider>
  )
}

// The window opens on Cancel, the action that changes nothing, and names its message as its description, so a screen
// reader says the title and the message with the button it lands on (W3C APG Dialog). It opened on the title row's
// close button, and VoiceOver said "dialog, 5 items, Close button" and neither the title nor the message.
export function ConfirmDialog({ options, onDone, open }: { options: ConfirmOptions; onDone: (ok: boolean) => void; open?: boolean }) {
  const { t } = useTranslation()
  const messageId = useId()
  const [typed, setTyped] = useState('')
  const ready = !options.typeToConfirm || typed === options.typeToConfirm
  useAIContext({
    source: 'ConfirmDialog',
    part: false,
    summary: `confirm window — ${options.title}`,
    data: { title: options.title, message: options.message, warning: options.warning, confirm_label: options.confirmLabel, type_to_confirm: options.typeToConfirm },
  }, [options])
  return (
    <Dialog
      alert
      open={open}
      size="sm"
      title={options.title}
      onClose={() => onDone(false)}
      testId="confirm-dialog"
      describedBy={options.message ? messageId : undefined}
      footer={
        <>
          <button type="button" className={modalButton.cancel} onClick={() => onDone(false)} data-initial-focus="">
            {t('common.cancel', { defaultValue: 'Cancel' })}
          </button>
          <button
            type="button"
            data-testid="confirm-dialog-ok"
            // the same main button as every other window's; a removal is red
            className={options.danger ? modalButton.danger : modalButton.primary}
            disabled={!ready}
            onClick={() => onDone(true)}
          >
            {options.confirmLabel ?? t('common.confirm', { defaultValue: 'Confirm' })}
          </button>
        </>
      }
    >
      {options.message && <p id={messageId} className="text-base text-fg-neutral whitespace-pre-line [overflow-wrap:anywhere]">{options.message}</p>}
      {options.warning && <WarningBox tone={options.warningTone}>{options.warning}</WarningBox>}
      {options.typeToConfirm && <TypeToConfirm expected={options.typeToConfirm} value={typed} onChange={setTyped} />}
    </Dialog>
  )
}

// "Type the name to confirm" field for deletes that are hard to undo.
export function TypeToConfirm({ expected, value, onChange }: { expected: string; value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation()
  return (
    <div className="mt-4">
      <label className="block text-xs font-semibold text-fg-neutral-muted mb-1" htmlFor="type-to-confirm">
        {t('common.typeToConfirm', { defaultValue: 'Type the name to confirm.' })}
      </label>
      <p className="mb-2 font-mono text-sm text-fg-neutral break-all">{expected}</p>
      <input
        id="type-to-confirm"
        data-testid="type-to-confirm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder={expected}
        className="field w-full h-9 font-mono"
      />
    </div>
  )
}

export function WarningBox({ children, tone }: { children: ReactNode; tone?: 'caution' }) {
  return <p className={`callout ${tone === 'caution' ? 'callout-warning' : 'callout-critical'} mt-3 block [overflow-wrap:anywhere] whitespace-pre-line`}>{children}</p>
}
