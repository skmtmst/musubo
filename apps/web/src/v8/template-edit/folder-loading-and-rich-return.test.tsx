// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pickMedia } from '@/test-utils/media-picker-mock'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import type { BroadcastMessageAsset } from '@/lib/api'

const state = vi.hoisted(() => ({
  account: 'account-a' as string | null,
  role: 'owner' as string | null,
  pathname: '/coupons/edit',
  search: '',
  push: vi.fn(),
  assetsList: vi.fn(),
  assetsCreate: vi.fn(),
  assetsUpdate: vi.fn(),
  assetsPublish: vi.fn(),
  assetFoldersList: vi.fn(),
  couponStats: vi.fn(),
}))

vi.mock('@/components/shared/media-picker-dialog', async () => (await import('@/test-utils/media-picker-mock')).mediaPickerMock())
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: { children: React.ReactNode; href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: state.push,
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(state.search),
  usePathname: () => state.pathname,
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: state.account,
    selectedAccount: { id: state.account ?? 'account-a', name: '渋谷本店', liffId: 'liff-1' },
    accounts: [
      { id: 'account-a', name: '渋谷本店', liffId: 'liff-1' },
      { id: 'account-b', name: '新宿店', liffId: 'liff-2' },
    ],
    loading: false,
  }),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => state.role }
})

vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }),
}))
vi.mock('@/components/auto-replies/inline-action-list', async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  useActionOptions: () => ({
    tags: [],
    fields: [],
    marks: [],
    scenarios: [],
    vars: [],
    templates: [],
    reminders: [],
    events: [],
    notificationRules: [],
  }),
}))
vi.mock('@/components/shared/use-tap-action-sources', () => ({
  useTapActionSources: () => ({ form: [], booking: [], visit_stamp: [] }),
}))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcastMessageAssets: {
        ...actual.api.broadcastMessageAssets,
        list: state.assetsList,
        create: state.assetsCreate,
        update: state.assetsUpdate,
        publish: state.assetsPublish,
        folders: {
          ...actual.api.broadcastMessageAssets.folders,
          list: state.assetFoldersList,
          create: vi.fn(),
        },
      },
      coupons: {
        ...actual.api.coupons,
        stats: state.couponStats,
      },
      folders: {
        ...actual.api.folders,
        list: async () => ({ success: true, data: [] }),
      },
    },
  }
})

import CouponEditPage from '@/app/coupons/edit/page'
import TemplateEditV8 from './edit'
import { ListNavigationAccount } from '@/components/shared/list-navigation'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeCouponAsset(accountId = 'account-a', overrides: Partial<BroadcastMessageAsset> = {}): BroadcastMessageAsset {
  return {
    id: 'coupon-existing',
    lineAccountId: accountId,
    kind: 'coupon',
    name: '春の1,000円引き',
    folderId: 'folder-1',
    publishedVersion: 1,
    draftRevision: 0,
    createdAt: '2026-04-01T00:00:00Z',
    updatedAt: '2026-04-02T00:00:00Z',
    payload: {
      title: '春の1,000円引き',
      couponType: 'discount',
      discount: { mode: 'amount', amountYen: 1000 },
      conditions: '3,000円以上で利用可能',
      instructions: '会計時に画面をご提示ください。',
      description: '会計時に画面をご提示ください。',
      imageUrl: '',
      startsAt: '2026-05-01T00:00',
      endsAt: '2026-05-31T23:59',
      oncePerFriend: true,
      visibility: 'friends',
      lottery: false,
      useActions: [],
      folder: '春キャンペーン',
    },
    ...overrides,
  }
}

beforeEach(() => {
  document.documentElement.setAttribute('data-theme', 'v8')
  state.account = 'account-a'
  state.role = verifiedStaffRole('owner')
  state.pathname = '/coupons/edit'
  state.search = ''
  state.push.mockReset()
  state.assetsList.mockReset().mockResolvedValue({
    success: true,
    data: [makeCouponAsset('account-a')],
  })
  state.assetsCreate.mockReset().mockImplementation(async (input: { lineAccountId: string; name: string; payload: Record<string, unknown>; folderId: string | null }) => ({
    success: true,
    data: {
      id: 'rich-saved-1',
      lineAccountId: input.lineAccountId,
      kind: 'rich_message',
      name: input.name,
      folderId: input.folderId,
      payload: input.payload,
      publishedVersion: 0,
      draftRevision: 1,
    },
  }))
  state.assetsUpdate.mockReset()
  state.assetsPublish.mockReset().mockResolvedValue({
    success: true,
    data: {
      id: 'rich-saved-1',
      publishedVersion: 1,
      draftRevision: 0,
    },
  })
  state.assetFoldersList.mockReset().mockResolvedValue({
    success: true,
    data: [{ id: 'folder-1', name: '春キャンペーン' }],
  })
  state.couponStats.mockReset().mockResolvedValue({
    success: true,
    data: { 'coupon-existing': { receivedCount: 5, usedCount: 2 } },
  })
  window.history.replaceState(null, '', '/coupons/edit')
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  document.documentElement.removeAttribute('data-theme')
  window.history.replaceState(null, '', '/')
})

describe('既存クーポンのフォルダ読み込み中表示', () => {
  it('フォルダ取得中は「未分類」と出さず「読み込み中…」の押せない形で出し、取得完了後に本来のフォルダ名を表示する', async () => {
    state.search = 'id=coupon-existing'
    window.history.replaceState(null, '', '/coupons/edit?id=coupon-existing')
    const pendingFolders = deferred<{ success: boolean; data: Array<{ id: string; name: string }> }>()
    state.assetFoldersList.mockReturnValueOnce(pendingFolders.promise)

    render(<CouponEditPage />)
    await screen.findByRole('heading', { name: 'クーポンを編集する' })

    const folderButton = screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement
    expect(folderButton.disabled).toBe(true)
    expect(folderButton.textContent).toContain('読み込み中…')
    expect(folderButton.textContent).not.toContain('未分類')

    await act(async () => {
      pendingFolders.resolve({
        success: true,
        data: [{ id: 'folder-1', name: '春キャンペーン' }],
      })
    })

    await waitFor(() => expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByRole('button', { name: 'フォルダ' }).textContent).toContain('春キャンペーン')
  })
})

describe('リッチメッセージのURL直開き保存時の戻り先タブ', () => {
  it('URL直開きで下書き保存・保存して公開したとき、リッチメッセージのタブへ戻る', async () => {
    state.pathname = '/templates/edit'
    state.search = 'kind=rich_message'
    window.history.replaceState(null, '', '/templates/edit?kind=rich_message')

    const first = render(
      <ListNavigationAccount.Provider value="account-a">
        <TemplateEditV8 />
      </ListNavigationAccount.Provider>,
    )

    await waitFor(() => expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('テンプレート名'), { target: { value: '夏フェア告知' } })
    pickMedia('https://example.com/banner.png')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(state.push).toHaveBeenCalledWith('/templates?tab=rich_message&highlight=rich-saved-1'))

    first.unmount()
    state.push.mockReset()
    window.history.replaceState(null, '', '/templates/edit?kind=rich_message')

    render(
      <ListNavigationAccount.Provider value="account-a">
        <TemplateEditV8 />
      </ListNavigationAccount.Provider>,
    )

    await waitFor(() => expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('テンプレート名'), { target: { value: '夏フェア公開版' } })
    pickMedia('https://example.com/banner.png')

    fireEvent.click(screen.getByRole('button', { name: '保存して公開' }))
    await waitFor(() => expect(state.push).toHaveBeenCalledWith('/templates?tab=rich_message&highlight=rich-saved-1'))
  })

  it('一覧から絞り込み付きで開いた場合は従来どおり元の一覧条件へ戻る', async () => {
    state.pathname = '/templates/edit'
    const returnTo = '/templates?tab=rich_message&q=%E5%A4%8F'
    state.search = `kind=rich_message&returnTo=${encodeURIComponent(returnTo)}&returnAccount=account-a`
    window.history.replaceState(null, '', `/templates/edit?${state.search}`)

    render(
      <ListNavigationAccount.Provider value="account-a">
        <TemplateEditV8 />
      </ListNavigationAccount.Provider>,
    )

    await waitFor(() => expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('テンプレート名'), { target: { value: '夏フェア告知' } })
    pickMedia('https://example.com/banner.png')

    fireEvent.click(within(document.body).getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(state.push).toHaveBeenCalledWith(returnTo))
  })
})
