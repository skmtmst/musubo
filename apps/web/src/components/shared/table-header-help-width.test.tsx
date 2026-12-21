// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DataTable, TableHeadRow, Td, Th, Tr } from './table'

afterEach(() => {
  cleanup()
})

describe('DataTable 補足「？」付き見出しセル（Th help）', () => {
  it('補足「？」付きの見出しは truncate 指定時も文字を省略ブロックで包まず、文字数トークンだけを渡して列幅の直書きをしない', () => {
    const { container } = render(
      <DataTable presentation="inventory">
        <thead>
          <TableHeadRow>
            <Th truncate>時間</Th>
            <Th help="埋まっている卓を表示します。">卓</Th>
            <Th truncate help="予約枠の補足です。">予約枠</Th>
            <Th truncate align="right">空き</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          <Tr>
            <Td>11:00</Td>
            <Td>—</Td>
            <Td>10席</Td>
            <Td align="right">30席</Td>
          </Tr>
        </tbody>
      </DataTable>,
    )

    const headCells = [...container.querySelectorAll<HTMLTableCellElement>('thead > tr > th')]
    expect(headCells).toHaveLength(4)

    // 通常の truncate 見出しは省略要素で包む
    expect(headCells[0].querySelector('[data-truncated-text]')).not.toBeNull()
    expect(headCells[3].querySelector('[data-truncated-text]')).not.toBeNull()

    // 「？」付き見出しは truncate 指定の有無にかかわらず省略要素で包まず、見出し文字と「？」が同じインライン行に並ぶ
    expect(headCells[1].querySelector('[data-truncated-text]')).toBeNull()
    expect(headCells[1].querySelector('svg[data-help-mark]')).not.toBeNull()
    expect(headCells[1].style.getPropertyValue('--th-help-chars')).toBe('1')

    expect(headCells[2].querySelector('[data-truncated-text]')).toBeNull()
    expect(headCells[2].querySelector('svg[data-help-mark]')).not.toBeNull()
    expect(headCells[2].style.getPropertyValue('--th-help-chars')).toBe('3')

    // JS で th.style.width を直書きしない（幅往復時に table-layout: fixed の最小幅が固着するのを防ぐ）
    expect(headCells.every((cell) => cell.style.width === '')).toBe(true)
  })
})
