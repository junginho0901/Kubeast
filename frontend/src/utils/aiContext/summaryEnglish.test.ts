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
})
