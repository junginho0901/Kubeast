import { createContext } from 'react'

/** Whether the view shows alarms only: a panel not past its first threshold step is drawn dim (the view's toggle, `alarms=1`). */
export const AlarmOnlyContext = createContext(false)
