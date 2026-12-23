import { Tx } from './DetailCommon'
import { ListReadFailure } from './DescribeFailure'

/** Over a drawer's pod table: why the pods are not there (the read is on its way, or failed or was refused), or that the read failed behind rows held. */
export function PodsReadNote({ pods, list = 'Used by Pods' }: { pods: { unread: boolean; error: unknown }; list?: string }) {
  if (pods.error) return <ListReadFailure error={pods.error} list={list} testId="pods-read-failed" />
  if (pods.unread) return <p className="text-xs text-slate-400"><Tx>Loading...</Tx></p>
  return null
}
