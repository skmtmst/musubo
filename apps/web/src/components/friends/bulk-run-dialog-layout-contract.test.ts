// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BulkRunDialog from './bulk-run-dialog'

const CSS = readFileSync(join(__dirname, 'bulk-run-dialog.module.css'), 'utf8')

afterEach(cleanup)

describe('一括操作ダイアログの構造とレイアウト', () => {
  it('共通Dialogロールで描画され、固定位置の上書きCSSを持たない', () => {
    render(React.createElement(BulkRunDialog, {
      open: true,
      friendIds: ['f-1', 'f-2'],
      selectedFriends: [
        { id: 'f-1', displayName: '山田太郎' },
        { id: 'f-2', displayName: '佐藤花子' },
      ] as never,
      tags: [{ id: 't-1', name: 'VIP' }],
      accountId: 'acc-1',
      onClose: vi.fn(),
      onDone: vi.fn(),
    }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(screen.getAllByRole('button', { name: '閉じる' }).length).toBeGreaterThan(0)
    expect(CSS).not.toContain('position: fixed')
    expect(CSS).not.toContain('left: 256px')
  })

  it('操作カードは最小幅で表を押し広げず、狭い幅で列を減らす', () => {
    // グリッド列定義は happy-dom で実測できないため CSS を確認する。
    expect(CSS).toContain('repeat(3, minmax(0, 1fr))')
    expect(CSS).toContain('repeat(auto-fit, minmax(180px, 1fr))')
  })
})
