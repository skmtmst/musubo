// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  update: vi.fn(),
  publish: vi.fn(),
  notifySaved: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  params: new URLSearchParams('id=form-1'),
  account: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  useSearchParams: () => fx.params,
  usePathname: () => '/form-submissions/edit',
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/components/shared/toast', async (orig) => ({
  ...(await orig<typeof import('@/components/shared/toast')>()),
  notifySaved: fx.notifySaved,
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    api: {
      ...actual.api,
      bookingApi: {
        ...actual.api.bookingApi,
        listMenus: vi.fn().mockResolvedValue({ menus: [] }),
        listMenuStaff: vi.fn().mockResolvedValue({ staff: [] }),
      },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      reminders: { ...actual.api.reminders, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      templates: { ...actual.api.templates, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      friendFields: { ...actual.api.friendFields, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      forms: {
        ...actual.api.forms,
        get: vi.fn().mockResolvedValue({
          success: true,
          data: {
            id: 'form-1', name: 'アンケート下書き', description: null, fields: [],
            layout: {
              version: 2, header: [], sections: [{ id: 'sec-1', name: '質問', blocks: [] }],
              options: {
                thanksUrl: null, thanksText: 'ありがとうございました。', restorePrevious: false,
                pageTitle: null, submitLabel: '送信', prevLabel: '前へ', nextLabel: '次へ',
                sectionHeader: 'pageNumber', confirmDialog: { enabled: false },
                deadline: { enabled: false }, oncePerFriend: false,
                totalLimit: { enabled: false }, afterActions: [],
              },
            },
            onSubmitTagId: null, onSubmitMessageType: null, onSubmitMessageContent: null,
            isActive: false, submitCount: 0, ogTitle: null, ogDescription: null, ogImageUrl: null,
            contentRevision: 1, publishedVersionId: null, publishedContentRevision: null,
          },
        }),
        update: fx.update,
        publish: fx.publish,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
        versions: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
    },
  }
})

import FormEditPage from './page'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.notifySaved.mockReset()
  fx.update.mockReset().mockResolvedValue({ success: true, data: { id: 'form-1', contentRevision: 2 } })
  fx.publish.mockReset().mockResolvedValue({ success: true, data: { versionId: 'ver-1', contentRevision: 2 } })
})

afterEach(cleanup)

describe('回答フォームの下書き保存と公開フローの実動作', () => {
  it('下書き保存は受付停止で保存して通知し、公開ボタンは確認窓 Z9wXm を挟んでから保存・公開する', async () => {
    render(React.createElement(FormEditPage))
    const draftBtn = await screen.findByRole('button', { name: '下書きを保存' })
    const publishBtn = screen.getByRole('button', { name: 'この版を公開' })

    // 下書き保存は未公開フォームに対して isActive: false で保存する
    fireEvent.click(draftBtn)
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))
    expect(fx.update.mock.calls[0]?.[2]).toMatchObject({ isActive: false })
    expect(fx.notifySaved).toHaveBeenCalledWith('下書きを保存しました')

    // 公開は確認窓 Z9wXm を開くだけで即座には公開しない
    fireEvent.click(publishBtn)
    const confirmDialog = await screen.findByRole('dialog', { name: 'この版を公開する' })
    expect(document.body.querySelector('[data-design-node="Z9wXm"]')).not.toBeNull()
    expect(fx.publish).not.toHaveBeenCalled()

    const execBtn = Array.from(confirmDialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'この版を公開') as HTMLButtonElement
    fireEvent.click(execBtn)
    await waitFor(() => expect(fx.publish).toHaveBeenCalledTimes(1))
  })
})
