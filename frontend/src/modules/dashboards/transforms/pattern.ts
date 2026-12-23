// The pattern a transformation option holds, read as the dashboard format documents it: a text that does not begin with a
// slash must match a whole name; "/expression/flags" is a regular expression with those flags. Null where it is not valid.

const FLAGS = /^[gimsy]*$/

export function stringToJsRegex(text: string): RegExp | null {
  try {
    if (!text.startsWith('/')) {
      // read on its own first: an unpaired bracket must not close the group put around it
      new RegExp(text)
      return new RegExp(`^(?:${text})$`)
    }
    const end = text.lastIndexOf('/')
    const flags = text.slice(end + 1)
    if (end === 0 || !FLAGS.test(flags)) return null
    return new RegExp(text.slice(1, end), flags)
  } catch {
    return null
  }
}

/** A test that does not carry a global expression's position from one text to the next. */
export function testRe(re: RegExp, text: string): boolean {
  re.lastIndex = 0
  return re.test(text)
}
