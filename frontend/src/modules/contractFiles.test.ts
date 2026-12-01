import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { MODULES } from '@/modules/registry'

// A module's contract is two files, one for each part that reads it (docs/core-and-modules.md, "To be decided"): the
// screens' (src/modules/<name>/contract.ts) and the chart's (helm/kubeast/files/modules/<name>.yaml). They share only
// the module's name, which this holds equal.

const CHART = '../helm/kubeast'

// The module names the chart's values switch (modules.<name>.enabled).
function chartModuleKeys(): string[] {
  const values = readFileSync(`${CHART}/values.yaml`, 'utf8')
  const block = values.match(/^modules:\n((?:(?:[ ]+.*|#.*)?\n)*)/m)?.[1] ?? ''
  return [...block.matchAll(/^ {2}([a-z][a-z0-9-]*):/gm)].map((m) => m[1])
}

// The chart's contracts, each by its file's name, with the name it writes.
function chartContracts(): { file: string; name: string }[] {
  return readdirSync(`${CHART}/files/modules`)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => ({ file: f.replace(/\.yaml$/, ''), name: readFileSync(`${CHART}/files/modules/${f}`, 'utf8').match(/^name:\s*(\S+)/m)?.[1] ?? '' }))
}

describe('module contract files', () => {
  it('switches each module the chart has a contract for, by the name its file and the contract give', () => {
    const keys = chartModuleKeys()
    expect(keys).toEqual(['console', 'dashboards', 'deploy', 'ci'])
    const contracts = chartContracts()
    expect(contracts.map((c) => c.file).sort()).toEqual(['ci', 'dashboards', 'deploy'])
    for (const c of contracts) {
      expect(c.name, c.file).toBe(c.file)
      expect(keys, c.file).toContain(c.file)
    }
  })

  it('gives each screens contract of a module the chart may leave off a chart contract and a switch of the same name', () => {
    const keys = chartModuleKeys()
    const files = chartContracts().map((c) => c.file)
    for (const m of MODULES) {
      expect(keys, m.name).toContain(m.name)
      if (!m.alwaysOn) expect(files, m.name).toContain(m.name)
    }
  })
})
