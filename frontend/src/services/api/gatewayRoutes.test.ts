import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// A screen's call has to reach a service through the gateway (helm/kubeast/files/nginx.conf, which docker compose mounts
// too), and the service has to have that route. A call no location routes meets `location /api/` (a JSON 404) or the
// SPA: the GitOps lists called /api/v1/gitops/<tool>, which the gateway has no location for, and every browser test
// answered them from page.route. This reads the files: every literal path of a call under src (client.get/post/...,
// fetch and WebSocket paths that begin /api/v1) is followed through nginx's own order (exact, longest ^~ prefix, regex in
// file order, longest prefix), through a rewrite or the proxy_pass path, to k8s-service's chi routes.

const FRONTEND = process.cwd()
const REPO = resolve(FRONTEND, '..')
const SRC = join(FRONTEND, 'src')

type Location = { kind: '=' | '^~' | '~' | '~*' | ''; path: string; upstream?: string; passUri?: string; rewrites: { re: RegExp; to: string }[]; returns?: boolean }

function parseNginx(text: string): Location[] {
  const out: Location[] = []
  const re = /^\s*location\s+(?:(=|\^~|~\*|~)\s+)?(\S+)\s*\{/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    let depth = 1
    let i = re.lastIndex
    while (depth > 0 && i < text.length) {
      if (text[i] === '{') depth++
      else if (text[i] === '}') depth--
      i++
    }
    const body = text.slice(re.lastIndex, i)
    if (m[2].startsWith('@')) continue
    const loc: Location = { kind: (m[1] ?? '') as Location['kind'], path: m[2], rewrites: [] }
    const pass = /^\s*proxy_pass\s+http:\/\/([a-z0-9-]+)(?::\d+)?(\/\S*)?\s*;/m.exec(body)
    if (pass) {
      loc.upstream = pass[1]
      loc.passUri = pass[2]
    }
    loc.rewrites = [...body.matchAll(/^\s*rewrite\s+(\S+)\s+(\S+)\s+break\s*;/gm)].map((rw) => ({ re: new RegExp(rw[1]), to: rw[2] }))
    if (/^\s*return\s+404/m.test(body)) loc.returns = true
    out.push(loc)
  }
  return out
}

// The module locations (helm/kubeast/files/modules/*.yaml `api:`) are mounted while the module is on.
function moduleLocations(): Location[] {
  const dir = join(REPO, 'helm/kubeast/files/modules')
  const out: Location[] = []
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.yaml'))) {
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/prefix:\s*(\/\S+?)\s*[,\n}]/g)) {
      out.push({ kind: '^~', path: m[1], upstream: `module:${f.replace('.yaml', '')}`, rewrites: [] })
    }
  }
  return out
}

// with alerting.mode c the chart puts the alert engine's location into the file (kubeast.gatewayNginxConf)
const ENGINE_LOCATION = /\$alertEngine := `([^`]*)`/.exec(readFileSync(join(REPO, 'helm/kubeast/templates/_helpers.tpl'), 'utf8'))?.[1] ?? ''
// with alerting.mode b the chart puts the rule objects' location into the file (kubeast.gatewayNginxConf)
const RULES_LOCATION = /\$alertRules := `([^`]*)`/.exec(readFileSync(join(REPO, 'helm/kubeast/templates/_helpers.tpl'), 'utf8'))?.[1] ?? ''

const LOCATIONS = [...parseNginx(readFileSync(join(REPO, 'helm/kubeast/files/nginx.conf'), 'utf8')), ...parseNginx(ENGINE_LOCATION), ...parseNginx(RULES_LOCATION), ...moduleLocations()]

function pick(path: string): Location | undefined {
  const exact = LOCATIONS.find((l) => l.kind === '=' && l.path === path)
  if (exact) return exact
  const prefixes = LOCATIONS.filter((l) => (l.kind === '' || l.kind === '^~') && path.startsWith(l.path))
  const longest = prefixes.sort((a, b) => b.path.length - a.path.length)[0]
  if (longest?.kind === '^~') return longest
  const regex = LOCATIONS.find((l) => (l.kind === '~' || l.kind === '~*') && new RegExp(l.path, l.kind === '~*' ? 'i' : '').test(path))
  return regex ?? longest
}

type Reached = { location: string; upstream: string; path: string } | { failure: string }

function reach(path: string): Reached {
  const loc = pick(path)
  if (!loc) return { failure: 'no location' }
  if (loc.path === '/') return { failure: 'the SPA (location /) answers it' }
  if (loc.returns || !loc.upstream) return { failure: `location ${loc.path} is the gateway's 404` }
  let sent = path
  const rw = loc.rewrites.find((r) => r.re.test(path))
  if (rw) sent = path.replace(rw.re, rw.to)
  else if (loc.passUri !== undefined && (loc.kind === '' || loc.kind === '^~')) sent = loc.passUri + path.slice(loc.path.length)
  return { location: loc.path, upstream: loc.upstream, path: sent }
}

type Route = { method: string; pattern: string }
// A segment the screen fills (`x`, a name or a kind chosen at run time) fits a literal segment of the route too.
function routeFits(rt: Route, sent: string): boolean {
  const want = rt.pattern.split('/')
  const got = sent.split('/')
  const wild = want[want.length - 1] === '*'
  if (wild ? got.length < want.length - 1 : got.length !== want.length) return false
  return want.every((w, i) => (w === '*' && i === want.length - 1) || w.startsWith('{') || w === got[i] || got[i] === 'x')
}
function serverRoutes(): Route[] {
  const out: Route[] = []
  // the routes of internal/routes, and those main.go registers itself (the recordings, which span clusters)
  const dirs = ['services/k8s-service-go/internal/routes', 'services/k8s-service-go/cmd/server']
  for (const file of dirs.flatMap((d) => readdirSync(join(REPO, d)).filter((n) => n.endsWith('.go') && !n.endsWith('_test.go')).map((n) => join(REPO, d, n)))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/\.(Get|Post|Put|Patch|Delete)\(\s*"(\/api\/v1[^"]*)"/g)) {
      out.push({ method: m[1].toUpperCase(), pattern: m[2] })
    }
  }
  return out
}
const ROUTES = serverRoutes()

type Call = { file: string; method: string; path: string; dynamic: boolean }

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(n) && !/\.test\.(ts|tsx)$/.test(n)) out.push(p)
  }
  return out
}

// A literal or template literal starting at `i` (a quote); returns its alternatives with ${...} as one segment `x`
// (a conditional of two strings expands to both).
function readLiteral(src: string, i: number): { alts: string[]; end: number } | undefined {
  const q = src[i]
  if (q !== "'" && q !== '"' && q !== '`') return undefined
  let alts = ['']
  let j = i + 1
  while (j < src.length && src[j] !== q) {
    if (src[j] === '\\') {
      j += 2
      continue
    }
    if (q === '`' && src[j] === '$' && src[j + 1] === '{') {
      let depth = 1
      let k = j + 2
      while (depth > 0 && k < src.length) {
        if (src[k] === '{') depth++
        else if (src[k] === '}') depth--
        k++
      }
      const expr = src.slice(j + 2, k - 1)
      if (j === i + 1 && !/^[A-Za-z_]\w*$/.test(expr)) return undefined // a path that starts with an expression is the call's own
      if (j === i + 1) {
        // a path that starts with a constant of the file (`${base}/x`): its value, or the call is left out as unread
        const decl = new RegExp(`(?:const|let)\\s+${expr}\\s*(?::[^=]+)?=\\s*['"\`]([^'"\`$]*)['"\`]`).exec(src)
        if (!decl) return undefined
        alts = [decl[1]]
        j = k
        continue
      }
      const cond = /\?\s*'([^']*)'\s*:\s*'([^']*)'\s*$/.exec(expr)
      const repl = cond ? [cond[1], cond[2]] : ['x']
      alts = alts.flatMap((a) => repl.map((r) => a + r))
      j = k
      continue
    }
    alts = alts.map((a) => a + src[j])
    j++
  }
  return { alts, end: j + 1 }
}

// A call whose path is not written in the call: a constant, a function of the same or another file, or readPath of the
// dashboards' reads (a namespace's console route, else the query pool under /obs). What it cannot read stays dynamic.
const declared = (name: string, src: string): { rhs: string; src: string } | undefined => {
  const re = new RegExp(`(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:\\([^)]*\\)\\s*(?::\\s*\\w+)?\\s*=>\\s*)?`, 'g')
  // the nearest one before the call in its own file, else another file's
  for (const s of [src, ...SOURCES]) {
    const m = [...s.matchAll(re)].pop()
    if (m) return { rhs: s.slice(m.index + m[0].length, m.index + m[0].length + 400), src: s }
  }
  return undefined
}
function pathsOf(expr: string, src: string, depth = 0): string[] | undefined {
  if (depth > 4) return undefined
  // a template that starts with another path of the file: `${base(id)}/x`
  const head = /^`\$\{(\w+)\([^()]*\)\}([^`]*)`/.exec(expr)
  if (head) return pathsOf(`${head[1]}()`, src, depth + 1)?.flatMap((a) => pathsOf(`\`${head[2]}\``, src, depth + 1)!.map((b) => a + b))
  if (/^['"`]/.test(expr)) return readLiteral(expr, 0)?.alts
  const two = /^[\w.]+\s*\?\s*('[^']*'|`[^`]*`)\s*:\s*('[^']*'|`[^`]*`)/.exec(expr)
  if (two) return [two[1], two[2]].flatMap((l) => readLiteral(l, 0)!.alts)
  const name = /^([A-Za-z_]\w*)/.exec(expr)?.[1]
  if (!name) return undefined
  if (name === 'readPath') {
    const arg = expr.slice('readPath('.length)
    const of = pathsOf(arg, src, depth + 1)
    // a path already chosen by the namespace goes with that side alone
    const byNamespace = /^\w/.test(arg) && /^namespace\s*\?/.test(declared(/^\w+/.exec(arg)![0], src)?.rhs ?? '')
    if (byNamespace && of?.length === 2) return [`/cluster/namespaces/x${of[0]}`, `/obs${of[1]}`]
    return of?.flatMap((p) => [`/cluster/namespaces/x${p}`, `/obs${p}`])
  }
  const d = declared(name, src)
  return d && pathsOf(d.rhs, d.src, depth + 1)
}

function callsOf(file: string): Call[] {
  const src = readFileSync(file, 'utf8')
  const out: Call[] = []
  const rel = file.slice(SRC.length + 1)
  const verbs = /\b(?:client|apiClient)\.(get|post|put|patch|delete)(?:<[^()]*?>)?\(\s*/g
  let m: RegExpExecArray | null
  while ((m = verbs.exec(src))) {
    const lit = readLiteral(src, verbs.lastIndex)
    const alts = lit?.alts.every((a) => a.startsWith('/')) ? lit.alts : pathsOf(src.slice(verbs.lastIndex, verbs.lastIndex + 400), src.slice(0, verbs.lastIndex))
    if (!alts) {
      out.push({ file: rel, method: m[1].toUpperCase(), path: '', dynamic: true })
      continue
    }
    for (const a of alts) out.push({ file: rel, method: m[1].toUpperCase(), path: '/api/v1' + a.replace(/\?.*$/, ''), dynamic: false })
  }
  // fetch(...) and a socket path that already begins /api/v1
  for (const lm of src.matchAll(/[`'"](?=\/api\/v1\/)/g)) {
    const at = lm.index as number
    const lit = readLiteral(src, at)
    if (!lit) continue
    const before = src.slice(Math.max(0, at - 40), at)
    if (/(path|WebSocket\(|buildWsUrl\(|fetch\(|return|:|\?)\s*$/.test(before) === false) continue
    if (/\bpath:\s*$/.test(before)) continue // a watch's path is the watch multiplexer's own message
    for (const a of lit.alts) {
      const p = a.replace(/\?.*$/, '').replace(/\$$/, '')
      if (/\/(ws|stream)$/.test(p) || /fetch\($/.test(before)) out.push({ file: rel, method: 'GET', path: p, dynamic: false })
    }
  }
  return out
}

function normalised(p: string): string {
  return p.replace(/\/+/g, '/').replace(/\/$/, '')
}

const SOURCES = walk(SRC).map((f) => readFileSync(f, 'utf8'))

describe('every path a screen calls reaches a service through the gateway', () => {
  const calls = walk(SRC).flatMap(callsOf).filter((c) => !c.dynamic)
  const unique = new Map<string, Call>()
  for (const c of calls) unique.set(`${c.method} ${normalised(c.path)}`, c)

  it('reads the calls (a regression of this reader itself would pass everything)', () => {
    expect(unique.size).toBeGreaterThan(150)
    expect(unique.has('GET /api/v1/cluster/pods/page')).toBe(true)
  })

  it('the paths of a stream and a GitOps list are among them', () => {
    const keys = [...unique.keys()]
    expect(keys.some((k) => /\/pods\/x\/attach\/ws$/.test(k))).toBe(true)
    expect(keys.some((k) => /\/gitops\//.test(k))).toBe(true)
  })

  // a call this file cannot read is a call nothing here checks
  it('reads the path of every call, also one built apart from the call', () => {
    expect(walk(SRC).flatMap(callsOf).filter((c) => c.dynamic)).toEqual([])
    for (const k of ['GET /api/v1/traces/tags', 'GET /api/v1/obs/traces/search', 'GET /api/v1/cluster/pods/map']) expect(unique.has(k)).toBe(true)
  })

  it('no call is answered by the gateway 404 or the SPA, and k8s-service has the route it is sent to', () => {
    const failures: string[] = []
    for (const [key, c] of unique) {
      const r = reach(normalised(c.path))
      if ('failure' in r) {
        failures.push(`${key} (${c.file}): ${r.failure}`)
        continue
      }
      if (r.upstream !== 'k8s-service') continue
      const sent = normalised(r.path)
      if (!ROUTES.some((rt) => rt.method === c.method && routeFits(rt, sent))) failures.push(`${key} (${c.file}): k8s-service has no ${c.method} ${sent} (sent by location ${r.location})`)
    }
    expect(failures).toEqual([])
  })

  it.runIf(!!process.env.GATEWAY_ROUTE_TABLE)('writes the table of calls to the file named by GATEWAY_ROUTE_TABLE', () => {
    const rows = [...unique.entries()].map(([key, c]) => {
      const r = reach(normalised(c.path))
      return `| ${key} | ${c.file} | ${'failure' in r ? r.failure : `${r.location} | ${r.upstream} | ${normalised(r.path)}`} |`
    })
    writeFileSync(process.env.GATEWAY_ROUTE_TABLE as string, rows.join('\n') + '\n')
  })

  it('the reader finds a gateway miss: /api/v1/gitops/argocd has no location, /api/v1/cluster/gitops/argocd has', () => {
    expect('failure' in reach('/api/v1/gitops/argocd')).toBe(true)
    const r = reach('/api/v1/cluster/gitops/argocd')
    expect('failure' in r).toBe(false)
    if (!('failure' in r)) expect(r).toMatchObject({ upstream: 'k8s-service', path: '/api/v1/gitops/argocd' })
  })
})
