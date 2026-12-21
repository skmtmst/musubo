// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RovingTbody } from './row-roving'

afterEach(cleanup)

describe('RovingTbody の行キーボード移動契約', () => {
  it('1行にTabの止まりを1つに絞り、左右・上下矢印で行内外の操作へ移動できる', () => {
    render(
      React.createElement('table', null,
        React.createElement(RovingTbody, null,
          React.createElement('tr', null,
            React.createElement('td', null, React.createElement('input', { type: 'checkbox', 'aria-label': '行1を選択' })),
            React.createElement('td', null, React.createElement('a', { href: '/item/1' }, '項目1')),
            React.createElement('td', null, React.createElement('button', { type: 'button' }, '操作1')),
          ),
          React.createElement('tr', null,
            React.createElement('td', null, React.createElement('input', { type: 'checkbox', 'aria-label': '行2を選択' })),
            React.createElement('td', null, React.createElement('a', { href: '/item/2' }, '項目2')),
            React.createElement('td', null, React.createElement('button', { type: 'button' }, '操作2')),
          ),
        ),
      ),
    )

    const link1 = screen.getByRole('link', { name: '項目1' })
    const link2 = screen.getByRole('link', { name: '項目2' })
    const check1 = screen.getByRole('checkbox', { name: '行1を選択' })
    const btn1 = screen.getByRole('button', { name: '操作1' })

    expect(link1.tabIndex).toBe(0)
    expect(check1.tabIndex).toBe(-1)
    expect(btn1.tabIndex).toBe(-1)

    link1.focus()
    fireEvent.keyDown(link1, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(btn1)

    fireEvent.keyDown(btn1, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '操作2' }))

    link1.focus()
    fireEvent.keyDown(link1, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(link2)
  })
})
