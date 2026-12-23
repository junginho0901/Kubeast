import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { ensureSrcIndex } from './srcRead'

declare module 'vitest' {
  export interface ProvidedContext {
    /** the path of the file holding the source's index (`SrcFile[]` as JSON) */
    srcIndex: string
  }
}

// vite.config.ts `test.globalSetup`: the source's index is made before a run when a file changed since the last one, and
// again before each re-run of watch mode; the tests are given its path only.
export default function setup(project: TestProject): void {
  const root = join(project.config.root, 'src')
  const dir = join(project.config.root, 'node_modules', '.cache', 'kubeast')
  project.provide('srcIndex', ensureSrcIndex(root, dir))
  project.onTestsRerun(() => {
    ensureSrcIndex(root, dir)
  })
}
