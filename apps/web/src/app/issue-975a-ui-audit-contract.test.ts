// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { MessageTemplateEditor } from '@/components/templates/message-template-editor'
import { AuthField } from '@/components/auth/auth-card'

const fx = vi.hoisted(() => ({
  narrow: false,
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams(),
  account: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/templates',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => fx.narrow }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      templates: {
        ...actual.api.templates,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [{
            id: 'tpl-1', name: 'お礼メッセージ', messageType: 'text', messageContent: 'ありがとう',
            folderId: null, usageCount: 1, updatedAt: '2026-12-01T00:00:00Z',
          }],
        }),
        listWithMeta: vi.fn().mockResolvedValue({
          success: true,
          data: {
            items: [{
              id: 'tpl-1', name: 'お礼メッセージ', messageType: 'text', messageContent: 'ありがとう',
              folderId: null, usageCount: 1, updatedAt: '2026-12-01T00:00:00Z',
            }],
            total: 1,
            unfiledCount: 1,
          },
        }),
      },
      bookingApi: {
        ...actual.api.bookingApi,
        listStaff: vi.fn().mockResolvedValue({ staff: [] }),
        listMenus: vi.fn().mockResolvedValue({ menus: [] }),
      },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import TemplatesListV8 from '@/v8/templates/list'
import BookingMenuNewPage from './booking/menus/new/page'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.narrow = false
})

afterEach(cleanup)

describe('UI監査修正まとめ（テンプレート操作・狭幅・数値単位・差し込み順・ラベル縦積み）', () => {
  it('テンプレート行メニューに副操作を集約し、狭い幅では「使っている所」列を畳む', async () => {
    const wide = render(React.createElement(TemplatesListV8))
    await screen.findByText('お礼メッセージ')
    expect(wide.container.textContent).toContain('使っている所')
    const row = screen.getByText('お礼メッセージ').closest('tr') as HTMLElement
    fireEvent.click(row.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement)
    expect(await screen.findByRole('menuitem', { name: '一斉配信で使う' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '使っている所を見る' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '削除する' })).toBeTruthy()
    wide.unmount()

    fx.narrow = true
    const narrow = render(React.createElement(TemplatesListV8))
    await screen.findByText('お礼メッセージ')
    const headers = Array.from(narrow.container.querySelectorAll('th')).map((th) => th.textContent ?? '')
    expect(headers.some((h) => h.includes('使っている所'))).toBe(false)
  })

  it('予約メニュー作成画面は所要時間の「分」と金額（円）欄を描画する', async () => {
    const { container } = render(React.createElement(BookingMenuNewPage))
    expect(await screen.findByLabelText('金額（円）')).toBeTruthy()
    expect(container.textContent).toContain('分')
  })

  it('メッセージテンプレート編集は本文入力欄より後に差し込み操作を配置する', () => {
    const { container } = render(
      React.createElement(MessageTemplateEditor, {
        value: { type: 'text', content: 'こんにちは' } as never,
        onChange: vi.fn(),
        bodyLabel: 'メッセージ本文',
      }),
    )
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    const inserts = container.querySelector('[aria-label="利用できる差し込み項目"]') as HTMLElement
    expect(textarea).not.toBeNull()
    expect(inserts).not.toBeNull()
    expect(textarea.compareDocumentPosition(inserts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('認証フォームのラベルと補足文は同じ横並び行に詰め込まず縦に積む', () => {
    const { container } = render(
      React.createElement(
        AuthField,
        { htmlFor: 'email', label: 'メールアドレス', hint: '半角英数字で入力' },
        React.createElement('input', { id: 'email' }),
      ),
    )
    const label = container.querySelector('label') as HTMLElement
    const hint = screen.getByText('半角英数字で入力')
    expect(label.parentElement).not.toBe(hint.parentElement)
  })
})
