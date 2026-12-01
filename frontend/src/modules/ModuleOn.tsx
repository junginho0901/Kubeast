import type { ReactElement } from 'react'
import RouteFallback from '@/components/RouteFallback'
import { useModulesOn } from '@/modules/useModulesOn'

// An address of a module that is not always on (App.tsx): its page while the chart has the module on, `off` (the page
// of an address no route matches) once /cluster/features says it is off, the loading line until it says. Only the
// first draws the page, so the browser fetches none of an off module's chunks.
export default function ModuleOn({ name, off, children }: { name: string; off: ReactElement; children: ReactElement }) {
  const modules = useModulesOn()
  if (modules.names.includes(name)) return children
  return modules.known ? off : <RouteFallback />
}
