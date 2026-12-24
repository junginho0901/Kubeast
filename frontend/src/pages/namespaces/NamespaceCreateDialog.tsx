import { useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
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
    <Dialog
      size="sm"
      title={tr('namespaces.create.title', 'Create new Namespace')}
      onClose={onClose}
      busy={isCreating}
      testId="namespace-create-dialog"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={isCreating}>
            {tr('namespaces.create.cancel', 'Cancel')}
          </ActionButton>
          <ActionButton size="small" variant="brandSolid" data-testid="namespace-create-confirm" onClick={handleCreate} progressWords loading={isCreating} disabled={!isValidNsName(newNsName) || isCreating}>
            {isCreating
              ? tr('namespaces.create.creating', 'Creating…')
              : tr('namespaces.create.submit', 'Create')}
          </ActionButton>
        </>
      }
    >
      <Field
        label={tr('namespaces.table.name', 'Name')}
        hint={tr('namespaces.create.nameHelp', 'Lowercase, numbers, and hyphens only (max 63 chars)')}
        problem={newNsName && !isValidNsName(newNsName)
          ? newNsName.length > 63
            ? tr('namespaces.create.nameTooLong', 'Name must be 63 characters or less.')
            : tr('namespaces.create.nameInvalid', 'Invalid name. Use lowercase letters, numbers, and hyphens only, starting and ending with an alphanumeric character.')
          : undefined}
        required
      >
        {(ids) => (
          <TextField
            {...ids}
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
            className="w-full"
            autoFocus
          />
        )}
      </Field>
      {createError && <p role="alert" data-testid="namespace-create-error" className="mt-1 text-xs text-fg-critical break-words">{createError}</p>}
    </Dialog>
  )
}
