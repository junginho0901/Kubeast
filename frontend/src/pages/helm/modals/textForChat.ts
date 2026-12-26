// What the floating chat is told of a Helm manifest or diff. A long one is cut and says so, with how much was sent.
// No name or count of objects is read from the text: a diff hunk is no whole document, and a guess would be told as fact.

const CAP = 4096
// The chat keeps 8 KB of a screen (utils/aiContext/tokenBudget) and drops a text that does not fit, so it is held to
// bytes as well: what is left is for the fields beside it.
const BYTES = 6144
const encoder = new TextEncoder()

// the start of the text the chat can take: at most CAP characters and BYTES bytes as JSON
function fitting(text: string) {
  let end = 0
  let bytes = 0
  for (const ch of text) {
    bytes += encoder.encode(JSON.stringify(ch)).length - 2
    if (end + ch.length > CAP || bytes > BYTES) break
    end += ch.length
  }
  return text.slice(0, end)
}

// the lines sent whole, of how many
function cutText(text: string, sent: string) {
  return {
    text: `${sent}\n... (truncated)`,
    said: {
      truncated: `the first ${sent.length} of ${text.length} characters; the screen shows the whole text`,
      lines_sent: sent.split('\n').length - 1,
      lines_total: text.replace(/\n$/, '').split('\n').length,
    },
  }
}

export function diffForChat(diff: string) {
  const sent = fitting(diff)
  if (sent === diff) return { diff }
  // the "+" and "-" lines of the hunks: what is before the first "@@" line is the header
  const hunks = diff.split(/^@@.*$/m).slice(1).join('')
  const { text, said } = cutText(diff, sent)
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
  const sent = fitting(content)
  if (sent === content) return { content }
  const { text, said } = cutText(content, sent)
  return { content: text, content_truncated: said.truncated, lines_sent: said.lines_sent, lines_total: said.lines_total }
}
