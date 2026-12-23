import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inject } from 'vitest'
import { readSrc, type SrcFile } from './srcRead'

export type { SrcFile }

let loaded: SrcFile[] | null = null

/** Every .ts, .tsx and .css file of `src` (tests included): the index `srcFilesSetup.ts` keeps, read once by the test file that asks; read from `src` itself when this file runs without it. */
export function srcFiles(): SrcFile[] {
  if (loaded) return loaded
  const index = inject('srcIndex')
  loaded = index ? (JSON.parse(readFileSync(index, 'utf8')) as SrcFile[]) : readSrc(join(process.cwd(), 'src'))
  return loaded
}

/** The same without the test files: what the product ships. */
export function srcSources(): SrcFile[] {
  return srcFiles().filter((f) => !/\.test\.tsx?$/.test(f.rel))
}
