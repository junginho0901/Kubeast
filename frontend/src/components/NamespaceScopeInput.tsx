import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TextField } from '@/components/ui/TextField'
import { parseNamespaceList, sameNamespaces } from '@/utils/namespaceScope'
import { isImeKey } from '@/utils/ime'

// A grant's namespace scope, edited as text: empty = the whole cluster. The
// list is committed on blur or Enter, only when it changed.
export default function NamespaceScopeInput({
  value,
  onCommit,
  disabled,
  testId,
  className,
}: {
  value: string[] | undefined
  // false = not saved (the person said no to a question first): the box goes back to the saved list
  onCommit: (namespaces: string[]) => void | Promise<boolean>
  disabled?: boolean
  testId: string
  className?: string
}) {
  const { t } = useTranslation()
  const [text, setText] = useState((value ?? []).join(', '))
  useEffect(() => {
    setText((value ?? []).join(', '))
  }, [value])
  // the list as saved now, which can change while a question is open
  const saved = useRef(value)
  saved.current = value
  // while a question is open, the blur its window causes must not ask a second time
  const asking = useRef(false)
  const commit = () => {
    if (asking.current) return
    const next = parseNamespaceList(text)
    if (sameNamespaces(next, value)) return setText(next.join(', '))
    const answer = onCommit(next)
    if (!(answer instanceof Promise)) return
    asking.current = true
    void answer.then((sent) => {
      asking.current = false
      if (!sent) setText((saved.current ?? []).join(', '))
    })
  }
  return (
    <TextField
      size="small"
      data-testid={testId}
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isImeKey(e)) {
          e.preventDefault()
          commit()
        }
      }}
      placeholder={t('namespaceScope.placeholder', { defaultValue: 'All namespaces, or list some, comma-separated' })}
      title={t('namespaceScope.hint', { defaultValue: 'Empty = the whole cluster. Up to 50 namespaces; the cluster must bind the role in each (chart auth.impersonation.customRoles).' })}
      className={`min-w-0 ${className ?? ''}`}
    />
  )
}
