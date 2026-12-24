import { describe, expect, it } from 'vitest'

import { runTransforms } from './index'
import type { Table } from './types'

const table: Table = {
  refId: 'A',
  fields: [
    { name: 'namespace', type: 'string', values: ['a', 'a', 'a'] },
    { name: 'pod', type: 'string', values: ['p1', 'p2', 'p3'] },
  ],
}

describe('Group by on a text column, as Grafana 13.4.0 draws it', () => {
  for (const id of ['groupBy', 'groupToNestedTable']) {
    it(`${id} counts 3 pods and keeps the first and last names`, () => {
      const options = { fields: { namespace: { operation: 'groupby', aggregations: [] }, pod: { operation: 'aggregate', aggregations: ['count', 'first', 'lastNotNull'] } } }
      const [out] = runTransforms([table], [{ id, options }]).tables
      const got = out.fields.filter((f) => f.name.startsWith('pod (')).map((f) => [f.name, f.type, f.values])
      expect(got).toEqual([['pod (count)', 'number', [3]], ['pod (first)', 'string', ['p1']], ['pod (lastNotNull)', 'string', ['p3']]])
    })
  }
})
