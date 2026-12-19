// A rollout row keeps its own open diff, so its key is the revision, not the position: a new page or a new event above
// would otherwise hand the open diff to another workload's row.
export function timelineRowKey(
  item: { type: 'event' } | { type: 'rollout'; data: { namespace: string; kind: string; name: string; revision: number } },
  idx: number,
): string {
  return item.type === 'rollout' ? `rollout/${item.data.namespace}/${item.data.kind}/${item.data.name}/${item.data.revision}` : `event/${idx}`
}
