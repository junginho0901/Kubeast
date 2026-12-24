import { describe, expect, it } from 'vitest'
import { srcSources } from '@/testing/srcFiles'

const files = () => srcSources().filter((f) => /\.tsx?$/.test(f.rel))

describe('what the screens tell the floating chat is English whatever the viewer reads', () => {
  it('no summary line, and no namespace label that feeds one, holds Korean', () => {
    const bad = files().flatMap((f) => f.text.split('\n').map((l, i) => [f.rel, i + 1, l] as const)
      .filter(([, , l]) => /[가-힣]/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l) && (/\bsummary\w*\s*[:=]/.test(l) || (/nsLabel/.test(l) && /전체/.test(l))))
      .map(([p, n]) => `${p}:${n}`))
    expect(bad).toEqual([])
  })

  it('a file that hands the chat a layer says nothing in Korean outside a translated string, a log or a comment', () => {
    const bad = files().filter((f) => !/chatStreamManager\.ts$/.test(f.rel) && /source: '|\bsummary\b/.test(f.text)).flatMap((f) => f.text.split('\n').map((l, i) => [f.rel, i + 1, l] as const)
      .filter(([, , l]) => /[가-힣]/.test(l.replace(/\{\/\*.*?\*\/\}|\s\/\/.*$/g, '')) && !/^\s*(\/\/|\*|\/\*)/.test(l) && !/\bt\(|\btr\(|console\.|defaultValue|i18n|\[useAIContext\]/.test(l))
      .map(([p, n]) => `${p}:${n}`))
    expect(bad).toEqual([])
  })
})
