// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type {
  ReadableSalonChartListItem,
  RestrictedSalonChartListItem,
  SalonChartAttachedPhoto,
  SalonChartDetail,
  SalonChartNote,
  SalonChartOverview,
  SalonChartPermissions,
} from '@/lib/api/salon-charts'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { findSiblingZeroGaps } from './salon-chart-geometry.test-support'
import SalonChartTab from './salon-chart-tab'
import FriendDetailV8 from './detail'

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  get: vi.fn(),
  saveNote: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  uploadPhoto: vi.fn(),
  fetchPhotoBlob: vi.fn(),
  style: { current: 'salon' as string },
  styleStatus: { current: 'ready' as 'idle' | 'loading' | 'ready' | 'error' },
  role: { current: 'owner' as string | null },
  accountId: { current: 'acc-salon' as string | null },
  searchParams: { current: new URLSearchParams('id=friend-1') },
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('@/lib/api/salon-charts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/salon-charts')>()
  return {
    ...actual,
    salonChartsApi: {
      overview: mocks.overview,
      get: mocks.get,
      saveNote: mocks.saveNote,
      create: mocks.create,
      update: mocks.update,
      archive: mocks.archive,
      uploadPhoto: mocks.uploadPhoto,
      fetchPhotoBlob: mocks.fetchPhotoBlob,
    },
  }
})

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({
    data: mocks.styleStatus.current === 'ready' ? { style: mocks.style.current } : null,
    error: mocks.styleStatus.current === 'error' ? new Error('style error') : null,
    reload: vi.fn(),
    stale: false,
    status: mocks.styleStatus.current,
  }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    useStaffRole: () => mocks.role.current,
  }
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: mocks.accountId.current,
    selectedAccount: mocks.accountId.current
      ? { id: mocks.accountId.current, name: '表参道サロン' }
      : null,
    accounts: [],
    loading: false,
  }),
}))

vi.mock('next/link', () => ({
  default: ({ children, ...rest }: React.ComponentProps<'a'>) => <a {...rest}>{children}</a>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => mocks.searchParams.current,
  usePathname: () => '/friends/detail',
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ enabled: () => true }),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: {
        ...actual.api.friends,
        store: async () => ({
          success: true,
          data: { lineAccountId: mocks.accountId.current, displayName: '表参道サロン' },
        }),
        get: async () => ({
          success: true,
          data: {
            id: 'friend-1',
            displayName: '松本 彩香',
            lineUserId: 'U-1',
            pictureUrl: null,
            status: 'active',
            supportStatus: 'open',
            assignedOperatorId: null,
            supportMemo: '',
            tags: [],
            createdAt: '2026-01-10T00:00:00Z',
            updatedAt: '2026-12-24T00:00:00Z',
          },
        }),
        upcoming: async () => ({
          success: true,
          data: {
            nextBooking: null,
            nextBookingError: false,
            nextAutoDelivery: null,
            nextAutoDeliveryError: false,
          },
        }),
        mileage: async () => ({
          success: true,
          data: {
            summary: { programId: 'p', programName: 'p', available: 0, pending: 0, lifetimeEarned: 0, spent: 0 },
            history: [],
            insights: { accountCount: 1 },
            connections: [],
          },
        }),
        richMenu: async () => ({ success: true, data: null }),
        formSubmissions: async () => ({ success: true, data: { items: [], total: 0, nextCursor: null } }),
      },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: mocks.role.current } }) },
    },
  }
})

function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makePermissions(overrides: Partial<SalonChartPermissions> = {}): SalonChartPermissions {
  return {
    readOnly: false,
    canCreate: true,
    canEditNote: true,
    canBypassAssignedRestriction: true,
    canManageRestrictedStaffAssignment: true,
    canArchive: true,
    myStaffIds: ['staff-sato'],
    ...overrides,
  }
}

function makeNote(overrides: Partial<SalonChartNote> = {}): SalonChartNote {
  return {
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    accountName: '表参道サロン',
    cautionNote: 'ジアミン系の薬剤でしみやすい。保護オイルを塗布してから始める。',
    isAttention: true,
    lockVersion: 2,
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    canEdit: true,
    updatedByStaffId: 'staff-sato',
    updatedByStaffName: '佐藤 美咲',
    createdAt: '2026-10-01T10:00:00Z',
    updatedAt: '2026-12-20T10:00:00Z',
    ...overrides,
  }
}

function makePhoto(overrides: Partial<SalonChartAttachedPhoto> = {}): SalonChartAttachedPhoto {
  return {
    id: 'photo-1',
    filename: 'finish-back.jpg',
    caption: '仕上がり（後ろ）',
    mimeType: 'image/jpeg',
    sizeBytes: 124_000,
    sortOrder: 0,
    scanStatus: 'clean',
    contentPath: '/api/salon-chart-photos/photo-1/content',
    createdAt: '2026-12-24T11:30:00Z',
    ...overrides,
  }
}

function makeDetail(overrides: Partial<SalonChartDetail> = {}): SalonChartDetail {
  return {
    id: 'chart-1',
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    accountName: '表参道サロン',
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    bookingId: 'bk-10248',
    bookingSummary: null,
    staffId: 'staff-sato',
    staffName: '佐藤 美咲',
    staffIsRetired: false,
    visitDate: '2026-12-24',
    visitTimeLabel: '11:00〜12:30',
    menuSummary: 'カット＋カラー＋保湿トリートメント',
    visibilityScope: 'all_staff',
    treatmentSummary: '根元2cmをリタッチし、毛先は透明感のあるベージュで整えました。',
    formulaNote: '根元 7-NB : 8-MT = 2:1（OX 4.5%）18分放置',
    nextProposal: '次回は1.5か月後に根元のリタッチをご案内する。',
    cautionNote: '右耳うしろがしみやすいので保護オイルを厚めに塗る。',
    photos: [makePhoto()],
    lockVersion: 3,
    canEdit: true,
    canArchive: true,
    createdByStaffId: 'staff-sato',
    updatedByStaffId: 'staff-sato',
    createdAt: '2026-12-24T12:40:00Z',
    updatedAt: '2026-12-24T12:45:00Z',
    ...overrides,
  }
}

function makeReadableItem(overrides: Partial<ReadableSalonChartListItem> = {}): ReadableSalonChartListItem {
  return {
    id: 'chart-1',
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    visitDate: '2026-12-24',
    visitTimeLabel: '11:00〜12:30',
    staffId: 'staff-sato',
    staffName: '佐藤 美咲',
    bookingId: 'bk-10248',
    menuSummary: 'カット＋カラー＋保湿トリートメント',
    treatmentPreview: '根元2cmをリタッチし、毛先は透明感のあるベージュで整えました。',
    visibilityScope: 'all_staff',
    photoCount: 1,
    hasCautionNote: true,
    restricted: false,
    canEdit: true,
    canArchive: true,
    lockVersion: 3,
    createdAt: '2026-12-24T12:40:00Z',
    updatedAt: '2026-12-24T12:45:00Z',
    ...overrides,
  }
}

function makeRestrictedItem(overrides: Partial<RestrictedSalonChartListItem> = {}): RestrictedSalonChartListItem {
  return {
    id: 'chart-secret',
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    visitDate: '2026-11-16',
    visitTimeLabel: null,
    staffId: 'staff-tanaka',
    staffName: '田中 健太',
    bookingId: null,
    menuSummary: null,
    treatmentPreview: null,
    visibilityScope: 'assigned_and_managers',
    photoCount: null,
    hasCautionNote: null,
    restricted: true,
    canEdit: false,
    canArchive: false,
    lockVersion: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  }
}

function makeOverview(overrides: Partial<SalonChartOverview> = {}): SalonChartOverview {
  const selectedChart = overrides.selectedChart !== undefined ? overrides.selectedChart : makeDetail()
  const items = overrides.items ?? (selectedChart ? [makeReadableItem({ id: selectedChart.id })] : [])
  return {
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    accountName: '表参道サロン',
    hasAnyContent: true,
    note: makeNote(),
    previousNotes: [],
    items,
    selectedChart,
    requestedBooking: null,
    restricted: false,
    selection: {
      status: selectedChart ? 'selected' : 'empty',
      chartId: selectedChart?.id ?? null,
      bookingId: null,
      message: null,
    },
    staffOptions: [
      { id: 'staff-sato', displayName: '佐藤 美咲', isSelf: true },
      { id: 'staff-tanaka', displayName: '田中 健太', isSelf: false },
    ],
    permissions: makePermissions(),
    paging: {
      limit: 20,
      hasMore: false,
      nextCursor: null,
    },
    ...overrides,
  }
}

let createdObjectUrls: string[] = []
let revokedObjectUrls: string[] = []
let blobCounter = 0

beforeEach(() => {
  vi.resetAllMocks()
  clearToastsForTest()
  createdObjectUrls = []
  revokedObjectUrls = []
  blobCounter = 0
  mocks.style.current = 'salon'
  mocks.styleStatus.current = 'ready'
  mocks.role.current = 'owner'
  mocks.accountId.current = 'acc-salon'
  mocks.searchParams.current = new URLSearchParams('id=friend-1')

  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    blobCounter += 1
    const url = `blob:salon-test-${blobCounter}`
    createdObjectUrls.push(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revokedObjectUrls.push(url)
  })

  mocks.replace.mockImplementation((url: string) => { mocks.searchParams.current = new URLSearchParams(url.split('?')[1] ?? '') })
  mocks.fetchPhotoBlob.mockResolvedValue(new Blob(['img-bytes'], { type: 'image/jpeg' }))
  mocks.overview.mockResolvedValue({ success: true, data: makeOverview() })
})

afterEach(() => {
  cleanup()
  clearToastsForTest()
  vi.restoreAllMocks()
})

describe('サロンのカルテ：友だち詳細の「カルテ」タブ', () => {
  it('初期読み込み失敗時はエラーと再試行を出し、「もう一度読み込む」で復帰する', async () => {
    mocks.overview
      .mockRejectedValueOnce(new ApiError(503, 'Service Unavailable'))
      .mockResolvedValueOnce({ success: true, data: makeOverview() })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )

    expect(await screen.findByText('カルテを読み込めませんでした')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))

    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()
    expect(mocks.overview).toHaveBeenCalledTimes(2)
  })

  it('0件でも今の店の注意が未登録（null）のとき、前の店の要注意メモを畳まず常時表示する', async () => {
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({
        note: null,
        previousNotes: [
          makeNote({
            lineAccountId: 'acc-prev',
            accountName: '銀座旧店',
            isFromPreviousStore: true,
            previousStoreName: '銀座旧店',
            previousStoreLabel: '前の店：銀座旧店',
            isAttention: true,
            canEdit: false,
            cautionNote: 'ブリーチ剤で頭皮が赤くなりやすいためゼロテク必須。',
          }),
        ],
        items: [],
        selectedChart: null,
        selection: { status: 'empty', chartId: null, bookingId: null, message: null },
      }),
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )

    expect(await screen.findByText('まだカルテがありません')).toBeTruthy()
    expect(screen.getByText('まだ登録されていません')).toBeTruthy()
    // 畳まず最初から見えていること、色だけでなく「要注意」「前の店：銀座旧店」「閲覧のみ」が文字で出ること
    expect(screen.getByText('前の店：銀座旧店')).toBeTruthy()
    expect(screen.getByText('要注意')).toBeTruthy()
    expect(screen.getByText('閲覧のみ')).toBeTruthy()
    expect(screen.getByText('ブリーチ剤で頭皮が赤くなりやすいためゼロテク必須。')).toBeTruthy()
  })

  it('サロン店舗では常に「カルテ」タブを出し、非サロン店舗では保存済みカルテがある友だちだけに出す', async () => {
    mocks.style.current = 'standard'
    mocks.overview.mockResolvedValueOnce({
      success: true,
      data: makeOverview({
        hasAnyContent: false,
        note: null,
        items: [],
        selectedChart: null,
        selection: { status: 'empty', chartId: null, bookingId: null, message: null },
      }),
    })

    const first = render(<FriendDetailV8 />)
    await screen.findByText('松本 彩香')
    await waitFor(() => expect(mocks.overview).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('tab', { name: /カルテ/ })).toBeNull()
    first.unmount()

    mocks.overview.mockResolvedValueOnce({
      success: true,
      data: makeOverview({
        hasAnyContent: true,
      }),
    })
    const second = render(<FriendDetailV8 />)
    expect(await screen.findByRole('tab', { name: /カルテ/ })).toBeTruthy()
    second.unmount()

    mocks.style.current = 'salon'
    render(<FriendDetailV8 />)
    expect(await screen.findByRole('tab', { name: /カルテ/ })).toBeTruthy()
  })

  it('FriendDetailV8 で ?tab=charts を直接開いたとき、再描画ループを起こさず1回の取得で本文と件数バッジを表示する', async () => {
    mocks.style.current = 'salon'
    mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview(),
    })

    render(<FriendDetailV8 />)

    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /カルテ/ }).textContent).toContain('1')
    expect(mocks.overview).toHaveBeenCalledTimes(1)
  })

  it('20件超の nextCursor 読み込みで重複IDを重ねず、更新後は cursor 無しの1ページ目から取り直す', async () => {
    const firstDetail = makeDetail({ id: 'chart-1', menuSummary: '1回目のメニュー' })
    mocks.overview
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          selectedChart: firstDetail,
          items: [
            makeReadableItem({ id: 'chart-1', visitDate: '2026-12-24', menuSummary: '1回目のメニュー' }),
            makeReadableItem({ id: 'chart-2', visitDate: '2026-11-20', menuSummary: '2回目のメニュー' }),
          ],
          paging: { limit: 2, hasMore: true, nextCursor: 'cursor-page-2' },
        }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          selectedChart: null,
          selection: { status: 'page_only', chartId: null, bookingId: null, message: null },
          items: [
            // 来店日変更で次ページに同じ chart-2 が再び現れたケース
            makeReadableItem({ id: 'chart-2', visitDate: '2026-11-20', menuSummary: '2回目のメニュー' }),
            makeReadableItem({ id: 'chart-3', visitDate: '2026-10-15', menuSummary: '3回目のメニュー' }),
          ],
          paging: { limit: 2, hasMore: false, nextCursor: null },
        }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          selectedChart: makeDetail({ id: 'chart-1', menuSummary: '更新後のメニュー', lockVersion: 4 }),
          items: [
            makeReadableItem({ id: 'chart-1', visitDate: '2026-12-24', menuSummary: '更新後のメニュー', lockVersion: 4 }),
            makeReadableItem({ id: 'chart-2', visitDate: '2026-11-20', menuSummary: '2回目のメニュー' }),
          ],
          paging: { limit: 2, hasMore: true, nextCursor: 'cursor-fresh' },
        }),
      })

    mocks.update.mockResolvedValueOnce({
      success: true,
      data: { chart: makeDetail({ id: 'chart-1', menuSummary: '更新後のメニュー', lockVersion: 4 }) },
    })

    render(
      <>
        <ToastHost />
        <SalonChartTab
          friendId="friend-1"
          accountId="acc-salon"
          initialChartId={null}
          initialBookingId={null}
        />
      </>,
    )

    expect(await screen.findByDisplayValue('1回目のメニュー')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }))

    expect(await screen.findByText('3回目のメニュー')).toBeTruthy()
    expect(mocks.overview).toHaveBeenNthCalledWith(
      2,
      'friend-1',
      expect.objectContaining({ cursor: 'cursor-page-2', limit: 20 }),
    )
    // chart-2 が重複して2枚にならないこと
    const list = screen.getByRole('list', { name: '来店カルテの履歴' })
    expect(within(list).getAllByText('2回目のメニュー')).toHaveLength(1)
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)

    // メニューを編集して保存すると cursor を付けずに1ページ目を取り直す
    fireEvent.change(screen.getByDisplayValue('1回目のメニュー'), {
      target: { value: '更新後のメニュー' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))

    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(mocks.overview).toHaveBeenCalledTimes(3))
    const thirdCallParams = mocks.overview.mock.calls[2]?.[1] as { cursor?: string | null; chartId?: string | null }
    expect(thirdCallParams?.cursor).toBeUndefined()
    expect(thirdCallParams?.chartId).toBe('chart-1')
  })

  it('権限外の限定記録（assigned_and_managers）は一覧で本文・写真を伏せ、右欄に制限案内だけを出す', async () => {
    mocks.role.current = 'operator'
    const secretItem = makeRestrictedItem({
      id: 'chart-secret',
      visitDate: '2026-11-16',
      staffName: '田中 健太',
    })
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({
        permissions: makePermissions({
          canBypassAssignedRestriction: false,
          canManageRestrictedStaffAssignment: false,
          canArchive: false,
        }),
        items: [makeReadableItem(), secretItem],
      }),
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()

    const list = screen.getByRole('list', { name: '来店カルテの履歴' })
    expect(within(list).getByText('担当 田中 健太')).toBeTruthy()
    // 権限外項目を選択すると API へ余計な詳細取得を投げず制限案内のみを右欄に出し、入力欄や写真は一切出ない
    fireEvent.click(
      within(list).getByRole('button', { name: /2026年11月16日.*担当・管理者のみ/ }),
    )

    expect(
      await screen.findByText('この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます'),
    ).toBeTruthy()
    expect(screen.queryByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeNull()
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it('閲覧のみ（readOnly）＋担当本人は自分の限定記録と写真を閲覧でき、変更ボタンは隠さず灰色ロック＋理由吹き出しになる', async () => {
    mocks.role.current = 'viewer'
    const ownRestrictedChart = makeDetail({
      id: 'chart-own-restricted',
      visibilityScope: 'assigned_and_managers',
      staffId: 'staff-sato',
      staffName: '佐藤 美咲',
      treatmentSummary: '担当本人のみ確認できる頭皮ケア記録',
      canEdit: false,
      canArchive: false,
    })

    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({
        selectedChart: ownRestrictedChart,
        items: [
          makeReadableItem({
            id: 'chart-own-restricted',
            visibilityScope: 'assigned_and_managers',
            canEdit: false,
            canArchive: false,
          }),
        ],
        permissions: makePermissions({
          readOnly: true,
          canCreate: false,
          canEditNote: false,
          canBypassAssignedRestriction: false,
          canManageRestrictedStaffAssignment: false,
          canArchive: false,
          myStaffIds: ['staff-sato'],
        }),
      }),
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )

    // 担当本人なので限定記録の本文が読める
    expect(await screen.findByDisplayValue('担当本人のみ確認できる頭皮ケア記録')).toBeTruthy()

    // 変更系ボタンは隠さず aria-disabled="true" + data-permission-locked で残り、フォーカス／ポインターで理由の吹き出しが出る
    const editNoteBtn = screen.getByRole('button', { name: '編集する' })
    const addVisitBtn = screen.getByRole('button', { name: '来店を追加' })
    const saveChartBtn = screen.getByRole('button', { name: 'カルテを保存する' })
    const removePhotoBtn = screen.getByRole('button', { name: '外す' })
    const archiveBtn = screen.getByRole('button', { name: 'このカルテを保管する' })

    for (const btn of [editNoteBtn, addVisitBtn, saveChartBtn, removePhotoBtn, archiveBtn]) {
      expect(btn.getAttribute('aria-disabled')).toBe('true')
      expect(btn.hasAttribute('data-permission-locked')).toBe(true)
    }

    fireEvent.focus(saveChartBtn)
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).toContain('閲覧のみのため変更できません')
    fireEvent.blur(saveChartBtn)

    // 押しても保存や保管は一切呼ばれない
    fireEvent.click(saveChartBtn)
    fireEvent.click(archiveBtn)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.archive).not.toHaveBeenCalled()

    // 写真の拡大表示窓も開ける
    const enlargeBtn = await screen.findByRole('button', { name: '「仕上がり（後ろ）」を拡大表示' })
    fireEvent.click(enlargeBtn)
    expect(await screen.findByRole('dialog', { name: '仕上がり（後ろ）' })).toBeTruthy()
  })

  it('前の店のカルテは「前の店：店名」バッジつきで閲覧のみになり、管理者は確認窓から誤記保管できる', async () => {
    const prevStoreChart = makeDetail({
      id: 'chart-prev',
      lineAccountId: 'acc-prev',
      accountName: '渋谷旧店',
      isFromPreviousStore: true,
      previousStoreName: '渋谷旧店',
      previousStoreLabel: '前の店：渋谷旧店',
      canEdit: false,
      canArchive: true,
      treatmentSummary: '渋谷旧店での縮毛矯正の記録',
      photos: [],
    })

    mocks.overview
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          selectedChart: prevStoreChart,
          items: [
            makeReadableItem({
              id: 'chart-prev',
              lineAccountId: 'acc-prev',
              isFromPreviousStore: true,
              previousStoreName: '渋谷旧店',
              previousStoreLabel: '前の店：渋谷旧店',
              canEdit: false,
              canArchive: true,
              photoCount: 0,
            }),
          ],
        }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          selectedChart: null,
          items: [],
          selection: { status: 'empty', chartId: null, bookingId: null, message: null },
        }),
      })

    mocks.archive.mockResolvedValueOnce({
      success: true,
      data: { chartId: 'chart-prev', lifecycleStatus: 'archived', replayed: false },
    })

    render(
      <>
        <ToastHost />
        <SalonChartTab
          friendId="friend-1"
          accountId="acc-salon"
          initialChartId={null}
          initialBookingId={null}
        />
      </>,
    )

    expect(await screen.findByDisplayValue('渋谷旧店での縮毛矯正の記録')).toBeTruthy()
    expect(screen.getAllByText('前の店：渋谷旧店').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByRole('button', { name: 'カルテを保存する' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'このカルテを保管する' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '保管する' }))

    await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith('friend-1', 'chart-prev', 3, { accountId: 'acc-salon' }))
    expect(await screen.findByText('まだカルテがありません')).toBeTruthy()
  })

  it('新規作成の失敗時は文字と写真を保ち同じ Idempotency-Key で再送し、連打を防ぎ、次の新規作成では新しい鍵を使う', async () => {
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({
        items: [],
        selectedChart: null,
        selection: { status: 'empty', chartId: null, bookingId: null, message: null },
      }),
    })
    mocks.uploadPhoto.mockResolvedValueOnce({
      success: true,
      data: {
        photo: {
          id: 'photo-new-1',
          friendId: 'friend-1',
          lineAccountId: 'acc-salon',
          filename: 'after.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 50_000,
          width: 800,
          height: 600,
          scanStatus: 'clean',
          contentPath: '/api/salon-chart-photos/photo-new-1/content',
          createdAt: '2026-12-31T01:00:00Z',
        },
        scanStatus: 'clean',
      },
    })

    const secondAttempt = defer<{ success: true; data: { chart: SalonChartDetail; replayed: boolean } }>()
    mocks.create
      .mockRejectedValueOnce(new ApiError(503, 'Temporary error'))
      .mockImplementationOnce(() => secondAttempt.promise)
      .mockResolvedValueOnce({
        success: true,
        data: { chart: makeDetail({ id: 'chart-created-2', treatmentSummary: '2件目の新規カルテ' }), replayed: false },
      })

    render(
      <>
        <ToastHost />
        <SalonChartTab
          friendId="friend-1"
          accountId="acc-salon"
          initialChartId={null}
          initialBookingId={null}
        />
      </>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '来店カルテを作る' }))

    const fileInput = screen.getByLabelText('写真を追加（ファイル）')
    const validFile = new File(['jpeg-binary'], 'after.jpg', { type: 'image/jpeg' })
    fireEvent.change(fileInput, { target: { files: [validFile] } })
    await waitFor(() => expect(mocks.uploadPhoto).toHaveBeenCalledTimes(1))

    const treatmentBox = screen.getByPlaceholderText('施術した内容や仕上がりのポイントを入力してください')
    fireEvent.change(treatmentBox, { target: { value: '新規の施術メモ（消えないこと）' } })

    // 1回目：503 失敗 → 成功トーストは出ず、文字も写真もそのまま残る
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    const firstKey = mocks.create.mock.calls[0]?.[2] as string
    expect(firstKey).toBeTruthy()
    expect(screen.queryByText('カルテを保存しました')).toBeNull()
    expect(screen.getByDisplayValue('新規の施術メモ（消えないこと）')).toBeTruthy()
    expect(screen.getByPlaceholderText('説明（例：仕上がり・後ろ姿）')).toBeTruthy()

    // 2回目：再送中に連打しても二重送信せず、1回目と全く同じ Idempotency-Key で送る
    const saveBtn = screen.getByRole('button', { name: 'カルテを保存する' })
    fireEvent.click(saveBtn)
    fireEvent.click(saveBtn)
    expect(mocks.create).toHaveBeenCalledTimes(2)
    const retryKey = mocks.create.mock.calls[1]?.[2] as string
    expect(retryKey).toBe(firstKey)

    await act(async () => {
      secondAttempt.resolve({
        success: true,
        data: { chart: makeDetail({ id: 'chart-created-1', treatmentSummary: '新規の施術メモ（消えないこと）' }), replayed: false },
      })
    })
    await waitFor(() => expect(screen.getByText('カルテを保存しました')).toBeTruthy())

    // 続けて次の新規カルテを作るときは新しい Idempotency-Key が発行される
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    fireEvent.change(screen.getByPlaceholderText('施術した内容や仕上がりのポイントを入力してください'), {
      target: { value: '2件目の新規カルテ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(3))
    const nextDraftKey = mocks.create.mock.calls[2]?.[2] as string
    expect(nextDraftKey).not.toBe(firstKey)
  })

  it('HEIC と 10MB超を送信前に日本語で拒否し、検査中・隔離・読込失敗の写真があっても文字の閲覧を妨げない', async () => {
    const chartWithMixedPhotos = makeDetail({
      photos: [
        makePhoto({ id: 'p-pending', filename: 'scan.jpg', caption: '検査中の写真', scanStatus: 'pending' }),
        makePhoto({ id: 'p-quarantined', filename: 'bad.jpg', caption: '隔離された写真', scanStatus: 'quarantined' }),
        makePhoto({ id: 'p-error', filename: 'broken.jpg', caption: '通信失敗の写真', scanStatus: 'clean' }),
      ],
    })
    mocks.fetchPhotoBlob.mockRejectedValueOnce(new ApiError(503, 'Blob error'))
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({ selectedChart: chartWithMixedPhotos }),
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )

    // 写真が検査中・隔離・取得失敗でもカルテ本文は問題なく読める
    expect(await screen.findByDisplayValue('根元2cmをリタッチし、毛先は透明感のあるベージュで整えました。')).toBeTruthy()
    expect(screen.getByText('検査中')).toBeTruthy()
    expect(screen.getByText('安全を確認できませんでした')).toBeTruthy()
    expect(await screen.findByText('読み込めませんでした')).toBeTruthy()
    expect(screen.getByRole('button', { name: '再試行' })).toBeTruthy()

    // HEIC ファイルは uploadPhoto を1度も呼ばずに拒否する
    const fileInput = screen.getByLabelText('写真を追加（ファイル）')
    const heicFile = new File(['heic-bytes'], 'IMG_0012.HEIC', { type: 'image/heic' })
    fireEvent.change(fileInput, { target: { files: [heicFile] } })
    expect(mocks.uploadPhoto).not.toHaveBeenCalled()
    expect((await screen.findAllByText('JPEG・PNG・WebPの画像を選んでください')).length).toBeGreaterThan(0)

    // 10MB 超の JPEG も uploadPhoto を呼ばずに拒否する
    const hugeFile = new File(['x'], 'large.jpg', { type: 'image/jpeg' })
    Object.defineProperty(hugeFile, 'size', { value: 11 * 1024 * 1024 })
    fireEvent.change(fileInput, { target: { files: [hugeFile] } })
    expect(mocks.uploadPhoto).not.toHaveBeenCalled()
    expect((await screen.findAllByText('画像が大きすぎます（11MB）')).length).toBeGreaterThan(0)
  })

  it('友だち・店舗を切り替えたとき遅れて届いた古い応答を捨て、前の写真の Object URL を必ず解放する', async () => {
    const delayedFriendA = defer<{ success: true; data: SalonChartOverview }>()
    mocks.overview
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          friendId: 'friend-1',
          selectedChart: makeDetail({
            id: 'chart-a1',
            friendId: 'friend-1',
            menuSummary: '友だちAの最初のメニュー',
            photos: [makePhoto({ id: 'photo-a1' })],
          }),
        }),
      })
      .mockImplementationOnce(() => delayedFriendA.promise)
      .mockResolvedValueOnce({
        success: true,
        data: makeOverview({
          friendId: 'friend-2',
          lineAccountId: 'acc-salon-3',
          selectedChart: makeDetail({
            id: 'chart-b1',
            friendId: 'friend-2',
            lineAccountId: 'acc-salon-3',
            menuSummary: '友だちBのメニュー',
            photos: [makePhoto({ id: 'photo-b1' })],
          }),
          items: [makeReadableItem({ id: 'chart-b1', friendId: 'friend-2', menuSummary: '友だちBのメニュー' })],
        }),
      })

    const view = render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    expect(await screen.findByDisplayValue('友だちAの最初のメニュー')).toBeTruthy()
    await waitFor(() => expect(createdObjectUrls).toHaveLength(1))
    const firstPhotoUrl = createdObjectUrls[0]!

    // 切替1回目（応答が遅延中の状態）：切り替えと同時に友だちAの Object URL が解放され、文字も残らない
    view.rerender(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon-2"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    await waitFor(() => expect(revokedObjectUrls).toContain(firstPhotoUrl))
    expect(screen.queryByDisplayValue('友だちAの最初のメニュー')).toBeNull()

    // 切替2回目（友だちB・acc-salon-3へ切り替え）
    view.rerender(
      <SalonChartTab
        friendId="friend-2"
        accountId="acc-salon-3"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    expect(await screen.findByDisplayValue('友だちBのメニュー')).toBeTruthy()

    // 遅れて届いた古い応答が解決しても、友だちBの画面へは一切混ざらない
    await act(async () => {
      delayedFriendA.resolve({
        success: true,
        data: makeOverview({
          friendId: 'friend-1',
          selectedChart: makeDetail({ id: 'chart-a-stale', menuSummary: '遅れて届いた友だちAのメニュー' }),
        }),
      })
    })
    expect(screen.queryByDisplayValue('遅れて届いた友だちAのメニュー')).toBeNull()
    expect(screen.getByDisplayValue('友だちBのメニュー')).toBeTruthy()
  })

  it('409 版競合と編集中 403 限定変更（chart_restricted）でも入力下書きを消さず比較・コピーを出せる', async () => {
    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()

    const treatmentInput = screen.getByDisplayValue(
      '根元2cmをリタッチし、毛先は透明感のあるベージュで整えました。',
    )
    fireEvent.change(treatmentInput, {
      target: { value: '自分の手元で書き足した大切な施術メモ' },
    })

    // 1. 409 版競合
    mocks.update.mockRejectedValueOnce(
      new ApiError(409, '他のスタッフが先に更新しました', 'version_conflict', {
        currentChart: makeDetail({
          lockVersion: 4,
          treatmentSummary: '他のスタッフが保存した最新の施術メモ',
          updatedAt: '2026-12-24T13:10:00Z',
        }),
        updatedAt: '2026-12-24T13:10:00Z',
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    expect(await screen.findByRole('button', { name: '違いを比べる' })).toBeTruthy()
    // 自分の下書きが消えていないこと
    expect(screen.getByDisplayValue('自分の手元で書き足した大切な施術メモ')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '違いを比べる' }))
    expect(await screen.findByText(/他のスタッフが保存した最新の施術メモ/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))

    // 2. 編集中に他者が閲覧範囲を限定に変えて 403 chart_restricted が返った場合
    mocks.update.mockRejectedValueOnce(
      new ApiError(403, '担当スタッフと管理者のみ閲覧できます', 'chart_restricted'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))

    expect(
      await screen.findByText('このカルテは担当スタッフとオーナー・管理者のみに変更されました'),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: '下書きをコピーする' })).toBeTruthy()
    expect(screen.getByDisplayValue('自分の手元で書き足した大切な施術メモ')).toBeTruthy()
  })

  it('未保存の変更があるときに別カルテや新規追加へ移ろうとすると確認窓を出し、「編集を続ける」で保護する', async () => {
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({
        items: [
          makeReadableItem({ id: 'chart-1', visitDate: '2026-12-24', menuSummary: '12月のカット' }),
          makeReadableItem({ id: 'chart-2', visitDate: '2026-11-10', menuSummary: '11月のカラー' }),
        ],
      }),
    })
    mocks.get.mockResolvedValue({
      success: true,
      data: { chart: makeDetail({ id: 'chart-2', visitDate: '2026-11-10', menuSummary: '11月のカラー' }) },
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()

    fireEvent.change(screen.getByDisplayValue('カット＋カラー＋保湿トリートメント'), {
      target: { value: '書きかけのメニュー名' },
    })

    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    const dialog = await screen.findByRole('dialog', { name: '入力中のカルテを破棄しますか？' })
    expect(within(dialog).getByText('入力中のカルテを破棄しますか？')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '編集を続ける' }))
    expect(screen.getByDisplayValue('書きかけのメニュー名')).toBeTruthy()

    // 今度は「破棄して切り替える」を押すと別のカルテへ移る
    const list = screen.getByRole('list', { name: '来店カルテの履歴' })
    fireEvent.click(within(list).getByRole('button', { name: /11月のカラー/ }))
    const dialog2 = await screen.findByRole('dialog', { name: '入力中のカルテを破棄しますか？' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '破棄して切り替える' }))

    expect(await screen.findByDisplayValue('11月のカラー')).toBeTruthy()
  })

  it('毎回の注意の保存・409競合、カルテの422欄エラーと一般403、写真6枚上限でも入力を消さず守る', async () => {
    const sixPhotos = Array.from({ length: 6 }, (_, i) =>
      makePhoto({ id: `p-${i + 1}`, filename: `p-${i + 1}.jpg`, caption: `写真${i + 1}`, sortOrder: i }),
    )
    mocks.overview.mockResolvedValue({
      success: true,
      data: makeOverview({
        selectedChart: makeDetail({ photos: sixPhotos }),
      }),
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )
    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()

    // 1. 写真6枚が既に付いている場合は追加枠自体を閉じ、上限案内を出す
    expect(screen.getByText('写真は上限の 6 枚まで追加されています。')).toBeTruthy()
    expect(screen.queryByLabelText('写真を追加（ファイル）')).toBeNull()

    // 2. サーバー 422（一般スタッフの自己締め出しなど欄単位エラー）と一般 403（別名店舗食い違い等）でも入力を保持する
    const formulaInput = screen.getByDisplayValue('根元 7-NB : 8-MT = 2:1（OX 4.5%）18分放置')
    fireEvent.change(formulaInput, { target: { value: '書き換えた配合メモ' } })

    mocks.update.mockRejectedValueOnce(
      new ApiError(
        422,
        '入力内容を確認してください',
        'validation_error',
        undefined,
        undefined,
        undefined,
        { staffId: '限定カルテでは自分以外の担当スタッフへ変更できません' },
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    expect(
      await screen.findByText('限定カルテでは自分以外の担当スタッフへ変更できません'),
    ).toBeTruthy()
    expect(screen.getByDisplayValue('書き換えた配合メモ')).toBeTruthy()

    mocks.update.mockRejectedValueOnce(new ApiError(403, '指定された店舗への権限がありません'))
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    expect(await screen.findByText(/権限がありません/)).toBeTruthy()
    expect(screen.getByDisplayValue('書き換えた配合メモ')).toBeTruthy()

    // 3. 毎回の注意（固定）の編集窓で 409 競合が起きても入力を消さず比較できる
    fireEvent.click(screen.getByRole('button', { name: '編集する' }))
    const noteDialog = await screen.findByRole('dialog', { name: '毎回の注意を編集' })
    const noteArea = within(noteDialog).getByDisplayValue(/ジアミン系の薬剤/)
    fireEvent.change(noteArea, { target: { value: '手元で追記した最新の注意メモ' } })

    mocks.saveNote.mockRejectedValueOnce(
      new ApiError(409, 'ほかの担当者が先に保存しました', 'version_conflict', {
        currentNote: makeNote({
          lockVersion: 3,
          cautionNote: '別スタッフが先に保存した注意メモ',
          updatedAt: '2026-12-24T14:00:00Z',
        }),
        updatedAt: '2026-12-24T14:00:00Z',
      }),
    )
    fireEvent.click(within(noteDialog).getByRole('button', { name: '保存する' }))
    expect(await within(noteDialog).findByRole('button', { name: '違いを比べる' })).toBeTruthy()
    expect(within(noteDialog).getByDisplayValue('手元で追記した最新の注意メモ')).toBeTruthy()
  })

  it('前の店と閲覧のみの画面では文字を薄くせず「変更できません」札を並べず、来店日を日本語表記にし、履歴はサーバーの新しい順を保つ', async () => {
    const currentItem = makeReadableItem({
      id: 'chart-current-new',
      visitDate: '2026-12-29',
      menuSummary: '現店の年末メンテナンスカット',
    })
    const prevItem = makeReadableItem({
      id: 'chart-prev-aug',
      lineAccountId: 'acc-prev',
      isFromPreviousStore: true,
      previousStoreName: '表参道旧店',
      previousStoreLabel: '前の店：表参道旧店',
      visitDate: '2026-08-18',
      menuSummary: '旧店の酸性ストレート',
      canEdit: false,
      canArchive: true,
    })
    const prevDetail = makeDetail({
      id: 'chart-prev-aug',
      lineAccountId: 'acc-prev',
      accountName: '表参道旧店',
      isFromPreviousStore: true,
      previousStoreName: '表参道旧店',
      previousStoreLabel: '前の店：表参道旧店',
      visitDate: '2026-08-18',
      menuSummary: '旧店の酸性ストレート',
      treatmentSummary: '旧店で記録した施術メモ',
      canEdit: false,
      canArchive: true,
    })

    mocks.overview.mockResolvedValueOnce({
      success: true,
      data: makeOverview({
        items: [currentItem, prevItem],
        selectedChart: prevDetail,
        selection: { status: 'selected', chartId: 'chart-prev-aug', bookingId: null, message: null },
      }),
    })

    const first = render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId="chart-prev-aug"
        initialBookingId={null}
      />,
    )

    expect(await screen.findByDisplayValue('旧店で記録した施術メモ')).toBeTruthy()

    // 1. サーバーの順（12/29 → 8/18）をそのまま保ち、選択中の 8/18 を勝手に上へ並べ替えない
    const list = screen.getByRole('list', { name: '来店カルテの履歴' })
    const entries = within(list).getAllByRole('listitem')
    expect(entries).toHaveLength(2)
    expect(entries[0]!.textContent).toContain('現店の年末メンテナンスカット')
    expect(entries[1]!.textContent).toContain('旧店の酸性ストレート')
    expect(within(entries[1]!).getByRole('button').getAttribute('aria-current')).toBe('true')

    // 2. 来店日はハイフン区切りではなく曜日つきの日本語日付で出す
    expect(screen.getByDisplayValue('2026年8月18日（火）')).toBeTruthy()
    expect(screen.queryByDisplayValue('2026-08-18')).toBeNull()

    // 3. 各欄に「変更できません」の札を付けず、上部の案内1回だけにする
    expect(screen.queryByText('変更できません')).toBeNull()
    expect(
      screen.getByText('前の店：表参道旧店で記録されたカルテのため、閲覧のみできます。'),
    ).toBeTruthy()

    // 4. 読むための文字欄には薄暗いロック属性や disabled を付けない
    for (const label of ['この記録を見られる人の範囲', '来店日', '担当スタッフ', 'メニュー', '施術内容']) {
      const control = screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement
      expect(control.disabled).toBe(false)
      expect(control.hasAttribute('data-permission-locked')).toBe(false)
    }
    first.unmount()

    // 5. 閲覧のみスタッフでも文字欄は普通の濃さで読め、ボタンだけがロック状態になる
    mocks.role.current = 'viewer'
    mocks.overview.mockResolvedValueOnce({
      success: true,
      data: makeOverview({
        selectedChart: makeDetail({
          visitDate: '2026-12-24',
          canEdit: false,
          canArchive: false,
        }),
        permissions: makePermissions({
          readOnly: true,
          canCreate: false,
          canEditNote: false,
          canBypassAssignedRestriction: false,
          canManageRestrictedStaffAssignment: false,
          canArchive: false,
        }),
      }),
    })

    render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )

    expect(await screen.findByDisplayValue('2026年12月24日（木）')).toBeTruthy()
    expect(screen.queryByText('変更できません')).toBeNull()
    for (const label of ['この記録を見られる人の範囲', '来店日', '担当スタッフ', 'メニュー', '施術内容']) {
      const control = screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement
      expect(control.disabled).toBe(false)
      expect(control.hasAttribute('data-permission-locked')).toBe(false)
    }
    expect(
      screen.getByRole('button', { name: 'カルテを保存する' }).hasAttribute('data-permission-locked'),
    ).toBe(true)
  })

  it('カード縦積み・写真1重枠とcompact追加枠・折り返し時の先頭「／」防止・保存ボタンの✓印・複数行欄の自動伸長・隙間0検出が機能する', async () => {
    mocks.overview.mockResolvedValueOnce({
      success: true,
      data: makeOverview({
        selectedChart: makeDetail({
          staffName: 'チーフスタイリスト 高橋 彩乃（表参道・青山エリア統括）',
          nextProposal:
            '次回は2月中旬頃（約1.5か月後）に根元のリタッチと、冬の乾燥対策の集中保湿トリートメントをご案内する。',
        }),
        staffOptions: [
          {
            id: 'staff-sato',
            displayName: 'チーフスタイリスト 高橋 彩乃（表参道・青山エリア統括）',
            isSelf: true,
          },
        ],
      }),
    })

    const { container } = render(
      <SalonChartTab
        friendId="friend-1"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId={null}
      />,
    )

    expect(await screen.findByDisplayValue('カット＋カラー＋保湿トリートメント')).toBeTruthy()

    // 1. 毎回の注意・来店履歴・右のカルテの親 Card がすべて縦フレックス（gap が効く形）になっていること
    const noteHeading = screen.getByRole('heading', { name: '毎回の注意（固定）' })
    const historyHeading = screen.getByRole('heading', { name: '来店履歴' })
    const chartHeading = screen.getByRole('heading', { name: '2026年12月24日（木）のカルテ' })
    for (const heading of [noteHeading, historyHeading, chartHeading]) {
      const cardEl = heading.closest('[data-design-part="card"]')
      expect(cardEl).toBeTruthy()
      expect(cardEl?.hasAttribute('data-card-spacing')).toBe(true)
      expect(cardEl?.className).toContain('vertical')
    }
    // 毎回の注意の見出しがカード内の二重左右余白を持たない content ヘッダであること
    expect(noteHeading.closest('[data-design-node="t0jk8p"]')?.className).toContain('headerContent')

    // 2. 見出し下の「時刻／担当／予約」で、どの塊も先頭が「／」から始まらないこと
    const subParagraph = chartHeading.parentElement?.nextElementSibling
    expect(subParagraph?.tagName).toBe('P')
    const subChunks = Array.from(subParagraph?.children ?? [])
    expect(subChunks.length).toBe(3)
    for (const chunk of subChunks) {
      expect(chunk.textContent?.trim().startsWith('／')).toBe(false)
    }

    // 3. 写真は1重の Card 枠（入れ子 Card なし・余白重ねなし）で、追加枠 MediaSlot は compact サイズであること
    const enlargeBtn = await screen.findByRole('button', { name: '「仕上がり（後ろ）」を拡大表示' })
    expect(enlargeBtn.getAttribute('data-design-part')).toBe('card')
    expect(enlargeBtn.getAttribute('data-card-padding')).toBe('rows')
    expect(enlargeBtn.parentElement?.closest('[data-design-part="card"]')).toBe(
      chartHeading.closest('[data-design-part="card"]'),
    )
    const addSlot = container.querySelector('[data-media-slot]')
    expect(addSlot?.getAttribute('data-size')).toBe('compact')

    // 4. ［カルテを保存する］ボタンに ✓ アイコン（svg）が付いていること
    const saveBtn = screen.getByRole('button', { name: 'カルテを保存する' })
    expect(saveBtn.querySelector('svg')).toBeTruthy()

    // 5. 複数行テキスト欄が中身（scrollHeight）に合わせて自動で高さを伸ばすこと
    const proposalArea = screen.getByLabelText('次回の提案') as HTMLTextAreaElement
    Object.defineProperty(proposalArea, 'scrollHeight', { configurable: true, get: () => 216 })
    Object.defineProperty(proposalArea, 'offsetHeight', { configurable: true, get: () => 120 })
    Object.defineProperty(proposalArea, 'clientHeight', { configurable: true, get: () => 118 })
    fireEvent.change(proposalArea, {
      target: {
        value:
          '次回は2月中旬頃に根元のリタッチと集中保湿トリートメントをご案内し、春先はシアーベージュも提案する。',
      },
    })
    expect(proposalArea.style.height).toBe('218px')

    // 6. 隙間0検出（文字の行と箱の縦接触・引き出しボタンの横接触をすべて検出し、共通余白で0件になること）
    expect(
      findSiblingZeroGaps([
        { label: '黄色い注意箱', left: 280, top: 320, right: 568, bottom: 420 },
        { label: '店舗スタッフ全員に共有＋編集する', left: 280, top: 420, right: 568, bottom: 452 },
      ]),
    ).toHaveLength(1)
    expect(
      findSiblingZeroGaps([
        { label: '日時を変更する', left: 1096, top: 1020, right: 1208, bottom: 1056 },
        { label: '来店にする', left: 1208, top: 1020, right: 1298, bottom: 1056 },
      ]),
    ).toHaveLength(1)
    expect(
      findSiblingZeroGaps([
        { label: '黄色い注意箱', left: 280, top: 320, right: 568, bottom: 420 },
        { label: '店舗スタッフ全員に共有＋編集する', left: 280, top: 432, right: 568, bottom: 464 },
      ]),
    ).toHaveLength(0)
  })
})
