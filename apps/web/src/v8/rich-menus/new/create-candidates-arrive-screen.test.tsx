// @vitest-environment happy-dom
/*
 * リッチメニューの公開の手順で、タグなどほかの候補の返事が来なくても、
 * 「終わったらどうする」の戻す先は届いた一覧から選べる（画面全体で確かめる）。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acc-1',
    selectedAccount: { id: 'acc-1', name: '店舗A' },
    loading: false,
  }),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams('step=publish'),
  usePathname: () => '/rich-menus/new',
}))

vi.mock('@/v8/rich-menu-edit/public/schedules/index', () => ({ RichMenuSchedules: () => null }))
vi.mock('@/v8/rich-menu-edit/public/test-apply/index', () => ({ RichMenuTestApply: () => null }))
vi.mock('./create-hydration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./create-hydration')>()
  return {
    ...actual,
    hydrateMenuDraft: (ctx: Parameters<typeof actual.hydrateMenuDraft>[0], g: Group) => {
      if (g.size !== 'large' && g.size !== 'compact') {
        ctx.setGroup(g)
        ctx.setSize(g.size)
        ctx.setPages(g.pages)
        ctx.setActivePageId(g.pages[0]?.id ?? null)
        ctx.setName(g.name)
        ctx.setChatBarText(g.chatBarText)
        ctx.setDefaultOpen(g.defaultOpen)
        ctx.setAudience('all')
        return
      }
      actual.hydrateMenuDraft(ctx, g)
    },
  }
})

import RichMenuCreateV8 from './create'
import type { Group, Page } from './create-types'

function makeAreas(count: number): Page['areas'] {
  return Array.from({ length: count }, (_, i) => ({
    id: `area-${i}`,
    boundsX: 0,
    boundsY: 0,
    boundsWidth: 100,
    boundsHeight: 100,
    actionType: 'message',
    actionValue: `msg-${i}`,
    actionData: { text: `msg-${i}` },
    intent: 'message',
    label: `ボタン${i + 1}`,
    tagIds: [],
    scoreChange: null,
    templateId: null,
    formId: null,
    trackedLinkId: null,
  })) as unknown as Page['areas']
}

function makeGroup(size: unknown, pages: Page[] = []): Group {
  return {
    id: 'g-1',
    accountId: 'acc-1',
    name: 'テストメニュー',
    chatBarText: 'メニュー',
    size: size as Group['size'],
    defaultPageId: 'p-1',
    isDefaultForAll: true,
    status: 'draft',
    targetingCondition: null,
    targetingPriority: 0,
    targetingEnabled: false,
    folderId: null,
    displayOrder: 1,
    version: 1,
    publishingGeneration: 1,
    defaultOpen: true,
    pages,
  } as unknown as Group
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('終わったらどうするの戻す先（画面全体）', () => {
  it('タグの一覧の返事が来なくても、届いた戻す先の一覧から選べる', async () => {
    const pages: Page[] = [{ id: 'p-1', orderIndex: 0, name: 'トップ', aliasId: 'a-top', lineRichmenuId: null, imageR2Key: 'img-1', imageContentType: 'image/jpeg', areas: makeAreas(1) }] as unknown as Page[]
    const groupData = makeGroup('large', pages)
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      const pathname = new URL(String(url), 'http://localhost').pathname
      if (pathname === '/api/tags') return new Promise(() => {})
      if (pathname === '/api/staff/me') return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'owner-1', role: 'owner' } }) }
      if (pathname === '/api/rich-menu-groups/g-1') return { ok: true, status: 200, json: async () => ({ success: true, data: groupData }) }
      if (pathname === '/api/rich-menu-groups/g-1/prepublish-check') return { ok: true, status: 200, json: async () => ({ success: true, data: { self: { state: 'ok', message: null }, line: { state: 'ok', message: null }, device: { state: 'ok', at: '2026-11-28T00:00:00Z' }, pages: { count: 1, max: 5, state: 'ok' } } }) }
      if (pathname === '/api/rich-menu-groups/g-1/target-preview') return { ok: true, status: 200, json: async () => ({ success: true, data: { matched: { state: 'available', value: 10 }, higherMenus: [], overlap: null } }) }
      if (pathname === '/api/rich-menu-groups') return { ok: true, status: 200, json: async () => ({ success: true, data: { items: [{ ...groupData, id: 'g-pub', name: '通常メニュー', status: 'published' }], total: 1, page: 1, limit: 200 } }) }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }
    }))

    render(<RichMenuCreateV8 editGroupId="g-1" initialStep="publish" />)
    const toggle = await screen.findByRole('switch', { name: '終わりを決める' })
    fireEvent.click(toggle)
    const field = await screen.findByRole('button', { name: '終わったらどうする' })
    await waitFor(() => expect((field as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(field)
    const picker = screen.getAllByRole('dialog').at(-1)!
    expect(await within(picker).findByRole('radio', { name: '通常メニュー' })).toBeTruthy()
  })

  it('タグの一覧の返事が来なくても、届いたフォルダから選べる', async () => {
    const pages: Page[] = [{ id: 'p-1', orderIndex: 0, name: 'トップ', aliasId: 'a-top', lineRichmenuId: null, imageR2Key: 'img-1', imageContentType: 'image/jpeg', areas: makeAreas(1) }] as unknown as Page[]
    const groupData = makeGroup('large', pages)
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      const pathname = new URL(String(url), 'http://localhost').pathname
      if (pathname === '/api/tags') return new Promise(() => {})
      if (pathname === '/api/staff/me') return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'owner-1', role: 'owner' } }) }
      if (pathname === '/api/rich-menu-groups/g-1') return { ok: true, status: 200, json: async () => ({ success: true, data: groupData }) }
      if (pathname === '/api/rich-menu-groups') return { ok: true, status: 200, json: async () => ({ success: true, data: { items: [], total: 0, page: 1, limit: 200 } }) }
      if (pathname === '/api/folders') return { ok: true, status: 200, json: async () => ({ success: true, data: [{ id: 'f-1', kind: 'rich_menu', name: '春の企画', color: 'green', sortOrder: 0, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }] }) }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }
    }))

    render(<RichMenuCreateV8 editGroupId="g-1" initialStep="shape" />)
    const field = await screen.findByRole('button', { name: 'フォルダ' })
    fireEvent.click(field)
    expect(await screen.findByText('春の企画')).toBeTruthy()
  })
})
