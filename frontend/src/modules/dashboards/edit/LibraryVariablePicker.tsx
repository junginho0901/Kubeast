import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { TextField } from '@/components/ui/TextField'
import { libraryVariablesApi, variableFromLibrary, variablesReadBy, type LibraryVariableEnvelope, type LibraryVariableRow } from '../libraryVariables'
import type { Variable } from '../model'
import { errorText } from '../variableState'
import { useDebounced } from './useDebounced'
import { reservedVariableName } from './variableImpact'

interface Props {
  // the dashboard's cluster: a library variable of another cluster is not offered
  cluster: string
  // the variables already on the dashboard, in order
  names: string[]
  onPick: (v: Variable) => void
  onClose: () => void
}

const NAME = /^[A-Za-z_]\w*$/

// The library variables the person may read and this dashboard may link, found by name: one is added at the end of the
// variables as a linked one. A name already here is asked for anew; one it reads and the dashboard has not is said.
export default function LibraryVariablePicker({ cluster, names, onPick, onClose }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 250)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  // the entry whose name is taken, and the name typed for it
  const [rename, setRename] = useState<{ entry: LibraryVariableEnvelope; name: string } | null>(null)
  const list = useQuery({ queryKey: ['dashboards', 'library-variables', q], queryFn: ({ signal }) => libraryVariablesApi.list({ q }, signal) })
  const items = (list.data?.items ?? []).filter((row) => row.cluster === '*' || row.cluster === cluster)

  const take = (entry: LibraryVariableEnvelope, name: string) => onPick(variableFromLibrary(entry, name))
  const pick = async (row: LibraryVariableRow) => {
    setBusy(row.id)
    setError('')
    setRename(null)
    try {
      const entry = await libraryVariablesApi.get(row.id)
      const unmet = variablesReadBy({ ...entry.variable, name: entry.name }).find((n) => !names.includes(n))
      if (unmet) setError(t('dashboards.libraryVariables.needsName', { name: unmet }))
      else if (names.includes(entry.name)) setRename({ entry, name: `${entry.name}_2` })
      else take(entry, entry.name)
    } catch (err) {
      setError(t('dashboards.library.failed', { reason: errorText(err) }))
    } finally {
      setBusy('')
    }
  }
  const usable = !!rename && NAME.test(rename.name) && !names.includes(rename.name) && !reservedVariableName(rename.name)

  return (
    <Dialog
      size="lg"
      title={t('dashboards.libraryVariables.pickTitle')}
      onClose={onClose}
      busy={busy !== ''}
      testId="library-variable-picker"
      footer={<ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>}
    >
      <div className="flex flex-col gap-3">
        <TextField className="w-full min-w-0" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.libraryVariables.search')} aria-label={t('dashboards.libraryVariables.search')} data-testid="library-variable-search" />
        {error && <p role="alert" className="text-xs text-fg-critical" data-testid="library-variable-error">{error}</p>}
        {rename && (
          <Card padding="sm" className="flex flex-col gap-2" data-testid="library-variable-rename">
            <p className="text-xs text-fg-warning-contrast">{t('dashboards.libraryVariables.nameTaken', { name: rename.entry.name })}</p>
            <div className="flex flex-wrap items-center gap-2">
              <TextField mono value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} aria-label={t('dashboards.edit.variables.name')} data-testid="library-variable-name" />
              <ActionButton size="xsmall" disabled={!usable} onClick={() => take(rename.entry, rename.name)} data-testid="library-variable-rename-use">{t('dashboards.library.use')}</ActionButton>
            </div>
          </Card>
        )}
        {list.isLoading && <LoadingSection size={24} label={t('dashboards.libraryVariables.loading')} />}
        {list.isError && <ResultSection size="small" tone="critical" title={t('dashboards.library.failed', { reason: errorText(list.error) })} />}
        {list.data && items.length === 0 && <ResultSection size="small" title={t('dashboards.libraryVariables.none')} data-testid="library-variable-none" />}
        <ul className="flex flex-col gap-2" data-list-bounded="">
          {items.map((row) => (
            <Card as="li" key={row.id} padding="sm" data-testid="library-variable-row">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg-neutral">{row.name}</p>
                  <p className="text-xs text-fg-neutral-muted">{row.kind}{row.folder ? ` · ${row.folder}` : ''} · {t('dashboards.library.uses', { count: row.uses })}</p>
                </div>
                <ActionButton size="xsmall" onClick={() => void pick(row)} loading={busy === row.id} disabled={busy !== ''} data-testid="library-variable-use">{t('dashboards.library.use')}</ActionButton>
              </div>
            </Card>
          ))}
        </ul>
        {list.data?.more && <p className="text-xs text-fg-neutral-muted">{t('dashboards.libraryVariables.pickMore')}</p>}
      </div>
    </Dialog>
  )
}
