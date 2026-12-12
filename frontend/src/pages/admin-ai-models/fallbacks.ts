import type { ModelConfigResponse } from '@/services/api'

/** The most configs one list holds (ai-service model_fallback.MAX_LIST). */
export const MAX_FALLBACKS = 5

/** Whether the screen draws the lists: one needs a second enabled config to name. */
export function listsShown(configs: ModelConfigResponse[]): boolean {
  return configs.filter((c) => c.enabled).length >= 2
}

/** The configs that may be added to this config's list: enabled, not itself, not in it yet, while it has room. */
export function candidates(configs: ModelConfigResponse[], cfg: ModelConfigResponse): ModelConfigResponse[] {
  const listed = cfg.fallbacks ?? []
  if (listed.length >= MAX_FALLBACKS) return []
  return configs.filter((c) => c.enabled && c.id !== cfg.id && !listed.includes(c.id))
}

/** The list with the entry at `index` moved by `delta` places (the same list when it would leave it). */
export function moved(list: number[], index: number, delta: number): number[] {
  const to = index + delta
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list
  const out = [...list]
  ;[out[index], out[to]] = [out[to], out[index]]
  return out
}

/** The list without the entry at `index`. */
export function without(list: number[], index: number): number[] {
  return list.filter((_, i) => i !== index)
}
