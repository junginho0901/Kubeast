import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// The Enter that ends a composed word (Korean, Japanese, Chinese) is the input method's: a text field that acts on Enter
// asks isImeKey first. Read from every .tsx: a field (input, textarea, SuggestInput) whose onKeyDown, written in place or
// as a function of the same file, names Enter. A handler from another module (useChatTextarea, explore/keys) has its own test.

const root = join(__dirname, '..')
const FIELDS = new Set(['input', 'textarea', 'SuggestInput', 'TextField', 'Textarea', 'SearchInput', 'QuantityPicker', 'TagInput', 'DateTextInput'])
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : /\.tsx$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : [])

function unguarded(path: string, text: string): { found: number; bad: string[] } {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const named = new Map<string, string>()
  const fields: ts.JsxAttribute[] = []
  const walk = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) named.set(node.name.text, node.initializer.getText(source))
    if (ts.isFunctionDeclaration(node) && node.name) named.set(node.name.text, node.getText(source))
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && FIELDS.has(node.tagName.getText(source))) {
      for (const a of node.attributes.properties) if (ts.isJsxAttribute(a) && a.name.getText(source) === 'onKeyDown') fields.push(a)
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
  let found = 0
  const bad: string[] = []
  for (const a of fields) {
    const value = a.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression : undefined
    if (!value) continue
    const body = ts.isIdentifier(value) ? named.get(value.text) : value.getText(source)
    if (!body || !/['"]Enter['"]/.test(body)) continue
    found += 1
    if (!body.includes('isImeKey(')) bad.push(`${relative(root, path)}:${source.getLineAndCharacterOfPosition(a.getStart(source)).line + 1}`)
  }
  return { found, bad }
}

describe('Enter in a text field', () => {
  it('is not taken while an input method is composing', () => {
    const read = files(root).map((f) => unguarded(f, readFileSync(f, 'utf8')))
    expect(read.reduce((n, r) => n + r.found, 0)).toBeGreaterThan(15)
    expect(read.flatMap((r) => r.bad)).toEqual([])
  }, 30_000)
})
