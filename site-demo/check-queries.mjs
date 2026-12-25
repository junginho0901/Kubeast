// Puts every variable value into every query of the demo's dashboards and fails when one has no answer:
//   node site-demo/check-queries.mjs      (after build.sh has extracted .release and installed node_modules)
// A query ending in a comparison (> 0) rightly answers nothing where nothing is wrong; those are counted apart.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const ts = createRequire(new URL('./.release/frontend/package.json', import.meta.url))('typescript')
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL) {
      const url = new URL(specifier, context.parentURL)
      if (!existsSync(url) && existsSync(new URL(url.href + '.ts'))) return { url: url.href + '.ts', shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    const source = () => readFileSync(fileURLToPath(url), 'utf8')
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(source(), { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText }
    if (url.endsWith('.json') && url.includes('/site-demo/')) return { format: 'module', shortCircuit: true, source: 'export default ' + source() }
    return next(url, context)
  },
})
const { answer, documents, namespaces } = await import('./sample/dashboards.ts')
// for make-exports.sh
if (process.argv.includes('--documents')) { console.log(JSON.stringify(documents)); process.exit(0) }

const now = Date.now() / 1000
let queries = 0, asked = 0, healthy = 0
const failed = [], values = new Set()
for (const d of documents) {
  const perNamespace = d.spec.variables.some((v) => v.name === 'namespace')
  for (const [panel, spec] of Object.entries(d.spec.panels)) {
    for (const q of spec.queries) {
      queries++
      for (const namespace of perNamespace && q.expr.includes('$namespace') ? namespaces() : ['']) {
        if (namespace) values.add(namespace)
        asked++
        const expr = q.expr.replaceAll('$namespace', namespace).replaceAll('$service', '.*').replaceAll('$__rate_interval', '1m0s').replaceAll('$__range', '10800s')
        const found = answer(expr)
        const empty = !found || !found.series.some((s) => s.at(now) !== null)
        if (found && empty && /> 0$/.test(q.expr)) healthy++
        else if (empty || found.panel !== d.metadata.id + '/' + panel) failed.push(`${d.metadata.id}/${panel} namespace=${namespace || '-'}: ${found ? 'no series' : 'not in the table'}`)
      }
    }
  }
}
console.log(`dashboard queries: ${queries}, variable values: ${values.size}, asked: ${asked}, without an answer: ${failed.length}, rightly empty (> 0): ${healthy}`)
if (failed.length) {
  console.error(failed.join('\n'))
  process.exit(1)
}
