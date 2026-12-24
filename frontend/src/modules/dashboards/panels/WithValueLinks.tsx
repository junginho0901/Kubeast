import type { ReactNode } from 'react'

import type { RowEnv } from './common'
import { ClickNavigate } from './useClickMenu'
import { useValueLinks } from './useValueLinks'
import type { ItemsFor } from './valueItems'

/** Reads the grants the value menus need and hands the panel its function for a row's items; drawn only where the dashboard gave the panel its environment, so a panel in a preview or a picture reads none. */
export default function WithValueLinks({ rowEnv, cluster, children }: { rowEnv: RowEnv | undefined; cluster: string; children: (itemsFor: ItemsFor) => ReactNode }) {
  const itemsFor = useValueLinks(rowEnv, cluster)
  return <ClickNavigate.Provider value={rowEnv?.navigate}>{children(itemsFor)}</ClickNavigate.Provider>
}
