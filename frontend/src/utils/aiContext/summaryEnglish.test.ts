import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '../..')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : []
})

describe('what the screens tell the floating chat is English whatever the viewer reads', () => {
  it('no summary line, and no namespace label that feeds one, holds Korean', () => {
    const bad = files(SRC).flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l] as const)
      .filter(([, , l]) => /[가-힣]/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l) && (/\bsummary\w*\s*[:=]/.test(l) || (/nsLabel/.test(l) && /전체/.test(l))))
      .map(([p, n]) => `${p.slice(SRC.length)}:${n}`))
    expect(bad).toEqual([])
  })

  it('a file that hands the chat a layer says nothing in Korean outside a translated string, a log or a comment', () => {
    const bad = files(SRC).filter((f) => !/chatStreamManager\.ts$/.test(f) && /source: '|\bsummary\b/.test(readFileSync(f, 'utf8'))).flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l] as const)
      .filter(([, , l]) => /[가-힣]/.test(l.replace(/\{\/\*.*?\*\/\}|\s\/\/.*$/g, '')) && !/^\s*(\/\/|\*|\/\*)/.test(l) && !/\bt\(|\btr\(|console\.|defaultValue|i18n|\[useAIContext\]/.test(l))
      .map(([p, n]) => `${p.slice(SRC.length)}:${n}`))
    expect(bad).toEqual([])
  })
})
