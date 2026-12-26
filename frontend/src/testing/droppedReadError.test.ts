import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// A list read with `= []` in place of its answer, by a screen that never looks at the read's error, says "none" or 0
// when the read failed (API keys, Roles, Teams said so). Every such read looks at `error` or `isError`, or is listed
// here with why it may not.

const sources = import.meta.glob(['/src/**/*.{ts,tsx}', '!/src/**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

// `<file> <name the list is given>`: why the empty list misleads nobody, or what is still to fix.
const MAY: Record<string, string> = {
  'pages/AdminAudit.tsx clusters': 'choices of the cluster filter; the log is read and shown without them',
  'pages/Login.tsx teamOptions': 'choices of the Team field on the registration form',
  'pages/admin/AccessRequests.tsx roles': 'marks which approvals the server refuses; it refuses them without the mark',
  'pages/admin/ClusterHygiene.tsx reachable': 'still to fix: the cluster choices are empty with no word why',
  'pages/admin-users/useAdminUserData.ts teamOptions': 'choices of the team field and filter; the users are read on their own',
}

function dropped(file: string, text: string): string[] {
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && ts.isCallExpression(node.initializer)
      && /^use(Infinite)?Query$/.test(node.initializer.expression.getText())) {
      const named = node.name.elements.map((e) => ({ name: (e.propertyName ?? e.name).getText(), as: e.name.getText(), init: e.initializer }))
      const data = named.find((e) => e.name === 'data')
      if (data?.init && ts.isArrayLiteralExpression(data.init) && data.init.elements.length === 0 && !named.some((e) => e.name === 'error' || e.name === 'isError')) {
        found.push(`${file} ${data.as}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return found
}

describe('a list read whose error nobody looks at', () => {
  it('is found', () => {
    expect(dropped('a.tsx', 'const { data: keys = [] } = useQuery({})')).toEqual(['a.tsx keys'])
    expect(dropped('a.ts', 'const { data = [], isLoading } = useInfiniteQuery<string[]>({})')).toEqual(['a.ts data'])
    expect(dropped('a.ts', 'const { data: keys = [], error } = useQuery({})')).toEqual([])
    expect(dropped('a.ts', 'const { data: keys = [], isError: failed } = useQuery({})')).toEqual([])
    expect(dropped('a.ts', 'const { data: one } = useQuery({})')).toEqual([])
  })

  it('is one listed here with its reason, and every line listed still has its read', () => {
    const found = Object.entries(sources)
      .filter(([, text]) => /use(Infinite)?Query\b/.test(text))
      .flatMap(([path, text]) => dropped(path.replace('/src/', ''), text))
    expect(Object.keys(sources).length).toBeGreaterThan(500)
    expect([...new Set(found)].sort()).toEqual(Object.keys(MAY).sort())
  }, 30_000)
})
