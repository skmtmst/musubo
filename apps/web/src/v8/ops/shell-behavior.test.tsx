// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { OpsMe } from '@/lib/api'
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
const logout = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/logout', () => ({ logoutAndGoToLogin: logout }))
import OpsShellV8, { OpsHead } from './shell'
const me = { id: 'ops-1', name: '運営担当', email: null, readOnly: false, totpEnabled: true, lineLinked: false, legacy: false, impersonation: null } as OpsMe
const props = { me, meError: '', onRetryMe: () => {}, pathname: '/ops/members', children: <p>中身</p> }
afterEach(() => { cleanup(); logout.mockClear() })
describe('運営の自分の操作とメニューを閉じる動き', () => {
  it('担当者の取得に失敗しても再読込とログアウトを使える', async () => {
    const retry = vi.fn()
    render(<OpsShellV8 {...props} me={null} meError="API error: 500" onRetryMe={retry} />)
    expect(screen.getAllByRole('alert')[0].textContent).toContain('サーバーで問題が起きて')
    expect(screen.getAllByRole('alert')[0].textContent).not.toContain('API error')
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む', exact: true }))
    expect(retry).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(document.querySelectorAll('[data-list-state=error]')).toHaveLength(1)
    expect(screen.queryByText('中身')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '自分のメニュー', exact: true }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'ログアウト', exact: true }))
    await waitFor(() => expect(logout).toHaveBeenCalledWith('/ops/login'))
  })
  it('本人の入口は左下だけに置き、上の帯と二段階認証の入口を重複させない', async () => {
    const { container } = render(<OpsShellV8 {...props} />)
    const self = screen.getByRole('button', { name: '自分のメニュー', exact: true })
    expect(self.closest('aside')).not.toBeNull()
    expect(container.querySelector('header')?.textContent).not.toContain(me.name)
    expect(screen.queryByRole('button', { name: 'ログアウト', exact: true })).toBeNull()
    expect(screen.queryByRole('link', { name: '二段階認証', exact: true })).toBeNull()
    fireEvent.keyDown(self, { key: 'ArrowUp' })
    expect(await screen.findByRole('menuitem', { name: '二段階認証（設定済み）' })).not.toBeNull()
  })
  it('記録の注意は左メニューの下の印1つにまとめ、各画面の帯は出さない', () => {
    const realWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    try {
      render(<OpsShellV8 {...props}><OpsHead title="監査ログ" /></OpsShellV8>)
      expect(screen.getAllByText('操作は記録されます')).toHaveLength(1)
      expect(document.body.textContent).not.toContain('運営コンソール：契約先のデータを扱います')
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth })
    }
  })
  it('メンバー管理は左下のメニューだけに置き、認証とログアウトも使える', async () => {
    render(<OpsShellV8 {...props} />)
    expect(screen.queryByRole('link', { name: 'メンバー管理', exact: true })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '自分のメニュー', exact: true }))
    const menu = await screen.findByRole('menu', { name: '自分の操作', exact: true })
    expect(within(menu).queryByRole('menuitem', { name: 'プロフィールを編集', exact: true })).toBeNull()
    for (const [name, href] of [['メンバー管理', '/ops/members'], ['二段階認証（設定済み）', '/ops/two-factor']]) {
      expect(within(menu).getByRole('menuitem', { name, exact: true }).getAttribute('href')).toBe(href)
    }
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'ログアウト', exact: true }))
    await waitFor(() => expect(logout).toHaveBeenCalledWith('/ops/login'))
  })
  it('矢印で自分の操作を選び、Escapeで閉じて名前へ戻る', async () => {
    render(<OpsShellV8 {...props} />)
    const trigger = screen.getByRole('button', { name: '自分のメニュー', exact: true })
    trigger.focus(); fireEvent.click(trigger)
    const menu = await screen.findByRole('menu', { name: '自分の操作', exact: true })
    const items = within(menu).getAllByRole('menuitem')
    await waitFor(() => expect(document.activeElement).toBe(items[0]))
    fireEvent.keyDown(items[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(items[1], { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu', { name: '自分の操作' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })
  it('開いた運営メニューは背景を止め、Escape・閉じる・画面移動で戻す', async () => {
    const { rerender } = render(<OpsShellV8 {...props} />)
    const open = screen.getByRole('button', { name: 'メニュー', exact: true })
    open.focus(); fireEvent.click(open)
    let drawer = await screen.findByRole('complementary', { name: '運営メニュー（開いた形）' })
    expect(document.body.style.overflow).toBe('hidden')
    fireEvent.keyDown(drawer, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '運営メニュー（開いた形）' })).toBeNull())
    expect(document.body.style.overflow).not.toBe('hidden')
    expect(document.activeElement).toBe(open)
    fireEvent.click(open)
    drawer = await screen.findByRole('complementary', { name: '運営メニュー（開いた形）' })
    fireEvent.click(within(drawer).getByRole('button', { name: 'メニューを閉じる', exact: true }))
    expect(screen.queryByRole('complementary', { name: '運営メニュー（開いた形）' })).toBeNull()
    fireEvent.click(open)
    rerender(<OpsShellV8 {...props} pathname="/ops/audit" />)
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '運営メニュー（開いた形）' })).toBeNull())
    expect(document.body.style.overflow).not.toBe('hidden')
  })
})

describe('運営の左メニュー：iPad 横（1024px）だけ畳んで開く', () => {
  const realWidth = window.innerWidth
  afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth }) })
  it.each([[1024, true], [1025, false], [1440, false]])('幅 %ipx で畳むか：%s', (width, collapsed) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    const { container } = render(<OpsShellV8 {...props} />)
    expect(container.querySelector('aside[data-collapsed]') !== null).toBe(collapsed)
  })
})
