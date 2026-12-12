// Where a line of a YAML text sits: the document's apiVersion and kind (its top-level lines) and the keys that lead
// to the line, from the lines' indentation. A list item adds no key. Block scalars and comments are skipped; this is
// the help's guess at a place, not a YAML parser, and it answers null where it cannot tell.

export interface YamlPlace {
  apiVersion: string
  kind: string
  path: string[]
  // the columns (1-based, the end past the last letter) of the key the path ends in on that line
  keyFrom: number
  keyTo: number
}

const KEY = /^(\s*)(?:-\s+)*([A-Za-z_][\w.\-/]*)\s*:(?:\s|$)/
const scalar = (v: string) => v.trim().replace(/^["']|["']$/g, '')

// the document that holds `line` (1-based): lines between `---` separators
function documentOf(lines: string[], line: number): string[] {
  let start = 0
  for (let i = line - 1; i >= 0; i--) {
    if (/^---\s*$/.test(lines[i])) {
      start = i + 1
      break
    }
  }
  let end = lines.length
  for (let i = line; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end)
}

export function placeOf(text: string, line: number): YamlPlace | null {
  const all = text.split('\n')
  if (line < 1 || line > all.length) return null
  const doc = documentOf(all, line)
  let apiVersion = ''
  let kind = ''
  for (const l of doc) {
    const m = /^(apiVersion|kind):\s*(.*)$/.exec(l)
    if (m) {
      if (m[1] === 'apiVersion') apiVersion = scalar(m[2].replace(/\s+#.*$/, ''))
      else kind = scalar(m[2].replace(/\s+#.*$/, ''))
    }
  }
  if (!apiVersion || !kind) return null
  const upto = all.slice(0, line)
  const here = all[line - 1]
  const hit = KEY.exec(here)
  if (!hit) return null
  // the indent a key sits at: a "- key:" puts its key past the dash
  const keyIndent = (l: string) => {
    const m = /^(\s*)((?:-\s+)*)/.exec(l)!
    return m[1].length + m[2].length
  }
  const path = [hit[2]]
  let indent = keyIndent(here)
  for (let i = upto.length - 2; i >= 0 && indent > 0; i--) {
    const l = upto[i]
    if (/^---\s*$/.test(l)) break
    const m = KEY.exec(l)
    if (!m) continue
    const ki = keyIndent(l)
    if (ki < indent) {
      path.unshift(m[2])
      indent = ki
    }
  }
  const start = here.indexOf(hit[2], hit[1].length) + 1
  return { apiVersion, kind, path, keyFrom: start, keyTo: start + hit[2].length }
}
