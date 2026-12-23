#!/usr/bin/env node
// Writes dist/licenses/npm.txt: the licence and notice files of every production package in package-lock.json, which the
// image build runs after the bundle so the notices travel with it (third party notices too). A package with no licence
// file gives its README's licence section, and one with neither is listed with the licence its package.json names.
//
//   node scripts/collect-licenses.mjs [<frontend dir>] [<output file>]

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// third.?party: a package's notices for what it bundles (monaco-editor's ThirdPartyNotices.txt)
const FILE = /^((licen[cs]e|notice|copying)([.-].*)?|third.?party.*)$/i
const README = /^readme(\.(md|markdown|txt))?$/i

// The "License" section of a README, for a package that carries its licence there and in no file: from its heading
// (# or underlined) to the next one of either form
export function readmeLicence(text) {
  const lines = text.split(/\r?\n/)
  const heading = (i) => (/^#{1,6}\s/.test(lines[i]) ? lines[i].replace(/^#+\s*/, '') : /^(=+|-+)\s*$/.test(lines[i + 1] ?? '') && lines[i].trim() ? lines[i] : null)
  const start = lines.findIndex((_, i) => /^\(?licen[cs]e\)?\s*#*\s*$/i.test(heading(i)?.trim() ?? ''))
  if (start < 0) return ''
  let end = start + 2
  while (end < lines.length && heading(end) === null) end++
  return lines.slice(start, end).join('\n').trim()
}

export function collect(root) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const parts = []
  for (const [path, entry] of Object.entries(lock.packages).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!path || entry.dev || entry.devOptional || entry.link) continue
    const dir = join(root, path)
    // an optional package of another platform is not installed, so it is not in the bundle
    if (!existsSync(join(dir, 'package.json'))) continue
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const files = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile()).sort()
    const read = (f) => readFileSync(join(dir, f), 'utf8').trim()
    const texts = files.filter((f) => FILE.test(f)).map(read)
    // a notices file alone does not say the package's own licence: its README may
    if (!files.some((f) => /^(licen[cs]e|copying)/i.test(f))) texts.push(...files.filter((f) => README.test(f)).map((f) => readmeLicence(read(f))).filter(Boolean))
    const named = typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? 'not named')
    parts.push([`== ${pkg.name} ${pkg.version} (${named})`, ...(texts.length ? texts : ['The package carries no licence file.'])].join('\n\n'))
  }
  return `${parts.join('\n\n')}\n`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
  const out = resolve(process.argv[3] ?? join(root, 'dist', 'licenses', 'npm.txt'))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, collect(root))
  console.log(`licences written to ${out}`)
}
