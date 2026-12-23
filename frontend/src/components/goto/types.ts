// What the Go to window lists and what a choice does. The choice is data (not a function), so a test reads it and the
// window runs it with the screen's own tools: it only goes somewhere, it never changes anything.

export type GoToAction =
  | { type: 'navigate'; to: string }
  | { type: 'cluster'; id: string }
  | { type: 'detail'; kind: string; namespace?: string; name: string; api?: string }

export type GoToGroupId = 'recent' | 'screens' | 'clusters' | 'kinds' | 'module' | 'pods'

export type GoToItem = {
  id: string
  label: string
  // the second line: the menu group of a screen, the namespace of a pod, the API group of a kind
  detail?: string
  action: GoToAction
}

export type GoToGroup = {
  id: string
  // the group's name, in English in every language (a screen name)
  title: string
  items: GoToItem[]
  // why the group has no lines, or what it is doing: refused, failed, reading, none; partial: the lines are only some of what there is
  note?: { kind: 'reading' | 'refused' | 'failed' | 'none' | 'partial'; text: string }
}
