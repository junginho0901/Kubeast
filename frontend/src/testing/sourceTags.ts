// The elements a source file writes, for the tests that hold a rule over every file of src. A screen draws with the
// parts of components/ui, so a rule about buttons, headers or tables names the parts beside the raw element here once.

/** each way a screen writes a pressed control, and those whose only content is their icon */
export const BUTTONS = ['button', 'ActionButton', 'LinkActionButton', 'LinkButton', 'IconButton', 'ToggleButton', 'FloatingButton', 'ReactionButton', 'Chip', 'MenuItem']
export const ICON_BUTTONS = ['IconButton', 'FloatingButton']
export const HEADER_CELLS = ['th', 'Th']
export const TABLES = ['table', 'Table']
export const FIELDS = ['input', 'TextField', 'SearchInput']

export interface SourceTag {
  name: string
  /** the opening tag, its props with it */
  open: string
  /** what stands between it and its closing tag; '' for a tag that closes itself */
  inner: string
  line: number
}

/** the opening tag at `at`: up to the first > outside braces, an arrow's not counted */
export function openingTag(src: string, at: number): string {
  let depth = 0
  for (let i = at; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0 && src[i - 1] !== '=') return src.slice(at, i + 1)
  }
  return src.slice(at)
}

/** every element of `src` with one of `names`, in order; of nested ones of a name each reaches to its own end */
export function tagsOf(src: string, names: readonly string[]): SourceTag[] {
  return [...src.matchAll(new RegExp(`<(${names.join('|')})(?![\\w.-])`, 'g'))].map((m) => {
    const name = m[1]
    const open = openingTag(src, m.index)
    const from = m.index + open.length
    let end = from
    if (!open.endsWith('/>')) {
      const marks = new RegExp(`<${name}(?![\\w.-])|</${name}>`, 'g')
      marks.lastIndex = from
      let depth = 1
      for (let x = marks.exec(src); x; x = marks.exec(src)) {
        if (x[0].startsWith('</')) {
          if (--depth === 0) { end = x.index; break }
        } else if (!openingTag(src, x.index).endsWith('/>')) depth++
      }
    }
    return { name, open, inner: src.slice(from, end), line: src.slice(0, m.index).split('\n').length }
  })
}
