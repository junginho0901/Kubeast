import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { TextField } from '@/components/ui/TextField'

import { committedPoints } from '../../queryOptions'
import { Field } from '../fields'
import { isImeKey } from '@/utils/ime'

// The panel's max data points. What is typed is kept here and saved when the box is left or Enter is pressed, so the preview does
// not read once for each digit; the cap (twice the width, at most 11,000) is held when the panel is read, not when it is typed.
export default function MaxPointsField({ value, onCommit, placeholder, cap }: { value: string; onCommit: (value: string) => void; placeholder: string; cap: number }) {
  const { t } = useTranslation()
  const [typed, setTyped] = useState(value)
  useEffect(() => setTyped(value), [value])
  const commit = () => {
    const next = committedPoints(typed, value)
    setTyped(next)
    if (next !== value) onCommit(next)
  }
  return (
    <Field label={t('dashboards.edit.wb.maxPoints')} hint={t('dashboards.edit.wb.maxPointsHint', { cap })}>
      {(ids) => (
        <TextField size="small"
          {...ids}
          type="number"
          min={1}
          value={typed}
          placeholder={placeholder}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) commit() }}
          className="w-full min-w-0"
          data-testid="panel-maxpoints"
        />
      )}
    </Field>
  )
}
