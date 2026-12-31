import type { ComponentProps } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useConfirm } from '@/services/confirm'
import { libraryClosed } from '../access'
import { libraryVariablesApi } from '../libraryVariables'
import type { Variable } from '../model'
import { errorText } from '../variableState'
import { refusedViewOnlyBy } from '../writes'
import VariableEditor from './VariableEditor'

// The editor of a linked variable: its definition is the library variable's, read as it is now and saved there (after
// the person is told how many dashboards it changes), never with the dashboard.
export default function LinkedVariableEditor(props: Omit<ComponentProps<typeof VariableEditor>, 'linked'>) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const link = props.variable!.libraryVariable!
  const kept = useQuery({ queryKey: ['dashboards', 'library-variable', link.id], queryFn: () => libraryVariablesApi.get(link.id), retry: false, staleTime: 15_000 })

  const queryClient = useQueryClient()
  // one this person may not change takes no save: the reason is said, and its Save stays off
  const closed = libraryClosed(kept.data)

  const save = async (definition: Variable) => {
    const entry = kept.data
    if (!entry) return null
    if (!(await confirm({ title: t('dashboards.libraryVariables.saveTitle'), message: t('dashboards.libraryVariables.saveMessage', { name: entry.name, count: entry.uses ?? link.uses }), confirmLabel: t('dashboards.library.saveConfirm'), danger: true }))) return null
    // at the version the dashboard read the definition at, so a change saved since is a conflict and stays
    try {
      return await libraryVariablesApi.update(link.id, { name: entry.name, folder: entry.folder, uid: entry.uid, cluster: entry.cluster, visibility: entry.visibility, variable: definition, version: link.version ?? entry.version })
    } catch (err) {
      // turned on since it was read: it is read again, and the form says why
      if (refusedViewOnlyBy(err)) void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library-variable', link.id] })
      throw err
    }
  }

  const gone = (kept.error as { response?: { status?: number } } | null)?.response?.status === 404
  return <VariableEditor {...props} linked={{ ready: !!kept.data && !closed, closed, gone, failure: kept.error && !gone ? errorText(kept.error) : '', save }} />
}
