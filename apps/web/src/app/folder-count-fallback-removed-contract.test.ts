// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  foldersList: vi.fn(),
  fetchApi: vi.fn(),
  autoRepliesList: vi.fn(),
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
  usePathname: () => '/scenarios',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/components/feature-gate', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: fx.foldersList },
      listStats: {
        ...actual.api.listStats,
        get: vi.fn().mockResolvedValue({
          success: true,
          data: {
            scenarios: { total: 57, active: 3, paused: 0, subscribers: 0 },
            reminders: { total: 57, active: 3, waiting: 1, sentThisMonth: 0, failed: 0 },
          },
        }),
      },
      scenarios: {
        ...actual.api.scenarios,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [
            { id: 'sc-1', name: '初回シナリオ1', folderId: 'f-1', isActive: true, stepCount: 1, subscriberCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'sc-2', name: '初回シナリオ2', folderId: 'f-1', isActive: true, stepCount: 1, subscriberCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'sc-3', name: '未分類シナリオ', folderId: null, isActive: true, stepCount: 1, subscriberCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
          ],
          total: 57,
        }),
        listPage: vi.fn().mockResolvedValue({
          success: true,
          data: {
            items: [
              { id: 'sc-1', name: '初回シナリオ1', folderId: 'f-1', isActive: true, stepCount: 1, subscriberCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
              { id: 'sc-2', name: '初回シナリオ2', folderId: 'f-1', isActive: true, stepCount: 1, subscriberCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
              { id: 'sc-3', name: '未分類シナリオ', folderId: null, isActive: true, stepCount: 1, subscriberCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
            ],
            total: 57,
          },
        }),
      },
      broadcasts: {
        ...actual.api.broadcasts,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [
            { id: 'bc-1', title: '年末案内1', status: 'draft', folderId: 'f-1', updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'bc-2', title: '年末案内2', status: 'draft', folderId: 'f-1', updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'bc-3', title: '未分類案内', status: 'draft', folderId: null, updatedAt: '2026-12-01T00:00:00Z' },
          ],
          total: 57,
        }),
        savedViews: { list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      },
      autoReplies: {
        ...actual.api.autoReplies,
        list: fx.autoRepliesList,
        summary: vi.fn().mockResolvedValue({ success: true, data: { total: 3, active: 3, stopped: 0, matchedToday: 0 } }),
      },
      templates: {
        ...actual.api.templates,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [
            { id: 'tpl-1', name: 'お礼1', messageType: 'text', messageContent: '本文1', folderId: 'f-1', usageCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'tpl-2', name: 'お礼2', messageType: 'text', messageContent: '本文2', folderId: 'f-1', usageCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'tpl-3', name: '未分類お礼', messageType: 'text', messageContent: '本文3', folderId: null, usageCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
          ],
        }),
        listWithMeta: vi.fn().mockResolvedValue({
          success: true,
          data: {
            items: [
              { id: 'tpl-1', name: 'お礼1', messageType: 'text', messageContent: '本文1', folderId: 'f-1', usageCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
              { id: 'tpl-2', name: 'お礼2', messageType: 'text', messageContent: '本文2', folderId: 'f-1', usageCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
              { id: 'tpl-3', name: '未分類お礼', messageType: 'text', messageContent: '本文3', folderId: null, usageCount: 0, updatedAt: '2026-12-01T00:00:00Z' },
            ],
            total: 57,
          },
        }),
      },
      media: {
        ...actual.api.media,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: {
            items: [
              { id: 'm-1', lineAccountId: 'acc-1', folderId: 'f-1', filename: 'バナー1.jpg', kind: 'image', mimeType: 'image/jpeg', sizeBytes: 1000, width: 100, height: 100, durationMs: null, usageCount: 0, archivedAt: null, archiveReason: null, url: 'https://example.test/1.jpg', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
              { id: 'm-2', lineAccountId: 'acc-1', folderId: 'f-1', filename: 'バナー2.jpg', kind: 'image', mimeType: 'image/jpeg', sizeBytes: 1000, width: 100, height: 100, durationMs: null, usageCount: 0, archivedAt: null, archiveReason: null, url: 'https://example.test/2.jpg', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
              { id: 'm-3', lineAccountId: 'acc-1', folderId: null, filename: '未分類.jpg', kind: 'image', mimeType: 'image/jpeg', sizeBytes: 1000, width: 100, height: 100, durationMs: null, usageCount: 0, archivedAt: null, archiveReason: null, url: 'https://example.test/3.jpg', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
            ],
            total: 57,
            limit: 20,
            offset: 0,
          },
        }),
        counts: vi.fn().mockResolvedValue({ success: true, data: { total: 57, image: 57, video: 0, file: 0, unused: 3, nearLimit: 0, archived: 0 } }),
        quota: vi.fn().mockResolvedValue({ success: true, data: { usedBytes: 3000, limitBytes: 1000000 } }),
        contentUrl: (id: string, accountId: string) => `/api/media/${id}/content?accountId=${accountId}`,
      },
      commonVars: {
        ...actual.api.commonVars,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [
            { id: 'cv-1', key: 'shop_name', label: '店舗名1', name: '店舗名1', value: '本店', folderId: 'f-1', status: 'active', updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'cv-2', key: 'shop_tel', label: '店舗電話2', name: '店舗電話2', value: '03-0000', folderId: 'f-1', status: 'active', updatedAt: '2026-12-01T00:00:00Z' },
            { id: 'cv-3', key: 'shop_note', label: '未分類メモ', name: '未分類メモ', value: 'メモ', folderId: null, status: 'active', updatedAt: '2026-12-01T00:00:00Z' },
          ],
        }),
      },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: vi.fn().mockResolvedValue({ success: true, data: { delivery: { quotaLimit: 100, quotaUsed: 0 } } }) },
    },
  }
})

import ScenariosListV8 from '@/v8/scenarios/list'
import RemindersListV8 from '@/v8/reminders/list'
import BroadcastsListV8 from '@/v8/broadcasts/list'
import AutoRepliesListV8 from '@/v8/auto-replies/list'
import TemplatesListV8 from '@/v8/templates/list'
import MediaLibraryListV8 from '@/v8/contents/list'
import CommonVarsListV8 from '@/v8/common-vars/list'

function folderButton(container: HTMLElement, label: string): HTMLButtonElement {
  const aside = container.querySelector('aside[aria-label="フォルダ"]') as HTMLElement
  expect(aside).not.toBeNull()
  const btn = within(aside).getAllByRole('button').find((el) => el.textContent?.includes(label)) as HTMLButtonElement | undefined
  expect(btn, `フォルダ「${label}」が見つからない`).toBeTruthy()
  return btn!
}

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.fetchApi.mockReset().mockImplementation(async (path: string) => {
    if (path.includes('/api/reminders')) {
      return {
        success: true,
        data: {
          items: [
            { id: 'r-1', lineAccountId: 'acc-1', name: '予約前日1', isActive: true, lifecycleStatus: 'published', folderId: 'f-1', stepCount: 1, displayOrder: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', plannedDeliveries: 1 },
            { id: 'r-2', lineAccountId: 'acc-1', name: '予約前日2', isActive: true, lifecycleStatus: 'published', folderId: 'f-1', stepCount: 1, displayOrder: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', plannedDeliveries: 1 },
            { id: 'r-3', lineAccountId: 'acc-1', name: '未分類リマインダ', isActive: true, lifecycleStatus: 'published', folderId: null, stepCount: 1, displayOrder: 2, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', plannedDeliveries: 1 },
          ],
          total: 57,
          limit: 20,
          sort: [],
        },
      }
    }
    return { success: true, data: [] }
  })
  fx.foldersList.mockReset().mockResolvedValue({
    success: true,
    data: [{ id: 'f-1', name: '主要フォルダ', kind: 'scenario', displayOrder: 0, itemCount: 42, accountId: 'acc-1', color: 'blue' }],
    unfiledCount: 15,
  })
  fx.autoRepliesList.mockReset().mockResolvedValue({
    success: true,
    data: [
      { id: 'ar-1', name: '営業時間応答1', folderId: 'f-1', isActive: true, triggerType: 'keyword', keywords: ['営業'], priority: 1, updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'ar-2', name: '営業時間応答2', folderId: 'f-1', isActive: true, triggerType: 'keyword', keywords: ['時間'], priority: 2, updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'ar-3', name: '未分類応答', folderId: null, isActive: true, triggerType: 'keyword', keywords: ['質問'], priority: 3, updatedAt: '2026-12-01T00:00:00Z' },
    ],
  })
})

afterEach(cleanup)

describe('フォルダ件数は現在ページの行数で代用せずサーバーの itemCount / unfiledCount を使う', () => {
  const serverCountedScreens = [
    ['シナリオ', ScenariosListV8, '初回シナリオ1'],
    ['リマインダ', RemindersListV8, '予約前日1'],
    ['一斉配信', BroadcastsListV8, '年末案内1'],
    ['テンプレート', TemplatesListV8, 'お礼1'],
    ['登録メディア', MediaLibraryListV8, 'バナー1.jpg'],
    ['共通変数', CommonVarsListV8, '店舗名1'],
  ] as const

  it.each(serverCountedScreens)('%s一覧: APIが件数を返すときは現在ページ行数(2/1)ではなくサーバー件数(42/15)を出す', async (_name, Page, rowText) => {
    const view = render(React.createElement(Page))
    await screen.findByText(rowText)
    await waitFor(() => expect(folderButton(view.container, '主要フォルダ').textContent).toContain('42'))
    expect(folderButton(view.container, '未分類').textContent).toContain('15')
  })

  it.each(serverCountedScreens)('%s一覧: APIから件数が欠落したときは現在ページの行数(2/1)を代用しない', async (_name, Page, rowText) => {
    fx.foldersList.mockResolvedValue({
      success: true,
      data: [{ id: 'f-1', name: '主要フォルダ', kind: 'scenario', displayOrder: 0, accountId: 'acc-1', color: 'blue' }],
    })
    const view = render(React.createElement(Page))
    await screen.findByText(rowText)
    await waitFor(() => expect(folderButton(view.container, '主要フォルダ')).toBeTruthy())
    expect(folderButton(view.container, '主要フォルダ').textContent?.trim()).toBe('主要フォルダ')
    expect(folderButton(view.container, '未分類').textContent?.trim()).toBe('未分類')
  })

  it('自動応答一覧: ルール一覧の取得失敗時は偽の0件を出さず件数を隠す', async () => {
    // 自動応答はページ分割せず全件を取得する設計のため、失敗状態へ遷移したあとに件数が隠れることを検証する。
    fx.autoRepliesList.mockRejectedValueOnce(new Error('network error'))
    const view = render(React.createElement(AutoRepliesListV8))
    await screen.findByText('自動応答を読み込めませんでした')
    await waitFor(() => expect(folderButton(view.container, '主要フォルダ')).toBeTruthy())
    expect(folderButton(view.container, 'すべて').textContent?.trim()).toBe('すべて')
    expect(folderButton(view.container, '主要フォルダ').textContent?.trim()).toBe('主要フォルダ')
    expect(folderButton(view.container, '未分類').textContent?.trim()).toBe('未分類')
  })

  it('登録メディアと共通変数は選択中アカウントIDを渡してフォルダ一覧を取得する', async () => {
    const mediaView = render(React.createElement(MediaLibraryListV8))
    await screen.findByText('バナー1.jpg')
    await waitFor(() => expect(fx.foldersList).toHaveBeenCalledWith('media', 'acc-1'))
    mediaView.unmount()

    fx.foldersList.mockClear()
    const varView = render(React.createElement(CommonVarsListV8))
    await screen.findByText('店舗名1')
    await waitFor(() => expect(fx.foldersList).toHaveBeenCalledWith('common_var', 'acc-1'))
    varView.unmount()
  })
})
