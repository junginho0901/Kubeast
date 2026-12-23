// ?traceFiles=1 opens the trace-file window over whatever screen it is set (TraceFilesDrawer). The files are read in the
// browser by what a person picks there; the address holds no file and no trace.

export const FILES_PARAM = 'traceFiles'

export const filesOpen = (search: string): boolean => new URLSearchParams(search).get(FILES_PARAM) === '1'

export function withFiles(search: string): string {
  const params = new URLSearchParams(search)
  params.set(FILES_PARAM, '1')
  return `?${params.toString()}`
}

export function withoutFiles(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(FILES_PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}
