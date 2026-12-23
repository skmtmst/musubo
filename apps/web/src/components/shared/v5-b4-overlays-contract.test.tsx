// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dialog from './dialog'
import NotificationPanel from './notification-panel'
import LinkedActionList from '../friend-fields/linked-action-list'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (name: string) => readFileSync(join(HERE, name), 'utf8')
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

afterEach(cleanup)

describe('V5 B4 オーバーレイ共通部品', () => {
  it('標準・重要操作ダイアログが確認中と失敗の状態を持つ', () => {
    const html = renderToStaticMarkup(<div>
      <Dialog open modal={false} title="保存しますか？" description="次回から反映します" onCancel={vi.fn()} onConfirm={vi.fn()} />
      <Dialog open modal={false} tone="destructive" title="統合しますか？" description="元に戻せません" busy error="確認できません" onCancel={vi.fn()} onConfirm={vi.fn()} />
    </div>)
    expect(html).toContain('role="alertdialog"')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('確認できません')
  })

  it('通知パネルは開・未読・フィルター・読込・失敗をpropsで受ける', () => {
    const html = renderToStaticMarkup(<NotificationPanel
      open inline unreadCount={1} activeFilter="all"
      filters={[{ id: 'all', label: 'すべて', count: 1 }]}
      items={[{ id: '1', title: '送信失敗', meta: '昨日 10:04', unread: true }]}
      onFilterChange={vi.fn()} onMarkAllRead={vi.fn()}
    />)
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('未読')
    expect(html).toContain('送信失敗')
    const unavailable = renderToStaticMarkup(<NotificationPanel
      open inline unreadCount={0} activeFilter="all"
      filters={[{ id: 'all', label: 'すべて', count: null }]}
      items={[]}
      error="通知を読み込めませんでした"
      onFilterChange={vi.fn()} onMarkAllRead={vi.fn()}
    />)
    expect(unavailable).toContain('>—<')
    expect(unavailable).toContain('通知を読み込めませんでした')
  })

  it('タグ連動アクション一覧は追加操作で初期遅延0分・タグ解除時キャンセル付きのアクションを追加できる', () => {
    const onChange = vi.fn()
    render(<LinkedActionList value={[]} onChange={onChange} accountId={null} />)
    fireEvent.click(screen.getByRole('button', { name: /行うことを足す/ }))
    const menuItems = screen.getAllByRole('menuitem')
    const textItem = menuItems.find((item) => /テキスト|メッセージ/.test(item.textContent ?? '')) ?? menuItems[0]
    expect(textItem).toBeTruthy()
    fireEvent.click(textItem!)
    expect(onChange).toHaveBeenCalledTimes(1)
    const added = onChange.mock.calls[0][0][0]
    expect(added.id).toBeTruthy()
    expect(added.definition?.params).toEqual(expect.objectContaining({ delayMinutes: 0, cancelIfTagRemoved: true }))
  })

  it('CSSモジュールは生の色とローカル変数を持たず、フォーカスを消さない', () => {
    for (const name of ['dialog.module.css', 'drawer.module.css', 'notice.module.css', 'action-menu.module.css', 'notification-panel.module.css']) {
      const css = withoutComments(read(name))
      expect(css, `${name} に生の色がある`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(css, `${name} がローカル変数を定義している`).not.toMatch(/^\s*--(?!tw-)[a-z-]+:/m)
      expect(css, `${name} がフォーカス輪郭を消している`).not.toMatch(/outline:\s*(?:0|none)/)
      expect(css, `${name} がfocus-visibleを保証していない`).toMatch(/:focus-visible[^{]*\{[^}]*outline:\s*revert;/s)
    }
  })

  it('ダイアログのボタンは最小幅を保ち、長いラベルを折り返さない', () => {
    const css = read('dialog.module.css')
    expect(css).toMatch(/:root \.designButton \{[^}]*min-width: 0;/s)
    for (const className of ['designButton']) {
      expect(css).toMatch(new RegExp(`\\.${className} \\{[^}]*width: auto;[^}]*white-space: nowrap;`, 's'))
    }
  })
})
