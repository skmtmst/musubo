// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

import TopBar from './top-bar'

const source = readFileSync(join(__dirname, 'top-bar.tsx'), 'utf8')
const css = readFileSync(join(__dirname, 'top-bar.module.css'), 'utf8')
const appTopBar = readFileSync(join(__dirname, '..', 'shell', 'app-top-bar.tsx'), 'utf8')

afterEach(cleanup)

describe('管理画面共通トップバー', () => {
  it('押せる要素のキーボードフォーカスを消さない', () => {
    expect(css).toContain(':focus-visible')
    expect(css).not.toMatch(/outline:\s*(?:0|none)/)
  })

  it('既定でLINEアカウント切替・パンくずホーム・役割と名前を描画し、統括用ホーム先も切り替えられる', () => {
    const { container } = render(
      React.createElement(TopBar, {
        title: 'ダッシュボード',
        v8Chrome: true,
        accounts: [{ id: 'acc-1', label: '本店' }],
        selectedAccountId: 'acc-1',
        onAccountChange: vi.fn(),
        roleLabel: 'オーナー',
        userName: '山田太郎',
        onLogout: vi.fn(),
      }),
    )
    expect(container.querySelector('a[href="/"]')).not.toBeNull()
    expect(container.textContent).toContain('ホーム')
    expect(container.textContent).toContain('LINEアカウント')
    expect(container.textContent).toContain('本店')
    expect(container.textContent).toContain('オーナー')
    expect(container.textContent).toContain('山田太郎')
    expect(container.textContent).not.toContain('前の見た目に戻す')
    cleanup()

    const hqView = render(
      React.createElement(TopBar, {
        title: '統括ホーム',
        v8Chrome: true,
        homeHref: '/hq',
        accounts: [{ id: 'acc-1', label: '本店' }],
        selectedAccountId: 'acc-1',
        onAccountChange: vi.fn(),
        roleLabel: '統括管理者',
        userName: '本部担当',
        onLogout: vi.fn(),
      }),
    )
    expect(hqView.container.querySelector('a[href="/hq"]')).not.toBeNull()
    expect(hqView.container.textContent).toContain('本店')
    expect(appTopBar).not.toContain('showAccountSwitcher={!isHq}')
  })

  it('V8の1152幅レイアウト・縦並び・切替札寸法のCSS規則を保つ', () => {
    expect(css).toMatch(/:root \.accountPill \{[^}]*flex-shrink:\s*0/s)
    expect(css).toMatch(/:root \.crumbCurrent/s)
    expect(css).toMatch(/min-width:\s*0/)
    expect(css).not.toMatch(/^\.accountPill \{[^}]*flex-shrink/m)
    expect(css).toMatch(/:root \.pillText \{[^}]*flex-direction:\s*column/s)
    expect(css).toMatch(/:root \.pillText \{[^}]*display:\s*flex/s)
    expect(css).toMatch(/:root \.identityText \{[^}]*flex-direction:\s*column/s)
    expect(css).toMatch(/:root \.identityText \{[^}]*display:\s*flex/s)
    expect(css).toMatch(/:root \.accountField > span:first-child \{[^}]*display:\s*none/s)
    expect(css).toMatch(/:root \.accountPill \{[^}]*height:\s*36px/s)
  })

  it('禁止されたテーマ切戻しや二重ホーム表記を残さない', () => {
    expect(source).not.toContain('crumbs == null && current')
    expect(source).not.toContain('前の見た目に戻す')
    expect(source).not.toContain('onRevertTheme')
    expect(css).not.toContain('.revert')
    expect(appTopBar).not.toContain('onRevertTheme')
    expect(appTopBar).not.toContain("applyAdminTheme('v7')")
    void screen
  })
})
