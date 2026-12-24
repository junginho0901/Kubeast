export type LoadingStage = 'quiet' | 'shown' | 'slow'

export const LOADING_DELAY_MS = 1000
export const LOADING_SLOW_MS = 5000

/** Calls back when a wait becomes worth showing and when it becomes long; returns the cleanup */
export function watchLoading(onStage: (stage: LoadingStage) => void, delayMs = LOADING_DELAY_MS, slowMs = LOADING_SLOW_MS) {
  const shown = setTimeout(() => onStage('shown'), delayMs)
  const slow = setTimeout(() => onStage('slow'), slowMs)
  return () => {
    clearTimeout(shown)
    clearTimeout(slow)
  }
}
