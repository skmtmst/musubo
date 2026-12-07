// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('@/lib/hq-rich-menu-draft-store', () => ({
  readHqRichMenuDraft: async () => undefined,
  writeHqRichMenuDraft: async () => {},
  clearHqRichMenuDraft: async () => {},
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '店舗A' }, loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '店舗A' }, loading: false }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/rich-menus/new',
}))

import RichMenuCreateV8 from './create'

const GROUP = {
  id: 'rmg-1',
  accountId: 'acc-1',
  name: '通常メニュー',
  chatBarText: 'メニュー',
  size: 'large',
  isDefaultForAll: true,
  status: 'draft',
  targetingPriority: 1,
  targetingEnabled: false,
  targetingCondition: null,
  folderId: null,
  displayOrder: 1,
  version: 1,
  publishingGeneration: 0,
  defaultPageId: 'p-1',
  pages: [
    {
      id: 'p-1',
      orderIndex: 0,
      name: 'トップ',
      aliasId: 'a-top',
      lineRichmenuId: null,
      imageR2Key: null,
      imageContentType: null,
      areas: [
        {
          id: 'area-1',
          boundsX: 0,
          boundsY: 0,
          boundsWidth: 833,
          boundsHeight: 843,
          actionType: 'postback',
          actionData: {},
          intent: 'template',
          label: '予約案内',
          tagIds: [],
          scoreChange: null,
          templateId: null,
          formId: null,
          trackedLinkId: null,
        },
      ],
    },
  ],
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const parsed = new URL(String(url), 'http://localhost')
    if (parsed.pathname === '/api/staff/me') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'owner-1', role: 'owner' } }) }
    }
    if (parsed.pathname === '/api/rich-menu-groups/rmg-1') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: GROUP }) }
    }
    if (parsed.pathname === '/api/rich-menu-groups') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { items: [], total: 0, page: 1, limit: 200 } }) }
    }
    if (parsed.pathname === '/api/templates') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [
            { id: 'tpl-1', name: 'コースの予約確認', folderId: 'tf-booking', messageType: 'text', messageContent: '予約確認です', updatedAt: '2026-10-01T00:00:00Z' },
            { id: 'tpl-2', name: 'クーポンのご案内', folderId: 'tf-coupon', messageType: 'text', messageContent: 'クーポンです', updatedAt: '2026-10-02T00:00:00Z' },
            { id: 'tpl-3', name: '未分類メッセージ', folderId: null, messageType: 'text', messageContent: 'お知らせ', updatedAt: '2026-10-03T00:00:00Z' },
          ],
        }),
      }
    }
    if (parsed.pathname === '/api/templates/tpl-1') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'tpl-1', messageType: 'text', messageContent: '予約確認です' } }) }
    }
    if (parsed.pathname === '/api/folders' && parsed.searchParams.get('kind') === 'template') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [
            { id: 'tf-booking', name: '予約・確認', color: '#059669' },
            { id: 'tf-coupon', name: 'クーポン', color: '#2563eb' },
          ],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('リッチメニューの押したときの動きのテンプレート選ぶ窓', () => {
  it('テンプレートフォルダで絞り込んで送るテンプレートを選べる', async () => {
    window.history.replaceState(null, '', '/rich-menus/new?step=buttons')
    render(<RichMenuCreateV8 editGroupId="rmg-1" initialStep="buttons" />)
    const openButton = await screen.findByRole('button', { name: '送るテンプレート：選択する' })
    fireEvent.click(openButton)

    const dialog = await screen.findByRole('dialog', { name: 'テンプレートを選ぶ' })
    const nav = within(dialog).getByRole('navigation', { name: 'フォルダ' })
    await waitFor(() => expect(within(nav).getByRole('button', { name: /予約・確認/ })).toBeTruthy())

    fireEvent.click(within(nav).getByRole('button', { name: /予約・確認/ }))
    expect(within(dialog).getByRole('radio', { name: 'コースの予約確認' })).toBeTruthy()
    expect(within(dialog).queryByRole('radio', { name: 'クーポンのご案内' })).toBeNull()
    expect(within(dialog).queryByRole('radio', { name: '未分類メッセージ' })).toBeNull()

    fireEvent.click(within(dialog).getByRole('radio', { name: 'コースの予約確認' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'テンプレートを選ぶ' })).toBeNull())
    expect(screen.getByText('コースの予約確認')).toBeTruthy()
  })
})
