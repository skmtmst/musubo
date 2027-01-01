// @vitest-environment happy-dom
/* 統括の詳細から配った先のアカウントへ入ると、配った物が並ぶ一覧が開く。 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => Object.fromEntries(['context', 'list', 'listByKind', 'kindCounts', 'accounts', 'get', 'create', 'update', 'remove', 'duplicate', 'preflight', 'distribute', 'result', 'messageReferences', 'folderList', 'deleteImage', 'uploadRichMessageImage', 'uploadImage', 'listStats', 'versions', 'receivedVersions', 'compareVersions', 'restoreVersion'].map((key) => [key, vi.fn()])))
const push = vi.hoisted(() => vi.fn())
const selectAccount = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    lineAccounts: { ...actual.api.lineAccounts, list: vi.fn(async () => ({ success: true, data: [
      { id: 'a-1', name: '然 -NEN- 本店', folderId: 'direct' }, { id: 'a-2', name: '然 -NEN- 渋谷店', folderId: 'direct' },
    ] })) },
    lineAccountFolders: { ...actual.api.lineAccountFolders, list: vi.fn(async () => ({ success: true, data: { folders: [{ id: 'direct', name: '直営店', color: '#2563eb', displayOrder: 0 }] } })) },
  } }
})
vi.mock('@/lib/hq-templates-api', async (original) => ({ ...await original<typeof import('@/lib/hq-templates-api')>(), TEMPLATE_TYPES: ['tag', 'template', 'rich_menu', 'form', 'scenario'], hqTemplatesApi: { ...calls, folders: { list: calls.folderList } } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/templates',
}))
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [], selectedAccountId: null, selectedAccount: null, setSelectedAccountId: selectAccount, loading: false }) }))
import { PageChromeProvider } from '@/components/shell/page-chrome'
vi.mock('@/components/auto-replies/inline-action-list', () => ({ useActionOptions: () => ({ tags: [], scenarios: [], templates: [], forms: [], reminders: [], richMenus: [] }) }))

import HqTemplatesV8 from './console'
import { freshDefinition } from '@/lib/hq-template-authoring'
import { storeListHref } from './console-labels'
import type { TemplateType } from '@/lib/hq-templates-api'

const message = {
  schemaVersion: 1,
  template: { id: 'hq-authored-message', name: '予約前日のご案内', category: 'general', messageType: 'text', messageContent: '{{name}}さん、明日のご予約です', carouselActionsJson: null, carouselTapLimitMode: 'none', carouselTapLimitText: null, questionJson: null, questionStatus: 'draft' },
  media: [],
}
const detail = (definition: unknown = message, type: TemplateType = 'template') => ({ template: { id: 't-1', name: '予約前日のご案内', description: '', template_type: type, folder_id: null, revision: 3, updated_at: '2026-08-21T09:02:00Z' }, definition })
const listRow = { ...detail().template, kind: 'message', content_summary: '本文', distributed_account_count: 4, distributed_account_names: ['然 -NEN- 本店', '然 -NEN- 渋谷店', '2025年イベント'], distributed_account_more: 1 }

beforeEach(() => {
  window.history.replaceState(null, '', '/hq/templates')
  window.sessionStorage.clear()
  calls.context.mockResolvedValue({ tenantId: 'tenant-a', actorId: 'owner' })
  calls.list.mockResolvedValue([listRow])
  calls.listByKind.mockResolvedValue([listRow])
  calls.kindCounts.mockResolvedValue({ message: 1, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 0 })
  calls.accounts.mockResolvedValue([{ id: 'a-1', name: '然 -NEN- 本店' }, { id: 'a-2', name: '然 -NEN- 渋谷店' }])
  calls.folderList.mockResolvedValue([{ id: 'f-1', name: '予約', revision: 1 }])
  calls.messageReferences.mockResolvedValue([])
  calls.listStats.mockResolvedValue({ thisMonthSentCount: 0, outdatedTemplateCount: 0 })
  calls.versions.mockResolvedValue([])
  calls.receivedVersions.mockResolvedValue([])
  calls.get.mockResolvedValue(detail())
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const asset = (kind: string) => ({ ...message, asset: { kind, payload: {} } })
const question = { ...message, template: { ...message.template, questionJson: '{}' } }
const tag = { schemaVersion: 1, tag: { name: '常連', description: null }, folders: [] }

async function enterFromList(type: TemplateType, definition: unknown, openDetail: (link: HTMLElement) => Promise<void>) {
  calls.get.mockResolvedValue(detail(definition, type))
  calls.list.mockResolvedValue([{ ...listRow, template_type: type }])
  render(<PageChromeProvider><HqTemplatesV8 type={type} /></PageChromeProvider>)
  await openDetail(await screen.findByRole('link', { name: '予約前日のご案内' }))
  fireEvent.click((await screen.findAllByRole('button', { name: 'このアカウントへ入る' }))[0])
  await waitFor(() => expect(selectAccount).toHaveBeenCalledExactlyOnceWith('a-1'))
}

it.each([
  ['メッセージ', message, '/templates'],
  ['カルーセル', asset('card_message'), '/templates?tab=card_message'],
  ['質問', question, '/templates?tab=question'],
  ['クーポン', asset('coupon'), '/coupons'],
  ['リッチメッセージ', asset('rich_message'), '/templates?tab=rich_message'],
  ['リッチビデオ', asset('rich_video'), '/templates?tab=rich_video'],
  ['リサーチ', asset('research'), '/templates?tab=research'],
])('%sの詳細から配った先へ入ると、同じ種類の一覧を開く', async (_name, definition, href) => {
  await enterFromList('template', definition, async (link) => {
    fireEvent.click(link.closest('tr')!)
    fireEvent.click(await screen.findByRole('button', { name: '詳細を見る' }))
  })
  expect(push).toHaveBeenCalledExactlyOnceWith(href)
})

it('タグの詳細から配った先へ入ると、タグの一覧を開く', async () => {
  await enterFromList('tag', tag, async (link) => { fireEvent.click(link) })
  expect(push).toHaveBeenCalledExactlyOnceWith('/tags')
})

it.each(['future_kind', 'constructor'])('知らない種類（%s）の詳細から入っても落ちず、テンプレートの一覧を開く', async (kind) => {
  await enterFromList('template', asset(kind), async (link) => {
    fireEvent.click(link.closest('tr')!)
    fireEvent.click(await screen.findByRole('button', { name: '詳細を見る' }))
  })
  expect(push).toHaveBeenCalledExactlyOnceWith('/templates')
})


it.each([
  ['rich_menu', '/rich-menus'],
  ['form', '/form-submissions'],
  ['scenario', '/scenarios'],
] as const)('%s の配った先の行き先は対応する一覧', (type, href) => {
  expect(storeListHref(type, freshDefinition(type))).toBe(href)
})
