import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// The groups where opening a choice acts (a shell, a followed log, a read that is sent) or drops a draft: an arrow key
// must only move the focus there. Each is named by its file and what its `value` reads.
const MANUAL = [
  'components/LogFilesView.tsx value',
  'components/resource-detail/ResourceDetailHeader.tsx tab',
  'modules/dashboards/DashboardListPage.tsx tab',
  'modules/dashboards/DashboardViewPage.tsx String(tab.index)',
  'modules/dashboards/appMap/AppMapPage.tsx tab',
  'modules/dashboards/edit/DashboardEditor.tsx tab',
  'modules/dashboards/edit/builder/PromQueryBuilder.tsx effective',
  'pages/Cost.tsx aggregate',
  'pages/Monitoring.tsx activeTab',
  'pages/Timeline.tsx String(hours)',
  'pages/Timeline.tsx eventFilter',
  'pages/admin/RegisterClusterDialog.tsx activeTab',
  'pages/alerts/AlertInbox.tsx activeTab',
  'pages/alerts/AlertInbox.tsx scope',
  'pages/cluster-view/PodDetailTabs.tsx activeTab',
  'pages/helm/ReleaseDetail.tsx tab',
  'pages/helm/modals/RevisionDetailModal.tsx tab',
  'pages/resource-graph/ResourceGraphHeader.tsx groupBy',
  'pages/resource-graph/ResourceGraphHeader.tsx groupPods',
  'pages/resource-graph/TrafficControls.tsx source as TrafficSource',
  'pages/resource-graph/TrafficControls.tsx view',
  'pages/security/PolicyReports.tsx tab',
]

const root = fileURLToPath(new URL('../../', import.meta.url))

function manualGroups(file: string): string[] {
  const text = readFileSync(root + file, 'utf8')
  if (!text.includes('activation="manual"')) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const walk = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const read = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map((a) => [a.name.getText(), a.initializer]))
      const activation = read.get('activation')
      if (activation && ts.isStringLiteral(activation) && activation.text === 'manual') {
        const value = read.get('value')
        found.push(`${file} ${value && ts.isJsxExpression(value) ? value.expression?.getText() : value?.getText()}`)
      }
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
  return found
}

describe('manual activation', () => {
  it('is on exactly these groups', () => {
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
    expect(files.flatMap(manualGroups).sort()).toEqual([...MANUAL].sort())
  })
})
