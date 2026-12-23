import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// One index of the console's source for the tests that scan it (a rule held over every file of `src`). `srcFilesSetup.ts`
// writes it before a run when a file of `src` changed since the last one (a stat of each file, no read), and gives the
// tests only its path (`srcFiles.ts`): only a test that scans reads and parses it, once.

export interface SrcFile {
  /** the path from `src`, with `/` */
  rel: string
  text: string
}

const KINDS = /\.(tsx?|css)$/

function walk(root: string, each: (path: string, rel: string) => void) {
  const into = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isDirectory()) into(path)
      else if (KINDS.test(e.name)) each(path, relative(root, path).split('\\').join('/'))
    }
  }
  into(root)
}

export function readSrc(root: string): SrcFile[] {
  const out: SrcFile[] = []
  walk(root, (path, rel) => out.push({ rel, text: readFileSync(path, 'utf8') }))
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
}

/**
 * Names, sizes and times of the files `readSrc` reads, as one short text: it differs when a file is added, removed or
 * changed. The change time (`ctimeMs`) is the one a tool that restores a file's modified time (`cp -p`, `touch -r`) cannot set back.
 */
export function srcStamp(root: string): string {
  const lines: string[] = []
  walk(root, (path, rel) => {
    const s = statSync(path)
    lines.push(`${rel} ${s.size} ${s.mtimeMs} ${s.ctimeMs}`)
  })
  return createHash('sha1').update(lines.sort().join('\n')).digest('hex')
}

/** A file is put in place whole: written beside it under a name of this process, then renamed over it. */
function writeWhole(path: string, text: string) {
  const beside = `${path}.${process.pid}.tmp`
  writeFileSync(beside, text)
  renameSync(beside, path)
}

/**
 * Writes the index of the source at `root` into `dir` unless it already holds the source as it is now; returns its path.
 * The file's name carries the real path of `root`: worktrees that share one node_modules (a link) each have their own.
 */
export function ensureSrcIndex(root: string, dir: string): string {
  const name = createHash('sha1').update(realpathSync(root)).digest('hex').slice(0, 12)
  const index = join(dir, `src-index-${name}.json`)
  const stampFile = join(dir, `src-index-${name}.stamp`)
  const stamp = srcStamp(root)
  let had = ''
  try {
    had = readFileSync(stampFile, 'utf8')
  } catch {
    /* no index yet */
  }
  if (had !== stamp || !existsSync(index)) {
    mkdirSync(dir, { recursive: true })
    // the index first, the stamp last: a run cut off in between leaves a stamp that does not match
    writeWhole(index, JSON.stringify(readSrc(root)))
    writeWhole(stampFile, stamp)
  }
  return index
}
