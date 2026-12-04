// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FolderPanel from './folder-panel'

const css = readFileSync(join(__dirname, 'folder-panel.module.css'), 'utf8')

afterEach(cleanup)

describe('フォルダの「…」と件数', () => {
  it('操作あり行にdata-has-actionsを付け、メニュー箱にrelativeを重ねない', () => {
    const { container } = render(
      React.createElement(FolderPanel, {
        rows: [
          { id: 'all', label: 'すべて', kind: 'all', count: 5 },
          { id: 'f-1', label: '通常', kind: 'folder', count: 3, onEdit: vi.fn(), onDelete: vi.fn() },
        ],
        activeId: 'all',
        onSelect: vi.fn(),
      }),
    )
    const rowsWithActions = container.querySelectorAll('[data-has-actions]')
    expect(rowsWithActions).toHaveLength(1)
    const menuBox = rowsWithActions[0]?.querySelector('button[aria-haspopup="menu"]')?.parentElement
    expect(menuBox).not.toBeNull()
    expect(menuBox?.className.split(/\s+/)).not.toContain('relative')
    expect(css).toMatch(/\.row\[data-has-actions\]:not\(\[data-active\]\):is\(:hover, :focus-within, \[data-menu-open\]\) \.count \{ visibility: hidden; \}/)
  })

  it('選んでいない行の「…」は件数の場所（右端・上下の真ん中）に重ね、場所を取らない', () => {
    expect(css).toMatch(/\.row:not\(\[data-active\]\) \.menu \{\s*position: absolute; right: 10px; top: 50%; translate: 0 -50%;/)
    expect(css).not.toMatch(/margin-inline-start: -8px/)
  })
})
