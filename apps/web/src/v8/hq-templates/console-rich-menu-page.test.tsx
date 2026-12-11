// @vitest-environment happy-dom
/*
 * 統括のリッチメニューの作る・直すは、統括の一覧と置き換わる1ページの作る画面で出す（一覧の上の窓にしない）。
 * - 作る画面へは host だけを渡す（ページの形）。一覧は同時に描かない
 * - 上の帯のパンくずは「リッチメニュー」（統括の一覧）。押すと一覧へ戻る
 * - 作る画面の［キャンセル］（host.onCancel）でも一覧へ戻る
 * 作る画面の中身（形・ボタン・配る先・保存）は create-regressions.test.tsx が見る。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RichMenuCreateHost } from '@/lib/rich-menu-create-host'

const calls = vi.hoisted(() => Object.fromEntries(['context', 'list', 'listByKind', 'kindCounts', 'accounts', 'get', 'create', 'update', 'remove', 'duplicate', 'preflight', 'distribute', 'result', 'messageReferences', 'folderList', 'deleteImage', 'uploadRichMessageImage', 'uploadImage', 'listStats', 'versions', 'receivedVersions', 'compareVersions', 'restoreVersion'].map((key) => [key, vi.fn()])))
const created = vi.hoisted(() => [] as Array<{ host: RichMenuCreateHost } & Record<string, unknown>>)
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    lineAccounts: { ...actual.api.lineAccounts, list: vi.fn(async () => ({ success: true, data: [{ id: 'a-1', name: '見本 本店', folderId: null }] })) },
    lineAccountFolders: { ...actual.api.lineAccountFolders, list: vi.fn(async () => ({ success: true, data: { folders: [] } })) },
  } }
})
vi.mock('@/lib/hq-templates-api', async (original) => ({ ...await original<typeof import('@/lib/hq-templates-api')>(), TEMPLATE_TYPES: ['tag', 'template', 'rich_menu', 'form', 'scenario'], hqTemplatesApi: { ...calls, folders: { list: calls.folderList } } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/hq/rich-menus',
}))
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [], selectedAccountId: null, selectedAccount: null, setSelectedAccountId: vi.fn(), loading: false }) }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({ useActionOptions: () => ({ tags: [], scenarios: [], templates: [], forms: [], reminders: [], richMenus: [] }) }))
import { PageChromeProvider, usePageChrome, type PageCrumb } from '@/components/shell/page-chrome'
let crumbs: PageCrumb[] | null = null
function ChromeProbe() { crumbs = usePageChrome().crumbs; return null }

import HqTemplatesV8 from './console'

/** 店の作る画面の代わり。受け取った引数を残し、［キャンセル］だけを持つ。 */
function FakeRichMenuCreate(props: { host: RichMenuCreateHost }) {
  created.push(props)
  return <div data-testid="rich-menu-create"><button type="button" onClick={() => props.host.onCancel()}>作る画面のキャンセル</button></div>
}

const row = { id: 'm-1', name: 'メイン', description: '', template_type: 'rich_menu', folder_id: null, revision: 1, updated_at: '2026-12-01T09:00:00Z', content_summary: 'メニュー 1ページ', distributed_account_count: 0, distributed_account_names: [], distributed_account_more: 0 }
const definition = {
  schemaVersion: 1,
  richMenu: {
    id: 'menu', name: 'メイン', chatBarText: 'メニュー', size: 'large', defaultPageId: 'page-1',
    pages: [{
      id: 'page-1', name: 'トップ', imageR2Key: 'hq-templates/tenant-a/menu.png',
      areas: [{ id: 'left', bounds: { x: 0, y: 0, width: 2500, height: 1686 }, actionType: 'uri', actionData: { uri: 'https://example.com' }, intent: 'url', label: '商品', tagIds: [] }],
    }],
  },
}

beforeEach(() => {
  window.history.replaceState(null, '', '/hq/rich-menus')
  window.sessionStorage.clear()
  created.length = 0
  crumbs = null
  calls.context.mockResolvedValue({ tenantId: 'tenant-a', actorId: 'owner' })
  calls.list.mockResolvedValue([row])
  calls.listByKind.mockResolvedValue([row])
  calls.kindCounts.mockResolvedValue({})
  calls.accounts.mockResolvedValue([{ id: 'a-1', name: '見本 本店' }])
  calls.folderList.mockResolvedValue([])
  calls.messageReferences.mockResolvedValue([])
  calls.listStats.mockResolvedValue({ thisMonthSentCount: 0, outdatedTemplateCount: 0 })
  calls.versions.mockResolvedValue([])
  calls.receivedVersions.mockResolvedValue([])
  calls.get.mockResolvedValue({ template: row, definition })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const listCrumb = () => crumbs?.find((item) => item.href === '/hq/rich-menus')

/** 一覧と同時に描かず、ページの形（host だけ）で作る画面を出していること。 */
function expectCreatePageOnly() {
  expect(screen.getAllByTestId('rich-menu-create')).toHaveLength(1)
  expect(Object.keys(created.at(-1) ?? {}), '作る画面へはページの形（host だけ）で渡す').toEqual(['host'])
  expect(document.querySelector('[data-page-template="list"]'), '一覧を下に置かない').toBeNull()
  expect(screen.queryAllByRole('button', { name: /メニューを作る/ }), '一覧の作るボタンを残さない').toHaveLength(0)
}

describe('統括のリッチメニューの作る・直すは1ページの作る画面', () => {
  it('［メニューを作る］は一覧と置き換わり、パンくずの「リッチメニュー」で一覧へ戻る', async () => {
    render(<PageChromeProvider><HqTemplatesV8 type="rich_menu" RichMenuCreate={FakeRichMenuCreate} /><ChromeProbe /></PageChromeProvider>)
    fireEvent.click((await screen.findAllByRole('button', { name: /メニューを作る/ }))[0])
    await screen.findByTestId('rich-menu-create')
    expectCreatePageOnly()
    expect(created.at(-1)?.host.backHref).toBe('/hq/rich-menus')
    await waitFor(() => expect(listCrumb()?.label).toBe('リッチメニュー'))
    expect(listCrumb()?.onSelect).toBeTypeOf('function')
    act(() => listCrumb()!.onSelect!())
    expect((await screen.findAllByRole('button', { name: /メニューを作る/ })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('rich-menu-create')).toBeNull()
  })

  it('直す（?item=…&mode=edit）も一覧と置き換わり、作る画面の［キャンセル］で一覧へ戻る', async () => {
    window.history.replaceState(null, '', '/hq/rich-menus?item=m-1&mode=edit')
    render(<PageChromeProvider><HqTemplatesV8 type="rich_menu" RichMenuCreate={FakeRichMenuCreate} /><ChromeProbe /></PageChromeProvider>)
    await screen.findByTestId('rich-menu-create')
    expectCreatePageOnly()
    expect(created.at(-1)?.host.initial?.name).toBe('メイン')
    await waitFor(() => expect(listCrumb()?.onSelect).toBeTypeOf('function'))
    fireEvent.click(screen.getByRole('button', { name: '作る画面のキャンセル' }))
    expect((await screen.findAllByRole('button', { name: /メニューを作る/ })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('rich-menu-create')).toBeNull()
  })
})
