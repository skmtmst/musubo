import { expect, it } from 'vitest'
import { compareInstant } from './instant-order'

it('「+09:00」と「Z」が混ざっても、本当の時刻の順に並ぶ', () => {
  const eleven = '2026-12-28T11:00:00+09:00', nineteen = '2026-12-28T10:00:00.000Z', twenty = '2026-12-28T11:00:00.000Z'
  expect([twenty, eleven, nineteen].sort(compareInstant)).toEqual([eleven, nineteen, twenty])
})
