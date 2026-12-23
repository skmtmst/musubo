// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  narrow: false,
}))

vi.mock('@/lib/use-narrow-viewport', () => ({
  useNarrowViewport: () => fx.narrow,
}))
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

import FormEditPage from './edit/page'

beforeEach(() => {
  fx.narrow = false
})

afterEach(cleanup)

describe('回答フォーム編集の狭幅ノード切り替え', () => {
  it('狭い幅では編集板のノードIDがITBABになり、広い幅では通常ノードになる', async () => {
    fx.narrow = true
    const narrowView = render(React.createElement(FormEditPage))
    await screen.findByDisplayValue('テストフォーム')
    expect(narrowView.container.querySelector('[data-design-node="ITBAB"]')).not.toBeNull()
    narrowView.unmount()

    fx.narrow = false
    const wideView = render(React.createElement(FormEditPage))
    await screen.findByDisplayValue('テストフォーム')
    expect(wideView.container.querySelector('[data-design-node="ITBAB"]')).toBeNull()
  })
})
