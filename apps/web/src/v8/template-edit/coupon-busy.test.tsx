// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { BroadcastMessageAsset } from '@/lib/api'

const state = vi.hoisted(() => ({
  account: 'account-a' as string | null,
  role: 'owner' as string | null,
  search: '',
  push: vi.fn(),
  assetsList: vi.fn(),
  assetsCreate: vi.fn(),
  assetsUpdate: vi.fn(),
  assetsPublish: vi.fn(),
  assetFoldersList: vi.fn(),
  assetFoldersCreate: vi.fn(),
  couponStats: vi.fn(),
}))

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
  usePathname: () => '/coupons/edit',
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: state.account,
    accounts: [
      { id: 'account-a', name: '渋谷本店' },
      { id: 'account-b', name: '新宿店' },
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
          create: state.assetFoldersCreate,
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
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function deferred<T = unknown>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function makeCouponAsset(accountId = 'account-a', overrides: Partial<BroadcastMessageAsset> = {}): BroadcastMessageAsset {
  return {
    id: 'coupon-pub',
    lineAccountId: accountId,
    kind: 'coupon',
    name: '春の1,000円引き',
    folderId: 'folder-1',
    publishedVersion: 2,
    draftRevision: 0,
    createdAt: '2026-04-01T00:00:00Z',
    updatedAt: '2026-04-02T00:00:00Z',
    payload: {
      title: '春の1,000円引き',
      couponType: 'discount',
      discount: { mode: 'amount', amountYen: 1000 },
      conditions: '3,000円以上で利用可能',
      code: { text: 'SPRING1000' },
      instructions: '会計時に画面をご提示ください。',
      description: '会計時に画面をご提示ください。',
      imageUrl: '',
      imageMediaId: null,
      imageMediaKind: null,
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

const draftButton = () =>
  screen.getAllByRole('button').find((button) => {
    if (button.closest('[role="dialog"]')) return false
    return button.getAttribute('data-variant') === 'secondary' && /^(下書きを保存|保存中…)$/.test(button.textContent?.trim() ?? '')
  }) as HTMLButtonElement

const primaryFooterButton = () =>
  screen.getAllByRole('button').find((button) => {
    if (button.closest('[role="dialog"]')) return false
    return button.getAttribute('data-variant') === 'primary' && /^(保存して公開|変更を保存する|保存中…)$/.test(button.textContent?.trim() ?? '')
  }) as HTMLButtonElement

beforeEach(() => {
  document.documentElement.setAttribute('data-theme', 'v8')
  clearToastsForTest()
  state.account = 'account-a'
  state.role = verifiedStaffRole('owner')
  state.search = 'visual=1'
  state.push.mockReset()
  state.assetsList.mockReset().mockImplementation(async ({ accountId }: { accountId: string }) => ({
    success: true,
    data: [makeCouponAsset(accountId)],
  }))
  state.assetsCreate.mockReset().mockImplementation(async (input: { lineAccountId: string; name: string; payload: Record<string, unknown>; folderId: string | null }) => ({
    success: true,
    data: {
      id: 'coupon-created',
      lineAccountId: input.lineAccountId,
      kind: 'coupon',
      name: input.name,
      folderId: input.folderId,
      payload: input.payload,
      publishedVersion: 0,
      draftRevision: 1,
    },
  }))
  state.assetsUpdate.mockReset().mockImplementation(async (id: string, input: { name: string; payload: Record<string, unknown>; folderId?: string | null }) => ({
    success: true,
    data: {
      ...makeCouponAsset(state.account ?? 'account-a'),
      id,
      name: input.name,
      folderId: input.folderId ?? null,
      payload: input.payload,
      publishedVersion: 2,
      draftRevision: 1,
    },
  }))
  state.assetsPublish.mockReset().mockResolvedValue({
    success: true,
    data: {
      ...makeCouponAsset('account-a'),
      id: 'coupon-created',
      publishedVersion: 1,
      draftRevision: 0,
      replayed: false,
    },
  })
  state.assetFoldersList.mockReset().mockResolvedValue({
    success: true,
    data: [{ id: 'folder-1', name: '春キャンペーン' }],
  })
  state.assetFoldersCreate.mockReset()
  state.couponStats.mockReset().mockResolvedValue({
    success: true,
    data: { 'coupon-pub': { receivedCount: 12, usedCount: 5 } },
  })
})

afterEach(() => {
  cleanup()
  clearToastsForTest()
  verifiedStaffRole(null)
  document.documentElement.removeAttribute('data-theme')
})

it('実物のクーポン作成画面で下書き保存の回る印と送信引数を確認し、A→B→Aの切替やURL往復でも完了まで二重送信しない', async () => {
  const pending = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsCreate.mockReturnValueOnce(pending.promise)
  const view = render(<><CouponEditPage /><ToastHost /></>)
  await flush()

  fireEvent.click(screen.getByRole('radio', { name: '円引き' }))
  fireEvent.change(screen.getByLabelText('円引きの金額'), { target: { value: '1200' } })
  fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '初回来店1,200円引き' } })
  fireEvent.change(screen.getByLabelText('利用条件'), { target: { value: '5,000円以上のお会計' } })

  const draft = draftButton()
  await act(async () => {
    fireEvent.click(draft)
    fireEvent.click(draft)
  })

  expect(draftButton().getAttribute('aria-busy')).toBe('true')
  expect(draftButton().textContent).toContain('保存中…')
  expect(draftButton().querySelector('svg')).not.toBeNull()
  expect(primaryFooterButton().getAttribute('aria-busy')).toBeNull()
  expect(primaryFooterButton().disabled).toBe(true)
  expect(state.assetsCreate).toHaveBeenCalledTimes(1)
  expect(state.assetsCreate).toHaveBeenCalledWith({
    lineAccountId: 'account-a',
    kind: 'coupon',
    name: '初回来店1,200円引き',
    folderId: null,
    payload: expect.objectContaining({
      title: '初回来店1,200円引き',
      couponType: 'discount',
      discount: { mode: 'amount', amountYen: 1200 },
      conditions: '5,000円以上のお会計',
      startsAt: '2026-08-01T00:00',
      endsAt: '2026-08-31T23:59',
      oncePerFriend: true,
      visibility: 'friends',
      lottery: false,
      folder: '',
    }),
  })

  // 店 A → 店 B（別URL経由）→ 店 A に戻して再マウントされてもロックとくるくるを維持する
  state.account = 'account-b'
  state.search = 'id=coupon-pub'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  state.account = 'account-a'
  state.search = 'visual=1'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  expect(draftButton().getAttribute('aria-busy')).toBe('true')
  expect(draftButton().disabled).toBe(true)
  expect(primaryFooterButton().disabled).toBe(true)
  await act(async () => {
    fireEvent.click(draftButton())
    fireEvent.click(primaryFooterButton())
  })
  expect(state.assetsCreate).toHaveBeenCalledTimes(1)

  await act(async () => {
    pending.resolve({ success: true, data: makeCouponAsset('account-a', { id: 'coupon-created', publishedVersion: 0, draftRevision: 1 }) })
  })
  await flush()

  // 古いマウントの完了で遷移せず、現在の画面で即座に次の保存ができる
  expect(state.push).not.toHaveBeenCalled()
  expect(draftButton().disabled).toBe(false)
  await act(async () => {
    fireEvent.click(draftButton())
  })
  await flush()
  expect(state.assetsCreate).toHaveBeenCalledTimes(2)
})

it('新規作成の店切替では待ち表示を残さず、古い店の公開完了が新しい店に公開案内窓を出さず画面遷移もしない', async () => {
  const pendingCreate = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsCreate.mockReturnValueOnce(pendingCreate.promise)
  const view = render(<><CouponEditPage /><ToastHost /></>)
  await flush()

  await act(async () => {
    fireEvent.click(primaryFooterButton())
  })
  expect(primaryFooterButton().getAttribute('aria-busy')).toBe('true')

  // URLはそのまま店 B へ切り替え
  state.account = 'account-b'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  expect(primaryFooterButton().getAttribute('aria-busy')).toBeNull()
  expect(primaryFooterButton().disabled).toBe(false)
  expect(draftButton().disabled).toBe(false)
  fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '新宿店の限定クーポン' } })

  // 古い店 A の通信が完了しても、店 B の画面に窓・エラー・遷移を起こさない
  await act(async () => {
    pendingCreate.resolve({
      success: true,
      data: makeCouponAsset('account-a', { id: 'old-a', publishedVersion: 0, draftRevision: 1 }),
    })
  })
  await flush()

  expect(state.assetsPublish).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'クーポンを公開しました' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(state.push).not.toHaveBeenCalled()
  expect((screen.getByLabelText('クーポン名') as HTMLInputElement).value).toBe('新宿店の限定クーポン')

  // 店 B ですぐ自分のクーポンを保存して公開できる
  await act(async () => {
    fireEvent.click(primaryFooterButton())
  })
  await flush()
  expect(state.assetsCreate).toHaveBeenCalledTimes(2)
  expect(state.assetsCreate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      lineAccountId: 'account-b',
      name: '新宿店の限定クーポン',
    }),
  )
  expect(screen.getByRole('dialog', { name: 'クーポンを公開しました' })).toBeTruthy()
})

it('公開済みクーポンの変更確認窓は保存中にくるくる表示を保ち、A→B→Aを越えて二重送信せず、古い店の完了で新しい店の確認窓を閉じない', async () => {
  state.search = 'id=coupon-pub'
  const pendingUpdate = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsUpdate.mockReturnValueOnce(pendingUpdate.promise)

  const view = render(<CouponEditPage />)
  await flush()
  expect(await screen.findByRole('heading', { name: 'クーポンを編集する' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
  const dialogA = screen.getByRole('dialog', { name: '変更を保存しますか？' })
  const confirmBtnA = within(dialogA).getByRole('button', { name: '変更を保存する' })

  await act(async () => {
    fireEvent.click(confirmBtnA)
    fireEvent.click(confirmBtnA)
  })

  // 保存中は確認窓を開いたままくるくる表示にし、キャンセルも無効化する
  const dialogDuringSave = screen.getByRole('dialog', { name: '変更を保存しますか？' })
  const busyBtn = within(dialogDuringSave).getByRole('button', { name: '保存中…' })
  expect(busyBtn.getAttribute('aria-busy')).toBe('true')
  expect((busyBtn as HTMLButtonElement).disabled).toBe(true)
  expect((within(dialogDuringSave).getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement).disabled).toBe(true)
  expect(state.assetsUpdate).toHaveBeenCalledTimes(1)

  // 店 B に切り替えて店 B でも確認窓を開く
  state.account = 'account-b'
  view.rerender(<CouponEditPage />)
  await flush()
  expect(screen.queryByRole('dialog', { name: '変更を保存しますか？' })).toBeNull()
  expect(primaryFooterButton().disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
  expect(screen.getByRole('dialog', { name: '変更を保存しますか？' })).toBeTruthy()

  // 店 A に戻すとまだ通信中のためロックとくるくる表示が維持される
  state.account = 'account-a'
  view.rerender(<CouponEditPage />)
  await flush()
  expect(primaryFooterButton().getAttribute('aria-busy')).toBe('true')
  expect(primaryFooterButton().disabled).toBe(true)
  await act(async () => {
    fireEvent.click(primaryFooterButton())
  })
  expect(state.assetsUpdate).toHaveBeenCalledTimes(1)

  // 再び店 B に戻して確認窓を開いた状態で、古い店 A の更新＋公開が完了しても店 B の確認窓を閉じない
  state.account = 'account-b'
  view.rerender(<CouponEditPage />)
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
  expect(screen.getByRole('dialog', { name: '変更を保存しますか？' })).toBeTruthy()

  await act(async () => {
    pendingUpdate.resolve({
      success: true,
      data: makeCouponAsset('account-a', { publishedVersion: 2, draftRevision: 1 }),
    })
  })
  await flush()

  expect(screen.getByRole('dialog', { name: '変更を保存しますか？' })).toBeTruthy()
  expect(state.push).not.toHaveBeenCalled()

  // 店 A に戻ればロックが解けてすぐ次の変更保存ができる
  state.account = 'account-a'
  view.rerender(<CouponEditPage />)
  await flush()
  expect(primaryFooterButton().disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog', { name: '変更を保存しますか？' })).getByRole('button', { name: '変更を保存する' }))
  })
  await flush()
  expect(state.assetsUpdate).toHaveBeenCalledTimes(2)
  expect(state.push).toHaveBeenCalledWith('/coupons?highlight=coupon-pub')
})

it.each(['response', 'throw', 'publish'] as const)(
  '公開済みクーポンの確認窓で保存が失敗(%s)してもボタンが戻り、そのまま再試行して保存できる',
  async (kind) => {
    state.search = 'id=coupon-pub'
    if (kind === 'response') {
      state.assetsUpdate.mockResolvedValueOnce({ success: false, error: '一時的に保存できません' })
    } else if (kind === 'throw') {
      state.assetsUpdate.mockRejectedValueOnce(new Error('通信エラー'))
    } else {
      state.assetsPublish.mockResolvedValueOnce({ success: false, error: '公開が競合しました' })
    }

    render(<CouponEditPage />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
    const dialog = screen.getByRole('dialog', { name: '変更を保存しますか？' })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '変更を保存する' }))
    })
    await flush()

    const openDialog = screen.getByRole('dialog', { name: '変更を保存しますか？' })
    expect(within(openDialog).getByRole('alert')).toBeTruthy()
    const retryBtn = within(openDialog).getByRole('button', { name: '変更を保存する' }) as HTMLButtonElement
    expect(retryBtn.disabled).toBe(false)
    expect(state.push).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(retryBtn)
    })
    await flush()

    expect(screen.queryByRole('dialog', { name: '変更を保存しますか？' })).toBeNull()
    expect(state.push).toHaveBeenCalledWith('/coupons?highlight=coupon-pub')
  },
)

it('StrictModeの下でも下書き保存と公開の失敗後の再試行が正常に動く', async () => {
  state.assetsCreate
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      success: true,
      data: makeCouponAsset('account-a', { id: 'coupon-strict', publishedVersion: 0, draftRevision: 1 }),
    })

  render(
    <React.StrictMode>
      <CouponEditPage />
    </React.StrictMode>,
  )
  await flush()

  await act(async () => {
    fireEvent.click(draftButton())
  })
  await flush()
  expect(draftButton().disabled).toBe(false)

  await act(async () => {
    fireEvent.click(draftButton())
  })
  await flush()
  expect(state.assetsCreate).toHaveBeenCalledTimes(2)
  expect(state.push).toHaveBeenCalledWith('/coupons?highlight=coupon-strict')
})

it.each([
  'draft',
  'publish-new',
  'publish-existing',
  'folder-reload',
  'asset-retry-error',
  'asset-retry-missing',
] as const)(
  '通信中に同じ店のまま権限があり→なし→ありと変わっても、完了までロックを保ち完了後に再操作できる(%s)',
  async (operation) => {
    const pending = deferred<unknown>()
    let spy = state.assetsCreate

    if (operation === 'draft' || operation === 'publish-new') {
      state.search = 'visual=1'
      state.assetsCreate.mockReturnValueOnce(pending.promise)
      spy = state.assetsCreate
    } else if (operation === 'publish-existing') {
      state.search = 'id=coupon-pub'
      state.assetsUpdate.mockReturnValueOnce(pending.promise)
      spy = state.assetsUpdate
    } else if (operation === 'folder-reload') {
      state.search = 'visual=1'
      state.assetFoldersList
        .mockResolvedValueOnce({ success: false, error: 'folder error' })
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce({ success: false, error: 'folder error after unlock' })
        .mockResolvedValue({ success: true, data: [{ id: 'folder-1', name: '春キャンペーン' }] })
      spy = state.assetFoldersList
    } else if (operation === 'asset-retry-error') {
      state.search = 'id=coupon-pub'
      state.assetsList
        .mockResolvedValueOnce({ success: false, error: 'load error' })
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce({ success: false, error: 'load error after unlock' })
        .mockResolvedValue({ success: true, data: [makeCouponAsset('account-a')] })
      spy = state.assetsList
    } else if (operation === 'asset-retry-missing') {
      state.search = 'id=coupon-pub'
      state.assetsList
        .mockResolvedValueOnce({ success: true, data: [] })
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce({ success: true, data: [] })
        .mockResolvedValue({ success: true, data: [makeCouponAsset('account-a')] })
      spy = state.assetsList
    }

    const view = render(<CouponEditPage />)
    await flush()

    const baselineCalls = spy.mock.calls.length

    if (operation === 'draft') {
      await act(async () => {
        fireEvent.click(draftButton())
      })
      expect(draftButton().getAttribute('aria-busy')).toBe('true')
    } else if (operation === 'publish-new') {
      await act(async () => {
        fireEvent.click(primaryFooterButton())
      })
      expect(primaryFooterButton().getAttribute('aria-busy')).toBe('true')
    } else if (operation === 'publish-existing') {
      fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
      await act(async () => {
        fireEvent.click(within(screen.getByRole('dialog', { name: '変更を保存しますか？' })).getByRole('button', { name: '変更を保存する' }))
      })
      expect(within(screen.getByRole('dialog', { name: '変更を保存しますか？' })).getByRole('button', { name: '保存中…' }).getAttribute('aria-busy')).toBe('true')
    } else if (operation === 'folder-reload') {
      const btn = screen.getByRole('button', { name: '再読み込み' })
      await act(async () => {
        fireEvent.click(btn)
      })
      expect(screen.getByRole('button', { name: '読み込んでいます…' }).getAttribute('aria-busy')).toBe('true')
    } else if (operation === 'asset-retry-error') {
      const btn = screen.getByRole('button', { name: 'もう一度読み込む' })
      await act(async () => {
        fireEvent.click(btn)
      })
      expect(screen.getByRole('button', { name: '読み込んでいます' }).getAttribute('aria-busy')).toBe('true')
    } else if (operation === 'asset-retry-missing') {
      const btn = screen.getByRole('button', { name: 'もう一度確認する' })
      await act(async () => {
        fireEvent.click(btn)
      })
      expect(screen.getByRole('button', { name: '確認しています…' }).getAttribute('aria-busy')).toBe('true')
    }

    expect(spy).toHaveBeenCalledTimes(baselineCalls + 1)

    // 同じ店のまま権限 あり → なし → あり と往復する
    state.role = verifiedStaffRole('viewer')
    view.rerender(<CouponEditPage />)
    await flush()
    const callsAfterViewer = spy.mock.calls.length

    state.role = verifiedStaffRole('owner')
    view.rerender(<CouponEditPage />)
    await flush()
    const callsWhileInFlight = spy.mock.calls.length

    // まだ通信中の間は二重送信されない
    if (operation === 'draft') {
      expect(draftButton().getAttribute('aria-busy')).toBe('true')
      expect(draftButton().disabled).toBe(true)
      await act(async () => {
        fireEvent.click(draftButton())
      })
      expect(spy).toHaveBeenCalledTimes(callsWhileInFlight)
    } else if (operation === 'publish-new' || operation === 'publish-existing') {
      expect(primaryFooterButton().getAttribute('aria-busy')).toBe('true')
      expect(primaryFooterButton().disabled).toBe(true)
      await act(async () => {
        fireEvent.click(primaryFooterButton())
      })
      expect(spy).toHaveBeenCalledTimes(callsWhileInFlight)
    } else if (operation === 'folder-reload') {
      const busyBtn = screen.getByRole('button', { name: '読み込んでいます…' }) as HTMLButtonElement
      expect(busyBtn.getAttribute('aria-busy')).toBe('true')
      expect(busyBtn.disabled).toBe(true)
      await act(async () => {
        fireEvent.click(busyBtn)
      })
      expect(spy).toHaveBeenCalledTimes(callsWhileInFlight)
    } else if (operation === 'asset-retry-error') {
      const busyBtn = screen.getByRole('button', { name: '読み込んでいます' }) as HTMLButtonElement
      expect(busyBtn.getAttribute('aria-busy')).toBe('true')
      expect(busyBtn.disabled).toBe(true)
      await act(async () => {
        fireEvent.click(busyBtn)
      })
      expect(spy).toHaveBeenCalledTimes(callsWhileInFlight)
    } else if (operation === 'asset-retry-missing') {
      const busyBtn = screen.getByRole('button', { name: '確認しています…' }) as HTMLButtonElement
      expect(busyBtn.getAttribute('aria-busy')).toBe('true')
      expect(busyBtn.disabled).toBe(true)
      await act(async () => {
        fireEvent.click(busyBtn)
      })
      expect(spy).toHaveBeenCalledTimes(callsWhileInFlight)
    }
    expect(callsAfterViewer).toBeLessThanOrEqual(callsWhileInFlight)

    // 保留していた通信を一時失敗で完了させる
    await act(async () => {
      pending.resolve({ success: false, error: '一時失敗' })
    })
    await flush()

    // 古い権限世代の完了では遷移や公開案内窓・古い失敗帯を出さず、ボタンが押せる状態に戻り再送できる
    expect(state.push).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'クーポンを公開しました' })).toBeNull()

    const beforeNextCall = spy.mock.calls.length
    if (operation === 'draft') {
      expect(draftButton().disabled).toBe(false)
      await act(async () => {
        fireEvent.click(draftButton())
      })
      await flush()
      expect(spy).toHaveBeenCalledTimes(beforeNextCall + 1)
      expect(state.push).toHaveBeenCalledWith('/coupons?highlight=coupon-created')
    } else if (operation === 'publish-new') {
      expect(primaryFooterButton().disabled).toBe(false)
      await act(async () => {
        fireEvent.click(primaryFooterButton())
      })
      await flush()
      expect(spy).toHaveBeenCalledTimes(beforeNextCall + 1)
      expect(screen.getByRole('dialog', { name: 'クーポンを公開しました' })).toBeTruthy()
    } else if (operation === 'publish-existing') {
      expect(primaryFooterButton().disabled).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
      await act(async () => {
        fireEvent.click(within(screen.getByRole('dialog', { name: '変更を保存しますか？' })).getByRole('button', { name: '変更を保存する' }))
      })
      await flush()
      expect(spy).toHaveBeenCalledTimes(beforeNextCall + 1)
      expect(state.push).toHaveBeenCalledWith('/coupons?highlight=coupon-pub')
    } else if (operation === 'folder-reload') {
      const btn = screen.getByRole('button', { name: '再読み込み' }) as HTMLButtonElement
      expect(btn.disabled).toBe(false)
      await act(async () => {
        fireEvent.click(btn)
      })
      await flush()
      expect(spy).toHaveBeenCalledTimes(beforeNextCall + 1)
    } else if (operation === 'asset-retry-error') {
      const btn = screen.getByRole('button', { name: 'もう一度読み込む' }) as HTMLButtonElement
      expect(btn.disabled).toBe(false)
      await act(async () => {
        fireEvent.click(btn)
      })
      await flush()
      expect(spy).toHaveBeenCalledTimes(beforeNextCall + 1)
    } else if (operation === 'asset-retry-missing') {
      const btn = screen.getByRole('button', { name: 'もう一度確認する' }) as HTMLButtonElement
      expect(btn.disabled).toBe(false)
      await act(async () => {
        fireEvent.click(btn)
      })
      await flush()
      expect(spy).toHaveBeenCalledTimes(beforeNextCall + 1)
    }
  },
)

it('通信中に同じ店のまま権限が往復した後に保存が成功した場合も、古い世代では遷移せず完了後に金額を変えて次の保存ができる', async () => {
  const pending = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.search = 'visual=1'
  state.assetsCreate.mockReturnValueOnce(pending.promise)

  const view = render(<CouponEditPage />)
  await flush()

  fireEvent.click(screen.getByRole('radio', { name: '円引き' }))
  fireEvent.change(screen.getByLabelText('円引きの金額'), { target: { value: '800' } })
  await act(async () => {
    fireEvent.click(draftButton())
  })
  expect(draftButton().getAttribute('aria-busy')).toBe('true')

  state.role = verifiedStaffRole('viewer')
  view.rerender(<CouponEditPage />)
  await flush()

  state.role = verifiedStaffRole('owner')
  view.rerender(<CouponEditPage />)
  await flush()

  await act(async () => {
    pending.resolve({
      success: true,
      data: makeCouponAsset('account-a', { id: 'coupon-created', publishedVersion: 0, draftRevision: 1 }),
    })
  })
  await flush()

  expect(state.push).not.toHaveBeenCalled()
  expect(draftButton().disabled).toBe(false)

  // 続けて割引金額を変更して保存すると、重複作成せずに作成済みの下書きを更新して遷移できる
  fireEvent.change(screen.getByLabelText('円引きの金額'), { target: { value: '1500' } })
  await act(async () => {
    fireEvent.click(draftButton())
  })
  await flush()

  expect(state.assetsCreate).toHaveBeenCalledTimes(1)
  expect(state.assetsUpdate).toHaveBeenCalledTimes(1)
  expect(state.assetsUpdate).toHaveBeenCalledWith(
    'coupon-created',
    expect.objectContaining({
      payload: expect.objectContaining({
        discount: { mode: 'amount', amountYen: 1500 },
      }),
    }),
  )
  expect(state.push).toHaveBeenCalledWith('/coupons?highlight=coupon-created')
})

it('クーポン読込失敗や未検出の状態で同じ店のまま権限が変化すると自動で読み込み直す', async () => {
  state.search = 'id=coupon-pub'
  state.role = verifiedStaffRole('viewer')
  state.assetsList
    .mockResolvedValueOnce({ success: false, error: 'forbidden' })
    .mockResolvedValueOnce({ success: true, data: [makeCouponAsset('account-a')] })

  const view = render(<CouponEditPage />)
  await flush()
  expect(screen.getByText('クーポンを読み込めませんでした')).toBeTruthy()
  expect(state.assetsList).toHaveBeenCalledTimes(1)

  state.role = verifiedStaffRole('owner')
  view.rerender(<CouponEditPage />)
  await flush()

  expect(state.assetsList).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('heading', { name: 'クーポンを編集する' })).toBeTruthy()
})

it('編集画面を開いたまま同じ店で権限が往復しても、入力中の割引額を保ったままフォルダ一覧と公開統計を新世代で読み込み直して保存できる', async () => {
  state.search = 'id=coupon-pub'
  state.assetFoldersList
    .mockResolvedValueOnce({ success: false, error: 'temp error' })
    .mockResolvedValue({
      success: true,
      data: [
        { id: 'folder-1', name: '春キャンペーン' },
        { id: 'folder-2', name: '初夏フェア' },
      ],
    })
  state.couponStats
    .mockResolvedValueOnce({ success: true, data: { 'coupon-pub': { receivedCount: 12, usedCount: 5 } } })
    .mockResolvedValue({ success: true, data: { 'coupon-pub': { receivedCount: 28, usedCount: 11 } } })

  const view = render(<CouponEditPage />)
  await flush()

  expect(screen.getByText(/フォルダを読み込めませんでした/)).toBeTruthy()
  expect(screen.getByText('12')).toBeTruthy()

  fireEvent.change(screen.getByLabelText('円引きの金額'), { target: { value: '2500' } })

  // 同じ店のまま権限 あり → なし → あり と往復する
  state.role = verifiedStaffRole('viewer')
  view.rerender(<CouponEditPage />)
  await flush()

  state.role = verifiedStaffRole('owner')
  view.rerender(<CouponEditPage />)
  await flush()

  // 入力中の割引金額が保持され、フォルダ一覧と統計が新世代で再取得されている
  expect((screen.getByLabelText('円引きの金額') as HTMLInputElement).value).toBe('2500')
  expect(screen.queryByText(/フォルダを読み込めませんでした/)).toBeNull()
  expect(screen.getByText('28')).toBeTruthy()

  await act(async () => {
    fireEvent.click(draftButton())
  })
  await flush()

  expect(state.assetsUpdate).toHaveBeenCalledTimes(1)
  expect(state.assetsUpdate).toHaveBeenCalledWith(
    'coupon-pub',
    expect.objectContaining({
      folderId: 'folder-1',
      payload: expect.objectContaining({
        discount: { mode: 'amount', amountYen: 2500 },
      }),
    }),
  )
})

it('フォルダ再読み込みとクーポンの再読み込み・再確認ボタンは通信中にくるくる表示になり二重取得しない', async () => {
  // 1. クーポン読込失敗 → もう一度読み込むのくるくる表示と二重取得防止
  state.search = 'id=coupon-pub'
  const pendingRetry = deferred<{ success: boolean; data: BroadcastMessageAsset[] }>()
  state.assetsList
    .mockResolvedValueOnce({ success: false, error: 'offline' })
    .mockReturnValueOnce(pendingRetry.promise)
  state.assetFoldersList.mockResolvedValueOnce({ success: false, error: 'folder offline' })

  render(<CouponEditPage />)
  await flush()

  const retryLoad = screen.getByRole('button', { name: 'もう一度読み込む' })
  await act(async () => {
    fireEvent.click(retryLoad)
    fireEvent.click(retryLoad)
  })
  const busyLoad = screen.getByRole('button', { name: '読み込んでいます' }) as HTMLButtonElement
  expect(busyLoad.getAttribute('aria-busy')).toBe('true')
  expect(busyLoad.disabled).toBe(true)
  expect(state.assetsList).toHaveBeenCalledTimes(2)

  // いったん未検出にする
  await act(async () => {
    pendingRetry.resolve({ success: true, data: [] })
  })
  await flush()
  expect(screen.getByText('このクーポンは見つかりません')).toBeTruthy()

  // 2. 未検出 → もう一度確認するのくるくる表示と二重取得防止
  const pendingMissing = deferred<{ success: boolean; data: BroadcastMessageAsset[] }>()
  state.assetsList.mockReturnValueOnce(pendingMissing.promise)
  const checkAgain = screen.getByRole('button', { name: 'もう一度確認する' })
  await act(async () => {
    fireEvent.click(checkAgain)
    fireEvent.click(checkAgain)
  })
  const busyMissing = screen.getByRole('button', { name: '確認しています…' }) as HTMLButtonElement
  expect(busyMissing.getAttribute('aria-busy')).toBe('true')
  expect(busyMissing.disabled).toBe(true)
  expect(state.assetsList).toHaveBeenCalledTimes(3)

  await act(async () => {
    pendingMissing.resolve({ success: true, data: [makeCouponAsset('account-a')] })
  })
  await flush()
  expect(screen.getByRole('heading', { name: 'クーポンを編集する' })).toBeTruthy()

  // 3. フォルダ読込失敗 → 再読み込みのくるくる表示と二重取得防止
  const pendingFolders = deferred<{ success: boolean; data: Array<{ id: string; name: string }> }>()
  state.assetFoldersList.mockReturnValueOnce(pendingFolders.promise)
  const reloadFolder = screen.getByRole('button', { name: '再読み込み' })
  const folderCallsBefore = state.assetFoldersList.mock.calls.length
  await act(async () => {
    fireEvent.click(reloadFolder)
    fireEvent.click(reloadFolder)
  })
  const busyFolders = screen.getByRole('button', { name: '読み込んでいます…' }) as HTMLButtonElement
  expect(busyFolders.getAttribute('aria-busy')).toBe('true')
  expect(busyFolders.disabled).toBe(true)
  expect(state.assetFoldersList).toHaveBeenCalledTimes(folderCallsBefore + 1)

  await act(async () => {
    pendingFolders.resolve({ success: true, data: [{ id: 'folder-1', name: '春キャンペーン' }] })
  })
  await flush()
  expect(screen.queryByText(/フォルダを読み込めませんでした/)).toBeNull()
})

it('新規クーポンの保存して公開で保存応答待ちの間に店を切り替えると、古い店の保存が成功しても公開APIを呼ばない', async () => {
  const pendingCreate = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsCreate.mockReturnValueOnce(pendingCreate.promise)

  const view = render(<><CouponEditPage /><ToastHost /></>)
  await flush()

  await act(async () => {
    fireEvent.click(primaryFooterButton())
  })
  expect(state.assetsCreate).toHaveBeenCalledTimes(1)
  expect(state.assetsPublish).not.toHaveBeenCalled()

  // 保存の応答待ちの間に A店 → B店 へ切り替える
  state.account = 'account-b'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  // 遅れて A店 の保存が成功して戻っても、公開APIは呼ばれない
  await act(async () => {
    pendingCreate.resolve({
      success: true,
      data: makeCouponAsset('account-a', { id: 'old-a', publishedVersion: 0, draftRevision: 1 }),
    })
  })
  await flush()

  expect(state.assetsPublish).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'クーポンを公開しました' })).toBeNull()
  expect(state.push).not.toHaveBeenCalled()
})

it('保存して公開の保存応答待ちに店がA→B→Aと往復したり編集対象や権限が変わった場合も、古い保存完了から公開APIを呼ばない', async () => {
  // 1. 新規クーポンの保存応答待ち中に A店 → B店 → A店 と往復
  const pendingRoundtrip = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsCreate.mockReturnValueOnce(pendingRoundtrip.promise)

  const view = render(<><CouponEditPage /><ToastHost /></>)
  await flush()

  await act(async () => {
    fireEvent.click(primaryFooterButton())
  })
  expect(state.assetsCreate).toHaveBeenCalledTimes(1)

  state.account = 'account-b'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  state.account = 'account-a'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  await act(async () => {
    pendingRoundtrip.resolve({
      success: true,
      data: makeCouponAsset('account-a', { id: 'old-roundtrip', publishedVersion: 0, draftRevision: 1 }),
    })
  })
  await flush()

  expect(state.assetsPublish).not.toHaveBeenCalled()

  // 2. 既存クーポンの公開保存（更新応答待ち）中に権限 あり → なし → あり と往復
  state.search = 'id=coupon-pub'
  const pendingPerm = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsUpdate.mockReturnValueOnce(pendingPerm.promise)
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog', { name: '変更を保存しますか？' })).getByRole('button', { name: '変更を保存する' }))
  })
  expect(state.assetsUpdate).toHaveBeenCalledTimes(1)

  state.role = verifiedStaffRole('viewer')
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  state.role = verifiedStaffRole('owner')
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  await act(async () => {
    pendingPerm.resolve({
      success: true,
      data: makeCouponAsset('account-a', { id: 'coupon-pub', publishedVersion: 2, draftRevision: 1 }),
    })
  })
  await flush()

  expect(state.assetsPublish).not.toHaveBeenCalled()

  // 3. 既存クーポンの公開保存（更新応答待ち）中に URL の id が別の対象へ変化
  const pendingRoute = deferred<{ success: boolean; data: BroadcastMessageAsset }>()
  state.assetsUpdate.mockReturnValueOnce(pendingRoute.promise)
  fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '春の1,000円引き・改' } })

  fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog', { name: '変更を保存しますか？' })).getByRole('button', { name: '変更を保存する' }))
  })
  expect(state.assetsUpdate).toHaveBeenCalledTimes(2)

  state.search = 'visual=1'
  view.rerender(<><CouponEditPage /><ToastHost /></>)
  await flush()

  await act(async () => {
    pendingRoute.resolve({
      success: true,
      data: makeCouponAsset('account-a', { id: 'coupon-pub', publishedVersion: 2, draftRevision: 1 }),
    })
  })
  await flush()

  expect(state.assetsPublish).not.toHaveBeenCalled()
})

it('クーポン読込失敗からの再読み込み中に権限があり→なし→ありと変わっても、再読み込み完了後に編集画面へ進む', async () => {
  state.search = 'id=coupon-pub'
  const pendingRetry = deferred<{ success: boolean; data: BroadcastMessageAsset[] }>()
  state.assetsList
    .mockResolvedValueOnce({ success: false, error: 'offline' })
    .mockReturnValueOnce(pendingRetry.promise)
    .mockResolvedValue({ success: true, data: [makeCouponAsset('account-a')] })

  const view = render(<CouponEditPage />)
  await flush()

  expect(screen.getByText('クーポンを読み込めませんでした')).toBeTruthy()

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  })
  expect(state.assetsList).toHaveBeenCalledTimes(2)

  // 再読み込みの通信中に権限 あり → なし → あり と往復する
  state.role = verifiedStaffRole('viewer')
  view.rerender(<CouponEditPage />)
  await flush()

  state.role = verifiedStaffRole('owner')
  view.rerender(<CouponEditPage />)
  await flush()

  // 遅らせていた再読み込みが成功して完了する
  await act(async () => {
    pendingRetry.resolve({ success: true, data: [makeCouponAsset('account-a')] })
  })
  await flush()

  expect(screen.queryByText('クーポンを読み込めませんでした')).toBeNull()
  expect(screen.getByRole('heading', { name: 'クーポンを編集する' })).toBeTruthy()
  expect((screen.getByLabelText('クーポン名') as HTMLInputElement).value).toBe('春の1,000円引き')
})

it('未検出の再確認中やフォルダ再読み込み中に権限があり→なし→ありと変わっても、ロック解除後に今の世代で取得し直して復帰する', async () => {
  // 1. 未検出 → もう一度確認する通信中に権限往復 → 完了後に今の世代で取得し直して編集画面へ進む
  state.search = 'id=coupon-pub'
  const pendingMissing = deferred<{ success: boolean; data: BroadcastMessageAsset[] }>()
  state.assetsList
    .mockResolvedValueOnce({ success: true, data: [] })
    .mockReturnValueOnce(pendingMissing.promise)
    .mockResolvedValue({ success: true, data: [makeCouponAsset('account-a')] })
  state.assetFoldersList.mockResolvedValueOnce({ success: false, error: 'folder offline' })

  const view = render(<CouponEditPage />)
  await flush()

  expect(screen.getByText('このクーポンは見つかりません')).toBeTruthy()

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確認する' }))
  })
  expect(state.assetsList).toHaveBeenCalledTimes(2)

  state.role = verifiedStaffRole('viewer')
  view.rerender(<CouponEditPage />)
  await flush()

  state.role = verifiedStaffRole('owner')
  view.rerender(<CouponEditPage />)
  await flush()

  // ロック中は二重取得しない
  expect(state.assetsList).toHaveBeenCalledTimes(2)

  await act(async () => {
    pendingMissing.resolve({ success: true, data: [makeCouponAsset('account-a')] })
  })
  await flush()

  // ロック解除後に今の世代で取得し直され、編集画面へ進む
  expect(state.assetsList).toHaveBeenCalledTimes(3)
  expect(screen.queryByText('このクーポンは見つかりません')).toBeNull()
  expect(screen.getByRole('heading', { name: 'クーポンを編集する' })).toBeTruthy()

  // 2. フォルダ読込失敗 → 再読み込み通信中に権限往復 → 完了後に今の世代でフォルダを再取得して失敗帯が消える
  expect(screen.getByText(/フォルダを読み込めませんでした/)).toBeTruthy()
  const pendingFolder = deferred<{ success: boolean; data: Array<{ id: string; name: string }> }>()
  state.assetFoldersList
    .mockReturnValueOnce(pendingFolder.promise)
    .mockResolvedValue({ success: true, data: [{ id: 'folder-1', name: '春キャンペーン' }] })

  const folderCallsBefore = state.assetFoldersList.mock.calls.length
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }))
  })
  expect(state.assetFoldersList).toHaveBeenCalledTimes(folderCallsBefore + 1)

  state.role = verifiedStaffRole('viewer')
  view.rerender(<CouponEditPage />)
  await flush()

  state.role = verifiedStaffRole('owner')
  view.rerender(<CouponEditPage />)
  await flush()

  // ロック中は二重取得しない
  expect(state.assetFoldersList).toHaveBeenCalledTimes(folderCallsBefore + 1)

  await act(async () => {
    pendingFolder.resolve({ success: true, data: [{ id: 'folder-1', name: '春キャンペーン' }] })
  })
  await flush()

  // ロック解除後に今の世代で再取得され、失敗帯が消える
  expect(state.assetFoldersList).toHaveBeenCalledTimes(folderCallsBefore + 2)
  expect(screen.queryByText(/フォルダを読み込めませんでした/)).toBeNull()
})

describe('下書きは名前だけで保存し、公開するときに足りない欄を示す', () => {
  const invalidTexts = () => [...document.querySelectorAll('[aria-invalid="true"]')].map((node) => node.getAttribute('aria-label') ?? node.id)
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent?.trim())

  it('名前だけ入れて下書きを保存すると、空の期間・特典のまま保存し、足りない欄を赤くしない', async () => {
    state.search = ''
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '春の来店お礼' } })
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    expect(state.assetsCreate).toHaveBeenCalledTimes(1)
    expect(state.assetsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: '春の来店お礼',
      payload: expect.objectContaining({ title: '春の来店お礼', startsAt: '', endsAt: '' }),
    }))
    expect(alerts()).not.toContain('開始を入力してください')
    expect(alerts()).not.toContain('終了を入力してください')
  })

  it('割引前だけに0を入れ割引後が空のまま下書きを保存すると、送らずに割引の欄を示す', async () => {
    state.search = ''
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '春の来店お礼' } })
    fireEvent.click(screen.getByRole('radio', { name: '割引前と割引後の値段' }))
    fireEvent.change(screen.getByLabelText('割引前の金額'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    expect(state.assetsCreate).not.toHaveBeenCalled()
    expect(alerts().some((text) => text?.includes('割引前より低い割引後の金額'))).toBe(true)
  })

  it('名前も空なら下書きでも保存せず、クーポン名の欄だけを示す', async () => {
    state.search = ''
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    expect(state.assetsCreate).not.toHaveBeenCalled()
    expect(alerts()).toContain('クーポン名を入力してください')
    expect(alerts()).not.toContain('開始を入力してください')
  })

  it('名前だけの下書きのあと保存して公開を押すと、送らずに期間・特典の欄を1つずつ示す', async () => {
    state.search = ''
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '春の来店お礼' } })
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    state.assetsCreate.mockClear()
    await act(async () => { fireEvent.click(primaryFooterButton()) })
    await flush()
    expect(state.assetsCreate).not.toHaveBeenCalled()
    expect(state.assetsUpdate).not.toHaveBeenCalled()
    expect(state.assetsPublish).not.toHaveBeenCalled()
    expect(alerts()).toEqual(expect.arrayContaining(['開始を入力してください', '終了を入力してください']))
    expect(invalidTexts().length).toBeGreaterThanOrEqual(3)
  })

  it('ほかが埋まっていて使うときの説明だけ空なら、下書きは保存でき、公開は送らずにその欄を示す', async () => {
    // 見本の入力（名前・割引・期間が埋まった形）から、利用ガイドだけを空にする。
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    fireEvent.change(screen.getByLabelText(/使うときの説明/), { target: { value: '' } })
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    expect(state.assetsCreate).toHaveBeenCalledTimes(1)
    state.assetsCreate.mockClear()
    await act(async () => { fireEvent.click(primaryFooterButton()) })
    await flush()
    expect(state.assetsCreate).not.toHaveBeenCalled()
    expect(state.assetsPublish).not.toHaveBeenCalled()
    expect(alerts()).toContain('利用ガイドを入力してください')
  })

  it('表示するコードだけ空のまま下書きを保存したあと保存して公開を押すと、送らずにコードの欄を示す', async () => {
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: '表示する' }))
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    expect(state.assetsCreate).toHaveBeenCalledTimes(1)
    state.assetsCreate.mockClear()
    await act(async () => { fireEvent.click(primaryFooterButton()) })
    await flush()
    expect(state.assetsCreate).not.toHaveBeenCalled()
    expect(state.assetsPublish).not.toHaveBeenCalled()
    expect(alerts()).toContain('クーポンコードは改行なしの100文字以内で入力してください')
  })

  it('打った値の形が違うときは、下書きでも保存しない', async () => {
    state.search = ''
    render(<><CouponEditPage /><ToastHost /></>)
    await flush()
    fireEvent.change(screen.getByLabelText('クーポン名'), { target: { value: '春の来店お礼' } })
    fireEvent.click(screen.getByRole('radio', { name: '円引き' }))
    fireEvent.change(screen.getByLabelText('円引きの金額'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(draftButton()) })
    await flush()
    expect(state.assetsCreate).not.toHaveBeenCalled()
    expect(alerts()).toContain('円引きは1〜9,999,999円の整数で入力してください')
  })
})
