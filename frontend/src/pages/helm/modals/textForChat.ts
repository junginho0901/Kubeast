// What the floating chat is told of a Helm manifest or diff. A long one is cut and says so, with how much was sent.
// No name or count of objects is read from the text: a diff hunk is no whole document, and a guess would be told as fact.

const CAP = 4096

// the lines sent whole, of how many
function cutText(text: string) {
  const sent = text.slice(0, CAP)
  return {
    text: `${sent}\n... (truncated)`,
    said: {
      truncated: `the first ${CAP} of ${text.length} characters; the screen shows the whole text`,
      lines_sent: sent.split('\n').length - 1,
      lines_total: text.replace(/\n$/, '').split('\n').length,
    },
  }
}

export function diffForChat(diff: string) {
  if (diff.length <= CAP) return { diff }
  // the "+" and "-" lines of the hunks: what is before the first "@@" line is the header
  const hunks = diff.split(/^@@.*$/m).slice(1).join('')
  const { text, said } = cutText(diff)
  return {
    diff: text,
    diff_truncated: said.truncated,
    lines_sent: said.lines_sent,
    lines_total: said.lines_total,
    lines_added: hunks.match(/^\+/gm)?.length ?? 0,
    lines_removed: hunks.match(/^-/gm)?.length ?? 0,
  }
}

export function sectionForChat(content: string) {
  if (content.length <= CAP) return { content }
  const { text, said } = cutText(content)
  return { content: text, content_truncated: said.truncated, lines_sent: said.lines_sent, lines_total: said.lines_total }
}
