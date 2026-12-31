// The seven levels of a logs panel: what the store's labels name, else what the line itself says. The groups are the three
// the volume bars count and the pins saved before the seven hold. `other` is a line whose level is not known.

import type { LogSearchLine } from '@/services/api/types'
import { OWN, logLevel, type LogLevel } from '../panels/logLines'
import { podLineShape } from '@/utils/logLines/podLineShape'
import { tokenColor } from '../format'

export type LineLevel = 'critical' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'other'

const WORDS: Record<Exclude<LineLevel, 'other'>, string[]> = {
  critical: ['emerg', 'emergency', 'fatal', 'alert', 'crit', 'critical', 'panic', '0', '1', '2'],
  error: ['err', 'eror', 'error', '3'],
  warn: ['warn', 'warning', '4'],
  info: ['info', 'information', 'informational', 'notice', '5', '6'],
  debug: ['dbug', 'debug', '7'],
  trace: ['trace'],
}
const BY_WORD = new Map(Object.entries(WORDS).flatMap(([level, words]) => words.map((w) => [w, level as LineLevel] as const)))

// a line with no label: error and warn are read as before; only a line that is neither is read for the other words
function textLevel(raw: string): LineLevel {
  const before = logLevel(raw)
  if (before !== 'other') return before
  const shape = podLineShape(raw)
  let at = Infinity
  let word = ''
  for (const re of OWN) {
    const m = re.exec(shape)
    if (m && m.index < at) {
      at = m.index
      word = m[1].toLowerCase()
    }
  }
  return word === 'i' ? 'info' : (BY_WORD.get(word) ?? 'other')
}

const read = new WeakMap<LogSearchLine, LineLevel>()

export function lineLevel(line: LogSearchLine): LineLevel {
  let level = read.get(line)
  if (!level) {
    // a label value that is no level word (a number of another logger, a word of its own) says nothing: the text is read
    level = (line.level ? BY_WORD.get(line.level.trim().toLowerCase()) : undefined) ?? textLevel(line.line)
    read.set(line, level)
  }
  return level
}

export const levelGroup = (level: LineLevel): LogLevel => (level === 'critical' || level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'other')

export const LINE_LEVELS: readonly LineLevel[] = ['critical', 'error', 'warn', 'info', 'debug', 'trace', 'other']

const COLOUR: Record<LineLevel, string> = { critical: 'state-crit', error: 'state-crit', warn: 'state-warn', info: 'state-info', debug: 'neutral', trace: 'neutral', other: 'neutral' }

export const levelColour = (level: LineLevel): string => tokenColor(COLOUR[level])
