// Core and module boundaries of the console, run by `npm run lint:boundaries` in a CI job that is not a
// required check; eslint-boundaries-suppressions.json holds the crossings already there, so only a new one is reported.
// The parts and their rules are in docs/core-and-modules.md.
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

const shell = [
  'src/main.tsx',
  'src/main.test.ts',
  'src/App.tsx',
  'src/App.lazy.test.ts',
  'src/components/Layout.tsx',
  'src/components/Layout.*.test.ts',
  'src/components/LazyResourceDetailDrawer.tsx',
  'src/components/login/**',
  'src/pages/Login.tsx',
  'src/pages/Login.*.test.ts',
  'src/modules/registry.ts',
  'src/modules/registry.test.ts',
  'src/modules/useModulesOn.ts',
  'src/modules/ModuleOn.tsx',
  'src/modules/ModuleOn.test.ts',
  'src/modules/contractFiles.test.ts',
  'src/modules/dashboardsOff.test.ts',
]
const shared = [
  'src/components/**',
  'src/hooks/**',
  'src/utils/**',
  'src/services/**',
  'src/contexts/**',
  'src/constants/**',
  'src/i18n/**',
  'src/testing/**',
  'src/vite-env.d.ts',
  'src/modules/contract.ts',
  'src/modules/ModuleSlotsContext.ts',
]
const modules = {
  console: ['src/pages/**', 'src/components/resource-detail/**', 'src/components/ResourceDetailDrawer.tsx', 'src/modules/console/**'],
  dashboards: ['src/modules/dashboards/**'],
  deploy: ['src/modules/deploy/**'],
  ci: ['src/modules/ci/**'],
}

// An import names a file by @/ or by a relative path; the folder and file names matched here are used once in src.
const up = String.raw`^\.{1,2}/(\.\./)*`
const end = String.raw`(\.tsx?)?(\?|$)`
const shellTargets = [
  String.raw`^@/(App|main)` + end,
  String.raw`^@/components/(Layout|LazyResourceDetailDrawer)` + end,
  String.raw`^@/components/login(/|$)`,
  String.raw`^@/pages/Login` + end,
  up + String.raw`(App|main)` + end,
  up + String.raw`(components/)?(Layout|LazyResourceDetailDrawer)` + end,
  up + String.raw`(components/)?login(/|$)`,
  up + String.raw`(pages/)?Login` + end,
]
const moduleTargets = {
  console: [
    String.raw`^@/pages(?!/Login` + end + String.raw`)(/|$)`,
    String.raw`^@/components/(resource-detail(/|$)|ResourceDetailDrawer` + end + ')',
    up + String.raw`pages(?!/Login` + end + String.raw`)(/|$)`,
    up + String.raw`(components/)?(resource-detail(/|$)|ResourceDetailDrawer` + end + ')',
  ],
}
for (const name of Object.keys(modules)) {
  moduleTargets[name] = [...(moduleTargets[name] ?? []), String.raw`^@/modules/${name}(/|$)`, up + String.raw`modules/${name}(/|$)`]
}
// A module's contract file (src/modules/<name>/contract.ts) is what the shell's registry reads of it, so the shell
// imports it directly; the rest of a module only through import().
const notContract = (targets) => targets.map((t) => t.replace(/\(\/\|\$\)$/, String.raw`(?!/contract(\.tsx?)?(\?|$))(/|$)`))
const known = String.raw`^@/(?!((App|main)` + end + String.raw`|(components|hooks|utils|services|contexts|constants|i18n|testing|pages|modules)(/|$)|index\.css$))`

function refuse(targets, message, allowTypeImports = false) {
  return targets.map((regex) => ({ regex, message, caseSensitive: true, allowTypeImports }))
}
function refuseLazy(targets, message) {
  return targets.map((regex) => ({ selector: `ImportExpression[source.value=/${regex.replaceAll('/', '\\x2F')}/]`, message }))
}
function block(name, files, ignores, rules) {
  const patterns = [...rules.flatMap((r) => r.patterns), ...refuse([known], 'Nothing in src is outside the shell, the shared code and the modules.')]
  const lazy = rules.flatMap((r) => r.lazy ?? [])
  return {
    name: `boundaries/${name}`,
    files,
    ignores,
    rules: {
      'no-restricted-imports': ['error', { patterns }],
      ...(lazy.length ? { 'no-restricted-syntax': ['error', ...lazy] } : {}),
    },
  }
}

const notShared = [...shell, ...Object.values(modules).flat()]
const others = (name) => Object.keys(modules).filter((m) => m !== name).flatMap((m) => moduleTargets[m])

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['src/**/*.{ts,tsx,js,jsx,mjs}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  block('unknown', ['src/**/*.{ts,tsx,js,jsx,mjs}'], [...notShared, ...shared], [
    { patterns: refuse(['.*'], 'This file is in no part of the console; name its part in eslint.boundaries.config.js.'), lazy: refuseLazy(['.*'], 'This file is in no part of the console.') },
  ]),
  block('shared', shared, notShared, [
    { patterns: refuse(Object.values(moduleTargets).flat(), 'Shared code does not import a module.'), lazy: refuseLazy(Object.values(moduleTargets).flat(), 'Shared code does not load a module.') },
    { patterns: refuse(shellTargets, 'Shared code does not import the shell.'), lazy: refuseLazy(shellTargets, 'Shared code does not load the shell.') },
  ]),
  block('shell', shell, [], [
    { patterns: refuse(notContract(Object.values(moduleTargets).flat()), 'The shell loads a module with import(), so its code stays in its own chunk.', true) },
  ]),
  ...Object.keys(modules).map((name) =>
    block(`module-${name}`, modules[name], shell, [
      { patterns: refuse(others(name), 'A module does not import another module.'), lazy: refuseLazy(others(name), 'A module does not load another module.') },
      { patterns: refuse(shellTargets, 'A module does not import the shell.'), lazy: refuseLazy(shellTargets, 'A module does not load the shell.') },
    ]),
  ),
])
