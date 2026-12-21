// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ActionMenu from '@/components/shared/action-menu'
import { RowMenu } from '@/components/shared/row-actions'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => stableRouter, usePathname: () => '/ops/audit', useSearchParams: () => new URLSearchParams() }))
vi.mock('next/link', () => ({
  default: ({ children, href, className, onClick }: { children: React.ReactNode; href: string; className?: string; onClick?: () => void }) =>
    React.createElement('a', { href, className, onClick }, children),
}))
vi.mock('@/components/layout/sidebar-version', () => ({ default: () => React.createElement('span', null, 'v0.1') }))
vi.mock('@/lib/logout', () => ({ logoutAndGoToLogin: vi.fn() }))

import OpsShellV8 from '@/v8/ops/shell'

const CSS = readFileSync(join(__dirname, '..', '..', 'v8', 'ops', 'shell.module.css'), 'utf8')
const COMMON = readFileSync(join(__dirname, '..', 'app-shell.module.css'), 'utf8')
const NAV = readFileSync(join(__dirname, '..', 'layout', 'sidebar.module.css'), 'utf8')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('運営コンソールの外枠とキーボード操作契約', () => {
  it('モバイル開閉ボタンでドロワーを開閉でき、Escape・経路変更で閉じ、#ops-mainとnavを分離する', () => {
    const props = {
      me: { id: 'op-1', name: '運営太郎', email: 'ops@example.com', role: 'super_admin' } as never,
      meError: '',
      onRetryMe: vi.fn(),
      pathname: '/ops/audit',
    }
    const { rerender, container } = render(React.createElement(OpsShellV8, props, React.createElement('p', null, '監査本文')))
    expect(container.querySelector('#ops-main')).not.toBeNull()
    expect(container.querySelector('nav')).not.toBeNull()
    expect(container.innerHTML).not.toContain('flex min-h-svh flex-col bg-canvas-sunken')

    const openBtn = screen.getByRole('button', { name: 'メニュー' })
    expect(openBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(openBtn)
    expect(openBtn.getAttribute('aria-expanded')).toBe('true')
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(openBtn.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(openBtn)
    expect(openBtn.getAttribute('aria-expanded')).toBe('true')
    rerender(React.createElement(OpsShellV8, { ...props, pathname: '/ops/tenants' }, React.createElement('p', null, '契約先')))
    expect(openBtn.getAttribute('aria-expanded')).toBe('false')
  })

  it('共通ActionMenuは矢印キーとHome/Endでメニュー項目を移動できる', () => {
    void ActionMenu
    render(React.createElement(RowMenu, {
      label: '利用者メニュー',
      items: [
        { id: 'a', label: 'プロフィール', onSelect: vi.fn() },
        { id: 'b', label: '二段階認証', onSelect: vi.fn() },
        { id: 'c', label: 'ログアウト', onSelect: vi.fn() },
      ],
    }))
    fireEvent.click(screen.getByRole('button', { name: '利用者メニュー' }))
    const menu = screen.getByRole('menu')
    const items = screen.getAllByRole('menuitem')
    items[0].focus()
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toBe(items[2])
    fireEvent.keyDown(menu, { key: 'Home' })
    expect(document.activeElement).toBe(items[0])
  })

  it('1024px基準の開閉・暗幕・スクロール分離のCSSルールを保つ', () => {
    // メディアクエリと固定配置・overflowは happy-dom で計算不可のため CSS を確認する。
    expect(CSS).toContain('@media (min-width: 1024px)')
    expect(CSS).toMatch(/\.mobileBar\s*\{\s*display:\s*none/)
    expect(CSS).toMatch(/\.drawer\s*\{[^}]*position:\s*fixed/s)
    expect(CSS).toMatch(/\.scrim\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0/s)
    expect(COMMON).toContain('@media (min-width: 1024px)')
    expect(COMMON).toContain('padding: 24px 16px')
    expect(COMMON).toMatch(/\.main\s*\{[^}]*overflow:\s*auto/s)
    expect(NAV).toContain('display: flex')
    expect(NAV).toMatch(/\.nav\s*\{[^}]*overflow-y:\s*auto/s)
  })
})
