import { useState } from 'react'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { useAIContext } from '@/hooks/useAIContext'
import { api } from '@/services/api'
import { isValidNsName } from './namespaceHelpers'
import { failureText } from '@/utils/failureText'
import { announceCreated } from '@/services/createdNoticeStore'
import { isImeKey } from '@/utils/ime'

interface Props {
  onClose: () => void
  onCreated: () => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export default function NamespaceCreateDialog({ onClose, onCreated, tr }: Props) {
  const [newNsName, setNewNsName] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  useAIContext({
    source: 'NamespaceCreateDialog',
    summary: 'Create window — Namespace',
    data: { action: 'create', kind: 'Namespace', error: createError ?? undefined },
  }, [createError])

  const handleCreate = async () => {
    if (!isValidNsName(newNsName) || isCreating) return
    setIsCreating(true)
    setCreateError(null)
    try {
      await api.createNamespace(newNsName)
      announceCreated(window.location.pathname, [{ kind: 'Namespace', name: newNsName }])
      onCreated()
      onClose()
    } catch (err: any) {
      const detail = err?.response?.data?.detail || err?.message || ''
      if (detail.includes('already exists')) {
        setCreateError(tr('namespaces.create.exists', 'Namespace already exists.'))
      } else {
        setCreateError(tr('namespaces.create.error', 'Namespace not created: {{reason}}', { reason: failureText(err) }))
      }
    } finally {
      setIsCreating(false)
    }
  }

  return (
    <ModalFrame
      size="sm"
      title={tr('namespaces.create.title', 'Create new Namespace')}
      onClose={onClose}
      busy={isCreating}
      testId="namespace-create-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} className={modalButton.cancel} disabled={isCreating}>
            {tr('namespaces.create.cancel', 'Cancel')}
          </button>
          <button type="button" data-testid="namespace-create-confirm" onClick={handleCreate} disabled={!isValidNsName(newNsName) || isCreating} className={modalButton.primary}>
            {isCreating
              ? tr('namespaces.create.creating', 'Creating...')
              : tr('namespaces.create.submit', 'Create')}
          </button>
        </>
      }
    >
      <input
        type="text"
        value={newNsName}
        onChange={(e) => {
          setNewNsName(e.target.value.toLowerCase())
          setCreateError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isImeKey(e)) {
            e.preventDefault()
            handleCreate()
          }
        }}
        placeholder={tr('namespaces.create.namePlaceholder', 'Enter namespace name')}
        className="w-full h-10 px-3 text-sm bg-slate-800 border border-control rounded-lg text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500"
        autoFocus
      />
      <p className="mt-1 text-xs text-slate-400">
        {tr('namespaces.create.nameHelp', 'Lowercase, numbers, and hyphens only (max 63 chars)')}
      </p>
      {newNsName && !isValidNsName(newNsName) && (
        <p className="mt-1 text-xs text-red-400 break-words">
          {newNsName.length > 63
            ? tr('namespaces.create.nameTooLong', 'Name must be 63 characters or less.')
            : tr('namespaces.create.nameInvalid', 'Invalid name.')}
        </p>
      )}
      {createError && <p role="alert" data-testid="namespace-create-error" className="mt-1 text-xs text-red-400 break-words">{createError}</p>}
    </ModalFrame>
  )
}
