import type { LogSearchLine } from '@/services/api/types'
import { copiedLines } from '../panels/logLines'
import { stripAnsi } from './ansi'

// The lines the list shows, saved as a file: the columns the panel's CSV writes (time, namespace, pod, container, line)
// and nothing else of a line, so no label or field goes out with it.

export function linesText(lines: LogSearchLine[], format: 'txt' | 'json'): string {
  if (format === 'txt') return `${copiedLines(lines, new Set(lines.keys()))}\n`
  return `${JSON.stringify(lines.map((l) => ({ time: l.ts, namespace: l.namespace, pod: l.pod, container: l.container, line: stripAnsi(l.line) })), null, 2)}\n`
}
