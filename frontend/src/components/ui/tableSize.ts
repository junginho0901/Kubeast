import { createContext } from 'react'

export type TableSize = 'page' | 'dense' | 'compact'

/** The size of the Table around a cell */
export const TableSizeContext = createContext<TableSize>('page')
