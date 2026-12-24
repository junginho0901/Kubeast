import { ReactNode, useCallback, useId, useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from '@/services/confirm'
import { useCluster } from '@/contexts/ClusterContext'
import { getCurrentClusterID } from '@/services/clusterRef'
import { useAIContext } from '@/hooks/useAIContext'
import { ModalFrame } from './ModalFrame'
import { modalButton } from './modalStyles'
import { TypeToConfirm, WarningBox } from './TypeToConfirm'

interface Request {
  options: ConfirmOptions
  cluster: string
  resolve: (ok: boolean) => void
}

// The window asks about an object of the cluster it opened on, and the write after it goes to the cluster selected when
// it is sent: a switch while it is open (Back, a link) closes it as Cancel does.
export default function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null)
  const confirm = useCallback<ConfirmFn>((options) => new Promise((resolve) => setRequest({ options, cluster: getCurrentClusterID(), resolve })), [])
  const { currentCluster } = useCluster()
  useLayoutEffect(() => {
    if (!request || request.cluster === currentCluster) return
    request.resolve(false)
    setRequest(null)
  }, [request, currentCluster])
  const done = (ok: boolean) => {
    request?.resolve(ok)
    setRequest(null)
  }
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && <ConfirmDialog options={request.options} onDone={done} />}
    </ConfirmContext.Provider>
  )
}

// The window opens on Cancel, the action that changes nothing, and names its message as its description, so a screen
// reader says the title and the message with the button it lands on (W3C APG Dialog). It opened on the title row's
// close button, and VoiceOver said "dialog, 5 items, Close button" and neither the title nor the message.
export function ConfirmDialog({ options, onDone }: { options: ConfirmOptions; onDone: (ok: boolean) => void }) {
  const { t } = useTranslation()
  const messageId = useId()
  const [typed, setTyped] = useState('')
  const ready = !options.typeToConfirm || typed === options.typeToConfirm
  useAIContext({
    source: 'ConfirmDialog',
    summary: `confirm window — ${options.title}`,
    data: { title: options.title, message: options.message, warning: options.warning, confirm_label: options.confirmLabel, type_to_confirm: options.typeToConfirm },
  }, [options])
  return (
    <ModalFrame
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
            className={options.danger ? modalButton.danger : modalButton.primary}
            disabled={!ready}
            onClick={() => onDone(true)}
          >
            {options.confirmLabel ?? t('common.confirm', { defaultValue: 'Confirm' })}
          </button>
        </>
      }
    >
      {options.message && <p id={messageId} className="text-sm text-slate-300 whitespace-pre-line [overflow-wrap:anywhere]">{options.message}</p>}
      {options.warning && <WarningBox tone={options.warningTone}>{options.warning}</WarningBox>}
      {options.typeToConfirm && <TypeToConfirm expected={options.typeToConfirm} value={typed} onChange={setTyped} />}
    </ModalFrame>
  )
}
