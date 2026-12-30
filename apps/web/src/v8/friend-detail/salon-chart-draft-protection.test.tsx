// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type {
  ReadableSalonChartListItem,
  SalonChartAttachedPhoto,
  SalonChartBookingSummary,
  SalonChartDetail,
  SalonChartNote,
  SalonChartOverview,
  SalonChartPermissions,
} from '@/lib/api/salon-charts'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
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

const NEW_PLACEHOLDER = '施術した内容や仕上がりのポイントを入力してください'
const latest = makeDetail({ id: 'chart-latest', visitDate: '2026-12-24', menuSummary: '最新の来店メニュー', treatmentSummary: '最新の来店の施術', photos: [] })
const older = makeDetail({ id: 'chart-older', visitDate: '2026-11-10', menuSummary: '11月の来店メニュー', treatmentSummary: '11月の施術', photos: [] })
const booking: SalonChartBookingSummary = {
  id: 'bk-old', lineAccountId: 'acc-salon', startsAt: '2026-10-01T01:00:00Z', endsAt: '2026-10-01T02:00:00Z',
  visitDate: '2026-10-01', visitTimeLabel: '10:00〜11:00', staffId: 'staff-sato', staffName: '佐藤 美咲',
  menuName: '予約のメニュー', status: 'completed', isFromPreviousStore: false, canCreateChart: true,
}
const listItems = [
  makeReadableItem({ id: 'chart-latest', visitDate: '2026-12-24', menuSummary: '最新の来店メニュー' }),
  makeReadableItem({ id: 'chart-older', visitDate: '2026-11-10', menuSummary: '11月の来店メニュー' }),
]
/** サーバーの選び方（chartId → bookingId → 指定なしは最新）をまねる。 */
function serverLikeOverview(byId: Record<string, SalonChartDetail> = { 'chart-latest': latest, 'chart-older': older }) {
  mocks.overview.mockImplementation(async (_f: string, p: { chartId?: string | null; bookingId?: string | null }) => {
    if (p?.chartId) return { success: true, data: makeOverview({ items: listItems, selectedChart: byId[p.chartId] ?? latest }) }
    if (p?.bookingId) return { success: true, data: makeOverview({ items: listItems, selectedChart: null, requestedBooking: booking, selection: { status: 'booking_draft', chartId: null, bookingId: 'bk-old', message: null } }) }
    return { success: true, data: makeOverview({ items: listItems, selectedChart: latest }) }
  })
  mocks.get.mockImplementation(async (_f: string, id: string) => ({ success: true, data: { chart: byId[id] } }))
}
function Host({ bookingId = null as string | null }) {
  const [target, setTarget] = React.useState<string | null>(bookingId)
  return <><ToastHost /><SalonChartTab friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId={target} onClearUrlTarget={() => { window.history.replaceState(null, '', '/friends/detail?id=friend-1&tab=charts'); setTimeout(() => setTarget(new URLSearchParams(window.location.search).get('bookingId')), 0) }} /></>
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)) })
async function saveNoteViaDialog() {
  mocks.saveNote.mockResolvedValue({ success: true, data: { note: makeNote({ lockVersion: 3 }) } })
  fireEvent.click(screen.getByRole('button', { name: '編集する' }))
  const dialog = await screen.findByRole('dialog', { name: '毎回の注意を編集' })
  fireEvent.change(within(dialog).getByDisplayValue(/ジアミン系/), { target: { value: '注意を直した' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(mocks.saveNote).toHaveBeenCalledTimes(1))
  await settle()
}

describe('下書きの保護と予約からの選択', () => {
  it('P1 書きかけの既存カルテは、毎回の注意を保存しても残る', async () => {
    serverLikeOverview(); render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけの施術' } })
    await saveNoteViaDialog()
    expect(screen.queryByDisplayValue('書きかけの施術')).not.toBeNull()
  })
  it('P2 書きかけの新しいカルテは、毎回の注意を保存しても残る', async () => {
    serverLikeOverview(); render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '新規の書きかけ' } })
    await saveNoteViaDialog()
    expect(screen.queryByDisplayValue('新規の書きかけ')).not.toBeNull()
  })
  it('P3 予約から開いた後、履歴で選んだカルテが開く', async () => {
    serverLikeOverview(); render(<Host bookingId="bk-old" />)
    await screen.findByDisplayValue('予約のメニュー')
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ }))
    await settle()
    expect(screen.queryByDisplayValue('11月の施術')).not.toBeNull()
  })
  it('P4 予約から開いた後、［来店を追加］で新しいカルテが開く', async () => {
    serverLikeOverview(); render(<Host bookingId="bk-old" />)
    await screen.findByDisplayValue('予約のメニュー')
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    await settle()
    expect(screen.queryByDisplayValue('最新の来店の施術')).toBeNull()
  })
  it('P5 予約から新しく保存した後、保存したカルテが開いている', async () => {
    const saved = makeDetail({ id: 'chart-saved', visitDate: '2026-10-01', treatmentSummary: '予約の日の施術', photos: [] })
    serverLikeOverview({ 'chart-latest': latest, 'chart-older': older, 'chart-saved': saved })
    mocks.create.mockResolvedValue({ success: true, data: { chart: saved, replayed: false } })
    render(<Host bookingId="bk-old" />)
    fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '予約の日の施術' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    await settle()
    expect(screen.queryByDisplayValue('予約の日の施術')).not.toBeNull()
  })
  it('P6 同じ予約のカルテをほかの人が先に作った時、案内のボタンを押しても書いた文が残る', async () => {
    serverLikeOverview()
    mocks.create.mockRejectedValue(new ApiError(409, 'この予約のカルテはすでに作成されています', 'booking_chart_already_exists'))
    render(<Host bookingId="bk-old" />)
    fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '長く書いた施術' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await screen.findByRole('button', { name: '下書きをコピーする' })
    await settle()
    expect(screen.queryByDisplayValue('長く書いた施術')).not.toBeNull()
  })
  it('P7 届いたか不明の失敗の後に書き足して保存しても、行き止まりにならない', async () => {
    serverLikeOverview()
    let first: string | null = null
    mocks.create.mockImplementation(async (_f: string, input: unknown, key: string) => {
      if (first === null) { first = key; throw new ApiError(503, 'timeout') }
      if (key === first) throw new ApiError(409, '同じ操作キーで異なる内容が送信されました', 'idempotency_conflict')
      return { success: true, data: { chart: latest, replayed: false } }
    })
    render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    const box = await screen.findByPlaceholderText(NEW_PLACEHOLDER)
    fireEvent.change(box, { target: { value: '1回目' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    fireEvent.change(box, { target: { value: '1回目に書き足し' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    expect(screen.queryByText(/ほかの人が先に/)).toBeNull()
  })
  it('P8 写真だけ添付できない 409 は、ほかの人が保存したとは言わない', async () => {
    serverLikeOverview()
    mocks.update.mockRejectedValue(new ApiError(409, '削除された写真が含まれています。写真を選び直してください', 'photo_attach_conflict'))
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書いた文' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    expect(screen.queryByText(/ほかの人が先に/)).toBeNull()
  })
  it('P9 書きかけで「…」の［友だち一覧へ戻る］を押すと確認が出る', async () => {
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    render(<FriendDetailV8 />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけ' } })
    fireEvent.click(screen.getByRole('button', { name: 'その他の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '友だち一覧へ戻る' })); await settle()
    expect(mocks.push).not.toHaveBeenCalled()
  })
  it('P10 途中で限定に変わった後、履歴を押すと確認が出る', async () => {
    serverLikeOverview()
    mocks.update.mockRejectedValue(new ApiError(403, '限定', 'chart_restricted'))
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '守るはずの文' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await screen.findByRole('button', { name: '下書きをコピーする' })
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(screen.queryByDisplayValue('守るはずの文')).not.toBeNull()
  })
  it('P11 保存中に画面を離れた後、元の友だちのURLへ戻さない', async () => {
    serverLikeOverview()
    const pending = defer<{ success: true; data: { chart: SalonChartDetail; replayed: boolean } }>()
    mocks.create.mockImplementation(() => pending.promise)
    const clear = vi.fn()
    const view = render(<SalonChartTab friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId="bk-old" onClearUrlTarget={clear} />)
    fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '文' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await waitFor(() => expect(mocks.create).toHaveBeenCalled())
    view.unmount()
    await act(async () => { pending.resolve({ success: true, data: { chart: latest, replayed: false } }) })
    expect(clear).not.toHaveBeenCalled()
  })
  it('P12 部品だけ：複数枚を送る途中で友だちが替わっても、残りの写真が次の友だちへ入らない', async () => {
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: latest, items: listItems }) })
    const one = defer<unknown>(); let n = 0
    mocks.uploadPhoto.mockImplementation(async (friend: string) => { n += 1; if (n === 1) return one.promise
      return { success: true, data: { photo: { ...makePhoto({ id: `of-${friend}`, filename: `of-${friend}.jpg` }) }, scanStatus: 'clean' } } })
    const props = { accountId: 'acc-salon', initialChartId: null, initialBookingId: null }
    const view = render(<SalonChartTab friendId="friend-1" {...props} />)
    fireEvent.change(await screen.findByLabelText('写真を追加（ファイル）'), { target: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })] } })
    await waitFor(() => expect(n).toBe(1))
    view.rerender(<SalonChartTab friendId="friend-2" {...props} />); await settle()
    await act(async () => { one.reject(new Error('aborted')) }); await settle()
    expect(mocks.fetchPhotoBlob.mock.calls.map((c) => c[0])).not.toContain('of-friend-1')
  })
  it('P13 サロン以外の店でタブを替えても、カルテの有無を1回だけ確かめる', async () => {
    mocks.style.current = 'restaurant'
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: null, items: [], hasAnyContent: false, note: null }) })
    const view = render(<FriendDetailV8 />); await settle()
    for (const tab of ['history', 'forms', 'miles']) { mocks.searchParams.current = new URLSearchParams(`id=friend-1&tab=${tab}`); view.rerender(<FriendDetailV8 />); await settle() }
    expect(mocks.overview).toHaveBeenCalledTimes(1)
  })
  it('日をまたぐ終了を案内して保存できる', async () => {
    const reversed = makeDetail({ id: 'chart-latest', visitTimeLabel: '16:00〜14:00', treatmentSummary: '最新の来店の施術', photos: [] })
    serverLikeOverview({ 'chart-latest': reversed, 'chart-older': older })
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ items: listItems, selectedChart: reversed }) })
    mocks.update.mockResolvedValue({ success: true, data: { chart: reversed } })
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '変えた' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(screen.getByText('翌日の終了として保存します')).toBeTruthy()
  })
})

describe('対照（同じ道具で、不具合の条件だけ外すと緑になる）', () => {
  it('C1 注意の窓を保存せず閉じれば書きかけは残る', async () => {
    serverLikeOverview(); render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけの施術' } })
    fireEvent.click(screen.getByRole('button', { name: '編集する' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '毎回の注意を編集' })).getByRole('button', { name: 'キャンセル' })); await settle()
    expect(screen.queryByDisplayValue('書きかけの施術')).not.toBeNull()
  })
  it('C3 予約の指定が無ければ、履歴で選んだカルテが開く', async () => {
    serverLikeOverview(); render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(screen.queryByDisplayValue('11月の施術')).not.toBeNull()
  })
  it('予約から開いた履歴を続けて選んでも選択を保つ', async () => {
    serverLikeOverview(); render(<Host bookingId="bk-old" />)
    await screen.findByDisplayValue('予約のメニュー')
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(screen.queryByDisplayValue('11月の施術')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(screen.queryByDisplayValue('11月の施術')).not.toBeNull()
  })
  it('C4 予約の指定が無ければ、来店を追加で新しいカルテが開く', async () => {
    serverLikeOverview(); render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' })); await settle()
    expect(screen.queryByDisplayValue('最新の来店の施術')).toBeNull()
    expect(screen.queryByPlaceholderText(NEW_PLACEHOLDER)).not.toBeNull()
  })
  it('C5 予約の指定が無ければ、保存したカルテが開いている', async () => {
    const saved = makeDetail({ id: 'chart-saved', visitDate: '2026-10-01', treatmentSummary: '予約の日の施術', photos: [] })
    for (const bookingId of [null, 'bk-old']) {
      serverLikeOverview({ 'chart-latest': latest, 'chart-older': older, 'chart-saved': saved })
      mocks.create.mockReset(); mocks.create.mockResolvedValue({ success: true, data: { chart: saved, replayed: false } })
      const v = render(<Host bookingId={bookingId} />)
      if (!bookingId) { await screen.findByDisplayValue('最新の来店の施術'); fireEvent.click(screen.getByRole('button', { name: '来店を追加' })) }
      fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '予約の日の施術' } })
      fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
      await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1)); await settle()
      expect(screen.queryByDisplayValue('予約の日の施術')).not.toBeNull()
      v.unmount()
    }
  })
  it('C9 書きかけでも、タブやメニューの中のリンクは確認が出る（共通の守りは効いている）', async () => {
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    render(<FriendDetailV8 />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけ' } })
    fireEvent.click(screen.getByText('履歴', { selector: 'a' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(mocks.push).not.toHaveBeenCalled()
  })
  it('C12 本番と同じ key で作り直せば、残りの写真は次の友だちへ入らない', async () => {
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: latest, items: listItems }) })
    const one = defer<unknown>(); let n = 0
    mocks.uploadPhoto.mockImplementation(async (friend: string) => { n += 1; if (n === 1) return one.promise
      return { success: true, data: { photo: makePhoto({ id: `of-${friend}` }), scanStatus: 'clean' } } })
    const props = { accountId: 'acc-salon', initialChartId: null, initialBookingId: null }
    const view = render(<SalonChartTab key="1" friendId="friend-1" {...props} />)
    fireEvent.change(await screen.findByLabelText('写真を追加（ファイル）'), { target: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })] } })
    await waitFor(() => expect(n).toBe(1))
    view.rerender(<SalonChartTab key="2" friendId="friend-2" {...props} />); await settle()
    await act(async () => { one.reject(new Error('aborted')) }); await settle()
    expect(mocks.fetchPhotoBlob.mock.calls.map((c) => c[0])).not.toContain('of-friend-1')
  })
})

 describe('保存の理由と遅い詳細の保護', () => {
  it.each(['photo_attach_conflict', 'file_scan_pending', 'photo_uploading', 'friend_deleting', 'chart_from_previous_store', 'tenant_purging', 'unknown_reason'])('保存できない理由 %s でも本文と写真を残す', async code => {
    mocks.update.mockRejectedValue(new ApiError(409, 'server reason', code))
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue(/根元2cmをリタッチ/), { target: { value: '消さない文' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    await settle()
    expect(screen.getByDisplayValue('消さない文')).toBeTruthy()
    expect(screen.getByDisplayValue('仕上がり（後ろ）')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '違いを比べる' })).toBeNull()
    expect(document.body.textContent).not.toContain(code)
  })
  it('読み込んだ版を更新に渡す', async () => {
    mocks.update.mockResolvedValue({ success: true, data: { chart: makeDetail() } })
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue(/根元2cmをリタッチ/), { target: { value: '版を守る' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    expect(mocks.update.mock.calls[0]![2].expectedVersion).toBe(3)
  })
  it('別の友だちに移った後の詳細は捨てる', async () => {
    serverLikeOverview()
    const delayed = defer<{ success: true; data: { chart: SalonChartDetail } }>()
    mocks.get.mockReturnValue(delayed.promise)
    const props = { accountId: 'acc-salon', initialChartId: null, initialBookingId: null }
    const view = render(<SalonChartTab friendId="friend-1" {...props} />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ }))
    await waitFor(() => expect(mocks.get).toHaveBeenCalled())
    view.rerender(<SalonChartTab friendId="friend-2" {...props} />)
    await act(async () => delayed.resolve({ success: true, data: { chart: older } }))
    await settle()
    expect(screen.queryByDisplayValue('11月の施術')).toBeNull()
  })
})

describe('保存内容の照合と再確認', () => {
  it('保存できていた内容を同じ鍵と本文で照合し、追記を更新へ移す', async () => {
    serverLikeOverview()
    const saved = makeDetail({ id: 'saved', lockVersion: 1, treatmentSummary: '最初の本文', bookingId: null, photos: [] })
    mocks.create.mockRejectedValueOnce(new ApiError(503, 'timeout'))
      .mockRejectedValueOnce(new ApiError(409, 'conflict', 'idempotency_conflict'))
      .mockImplementationOnce(async (_friend, input) => ({ success: true, data: { chart: { ...saved, ...input }, replayed: true } }))
    mocks.update.mockResolvedValue({ success: true, data: { chart: saved } })
    render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    const box = await screen.findByPlaceholderText(NEW_PLACEHOLDER)
    fireEvent.change(box, { target: { value: '最初の本文' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    fireEvent.change(box, { target: { value: '最初の本文と追記' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    expect(mocks.create).toHaveBeenCalledTimes(3)
    expect(mocks.create.mock.calls[2]![1]).toEqual(mocks.create.mock.calls[0]![1])
    expect(mocks.create.mock.calls[2]![2]).toBe(mocks.create.mock.calls[0]![2])
    expect(screen.getByDisplayValue('最初の本文と追記')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' })); await settle()
    expect(mocks.update.mock.calls[0]![1]).toBe('saved')
    expect(mocks.update.mock.calls[0]![2].treatmentSummary).toBe('最初の本文と追記')
  })
  it('保存済みの時刻が空なら、予約の時刻を補わない', async () => {
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: makeDetail({ visitTimeLabel: null, bookingSummary: booking }) }) })
    render(<Host />)
    await screen.findByDisplayValue(/根元2cmをリタッチ/)
    expect((screen.getByLabelText('開始時刻') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('終了時刻') as HTMLInputElement).value).toBe('')
  })
  it('詳細を読めなかった履歴を選択中にしない', async () => {
    serverLikeOverview(); mocks.get.mockRejectedValue(new ApiError(503, 'unavailable'))
    render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(screen.getByDisplayValue('最新の来店の施術')).toBeTruthy()
    expect(screen.getByRole('button', { name: /最新の来店メニュー/ }).getAttribute('aria-current')).toBe('true')
  })
  it('版の競合で最新へ読み直す前に確認する', async () => {
    mocks.update.mockRejectedValue(new ApiError(409, 'conflict', 'version_conflict'))
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue(/根元2cmをリタッチ/), { target: { value: '残す本文' } })
    fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
    fireEvent.click(await screen.findByRole('button', { name: '最新を読み込んで続ける' }))
    await settle()
    expect(screen.getByDisplayValue('残す本文')).toBeTruthy()
    expect(mocks.overview).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('dialog').length).toBeGreaterThan(0)
  })
})

it('先頭の履歴に無い予約でも、該当するカルテを開く入口を出す', async () => {
  serverLikeOverview()
  const saved = makeDetail({ id: 'reserved-record', bookingId: 'bk-old', treatmentSummary: '予約の保存済み本文', photos: [] })
  mocks.create.mockImplementation(async () => {
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: saved, items: listItems }) })
    throw new ApiError(409, 'created', 'booking_chart_already_exists')
  })
  mocks.get.mockResolvedValue({ success: true, data: { chart: saved } })
  render(<Host bookingId="bk-old" />)
  fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '保護する文' } })
  fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
  fireEvent.click(await screen.findByRole('button', { name: 'この予約のカルテを開く' }))
  expect(screen.getByDisplayValue('保護する文')).toBeTruthy()
  expect(mocks.get).not.toHaveBeenCalled()
})

it('友だちを切り替えた後に届いた注意の保存でカルテを読み直さない', async () => {
  serverLikeOverview()
  const pending = defer<{ success: true; data: { note: SalonChartNote } }>()
  mocks.saveNote.mockReturnValue(pending.promise)
  const props = { accountId: 'acc-salon', initialChartId: null, initialBookingId: null }
  const view = render(<SalonChartTab friendId="friend-1" {...props} />)
  await screen.findByDisplayValue('最新の来店の施術')
  fireEvent.click(screen.getByRole('button', { name: '編集する' }))
  const dialog = await screen.findByRole('dialog', { name: '毎回の注意を編集' })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(mocks.saveNote).toHaveBeenCalledTimes(1))
  view.rerender(<SalonChartTab friendId="friend-2" {...props} />)
  await settle()
  const calls = mocks.overview.mock.calls.length
  await act(async () => pending.resolve({ success: true, data: { note: makeNote() } }))
  await settle()
  expect(mocks.overview).toHaveBeenCalledTimes(calls)
})

it('未保存の写真も再確認して検査中の表示を更新できる', async () => {
  serverLikeOverview()
  mocks.uploadPhoto.mockResolvedValue({ success: true, data: { photo: makePhoto({ id: 'pending-new', scanStatus: 'pending' }), scanStatus: 'pending' } })
  render(<Host />)
  await screen.findByDisplayValue('最新の来店の施術')
  fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
  fireEvent.change(await screen.findByLabelText('写真を追加（ファイル）'), { target: { files: [new File(['image'], 'finish.jpg', { type: 'image/jpeg' })] } })
  const recheck = await screen.findByRole('button', { name: '再確認' })
  fireEvent.click(recheck)
  await waitFor(() => expect(screen.queryByRole('button', { name: '再確認' })).toBeNull())
  expect(mocks.fetchPhotoBlob.mock.calls.some(call => call[0] === 'pending-new')).toBe(true)
})

it('予約のキャンセル状態を札で表示する', async () => {
  mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: makeDetail({ bookingSummary: { ...booking, status: 'cancelled' } }) }) })
  render(<Host />)
  expect(await screen.findByText('取り消した予約')).toBeTruthy()
})

it('写真の再確認が済んだら保存時の確認中の案内も消す', async () => {
  mocks.update.mockRejectedValue(new ApiError(409, 'pending', 'file_scan_pending'))
  render(<Host />)
  fireEvent.change(await screen.findByDisplayValue(/根元2cmをリタッチ/), { target: { value: '確認して保存する文' } })
  fireEvent.click(screen.getByRole('button', { name: 'カルテを保存する' }))
  const retry = await screen.findByRole('button', { name: '再確認' })
  expect(screen.getByText('写真を確認中です。再確認してから保存してください。')).toBeTruthy()
  fireEvent.click(retry)
  await waitFor(() => expect(screen.queryByText('写真を確認中です。再確認してから保存してください。')).toBeNull())
  expect(screen.getByDisplayValue('確認して保存する文')).toBeTruthy()
})
