import type { ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useConfirm } from '@/services/confirm'
import { libraryVariablesApi } from '../libraryVariables'
import type { Variable } from '../model'
import { errorText } from '../variableState'
import VariableEditor from './VariableEditor'

// The editor of a linked variable: its definition is the library variable's, read as it is now and saved there (after
// the person is told how many dashboards it changes), never with the dashboard.
export default function LinkedVariableEditor(props: Omit<ComponentProps<typeof VariableEditor>, 'linked'>) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const link = props.variable!.libraryVariable!
  const kept = useQuery({ queryKey: ['dashboards', 'library-variable', link.id], queryFn: () => libraryVariablesApi.get(link.id), retry: false, staleTime: 15_000 })

  const save = async (definition: Variable) => {
    const entry = kept.data
    if (!entry) return null
    if (!(await confirm({ title: t('dashboards.libraryVariables.saveTitle'), message: t('dashboards.libraryVariables.saveMessage', { name: entry.name, count: entry.uses ?? link.uses }), confirmLabel: t('dashboards.library.saveConfirm'), danger: true }))) return null
    // at the version the dashboard read the definition at, so a change saved since is a conflict and stays
    return libraryVariablesApi.update(link.id, { name: entry.name, folder: entry.folder, uid: entry.uid, cluster: entry.cluster, visibility: entry.visibility, variable: definition, version: link.version ?? entry.version })
  }

  const gone = (kept.error as { response?: { status?: number } } | null)?.response?.status === 404
  return <VariableEditor {...props} linked={{ ready: !!kept.data, gone, failure: kept.error && !gone ? errorText(kept.error) : '', save }} />
}
