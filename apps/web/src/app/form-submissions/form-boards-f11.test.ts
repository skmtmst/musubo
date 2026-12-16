// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FormBlock, FormSection } from '@line-crm/shared'

vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    api: {
      ...actual.api,
      bookingApi: {
        ...actual.api.bookingApi,
        listMenus: async () => ({ menus: [] }),
        listMenuStaff: async () => ({ staff: [] }),
      },
      friendFields: { ...actual.api.friendFields, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      reminders: { ...actual.api.reminders, list: async () => ({ success: true, data: [] }) },
      templates: { ...actual.api.templates, list: async () => ({ success: true, data: [] }) },
      forms: {
        ...actual.api.forms,
        get: async () => ({
          success: true,
          data: {
            id: 'form-1', name: 'テストフォーム', description: null, fields: [],
            layout: null, onSubmitTagId: null, onSubmitMessageType: null,
            onSubmitMessageContent: null, isActive: false, submitCount: 0,
            ogTitle: null, ogDescription: null, ogImageUrl: null,
            contentRevision: 1, publishedVersionId: null,
          },
        }),
      },
    },
  }
})
vi.mock('@/lib/staff-role', async (orig) => ({ ...(await orig<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('id=form-1&tab=basic'),
}))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-1',
    selectedAccount: { id: 'account-1', name: 'テスト公式アカウント' },
    loading: false,
  }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())

import BlockEditor, { BLOCK_MENU } from '@/components/forms/block-editor'
import FormEditPage from './edit/page'

afterEach(cleanup)

describe('フォームの5段階評価・住所・予約ブロック', () => {
  it('追加メニューに5段階評価・住所・予約を入れるが定義され、予約設定画面にijxurノードと予約メニューを表示する', () => {
    expect(BLOCK_MENU).toEqual(
      expect.arrayContaining([
        { kind: 'input', type: 'rating', label: '5段階評価', group: '入力' },
        { kind: 'input', type: 'address', label: '住所', group: '入力' },
        { kind: 'input', type: 'booking', label: '予約を入れる', group: '入力' },
      ]),
    )

    const bookingBlock: FormBlock = {
      id: 'blk-booking',
      kind: 'input',
      type: 'booking',
      label: '来店予約',
      required: false,
      hidden: false,
      bookingMenuId: '',
    } as FormBlock
    const sections: FormSection[] = [{ id: 'sec-1', title: '基本', blocks: [bookingBlock] }]

    const { container } = render(
      React.createElement(BlockEditor, {
        block: bookingBlock,
        index: 0,
        sections,
        refs: { friendFields: [], tags: [], scenarios: [], reminders: [], templates: [], bookingMenus: [], bookingStaff: [] } as never,
        selected: true,
        onSelect: vi.fn(),
        onChange: vi.fn(),
      }),
    )

    expect(container.querySelector('[data-design-node="ijxur"]')).not.toBeNull()
    expect(container.textContent).toContain('予約メニュー')
  })

  it('編集画面のブロック追加口からも5段階評価と住所を選べる', async () => {
    const { container } = render(React.createElement(FormEditPage))
    await screen.findByDisplayValue('テストフォーム')
    expect(container.textContent).toContain('5段階の評価')
    expect(container.textContent).toContain('住所')
    expect(container.textContent).toContain('予約を入れる')
  })
})
