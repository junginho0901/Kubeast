import { createContext, useContext } from 'react'
import type { SnackbarMessage } from './snackbarQueue'

export interface SnackbarApi {
  // returns the id `dismiss` takes
  show: (message: SnackbarMessage) => number
  dismiss: (id: number) => void
  /** takes away every message whose key starts so */
  clear: (keyStart: string) => void
}

export const SnackbarContext = createContext<SnackbarApi | null>(null)

export function useSnackbar(): SnackbarApi {
  const api = useContext(SnackbarContext)
  if (!api) throw new Error('useSnackbar needs SnackbarProvider')
  return api
}
